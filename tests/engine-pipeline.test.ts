import { describe, expect, it, vi } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import { WorldEngine, stripReplyTags } from '@/engine/pipeline';
import { buildRecallQueriesFromMessages, createRecallLifecycle } from '@/engine/main-recall';
import { applyManualEntityMerge } from '@/engine/manual-ops';
import { buildFloorRangePayload, floorBoundary } from '@/engine/floors';
import { applyWorldDelta } from '@/rules/world-rules';
import { projectWorldbookEntries, renderMemoryPrompt } from '@/projection/worldbook';
import { createWorldReadAPI } from '@/director-bridge/api';
import {
  createOpenAiCaller,
  extractTokenUsage,
  fetchModelList,
  formatMessagesForModel,
  type LlmRequest,
  type LlmResponse,
} from '@/engine/llm-client';
import { buildStage1Messages, buildStage2Tools, buildStage2Turn0Messages } from '@/engine/prompts';
import { applyVisibleMessageWindow, applyWorldInjection, syncWorldbookEntries } from '@/host/st-host';
import { GlobalSettingsSchema, MemoryRecordSchema, RevisionSchema, WorldDeltaSchema, createDefaultChatMeta, createEmptySnapshot, hashText, parseStoryDay } from '@/storage/schema';

describe('主 AI 召回与注入', () => {
  async function setup() {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw new Error('无需模型'); } });
    const rev = RevisionSchema.parse({
      chat_id: 'main-recall', rev_id: 'head', floor: 2, story_order: 251, created_at: 1, snapshot: {},
    });
    await repo.saveRevision(rev);
    const lifecycle = createRecallLifecycle(engine);
    const inject = vi.fn(async (_entries: ReturnType<typeof projectWorldbookEntries>) => true);
    const refresh = (runRecall: boolean) => lifecycle.begin(rev.chat_id, () => true).refresh({
      rev, query: buildRecallQueriesFromMessages([]), options: { runRecall },
      settings: GlobalSettingsSchema.parse({}), projectionOptions: async () => ({}), inject,
    });
    return { repo, engine, rev, inject, refresh };
  }

  it('最近一条纪要铭刻时，轻量与完整刷新都保留其余 250 条目录', async () => {
    const { repo, rev, refresh, inject } = await setup();
    const rows = Array.from({ length: 251 }, (_, i) => MemoryRecordSchema.parse({
      chat_id: rev.chat_id, memory_id: 'm' + i, created_rev_id: rev.rev_id, created_at: i + 1,
      kind: 'chronicle', summary: '纪要第' + i + '条', content_hash: String(i), source_type: 'witnessed',
      reveal_order: i + 1, pinned: i === 250,
    }));
    await repo.upsertMemories(rows);
    await refresh(false);
    await refresh(true);
    expect(inject).toHaveBeenCalledTimes(2);
    for (const [entries] of inject.mock.calls) {
      const index = entries.find(e => e.id === 'chronicle_index')!.content.split('\n').slice(1);
      expect(index).toHaveLength(250);
      expect(index[0]).toContain(rows[0].summary);
      expect(index[249]).toContain(rows[249].summary);
      expect(entries.find(e => e.id === 'pinned_memories')?.content).toContain(rows[250].summary);
    }
  });

  it('旧召回迟到时不停止新时钟，不写回结果，只有新召回发出一次结束', async () => {
    const { engine, rev, refresh, inject } = await setup();
    const result = await engine.prepareMainAiContext(rev.chat_id, '');
    const pending: Array<() => void> = [];
    vi.spyOn(engine, 'prepareMainAiContext').mockImplementation((_id, _query, options) =>
      new Promise(resolve => pending.push(() => {
        options?.onProgress?.('结果就绪');
        resolve(result);
      })));
    const ticks: string[] = [];
    engine.events.on('recall:progress', e => ticks.push(e.active ? e.stage! : '停止'));
    const updated = vi.fn();
    engine.events.on('recall:updated', updated);
    const first = refresh(true), second = refresh(true);
    pending[0]();
    await first;
    expect(ticks).toEqual(['准备查记忆', '准备查记忆']);
    expect(inject).not.toHaveBeenCalled();
    expect(updated).not.toHaveBeenCalled();
    pending[1]();
    await second;
    expect(ticks).toEqual(['准备查记忆', '准备查记忆', '结果就绪', '停止']);
    expect(inject).toHaveBeenCalledTimes(1);
    expect(updated).toHaveBeenCalledTimes(1);
  });

  it('未传到本地的风声不能用来外查，原文也不进入目录、铭刻和本地兜底', async () => {
    const repo = new MemoryWorldRepository(), chatId = 'hidden-rumor';
    const hidden = '北港密道将在子时开放';
    const rev = RevisionSchema.parse({
      rev_id: 'r1', chat_id: chatId, floor: 1, story_order: 1, story_day: 1, created_at: 1,
      snapshot: { rumors: [{
        rumor_id: 'secret', core_fact: hidden, mutated_text: '听说' + hidden, earliest_reveal_day: 3,
      }] },
    });
    const memories = [hidden, '南港卸货', '南港收船', '南港关门'].map((summary, i) => MemoryRecordSchema.parse({
      chat_id: chatId, memory_id: 'm' + i, created_rev_id: rev.rev_id, created_at: i + 1,
      kind: 'chronicle', summary, content_hash: hashText(summary), source_type: 'witnessed', pinned: i === 0,
    }));
    await repo.commitRound({ revision: rev, memories });
    const fetchFn = vi.fn<typeof fetch>(async () => { throw new Error('不应外查'); });
    const engine = new WorldEngine({ repo, llm: async () => { throw new Error('无需模型'); }, fetchFn,
      memoryConfig: { embedding: { baseUrl: 'https://unit.invalid', apiKey: '', model: 'embedding' } },
    });
    const full = await engine.prepareMainAiContext(chatId, hidden, {
      indexLimit: 2, recentIndexFixed: 1, detailLimit: 1, recentDetailFixed: 0, skipRecentChronicles: 0,
    });
    const local = await engine.prepareMainAiContextLocalFallback(chatId, rev, hidden, '超时');
    expect(fetchFn).not.toHaveBeenCalled();
    expect(full.chronicleIndex).toHaveLength(2);
    for (const result of [full, local]) {
      expect(result.pinnedMemories).toEqual([]);
      expect(JSON.stringify(result)).not.toContain(hidden);
    }
  });

  it('只启用立场时保留立场事件，移除恋爱指令、选项和输出字段', () => {
    const chat = createDefaultChatMeta('stance');
    Object.assign(chat.switches, { stance: true, romance_auto: false, physiology: false, skills: false, faction_turn: false });
    const text = buildStage1Messages({
      chat, baseSnapshot: createEmptySnapshot(), previousStoryTime: '', previousStoryDay: null,
      userInput: '', latestReply: '故人再次登门。',
    }).map(m => m.content).join('\n');
    expect(text).toContain('stance_events');
    for (const part of ['恋爱', 'romance_events', '暧昧', 'player_gender']) {
      expect(text).not.toContain(part);
    }
  });
});

describe('手动合档', () => {
  it('禁止自合并；保留目标的保密锁、来源别名和原始版本', () => {
    const rev = RevisionSchema.parse({
      rev_id: 'before', chat_id: 'merge', floor: 2, story_order: 1, created_at: 1,
      snapshot: { entities: [
        { entity_id: 'src', kind: 'npc', name: '旅人', aliases: ['客人', 'PLAYER'] },
        { entity_id: 'dst', kind: 'npc', name: '林风', visibility: 'secret', locked_fields: ['visibility'] },
      ] },
    });
    expect(applyManualEntityMerge(rev, 'src', 'src')).toBeNull();
    const merged = applyManualEntityMerge(rev, 'src', 'dst')!;
    expect(merged.snapshot.entities).toHaveLength(1);
    expect(merged.snapshot.entities[0]).toMatchObject({
      entity_id: 'dst', visibility: 'secret', aliases: ['旅人', '客人'], merged_from_ids: ['src'],
    });
    expect(rev.snapshot.entities).toHaveLength(2);
    expect(rev.snapshot.entities[1].aliases).toEqual([]);
  });
});

