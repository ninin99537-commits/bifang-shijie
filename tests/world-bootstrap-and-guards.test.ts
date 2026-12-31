import { describe, expect, it, vi } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  BootstrapBatchOutputSchema,
  RevisionSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
  WorldSnapshotSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  formatPromiseTime,
  hashText,
  isCalendarDayMode,
  type EntityRecord,
  type MemoryRecord,
} from '@/storage/schema';
import {
  applyStage1Output,
  applyWorldDelta,
  clampStoryTime,
  parseStoryDay,
} from '@/rules/world-rules';
import { advanceStoryDay, resolveSafeDay, resolveStoryStep } from '@/rules/story-time';
import {
  BootstrapBatchError,
  partitionLoreEntries,
  mergeBootstrapOutputs,
  parseLoreAutoSelectResponse,
  runWorldBootstrap,
  selectWorldLoreEntriesWithAi,
} from '@/engine/bootstrap';
import { buildWorldLoreSourceFromCatalog, isCurrentChat, planWorldbookDiff, readCurrentChatContext, readWorldLoreCatalog } from '@/host/st-host';
import { WorldEngine, stripReplyTags } from '@/engine/pipeline';
import { buildStage1Messages, buildStage2Turn0Messages } from '@/engine/prompts';
import { isPluginEnabled } from '@/rules/plugins';
import { searchMemoriesL1 } from '@/memory/retrieval';
import { clearDecisionScoreCache, searchMemoriesHybrid } from '@/memory/hybrid-retriever';
import { projectWorldbookEntries } from '@/projection/worldbook';
import type { LlmCaller } from '@/engine/llm-client';

function mkNpc(id: string, name: string, status: EntityRecord['status'] = 'active'): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: '测试人物',
    locked_fields: [],
    status,
    last_mentioned_floor: 0,
    last_mentioned_day: 1,
    state: {
      location_region_id: null,
      location_detail: '',
      doing: '',
      mood_state: '',
      next_intent: '',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
  };
}

describe('跨历法剧情日', () => {
  it('同一星历日禁止钟点和时辰倒退，次日与纯钟点不误拦', () => {
    const date = '星历9年3月15日';
    for (const [early, late] of [[' 18:00', ' 19:00'], ['辰时', '午时']]) {
      expect(clampStoryTime(date + early, date + late)).toMatchObject({ storyTime: date + late, note: expect.stringContaining('倒退') });
      expect(clampStoryTime('星历9年3月16日' + early, date + late).note).toBeUndefined();
    }
    expect(clampStoryTime('01:00', '23:00').note).toBeUndefined();
  });

  it('换历按实际时长跨午夜，未经过自然日时不清空天气', () => {
    const input = { prevStoryTime: '第6天 23:00', prevStoryDay: 6, storyTime: '2025-01-01 01:00' };
    const day = parseStoryDay(input.storyTime)!;
    expect(resolveStoryStep({ ...input, timeSpanHours: 2 })).toEqual({ storyDay: day, dayAdvanced: 1, calendarShift: day - 7 });
    const step = resolveStoryStep(input);
    expect(step.dayAdvanced).toBe(0);
    const snap = WorldSnapshotSchema.parse({ weather: '晴', weather_day: 6 });
    const result = applyStage1Output(snap, Stage1OutputSchema.parse({ story_time: input.storyTime }), {
      ...step, chatId: 'switch', floor: 2, revId: 'r2', storyTime: input.storyTime, storyOrder: 2, stanceEnabled: false,
    });
    expect(result.snapshot).toMatchObject({ weather: '晴', weather_day: day });
    expect(snap.weather_day).toBe(6);
  });
  it('现场提取只在非公历且已有日序时标注上一轮剧情日', () => {
    const prompt = (previousStoryTime: string, previousStoryDay: number | null) => buildStage1Messages({
      chat: createDefaultChatMeta('c'), baseSnapshot: createEmptySnapshot(), previousStoryTime, previousStoryDay,
      latestReply: '三天后赴约。', userInput: '',
    }).map(m => m.content).join('\n');
    const ancient = prompt('开元二十二年十月十七日 15:40', 6);
    expect(ancient).toContain('【上一轮权威时间】开元二十二年十月十七日 15:40（剧情日：第 6 天）');
    expect(ancient).toContain('本轮剧情日=上轮剧情日+days_elapsed');
    expect(ancient).toContain('三天后填9');
    expect(prompt('2024-09-22', parseStoryDay('2024-09-22'))).not.toContain('（剧情日：第');
    expect(prompt('', null)).not.toContain('（剧情日：第');
  });

  it('闭关千日后仍用剧情日显示期限、结算旧约与过期传闻', () => {
    const storyTime = '开元二十五年十月十二日';
    for (const time of [storyTime, '星历9年3月14日', '新纪元', '霜月初雪', '第1500天', 'Day 1500']) {
      expect(isCalendarDayMode(time, 1500)).toBe(false);
      expect(resolveSafeDay(3, 1500, time)).toBe(3);
    }
    expect(isCalendarDayMode('公元10002年7月1日', 6)).toBe(true);
    expect(isCalendarDayMode('15:40', -1500)).toBe(true);
    expect(isCalendarDayMode('', 1500)).toBe(true);
    expect(resolveSafeDay(3, 1500, '15:40')).toBe(1503);
    const base = WorldSnapshotSchema.parse({
      threads: [1505, 3].map(due_day => ({
        thread_id: 'T' + due_day, kind: 'promise', title: '赴约', content: '西市见', due_day, last_progress_time: storyTime,
      })),
      rumors: [{ rumor_id: 'r', core_fact: '封路', mutated_text: '西市封路', earliest_reveal_day: 3, ttl_days: 7 }],
    });
    expect(formatPromiseTime(base.threads[0])).toBe('（截至第1505天）');
    const result = applyStage1Output(base, Stage1OutputSchema.parse({}), {
      chatId: 'c', revId: 'r', floor: 24, storyOrder: 24, storyTime, storyDay: 1500, stanceEnabled: false,
    });
    expect(result.missedThreadIds).toEqual(['T3']);
    expect(result.snapshot.threads[0].status).toBe('active');
    expect(result.snapshot.rumors[0].status).toBe('dead');
  });

  it('公历和明示的第几天始终优先，保留早年、纪元日零和远未来日期', () => {
    const advance = (storyTime: string) => advanceStoryDay({ storyTime, prevStoryDay: 12, daysElapsed: 3, timeSpanHours: 48 });
    for (const [time, iso] of [
      ['0050-05-01', '0050-05-01'], ['137年6月12日', '0137-06-12'], ['0137年6月12日', '0137-06-12'],
      ['1970-01-01 第9天', '1970-01-01'], ['12640-03-01', '+012640-03-01'],
      ['公元10002年7月1日', '+010002-07-01'], ['10002-07-01', '+010002-07-01'], ['100002-07-01', '+100002-07-01'],
    ]) {
      const expected = Date.parse(iso + 'T00:00:00Z') / 86_400_000;
      expect(parseStoryDay(time, 99)).toBe(expected);
      expect(advance(time)).toBe(expected);
    }
    expect(advance('第7天')).toBe(7);
    expect(advance('Day 8')).toBe(8);
    expect(parseStoryDay('星历9年3月14日', 99)).toBe(99);
  });

  it('冷启动只在毫无时间信息时留空，跨日数优先于小时数并限制异常跳跃', () => {
    const start = (initial_story_time: string) =>
      mergeBootstrapOutputs([BootstrapBatchOutputSchema.parse({ initial_story_time })]).storyDay;
    expect(start('  ')).toBeNull();
    expect(start('星历9年3月14日')).toBe(1);
    expect(start('霜月初雪')).toBe(1);
    expect(start('14:48')).toBe(1);
    expect(start('第8天')).toBe(8);
    expect(start('公元10002年7月1日')).toBe(parseStoryDay('10002-07-01'));
    const empty = { storyTime: '', prevStoryDay: null };
    expect(advanceStoryDay({ ...empty, timeSpanHours: 0 })).toBe(1);
    expect(advanceStoryDay({ ...empty, daysElapsed: 180 })).toBe(181);
    const same = { storyTime: '霜月初雪', prevStoryDay: 6 };
    expect(advanceStoryDay(same)).toBe(6);
    expect(advanceStoryDay({ ...same, daysElapsed: 0, timeSpanHours: 72 })).toBe(6);
    expect(advanceStoryDay({ ...same, daysElapsed: 3.9 })).toBe(9);
    expect(advanceStoryDay({ ...same, daysElapsed: 50_000 })).toBe(36_506);
    expect(advanceStoryDay({ ...same, daysElapsed: NaN, timeSpanHours: Infinity })).toBe(6);
  });

  it('两端有钟点或时辰才按前一时刻算跨午夜，否则只算完整的 24 小时', () => {
    const advance = (prevStoryTime: string, storyTime: string, timeSpanHours: number) =>
      advanceStoryDay({ prevStoryTime, storyTime, prevStoryDay: 5, daysElapsed: -1, timeSpanHours });
    expect(advance('星历9年3月14日 23:45', '星历9年3月15日 00:00', 0.25)).toBe(6);
    expect(advance('23:45', '23:59', 0.2)).toBe(5);
    expect(advance('十月十二日未时', '十月十三日辰时', 18)).toBe(6);
    expect(advance('未时', '辰时', 42)).toBe(7);
    expect(advance('23:45', '夜深', 1)).toBe(5);
    expect(advance('夜深', '辰时', 47)).toBe(6);
    expect(advance('', '', 48)).toBe(7);
  });
});

