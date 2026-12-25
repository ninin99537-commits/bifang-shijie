import { describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BootstrapBatchError,
  DEFAULT_BOOTSTRAP_BATCH_CHARS,
  partitionLoreEntries,
  runWorldBootstrap,
} from '@/engine/bootstrap';
import { WorldEngine } from '@/engine/pipeline';
import type { LlmCaller } from '@/engine/llm-client';
import {
  matchesKeywordInText,
  projectWorldbookEntries,
  renderMemoryPrompt,
} from '@/projection/worldbook';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  GlobalSettingsSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  type Revision,
} from '@/storage/schema';
import { checkRemoteSyncUpdate, syncChatPush, type SyncTransport } from '@/storage/sync';
import {
  planWorldbookDiff,
  readWorldLoreCatalog,
  syncMemoryPrompt,
} from '@/host/st-host';

function makeSeedRev(chatId = 'c1'): Revision {
  const snap = createEmptySnapshot();
  snap.entities.push(
    {
      entity_id: 'reg_1',
      kind: 'region',
      name: '青石镇',
      aliases: [],
      identity_anchor: '河港小镇',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: null,
        location_detail: '青石镇',
        doing: '',
        mood_state: '',
        next_intent: '',
        core_changed_at_time: '第1天',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    },
    {
      entity_id: 'npc_1',
      kind: 'npc',
      name: '林薇',
      aliases: ['林大夫'],
      identity_anchor: '医馆女大夫',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: 'reg_1',
        location_detail: '济世堂',
        doing: '煎药',
        mood_state: '平静',
        next_intent: '寄信',
        proactive_reach: {
          medium: '药童捎便条',
          message: '今夜雨大，明早来医馆取方子。',
          stage: 'delivered',
          unanswered_rounds: 0,
        },
        core_changed_at_time: '第1天',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    },
    {
      entity_id: 'npc_dup',
      kind: 'npc',
      name: '穿青衫的女大夫',
      name_provisional: true,
      aliases: ['女医'],
      identity_anchor: '',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: 'reg_1',
        location_detail: '渡口',
        doing: '买药材',
        mood_state: '',
        next_intent: '',
        core_changed_at_time: '第1天',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    },
    {
      entity_id: 'npc_extra',
      kind: 'npc',
      name: '路人甲',
      aliases: [],
      identity_anchor: '误建路人',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: 'reg_1',
        location_detail: '街头',
        doing: '闲逛',
        mood_state: '',
        next_intent: '',
        core_changed_at_time: '第1天',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    },
  );
  snap.relations.push(
    {
      from_id: 'npc_dup',
      to_id: 'PLAYER',
      relation_type: '照面',
      summary: '在渡口递过伞',
      tags: ['热心'],
      modifiers: [
        {
          modifier_id: 'mod_1',
          label: '雨夜递伞',
          polarity: 'positive',
          intensity: '小',
          source_story_time: '第1天',
          unresolved: true,
        },
      ],
      history_points: [],
    },
    {
      from_id: 'npc_extra',
      to_id: 'PLAYER',
      relation_type: '路人',
      summary: '擦肩而过',
      tags: [],
      modifiers: [],
      history_points: [],
    },
  );
  snap.threads.push({
    thread_id: 'T1',
    kind: 'promise',
    owner_id: 'npc_dup',
    counterparty_ids: [],
    location_region_id: 'reg_1',
    title: '送方子',
    content: '明早去取药方',
    frozen: true,
    visibility: 'public',
    status: 'active',
    due_day: 2,
    last_progress_time: '第1天',
    stagnant_rounds: 0,
  });
  snap.metrics.push({
    metric_id: 'met_1',
    name: '漕运压力',
    kind: 'pressure',
    value: 60,
    trend: 'rising',
    region_id: 'reg_1',
    faction_id: null,
    visibility: 'public',
    rationale: '连日大雨',
  });
  snap.rumors.push({
    rumor_id: 'rum_1',
    status: 'ripe',
    core_fact: '渡口封航',
    mutated_text: '听说渡口要封三天',
    channels: ['reg_1'],
    earliest_reveal_day: 1,
    ttl_days: 7,
    visibility: 'public',
  });
  return {
    rev_id: 'rev_1',
    chat_id: chatId,
    floor: 1,
    swipe_id: 0,
    parent_rev_id: null,
    story_time: '第1天 20:00',
    story_day: 1,
    story_order: 1,
    floor_content_hash: 'h1',
    player_region_id: 'reg_1',
    stage1_ok: true,
    stage2_status: 'ok',
    created_at: Date.now(),
    snapshot: snap,
  };
}