describe('推演期间的聊天变更', () => {
  const usage = { prompt: 1, completion: 1, cached: 0 };

  it('手动重算沿用祖先之后的完整批次，切回时核验整批而非末楼', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => ({ usage, tool_calls: [], content: '{"story_time":"第1天"}' }) });
    const chatId = 'batch-restore';
    await engine.ensureChat(chatId);
    await repo.saveRevision(RevisionSchema.parse({
      chat_id: chatId, rev_id: 'opening', floor: 0, story_order: 0, created_at: 1, snapshot: createEmptySnapshot(),
    }));
    const messages = ['开场', '刷卡', '上车', '等候', '到站'].map((text, floor) => ({ text, floor, isUser: floor % 2 === 1 }));
    const pack = async () => {
      const chat = await engine.ensureChat(chatId);
      const { from } = floorBoundary(await repo.listRevisionHeaders(chatId), chat, 4);
      return buildFloorRangePayload(messages, from, 4);
    };
    const run = async () => (await engine.runRound({ chatId, floor: 4, swipeId: 0, ...await pack() })).revision;
    const first = await run();
    expect((await pack()).latestReply).toMatch(/刷卡[\s\S]*上车[\s\S]*到站/);
    const second = await run();
    expect(second.parent_rev_id).toBe('opening');
    expect(second.floor_content_hash).toBe(first.floor_content_hash);
    await engine.switchSwipe(chatId, 4, 1, messages);
    expect((await engine.switchSwipe(chatId, 4, 0, messages)).matched).toBe(true);
    messages[1].text = '投币';
    expect((await engine.switchSwipe(chatId, 4, 0, messages)).matched).toBe(false);
  });

  it('首次跨三天即使没有旧日序和时长也能触发纯宏观推演', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo,
      llm: async () => ({ usage, tool_calls: [], content: '{"story_time":"开元年间","days_elapsed":3}' }),
      backstageLlm: async () => ({ usage, tool_calls: [], content: '{"narrative_note":"港口开市。"}' }),
    });
    const chatId = 'first-jump';
    await engine.ensureChat(chatId);
    await repo.saveRevision(RevisionSchema.parse({
      chat_id: chatId, rev_id: 'root', floor: 0, story_order: 0, created_at: 1, story_day: null,
      snapshot: { threads: [{ thread_id: 'T1', kind: 'world_plot', title: '开市', content: '准备营业' }] },
    }));
    const result = await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '三天后。' });
    expect(result.revision).toMatchObject({ story_day: 4, stage2_status: 'ok' });
  });

  it('第六天切公历只推进一天，旧档不变，期限与生理时钟保持相对距离', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => ({
      usage, tool_calls: [], content: '{"story_time":"2025-01-01 12:00","days_elapsed":1}',
    }) });
    const chatId = 'calendar-switch';
    await engine.ensureChat(chatId);
    await engine.updateChatSwitches(chatId, { physiology: true, backstage_enabled: false });
    const prior = RevisionSchema.parse({
      chat_id: chatId, rev_id: 'six', floor: 2, story_order: 1, created_at: 1, story_day: 6, story_time: '第6天',
      snapshot: {
        last_faction_turn_day: 5, last_major_change_day: 4, protagonist: { status: '发烧', status_until_day: 8 },
        entities: [{ entity_id: 'n', name: '甲', kind: 'npc', gender: 'female', state: {}, last_mentioned_day: 6, revealed_at_day: 3,
          physiology: { conception_day: 0, last_checked_day: 6, last_intercourse_day: 0, pregnancy_week: 0 } }],
        threads: [{ thread_id: 'T1', kind: 'promise', title: '见面', content: '城门见', due_day: 9, last_progress_time: '第6天' },
          { thread_id: 'T2', kind: 'world_plot', title: '开市', content: '营业', status: 'completed', ended_day: 5 }],
        rumors: [{ rumor_id: 'r', core_fact: '事实', mutated_text: '传言', earliest_reveal_day: 8, created_day: 5 }],
        metrics: [{ metric_id: 'm', name: '水位', kind: 'pressure', value: 30, last_burst_day: 5 }],
        relations: [{ from_id: 'n', to_id: 'PLAYER', last_interaction_day: 5, last_stance_decay_day: 6, last_desire_decay_day: 6,
          modifiers: [{ modifier_id: 'mod', label: '旧事', expires_day: 10 }] }],
      },
    });
    await repo.saveRevision(prior);
    const original = await repo.getRevision('six');
    const { revision } = await engine.runRound({ chatId, floor: 4, swipeId: 0, latestReply: '次日见到日历。' });
    const day = parseStoryDay('2025-01-01')!;
    expect(revision.snapshot).toMatchObject({
      last_faction_turn_day: day - 2, last_major_change_day: day - 3, protagonist: { status_until_day: day + 1 },
      entities: [{ last_mentioned_day: day - 1, revealed_at_day: day - 4,
        physiology: { pregnancy_week: 1, conception_day: day - 7, last_checked_day: day, last_intercourse_day: day - 7 } }],
      threads: [{ due_day: day + 2, status: 'active' }, { ended_day: day - 2 }],
      rumors: [{ created_day: day - 2, earliest_reveal_day: day + 1, status: 'latent' }],
      metrics: [{ last_burst_day: day - 2 }],
      relations: [{ last_interaction_day: day - 2, modifiers: [{ expires_day: day + 3 }] }],
    });
    expect(await repo.getRevision('six')).toEqual(original);
  });

  it('可见楼号对齐滞后一楼与合批存档，正常与降级召回一致', async () => {
    const chatId = 'window', repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw new Error('无需模型'); } });
    await engine.ensureChat(chatId);
    for (const floor of [2, 6]) {
      await repo.saveRevision(RevisionSchema.parse({
        chat_id: chatId, rev_id: 'r' + floor, parent_rev_id: floor === 6 ? 'r2' : null,
        floor, story_order: floor, created_at: floor, snapshot: createEmptySnapshot(),
      }));
      await engine.addManualMemory(chatId, { summary: '纪要' + floor });
    }
    const head = (await repo.getRevision('r6'))!;
    const sourceChat = Array.from({ length: 10 }, (_, i) => ({ is_user: !!(i % 2), mes: String(i), is_system: i === 4 }));
    for (const [limit, oldest, expected] of [[2, 8, ['纪要2', '纪要6']], [4, 6, ['纪要2']]] as const) {
      const win = applyVisibleMessageWindow(sourceChat.filter(m => !m.is_system), { sourceChat, visibleMessageLimit: limit });
      expect(win.visibleFromFloor).toBe(oldest);
      const main = await engine.prepareMainAiContext(chatId, '', win);
      const local = await engine.prepareMainAiContextLocalFallback(chatId, head, '', '超时', 20, undefined, '', win.visibleFromFloor);
      for (const result of [main, local]) expect(result.recalledMemories.map(m => m.summary)).toEqual(expected);
    }
  });

  it('蓝灯刚爆发的公开事件不重复召回，过期后仍能查到结算记录', async () => {
    const chatId = 'erupted', repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw new Error('无需模型'); } });
    await engine.ensureChat(chatId);
    const rev = RevisionSchema.parse({ chat_id: chatId, rev_id: 'eruption', floor: 2, story_day: 1, story_order: 1, created_at: 1,
      snapshot: { threads: [{ thread_id: 'T1', title: '洪水', content: '河水上涨', kind: 'world_plot' }] } });
    const done = applyWorldDelta(rev.snapshot, WorldDeltaSchema.parse({ thread_ops: [{ op: 'complete', thread_id: 'T1', result: '封桥' }] }),
      { chatId, revId: rev.rev_id, floor: 2, storyDay: 1, storyTime: '第1天', storyOrder: 1, stanceEnabled: false });
    rev.snapshot = done.snapshot;
    await repo.saveRevision(rev);
    await repo.upsertMemories(done.memories);
    expect(projectWorldbookEntries(rev).map(e => e.content).join('')).toContain('【刚爆发】洪水');
    expect((await engine.prepareMainAiContext(chatId, '')).recalledMemories).toHaveLength(0);
    await repo.saveRevision({ ...rev, rev_id: 'later', parent_rev_id: rev.rev_id, story_day: 5, floor: 4 });
    expect((await engine.prepareMainAiContext(chatId, '')).recalledMemories[0].summary).toContain('封桥');
  });

  it('开元纪年从开场第 1 天起算，势力每过三天才再次行动', async () => {
    const chatId = 'kaiyuan';
    const opening = '开元二十二年十月十二日 14:48';
    const rounds = [
      { initial_story_time: opening, factions: [{ name: '漕帮', identity_anchor: '经营水运' }] },
      { story_time: '开元二十二年十月十二日 19:48', days_elapsed: 0, time_span_hours: 5 },
      { story_time: '十月十五日', days_elapsed: 3 },
      { story_time: '十月十七日', days_elapsed: 2 },
      { story_time: '十月十八日', days_elapsed: 1 },
    ];
    const repo = new MemoryWorldRepository();
    const turns: string[] = [];
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: JSON.stringify(rounds.shift()), tool_calls: [], usage }),
      backstageLlm: async ({ messages }) => {
        turns.push(JSON.stringify(messages));
        const headId = (await repo.getChat(chatId))?.head_rev_id;
        const head = headId ? await repo.getRevision(headId) : null;
        const factionId = head?.snapshot.entities.find((e) => e.name === '漕帮')?.entity_id ?? '';
        return {
          content: JSON.stringify({
            narrative_note: '漕帮完成例行清点。',
            faction_turn_ran: true,
            faction_decisions: [{ faction_id: factionId, actor_id: factionId, evidence: '漕帮完成例行清点。' }],
          }),
          tool_calls: [],
          usage,
        };
      },
    });
    await engine.ensureChat(chatId);
    await engine.updateChatSwitches(chatId, { faction_turn: true });
    const boot = await engine.bootstrapWorld({
      chatId, source: { charName: '长安', description: '漕帮经营水运', scenario: '', openingText: opening, entries: [] },
    });
    expect(boot.revision).toMatchObject({ floor: 0, story_day: 1 });
    const run = async (floor: number) => (await engine.runRound({ chatId, floor, swipeId: 0, latestReply: '行船日志' + floor })).revision;
    expect((await run(1)).snapshot.last_faction_turn_day).toBe(1);
    expect(await run(2)).toMatchObject({ story_day: 4, stage2_status: 'ok', snapshot: { last_faction_turn_day: 4 } });
    expect(await run(3)).toMatchObject({ story_day: 6, stage2_status: 'skipped', snapshot: { last_faction_turn_day: 4 } });
    expect(await run(4)).toMatchObject({ story_day: 7, stage2_status: 'ok', snapshot: { last_faction_turn_day: 7 } });
    expect(turns).toHaveLength(3);
    for (const prompt of turns) expect(prompt).toContain('势力博弈回合');
  });

  it('星历按钟点跨日，足够推演的时间也不会把仅被提及的待登场人物送到幕后', async () => {
    const chatId = 'star';
    const rounds = [
      { initial_story_time: '星历9年3月14日 23:30', npcs: [{ name: '崔氏', identity_anchor: '远方的母亲', appeared_in_opening: false }] },
      { story_time: '星历9年3月15日 00:30', time_span_hours: 1, presence_map: [{ name: '崔氏', mode: 'mentioned' }] },
      { story_time: '星历9年3月15日未时', days_elapsed: 0, presence_map: [{ name: '崔氏', mode: 'remote' }] },
      { story_time: '星历9年3月16日辰时', time_span_hours: 18 },
    ];
    let backstageCalls = 0;
    const engine = new WorldEngine({
      repo: new MemoryWorldRepository(),
      llm: async () => ({ content: JSON.stringify(rounds.shift()), tool_calls: [], usage }),
      backstageLlm: async () => {
        backstageCalls++;
        return { content: '{"narrative_note":"崔氏已寄出包裹。"}', tool_calls: [], usage };
      },
    });
    await engine.bootstrapWorld({ chatId, source: { charName: '星港', description: '母亲住在别的行星', scenario: '', openingText: '', entries: [] } });
    const run = (floor: number, latestReply: string) => engine.runRound({ chatId, floor, swipeId: 0, latestReply });
    const mention = await run(1, '想起了母亲崔氏做的银饼。');
    expect(mention.revision).toMatchObject({ story_day: 2, stage2_status: 'skipped' });
    expect(mention.revision.snapshot.entities[0]).toMatchObject({ status: 'unintroduced', last_mentioned_day: 2 });
    expect((await run(2, '接通了崔氏的来电。')).notes).toContain('登场:崔氏');
    expect(backstageCalls).toBe(0);
    expect((await run(3, '独自出港。')).revision).toMatchObject({ story_day: 3, stage2_status: 'ok' });
    expect(backstageCalls).toBe(1);
  });

  it('合批末楼相同，前文或玩家输入有改动时不能复用旧回复', async () => {
    const engine = new WorldEngine({
      repo: new MemoryWorldRepository(), llm: async () => ({ usage, tool_calls: [], content: '{"story_time":"第1天"}' }),
    });
    const chatId = 'batch';
    const run = async (first: string, userInput: string) => (await engine.runRound({
      chatId, floor: 4, swipeId: 0, latestReply: first + '\n到站了', latestFloorRawText: '到站了',
      userInput, isMultiFloorBatch: true,
    })).revision.floor_content_hash;
    const original = await run('上车', '刷卡');
    expect((await engine.switchSwipe(chatId, 4, 0, hashText('到站了'))).matched).toBe(false);
    expect((await engine.switchSwipe(chatId, 4, 0)).matched).toBe(false);
    expect((await engine.switchSwipe(chatId, 4, 0, original)).matched).toBe(true);
    expect(await run('换车', '刷卡')).not.toBe(original);
    expect(await run('上车', '投币')).not.toBe(original);
  });

  it('窗口内有一楼没有纪要，正常召回和本地召回都保留窗口前的纪要', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw new Error('无需调用模型'); } });
    const chatId = 'sparse';
    await engine.ensureChat(chatId);
    for (const n of [1, 2, 3]) {
      await repo.saveRevision(RevisionSchema.parse({
        chat_id: chatId, rev_id: 'r' + n, parent_rev_id: n === 1 ? null : 'r' + (n - 1),
        floor: n * 2, story_order: n, created_at: n, snapshot: createEmptySnapshot(),
      }), true);
      if (n !== 2) await engine.addManualMemory(chatId, { summary: '纪要' + n });
    }
    const head = (await repo.getRevision('r3'))!;
    const main = await engine.prepareMainAiContext(chatId, '', { skipRecentChronicles: 2 });
    const local = await engine.prepareMainAiContextLocalFallback(chatId, head, '', '超时', 20, 2);
    for (const result of [main, local]) {
      expect(result.chronicleIndex.map(m => m.summary)).toEqual(['纪要1', '纪要3']);
      expect(result.recalledMemories.map(m => m.summary)).toEqual(['纪要1']);
    }
  });

  it.each(['删楼', '清空'])('%s 会取消排队中的回合，不重建进度', async (action) => {
    const repo = new MemoryWorldRepository();
    let calls = 0;
    const engine = new WorldEngine({
      repo,
      llm: async () => {
        calls++;
        return { content: '{"story_time":"第1天"}', tool_calls: [], usage };
      },
    });
    const chatId = 'queued';
    await engine.ensureChat(chatId);
    const queued = [2, 4].map(floor => engine.runRound({ chatId, floor, swipeId: 0, latestReply: '旧正文' }));
    const reset = action === '删楼' ? engine.rollbackFloorDelete(chatId, 0) : engine.clearChatData(chatId, 4);
    await Promise.all([reset, ...queued.map(run => expect(run).rejects.toMatchObject({ name: 'AbortError' }))]);
    expect(calls).toBe(0);
    expect((await repo.getChat(chatId))?.head_rev_id).toBeNull();
  });

  it.each(['删除人物', '撤销人物', '删除人物后幕后失败'])('幕后等待时%s，保留手改且不写入过期纪要', async (action) => {
    const repo = new MemoryWorldRepository();
    const chatId = 'manual';
    let entityId = '';
    let edited: ReturnType<typeof RevisionSchema.parse> | null = null;
    const engine: WorldEngine = new WorldEngine({
      repo,
      llm: async () => ({
        usage, tool_calls: [], content: JSON.stringify(entityId
          ? { story_time: '2018-09-04 09:00', time_span_hours: 1 }
          : { story_time: '2018-09-04 08:00', new_entities: [{ name: '林淼', kind: 'npc', identity_anchor: '同桌' }] }),
      }),
      backstageLlm: async () => {
        edited = action === '撤销人物' ? await engine.undoEntityInHead(chatId, entityId) : await engine.deleteEntity(chatId, entityId);
        if (action === '删除人物后幕后失败') throw new Error('模拟幕后超时');
        return { usage, tool_calls: [], content: JSON.stringify({
          narrative_note: '林淼去了教室', entity_updates: [{ name: '林淼', doing: '进教室' }],
        }) };
      },
    });
    const run = (floor: number) => engine.runRound({ chatId, floor, swipeId: 0, latestReply: '下课了' });
    entityId = (await run(0)).revision.snapshot.entities[0].entity_id;
    const { revision, scene } = await run(2);
    expect(revision).toEqual(edited);
    expect(await repo.getRevision(revision.rev_id)).toEqual(edited);
    expect(scene).toBeNull();
    expect(await repo.listScenes(chatId, revision.rev_id)).toEqual([]);
  });
});

