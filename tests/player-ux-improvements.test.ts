import { describe, expect, it, vi } from 'vitest';
import { createSSRApp, h } from 'vue';
import { renderToString } from 'vue/server-renderer';
import NowPage from '@/ui/pages/NowPage.vue';
import CharactersPage from '@/ui/pages/CharactersPage.vue';
import WorldPage from '@/ui/pages/WorldPage.vue';
import { applyManualSnapshotUpsert } from '@/engine/manual-ops';
import { createWorldReadAPI } from '@/director-bridge/api';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  BootstrapBatchError,
  DEFAULT_BOOTSTRAP_BATCH_CHARS,
  partitionLoreEntries,
  runWorldBootstrap,
} from '@/engine/bootstrap';
import {
  WorldEngine,
  buildRecallQueriesFromMessages,
} from '@/engine/pipeline';
import { buildStage2Turn0Messages } from '@/engine/prompts';
import type { LlmCaller } from '@/engine/llm-client';
import { prewarmMemoryVectors } from '@/memory/hybrid-retriever';
import {
  advanceBackstageClock,
  applyWorldDelta,
  assessNarrativePacing,
  pickConsequenceEchoes,
  reconcileIncomingMemories,
} from '@/rules/world-rules';
import {
  matchesKeywordInText,
  projectWorldbookEntries,
  renderMemoryPrompt,
} from '@/projection/worldbook';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  GlobalSettingsSchema,
  RevisionSchema,
  SceneRecordSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  makeId,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';
import { checkRemoteSyncUpdate, syncChatPush, type SyncTransport } from '@/storage/sync';
import {
  planWorldbookDiff,
  readWorldLoreCatalog,
  syncMemoryPrompt,
} from '@/host/st-host';