describe('玩家体验核心修复回归验证', () => {
  it('默认注入配置保护主 AI Prompt Cache，且支持可配置位置与深度', () => {
    const defaults = GlobalSettingsSchema.parse({});
    expect(defaults.injection_position).toBe('in_chat');
    expect(defaults.injection_depth).toBe(1);
    expect(defaults.injection_role).toBe('system');
    expect(defaults.bootstrap_batch_chars).toBe(DEFAULT_BOOTSTRAP_BATCH_CHARS);
    expect(defaults.bootstrap_batch_chars).toBe(60_000);

    const setExtensionPrompt = vi.fn();
    (globalThis as unknown as Record<string, unknown>).SillyTavern = {
      getContext: () => ({ setExtensionPrompt }),
    };
    try {
      expect(syncMemoryPrompt('测试内容', { position: 'in_chat', depth: 2, role: 'user' })).toBe(true);
      expect(setExtensionPrompt).toHaveBeenCalledWith('elsewhere_world_context', '测试内容', 1, 2, false, 1);

      expect(syncMemoryPrompt('测试内容', { position: 'after_char', depth: 5, role: 'system' })).toBe(true);
      expect(setExtensionPrompt).toHaveBeenCalledWith('elsewhere_world_context', '测试内容', 0, 0, false, 0);
    } finally {
      delete (globalThis as unknown as Record<string, unknown>).SillyTavern;
    }

    const plan = planWorldbookDiff(
      [],
      [
        {
          id: 'overview',
          comment: '【彼方世界】世界与众人概览',
          keys: [],
          constant: true,
          content: '概览内容',
          role: 'overview',
        },
      ],
      { position: 'in_chat', depth: 2, role: 'system' },
    );
    expect(plan.changed).toBe(true);
    expect(plan.nextEntries[0].position).toEqual({
      type: 'at_depth',
      role: 'system',
      depth: 2,
      order: 900,
    });
    const planSame = planWorldbookDiff(plan.nextEntries, [
      {
        id: 'overview',
        comment: '【彼方世界】世界与众人概览',
        keys: [],
        constant: true,
        content: '概览内容',
        role: 'overview',
      },
    ], { position: 'in_chat', depth: 2, role: 'system' });
    expect(planSame.changed).toBe(false);
  });

  it('彼方来信闭环投影进主 AI 蓝灯概览，且英文短名绿灯遵守独立词边界', () => {
    const rev = makeSeedRev();
    const entries = projectWorldbookEntries(rev);
    const overview = entries.find((e) => e.id === 'overview');
    expect(overview?.content).toContain('【彼方来信');
    expect(overview?.content).toContain('林薇（经药童捎便条）：“今夜雨大，明早来医馆取方子。”');

    // 英文短名不误触发
    expect(matchesKeywordInText('i want an apple and red tea', 'Al')).toBe(false);
    expect(matchesKeywordInText('i want an apple and red tea', 'Ed')).toBe(false);
    expect(matchesKeywordInText('al smiled at ed.', 'Al')).toBe(true);
    expect(matchesKeywordInText('林薇在医馆里煎药', '林薇')).toBe(true);

    const renderedNoHit = renderMemoryPrompt(
      [
        {
          id: 'detail:al',
          comment: '【彼方世界】人物明细·Al',
          keys: ['Al'],
          constant: false,
          content: 'Al 的档案',
          role: 'detail',
        },
      ],
      'She always walks along the wall.',
    );
    expect(renderedNoHit).toBe('');

    const renderedHit = renderMemoryPrompt(
      [
        {
          id: 'detail:al',
          comment: '【彼方世界】人物明细·Al',
          keys: ['Al'],
          constant: false,
          content: 'Al 的档案',
          role: 'detail',
        },
      ],
      'Hey Al, wait up!',
    );
    expect(renderedHit).toContain('Al 的档案');
  });

  it('世界书冷启动默认 6 万字合批不截断单条，且支持单批自动重试与断点续跑', async () => {
    const entries = [
      { name: '设定A', content: '甲'.repeat(22_000), keys: [], constant: true },
      { name: '设定B', content: '乙'.repeat(25_000), keys: [], constant: true },
      { name: '设定C', content: '丙'.repeat(30_000), keys: [], constant: true },
    ];
    // 22k + 25k < 60k 合并为第 1 批；30k 为第 2 批，绝不按旧 1 万字拆碎
    const batches = partitionLoreEntries(entries);
    expect(batches).toHaveLength(2);
    expect(batches[0]).toHaveLength(2);
    expect(batches[1]).toHaveLength(1);

    let callCount = 0;
    const flakyLlm: LlmCaller = async () => {
      callCount++;
      if (callCount === 1) {
        return {
          content: JSON.stringify({
            world_baseline_fragment: '第一批世界观',
            regions: [{ name: '青石镇', identity_anchor: '河港' }],
            factions: [],
            npcs: [{ name: '林薇', identity_anchor: '大夫', appeared_in_opening: true }],
          }),
          tool_calls: [],
          usage: { prompt: 100, completion: 50, cached: 0 },
        };
      }
      // 第 2 批连败两次（触发单批自动重试后抛出 BootstrapBatchError）
      throw new Error('模拟中转站 502');
    };

    let caught: BootstrapBatchError | null = null;
    try {
      await runWorldBootstrap(flakyLlm, {
        charName: '测试卡',
        description: '',
        scenario: '',
        openingText: '',
        entries,
      });
    } catch (err) {
      if (err instanceof BootstrapBatchError) caught = err;
    }
    expect(caught).not.toBeNull();
    expect(caught!.completedOutputs).toHaveLength(1);
    expect(caught!.failedBatchIndex).toBe(1);
    expect(caught!.totalBatches).toBe(2);

    // 传入 completedOutputs 断点续跑：应直接从第 2 批开始，只发 1 次 LLM 请求
    let resumeCalls = 0;
    const resumeLlm: LlmCaller = async () => {
      resumeCalls++;
      return {
        content: JSON.stringify({
          world_baseline_fragment: '第二批补充',
          regions: [],
          factions: [{ name: '济世堂', identity_anchor: '医馆' }],
          npcs: [],
        }),
        tool_calls: [],
        usage: { prompt: 100, completion: 40, cached: 50 },
      };
    };
    const resumed = await runWorldBootstrap(
      resumeLlm,
      { charName: '测试卡', description: '', scenario: '', openingText: '', entries },
      { resumeOutputs: caught!.completedOutputs },
    );
    expect(resumeCalls).toBe(1);
    expect(resumed.snapshot.entities.some((e) => e.name === '林薇')).toBe(true);
    expect(resumed.snapshot.entities.some((e) => e.name === '济世堂')).toBe(true);
  });

  it('全量手动纠错接口（改名/合并/删档/主角/物品/线索/承诺/刻度/传闻/关系/记忆）与按需召回分离正常', async () => {
    const repo = new MemoryWorldRepository();
    const committedOpts: Array<{ runRecall?: boolean } | undefined> = [];
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
      onWorldCommitted: (_rev, _chatId, opts) => {
        committedOpts.push(opts);
      },
    });
    const chat = createDefaultChatMeta('c1', '测试');
    const rev = makeSeedRev('c1');
    chat.head_rev_id = rev.rev_id;
    await repo.saveChat(chat);
    await repo.saveRevision(rev, true);

    // 1. 实体改名与别名、合并分裂档案、删错建路人
    await engine.updateEntityPatch('c1', 'npc_1', {
      name: '林知微',
      aliases: ['林薇', '林大夫'],
      state: { doing: '整理药柜' },
    });
    await engine.mergeEntities('c1', 'npc_dup', 'npc_1');
    await engine.deleteEntity('c1', 'npc_extra');

    // 2. 主角、待接续、物品、线索、承诺、刻度、传闻、关系、记忆
    await engine.updateProtagonist('c1', { outfit: '青布长衫', resources: '碎银三两' });
    await engine.updateContinuationPoints('c1', ['是否答应去医馆']);
    await engine.upsertSnapshotRecord('c1', 'item', { name: '青铜钥匙', brief: '旧仓库钥匙', quantity: 1 });
    await engine.upsertSnapshotRecord('c1', 'clue', { title: '沉船账本', question: '账本藏在哪里？' });
    await engine.updateThread('c1', 'T1', { status: 'completed', result: '已取回' });
    await engine.updateMetric('c1', 'met_1', { value: 30, trend: 'falling' });
    await engine.updateRumor('c1', 'rum_1', { status: 'dead' });
    await engine.removeRelationModifier('c1', 'npc_1', 'PLAYER', 'mod_1');
    await engine.updateRelation('c1', 'npc_1', 'PLAYER', { relation_type: '旧识', summary: '雨夜相助' });

    const addedMem = await engine.addManualMemory('c1', { summary: '手动补录：渡口密谈', kind: 'chronicle' });
    expect(addedMem).not.toBeNull();
    await engine.updateMemory('c1', addedMem!.memory_id, { summary: '手动修正：渡口夜谈' });
    let mems = await repo.listMemories('c1');
    expect(mems.find((m) => m.memory_id === addedMem!.memory_id)?.summary).toBe('手动修正：渡口夜谈');
    await engine.deleteMemory('c1', addedMem!.memory_id);
    mems = await repo.listMemories('c1');
    expect(mems).toHaveLength(0);

    const head = await repo.getRevision('rev_1');
    expect(head?.snapshot.entities.some((e) => e.entity_id === 'npc_dup')).toBe(false);
    expect(head?.snapshot.entities.some((e) => e.entity_id === 'npc_extra')).toBe(false);
    const mergedLin = head?.snapshot.entities.find((e) => e.entity_id === 'npc_1');
    expect(mergedLin?.name).toBe('林知微');
    expect(mergedLin?.aliases).toContain('穿青衫的女大夫');
    expect(mergedLin?.merged_from_ids).toContain('npc_dup');
    expect(head?.snapshot.threads.find((t) => t.thread_id === 'T1')?.owner_id).toBe('npc_1');
    expect(head?.snapshot.threads.find((t) => t.thread_id === 'T1')?.status).toBe('completed');
    expect(head?.snapshot.relations.find((r) => r.from_id === 'npc_1' && r.to_id === 'PLAYER')?.modifiers).toHaveLength(0);
    expect(head?.snapshot.protagonist?.outfit).toBe('青布长衫');
    expect(head?.snapshot.items).toHaveLength(1);
    expect(head?.snapshot.clues).toHaveLength(1);
    expect(head?.snapshot.metrics[0].value).toBe(30);
    expect(head?.snapshot.rumors[0].status).toBe('dead');

    // 普通编辑不触发召回；显式传 runRecall: true 才触发
    expect(committedOpts.every((o) => !o?.runRecall)).toBe(true);
    await engine.syncWorldbookForChat('c1', { runRecall: true });
    expect(committedOpts[committedOpts.length - 1]?.runRecall).toBe(true);
  });

  it('跨端远端更新轻探测与群聊冷启动设定读取正常', async () => {
    const store = new Map<string, string>();
    const transport: SyncTransport = {
      readJson: async <T>(p: string) => (store.has(p) ? (JSON.parse(store.get(p)!) as T) : null),
      writeJson: async (p: string, d: unknown) => {
        store.set(p, JSON.stringify(d));
      },
    };
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_sync', '同步聊');
    const rev = makeSeedRev('c_sync');
    chat.head_rev_id = rev.rev_id;
    await repoA.saveChat(chat);
    await repoA.saveRevision(rev, true);
    await syncChatPush(repoA, transport, 'c_sync');

    const probeBefore = await checkRemoteSyncUpdate(repoB, transport, 'c_sync');
    expect(probeBefore.hasUpdate).toBe(true);
    const probeSame = await checkRemoteSyncUpdate(repoA, transport, 'c_sync');
    expect(probeSame.hasUpdate).toBe(false);

    // 群聊模式：无 characterId，但存在 groupId 与成员角色卡
    (globalThis as unknown as Record<string, unknown>).SillyTavern = {
      getContext: () => ({
        chatId: 'group_chat_1',
        groupId: 'g1',
        groups: [{ id: 'g1', name: '青石镇茶话群', members: ['lin.png', 'shen.png'] }],
        characters: [
          { name: '林薇', avatar: 'lin.png', description: '医馆大夫' },
          { name: '沈砚', avatar: 'shen.png', description: '漕帮少东家' },
        ],
        chat: [{ is_user: false, mes: '雨夜茶馆开场。' }],
      }),
    };
    try {
      const catalog = await readWorldLoreCatalog();
      expect(catalog?.char_name).toBe('青石镇茶话群');
      expect(catalog?.description).toContain('林薇');
      expect(catalog?.description).toContain('沈砚');
    } finally {
      delete (globalThis as unknown as Record<string, unknown>).SillyTavern;
    }
  });

  it('Vue 组件中绝不残留已从 Schema 删除的旧字段 romance_enabled', () => {
    const uiRoot = resolve(__dirname, '../src/ui');
    const vueFiles: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const full = join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (full.endsWith('.vue')) vueFiles.push(full);
      }
    };
    walk(uiRoot);
    const offenders = vueFiles.filter((f) => readFileSync(f, 'utf8').includes('romance_enabled'));
    expect(offenders).toEqual([]);
  });
});