describe('约定在正文与幕后之间的衔接', () => {
  const name = '刘老师';
  const usage = { prompt: 1, completion: 1, cached: 0 };
  const meeting = {
    new_entities: [{ name, kind: 'npc', identity_anchor: '班主任' }],
    presence_map: [{ name, mode: 'on_scene' }],
    new_promises: [{ title: '面谈', content: '到办公室面谈', owner_name: name, due_day: '2018-09-04', due_minute: 960, due_label: '明天下午四点' }],
  };

  it('手改期限同步改判定与人物档案，次日再保存相同的原话不会滚动顺延，清空后不残留', async () => {
    const chatId = 'edit';
    const requests: string[] = [];
    const engine = new WorldEngine({
      repo: new MemoryWorldRepository(),
      llm: async (req) => {
        requests.push(JSON.stringify(req.messages));
        const facts = requests.length === 1 ? { ...meeting, story_time: '2018-09-03 10:00' }
          : { story_time: '2018-09-04 16:30', presence_map: meeting.presence_map };
        return { content: JSON.stringify(facts), tool_calls: [], usage };
      },
    });
    await engine.runRound({ chatId, floor: 1, swipeId: 0, latestReply: '约好面谈' });
    const patch = { due_label: '明天下午五点半', due_day: 17778, due_minute: 1050 };
    const moved = await engine.updateThread(chatId, 'T1', patch);
    expect(moved!.snapshot.threads[0].due_minute).toBe(1050);
    const text = projectWorldbookEntries(moved!).map((e) => e.content).join('\n');
    expect(text).toContain('2018-09-04 17:30');
    await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '课间碰面' });
    expect(requests[1]).toContain('2018-09-04 17:30');
    const saved = await engine.updateThread(chatId, 'T1', { ...patch, title: '办公室面谈' });
    expect(saved!.snapshot.threads[0]).toMatchObject({ status: 'active', due_day: moved!.snapshot.threads[0].due_day });
    const clock = await engine.updateThread(chatId, 'T1', { due_minute: 0 });
    expect(clock!.snapshot.threads[0]).toMatchObject({ due_day: 17778, due_minute: 0 });
    expect(projectWorldbookEntries(clock!).map(e => e.content).join()).toContain('2018-09-04 00:00');
    const invalid = await engine.updateThread(chatId, 'T1', { due_minute: 1440 });
    expect(invalid!.snapshot.threads[0].due_minute).toBe(0);
    const dayOnly = await engine.updateThread(chatId, 'T1', { due_day: 17779 });
    expect(dayOnly!.snapshot.threads[0]).toMatchObject({ due_day: 17779, due_minute: null });
    const unbound = await engine.updateThread(chatId, 'T1', { due_day: null, due_minute: 600 });
    expect(unbound!.snapshot.threads[0]).toMatchObject({ due_day: null, due_minute: null, due_label: patch.due_label });
    await engine.updateThread(chatId, 'T1', patch);
    const cleared = await engine.updateThread(chatId, 'T1', { due_label: undefined });
    expect(cleared!.snapshot.threads[0]).toMatchObject({ due_day: null, due_minute: null });
  });

  it('仅刚错过的离场当事人触发一次回应，回到约定前可以走已履约分支', async () => {
    const chatId = 'meeting';
    const repo = new MemoryWorldRepository();
    const backstage: string[] = [];
    const events: string[] = [];
    let facts: object;
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: JSON.stringify(facts), tool_calls: [], usage }),
      backstageLlm: async (req) => {
        backstage.push(JSON.stringify(req.messages));
        return { tool_calls: [], usage, content: JSON.stringify({
          narrative_note: '刘老师发来短信询问是否方便赴约。',
          entity_updates: [{ name, proactive_reach: { medium: '短信', message: '我还在办公室，你方便过来吗？' } }],
          thread_ops: [{ op: 'complete', thread_id: 'T1', result: '代主角赴约' }],
        }) };
      },
    });
    engine.events.on('thread:missed', (ev) => events.push(ev.threadId));
    const run = async (floor: number, at: string, extra: object = {}) => {
      facts = { story_time: '2018-09-04 ' + at, time_span_hours: 0.05, ...extra };
      return (await engine.runRound({ chatId, floor, swipeId: 0, latestReply: '现场私密对白' })).revision;
    };
    await run(1, '15:52', { ...meeting, new_promises: [{ ...meeting.new_promises[0], due_label: '今天下午四点' }] });
    const before = await run(2, '15:55');
    expect(before.stage2_status).toBe('skipped');
    const missed = await run(3, '16:02');
    expect(missed.stage2_status).toBe('ok');
    expect(backstage[0]).toContain('【本轮错过的约定');
    expect(backstage[0]).toContain('刘老师');
    expect(backstage[0]).toContain('2018-09-04 16:00');
    expect(backstage[0]).not.toContain('现场私密对白');
    expect(missed.snapshot.entities[0].state.proactive_reach?.message).toContain('还在办公室');
    expect(missed.snapshot.threads[0].status).toBe('missed');
    const read = createWorldReadAPI(repo);
    const memories = async () => (await read.searchMemories(chatId, { query: '面谈' })).hits.map((h) => h.memory.summary).join('\n');
    expect(await memories()).toContain('[错过]');
    expect((await run(4, '16:05')).stage2_status).toBe('skipped');
    const restored = await engine.checkoutRevision(chatId, before.rev_id);
    expect(restored!.snapshot.threads[0].status).toBe('active');
    expect(restored!.snapshot.entities[0].state.proactive_reach).toBeFalsy();
    const done = await run(3, '16:02', {
      resolved_promise_ids: [{ thread_id: 'T1', status: 'completed', result: '按时到场' }],
    });
    expect(done.snapshot.threads[0].status).toBe('completed');
    expect(await memories()).toContain('[履约]');
    expect(await memories()).not.toContain('[错过]');
    expect(events).toEqual(['T1']);
    expect(backstage).toHaveLength(1);
    expect((await repo.getRevision(missed.rev_id))!.snapshot.threads[0].status).toBe('missed');
  });

  it.each(['on_scene', 'remote'])('当事人正在 %s 互动时，错过的约定不会叫醒无关的离场人物', async (mode) => {
    const chatId = 'in-scene';
    let facts: object = {
      ...meeting, story_time: '2018-09-03 15:59', time_span_hours: 0,
      new_entities: [...meeting.new_entities, { name: '王教练', kind: 'npc', identity_anchor: '校队教练' }],
      new_promises: [{ ...meeting.new_promises[0], due_label: '今天16:00', due_day: '2018-09-03' }],
    };
    const engine = new WorldEngine({
      repo: new MemoryWorldRepository(),
      llm: async () => ({ content: JSON.stringify(facts), tool_calls: [], usage }),
      backstageLlm: async () => { throw new Error('不应触发幕后'); },
    });
    await engine.runRound({ chatId, floor: 1, swipeId: 0, latestReply: '立约' });
    facts = { story_time: '2018-09-03 16:01', time_span_hours: 0.03, presence_map: [{ name, mode }] };
    const res = await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '另谈他事' });
    expect(res.revision.snapshot.threads[0].status).toBe('missed');
    expect(res.revision.stage2_status).toBe('skipped');
  });
});