describe('冷启动分批、建档收紧、幽灵实体拦截、记忆演化与主 AI 回流', () => {
  it('开局状态只收身体或异常情况，后续现场可清除误存的旧地点和开场动作', async () => {
    let bootstrapPrompt = '';
    await runWorldBootstrap(async ({ messages }) => {
      bootstrapPrompt = messages.map(m => m.content).join('\n');
      return { content: '{"protagonist":{"identity":"书生"}}', tool_calls: [], usage: { prompt: 1, completion: 1, cached: 0 } };
    }, { charName: '长安', description: '', scenario: '', openingText: '在驿站下马。', entries: [] });
    expect(bootstrapPrompt).toContain('正常健康务必留空，禁填位置、正在做什么或开场经过');
    const baseSnapshot = WorldSnapshotSchema.parse({ protagonist: { identity: '书生', status: '在驿站下马' } });
    const prompt = buildStage1Messages({
      chat: createDefaultChatMeta('c'), baseSnapshot, previousStoryTime: '开元二十二年十月十七日', previousStoryDay: 6,
      userInput: '', latestReply: '已离开驿站。',
    }).map(m => m.content).join('\n');
    expect(prompt).toContain('状态:在驿站下马');
    expect(prompt).toMatch(/旧地点.*开场动作.*clear_status=true/);
    const facts = Stage1OutputSchema.parse({ protagonist_update: { clear_status: true } });
    const { snapshot } = applyStage1Output(baseSnapshot, facts, {
      chatId: 'c', revId: 'r', floor: 24, storyOrder: 24, storyTime: '十月十七日', storyDay: 6, stanceEnabled: false,
    });
    expect(snapshot.protagonist).toMatchObject({ identity: '书生', status: '' });
  });

  it('同名卡按头像或编号区分，群资料未就绪时不借用角色模板', async () => {
    const characters = ['a.png', 'b.png', '', ''].map((avatar) => ({ avatar, name: '同名' }));
    const ctx = { chatId: '甲', chat: [], characters, characterId: 0, groupId: null as string | null, groups: [] as { id: string }[] };
    vi.stubGlobal('SillyTavern', { getContext: () => ctx });
    try {
      const keys = characters.map((_, i) => {
        ctx.characterId = i;
        return readCurrentChatContext()?.charKey;
      });
      expect(new Set(keys).size).toBe(4);
      expect(keys.every((key) => key?.startsWith('char:'))).toBe(true);
      ctx.groupId = '同名';
      expect(readCurrentChatContext()?.charKey).toBeUndefined();
      expect(await readWorldLoreCatalog()).toBeNull();
      ctx.groups.push({ id: ctx.groupId });
      expect(readCurrentChatContext()?.charKey).toBe('group:同名');
    } finally { vi.unstubAllGlobals(); }
  });

  it('选书加载中切到同卡另一聊天时丢弃目录，确认前换卡也拒绝旧选择', async () => {
    const ctx = { chatId: '甲', chat: [], characterId: 0, characters: [{ avatar: 'a.png' }, { avatar: 'b.png' }] };
    vi.stubGlobal('SillyTavern', { getContext: () => ctx });
    vi.stubGlobal('TavernHelper', { getChatWorldbookName: () => '书', getWorldbook: async () => [] });
    try {
      const key = readCurrentChatContext()!.charKey;
      const loading = readWorldLoreCatalog();
      ctx.chatId = '乙';
      expect(await loading).toBeNull();
      expect(isCurrentChat('甲', key)).toBe(false);
      expect(isCurrentChat('乙', key)).toBe(true);
      ctx.characterId = 1;
      expect(isCurrentChat('乙', key)).toBe(false);
    } finally { vi.unstubAllGlobals(); }
  });

  it('续跑时即使总批数未变，分界改变也从首条重读', async () => {
    const entries = ['甲', '乙', '丙'].map((name, i) => ({ name, content: name.repeat(i === 2 ? 1 : 15), keys: [], constant: true }));
    const source = { charName: '卡', description: '', scenario: '', openingText: '', entries };
    const prompts: string[] = [];
    const llm: LlmCaller = async ({ messages }) => {
      prompts.push(messages[1].content ?? '');
      if (prompts.length === 2) throw new Error('请求超时');
      return { content: '{"npcs":[]}', tool_calls: [], usage: { prompt: 1, completion: 1, cached: 0 } };
    };
    const error = await runWorldBootstrap(llm, source, { maxBatchChars: 70 }).catch((err: unknown) => err);
    if (!(error instanceof BootstrapBatchError)) throw new Error('应在第二批中断');
    expect(error.completedOutputs).toHaveLength(1);
    await runWorldBootstrap(llm, source, { maxBatchChars: 80, resumeOutputs: error.completedOutputs });
    expect(prompts).toHaveLength(4);
    expect(prompts[2]).toContain(entries[0].content);
    expect(prompts[2]).toContain(entries[1].content);
    expect(prompts[3]).toContain('### 丙');
  });

  it('世界书分批永不拦腰截断单条内容；冷启动预载人物默认 unintroduced 不污染主 AI 概览', () => {
    const longEntry = '这是一条超长设定，绝不能在句子中间被截断。'.repeat(200);
    const batches = partitionLoreEntries(
      [
        { name: '短条目', content: '校园地图', keys: ['校园'], constant: true },
        { name: '超长条目', content: longEntry, keys: ['长设定'], constant: false },
        { name: '尾条目', content: '社团派系', keys: ['社团'], constant: false },
      ],
      1000,
    );
    expect(batches).toHaveLength(3);
    expect(batches[1][0].content).toBe(longEntry);

    const merged = mergeBootstrapOutputs([
      {
        world_baseline_fragment: '2018 年美式公立高中，社团等级森严。',
        initial_story_time: '2018-09-03 07:30',
        player_location: '罗伯特·E·李公立高中 / 二楼英语教室',
        regions: [{ name: '罗伯特·E·李公立高中', identity_anchor: '公立高中' }],
        factions: [{ name: '叛者橄榄球队', identity_anchor: '校队核心派系', doctrine: '荣誉至上' }],
        npcs: [
          { name: '哈里斯先生', identity_anchor: '英语老师', appeared_in_opening: true },
          { name: '凯特琳', identity_anchor: '拉拉队长', appeared_in_opening: false },
        ],
        initial_relations: [],
        initial_threads: [],
        initial_metrics: [],
        initial_rumors: [],
      },
    ]);

    const harris = merged.snapshot.entities.find((e) => e.name === '哈里斯先生');
    const kaitlyn = merged.snapshot.entities.find((e) => e.name === '凯特琳');
    expect(harris?.status).toBe('active');
    expect(kaitlyn?.status).toBe('unintroduced');

    const wb = projectWorldbookEntries({
      rev_id: 'rev0',
      chat_id: 'c1',
      floor: 0,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: merged.storyTime,
      story_day: merged.storyDay,
      story_order: 0,
      floor_content_hash: 'h0',
      player_region_id: merged.playerRegionId,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1,
      snapshot: merged.snapshot,
    });
    const overview = wb.find((e) => e.role === 'overview')?.content ?? '';
    const activeSection = overview.split('【未照面/久未露面人物】')[0];
    expect(activeSection).toContain('哈里斯先生');
    expect(activeSection).not.toContain('凯特琳');
    expect(overview).toContain('【未照面/久未露面人物】');
    expect(overview).toContain('- 凯特琳：拉拉队长');
    expect(overview).toContain('【已知组织】');
    expect(overview).toContain('叛者橄榄球队');
    expect(wb.some((e) => e.comment === '【彼方世界】未照面档案·凯特琳' && !e.constant)).toBe(true);
    expect(wb.some((e) => e.comment === '【彼方世界】组织动态·叛者橄榄球队' && !e.constant)).toBe(true);
  });

  it('提及可公开身份但不激活，见面、远程互动或明确在场更新才登场或唤醒', () => {
    const base = createEmptySnapshot();
    base.entities.push({ ...mkNpc('mother', '崔氏', 'unintroduced'), visibility: 'secret' }, mkNpc('poet', '李白', 'sleeping_auto'));
    const ctx = { chatId: 'c', revId: 'r', floor: 7, storyTime: '十月十五日', storyDay: 4, storyOrder: 7, stanceEnabled: false };
    const presence = (mode: string) => Stage1OutputSchema.parse({ presence_map: base.entities.map(({ name }) => ({ name, mode })) });
    const mentioned = applyStage1Output(base, presence('mentioned'), ctx);
    expect(mentioned.snapshot.entities).toMatchObject([
      { status: 'unintroduced', visibility: 'public', revealed_at_floor: 7, last_mentioned_floor: 7, last_mentioned_day: 4 },
      { status: 'sleeping_auto', last_mentioned_floor: 7, last_mentioned_day: 4 },
    ]);
    expect(mentioned.notes).not.toContain('登场:崔氏');
    expect(mentioned.notes).not.toContain('唤醒:李白');
    for (const mode of ['on_scene', 'remote']) {
      const met = applyStage1Output(mentioned.snapshot, presence(mode), ctx);
      expect(met.snapshot.entities.map(e => e.status)).toEqual(['active', 'active']);
      expect(met.notes).toEqual(expect.arrayContaining(['登场:崔氏', '唤醒:李白']));
    }
    const update = Stage1OutputSchema.parse({ on_scene_updates: [{ name: '崔氏', doing: '递来银饼' }] });
    expect(applyStage1Output(base, update, ctx).snapshot.entities[0].status).toBe('active');
  });

  it('暂代名揭晓真名自动合并 + 待登场角色首次出场自动激活', () => {
    const base = createEmptySnapshot();
    const masked = mkNpc('npc_mask', '黑衣女子', 'active');
    masked.name_provisional = true;
    const pending = mkNpc('npc_pending', '凯特琳', 'unintroduced');
    base.entities.push(masked, pending);

    const out = Stage1OutputSchema.parse({
      story_time: '第2天 上午',
      player_location: '图书馆 / 二楼阅览区',
      presence_map: [
        { name: '沈清', mode: 'on_scene' },
        { name: '凯特琳', mode: 'on_scene' },
      ],
      entity_renames: [{ from_name: '黑衣女子', to_name: '沈清' }],
      memory_events: [
        {
          owner_names: ['沈清'],
          entity_names: ['沈清', '凯特琳'],
          focal_names: ['沈清'],
          concepts: ['身世揭晓'],
          open_hooks: ['旧钥匙去向'],
          summary:
            '这是一条超过两百字的完整测试记忆，用于验证系统落盘时绝对不会从句子中间硬生生拦腰截断，确保每个关键细节与因果转折都被完整保留下来。'.repeat(
              4,
            ),
          source_type: 'witnessed',
          source_detail: '图书馆二楼对话',
          salience: 'high',
        },
      ],
    });

    const applied = applyStage1Output(base, out, {
      chatId: 'c1',
      revId: 'rev2',
      floor: 2,
      storyTime: '第2天 上午',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });

    const renamed = applied.snapshot.entities.find((e) => e.entity_id === 'npc_mask');
    expect(renamed?.name).toBe('沈清');
    expect(renamed?.name_provisional).toBe(false);
    expect(renamed?.aliases).toContain('黑衣女子');
    expect(applied.snapshot.entities.find((e) => e.entity_id === 'npc_pending')?.status).toBe('active');
    // 绝不截断超过 200 字的完整句子
    expect(applied.memories[0].summary.length).toBeGreaterThan(240);
  });

  it('组织解散中止未了暗线、撤销管辖和专属刻度，重报、重建及势力决策都不能复活', () => {
    const base = WorldSnapshotSchema.parse({
      entities: [
        { entity_id: 'f', kind: 'faction', name: '船工会', aliases: ['船会'], leader_name: '林叔',
          state: { proactive_reach: { medium: '信件', message: '来议事' } } },
        { entity_id: 'n', kind: 'npc', name: '林叔' },
        { entity_id: 'r', kind: 'region', name: '北港', ruler_faction_id: 'f', controller: '船会' },
        { entity_id: 's', kind: 'region', name: '南港', controller: '船工会' },
        { entity_id: 'g', kind: 'faction', name: '渔业社', parent_id: 'f' },
      ],
      metrics: [
        { metric_id: 'm1', name: '船会内讧', faction_id: 'f', kind: 'pressure', value: 90 },
        { metric_id: 'm2', name: '港口建设', region_id: 'r', kind: 'growth', value: 30 },
      ],
      threads: ['active', 'incubating', 'converging', 'completed', 'active'].map((status, i) => ({
        thread_id: 'T' + i, owner_id: 'f', title: '交接', content: '移交账簿', kind: i === 4 ? 'promise' : 'world_plot', status,
      })),
    });
    const ctx = { chatId: 'c', revId: 'rev', floor: 4, storyDay: 5, storyTime: '第5天', storyOrder: 4, stanceEnabled: false };
    const reports = [{ name: '船会', reason: '全体表决解散' }, { name: '北港', reason: '误报' }];
    const { snapshot, memories, notes } = applyStage1Output(base, Stage1OutputSchema.parse({ deceased_reports: reports }), ctx);
    expect(base.entities[0].status).toBe('active');
    expect(snapshot.entities[0]).toMatchObject({
      status: 'deceased', deceased_at: '第5天', deceased_reason: '全体表决解散', state: { proactive_reach: null },
    });
    expect(snapshot.threads.map(t => t.status)).toEqual(['cancelled', 'cancelled', 'cancelled', 'completed', 'active']);
    expect(snapshot.threads[0].result).toBe('因船工会已消亡中止');
    expect(snapshot.entities[2]).toMatchObject({ status: 'active', ruler_faction_id: null });
    expect(snapshot.entities[2].controller).toBeUndefined();
    expect(snapshot.entities[3].controller).toBeUndefined();
    expect(snapshot.entities[4].parent_id).toBeNull();
    expect(snapshot.metrics.map(m => m.metric_id)).toEqual(['m2']);
    expect(memories).toMatchObject([{
      kind: 'episodic', salience: 'milestone', owner_ids: ['f'], concepts: ['消亡', '解散'],
      source_detail: '第 4 楼确认消亡', summary: '船工会已确认消亡/解散（第5天）：全体表决解散',
    }]);
    expect(notes).toContain('已消亡:船工会');

    const retry = applyStage1Output(snapshot, Stage1OutputSchema.parse({
      new_entities: [{ name: '船会', kind: 'faction', doctrine: '重新招募' }, { name: '新港', kind: 'region', controller: '船会' }],
      presence_map: [{ name: '船工会', mode: 'on_scene' }],
      on_scene_updates: [{ name: '船工会', doing: '复会' }, { name: '北港', controller: '船会' }],
      deceased_reports: reports,
    }), ctx);
    expect(retry.memories).toHaveLength(0);
    expect(retry.snapshot.entities.filter(e => e.kind === 'faction')).toHaveLength(2);
    expect(retry.snapshot.entities[0]).toEqual(snapshot.entities[0]);
    const delta = WorldDeltaSchema.parse({
      faction_turn_ran: true, faction_decisions: [{ faction_id: 'f', actor_id: 'n', evidence: '会长指令' }],
      entity_updates: [{ entity_id: 'f', doing: '发号施令' }, { entity_id: 'r', controller: '船工会' }],
      metric_ops: [{ faction_id: 'f', name: '船会内讧', value: 80 }],
    });
    const after = applyWorldDelta(retry.snapshot, delta, { ...ctx, factionTurnEnabled: true }).snapshot;
    expect(after.entities[0]).toEqual(snapshot.entities[0]);
    expect(after.metrics).toEqual(snapshot.metrics);
    for (const r of after.entities.filter(e => e.kind === 'region')) {
      expect(r.controller).toBeUndefined();
      expect(r.ruler_faction_id).toBeFalsy();
    }
    const chat = createDefaultChatMeta('c');
    chat.switches.faction_turn = true;
    const roster = buildStage1Messages({ chat, baseSnapshot: after, previousStoryDay: 5, previousStoryTime: '第5天', latestReply: '', userInput: '' });
    expect(JSON.stringify(roster)).toContain('船工会(faction,已消亡');
    const rev = RevisionSchema.parse({ chat_id: 'c', rev_id: 'rev', floor: 4, created_at: 1, snapshot: after });
    const book = projectWorldbookEntries(rev).map(e => e.content).join('\n');
    expect(book).toContain('【已知组织】\n- 渔业社');
    expect(book).not.toContain('【组织·船工会】');
    expect(book).toContain('【已消亡组织】\n- 船工会｜消亡时间：第5天｜原因：全体表决解散');
    const alone = WorldSnapshotSchema.parse({ entities: [after.entities[0]] });
    expect(isPluginEnabled('faction-turn', chat, alone, 10)).toBe(false);
    const only = projectWorldbookEntries({ ...rev, snapshot: alone }).map(e => e.content).join('\n');
    expect(only).toContain('【已消亡组织】');
    expect(only).not.toContain('【已知组织】');
  });

  it('保密组织消亡不会通过世界书或召回泄密，已故人物也不能重新补档', () => {
    const base = WorldSnapshotSchema.parse({ entities: [
      { entity_id: 'f', name: '秘社', kind: 'faction', visibility: 'secret' },
      { entity_id: 'n', name: '林叔', kind: 'npc', status: 'deceased' },
    ] });
    const { snapshot, memories } = applyStage1Output(base, Stage1OutputSchema.parse({
      new_entities: [{ name: '林叔', kind: 'npc', background: '重开药铺' }],
      deceased_reports: [{ name: '秘社', deceased_at: '第3天' }],
    }), { chatId: 'c', revId: 'rev', floor: 4, storyDay: 5, storyTime: '第5天', storyOrder: 4, stanceEnabled: false });
    expect(snapshot.entities[1]).toEqual(base.entities[1]);
    expect(memories).toMatchObject([{ visibility: 'secret', summary: '秘社已确认消亡/解散（第3天）：原因未明' }]);
    const rev = RevisionSchema.parse({ chat_id: 'c', rev_id: 'rev', floor: 4, story_order: 4, created_at: 1, snapshot });
    const book = projectWorldbookEntries(rev, { recalledMemories: memories }).map(e => e.content).join('\n');
    expect(book).toContain('【已故人物');
    expect(book).not.toContain('秘社');
  });

  it('Stage 2 代码级封杀幽灵实体，并验证 Stage 1 模型别名入库、目录/回溯表头与去楼层出戏词', () => {
    const base = createEmptySnapshot();
    base.entities.push(mkNpc('npc_real', '林婉'));

    const delta = WorldDeltaSchema.parse({
      narrative_note: '- 林婉 → 核对账册 → 发现缺页',
      thread_ops: [
        {
          op: 'add',
          kind: 'personal_plot',
          owner_id: 'npc_tate_morrison',
          title: '幽灵人物暗线',
          content: '不存在的人在行动',
        },
        {
          op: 'add',
          kind: 'personal_plot',
          owner_id: 'npc_real',
          title: '真实暗线',
          content: '林婉追查账册缺页',
        },
      ],
      memory_appends: [
        {
          owner_ids: ['npc_tate_morrison'],
          entity_ids: ['npc_tate_morrison'],
          concepts: ['幽灵'],
          summary: '幽灵人物的记忆应被拦',
          source_type: 'witnessed',
          source_detail: '侧门',
        },
      ],
    });

    const applied = applyWorldDelta(base, delta, {
      chatId: 'c1',
      revId: 'rev3',
      floor: 3,
      storyTime: '第3天',
      storyDay: 3,
      storyOrder: 3,
      stanceEnabled: true,
    });

    expect(applied.snapshot.threads).toHaveLength(1);
    expect(applied.snapshot.threads[0].title).toBe('真实暗线');
    expect(applied.memories).toHaveLength(0);
    expect(applied.notes.some((n) => n.includes('幽灵实体拦截'))).toBe(true);

    // 验证 Stage 1 模型别名建档 + 增量补全 + 世界书表头与零“第X楼”泄漏
    const s1 = applyStage1Output(
      applied.snapshot,
      Stage1OutputSchema.parse({
        story_time: '2018-09-03 09:00',
        player_location: '李高中 / 走廊',
        new_entities: [
          {
            name: '格温·斯黛西',
            kind: 'npc',
            aliases: ['格温', '斯黛西小姐', '格温·斯黛西', ''],
            identity_anchor: '鼓手',
          },
        ],
        on_scene_updates: [
          {
            name: '格温',
            aliases: ['白色幽灵', '格温'],
            doing: '调试鼓棒',
            afterglow_note: '最近情绪明显放松',
          },
        ],
      }),
      {
        chatId: 'c1',
        revId: 'rev4',
        floor: 15,
        storyTime: '2018-09-03 09:00',
        storyDay: 17777,
        storyOrder: 4,
        stanceEnabled: true,
      },
    );
    const gwen = s1.snapshot.entities.find((e) => e.name === '格温·斯黛西')!;
    expect(gwen.aliases).toEqual(['格温', '斯黛西小姐', '白色幽灵']);

    // 让林婉进入自动休眠并给格温制造重逢触发，验证不泄漏“楼”字，且纪要目录/记忆回溯带引导头
    const lin = s1.snapshot.entities.find((e) => e.name === '林婉')!;
    lin.status = 'sleeping_auto';
    lin.last_mentioned_floor = 1;
    gwen.last_mentioned_floor = 1;
    const wb = projectWorldbookEntries(
      {
        rev_id: 'rev4',
        chat_id: 'c1',
        floor: 15,
        swipe_id: 0,
        parent_rev_id: null,
        story_time: '2018-09-03 09:00',
        story_day: 17777,
        story_order: 4,
        floor_content_hash: 'h',
        player_region_id: null,
        stage1_ok: true,
        stage2_status: 'ok',
        created_at: Date.now(),
        snapshot: s1.snapshot,
      },
      {
        chronicleIndex: [
          {
            memory_id: 'chr_1',
            chat_id: 'c1',
            kind: 'chronicle',
            owner_ids: [],
            entity_ids: [],
            focal_entity_ids: [],
            concepts: [],
            open_hooks: [],
            location: '走廊',
            summary: '初遇格温',
            propagation_path: [],
            source_type: 'witnessed',
            source_detail: '第 1 楼',
            visibility: 'public',
            salience: 'normal',
            pinned: false,
            locked: false,
            reveal_order: 1,
            created_rev_id: 'rev1',
            invalidated_rev_ids: [],
            content_hash: 'hc',
            story_time: '2018-09-03 08:00',
            story_day: 17777,
            created_at: Date.now(),
          },
        ],
        recalledMemories: [
          {
            memory_id: 'mem_1',
            chat_id: 'c1',
            kind: 'episodic',
            owner_ids: [],
            entity_ids: [],
            focal_entity_ids: [],
            concepts: [],
            open_hooks: [],
            summary: '约定放学后听排练',
            propagation_path: [],
            source_type: 'witnessed',
            source_detail: '当面约定',
            visibility: 'public',
            salience: 'normal',
            pinned: false,
            locked: false,
            reveal_order: 2,
            created_rev_id: 'rev2',
            invalidated_rev_ids: [],
            content_hash: 'hm',
            story_time: '2018-09-03 08:20',
            story_day: 17777,
            created_at: Date.now(),
          },
        ],
      },
    );
    const gwenDetail = wb.find((e) => e.id === `detail:${gwen.entity_id}`)!;
    expect(gwenDetail.keys).toEqual(['格温·斯黛西', '格温', '斯黛西小姐', '白色幽灵']);
    const sleepingArchive = wb.find((e) => e.id === `archive:${lin.entity_id}`)!;
    expect(sleepingArchive.content).not.toContain('楼');
    const reunionEntry = wb.find((e) => e.id === `reunion:${gwen.entity_id}`)!;
    expect(reunionEntry.content).toContain('最近情绪明显放松');
    expect(reunionEntry.content).not.toContain('楼');
    const chrIdx = wb.find((e) => e.id === 'chronicle_index')!;
    expect(chrIdx.content).toContain('已发生的剧情时间线目录');
    expect(chrIdx.content).toContain('- [2018-09-03 08:00｜走廊] 初遇格温');
    const memIdx = wb.find((e) => e.id === 'recalled_memories')!;
    expect(memIdx.content).toContain('过往历史记忆与原话回溯');
  });

  it('双时态失效门禁（回滚复活）+ L1 传人名解析与 2-hop 图扩散 + 主 AI 记忆回流防剧透', async () => {
    const npcA = mkNpc('npc_a', '林婉');
    const npcB = mkNpc('npc_b', '周珩');
    const oldMem: MemoryRecord = {
      memory_id: 'm_old',
      chat_id: 'c1',
      kind: 'episodic',
      owner_ids: ['npc_a'],
      entity_ids: ['npc_a'],
      focal_entity_ids: ['npc_a'],
      concepts: ['工作变动'],
      open_hooks: [],
      summary: '林婉在东城茶馆当账房',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '第1楼',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: 'r1',
      invalidated_rev_ids: ['r2'],
      content_hash: hashText('林婉在东城茶馆当账房'),
      story_time: '第1天',
      story_day: 1,
      created_at: 1,
    };
    const newMem: MemoryRecord = {
      ...oldMem,
      memory_id: 'm_new',
      summary: '林婉已经辞掉茶馆账房，转去城北药铺管货',
      created_rev_id: 'r2',
      invalidated_rev_ids: [],
      reveal_order: 2,
      content_hash: hashText('林婉已经辞掉茶馆账房，转去城北药铺管货'),
      open_hooks: ['药铺密账'],
      created_at: 2,
    };
    const bridgeMem: MemoryRecord = {
      ...newMem,
      memory_id: 'm_bridge',
      owner_ids: ['npc_b'],
      entity_ids: ['npc_b'],
      focal_entity_ids: ['npc_b'],
      concepts: ['药铺密账'],
      open_hooks: ['药铺密账'],
      summary: '周珩深夜把一捆账本藏进城北仓库地窖',
      created_rev_id: 'r2',
      content_hash: hashText('周珩深夜把一捆账本藏进城北仓库地窖'),
      created_at: 3,
    };
    const secretReflection: MemoryRecord = {
      ...newMem,
      memory_id: 'm_ref',
      kind: 'reflection',
      summary: '【隐藏反思】林婉决定暗中调查主角',
      created_rev_id: 'r2',
      content_hash: hashText('ref'),
    };

    // 当前分支包含 r2 → 旧记忆 m_old 自动失效隐藏
    const resNow = searchMemoriesL1([oldMem, newMem, bridgeMem], [], {
      query: '林婉 药铺密账',
      entity_ids: ['林婉'], // 直接传中文人名也必须解析成功
      entities: [npcA, npcB],
      max_order: 2,
      ancestor_rev_ids: new Set(['r1', 'r2']),
    });
    expect(resNow.hits.some((h) => h.memory.memory_id === 'm_old')).toBe(false);
    expect(resNow.hits.some((h) => h.memory.memory_id === 'm_new')).toBe(true);
    // 2-hop 图扩散捞出未直呼林婉名字但共享「药铺密账」的周珩旧账
    expect(resNow.hits.some((h) => h.memory.memory_id === 'm_bridge')).toBe(true);

    // 删楼回滚到 r1 → m_old 自动复活
    const resRollback = searchMemoriesL1([oldMem, newMem], [], {
      query: '林婉 茶馆',
      entities: [npcA],
      max_order: 1,
      ancestor_rev_ids: new Set(['r1']),
    });
    expect(resRollback.hits.map((h) => h.memory.memory_id)).toEqual(['m_old']);

    // 主 AI 记忆回流投影：包含正常回忆，严防泄漏隐藏 reflection
    const snap = createEmptySnapshot();
    snap.entities.push(npcA);
    const entries = projectWorldbookEntries(
      {
        rev_id: 'r2',
        chat_id: 'c1',
        floor: 2,
        swipe_id: 0,
        parent_rev_id: 'r1',
        story_time: '第2天',
        story_day: 2,
        story_order: 2,
        floor_content_hash: 'h2',
        player_region_id: null,
        stage1_ok: true,
        stage2_status: 'ok',
        created_at: 2,
        snapshot: snap,
      },
      { recalledMemories: [newMem, secretReflection] },
    );
    const memEntry = entries.find((e) => e.role === 'memory');
    expect(memEntry).toBeDefined();
    expect(memEntry?.content).toContain('转去城北药铺管货');
    expect(memEntry?.content).not.toContain('隐藏反思');
  });

  it('L3 Decisions 支持纯寒暄 0 分零命中门控与指纹 LRU 缓存', async () => {
    clearDecisionScoreCache();
    const repo = new MemoryWorldRepository();
    const m1: MemoryRecord = {
      memory_id: 'm1',
      chat_id: 'c1',
      kind: 'episodic',
      owner_ids: [],
      entity_ids: [],
      focal_entity_ids: [],
      concepts: ['旧约'],
      open_hooks: [],
      summary: '昨晚在桥头约定归还青铜钥匙',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '正文',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: 'r1',
      invalidated_rev_ids: [],
      content_hash: hashText('昨晚在桥头约定归还青铜钥匙'),
      story_time: '第1天',
      story_day: 1,
      created_at: 1,
    };
    await repo.upsertMemories([m1]);

    let decCalls = 0;
    const mockFetch: typeof fetch = async () => {
      decCalls++;
      return new Response(
        JSON.stringify({ answers: { q0: { score: 0, confidence: 0.95 } } }),
        { status: 200 },
      );
    };

    const run = () =>
      searchMemoriesHybrid({
        chatId: 'c1',
        repo,
        allMemories: [m1],
        disclosureEdges: [],
        request: { query: '你好呀，早上好', max_order: 1, ancestor_rev_ids: new Set(['r1']) },
        config: {
          decisions: {
            baseUrl: 'https://generativelanguage.googleapis.com/v1beta/decisions',
            keysRaw: 'k_cache_test',
            model: 'gemini-decision-1',
          },
        },
        minDecisionScore: 1.8,
        fetchFn: mockFetch,
      });

    const r1 = await run();
    const r2 = await run();
    expect(r1.hits).toHaveLength(0);
    expect(r2.hits).toHaveLength(0);
    // 第二次同输入直接命中指纹缓存，不重复发请求
    expect(decCalls).toBe(1);
  });

  it('Stage 2 闸门：仅有 region 或仅流逝 5 分钟时自动跳过，不硬演幕后', async () => {
    const repo = new MemoryWorldRepository();
    let calls = 0;
    const mockLlm: LlmCaller = async () => {
      calls++;
      return {
        content: JSON.stringify({
          story_time: '2018-09-03 07:35',
          time_span_hours: 0.08,
          player_location: '罗伯特·E·李公立高中 / 二楼英语教室',
          presence_map: [{ name: '哈里斯先生', mode: 'on_scene' }],
          new_entities: [{ name: '哈里斯先生', kind: 'npc', identity_anchor: '英语教师' }],
        }),
        tool_calls: [],
        usage: { prompt: 100, completion: 50, cached: 0 },
      };
    };

    const engine = new WorldEngine({ repo, llm: mockLlm });
    const res = await engine.runRound({
      chatId: 'c_gate',
      floor: 1,
      swipeId: 0,
      latestReply: '哈里斯先生点完名，让你坐回座位。'.repeat(6),
    });

    expect(calls).toBe(1); // 仅跑 Stage 1，直接跳过 Stage 2
    expect(res.revision.stage2_status).toBe('skipped');
  });

  it('关闭幕后后现场记录、召回与世界书照常工作，重开只推演新流逝的时间', async () => {
    const repo = new MemoryWorldRepository();
    const chatId = 'backstage-switch';
    const backstage: string[] = [];
    const usage = { prompt: 1, completion: 1, cached: 0 };
    const summary = '苏晴在码头签收了药箱。';
    const rounds = [
      { story_time: '第1天 08:00', time_span_hours: 0.25, new_entities: [{ name: '林婉', kind: 'npc', identity_anchor: '掌柜' }] },
      {
        story_time: '第155天 08:00', time_span_hours: 0.25,
        new_entities: [{ name: '苏晴', kind: 'npc', identity_anchor: '医师' }],
        presence_map: [{ name: '苏晴', mode: 'on_scene' }],
        chronicle_entry: { summary, entity_names: ['苏晴'] },
        memory_events: [{ owner_names: ['苏晴'], summary: '封条上有红印。', source_type: 'witnessed', source_detail: '亲眼查看封条' }],
      },
      { story_time: '第155天 09:00', time_span_hours: 1 },
    ];
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: JSON.stringify(rounds.shift()), tool_calls: [], usage }),
      backstageLlm: async (req) => {
        backstage.push(JSON.stringify(req.messages));
        return { content: JSON.stringify({
          narrative_note: '林婉开始核对账簿。', entity_updates: [{ name: '林婉', doing: '核对账簿' }],
        }), tool_calls: [], usage };
      },
    });
    const run = (floor: number) => engine.runRound({ chatId, floor, swipeId: 0, latestReply: '码头交接' + floor });
    expect((await engine.ensureChat(chatId)).switches.backstage_enabled).toBe(true);
    expect((await run(1)).revision.snapshot.backstage_clock?.pending_hours).toBe(0.25);
    await engine.updateChatSwitches(chatId, { backstage_enabled: false });
    const { revision, notes } = await run(2);
    expect(backstage).toHaveLength(0);
    expect(notes).toContain('已关闭幕后推演，仅保留现场记录与记忆召回，跳过 Stage 2');
    expect(revision).toMatchObject({ stage1_ok: true, stage2_status: 'skipped' });
    expect(revision.snapshot.entities.map(e => e.name)).toContain('苏晴');
    expect((await repo.getRevision(revision.rev_id))?.snapshot.backstage_clock).toEqual({ pending_hours: 0, rhythm_hours: 0 });
    expect((await repo.listMemories(chatId)).map(m => m.summary)).toContain('封条上有红印。');
    const recall = await engine.prepareMainAiContext(chatId, '苏晴的药箱', { skipRecentChronicles: 0 });
    expect(recall.chronicleIndex.map(m => m.summary)).toContain(summary);
    expect(recall.recalledMemories.map(m => m.summary)).toContain(summary);
    const book = projectWorldbookEntries(revision, recall).map(e => e.content).join('\n');
    expect(book).toContain('苏晴');
    expect(book).toContain(summary);

    await engine.updateChatSwitches(chatId, { backstage_enabled: true });
    const resumed = await run(3);
    expect(resumed.revision.stage2_status).toBe('ok');
    expect(resumed.revision.snapshot.entities.find(e => e.name === '林婉')?.state.doing).toBe('核对账簿');
    expect(backstage).toHaveLength(1);
    expect(backstage[0]).toContain('本轮流逝时长:1 小时');
    expect(resumed.revision.snapshot.backstage_clock).toEqual({ pending_hours: 0, rhythm_hours: 1 });
  });

  it('Stage 1 与 Stage 2 支持配置不同模型并独立分流调用', async () => {
    const repo = new MemoryWorldRepository();
    let s1Calls = 0;
    let s2Calls = 0;

    const stage1Llm: LlmCaller = async () => {
      s1Calls++;
      if (s1Calls === 1) {
        return {
          content: JSON.stringify({
            story_time: '第1天 08:00',
            time_span_hours: 1,
            player_location: '青石镇 / 茶馆',
            presence_map: [{ name: '阿青', mode: 'on_scene' }],
            new_entities: [
              { name: '阿青', kind: 'npc', identity_anchor: '茶馆伙计' },
              { name: '林婉', kind: 'npc', identity_anchor: '药铺掌柜' },
            ],
          }),
          tool_calls: [],
          usage: { prompt: 100, completion: 40, cached: 0 },
        };
      }
      return {
        content: JSON.stringify({
          story_time: '第1天 11:00',
          time_span_hours: 3,
          player_location: '青石镇 / 茶馆',
          presence_map: [{ name: '阿青', mode: 'on_scene' }],
        }),
        tool_calls: [],
        usage: { prompt: 120, completion: 45, cached: 0 },
      };
    };

    const stage2Llm: LlmCaller = async () => {
      s2Calls++;
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc_1',
            type: 'function',
            function: {
              name: 'commit_world_delta',
              arguments: JSON.stringify({
                narrative_note: '- 林婉 → 清点药材 → 发现当归断货',
                entity_updates: [{ name: '林婉', doing: '盘点仓库药材' }],
              }),
            },
          },
        ],
        usage: { prompt: 200, completion: 60, cached: 0 },
      };
    };

    const engine = new WorldEngine({
      repo,
      llm: stage1Llm,
      backstageLlm: stage2Llm,
      modelName: 'deepseek-flash',
      stage2ModelName: 'claude-sonnet',
    });

    await engine.runRound({
      chatId: 'c_dual_model',
      floor: 1,
      swipeId: 0,
      latestReply: '上午在茶馆坐下，阿青过来倒茶，聊起林婉开了家药铺。'.repeat(4),
    });
    const r2 = await engine.runRound({
      chatId: 'c_dual_model',
      floor: 2,
      swipeId: 0,
      latestReply: '三个小时后你仍在茶馆与阿青对弈，并未出门。'.repeat(4),
    });

    expect(s1Calls).toBe(2);
    expect(s2Calls).toBeGreaterThanOrEqual(1);
    expect(r2.trace.model).toBe('deepseek-flash');
    expect(r2.trace.stage2_model).toBe('claude-sonnet');
    expect(r2.revision.stage2_status).toBe('ok');
  });

  it('AI 世界书智能筛选：保留带 [mvu_plot] 前缀的真实事件设定，剔除变量更新/文风并标注理由，非法 JSON 严格抛错', async () => {
    const candidates = [
      {
        entry_key: '美高新版::1',
        book_name: '美高新版',
        source_kind: 'char_primary' as const,
        uid: '1',
        name: '学校概览',
        content: '# 学校概览 罗伯特·E·李高中位于德州斯特林镇。',
        keys: ['李高中'],
        constant: true,
        enabled: true,
        has_script: false,
        char_count: 25,
        preview: '# 学校概览 罗伯特·E·李高中位于德州斯特林镇。',
        default_selected: true,
      },
      {
        entry_key: '美高新版::11',
        book_name: '美高新版',
        source_kind: 'char_primary' as const,
        uid: '11',
        name: '[mvu_plot]晋升派对',
        content: '# 事件档案: 晋升派对 拉拉队内部在新学年针对新生举办的秘密派对。',
        keys: ['晋升派对'],
        constant: true,
        enabled: true,
        has_script: false,
        char_count: 34,
        preview: '# 事件档案: 晋升派对 拉拉队内部在新学年针对新生举办的秘密派对。',
        default_selected: true,
      },
      {
        entry_key: '美高新版::51',
        book_name: '美高新版',
        source_kind: 'char_primary' as const,
        uid: '51',
        name: '[mvu_update]变量更新',
        content: '在每次回复的绝对末尾，你必须执行变量更新程序。',
        keys: [],
        constant: true,
        enabled: true,
        has_script: false,
        char_count: 22,
        preview: '在每次回复的绝对末尾，你必须执行变量更新程序。',
        default_selected: true,
      },
      {
        entry_key: '美高新版::96',
        book_name: '美高新版',
        source_kind: 'char_primary' as const,
        uid: '96',
        name: '[mvu_plot]测试文风',
        content: '<writing_style> 生成内容严格遵循德州青春剧文体指导 </writing_style>',
        keys: [],
        constant: true,
        enabled: true,
        has_script: false,
        char_count: 38,
        preview: '<writing_style> 生成内容严格遵循德州青春剧文体指导 </writing_style>',
        default_selected: true,
      },
    ];

    let capturedUserPrompt = '';
    const mockLlm: LlmCaller = async ({ messages }) => {
      capturedUserPrompt = messages[1]?.content ?? '';
      return {
        content: JSON.stringify({
          selectedIds: [1, 2],
          excludedReasons: { '3': 'MVU变量更新指令', '4': '正文文风指导' },
        }),
        tool_calls: [],
        usage: { prompt: 300, completion: 40, cached: 0 },
      };
    };

    const res = await selectWorldLoreEntriesWithAi(mockLlm, candidates);
    expect(capturedUserPrompt).toContain('[mvu_plot]晋升派对');
    expect(capturedUserPrompt).toContain('线索：# 事件档案: 晋升派对');
    expect(res.selectedKeys).toEqual(['美高新版::1', '美高新版::11']);
    expect(res.keptCount).toBe(2);
    expect(res.totalCount).toBe(4);
    expect(res.excludedReasonsByKey['美高新版::51']).toBe('MVU变量更新指令');
    expect(res.excludedReasonsByKey['美高新版::96']).toBe('正文文风指导');

    expect(() => parseLoreAutoSelectResponse('not json', candidates)).toThrow();
    expect(() =>
      parseLoreAutoSelectResponse(JSON.stringify({ selectedIds: [999] }), candidates),
    ).toThrow();
  });

  it('冷启动跨批保留开场白原文与已出场名单，且按目录勾选输出绝不截断原文', async () => {
    const longContent = '阿格尼丝是李高中的十五岁转校生，' + '背景详述。'.repeat(120);
    const catalog = {
      char_key: '美高之路',
      char_name: '美高之路',
      description: '德州小镇高中物语',
      scenario: '开学第一天',
      opening_text: '玛丽亚·布伦南坐在教室前排回过头来打招呼。',
      entries: [
        {
          entry_key: '美高新版::1',
          book_name: '美高新版',
          source_kind: 'char_primary' as const,
          uid: '1',
          name: '玛丽亚·布伦南',
          content: '玛丽亚是拉拉队核心成员。'.repeat(20),
          keys: ['玛丽亚'],
          constant: false,
          enabled: true,
          has_script: false,
          char_count: 240,
          preview: '玛丽亚是拉拉队核心成员。',
          default_selected: true,
        },
        {
          entry_key: '美高新版::2',
          book_name: '美高新版',
          source_kind: 'char_primary' as const,
          uid: '2',
          name: '阿格尼丝',
          content: longContent,
          keys: ['阿格尼丝'],
          constant: false,
          enabled: true,
          has_script: false,
          char_count: longContent.length,
          preview: '阿格尼丝是李高中的十五岁转校生',
          default_selected: true,
        },
        {
          entry_key: '全局书::9',
          book_name: '全局书',
          source_kind: 'global' as const,
          uid: '9',
          name: 'NSFW指导',
          content: '文风说明',
          keys: [],
          constant: true,
          enabled: true,
          has_script: false,
          char_count: 4,
          preview: '文风说明',
          default_selected: false,
        },
      ],
    };

    const source = buildWorldLoreSourceFromCatalog(
      catalog,
      new Set(['美高新版::1', '美高新版::2']),
    );
    expect(source.entries).toHaveLength(2);
    expect(source.entries[1].content).toBe(longContent);

    const batchPrompts: string[] = [];
    let callIdx = 0;
    const mockLlm: LlmCaller = async ({ messages }) => {
      batchPrompts.push(messages[1]?.content ?? '');
      callIdx++;
      if (callIdx === 1) {
        return {
          content: JSON.stringify({
            world_baseline_fragment: '德州斯特林镇李高中。',
            npcs: [{ name: '玛丽亚·布伦南', identity_anchor: '拉拉队核心', appeared_in_opening: true }],
          }),
          tool_calls: [],
          usage: { prompt: 100, completion: 30, cached: 0 },
        };
      }
      return {
        content: JSON.stringify({
          world_baseline_fragment: '',
          npcs: [{ name: '阿格尼丝', identity_anchor: '转校生', appeared_in_opening: false }],
        }),
        tool_calls: [],
        usage: { prompt: 100, completion: 30, cached: 0 },
      };
    };

    const booted = await runWorldBootstrap(mockLlm, source, { maxBatchChars: 300 });
    expect(booted.batchCount).toBe(2);
    expect(batchPrompts[1]).toContain('玛丽亚·布伦南坐在教室前排回过头来打招呼');
    expect(batchPrompts[1]).toContain('【开场白已确认出场人物】玛丽亚·布伦南');
    const maria = booted.snapshot.entities.find((e) => e.name === '玛丽亚·布伦南');
    const agnes = booted.snapshot.entities.find((e) => e.name === '阿格尼丝');
    expect(maria?.status).toBe('active');
    expect(agnes?.status).toBe('unintroduced');
    // 校验冷启动两批共享固定前缀（角色卡+开场白+契约置于变化批次段之前）
    const p1Prefix = batchPrompts[0].split('【冷启动批次】')[0];
    const p2Prefix = batchPrompts[1].split('【冷启动批次】')[0];
    expect(p1Prefix.length).toBeGreaterThan(100);
    expect(p1Prefix).toBe(p2Prefix);
  });

  it('地区树/组织树跨批解析 + 驱动内核防剧透投影（严禁泄漏暗线账本与保密组织）+ 祖先地区传闻可达', () => {
    const merged = mergeBootstrapOutputs([
      {
        world_baseline_fragment: '德州小镇校园生态',
        initial_story_time: '2018-09-03 08:00',
        player_location: '斯特林镇 / 罗伯特·E·李高中 / 主教学楼',
        regions: [
          {
            name: '罗伯特·E·李高中',
            aliases: ['李高中'],
            parent_name: '斯特林镇',
            identity_anchor: '小镇公立高中',
            situation: '开学日新生筛选氛围紧绷',
            controller: '校方与学生会',
            location_detail: '镇中心偏北',
          },
          {
            name: '主教学楼',
            aliases: ['教学楼'],
            parent_name: '罗伯特·E·李高中',
            identity_anchor: '四层核心教学区',
            situation: '走廊按年级圈子划分地盘',
            location_detail: '含二楼英语教室与储物柜走廊',
          },
        ],
        factions: [
          {
            name: '逆者拉拉队',
            parent_name: '罗伯特·E·李高中',
            region_name: '罗伯特·E·李高中',
            identity_anchor: '校园顶层富家女社团',
            faction_goal: '巩固全校社交霸权',
            doing: '筹备九月秘密晋升派对',
            mood_state: '活跃',
            doctrine: '排斥外圈层',
            leverage: '校园舆论与富商家庭背景',
            leader_name: '玛丽亚·布伦南',
            visibility: 'public',
          },
          {
            name: '香奈儿们',
            parent_name: '逆者拉拉队',
            region_name: '罗伯特·E·李高中',
            identity_anchor: '拉拉队内部铁杆小圈子',
            visibility: 'public',
          },
          {
            name: '超自然结界议会',
            parent_name: '罗伯特·E·李高中',
            identity_anchor: '隐秘女巫核心',
            faction_goal: '秘密监控校内异类波动',
            doing: '周三晚开启地下结界',
            visibility: 'secret',
          },
        ],
        npcs: [
          {
            name: '玛丽亚·布伦南',
            aliases: ['玛丽亚'],
            identity_anchor: '11年级拉拉队长，作息围绕训练与派对',
            current_goal: '拿下本届返校节皇后',
            inner_burden: '担心高年级换届后失去绝对控制权',
            secret_scheme: '暗中联合校外渠道收集竞争对手黑料',
            resources: '拉拉队核心圈与校园八卦账号渠道',
            region_name: '罗伯特·E·李高中',
            location_detail: '综合体育馆',
            appeared_in_opening: true,
          },
        ],
        initial_relations: [],
        initial_threads: [
          {
            kind: 'world_plot',
            owner_name: '逆者拉拉队',
            title: '九月秘密晋升派对',
            content: '拉拉队准备在新学年首月举办内部筛选派对',
            visibility: 'secret',
            due_label: '9月下旬',
            clock_steps: 6,
            clock_progress: 1,
          },
        ],
        initial_metrics: [
          {
            name: '校园阶级张力',
            kind: 'pressure',
            value: 58,
            trend: 'rising',
            visibility: 'public',
            rationale: '新学年新生涌入引发老圈子试探',
          },
        ],
        initial_rumors: [
          {
            core_fact: '镇上废弃仓库本周末将办地下派对',
            mutated_text: '听说镇北铁盒仓库周五夜里有大局',
            channels: ['斯特林镇'],
            visibility: 'public',
          },
        ],
      },
      {
        world_baseline_fragment: '',
        regions: [
          {
            name: '斯特林镇',
            aliases: ['镇上'],
            identity_anchor: '休斯顿西北边缘的锈带通勤小镇',
            situation: '贫富分区明显，老工业区治安松散',
            adjacent_names: ['罗伯特·E·李高中'],
          },
        ],
        factions: [],
        npcs: [],
        initial_relations: [],
        initial_threads: [],
        initial_metrics: [],
        initial_rumors: [],
      },
    ]);

    const town = merged.snapshot.entities.find((e) => e.name === '斯特林镇')!;
    const school = merged.snapshot.entities.find((e) => e.name === '罗伯特·E·李高中')!;
    const building = merged.snapshot.entities.find((e) => e.name === '主教学楼')!;
    const cheer = merged.snapshot.entities.find((e) => e.name === '逆者拉拉队')!;
    const chanels = merged.snapshot.entities.find((e) => e.name === '香奈儿们')!;
    const maria = merged.snapshot.entities.find((e) => e.name === '玛丽亚·布伦南')!;

    expect(school.parent_id).toBe(town.entity_id);
    expect(building.parent_id).toBe(school.entity_id);
    expect(cheer.parent_id).toBe(school.entity_id);
    expect(chanels.parent_id).toBe(cheer.entity_id);
    expect(merged.playerRegionId).toBe(building.entity_id);
    expect(merged.snapshot.threads).toHaveLength(1);
    expect(merged.snapshot.threads[0].owner_id).toBe(cheer.entity_id);
    expect(merged.snapshot.metrics).toHaveLength(1);
    expect(maria.state.secret_scheme).toContain('收集竞争对手黑料');

    const wb = projectWorldbookEntries({
      rev_id: 'rev0',
      chat_id: 'c1',
      floor: 0,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: merged.storyTime,
      story_day: merged.storyDay,
      story_order: 0,
      floor_content_hash: 'h0',
      player_region_id: merged.playerRegionId,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1,
      snapshot: merged.snapshot,
    });

    const overview = wb.find((e) => e.role === 'overview')!;
    expect(overview.content).toContain('斯特林镇 / 罗伯特·E·李高中 / 主教学楼');
    expect(overview.content).toContain('听说镇北铁盒仓库周五夜里有大局'); // 祖先地区传闻穿透
    expect(overview.content).toContain('逆者拉拉队');
    expect(overview.content).not.toContain('超自然结界议会'); // 保密组织绝不泄出

    const mariaDetail = wb.find((e) => e.id === `detail:${maria.entity_id}`)!;
    expect(mariaDetail.content).toContain('拿下本届返校节皇后');
    expect(mariaDetail.content).toContain('担心高年级换届后失去绝对控制权');
    expect(mariaDetail.content).toContain('幕后底牌（仅限写手控场');
    expect(mariaDetail.content).toContain('收集竞争对手黑料');
    expect(overview.content).not.toContain('收集竞争对手黑料'); // 仅绿灯给写手控场，不进蓝灯概览

    expect(wb.some((e) => e.comment.includes('超自然结界议会'))).toBe(false);
    expect(wb.some((e) => e.comment.includes('组织动态·逆者拉拉队'))).toBe(true);
  });

  it('世界书增量 Diff：无变化 0 写入跳过，单条更新原地保留 uid 且绝不触碰原世界书条目', () => {
    const userNativeEntry = { uid: 1, name: '学校概览', content: '原生设定', enabled: true };
    const specA = {
      id: 'overview',
      comment: '【彼方世界】世界与众人概览',
      keys: [],
      constant: true,
      content: '时刻：第1天',
      role: 'overview' as const,
    };
    const specB = {
      id: 'detail:npc_1',
      comment: '【彼方世界】人物明细·林婉',
      keys: ['林婉'],
      constant: false,
      content: '位置：茶馆',
      role: 'detail' as const,
    };

    // 首次创建：保留原生条目 + 新增 2 条
    const first = planWorldbookDiff([userNativeEntry], [specA, specB]);
    expect(first.changed).toBe(true);
    expect(first.created).toBe(2);
    expect(first.nextEntries).toHaveLength(3);
    expect(first.nextEntries[0]).toBe(userNativeEntry);

    // 宿主丢掉 extra 后仍可管理生成条目，同名和相似标题的手写条目均保留。
    const handwritten = [specA.comment, specB.comment, specB.comment + '补遗'].map((name) => ({ name, content: '手写' }));
    const generated = { ...first.nextEntries[2], uid: 42, extra: undefined };
    const synced = planWorldbookDiff([...handwritten, generated], [{ ...specB, content: '新位置' }]);
    expect(synced.updated).toBe(1);
    expect(synced.nextEntries[3].uid).toBe(42);
    expect(planWorldbookDiff([...handwritten, generated], []).nextEntries).toEqual(handwritten);

    // 模拟宿主分配了 uid
    const persisted = first.nextEntries.map((e, i) => ({ ...e, uid: i + 1 }));

    // 第二次完全无变化 → changed=false，0 写入跳过
    const noop = planWorldbookDiff(persisted, [specA, specB]);
    expect(noop.changed).toBe(false);
    expect(noop.unchanged).toBe(2);
    expect(noop.created + noop.updated + noop.deleted).toBe(0);

    // 仅改动 specB 内容 → 原地保留 specA 对象与 specB 的 uid=3
    const specBUpdated = { ...specB, content: '位置：药铺' };
    const partial = planWorldbookDiff(persisted, [specA, specBUpdated]);
    expect(partial.changed).toBe(true);
    expect(partial.unchanged).toBe(1);
    expect(partial.updated).toBe(1);
    expect(partial.created).toBe(0);
    expect(partial.deleted).toBe(0);
    expect(partial.nextEntries[1]).toBe(persisted[1]);
    expect(partial.nextEntries[2].uid).toBe(3);
    expect(partial.nextEntries[2].content).toBe('位置：药铺');

    // 删除 specB、新增 specC
    const specC = {
      id: 'detail:fac_1',
      comment: '【彼方世界】组织动态·学生会',
      keys: ['学生会'],
      constant: false,
      content: '现状：活跃',
      role: 'detail' as const,
    };
    const addDel = planWorldbookDiff(persisted, [specA, specC]);
    expect(addDel.changed).toBe(true);
    expect(addDel.unchanged).toBe(1);
    expect(addDel.deleted).toBe(1);
    expect(addDel.created).toBe(1);
    expect(addDel.nextEntries[0]).toBe(persisted[0]);
  });

  it('老项目避坑全集回归：栈式标签过滤、3~6位年份与占位词、停滞结账/暗线保护/跨地传信闸、本地异象与传播时滞', () => {
    // 1. 栈式标签过滤：思维链里的 stray <branches> 绝不吞掉后面的正文
    const messyReply = [
      '<think_nya>思考中：正文结束后依次输出 `<branches>` 供玩家选择</think_nya>',
      '这是必须保留的正文内容，哈里斯先生把保温杯重重顿在讲台上。',
      '<branches>选项A / 选项B</branches>',
      '<!-- 隐藏注释 -->',
    ].join('\n');
    const stripped = stripReplyTags(messyReply, ['think_nya~', 'branches']);
    expect(stripped).toContain('这是必须保留的正文内容');
    expect(stripped).not.toContain('思考中');
    expect(stripped).not.toContain('选项A');
    expect(stripped).not.toContain('隐藏注释');

    // 世界的通信条件只读明确分类，不从年号、年代和说明猜。
    expect(parseStoryDay('0137年6月12日 08:00')).not.toBeNull();
    expect(parseStoryDay('12640-03-01 10:19')).not.toBeNull();
    expect(clampStoryTime('', '2018-09-03 08:00').storyTime).toBe('2018-09-03 08:00');
    expect(clampStoryTime('2018-09-03 24:00', '').storyTime).toBe('2018-09-03 23:59');
    const batch = { world_baseline_fragment: '手机与飞鸽', initial_story_time: '2018-09-03',
      regions: [], factions: [], npcs: [], initial_metrics: [], initial_relations: [], initial_threads: [], initial_rumors: [] };
    expect(mergeBootstrapOutputs([batch]).commSpeed).toBeUndefined();
    for (const comm_speed of ['ancient', 'early_modern', 'modern'] as const) {
      expect(mergeBootstrapOutputs([{ ...batch, comm_speed }]).commSpeed).toBe(comm_speed);
    }

    // 4. 暗线账本空串保护 + 跨地传信依据闸 + 停滞计数
    const regA = {
      ...mkNpc('reg_a', '青石镇'),
      kind: 'region' as const,
      adjacent_region_ids: ['reg_b'],
    };
    const regB = {
      ...mkNpc('reg_b', '临安府'),
      kind: 'region' as const,
      adjacent_region_ids: ['reg_a'],
    };
    const npcA = mkNpc('npc_a', '林婉');
    npcA.state.location_region_id = 'reg_a';
    npcA.state.location_detail = '青石镇药铺';
    npcA.state.doing = '盘点药材';
    npcA.state.secret_scheme = '暗中查探税银去向';
    npcA.state.core_stagnant_rounds = 5;

    const npcStranger = mkNpc('npc_c', '赵远');
    npcStranger.state.location_region_id = 'reg_b';
    npcStranger.state.location_detail = '临安府码头';

    const base = createEmptySnapshot();
    base.entities.push(regA, regB, npcA, npcStranger);
    base.last_major_change_day = 10;
    base.threads.push(
      {
        thread_id: 'T_old',
        kind: 'world_plot',
        owner_id: null,
        counterparty_ids: [],
        location_region_id: 'reg_a',
        title: '远古旧案',
        content: '很久以前的案子',
        frozen: false,
        visibility: 'public',
        status: 'completed',
        due_day: null,
        ended_day: 1,
        last_progress_time: '第1天',
      },
      {
        thread_id: 'T_sec',
        kind: 'world_plot',
        owner_id: 'npc_a',
        counterparty_ids: [],
        location_region_id: 'reg_a',
        title: '私盐密道',
        content: '暗中运送私盐（底牌）',
        frozen: false,
        visibility: 'secret',
        status: 'active',
        due_day: null,
        external_sign: '药铺后巷深夜频繁出现陌生骡车车辙',
        last_progress_time: '第50天',
      },
    );
    base.rumors.push({
      rumor_id: 'rum_adj',
      status: 'ripe',
      core_fact: '临安府漕运改道',
      mutated_text: '临安府码头近日封锁改道',
      channels: ['reg_b'],
      earliest_reveal_day: 50,
      ttl_days: 14,
      visibility: 'public',
      origin_region_id: 'reg_b',
      created_day: 50,
      spread_scope: 'regional',
    });

    const memA: MemoryRecord = {
      memory_id: 'm_a',
      chat_id: 'c1',
      kind: 'episodic',
      owner_ids: ['npc_a'],
      entity_ids: ['npc_a'],
      focal_entity_ids: ['npc_a'],
      concepts: ['税银'],
      open_hooks: [],
      summary: '林婉发现了税银账册缺页',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '药铺密室',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: 'r1',
      invalidated_rev_ids: [],
      content_hash: hashText('林婉发现了税银账册缺页'),
      story_time: '第50天',
      story_day: 50,
      created_at: 1,
    };

    const delta = WorldDeltaSchema.parse({
      narrative_note: '- 林婉维持现状',
      entity_updates: [
        {
          name: '林婉',
          doing: '盘点药材。', // 仅多一个句号，不算实质变化
          secret_scheme: '', // 空串不得意外抹掉未收尾的暗线账本
        },
      ],
      knowledge_propagations: [
        {
          memory_id: memA.memory_id,
          from_name: '林婉',
          to_name: '赵远',
          medium: '密信',
        },
      ],
    });

    const applied = applyWorldDelta(base, delta, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第50天',
      storyDay: 50,
      storyOrder: 2,
      stanceEnabled: true,
      existingMemories: [memA],
    });
    const updatedA = applied.snapshot.entities.find((e) => e.name === '林婉')!;
    expect(updatedA.state.secret_scheme).toBe('暗中查探税银去向');
    expect(updatedA.state.core_stagnant_rounds).toBe(6);
    expect(applied.notes.some((n) => n.includes('跨地传信依据拦截'))).toBe(true);

    // 5. Stage 2 提示词包含停滞提醒、强制结账、节奏事实与 30 天已结束窗口裁剪
    const s2Msgs = buildStage2Turn0Messages({
      chat: { ...createDefaultChatMeta('c1', '古风测试'), world_baseline: '朝廷与江湖', comm_speed: 'ancient' },
      snapshot: applied.snapshot,
      storyTime: '第50天',
      storyDay: 50,
      storyOrder: 2,
      timeSpanHours: 6,
      focusNpcIds: ['npc_a'],
      hotMemories: [],
    });
    const s2User = s2Msgs[1].content ?? '';
    expect(s2User).toContain('【核心状态久未变化（≥3 轮）】');
    expect(s2User).toContain('【幕后行动强制结账】');
    expect(s2User).toContain('【节奏事实】');
    expect(s2User).toContain('约 40 世界日');
    expect(s2User).toContain('1 条 30 日前已了结旧线索从略');

    // 6. 本地异象零剧透注入 + 古代邻近传闻 4 天传播时滞（第 52 天未到达，第 54 天到达并标注外地传来）
    const wbDay52 = projectWorldbookEntries(
      {
        rev_id: 'r2',
        chat_id: 'c1',
        floor: 2,
        swipe_id: 0,
        parent_rev_id: null,
        story_time: '第52天',
        story_day: 52,
        story_order: 2,
        floor_content_hash: 'h2',
        player_region_id: 'reg_a',
        stage1_ok: true,
        stage2_status: 'ok',
        created_at: 2,
        snapshot: applied.snapshot,
      },
      { commSpeed: 'ancient' },
    );
    const ov52 = wbDay52.find((e) => e.role === 'overview')!.content;
    expect(ov52).toContain('【本地异象（仅表象，内情未明）】');
    expect(ov52).toContain('药铺后巷深夜频繁出现陌生骡车车辙');
    expect(ov52).not.toContain('私盐密道'); // 绝不泄出保密底牌
    expect(ov52).not.toContain('临安府码头近日封锁改道'); // 古代邻近 4 天时滞，第 52 天尚未传到

    const wbDay54 = projectWorldbookEntries(
      {
        rev_id: 'r3',
        chat_id: 'c1',
        floor: 3,
        swipe_id: 0,
        parent_rev_id: 'r2',
        story_time: '第54天',
        story_day: 54,
        story_order: 3,
        floor_content_hash: 'h3',
        player_region_id: 'reg_a',
        stage1_ok: true,
        stage2_status: 'ok',
        created_at: 3,
        snapshot: applied.snapshot,
      },
      { commSpeed: 'ancient' },
    );
    const ov54 = wbDay54.find((e) => e.role === 'overview')!.content;
    expect(ov54).toContain('临安府码头近日封锁改道（外地传来 · 约4天前的消息）');
  });

  it('同角色卡冷启动初档自动缓存与跨聊天复用：零模型消耗、轻微改动不自动重跑、显式重跑覆写模板、清旧聊不丢模板、旧存档自动收录', async () => {
    const repo = new MemoryWorldRepository();
    let bootstrapLlmCalls = 0;
    let stage1LlmCalls = 0;
    let bootVersion = 1;

    const llm: LlmCaller = async (req) => {
      const sys = req.messages.map((m) => m.content ?? '').join('\n');
      if (sys.includes('世界观与初始人物建档') || sys.includes('world_baseline_fragment')) {
        bootstrapLlmCalls += 1;
        const ver = bootVersion;
        return {
          content: JSON.stringify({
            world_baseline_fragment: ver === 1 ? '北境港城初版基线' : '北境港城新版基线',
            comm_speed: 'modern',
            initial_story_time: '2025-05-01 09:00',
            player_location: '北境港城 / 灯塔酒馆',
            regions: [{ name: '北境港城', identity_anchor: '寒冷海港城市' }],
            factions: [],
            npcs: [
              {
                name: ver === 1 ? '林船长' : '林船长（新版）',
                identity_anchor: '老海员',
                appeared_in_opening: true,
                doing: '擦拭铜罗盘',
              },
            ],
            initial_relations: [],
            initial_clues: [],
          }),
          tool_calls: [],
          usage: { prompt: 120, completion: 60, cached: 0 },
        };
      }
      stage1LlmCalls += 1;
      return {
        content: JSON.stringify({
          story_time: '2025-05-01 09:10',
          time_span_hours: 0.2,
          player_location: '北境港城 / 灯塔酒馆',
          chronicle_summary: '主角在酒馆向林船长打听海况。',
          key_dialogue: [],
          entity_updates: [],
          new_entities: [],
        }),
        tool_calls: [],
        usage: { prompt: 80, completion: 40, cached: 0 },
      };
    };

    const engine = new WorldEngine({ repo, llm });
    const baseSource = {
      charKey: 'card_north_port',
      charName: '北境港城',
      playerName: '阿青',
      description: '一座终年多雾的北方海港。',
      scenario: '春末清晨，灯塔酒馆刚开门。',
      openingText: '林船长推开木门，桌上摆着一只铜罗盘。',
      entries: [{ name: '港城概况', content: '码头每天清晨六点开市。', keys: ['码头'], constant: true }],
    };

    // 1. 首次冷启动：调用模型并自动写入角色卡模板
    const boot1 = await engine.bootstrapWorld({ chatId: 'chat_port_1', source: baseSource });
    expect(bootstrapLlmCalls).toBe(1);
    expect(boot1.reused).toBe(false);
    const savedTpl = await repo.getBootstrapTemplate('card_north_port');
    expect(savedTpl).not.toBeNull();
    expect(savedTpl!.world_baseline).toContain('初版基线');
    expect(savedTpl!.snapshot.entities.some((e) => e.name === '林船长')).toBe(true);

    // 2. 清空原聊天存档，模板不应被删除
    await repo.resetChatData('chat_port_1', null);
    expect(await repo.getBootstrapTemplate('card_north_port')).not.toBeNull();

    // 3. 同一角色卡开新聊天并启用模板复用：零模型消耗，生成独立 chat_id 与快照副本
    const boot2 = await engine.bootstrapWorld({
      chatId: 'chat_port_2',
      source: baseSource,
      reuseTemplate: true,
    });
    expect(bootstrapLlmCalls).toBe(1);
    expect(boot2.reused).toBe(true);
    expect(boot2.revision.chat_id).toBe('chat_port_2');
    expect(boot2.revision.rev_id).not.toBe(boot1.revision.rev_id);
    expect(boot2.result.notes.join('\n')).toContain('零模型消耗');

    // 4. 用户改了世界书里一个错别字后开新聊并走自动冷启动（runRound）：仍默认复用模板不自动重跑，只记温和变动提示
    const typoFixedSource = {
      ...baseSource,
      entries: [{ name: '港城概况', content: '码头每天清晨六点整开市。', keys: ['码头'], constant: true }],
    };
    const roundRes = await engine.runRound({
      chatId: 'chat_port_3',
      floor: 1,
      swipeId: 0,
      userInput: '我向林船长打听海况。',
      latestReply: '林船长抬头看了看窗外雾色，说今天风浪不大。',
      bootstrapSource: typoFixedSource,
    });
    expect(bootstrapLlmCalls).toBe(1); // 自动冷启动 0 消耗
    expect(stage1LlmCalls).toBe(1);
    expect(roundRes.revision.floor).toBe(1);
    const traces3 = await repo.listRunTraces('chat_port_3');
    const bootTrace3 = traces3.find((t) => t.floor === 0);
    expect(bootTrace3?.notes.join('\n')).toContain('检测到世界书或开场白有变动');

    // 5. 用户主动点击「重新冷启动」（reuseTemplate: false）：调用模型并覆写角色卡模板
    bootVersion = 2;
    const bootFresh = await engine.bootstrapWorld({
      chatId: 'chat_port_3',
      source: typoFixedSource,
      reuseTemplate: false,
    });
    expect(bootstrapLlmCalls).toBe(2);
    expect(bootFresh.reused).toBe(false);
    const updatedTpl = await repo.getBootstrapTemplate('card_north_port');
    expect(updatedTpl!.world_baseline).toContain('新版基线');
    expect(updatedTpl!.snapshot.entities.some((e) => e.name === '林船长（新版）')).toBe(true);

    // 6. 升级前已冷启动的旧聊天：调用 seedBootstrapTemplateFromChat 可自动收录其当前活跃分支的第 0 楼初档
    const legacyEngine = new WorldEngine({ repo, llm });
    const legacyChat = await legacyEngine.ensureChat('chat_legacy', '古镇旧档');
    legacyChat.world_baseline = '古镇老存档基线';
    legacyChat.bootstrapped_at = 1000;
    const oldRootSnap = createEmptySnapshot();
    oldRootSnap.entities.push(mkNpc('npc_old', '废案旧人'));
    const activeRootSnap = createEmptySnapshot();
    activeRootSnap.entities.push(mkNpc('npc_live', '现行掌柜'));
    await repo.saveRevision({
      rev_id: 'rev_legacy_old0',
      chat_id: 'chat_legacy',
      floor: 0,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天',
      story_day: 1,
      story_order: 0,
      floor_content_hash: 'h0',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 900,
      snapshot: oldRootSnap,
    }, false);
    await repo.saveRevision({
      rev_id: 'rev_legacy_live0',
      chat_id: 'chat_legacy',
      floor: 0,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天',
      story_day: 1,
      story_order: 0,
      floor_content_hash: 'h1',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1000,
      snapshot: activeRootSnap,
    }, false);
    await repo.saveRevision({
      rev_id: 'rev_legacy_f1',
      chat_id: 'chat_legacy',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: 'rev_legacy_live0',
      story_time: '第1天 傍晚',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'h2',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 1100,
      snapshot: activeRootSnap,
    }, true);
    legacyChat.head_rev_id = 'rev_legacy_f1';
    await repo.saveChat(legacyChat);

    const seeded = await legacyEngine.seedBootstrapTemplateFromChat('chat_legacy', 'card_legacy_town', '古镇旧档');
    expect(seeded).not.toBeNull();
    expect(seeded!.world_baseline).toBe('古镇老存档基线');
    expect(seeded!.snapshot.entities.map((e) => e.name)).toEqual(['现行掌柜']);

    // 之后用同一角色卡开新聊，直接秒复用且不消耗模型
    const beforeCalls = bootstrapLlmCalls;
    const reusedLegacy = await legacyEngine.bootstrapWorld({
      chatId: 'chat_legacy_new',
      source: {
        charKey: 'card_legacy_town',
        charName: '古镇旧档',
        description: '',
        scenario: '',
        openingText: '',
        entries: [],
      },
      reuseTemplate: true,
    });
    expect(bootstrapLlmCalls).toBe(beforeCalls);
    expect(reusedLegacy.reused).toBe(true);
    expect(reusedLegacy.revision.snapshot.entities.map((e) => e.name)).toEqual(['现行掌柜']);
  });
});