describe('沉浸模式编辑只改可见内容', () => {
  const revision = RevisionSchema.parse({ rev_id: 'r', chat_id: 'c', floor: 2, created_at: 1, snapshot: {
    entities: [
      { entity_id: 'a', name: '隐名', kind: 'npc', visibility: 'secret', aliases: ['影子'] },
      { entity_id: 'f', name: '船队', kind: 'faction', leader_name: '隐名', state: { doing: '影子签约' } },
      { entity_id: 'n', name: '乙', kind: 'npc', gender: 'female',
        physiology: { conception_day: 1, pregnancy_week: 12, phase: '孕12周', awareness: '未知' } },
    ],
    clues: [{ clue_id: 'c', title: '行船', question: '谁在？', knowers: ['隐名', '乙'], misinformed: ['影子'] }],
  } });

  it('公开线索可修改已显示的知情人，保留两份名单中被隐藏的人', async () => {
    const onUpsertClue = vi.fn();
    const app = createSSRApp(WorldPage, { revision, immersive: true, onUpsertClue });
    app.mixin({ created() {
      if (this.$parent) return;
      const page = Reflect.get(this.$, 'setupState');
      page.openClueEdit(page.clueGroups[0][0]);
      expect(page.clueDraft.knowersText).toBe('乙');
      expect(page.clueDraft.misinformedText).toBe('');
      page.clueDraft.knowersText = '丙';
      page.saveClueEdit();
    } });
    await renderToString(app);
    expect(onUpsertClue).toHaveBeenCalledWith(expect.objectContaining({ knowers: ['丙', '隐名'], misinformed: ['影子'] }));
  });

  it('公开组织不暴露秘密负责人，保存时不覆盖受保护字段', async () => {
    const onUpdateEntity = vi.fn();
    const app = createSSRApp(WorldPage, { revision, immersive: true, onUpdateEntity });
    app.mixin({ created() {
      if (this.$parent) return;
      const page = Reflect.get(this.$, 'setupState');
      page.activeTab = 'factions';
      page.factionSearch = '隐名';
      expect(page.filteredFactions).toHaveLength(0);
      page.factionSearch = '';
      page.openEntityEdit(page.activeFaction);
      expect(page.entityDraft).toMatchObject({ leader_name: '', doing: '' });
      page.saveEntityEdit(page.activeFaction);
    } });
    const html = await renderToString(app);
    expect(html).toContain('船队');
    expect(html).not.toMatch(/隐名|影子/);
    expect(onUpdateEntity.mock.calls[0][1]).not.toHaveProperty('leader_name');
    expect(onUpdateEntity.mock.calls[0][1]).not.toHaveProperty('state');
  });

  it('未确认孕情不回填表单，不显示编辑控件，不随其他字段保存', async () => {
    const onUpdateEntity = vi.fn();
    const app = createSSRApp(CharactersPage, { revision, immersive: true, memories: [], physiologyEnabled: true, onUpdateEntity });
    app.mixin({ created() {
      if (this.$parent) return;
      const page = Reflect.get(this.$, 'setupState');
      page.manageOpenId = page.selectedNpc.entity_id;
      page.openEditForm(page.selectedNpc);
      expect(page.editDraft).toMatchObject({ physio_mode: '', physio_weeks: 0 });
      page.editDraft.name = '乙改';
      page.submitEditForm(page.selectedNpc);
      page.openEditForm(page.selectedNpc);
    } });
    const html = await renderToString(app);
    expect(html).toContain('收起编辑');
    expect(html).not.toMatch(/孕周|已怀孕|孕12/);
    expect(onUpdateEntity.mock.calls[0][1]).not.toHaveProperty('manual_physiology');
  });
});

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
  it('手改保密线索、物品数量、技能等级时保留未编辑字段与别名唤醒', () => {
    const rev = makeSeedRev();
    const clue = { clue_id: 'c', kind: 'clue' as const, title: '密道', question: '密道通向哪里', knowers: [], misinformed: [], confirmed_facts: [] };
    rev.snapshot.clues = [{ ...clue, visibility: 'secret', related_names: ['林薇'] }];
    rev.snapshot.items = [{ item_id: 'i', name: '铜钥匙', owner: '主角', location: '', brief: '开门', detail: '打开铁门', aliases: ['开门铜片'] }];
    rev.snapshot.skills = [{ skill_id: 's', name: '轻功', brief: '夜行', effect: '脚步无声', aliases: ['无声步'] }];
    const edited = applyManualSnapshotUpsert(rev, 'clue', { ...clue, title: '密道走向' })!;
    const items = applyManualSnapshotUpsert(edited, 'item', { item_id: 'i', name: '铜钥匙', quantity: 2 })!;
    const result = applyManualSnapshotUpsert(items, 'skill', { skill_id: 's', name: '轻功', level: '熟练' })!;
    expect(result.snapshot.clues[0]).toMatchObject({ title: '密道走向', visibility: 'secret', related_names: ['林薇'] });
    const entries = projectWorldbookEntries(result, { skillsEnabled: true });
    expect(entries.map((e) => e.content).join('')).not.toContain(clue.question);
    expect(entries.flatMap((e) => e.keys)).toEqual(expect.arrayContaining(['开门铜片', '无声步']));
    expect(rev.snapshot.clues[0].title).toBe('密道');
  });

  it('公开人物的近况、重逢和来信不重复保密材料，异地风声要等传到当地', async () => {
    const rev = makeSeedRev();
    rev.floor = 20;
    const npc = rev.snapshot.entities.find((e) => e.entity_id === 'npc_1')!;
    const secret = '在暗室销毁账页';
    const rumor = '码头将加收船费';
    rev.snapshot.entities.push({
      ...rev.snapshot.entities[0], entity_id: 'cellar', name: '北巷地窖', aliases: ['七号库'], visibility: 'secret',
    });
    Object.assign(npc.state, {
      location_region_id: 'cellar', location_detail: '酒架后的夹层',
      doing: '在七号库盘货', secret_scheme: secret, next_intent: secret, afterglow_note: '听说' + rumor,
      inner_burden: '担心北巷地窖暴露', proactive_reach: { ...npc.state.proactive_reach, message: '来七号库' },
    });
    rev.snapshot.relations.push({
      from_id: npc.entity_id, to_id: 'PLAYER', summary: '暗中监视', tags: ['暗中监视'], visibility: 'secret', history_points: [], modifiers: [],
    });
    rev.snapshot.rumors.push({
      rumor_id: 'fare', status: 'ripe', visibility: 'public', origin_region_id: 'reg_1', spread_scope: 'local',
      channels: [], earliest_reveal_day: 1, ttl_days: 5, core_fact: '行会打算封河', mutated_text: rumor,
    });
    const readout = () => projectWorldbookEntries(rev).map((e) => e.content).join('\n');
    rev.player_region_id = null;
    const away = readout();
    expect.soft(away).toContain('林薇');
    expect.soft(away).toContain('幕后底牌（仅限写手控场');
    expect.soft(away).toContain(secret);
    expect.soft(away).not.toMatch(/北巷地窖|夹层|七号库|暗中监视|码头将加收船费|封河|阔别重逢·林薇/);
    rev.player_region_id = 'reg_1';
    expect.soft(readout()).toContain(rumor);
    expect.soft(readout()).not.toContain('行会打算封河');
    const view = (immersive: boolean) => renderToString(h(CharactersPage, {
      revision: rev, immersive, memories: [], physiologyEnabled: false, focusEntityId: 'npc_1',
    }));
    expect(await view(true)).not.toMatch(/北巷地窖|夹层|七号库|销毁账页|暗中监视/);
    expect(await view(false)).toContain(secret);
    expect(npc.state.next_intent).toBe(secret);
    const repo = new MemoryWorldRepository();
    await repo.saveRevision(rev);
    const api = createWorldReadAPI(repo);
    const publicRumors = await api.getReachableRumors(rev.chat_id, undefined, { scope: 'public' });
    expect(publicRumors).toEqual((await api.getCurrentRevision(rev.chat_id, { scope: 'public' }))?.snapshot.rumors);
    expect(publicRumors.find((r) => r.rumor_id === 'fare')?.core_fact).toBe('');
    expect((await api.getReachableRumors(rev.chat_id)).find((r) => r.rumor_id === 'fare')?.core_fact).toBe('行会打算封河');
  });

  it('此刻页只在上帝视角展示当前分支本楼的幕后焦点，旧档的公开标记和残留焦点不作见闻', async () => {
    const rev = makeSeedRev();
    rev.snapshot.last_round_highlights = ['旧楼残留的暗号'];
    const region = rev.snapshot.entities.find((e) => e.entity_id === rev.player_region_id)!;
    region.visibility = 'secret';
    const letter = rev.snapshot.entities.find((e) => e.entity_id === 'npc_1')!.state.proactive_reach!;
    letter.message = '在' + region.name + '碰面';
    const scene = SceneRecordSchema.parse({
      scene_id: 'scn', chat_id: rev.chat_id, rev_id: rev.rev_id, kind: 'round_note',
      title: '幕后', summary: '密信', narrative_markdown: '密信已毁', created_at: 1,
      visibility: 'public', focal_highlights: ['密信已毁'],
    });
    const view = (immersive: boolean, scenes = [scene]) => renderToString(h(NowPage, {
      revision: rev, scenes, immersive, busy: false, skillsEnabled: false,
      bootstrapCatalog: null, bootstrapSelectedKeys: [], bootstrapExcludedReasons: {},
      bootstrapAiBusy: false, bootstrapHasSavedSelection: false, bootstrapBatchChars: 1000,
      bootstrapResumeInfo: null, unprocessedAiFloors: [],
    }));
    const other = { ...scene, rev_id: 'other', focal_highlights: ['别的分支'] };
    const publicPage = await view(true);
    expect.soft(publicPage).not.toMatch(/>本轮焦点<|旧楼残留|密信已毁/);
    expect.soft(publicPage).not.toContain(region.name);
    const god = await view(false, [other, scene]);
    expect.soft(god).toContain('密信已毁');
    expect.soft(god).toContain(region.name);
    expect.soft(god).not.toMatch(/旧楼残留|别的分支/);
    expect.soft(await view(false, [other])).not.toContain('>本轮焦点<');
    expect.soft(await view(false, [{ ...scene, focal_highlights: [] }])).not.toContain('>本轮焦点<');
    rev.stage2_status = 'skipped';
    expect.soft(await view(false)).not.toContain('>本轮焦点<');
  });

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

    const head = await repo.getRevision((await repo.getChat('c1'))!.head_rev_id!);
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

  it('幕后双轨时间累加器：10分钟/楼攒满30分钟才演，忽视按2小时步进且大跳封顶', () => {
    // 0 分钟完全静止
    const s0 = advanceBackstageClock({
      prevClock: undefined,
      timeSpanHours: 0,
      prevStoryDay: 1,
      storyDay: 1,
      hasUrgentEvent: false,
    });
    expect(s0.shouldRunStage2).toBe(false);
    expect(s0.pendingHours).toBe(0);
    expect(s0.rhythmSteps).toBe(0);

    // 连续 3 楼每楼 10 分钟（0.17h）：第 1/2 楼跳过并暂存，第 3 楼攒满 0.51h 触发 Stage 2 且 rhythm_hours 持续保留
    const f1 = advanceBackstageClock({
      prevClock: s0.clockIfSkipped,
      timeSpanHours: 0.17,
      prevStoryDay: 1,
      storyDay: 1,
      hasUrgentEvent: false,
    });
    expect(f1.shouldRunStage2).toBe(false);
    expect(f1.clockIfSkipped).toEqual({ pending_hours: 0.17, rhythm_hours: 0.17 });

    const f2 = advanceBackstageClock({
      prevClock: f1.clockIfSkipped,
      timeSpanHours: 0.17,
      prevStoryDay: 1,
      storyDay: 1,
      hasUrgentEvent: false,
    });
    expect(f2.shouldRunStage2).toBe(false);
    expect(f2.clockIfSkipped).toEqual({ pending_hours: 0.34, rhythm_hours: 0.34 });

    const f3 = advanceBackstageClock({
      prevClock: f2.clockIfSkipped,
      timeSpanHours: 0.17,
      prevStoryDay: 1,
      storyDay: 1,
      hasUrgentEvent: false,
    });
    expect(f3.shouldRunStage2).toBe(true);
    expect(f3.stage2SpanHours).toBe(0.51);
    // 才过了 0.51 小时，绝不记忽视步，且 rhythm_hours 保留不随 Stage 2 清零
    expect(f3.rhythmSteps).toBe(0);
    expect(f3.clockAfterStage2).toEqual({ pending_hours: 0, rhythm_hours: 0.51 });

    // 再经过 1.6 小时（累计 rhythm=2.11h），记 1 步并留余数 0.11h
    const f4 = advanceBackstageClock({
      prevClock: f3.clockAfterStage2,
      timeSpanHours: 1.6,
      prevStoryDay: 1,
      storyDay: 1,
      hasUrgentEvent: false,
    });
    expect(f4.shouldRunStage2).toBe(true);
    expect(f4.rhythmSteps).toBe(1);
    expect(f4.clockAfterStage2).toEqual({ pending_hours: 0, rhythm_hours: 0.11 });

    // 跨 3 天大跳 72 小时：跨日单跳封顶 2 步，并清空余数防下一楼连环扣分
    const jump = advanceBackstageClock({
      prevClock: { pending_hours: 0.2, rhythm_hours: 0.2 },
      timeSpanHours: 72,
      prevStoryDay: 1,
      storyDay: 4,
      hasUrgentEvent: false,
    });
    expect(jump.shouldRunStage2).toBe(true);
    expect(jump.stage2SpanHours).toBe(72.2);
    expect(jump.rhythmSteps).toBe(2);
    expect(jump.clockAfterStage2).toEqual({ pending_hours: 0, rhythm_hours: 0 });
  });

  it('召回查询按完整楼层分层构建：绝不截断超长正文，短提问自动多带前情指代', () => {
    const longBodyA = '雨夜码头旧事：' + '甲'.repeat(2500) + '结尾标记A。';
    const longBodyB = '茶馆对谈：' + '乙'.repeat(2500) + '结尾标记B。';
    const bundleNormal = buildRecallQueriesFromMessages([
      { isUser: true, text: '先去码头看看吧，顺便找那把红伞。' },
      { isUser: false, text: longBodyA },
      { isUser: true, text: '我回到茶馆，问林薇关于那把红伞的来历。' },
      { isUser: false, text: longBodyB },
    ]);
    // 绝不截断超过 4000 字的完整消息
    expect(bundleNormal.scanText.length).toBeGreaterThan(5000);
    expect(bundleNormal.scanText).toContain('结尾标记A。');
    expect(bundleNormal.scanText).toContain('结尾标记B。');
    expect(bundleNormal.fullContextQuery).toContain('【近期承接剧情（含上一轮正文埋下的线头、日程与互动）】');
    expect(bundleNormal.fullContextQuery).toContain('【最新正文，尚无新的玩家行动】');
    expect(bundleNormal.fullContextQuery).toContain('结尾标记A。');
    // 最近一条正文没有新输入，不冒充玩家要求。
    expect(bundleNormal.focusedQuery).toContain('结尾标记B。');
    expect(bundleNormal.focusedQuery).not.toContain('结尾标记A。');

    // 短消息也独立检索，指代交由带完整前情的语义判断。
    const bundleShort = buildRecallQueriesFromMessages([
      { isUser: true, text: '前前楼话题' },
      { isUser: false, text: '上一轮的关键线索：老王藏在后山破庙。' },
      { isUser: false, text: '她轻轻点头，没有多言。' },
      { isUser: true, text: '好，那我现在就去找他。' },
    ]);
    expect(bundleShort.fullContextQuery).toContain('老王藏在后山破庙');
    expect(bundleShort.fullContextQuery).toContain('【本轮玩家行动与推进意图】');
    expect(bundleShort.focusedQuery).not.toContain('老王藏在后山破庙');
    expect(bundleShort.focusedQuery).toContain('好，那我现在就去找他。');
    expect(bundleShort.focusedQuery).not.toContain('前前楼话题');
  });

  it('铭刻记忆直通主 AI 且 L3 超时不清空目录与 L1，同楼 chronicle/episodic 自动防双写', async () => {
    const repo = new MemoryWorldRepository();
    const rev = makeSeedRev('c_pin');
    await repo.saveChat({ ...createDefaultChatMeta('c_pin', '铭刻测试'), head_rev_id: rev.rev_id });
    await repo.saveRevision(rev, true);

    const mkMem = (partial: Partial<MemoryRecord>): MemoryRecord => ({
      memory_id: makeId('mem'),
      chat_id: 'c_pin',
      kind: 'chronicle',
      owner_ids: ['npc_lin'],
      entity_ids: ['npc_lin'],
      focal_entity_ids: ['npc_lin'],
      concepts: ['约定'],
      open_hooks: [],
      summary: '普通纪要',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '第 1 楼正面剧情纪要',
      visibility: 'public',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: rev.rev_id,
      invalidated_rev_ids: [],
      content_hash: hashText(partial.summary ?? '普通纪要'),
      story_time: '第1天',
      story_day: 1,
      created_at: Date.now(),
      ...partial,
    });

    const pinnedMem = mkMem({
      memory_id: 'mem_pin_1',
      kind: 'pinned',
      summary: '林薇与主角立下生死同盟，绝不背叛彼此',
      key_dialogue: '无论发生什么，我都站你这边。',
      pinned: true,
      salience: 'milestone',
    });
    const oldChronicle = mkMem({
      memory_id: 'mem_chr_1',
      kind: 'chronicle',
      summary: '在码头捡到一只刻着青鸾纹的青铜钥匙',
      created_rev_id: rev.rev_id,
      reveal_order: 0,
    });
    await repo.upsertMemories([pinnedMem, oldChronicle]);

    // 模拟 L3 接口报错降级，验证依然完整返回 pinnedMemories + chronicleIndex + L1 召回
    const failingFetch = vi.fn(async () => new Response('rate limit', { status: 500 }));
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 1, completion: 1, cached: 0 } }),
      memoryConfig: {
        decisions: {
          baseUrl: 'https://example.test/v1beta',
          keysRaw: 'k1',
          model: 'gemini-decisions',
          minScore: 1.8,
        },
      },
      fetchFn: failingFetch as unknown as typeof fetch,
    });

    const ctx = await engine.prepareMainAiContext('c_pin', '今天天气真好，顺便找找青铜钥匙', {
      l3Query: '【本轮最新消息（核心聚焦）】\n今天天气真好，顺便找找青铜钥匙',
    });
    expect(ctx.pinnedMemories.map((m) => m.memory_id)).toEqual(['mem_pin_1']);
    expect(ctx.chronicleIndex.map((m) => m.memory_id)).toContain('mem_chr_1');
    expect(ctx.mode).toBe('fallback_local');

    const wb = projectWorldbookEntries(rev, {
      pinnedMemories: ctx.pinnedMemories,
      chronicleIndex: ctx.chronicleIndex,
      recalledMemories: [pinnedMem, oldChronicle],
    });
    const pinnedEntry = wb.find((e) => e.id === 'pinned_memories');
    expect(pinnedEntry?.constant).toBe(true);
    expect(pinnedEntry?.content).toContain('林薇与主角立下生死同盟');
    expect(pinnedEntry?.content).toContain('无论发生什么，我都站你这边。');
    // recalled_memories 不重复塞入已常驻的铭刻记忆
    const recalledEntry = wb.find((e) => e.id === 'recalled_memories');
    expect(recalledEntry?.content).not.toContain('林薇与主角立下生死同盟');

    // 文字相似不能抹掉个人亲历，只有同轮完全相同的重复提交才合并
    const chr = mkMem({
      memory_id: 'm_c',
      kind: 'chronicle',
      summary: '林薇在医馆后院把古镜交给了主角',
      created_rev_id: 'rev_same',
    });
    const dupEp = mkMem({
      memory_id: 'm_e',
      kind: 'episodic',
      source_type: 'witnessed',
      summary: '林薇在医馆后院将古镜交给主角',
      created_rev_id: 'rev_same',
    });
    const rec = reconcileIncomingMemories([], [{ record: chr }, { record: dupEp }, { record: { ...dupEp, memory_id: 'dup' } }], 'rev_same');
    expect(rec.toUpsert.map((m) => m.memory_id)).toEqual(['m_c', 'm_e']);
  });

  it('幕后纪要默认保密防沉浸剧透，Stage 1 先发刷新事件，手动补录记忆自动匹配实体并支持向量预热', async () => {
    const repo = new MemoryWorldRepository();
    const seed = makeSeedRev('c_s1s2');
    // 增加一位未在场 NPC 供 Stage 2 推演
    seed.snapshot.entities.push({
      entity_id: 'npc_shen',
      kind: 'npc',
      name: '沈砚',
      aliases: [],
      identity_anchor: '漕帮少东家',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: 'reg_1',
        location_detail: '码头货栈',
        doing: '清点货单',
        mood_state: '警惕',
        next_intent: '核查夜船账目',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    await repo.saveChat({ ...createDefaultChatMeta('c_s1s2', '全链路验证'), head_rev_id: seed.rev_id });
    await repo.saveRevision(seed, true);

    let callIdx = 0;
    const llm: LlmCaller = async () => {
      callIdx++;
      if (callIdx === 1) {
        return {
          content: JSON.stringify({
            story_time: '第1天 21:00',
            time_span_hours: 2,
            player_location: '青石镇 / 医馆',
            presence_map: [{ name: '林薇', mode: 'on_scene', interaction_kind: 'private' }],
            on_scene_updates: [{ name: '林薇', doing: '整理药柜' }],
            chronicle_entry: {
              summary: '主角在医馆与林薇核对药方',
              detail: '两人核对了几味罕见草药的去向。',
              salience: 'normal',
            },
          }),
          tool_calls: [],
          usage: { prompt: 100, completion: 50, cached: 0 },
        };
      }
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc_1',
            type: 'function',
            function: {
              name: 'commit_world_delta',
              arguments: JSON.stringify({
                narrative_note: '沈砚 → 暗中扣下夜船账册 → 发现一笔异常私盐去向',
                focal_highlights: ['沈砚扣下夜船账册'],
                entity_updates: [{ entity_id: 'npc_shen', name: '沈砚', doing: '暗查私盐账目' }],
              }),
            },
          },
        ],
        usage: { prompt: 100, completion: 50, cached: 0 },
      };
    };

    const embedFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ data: [{ index: 0, embedding: [0.5, 0.5, 0.5, 0.5] }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    const engine = new WorldEngine({
      repo,
      llm,
      memoryConfig: {
        embedding: { baseUrl: 'https://embed.test/v1', apiKey: 'k', model: 'emb-1' },
      },
      fetchFn: embedFetch as unknown as typeof fetch,
    });

    const stage1Events: number[] = [];
    engine.events.on('stage1:committed', (p) => stage1Events.push(p.floor));

    const round = await engine.runRound({
      chatId: 'c_s1s2',
      floor: 2,
      swipeId: 0,
      latestReply: '我在医馆陪林薇核对药方，外头下着细雨，一转眼两个时辰过去。',
    });
    expect(stage1Events).toEqual([2]);
    // round_note 必须为 secret，防止沉浸见闻模式在首页被剧透
    expect(round.scene?.kind).toBe('round_note');
    expect(round.scene?.visibility).toBe('secret');

    // 手动补录提到一个人只关联检索，不能判定她知情
    const manual = await engine.addManualMemory('c_s1s2', {
      summary: '林薇悄悄把医馆后门钥匙留给了主角',
      pinned: true,
    });
    expect(manual?.owner_ids).toEqual([]);
    expect(manual?.entity_ids).toContain('npc_1');

    // 显式调用后台预热：再次预热同一批记忆时命中缓存（0 新增）
    const prewarmed1 = await prewarmMemoryVectors({
      chatId: 'c_s1s2',
      repo,
      memories: [manual!],
      config: { embedding: { baseUrl: 'https://embed.test/v1', apiKey: 'k', model: 'emb-1' } },
      fetchFn: embedFetch as unknown as typeof fetch,
    });
    expect(prewarmed1).toBeGreaterThanOrEqual(0);
    const prewarmed2 = await prewarmMemoryVectors({
      chatId: 'c_s1s2',
      repo,
      memories: [manual!],
      config: { embedding: { baseUrl: 'https://embed.test/v1', apiKey: 'k', model: 'emb-1' } },
      fetchFn: embedFetch as unknown as typeof fetch,
    });
    expect(prewarmed2).toBe(0);
  });

  it('活世界五项机制闭环：因果回声轮转、戏剧张弛节奏、事后物证余痕、群体风评与成长留痕门控', async () => {
    const rev = makeSeedRev('c_living');
    rev.story_day = 10;
    rev.story_order = 12;
    rev.snapshot.entities.push({
      entity_id: 'fac_dock',
      kind: 'faction',
      name: '漕帮',
      aliases: [],
      identity_anchor: '水路商帮',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 2,
      last_mentioned_day: 2,
      state: {
        location_region_id: 'reg_1',
        location_detail: '码头',
        doing: '整顿水路货船',
        mood_state: '警惕',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    // 群体风评：地区与组织对主角的公开风评
    rev.snapshot.relations.push(
      {
        from_id: 'reg_1',
        to_id: 'PLAYER',
        relation_type: '义气',
        summary: '曾在洪水夜帮渡口救人',
        tags: [],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'fac_dock',
        to_id: 'PLAYER',
        relation_type: '忌惮',
        summary: '坏过一次私盐买卖，不好惹',
        tags: [],
        modifiers: [],
        history_points: [],
      },
    );
    // 事后物证：近 3 天内刚完结的保密暗线保留残迹；4 天前完结的已消散
    rev.snapshot.threads.push(
      {
        thread_id: 'T_recent_done',
        kind: 'world_plot',
        owner_id: 'fac_dock',
        counterparty_ids: [],
        location_region_id: 'reg_1',
        title: '夜运私货',
        content: '昨晚秘密转移了箱子',
        frozen: false,
        visibility: 'secret',
        status: 'completed',
        due_day: null,
        external_sign: '码头的旧货栈门锁被撬坏，地上撒着细碎盐粒',
        ended_day: 8,
        last_progress_time: '第8天',
      },
      {
        thread_id: 'T_old_done',
        kind: 'world_plot',
        owner_id: 'fac_dock',
        counterparty_ids: [],
        location_region_id: 'reg_1',
        title: '旧日密会',
        content: '早已结束',
        frozen: false,
        visibility: 'secret',
        status: 'completed',
        due_day: null,
        external_sign: '应当消散的旧痕迹',
        ended_day: 4,
        last_progress_time: '第4天',
      },
    );
    // 成长留痕投影到绿灯
    rev.snapshot.entities[1].scars = ['雨夜救人后落下左手旧疾'];

    const wb = projectWorldbookEntries(rev);
    const overview = wb.find((e) => e.id === 'overview');
    expect(overview?.content).toContain('此地对你的风评：义气·曾在洪水夜帮渡口救人');
    expect(overview?.content).toContain('对你的风评:忌惮·坏过一次私盐买卖，不好惹');
    expect(overview?.content).toContain('近期残迹：码头的旧货栈门锁被撬坏，地上撒着细碎盐粒');
    expect(overview?.content).not.toContain('应当消散的旧痕迹');

    const linDetail = wb.find((e) => e.id === 'detail:npc_1');
    expect(linDetail?.content).toContain('经历留痕：雨夜救人后落下左手旧疾');

    // 因果回声轮转与戏剧张弛节奏
    const mkOldMem = (id: string, order: number, summary: string, extra?: Partial<MemoryRecord>): MemoryRecord => ({
      memory_id: id,
      chat_id: 'c_living',
      kind: 'episodic',
      owner_ids: ['npc_1'],
      entity_ids: ['npc_1'],
      focal_entity_ids: ['npc_1'],
      concepts: [],
      open_hooks: [],
      summary,
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '旧事',
      visibility: 'public',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: order,
      created_rev_id: rev.rev_id,
      invalidated_rev_ids: [],
      content_hash: hashText(summary),
      story_time: `第${order}天`,
      story_day: order,
      created_at: order,
      ...extra,
    });
    const memPool = [
      mkOldMem('m_hook1', 2, '旧账一：未解的青铜印信来源', { open_hooks: ['青铜印信下落'] }),
      mkOldMem('m_miss1', 3, '[错过] 爽约未去渡口接应药船', { concepts: ['错过'] }),
      mkOldMem('m_mile1', 4, '曾在古庙立下互保之约', { salience: 'milestone' }),
      mkOldMem('m_recent', 11, '刚刚喝茶聊天', { salience: 'high' }),
    ];
    const echoesA = pickConsequenceEchoes(memPool, { storyOrder: 12, maxItems: 2 });
    const echoesB = pickConsequenceEchoes(memPool, { storyOrder: 13, maxItems: 2 });
    expect(echoesA.map((m) => m.memory_id)).not.toContain('m_recent');
    expect(echoesA).toHaveLength(2);
    expect(echoesA[0].memory_id).not.toBe(echoesB[0].memory_id);

    // 过夜仅提前提醒知情者尚未了结的事，已在热记忆出现的内容不再重复。
    const patrol = mkOldMem('m_patrol', 1, '林薇亲眼见过校门巡查', {
      open_hooks: ['明早取回暂扣的车证'], salience: 'normal', visibility: 'secret',
      invalidated_rev_ids: ['other_ending'],
    });
    const ordinary = mkOldMem('m_news', 1, '学校公布了比赛结果');
    const nextDay = { storyOrder: 2, storyDay: 2, ancestorRevIds: new Set([rev.rev_id]) };
    expect(pickConsequenceEchoes([patrol, ordinary], nextDay)).toEqual([patrol]);
    expect(pickConsequenceEchoes([patrol], { ...nextDay, storyDay: 1 })).toEqual([]);
    expect(pickConsequenceEchoes([patrol], { ...nextDay, storyDay: null })).toEqual([]);
    expect(pickConsequenceEchoes([{ ...patrol, story_day: null }], nextDay)).toEqual([]);
    expect(pickConsequenceEchoes([ordinary], { ...nextDay, storyOrder: 3 })).toEqual([]);
    expect(pickConsequenceEchoes([ordinary], { ...nextDay, storyOrder: 4 })).toEqual([ordinary]);
    expect(pickConsequenceEchoes([{ ...patrol, reveal_order: 2 }], nextDay)).toEqual([]);
    expect(pickConsequenceEchoes([{ ...patrol, created_rev_id: 'other' }], nextDay)).toEqual([]);
    expect(pickConsequenceEchoes([{ ...patrol, invalidated_rev_ids: [rev.rev_id] }], nextDay)).toEqual([]);
    expect(pickConsequenceEchoes([patrol], { ...nextDay, excludeIds: new Set([patrol.memory_id]) })).toEqual([]);

    // 长期平静 -> brewing；密集高烈度 -> respite
    rev.snapshot.last_major_change_day = 4;
    const pacingCalm = assessNarrativePacing(rev.snapshot, memPool, { storyDay: 10, storyOrder: 12 });
    expect(pacingCalm.phase).toBe('brewing');

    rev.snapshot.metrics.push({
      metric_id: 'met_1',
      name: '巡防压力',
      kind: 'pressure',
      value: 60,
      trend: 'falling',
      region_id: 'reg_1',
      faction_id: null,
      visibility: 'public',
      rationale: '',
      last_burst_day: 9,
    });
    const heavyMems = [
      ...memPool,
      mkOldMem('m_heavy', 11, '某人正式破局离开', { major_change: true, concepts: ['主动离开'] }),
    ];
    expect(assessNarrativePacing(rev.snapshot, [{ ...heavyMems.at(-1)!, major_change: false }],
      { storyDay: 10, storyOrder: 12 }).phase).toBe('steady');
    const pacingHot = assessNarrativePacing(rev.snapshot, heavyMems, { storyDay: 10, storyOrder: 12 });
    expect(pacingHot.phase).toBe('respite');

    // Stage 2 Turn 0 正确收到组织风评边、因果回声与节奏定调
    const factionChat = createDefaultChatMeta('c_living', '测试');
    factionChat.switches.faction_turn = true;
    const s2Msgs = buildStage2Turn0Messages({
      chat: factionChat,
      snapshot: rev.snapshot,
      storyTime: '第10天',
      storyDay: 10,
      storyOrder: 12,
      timeSpanHours: 2,
      focusNpcIds: ['npc_1'],
      hotMemories: [],
      consequenceEchoes: echoesA,
      pacingSignal: pacingHot,
    });
    const turn0Text = s2Msgs[1].content ?? '';
    expect(turn0Text).toContain('漕帮 → 主角[忌惮]');
    expect(turn0Text).toContain('【过往因果回声');
    expect(turn0Text).toContain('余波善后');

    // 成长留痕 Stage 2 代码硬门控 + 上限 3 条去重
    const blocked = applyWorldDelta(
      rev.snapshot,
      {
        narrative_note: '日常',
        focal_highlights: [],
        voice_snippets: [],
        entity_updates: [{ name: '林薇', add_scar: '普通买菜后变得疑神疑鬼' }],
        thread_ops: [],
        metric_ops: [],
        rumor_ops: [],
        disclosure_ops: [],
        memory_appends: [],
        reflections: [],
        social_relation_ops: [],
        autonomous_relation_ops: [],
        knowledge_propagations: [],
        clue_ops: [],
      },
      {
        chatId: 'c_living',
        revId: 'r_gate',
        floor: 3,
        storyTime: '第10天',
        storyDay: 10,
        storyOrder: 13,
        stanceEnabled: true,
        scarEligibleEntityIds: new Set<string>(),
      },
    );
    expect(blocked.notes.some((n) => n.includes('成长留痕门控拦截'))).toBe(true);
    expect(blocked.snapshot.entities[1].scars).toEqual(['雨夜救人后落下左手旧疾']);

    const allowed = applyWorldDelta(
      rev.snapshot,
      {
        narrative_note: '拐点',
        focal_highlights: [],
        voice_snippets: [],
        entity_updates: [{ name: '林薇', add_scar: '遭背叛后不再轻信他人誓言' }],
        thread_ops: [],
        metric_ops: [],
        rumor_ops: [],
        disclosure_ops: [],
        memory_appends: [],
        reflections: [],
        social_relation_ops: [],
        autonomous_relation_ops: [],
        knowledge_propagations: [],
        clue_ops: [],
      },
      {
        chatId: 'c_living',
        revId: 'r_ok',
        floor: 3,
        storyTime: '第10天',
        storyDay: 10,
        storyOrder: 13,
        stanceEnabled: true,
        scarEligibleEntityIds: new Set(['npc_1']),
      },
    );
    expect(allowed.snapshot.entities[1].scars).toContain('遭背叛后不再轻信他人誓言');

    // 手动更新世界观基线与传讯速度不破坏 head_rev_id
    const repo = new MemoryWorldRepository();
    await repo.saveChat({ ...createDefaultChatMeta('c_living', '测试'), head_rev_id: rev.rev_id });
    await repo.saveRevision(rev, true);
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 1, completion: 1, cached: 0 } }),
    });
    const updatedChat = await engine.updateChatWorldBaseline('c_living', {
      world_baseline: '低魔古代河港世界，以驿马书信往来。',
      comm_speed: 'ancient',
    });
    expect(updatedChat?.world_baseline).toBe('低魔古代河港世界，以驿马书信往来。');
    expect(updatedChat?.comm_speed).toBe('ancient');
    expect(updatedChat?.head_rev_id).toBe(rev.rev_id);
  });

  it('隐秘 Bug 回归：空舞台时钟归零不污染新人、同楼新伏笔不误杀、手改知情人物清旧残留、小剧场认合并谱系', async () => {
    // 1. 空舞台（无幕后角色且无暗线）经过 10 小时后，时钟必须归零不污染后续新退幕后角色
    const repo = new MemoryWorldRepository();
    const soloSnap = createEmptySnapshot();
    soloSnap.entities.push({
      entity_id: 'npc_only',
      kind: 'npc',
      name: '林薇',
      aliases: [],
      identity_anchor: '医馆大夫',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 1,
      last_mentioned_day: 1,
      state: {
        location_region_id: null,
        location_detail: '医馆',
        doing: '喝茶',
        mood_state: '平静',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    const rev1: Revision = {
      rev_id: 'rev_solo_1',
      chat_id: 'c_solo',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天 08:00',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'h1',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1,
      snapshot: soloSnap,
    };
    await repo.saveChat({ ...createDefaultChatMeta('c_solo', '空舞台测试'), head_rev_id: rev1.rev_id });
    await repo.saveRevision(rev1, true);

    const engine = new WorldEngine({
      repo,
      llm: async () => ({
        content: JSON.stringify({
          story_time: '第1天 18:00',
          time_span_hours: 10,
          player_location: '医馆',
          presence_map: [{ name: '林薇', mode: 'on_scene', interaction_kind: 'private' }],
          on_scene_updates: [{ name: '林薇', doing: '收拾诊桌' }],
        }),
        tool_calls: [],
        usage: { prompt: 50, completion: 30, cached: 0 },
      }),
    });
    const rSolo = await engine.runRound({
      chatId: 'c_solo',
      floor: 2,
      swipeId: 0,
      latestReply: '两人从早聊到傍晚，整整十个小时过去。',
    });
    expect(rSolo.revision.stage2_status).toBe('skipped');
    expect(rSolo.revision.snapshot.backstage_clock).toEqual({ pending_hours: 0, rhythm_hours: 0 });

    // 2. 同楼 chronicle 有长 full_text 时，不误杀携带独立新伏笔的局部 witnessed episodic 记忆
    const chrLong: MemoryRecord = {
      memory_id: 'm_chr_long',
      chat_id: 'c_solo',
      kind: 'chronicle',
      owner_ids: ['npc_only'],
      entity_ids: ['npc_only'],
      focal_entity_ids: ['npc_only'],
      concepts: ['医馆'],
      open_hooks: [],
      summary: '主角在医馆喝茶闲聊并帮忙整理药柜',
      full_text: '午后两人在医馆喝茶闲聊，林薇顺手接过茶杯时注意到主角袖口沾着一点暗红血迹，但并未点破。',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '第 2 楼正面剧情纪要',
      visibility: 'public',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: 2,
      created_rev_id: 'rev_x',
      invalidated_rev_ids: [],
      content_hash: hashText('chr_long'),
      story_time: '第1天 18:00',
      story_day: 1,
      created_at: 2,
    };
    const epDetail: MemoryRecord = {
      ...chrLong,
      memory_id: 'm_ep_detail',
      kind: 'episodic',
      summary: '林薇注意到主角袖口沾着暗红血迹',
      full_text: undefined,
      open_hooks: ['袖口血迹来历'],
      content_hash: hashText('ep_detail'),
    };
    const rec = reconcileIncomingMemories([], [{ record: chrLong }, { record: epDetail }], 'rev_x');
    expect(rec.toUpsert.map((m) => m.memory_id)).toEqual(['m_chr_long', 'm_ep_detail']);

    // 3. updateMemory 显式修改 owner_ids 时，彻底清除被移除人物的 entity_ids 残留
    await repo.upsertMemories([chrLong]);
    await engine.updateMemory('c_solo', 'm_chr_long', {
      summary: '在码头独处听风',
      full_text: '',
      owner_ids: [],
    });
    const afterUpd = (await repo.listMemories('c_solo')).find((m) => m.memory_id === 'm_chr_long');
    expect(afterUpd?.owner_ids).toEqual([]);
    expect(afterUpd?.entity_ids).not.toContain('npc_only');
  });
});