describe('双阶段缓存 Agent 管线与防全知投影', () => {
  it('第 72 楼的焦点不会跟到跳过幕后的第 74、76 楼，空焦点和失败也不沿用，回退可恢复', async () => {
    const chatId = 'round-focus';
    const repo = new MemoryWorldRepository();
    const usage = { prompt: 1, completion: 1, cached: 0 };
    const focus = '林淼把密信锁进抽屉';
    const announced: string[][] = [];
    let facts: object;
    let outcome: 'focus' | 'empty' | 'error' | 'quiet' | 'invalid' = 'focus';
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ usage, tool_calls: [], content: JSON.stringify(facts) }),
      backstageLlm: async () => {
        if (outcome === 'error') throw new Error('模拟幕后超时');
        return { usage, tool_calls: [], content: JSON.stringify({
          narrative_note: { focus, empty: '林淼去了教室', quiet: '无实质变动', invalid: '' }[outcome],
          entity_updates: ['focus', 'empty'].includes(outcome) ? [{ name: '林淼', doing: '进教室' }] : [],
          focal_highlights: outcome === 'empty' ? [] : ['  ', focus + '（npc_lin）'],
        }) };
      },
    });
    engine.events.on('round:committed', ({ highlights }) => announced.push(highlights));
    const run = async (floor: number, at: string, hours: number, extra: object = {}) => {
      facts = { story_time: '2018-09-04 ' + at, time_span_hours: hours, ...extra };
      return (await engine.runRound({ chatId, floor, swipeId: 0, latestReply: at })).revision;
    };
    const first = await run(72, '07:45', 1, {
      new_entities: [{ name: '林淼', kind: 'npc', identity_anchor: '同桌' }],
    });
    expect(first.snapshot.last_round_highlights).toEqual([focus]);
    const [scene] = await repo.listScenes(chatId, first.rev_id);
    expect(scene.focal_highlights).toEqual([focus]);
    const read = createWorldReadAPI(repo);
    expect.soft((await read.getCurrentRevision(chatId, { scope: 'public' }))?.snapshot.last_round_highlights).toEqual([]);
    await repo.saveScene({ ...scene, visibility: 'public' });
    expect.soft(await read.getRecentScenes(chatId, 10, { scope: 'public' })).toEqual([]);
    expect((await read.getRecentScenes(chatId))[0].focal_highlights).toEqual([focus]);
    for (const next of [await run(74, '07:50', 5 / 60), await run(76, '07:55', 5 / 60)]) {
      expect(next.stage2_status).toBe('skipped');
      expect.soft(next.snapshot.last_round_highlights).toEqual([]);
    }
    for (const result of ['empty', 'error', 'quiet', 'invalid'] as const) {
      const restored = await engine.checkoutRevision(chatId, first.rev_id);
      expect(restored?.snapshot.last_round_highlights).toEqual([focus]);
      outcome = result;
      const next = await run(74, '08:45', 1);
      expect.soft(next.stage2_status).toBe(result === 'empty' || result === 'quiet' ? 'ok' : 'degraded');
      expect.soft(next.snapshot.last_round_highlights).toEqual([]);
      if (result !== 'empty') expect.soft(await repo.listScenes(chatId, next.rev_id)).toHaveLength(0);
    }
    expect(announced).toEqual([[focus], [], [], [], [], [], []]);
  });

  it('同城不同校区按邻区计算传播时滞，渠道不改发源地，物证不随风声传走', () => {
    const chat = createDefaultChatMeta('school');
    chat.comm_speed = 'ancient';
    const rumor = { status: 'ripe', origin_region_id: 'n', spread_scope: 'regional', created_day: 1,
      earliest_reveal_day: 1, channels: ['s'], core_fact: '档案遗失', mutated_text: '北门临时关闭' };
    const rev = RevisionSchema.parse({
      rev_id: 'week', chat_id: 'school', floor: 3, player_region_id: 's', created_at: 1,
      snapshot: {
        entities: [
          { entity_id: 'city', kind: 'region', name: '新城' },
          { entity_id: 'n', kind: 'region', parent_id: 'city', name: '北校区' },
          { entity_id: 's', kind: 'region', parent_id: 'city', name: '南校区' },
          { entity_id: 'a', kind: 'npc', name: '林淼', state: { location_region_id: 's' } },
        ],
        rumors: [
          { ...rumor, rumor_id: 'adj', external_sign: '门口有封条' },
          { ...rumor, rumor_id: 'local', spread_scope: 'local', mutated_text: '校内临时换课' },
          { ...rumor, rumor_id: 'unknown', origin_region_id: null, channels: [], mutated_text: '不知发生在哪里' },
        ],
      },
    });
    for (const storyDay of [4, 5]) {
      const backstage = buildStage2Turn0Messages({ chat, snapshot: rev.snapshot, storyDay, storyOrder: 3,
        storyTime: `第${storyDay}天`, timeSpanHours: 2, focusNpcIds: ['a'], hotMemories: [] });
      const worldbook = projectWorldbookEntries({ ...rev, story_day: storyDay }, { commSpeed: chat.comm_speed });
      for (const text of [worldbook[0].content, String(backstage[1].content)]) {
        expect(text.includes('北门临时关闭')).toBe(storyDay === 5);
        expect(text).not.toMatch(/校内临时换课|门口有封条|档案遗失|不知发生在哪里/);
      }
    }
  });

  it('校园巡查次日只给当地学生风声和表象，私下托付随本人，过期与回退不串线', async () => {
    const chatId = 'patrol';
    const repo = new MemoryWorldRepository();
    const usage = { prompt: 1, completion: 1, cached: 0 };
    const news = '听说北校门要查学生证';
    const sign = '门卫室外多了两道隔离栏';
    const secret = '校长在找失踪的钥匙';
    const hook = '替同桌取回寄存的书包';
    const action = '出门前把学生证装进口袋';
    let day = 2;
    let prompt = '';
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ usage, tool_calls: [], content: JSON.stringify({
        story_time: `第${day}天 08:00`, time_span_hours: 12, player_location: '南校区',
        presence_map: [{ name: '沈芸', mode: 'on_scene' }],
      }) }),
      backstageLlm: async ({ messages }) => {
        prompt = String(messages[1].content);
        const heard = prompt.split('\n').some((line) => line.includes(news) && line.includes('林淼'));
        return { usage, tool_calls: [], content: JSON.stringify({
          narrative_note: heard ? '林淼带上了学生证。' : '',
          entity_updates: heard ? [{ name: '林淼', doing: action }] : [],
        }) };
      },
    });
    const chat = await engine.ensureChat(chatId);
    chat.comm_speed = 'modern';
    await repo.saveChat(chat);
    const rumor = { status: 'latent', origin_region_id: 'north', spread_scope: 'local', created_day: 1,
      earliest_reveal_day: 2, ttl_days: 2, core_fact: secret, mutated_text: news };
    const before = RevisionSchema.parse({
      rev_id: 'eve', chat_id: chatId, floor: 1, story_order: 1, story_time: '第1天 20:00', story_day: 1, created_at: 1,
      snapshot: {
        entities: [
          { entity_id: 'city', kind: 'region', name: '新城' },
          { entity_id: 'north', kind: 'region', parent_id: 'city', name: '北校区' },
          { entity_id: 'south', kind: 'region', parent_id: 'city', name: '南校区' },
          { entity_id: 'a', kind: 'npc', name: '林淼', state: { location_region_id: 'north' } },
          { entity_id: 'b', kind: 'npc', name: '程杰', state: { location_region_id: 'south' } },
          { entity_id: 'c', kind: 'npc', name: '沈芸', state: { location_region_id: 'north' } },
        ],
        rumors: [
          { ...rumor, rumor_id: 'patrol' },
          { ...rumor, rumor_id: 'key', visibility: 'secret', mutated_text: secret, external_sign: sign },
          { ...rumor, rumor_id: 'later', earliest_reveal_day: 7, mutated_text: '周末临时封校' },
        ],
      },
    });
    const memory = (id: string, owner: string, summary: string) => MemoryRecordSchema.parse({
      memory_id: id, chat_id: chatId, owner_ids: [owner], entity_ids: [owner], summary, content_hash: hashText(summary),
      open_hooks: [hook], story_day: 1, source_type: 'told', visibility: 'secret', reveal_order: 1,
      created_rev_id: before.rev_id, created_at: 1,
    });
    await repo.commitRound({ revision: before, memories: [
      memory('bag', 'b', '程杰答应帮同桌跑腿'), memory('private', 'c', '沈芸的私人谈话'),
    ] });
    const run = async (floor: number, swipeId = 0) => (await engine.runRound({
      chatId, floor, swipeId, latestReply: `第${day}天，主角到南校区上课。`,
    })).revision;
    const morning = await run(2);
    expect(morning.stage2_status).toBe('ok');
    const read = createWorldReadAPI(repo);
    expect.soft((await read.getCurrentRevision(chatId, { scope: 'public' }))?.snapshot.rumors).toEqual([]);
    const overview = (rev: typeof morning, region: string) =>
      projectWorldbookEntries({ ...rev, player_region_id: region }, { commSpeed: 'modern' })[0].content;
    const local = overview(morning, 'north');
    expect(local).toContain(news);
    expect(local).toContain(sign);
    expect(local).not.toContain(secret);
    for (const text of [news, sign]) {
      expect.soft(overview(morning, 'south')).not.toContain(text);
      const lines = prompt.split('\n').filter((line) => line.includes(text));
      expect.soft(lines).toHaveLength(1);
      expect.soft(lines.join()).toContain('林淼');
      expect.soft(lines.join()).not.toMatch(/程杰|沈芸/);
    }
    expect.soft(prompt.match(/校长在找失踪的钥匙|周末临时封校|沈芸的私人谈话/g)).toBeNull();
    expect.soft(prompt.split('\n').filter((line) => line.includes(hook))).toEqual([expect.stringContaining('知情者:程杰')]);
    expect.soft(morning.snapshot.entities.find((e) => e.entity_id === 'a')!.state.doing).toBe(action);
    day = 5;
    const late = await run(3);
    expect(late.snapshot.rumors[0].status).toBe('dead');
    expect.soft(prompt.match(/北校门要查学生证|两道隔离栏|周末临时封校/g)).toBeNull();
    expect(overview(late, 'north')).not.toMatch(/北校门要查学生证|两道隔离栏/);
    const restored = await engine.checkoutRevision(chatId, morning.rev_id);
    expect(overview(restored!, 'north')).toContain(sign);
    await engine.checkoutRevision(chatId, before.rev_id);
    const alternate = await run(2, 1);
    expect(alternate.snapshot.entities.find((e) => e.entity_id === 'a')!.state.doing).toBe('');
    expect((await repo.getRevision(before.rev_id))!.snapshot.rumors[0].status).toBe('latent');
  });

  it('异地搭档可按知情来源私下协调换班，查旧账、公开视角和回滚都守住知情范围', async () => {
    const chatId = 'shift';
    const repo = new MemoryWorldRepository();
    const usage = { prompt: 1, completion: 1, cached: 0 };
    const news = '周杭申请的替班已获批准';
    const privateNote = '周杭的替班申请附有主角的私人电话';
    let opening = '';
    let lookup = '';
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ usage, tool_calls: [], content: JSON.stringify({
        story_time: '第1天 11:00', time_span_hours: 2, presence_map: [{ name: '赵琪', mode: 'on_scene' }],
      }) }),
      backstageLlm: async ({ messages }) => {
        const result = messages.find((m) => m.role === 'tool');
        if (!result) {
          opening = messages.map((m) => m.content).join('\n');
          return { usage, content: '', tool_calls: [{
            id: 'lookup', type: 'function', function: { name: 'query_memory', arguments: '{"query":"周杭 替班"}' },
          }] };
        }
        lookup = String(result.content);
        const opportunities = opening.split('【时空碰撞雷达')[1]?.split('【')[0] ?? '';
        const pair = opportunities.split('\n').some((line) => line.includes('林婉') && line.includes('周杭'));
        const source = opening.split('\n').find((line) => line.includes(news))?.match(/mem_notice/)?.[0];
        return { usage, tool_calls: [], content: JSON.stringify(pair && source ? {
          narrative_note: '林婉向周杭发短信确认换班，周杭更信任林婉。',
          knowledge_propagations: [{ memory_id: source, from_name: '林婉', to_name: '周杭', medium: '短信' }],
          social_relation_ops: [{ from_name: '周杭', to_name: '林婉', trust_delta: 5 }],
        } : { narrative_note: '无实质变动' }) };
      },
    });
    const chat = await engine.ensureChat(chatId);
    chat.switches.autonomy = 'living';
    chat.switches.faction_turn = false;
    await repo.saveChat(chat);
    const revision = RevisionSchema.parse({
      rev_id: 'before', chat_id: chatId, floor: 1, story_order: 1, story_time: '第1天 09:00', story_day: 1, created_at: 1,
      snapshot: {
        entities: [
          { entity_id: 'a', kind: 'npc', name: '林婉', state: { location_detail: '办公室', current_goal: '落实替班安排' } },
          { entity_id: 'b', kind: 'npc', name: '周杭', state: { location_detail: '体育馆', current_goal: '确认替班结果' } },
          { entity_id: 'c', kind: 'npc', name: '赵琪' },
          { entity_id: 'f', kind: 'faction', name: '校庆筹委会', state: { location_detail: '办公室' } },
        ],
        relations: [{ from_id: 'b', to_id: 'a', relation_type: '值班搭档', trust_value: 65 }],
      },
    });
    const memory = (id: string, owner: string, summary: string) => MemoryRecordSchema.parse({
      memory_id: id, chat_id: chatId, owner_ids: [owner], entity_ids: [owner, 'b'], summary, content_hash: hashText(summary),
      source_type: 'witnessed', visibility: 'secret', reveal_order: 1, created_rev_id: revision.rev_id, created_at: 1,
    });
    await repo.commitRound({ revision, memories: [
      memory('mem_notice', 'a', news), memory('mem_private', 'PLAYER', privateNote),
      memory('mem_scene', 'c', '赵琪打算替班时悄悄辞职'),
    ] });

    const { revision: after } = await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '与赵琪聊天' });
    expect(after.stage2_status).toBe('ok');
    expect(opening).toContain('【时空碰撞雷达');
    expect(opening).not.toContain('校庆筹委会');
    for (const text of [opening, lookup]) {
      expect(text).toContain('mem_notice');
      expect(text).toContain(news);
      expect(text).not.toContain(privateNote);
      expect(text).not.toContain('悄悄辞职');
    }
    expect(after.snapshot.relations).toMatchObject([{ from_id: 'b', to_id: 'a', trust_value: 70 }]);
    const read = createWorldReadAPI(repo);
    const messages = async (scope: 'public' | 'god') =>
      (await read.searchMemories(chatId, { query: '替班', scope })).hits.map((h) => h.memory).filter((m) => m.summary === news);
    expect(await messages('god')).toContainEqual(expect.objectContaining({
      owner_ids: ['b'], visibility: 'secret', created_rev_id: after.rev_id,
      propagation_path: [expect.objectContaining({ from_id: 'a', to_id: 'b', medium: '短信', distorted: false })],
    }));
    expect(await messages('public')).toEqual([]);
    const restored = await engine.checkoutRevision(chatId, revision.rev_id);
    expect(restored!.snapshot.relations[0].trust_value).toBe(65);
    expect(await messages('god')).toMatchObject([{ memory_id: 'mem_notice', owner_ids: ['a'], propagation_path: [] }]);
  });

  it('验证物理隔离、前缀缓存一致、tool_calls 循环、cached_tokens 统计与世界书防剧透', async () => {
    const repo = new MemoryWorldRepository();
    const capturedRequests: LlmRequest[] = [];
    const committedEvents: string[] = [];
    let callCount = 0;

    const SECRET_PHRASE = '绝密现场暗号_BLUE_WHALE_9981';
    const USER_PHRASE = '玩家私密内心戏_USER_ONLY_7732';

    const mockLlm = async (req: LlmRequest): Promise<LlmResponse> => {
      capturedRequests.push(structuredClone(req));
      callCount++;

      // Call 1: Stage 1 现场书记员
      if (callCount === 1) {
        return {
          content: JSON.stringify({
            story_time: '第2天 09:00',
            player_location: '青石镇·茶馆',
            presence_map: [{ name: '沈言', mode: 'on_scene' }],
            new_entities: [
              { name: '沈言', kind: 'npc', identity_anchor: '茶馆掌柜', location_detail: '茶馆' },
              { name: '林薇', kind: 'npc', identity_anchor: '医馆女医', location_detail: '医馆·后院' },
            ],
            on_scene_updates: [{ name: '沈言', doing: '煮茶', mood_state: '警惕' }],
            new_promises: [],
            resolved_promise_ids: [],
            stance_events: [
              { entity_name: '沈言', kind: 'init', init_stage: '相熟', evidence: '老顾客' },
            ],
            romance_events: [],
            memory_events: [
              {
                owner_names: ['沈言'],
                entity_names: ['沈言'],
                summary: '主角在茶馆压低声音问起旧案',
                source_type: 'witnessed',
                source_detail: '茶馆现场对话',
                salience: 'normal',
              },
            ],
            world_ripples: [],
            deceased_reports: [],
          }),
          tool_calls: [],
          usage: { prompt: 400, completion: 180, cached: 0 },
        };
      }

      // Call 2: Stage 2 Turn 1 -> 先查记忆（模拟模型返回 reasoning_content，验证不会破坏性地塞回历史）
      if (callCount === 2) {
        return {
          content: '',
          reasoning_content: '内部思考：先查一下旧案相关的历史记录',
          tool_calls: [
            { id: 'bad_ids', type: 'function', function: { name: 'query_memory', arguments: '{"entity_ids":[null]}' } },
            { id: 'bad_kinds', type: 'function', function: { name: 'query_memory', arguments: '{"kinds":[42]}' } },
            {
              id: 'tc_1',
              type: 'function',
              function: {
                name: 'query_memory',
                arguments: JSON.stringify({ query: '旧案' }),
              },
            },
          ],
          usage: { prompt: 600, completion: 40, cached: 0 },
        };
      }

      // Call 3: Stage 2 Turn 2 -> 提交 world delta（含心声、暗线与反思）
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc_2',
            type: 'function',
            function: {
              name: 'commit_world_delta',
              arguments: JSON.stringify({
                narrative_note: '医馆后院的药炉一直烧到巳时，林薇撕掉了一页残账。',
                focal_highlights: ['林薇在医馆后院毁掉了半页旧账'],
                voice_snippets: [{ entity_name: '林薇', text: '……这件事绝不能让沈言先察觉。' }],
                entity_updates: [
                  { name: '林薇', doing: '焚烧残账', mood_state: '不安', next_intent: '藏起药方底册' },
                ],
                thread_ops: [
                  {
                    op: 'add',
                    kind: 'personal_plot',
                    title: '隐藏残账',
                    content: '绝对机密的暗线内容_TOP_SECRET',
                    visibility: 'secret',
                  },
                ],
                reflections: [
                  { entity_id: '林薇', trigger: '独自焚账', insight: '往后不能再轻信任何外人。' },
                ],
              }),
            },
          },
        ],
        usage: { prompt: 720, completion: 160, cached: 580 },
      };
    };

    const engine = new WorldEngine({ repo, llm: mockLlm });
    engine.events.on('round:committed', (e) => committedEvents.push(e.revId));

    const result = await engine.runRound({
      chatId: 'chat_main',
      floor: 2,
      swipeId: 0,
      latestReply: `茶馆里沈言忽然压低声音，说出${SECRET_PHRASE}。`,
      userInput: `我暗自想到${USER_PHRASE}`,
    });

    // 1. 物理隔离校验：Stage 2 所有请求均不得包含本轮正文与玩家输入
    const stage2Turn1Serialized = JSON.stringify(capturedRequests[1].messages);
    const stage2Turn2Serialized = JSON.stringify(capturedRequests[2].messages);
    for (const field of ['entity_ids', 'kinds']) {
      expect(capturedRequests[2].messages.some(m => m.role === 'tool' && m.content?.includes(field + ' 必须是字符串数组'))).toBe(true);
    }
    expect(stage2Turn1Serialized).not.toContain(SECRET_PHRASE);
    expect(stage2Turn1Serialized).not.toContain(USER_PHRASE);
    expect(stage2Turn2Serialized).not.toContain(SECRET_PHRASE);
    expect(stage2Turn2Serialized).not.toContain(USER_PHRASE);

    // 2. 前缀缓存一致性校验：Turn 2 的前 2 条消息（Turn 0 底座）必须与 Turn 1 逐字节完全相等，
    //    且默认模型不把 reasoning_content 回传塞进历史消息（防止打断/归零多轮缓存），空正文遵循 OpenAI 规范填 null
    expect(capturedRequests[2].messages.slice(0, 2)).toEqual(
      capturedRequests[1].messages.slice(0, 2),
    );
    const turn2Assistant = capturedRequests[2].messages[2];
    expect(turn2Assistant.role).toBe('assistant');
    expect(turn2Assistant.content).toBeNull();
    expect(turn2Assistant.reasoning_content).toBeUndefined();
    expect(capturedRequests[0].cacheKey).toBe(capturedRequests[1].cacheKey);

    // 3. 轨迹与 cached_tokens 记录校验
    expect(result.trace.stage2_turns.length).toBe(2);
    expect(result.trace.stage2_turns[1].usage.cached).toBe(580);
    expect(result.scene?.narrative_markdown).toContain('林薇撕掉了一页残账');
    expect(committedEvents).toEqual([result.revision.rev_id]);

    // 4. 世界书投影防剧透校验：不得泄密 secret 暗线或 reflection
    const wb = projectWorldbookEntries(result.revision);
    const allWbText = wb.map((e) => e.content).join('\n');
    expect(allWbText).not.toContain('TOP_SECRET');
    expect(allWbText).not.toContain('往后不能再轻信任何外人');

    // 5. 导演预留只读 API 可正常查询
    const readApi = createWorldReadAPI(repo);
    const npcs = await readApi.getActiveEntities('chat_main', 'npc');
    expect(npcs.map((n) => n.name).sort()).toEqual(['林薇', '沈言']);
    const memRes = await readApi.searchMemories('chat_main', { query: '轻信' });
    expect(memRes.hits.some((h) => h.memory.kind === 'reflection')).toBe(true);
  });

  it('Stage 2 撞到 max_turns 时强制 tool_choice=none 收官且不丢 Stage 1 结果', async () => {
    const repo = new MemoryWorldRepository();
    let call = 0;
    const seenToolChoices: Array<string | undefined> = [];

    const engine = new WorldEngine({
      repo,
      modelName: 'deepseek-reasoner',
      llm: async (req) => {
        seenToolChoices.push(req.tool_choice);
        call++;
        if (call === 1) {
          return {
            content: JSON.stringify({
              story_time: '第1天',
              new_entities: [{ name: '林薇', kind: 'npc', identity_anchor: '女医' }],
              presence_map: [],
            }),
            tool_calls: [],
            usage: { prompt: 100, completion: 50, cached: 0 },
          };
        }
        if (call === 2) {
          return {
            content: '',
            tool_calls: [
              { id: 't1', type: 'function', function: { name: 'query_memory', arguments: '{"query":"x"}' } },
            ],
            usage: { prompt: 100, completion: 20, cached: 0 },
          };
        }
        return {
          content: JSON.stringify({
            narrative_note: '最后一轮强制收官',
            focal_highlights: ['强制收官成功'],
          }),
          tool_calls: [],
          usage: { prompt: 120, completion: 30, cached: 90 },
        };
      },
    });

    const chat = await engine.ensureChat('c_cap');
    chat.switches.max_turns = 2;
    await repo.saveChat(chat);

    const res = await engine.runRound({
      chatId: 'c_cap',
      floor: 1,
      swipeId: 0,
      latestReply: '正文',
    });

    expect(seenToolChoices[1]).toBe('auto');
    expect(seenToolChoices[2]).toBe('auto');
    expect(res.revision.stage2_status).toBe('ok');
    expect(res.trace.stage2_turns[1].kind).toBe('final_forced');
  });

  it('模型请求错误按协议字段分类，只有明确拒绝工具才允许无工具重试', async () => {
    const config = { baseUrl: 'https://unit.invalid/v1', apiKey: '', model: 'test' };
    const req: LlmRequest = { messages: [{ role: 'user', content: '请求' }], tools: buildStage2Tools() };
    const failure = (response: Response) => createOpenAiCaller(config, async () => response)(req);
    const error = { code: 'unsupported_parameter', param: 'tools' };
    await expect(failure(Response.json({ error }, { status: 400 }))).rejects.toMatchObject({ kind: 'tool_unsupported' });
    await expect(failure(Response.json({ error }, { status: 403 }))).rejects.toMatchObject({ kind: 'auth' });
    await expect(failure(new Response('tools unsupported', { status: 400 }))).rejects.toMatchObject({ kind: 'http' });
    await expect(failure(Response.json({ choices: [{ finish_reason: 'length' }] }))).rejects.toMatchObject({ kind: 'truncated' });
    await expect(failure(new Response('data: {'))).rejects.toMatchObject({ kind: 'stream_broken' });
    await expect(createOpenAiCaller(config)({ ...req, signal: AbortSignal.abort() })).rejects.toMatchObject({
      kind: 'abort', name: 'AbortError',
    });
  });

  it('extractTokenUsage 兼容多厂商缓存字段，Claude 多轮注入 cache_control 断点', async () => {
    expect(
      extractTokenUsage({
        prompt_tokens: 1000,
        completion_tokens: 100,
        prompt_tokens_details: { cache_read_input_tokens: 800 },
      }).cached,
    ).toBe(800);
    expect(extractTokenUsage({ input_tokens: 500, cache_read_tokens: 420 }).cached).toBe(420);
    expect(extractTokenUsage({ promptTokenCount: 900, cachedContentTokenCount: 700 }).cached).toBe(700);

    const msgs = [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'turn0' },
      { role: 'assistant' as const, content: 'ok' },
    ];
    const claudeMsgs = formatMessagesForModel('claude-sonnet-4-5', msgs);
    expect(Array.isArray(claudeMsgs[0].content)).toBe(true);
    expect(Array.isArray(claudeMsgs[1].content)).toBe(true);
    // 多跳无尾部 user 消息时，为最后一条非空 assistant 消息附加尾部缓存断点以保持增量缓存命中
    expect(Array.isArray(claudeMsgs[2].content)).toBe(true);

    const deepseekMsgs = formatMessagesForModel('deepseek-chat', msgs);
    expect(deepseekMsgs[0].content).toBe('sys');

    // createOpenAiCaller：cacheKey 仅发无侵入 x-session-id 请求头，不污染 body 的 prompt_cache_key/user
    let sentBody: Record<string, unknown> = {};
    let sentHeaders: Record<string, string> = {};
    const caller = createOpenAiCaller(
      { baseUrl: 'https://example.com/v1', apiKey: 'sk-test', model: 'intl-deepseek-v4.1-flash' },
      async (_input, init) => {
        sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sentHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
            usage: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 80 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );
    const callRes = await caller({
      messages: [{ role: 'user', content: 'hi' }],
      cacheKey: 'ew:chat1',
    });
    expect(callRes.usage.cached).toBe(80);
    expect(sentHeaders['x-session-id']).toBe('ew:chat1');
    expect(sentBody.prompt_cache_key).toBeUndefined();
    expect(sentBody.user).toBeUndefined();
  });

  it('shouldAutoRun 屏蔽开场白、过滤标签后的字数闸、每 N 条频率闸、重复楼层与非最新楼层', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({
      repo,
      llm: async () => ({
        content: JSON.stringify({ story_time: '第1天', new_entities: [], presence_map: [] }),
        tool_calls: [],
        usage: { prompt: 10, completion: 10, cached: 0 },
      }),
    });
    const chatId = 'c_guard';
    const longText =
      '这是一段足够长的正文回复内容，用于验证幂等守卫在默认一百字最小字数闸下的真实行为表现，确保不会被短文本误判，也能在剥离思考块与附言标签之后准确衡量有效正文的字数长度，让自动推演逻辑稳定可靠。再多补充一段文字以确保总长度稳稳超过一百字阈值，测试覆盖完整无误。';

    expect(stripReplyTags('<think>很多废话</think>正文<aftertalk>附言</aftertalk>', ['think', 'aftertalk'])).toBe('正文');

    // 0 楼开场白拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 0, swipeId: 0, text: longText })).ok).toBe(false);
    // 过短文本 / 剥离思考标签后过短拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: '太短' })).ok).toBe(false);
    expect(
      (
        await engine.shouldAutoRun({
          chatId,
          floor: 2,
          swipeId: 0,
          text: `<think>${longText}</think>只有几个字`,
        })
      ).ok,
    ).toBe(false);
    // 正常新楼层放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText })).ok).toBe(true);

    // 频率闸：update_every_n = 2
    const meta = await engine.ensureChat(chatId);
    meta.switches.update_every_n = 2;
    await repo.saveChat(meta);
    expect(
      (await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText, unprocessedAiCount: 1 })).ok,
    ).toBe(false);
    expect(
      (await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText, unprocessedAiCount: 2 })).ok,
    ).toBe(true);
    meta.switches.update_every_n = 1;
    await repo.saveChat(meta);

    // 跑完第 2 楼 swipe 0 后：同楼同 swipe 同文本拒绝重复推演
    await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: longText });
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText })).ok).toBe(false);

    // 同楼层重 roll（swipe 1）放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 1, text: longText })).ok).toBe(true);
    // 同楼层文本被编辑（哈希变化）放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: `${longText}补充` })).ok).toBe(true);
    // 旧楼层（1 < head.floor 2）拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 1, swipeId: 0, text: longText })).ok).toBe(false);
    // 更高新楼层放行
    expect((await engine.shouldAutoRun({ chatId, floor: 4, swipeId: 0, text: longText })).ok).toBe(true);
  });

  it('buildStage2Tools 为 commit_world_delta 全部 6 个核心子数组提供完整 properties schema（不再下发 place_traces）', () => {
    const tools = buildStage2Tools();
    const commit = tools.find((t) => t.function.name === 'commit_world_delta')!;
    const props = commit.function.parameters.properties as Record<
      string,
      { items?: { type?: string; properties?: Record<string, unknown> } }
    >;
    const requiredArrays = [
      'entity_updates',
      'thread_ops',
      'metric_ops',
      'rumor_ops',
      'disclosure_ops',
      'memory_appends',
    ];
    for (const key of requiredArrays) {
      expect(props[key]?.items?.type).toBe('object');
      expect(Object.keys(props[key]?.items?.properties ?? {}).length).toBeGreaterThan(0);
    }
    expect(props.place_traces).toBeUndefined();
  });

  it('syncWorldbookEntries 传 current 并在未绑定聊天世界书时自动调用 getOrCreateChatWorldbook', async () => {
    const calls: string[] = [];
    const replaced: Array<{ name: string; entries: Array<Record<string, unknown>> }> = [];
    const prev = (globalThis as Record<string, unknown>).TavernHelper;
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: (chatName: string) => {
        calls.push(`getChatWorldbookName:${chatName}`);
        return null;
      },
      getOrCreateChatWorldbook: async (chatName: string) => {
        calls.push(`getOrCreateChatWorldbook:${chatName}`);
        return 'chat_wb_auto';
      },
      getWorldbook: async () => [{ name: '保留条目', extra: {} }],
      replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
        replaced.push({ name, entries });
      },
    };
    try {
      const ok = await syncWorldbookEntries([
        {
          id: 'overview',
          comment: '【彼方世界】世界与众人概览',
          keys: [],
          constant: true,
          content: '测试内容',
          role: 'overview',
        },
      ]);
      expect(ok).toBe(true);
      expect(calls).toEqual(['getChatWorldbookName:current', 'getOrCreateChatWorldbook:current']);
      expect(replaced).toHaveLength(1);
      expect(replaced[0].name).toBe('chat_wb_auto');
      expect(replaced[0].entries).toHaveLength(2);
    } finally {
      (globalThis as Record<string, unknown>).TavernHelper = prev;
    }
  });

  it('projectWorldbookEntries 传闻 channels 支持按地区名或 location_detail 匹配', () => {
    const snap = createEmptySnapshot();
    snap.entities.push({
      entity_id: 'reg_hs',
      kind: 'region',
      name: '罗伯特·E·李公立高中',
      aliases: [],
      identity_anchor: '',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 2,
      last_mentioned_day: 17777,
      state: {
        location_region_id: null,
        location_detail: '罗伯特·E·李公立高中 / 二楼英语教室',
        doing: '',
        mood_state: '',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    snap.rumors.push({
      rumor_id: 'r_room',
      status: 'ripe',
      core_fact: '点名规则',
      mutated_text: '哈里斯不按字母顺序点名',
      channels: ['二楼英语教室'],
      earliest_reveal_day: 17777,
      ttl_days: 7,
      visibility: 'public',
    });
    const wb = projectWorldbookEntries({
      rev_id: 'rev_1',
      chat_id: 'c1',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2018-09-03 08:23',
      story_day: 17777,
      story_order: 2,
      floor_content_hash: 'abc',
      player_region_id: 'reg_hs',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 0,
      snapshot: snap,
    });
    expect(wb[0].content).toContain('哈里斯不按字母顺序点名');
  });

  it('createOpenAiCaller 提取 reasoning_content 且 Stage 2 多轮原样透传', async () => {
    const caller = createOpenAiCaller(
      { baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'deepseek-v4.1-flash' },
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '',
                  reasoning_content: '先查一下旧账再提交',
                  tool_calls: [
                    { id: 'c1', type: 'function', function: { name: 'query_memory', arguments: '{}' } },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const resp = await caller({ messages: [{ role: 'user', content: 'hi' }] });
    expect(resp.reasoning_content).toBe('先查一下旧账再提交');

    const repo = new MemoryWorldRepository();
    const seenMessages: LlmRequest['messages'][] = [];
    let turn = 0;
    const engine = new WorldEngine({
      repo,
      modelName: 'deepseek-reasoner',
      llm: async (req) => {
        seenMessages.push(structuredClone(req.messages));
        turn++;
        if (turn === 1) {
          return {
            content: JSON.stringify({
              story_time: '第1天',
              new_entities: [{ name: '林薇', kind: 'npc', identity_anchor: '医女' }],
              presence_map: [],
            }),
            tool_calls: [],
            usage: { prompt: 10, completion: 10, cached: 0 },
          };
        }
        if (turn === 2) {
          return {
            content: '',
            reasoning_content: '推理轨迹_KEEP_ME',
            tool_calls: [
              { id: 'tc_r', type: 'function', function: { name: 'query_memory', arguments: '{"query":"x"}' } },
            ],
            usage: { prompt: 50, completion: 10, cached: 0 },
          };
        }
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc_c',
              type: 'function',
              function: { name: 'commit_world_delta', arguments: '{"narrative_note":"完成"}' },
            },
          ],
          usage: { prompt: 60, completion: 10, cached: 0 },
        };
      },
    });
    await engine.runRound({ chatId: 'c_reason', floor: 1, swipeId: 0, latestReply: '正文' });
    const turn2Assistant = seenMessages[2].find((m) => m.role === 'assistant');
    expect(turn2Assistant?.reasoning_content).toBe('推理轨迹_KEEP_ME');
    expect(turn2Assistant?.content).toBeNull();
  });

  it('switchSwipe 未命中回退父节点、删楼回退至 null 清世界书、checkout/gc/clear/trace 预览', async () => {
    const repo = new MemoryWorldRepository();
    const committed: Array<string | null> = [];
    const engine = new WorldEngine({
      repo,
      modelName: 'test-model',
      onWorldCommitted: (rev) => {
        committed.push(rev?.rev_id ?? null);
      },
      llm: async () => ({
        content: JSON.stringify({
          story_time: '第1天',
          new_entities: [],
          presence_map: [],
        }),
        tool_calls: [],
        usage: { prompt: 12, completion: 8, cached: 0 },
      }),
    });

    const r2 = await engine.runRound({ chatId: 'c_sw', floor: 2, swipeId: 0, latestReply: '第2楼原文' });
    const r4 = await engine.runRound({ chatId: 'c_sw', floor: 4, swipeId: 0, latestReply: '第4楼原文' });
    expect(r4.trace.model).toBe('test-model');
    expect(r4.trace.swipe_id).toBe(0);
    expect(r4.trace.stage1_preview?.request).toContain('第4楼原文');
    expect(r4.trace.stage1_preview?.response).toContain('第1天');

    // 切到第 4 楼未推演的新 swipe 1 -> 自动回退到第 2 楼祖先
    const missRes = await engine.switchSwipe('c_sw', 4, 1);
    expect(missRes.matched).toBe(false);
    expect(missRes.revision?.rev_id).toBe(r2.revision.rev_id);

    // 切回第 4 楼旧 swipe 0 -> 精准命中
    const hitRes = await engine.switchSwipe('c_sw', 4, 0);
    expect(hitRes.matched).toBe(true);
    expect(hitRes.revision?.rev_id).toBe(r4.revision.rev_id);

    // checkout 到 r2 后 GC 清理 r4
    await engine.checkoutRevision('c_sw', r2.revision.rev_id);
    const gc = await engine.gcChatOrphans('c_sw');
    expect(gc.deletedRevisions).toBe(1);

    // 删楼至 0 -> 回退为 null 并通知清空世界书
    const afterDel = await engine.rollbackFloorDelete('c_sw', 0);
    expect(afterDel).toBeNull();
    expect(committed[committed.length - 1]).toBeNull();

    // clearChatData 重置并记录清空锚点
    await engine.clearChatData('c_sw', 2);
    expect((await repo.getChat('c_sw'))?.cleared_after_floor).toBe(2);
  });

  it('fetchModelList 解析模型列表；syncWorldbookEntries 支持 chat/char_primary/off 三目标；GlobalSettings 默认值完整', async () => {
    const models = await fetchModelList(
      { baseUrl: 'https://example.com/v1/chat/completions', apiKey: 'sk-1' },
      async () =>
        new Response(
          JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    expect(models).toEqual(['model-a', 'model-b']);

    const defaults = GlobalSettingsSchema.parse({});
    expect(defaults.worldbook_target).toBe('memory');
    expect(defaults.presets).toEqual({});

    // renderMemoryPrompt：蓝灯常驻 + 绿灯按关键词命中
    const rendered = renderMemoryPrompt(
      [
        { id: 'ov', comment: '【彼方世界】概览', keys: [], constant: true, content: '世界概览', role: 'overview' },
        { id: 'd1', comment: '【彼方世界】玛丽亚', keys: ['玛丽亚'], constant: false, content: '玛丽亚近况', role: 'detail' },
        { id: 'd2', comment: '【彼方世界】哈里斯', keys: ['哈里斯'], constant: false, content: '哈里斯近况', role: 'detail' },
      ],
      '走廊里又遇到了玛丽亚。',
    );
    expect(rendered).toContain('世界概览');
    expect(rendered).toContain('玛丽亚近况');
    expect(rendered).not.toContain('哈里斯近况');

    const prevTh = (globalThis as Record<string, unknown>).TavernHelper;
    const prevSt = (globalThis as Record<string, unknown>).SillyTavern;
    const calledBooks: string[] = [];
    const promptCalls: Array<{ key: string; value: string }> = [];
    const bookStore: Record<string, Array<Record<string, unknown>>> = {
      card_A_wb: [{ name: '原设定A', extra: {} }],
      card_B_wb: [{ name: '原设定B', extra: {} }],
    };
    let activePrimary = 'card_A_wb';
    let created = false;
    (globalThis as Record<string, unknown>).SillyTavern = {
      getContext: () => ({
        setExtensionPrompt: (key: string, value: string) => {
          promptCalls.push({ key, value });
        },
      }),
    };
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: () => null,
      getOrCreateChatWorldbook: async () => {
        created = true;
        return 'should_not_create';
      },
      getCharWorldbookNames: () => ({ primary: activePrimary, additional: [] }),
      getWorldbook: async (name: string) => {
        calledBooks.push(`get:${name}`);
        return bookStore[name] ?? [];
      },
      replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
        calledBooks.push(`set:${name}`);
        bookStore[name] = entries;
      },
    };
    try {
      const sample = [{ id: 'ov', comment: '【彼方世界】概览', keys: [], constant: true, content: 'x', role: 'overview' as const }];

      // memory 模式：写内存提示词，不碰世界书
      expect(await applyWorldInjection(sample, 'memory', '')).toBe(true);
      expect(promptCalls[promptCalls.length - 1].value).toContain('x');
      expect(calledBooks).toEqual([]);

      // off 模式：清空内存提示词，不碰世界书
      expect(await applyWorldInjection([], 'off', '')).toBe(false);
      expect(promptCalls[promptCalls.length - 1].value).toBe('');
      expect(await syncWorldbookEntries([], 'off')).toBe(false);

      // chat 模式空条目：既不新建空白聊天世界书，也不误碰角色卡主世界书
      expect(await syncWorldbookEntries([], 'chat')).toBe(false);
      expect(created).toBe(false);
      expect(calledBooks).toEqual([]);

      // char_primary 模式：清空内存提示词，写入卡A主世界书
      expect(await applyWorldInjection(sample, 'char_primary', '')).toBe(true);
      expect(promptCalls[promptCalls.length - 1].value).toBe('');
      expect(bookStore.card_A_wb).toHaveLength(2);

      // 切到卡B主世界书：应自动清掉卡A主世界书里带标记的旧条目
      activePrimary = 'card_B_wb';
      expect(await syncWorldbookEntries(sample, 'char_primary')).toBe(true);
      expect(bookStore.card_A_wb).toEqual([{ name: '原设定A', extra: {} }]);
      expect(bookStore.card_B_wb).toHaveLength(2);

      // 再从 char_primary 切回 memory：应自动清掉卡B主世界书里的残留条目，避免双重注入
      expect(await applyWorldInjection(sample, 'memory', '')).toBe(true);
      expect(bookStore.card_B_wb).toEqual([{ name: '原设定B', extra: {} }]);
    } finally {
      (globalThis as Record<string, unknown>).TavernHelper = prevTh;
      (globalThis as Record<string, unknown>).SillyTavern = prevSt;
    }
  });

  it('全局关闭清扫世界书：仅含本扩展条目的聊天世界书整本删除并解绑，含他方条目或角色主书仅删本扩展条目', async () => {
    const prevTh = (globalThis as Record<string, unknown>).TavernHelper;
    const prevSt = (globalThis as Record<string, unknown>).SillyTavern;
    const promptValues: string[] = [];
    const deletedBooks: string[] = [];
    const reboundChatBooks: string[] = [];
    let currentChatBook: string | null = 'chat_only_ew';
    const bookStore: Record<string, Array<Record<string, unknown>>> = {
      chat_only_ew: [
        { name: '【彼方世界】世界与众人概览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
      ],
      chat_mixed: [
        { name: '【彼方世界】世界与众人概览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
        { name: '用户自定义设定', extra: {} },
      ],
      char_primary_only_ew: [
        { name: '【彼方世界】世界与众人概览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
      ],
    };

    (globalThis as Record<string, unknown>).SillyTavern = {
      getContext: () => ({
        setExtensionPrompt: (_k: string, value: string) => {
          promptValues.push(value);
        },
      }),
    };
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: () => currentChatBook,
      getCharWorldbookNames: () => ({ primary: 'char_primary_only_ew', additional: [] }),
      getGlobalWorldbookNames: () => [],
      rebindChatWorldbook: async (_chat: string, name: string) => {
        reboundChatBooks.push(name);
        currentChatBook = name || null;
      },
      deleteWorldbook: async (name: string) => {
        deletedBooks.push(name);
        delete bookStore[name];
        return true;
      },
      getWorldbook: async (name: string) => bookStore[name] ?? [],
      replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
        bookStore[name] = entries;
      },
    };
    try {
      // 场景 1：聊天世界书只有本扩展条目 -> 解绑并整本删除；同时角色主书即使清空也绝不整本删除
      await applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      });
      expect(promptValues[promptValues.length - 1]).toBe('');
      expect(reboundChatBooks).toEqual(['']);
      expect(deletedBooks).toEqual(['chat_only_ew']);
      expect(bookStore.chat_only_ew).toBeUndefined();
      expect(bookStore.char_primary_only_ew).toEqual([]);

      // 场景 2：聊天世界书还装着用户或别的插件条目 -> 仅删本扩展条目，整本书与他方条目完好保留
      currentChatBook = 'chat_mixed';
      await applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      });
      expect(deletedBooks).toEqual(['chat_only_ew']);
      expect(bookStore.chat_mixed).toEqual([{ name: '用户自定义设定', extra: {} }]);
    } finally {
      (globalThis as Record<string, unknown>).TavernHelper = prevTh;
      (globalThis as Record<string, unknown>).SillyTavern = prevSt;
    }
  });
});
