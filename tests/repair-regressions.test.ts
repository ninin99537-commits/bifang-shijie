import { describe, expect, it } from 'vitest';
import { advanceBackstageClock, applyKnowledgePropagations, applyStage1Output, applyWorldDelta, reconcileIncomingMemories } from '@/rules/world-rules';
import { filterVisibleMemories } from '@/memory/retrieval';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { RevisionSchema, Stage1OutputSchema, WorldDeltaSchema, createDefaultChatMeta, createEmptySnapshot, formatStoryTimeWithWeekday, hashText, type MemoryRecord, type Revision } from '@/storage/schema';
import { MemoryWorldRepository, normalizeRevision } from '@/storage/repository';
import { publicKnowledge } from '@/storage/visibility';
import { applyManualEntityMerge, applyManualEntityPatch, applyManualSnapshotUpsert } from '@/engine/manual-ops';
import { WorldEngine, buildRecallQueriesFromMessages } from '@/engine/pipeline';
import { FULL_COARSE_LIMIT } from '@/memory/hybrid-retriever';

function memory(overrides: Partial<MemoryRecord> = {}): MemoryRecord {
  const summary = overrides.summary ?? '旧事实';
  return {
    memory_id: 'mem_old',
    chat_id: 'chat',
    kind: 'chronicle',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: '现场',
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: 1,
    created_rev_id: 'r1',
    invalidated_rev_ids: [],
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: 1,
    ...overrides,
  };
}

describe('幕后与记忆修复回归', () => {
  it('按正文哈希切换到当前 head 的兄弟 swipe 分支', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({
      repo,
      modelName: 'test-model',
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    const snapshot = createEmptySnapshot();
    const rev = (revId: string, floor: number, swipeId: number, parentRevId: string | null, hash: string, createdAt: number): Revision => ({
      rev_id: revId,
      chat_id: 'chat',
      floor,
      swipe_id: swipeId,
      parent_rev_id: parentRevId,
      story_time: '第1天',
      story_day: 1,
      story_order: floor,
      floor_content_hash: hash,
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: createdAt,
      snapshot,
    });
    await repo.saveRevision(rev('r1', 1, 0, null, 'h1', 1));
    await repo.saveRevision(rev('r2', 2, 0, 'r1', 'target', 2));
    await repo.saveRevision(rev('r3', 2, 1, 'r1', 'other', 3));
    await repo.saveChat({ ...createDefaultChatMeta('chat'), head_rev_id: 'r3' });

    const result = await engine.switchSwipe('chat', 2, 0, 'target');
    expect(result.matched).toBe(true);
    expect(result.revision?.rev_id).toBe('r2');

    await repo.saveRevision(rev('old', 3, 1, 'r2', 'same', 4));
    await repo.saveRevision(rev('new', 3, 0, 'r3', 'other', 5));
    const switched = await engine.switchSwipe('chat', 3, 1, 'same');
    expect(switched.matched).toBe(false);
    expect(switched.revision?.rev_id).toBe('r3');
    expect((await engine.rollbackFloorDelete('chat', 2))?.rev_id).toBe('r3');
  });

  it('跨日时尊重模型报告的真实分钟数', () => {
    const step = advanceBackstageClock({
      prevStoryDay: 1,
      storyDay: 2,
      timeSpanHours: 0.03,
      hasUrgentEvent: false,
    });
    expect(step.effectiveDeltaHours).toBe(0.03);
    expect(step.rhythmSteps).toBe(0);
    expect(step.shouldRunStage2).toBe(true);
  });

  it('不同楼层的同摘要事件不会吞掉新原话', () => {
    const first = memory({ key_dialogue: '立刻撤退' });
    const second = memory({
      memory_id: 'mem_new',
      created_rev_id: 'r2',
      key_dialogue: '取消撤退',
      content_hash: hashText('旧事实|取消撤退'),
      created_at: 2,
    });
    const result = reconcileIncomingMemories(
      [first],
      [{ record: second }],
      'r2',
      new Set(['r1']),
    );
    expect(result.toUpsert.map((m) => m.key_dialogue)).toEqual(['取消撤退']);
  });

  it('回到旧分支时，已复活的记忆能进入主 AI 投影', () => {
    const old = memory({ invalidated_rev_ids: ['r2'] });
    const visible = filterVisibleMemories([old], new Set(['r1']), 1);
    const revision: Revision = {
      rev_id: 'r1',
      chat_id: 'chat',
      floor: 1,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天',
      story_day: 1,
      story_order: 1,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 1,
      snapshot: createEmptySnapshot(),
    };
    const entries = projectWorldbookEntries(revision, { recalledMemories: visible });
    expect(entries.find((entry) => entry.role === 'memory')?.content).toContain('旧事实');
  });
});

describe('剧情纪要、人物知情与约定进展', () => {
  const usage = { prompt: 1, completion: 1, cached: 0 };
  const chatId = 'chat';
  const scene = ['同桌', '前排同学', '老师'];
  const present = (name: string) => ({ name, mode: 'on_scene' });
  const actors = scene.map(name => ({ name, kind: 'npc', identity_anchor: name }));
  const ctx = { chatId, revId: 'r2', storyDay: 2, storyTime: '第2天 11:00', storyOrder: 2, floor: 2, stanceEnabled: false };
  const first = {
    story_time: '2018-09-04 10:00', time_span_hours: 0.1, new_entities: actors, presence_map: scene.map(present),
    chronicle_entry: { summary: '课堂上私聊核验细节', detail: '老师在讲台，前排同学在看书。', focal_names: ['同桌'] },
    memory_events: [
      { summary: '曾有一次电话核验', owner_names: ['PLAYER'], speaker_name: '同桌', medium: '耳语',
        source_type: 'told', source_detail: '同桌转述' },
      { summary: '我猜明天也会核验', owner_names: ['PLAYER'], source_type: 'inferred', source_detail: '主角猜测' },
      { summary: '全班须交表', owner_names: ['PLAYER', ...scene], source_type: 'witnessed', source_detail: '老师宣布' },
    ],
    clue_ops: [{ op: 'upsert', title: '申办手续', question: '谁能代办手续？', visibility: 'secret', knowers: ['PLAYER'] }],
  };

  it('同场不授权私聊，旧整楼纪要也不能给前排同学作传话依据；课堂通知可保留', async () => {
    const repo = new MemoryWorldRepository();
    let facts: object = first;
    let prompt = '';
    const engine = new WorldEngine({
      repo, llm: async () => ({ content: JSON.stringify(facts), usage, tool_calls: [] }),
      backstageLlm: async ({ messages }) => {
        prompt = JSON.stringify(messages);
        return { content: JSON.stringify({ narrative_note: '无实质变动' }), usage, tool_calls: [] };
      },
    });
    const { revision } = await engine.runRound({ chatId, floor: 1, swipeId: 0, latestReply: '上课' });
    const all = await repo.listMemories(chatId);
    const whole = all.find(m => m.kind === 'chronicle')!;
    const privateMsg = all.find(m => m.source_type === 'told')!;
    const id = (name: string) => revision.snapshot.entities.find(e => e.name === name)!.entity_id;
    expect(whole.owner_ids).toEqual([]);
    expect(whole.entity_ids).toContain(id('前排同学'));
    expect(privateMsg.owner_ids).toEqual([id('同桌'), 'PLAYER']);
    expect(privateMsg.propagation_path).toMatchObject([{ from_id: id('同桌'), to_id: 'PLAYER', medium: '耳语' }]);
    expect(projectWorldbookEntries(revision).find(e => e.id === 'clues')?.content).toContain('谁能代办手续');
    const historical = { ...whole, owner_ids: [id('前排同学')] };
    await repo.upsertMemories([historical]);
    const result = applyKnowledgePropagations([historical, privateMsg], [], revision.snapshot.entities,
      [whole.memory_id, privateMsg.memory_id].map(memory_id => ({
        memory_id, from_name: '前排同学', to_name: '老师', medium: '口头',
      })), { chatId, revId: 'next', storyDay: 1, storyTime: '11:00', storyOrder: 2 });
    expect(result.mutatedOrAdded).toEqual([]);
    facts = { story_time: '2018-09-04 11:00', time_span_hours: 1, presence_map: ['同桌', '老师'].map(present) };
    await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '离开教室' });
    expect(prompt).toContain('全班须交表');
    expect(prompt).not.toMatch(/私聊核验细节|曾有一次电话核验|我猜明天也会核验|谁能代办手续/);
  });

  it('只按编号更正同一知情人的旧认知，不误伤另一个证人、锁定项或别的分支', () => {
    const old = memory({ kind: 'episodic', owner_ids: ['a'], summary: '周五前可以报名' });
    const other = { ...old, memory_id: 'other', owner_ids: ['b'] };
    const next = { ...old, memory_id: 'next', created_rev_id: 'r2', summary: '周五前不可以报名' };
    const replace = (supersedesId: string, lock = false) => reconcileIncomingMemories(
      [{ ...old, locked: lock }, other], [{ record: next, supersedesId }], 'r2', new Set(['r1'])).toUpsert;
    for (const ref of [old.summary, 'other', 'unknown']) expect(replace(ref)).toEqual([next]);
    expect(replace(old.memory_id, true)).toEqual([next]);
    const out = replace(old.memory_id);
    expect(filterVisibleMemories(out, new Set(['r1','r2']), 2)).toEqual([next]);
    expect(filterVisibleMemories(out, new Set(['r1']), 1)).toEqual([old]);
    expect(old.invalidated_rev_ids).toEqual([]);
  });

  it('同一通知可分头更正，剩下的人仍信旧说，主角收到更正后不再从旧副本召回，回滚复原', () => {
    const old = memory({ kind: 'episodic', owner_ids: ['a', 'b', 'PLAYER'], entity_ids: ['a', 'b', 'PLAYER'],
      focal_entity_ids: ['PLAYER'], visibility: 'public', summary: '周一集合' });
    const reports = ['a', 'PLAYER'].map(id => ({
      supersedesId: old.memory_id,
      record: { ...old, memory_id: 'new_' + id, created_rev_id: 'r2', owner_ids: [id], summary: '集合改周二' },
    }));
    for (const changes of [reports, [...reports].reverse()]) {
      const result = reconcileIncomingMemories([old], changes, 'r2', new Set(['r1']));
      const current = filterVisibleMemories(result.toUpsert, new Set(['r1','r2']), 2);
      const stale = current.filter(m => m.summary === old.summary);
      expect(stale).toMatchObject([{ owner_ids: ['b'], visibility: 'secret', origin_memory_id: old.memory_id }]);
      expect(current.filter(m => m.visibility !== 'secret').map(m => m.summary)).toEqual(['集合改周二','集合改周二']);
      expect(filterVisibleMemories(result.toUpsert, new Set(['r1']), 1)).toEqual([old]);
    }
  });

  it('不授予未登场、仅提到或已故者新记忆，转述限有渠道的单个听者，实体别名冲突不能冒领', () => {
    const base = createEmptySnapshot();
    const declared = [...actors, { name: '远方同学', kind: 'npc' }];
    const snap = applyStage1Output(base, Stage1OutputSchema.parse({ new_entities: declared }), ctx).snapshot;
    snap.entities[2].status = 'unintroduced';
    snap.entities[3].status = 'deceased';
    snap.entities[0].aliases = ['同学'];
    snap.entities[1].aliases = ['同学'];
    const sent = { summary: '交表前核验', owner_names: ['同桌'], speaker_name: 'PLAYER',
      medium: '电话', source_type: 'told', source_detail: '通话' };
    const result = applyStage1Output(snap, Stage1OutputSchema.parse({
      presence_map: [{ name: '同桌', mode: 'remote' }, { name: '前排同学', mode: 'mentioned' }],
      memory_events: [
        sent, { ...sent, speaker_name: '' }, { ...sent, source_detail: '' }, { ...sent, medium: '' },
        { ...sent, owner_names: ['同桌','PLAYER'] }, { ...sent, speaker_name: '前排同学' }, { ...sent, owner_names: ['同学'] },
        ...declared.slice(1).map(({name}) => ({ ...sent, owner_names: [name], source_type: 'witnessed' })),
      ],
    }), ctx);
    expect(result.memories).toMatchObject([{ summary: sent.summary, propagation_path: [{ medium: '电话' }] }]);
  });

  it('同名签字线索换问法、漏编号时只更新同一份公开记录，幕后答案隔离', () => {
    const title = '科学课安全承诺书的监护人签字';
    const op = { op: 'upsert', title };
    const initial = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({ clue_ops: [
      { ...op, visibility: 'secret', question: '监护人为何失联？', confirmed_facts: ['正在办移民'] },
      { ...op, visibility: 'public', question: '谁能签字？', confirmed_facts: ['周五前交'] },
    ] }), ctx).snapshot;
    const updated = applyStage1Output(initial, Stage1OutputSchema.parse({ clue_ops: [
      { ...op, visibility: 'public', question: '能否代签？', confirmed_facts: ['老师未收到回执'] },
    ] }), ctx).snapshot;
    const rev = RevisionSchema.parse({ rev_id: 'r2', chat_id: chatId, story_order: 2, floor: 2, created_at: 1, snapshot: updated });
    const blue = projectWorldbookEntries(rev).find(e => e.id === 'clues')!.content;
    expect(blue.split(title)).toHaveLength(2);
    expect(blue).not.toMatch(/移民|监护人为何失联/);
    expect(updated.clues).toMatchObject([initial.clues[0], {
      clue_id: initial.clues[1].clue_id, question: '能否代签？', confirmed_facts: ['周五前交', '老师未收到回执'],
    }]);
  });

  it('旧楼同名线索读出即合并，知情取代误解，编辑、结案和回退互不串账', () => {
    const title = '科学课安全承诺书的监护人签字';
    const rev = RevisionSchema.parse({ rev_id: 'r2', chat_id: chatId, story_order: 2, floor: 2, created_at: 1,
      snapshot: { clues: [
        { clue_id: 'private', title, visibility: 'secret', question: '为何躲避？', confirmed_facts: ['办理移民'], next_step: '藏好附件' },
        { clue_id: 'first', title, question: '谁来签？', misinformed: ['老师'], confirmed_facts: ['周五前交'] },
        { clue_id: 'extra', title: ' ' + title, question: '可以远程确认吗？', knowers: ['老师'],
          confirmed_facts: ['周五前交', '已发邮件'], next_step: '等待回音' },
      ] } });
    const normalized = normalizeRevision(rev);
    expect(normalizeRevision(normalized)).toEqual(normalized);
    expect(normalized.snapshot.clues).toMatchObject([rev.snapshot.clues[0], {
      clue_id: 'first', question: '可以远程确认吗？', knowers: ['老师'], misinformed: [],
      confirmed_facts: ['周五前交', '已发邮件'], next_step: '等待回音',
    }]);
    const blue = projectWorldbookEntries(rev).find(e => e.id === 'clues')!.content;
    expect(blue.split(title)).toHaveLength(2);
    expect(blue).not.toMatch(/移民|附件|躲避/);
    const edited = applyManualSnapshotUpsert(normalized, 'clue', { title, question: '何时能打通电话？' })!;
    expect(edited.snapshot.clues).toMatchObject([rev.snapshot.clues[0], {
      clue_id: 'first', confirmed_facts: ['周五前交', '已发邮件'], question: '何时能打通电话？',
    }]);
    const apply = (ops: object[]) => applyStage1Output(edited.snapshot, Stage1OutputSchema.parse({ clue_ops: ops }), ctx).snapshot;
    expect(apply([{ op: 'resolve', title }, { op: 'upsert', clue_id: 'bad', title, question: '改错了' }]).clues).toEqual(edited.snapshot.clues);
    expect(apply([{ op: 'resolve', clue_id: 'first' }]).clues).toEqual([rev.snapshot.clues[0]]);
    expect(rev.snapshot.clues).toHaveLength(3);
    expect(normalized.snapshot.clues[1].question).toBe('可以远程确认吗？');
  });

  it('已出场公开人物的日常近况与写手底牌进世界书，未曝光保密实体与玩家见闻视角仍严格隔离', () => {
    const name = '克劳德·吴';
    const base = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      new_entities: [
        { name, kind: 'npc' },
        { name: '秘密联络人', kind: 'npc', visibility: 'secret' },
        { name: '隐秘据点', kind: 'region', visibility: 'secret' },
      ],
    }), ctx).snapshot;
    const update = {
      name,
      doing: '在写字楼处理交接表单并刻意忽略学校来信',
      next_intent: '下班回租处收拾个人证件，不回拨学校电话',
      location_detail: '写字楼独立工位',
      secret_scheme: '按原定节奏推进十月十五日最后汇款与飞往澳洲的断联计划',
    };
    const snapshot = applyWorldDelta(base, WorldDeltaSchema.parse({ entity_updates: [update] }), ctx).snapshot;
    const rev = RevisionSchema.parse({ rev_id: 'r2', chat_id: chatId, story_order: 2, floor: 2, created_at: 1, snapshot });
    const entries = projectWorldbookEntries({ ...rev, floor: 19 });
    const overview = entries.find((e) => e.id === 'overview')?.content ?? '';
    const detail = entries.find((e) => e.id === `detail:${snapshot.entities[0].entity_id}`)?.content ?? '';

    // 1. 主 AI 世界书：蓝灯含近况，绿灯以写手控场底牌标注 secret_scheme，方便主 AI 演好冷处理对手戏
    expect(overview).toContain(update.doing);
    expect(overview).toContain(update.next_intent);
    expect(overview).not.toContain(update.secret_scheme);
    expect(detail).toContain('幕后底牌（仅限写手控场，主角尚不知情，严禁借旁白或无关角色提前泄底）');
    expect(detail).toContain(update.secret_scheme);

    // 2. 未曝光保密人物/地区绝不进世界书；玩家见闻视角（publicKnowledge）严格屏蔽 secret_scheme
    const allWb = entries.map((e) => e.content).join('\n');
    expect(allWb).not.toMatch(/秘密联络人|隐秘据点/);
    expect(JSON.stringify(publicKnowledge(rev).entities)).not.toContain(update.secret_scheme);

    // 3. 若已出场公开人物的 secret_scheme 提及未曝光保密实体名，绿灯不透出该条底牌
    const withHiddenRef = structuredClone(snapshot);
    withHiddenRef.entities[0].state.secret_scheme = '今晚去隐秘据点见秘密联络人';
    const detailBlocked = projectWorldbookEntries({ ...rev, snapshot: withHiddenRef })
      .find((e) => e.id === `detail:${withHiddenRef.entities[0].entity_id}`)?.content ?? '';
    expect(detailBlocked).not.toMatch(/隐秘据点|秘密联络人/);
  });

  it.each(['现场', '幕后'])('%s换了动作，未交代新打算就清掉旧午饭计划', source => {
    const name = '历史老师';
    const base = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      new_entities: [{ name, kind: 'npc' }], on_scene_updates: [{ name, doing: '批卷', next_intent: '吃午饭' }],
    }), ctx).snapshot;
    const action = { name, doing: '刚结束下午第一节课' };
    const updated = source === '现场'
      ? applyStage1Output(base, Stage1OutputSchema.parse({ on_scene_updates: [action] }), ctx)
      : applyWorldDelta(base, WorldDeltaSchema.parse({ entity_updates: [action] }), ctx);
    expect(base.entities[0].state.next_intent).toBe('吃午饭');
    expect(updated.snapshot.entities[0].state).toMatchObject({ doing: action.doing, next_intent: '' });
    expect(updated.snapshot.entities[0].state.changed_fields).toContain('next_intent');
  });

  it('只改心情、原样复述、锁定动作或锁定计划不误清，手动换动作与合档不拼接旧打算', () => {
    const name = '科学老师';
    const base = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      new_entities: [{ name, kind: 'npc' }], on_scene_updates: [{ name, doing: '吃午饭', next_intent: '查信箱' }],
    }), ctx).snapshot;
    const change = (patch: object, locks: string[] = []) => {
      const snap = structuredClone(base);
      snap.entities[0].locked_fields = locks;
      return applyWorldDelta(snap, WorldDeltaSchema.parse({ entity_updates: [{name, ...patch}] }), ctx).snapshot.entities[0].state;
    };
    const action = { doing: '查完信箱回到实验室' };
    expect(change({mood_state: '好奇'}).next_intent).toBe('查信箱');
    expect(change({doing: '吃午饭'}).next_intent).toBe('查信箱');
    expect(change(action, ['doing'])).toMatchObject({doing: '吃午饭', next_intent: '查信箱'});
    expect(change(action, ['next_intent']).next_intent).toBe('查信箱');
    expect(change({...action, next_intent: '检查仪器'}).next_intent).toBe('检查仪器');
    const rev = RevisionSchema.parse({ rev_id: 'r2', chat_id: chatId, story_order: 2, floor: 2, created_at: 1, snapshot: base });
    const id = base.entities[0].entity_id;
    const manual = applyManualEntityPatch(rev, id, { state: action });
    expect(manual.snapshot.entities[0].state.next_intent).toBe('');
    expect(projectWorldbookEntries(manual)[0].content).toContain(action.doing);
    rev.snapshot.entities.push({ ...base.entities[0], entity_id: 'alias', name: '男老师', last_mentioned_floor: 8,
      state: change(action) });
    const merged = applyManualEntityMerge(rev, 'alias', id)!;
    expect(merged.snapshot.entities[0].state).toMatchObject({...action, next_intent: ''});
    expect(projectWorldbookEntries(merged)[0].content).toContain(action.doing);
    expect(projectWorldbookEntries(merged)[0].content).not.toContain('查信箱');
    expect(projectWorldbookEntries(rev)[0].content).toContain('查信箱');
  });

  it('公开新问题不继承旧秘密的答案、知情人或下一步，幕后无权改写公开问题', () => {
    const secret = { op: 'upsert', title: '失踪的凭证', question: '柜中有副本吗？', visibility: 'secret',
      confirmed_facts: ['副本在锁柜'], knowers: ['保管人'], next_step: '去开柜门' };
    const snap = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({ clue_ops: [secret] }), ctx).snapshot;
    const open = { op: 'upsert', title: '缺少凭证', question: '凭证在哪？', knowers: ['PLAYER'], clue_id: snap.clues[0].clue_id };
    const learned = applyStage1Output(snap, Stage1OutputSchema.parse({ clue_ops: [open] }), ctx).snapshot;
    expect(learned.clues).toMatchObject([snap.clues[0], { visibility: 'public', confirmed_facts: [], knowers: ['主角'] }]);
    const after = applyWorldDelta(learned, WorldDeltaSchema.parse({ clue_ops: [
      { ...secret, clue_id: learned.clues[1].clue_id }, { op: 'resolve', clue_id: learned.clues[1].clue_id },
    ] }), ctx).snapshot;
    expect(after.clues).toEqual(learned.clues);
    const rev = RevisionSchema.parse({ rev_id: 'r2', chat_id: chatId, story_order: 2, floor: 2, created_at: 1, snapshot: after });
    const visible = projectWorldbookEntries(rev).map(e => e.content).join();
    expect(visible).toContain(open.question);
    expect(visible).not.toMatch(/保管人|副本|锁柜|柜门/);
  });

  it('待接续同时完成、等待、换课和手动修改后旧编号均不可误删，空报与冲突保留原项', async () => {
    const repo = new MemoryWorldRepository();
    let facts: object = {};
    let prompt = '';
    const engine = new WorldEngine({ repo, llm: async req => {
      prompt = req.messages.map(m => m.content).join('\n');
      return { usage, tool_calls: [], content: JSON.stringify(facts) };
    } });
    const run = async (floor: number, ops: object[]) => {
      facts = { continuation_ops: ops };
      return (await engine.runRound({ chatId, floor, swipeId: 0, latestReply: '换课' })).revision.snapshot.continuation_points;
    };
    const done = (point_id: string) => ({ op: 'completed', point_id, evidence: '已作答' });
    const listedId = (text: string) => prompt.match(new RegExp('(C[0-9]+) ' + text))![1];
    const all = await run(1, [{ op: 'add', text: '自我介绍' }, { op: 'add', text: '走廊碰头', condition: '下课铃响' }]);
    expect(await run(2, [])).toEqual(all);
    expect(await run(3, [done('C9'), { ...done('C1'), evidence: ' ' }, done('C2'), { op: 'wait', point_id: 'C2' }])).toEqual(all);
    const waiting = await run(4, [done('C1'), { op: 'wait', point_id: 'C2' }]);
    expect(waiting).toEqual(['走廊碰头（条件：下课铃响）']);
    expect(await run(5, [done('C1')])).toEqual(waiting);
    const id = listedId('走廊碰头');
    await engine.updateContinuationPoints(chatId, ['等候下一次点名']);
    expect(await run(6, [done(id)])).toEqual(['等候下一次点名']);
    expect(await run(7, [{ op: 'invalidated', point_id: listedId('等候下一次点名'), evidence: '老师取消点名' }])).toEqual([]);
    expect(await run(8, [{ op: 'add', text: '还书', point_id: 'C1' }])).toEqual([]);
  });

  it('主角和明确同行者转到二楼，远程、转述提及的人不被搬到教室，换地区不沿用旧房号', () => {
    const before = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      player_location: '学校 / 一楼', new_entities: [actors[0], { kind: 'region', name: '车站' }],
      on_scene_updates: [{ name: '同桌', at_player_location: true }],
    }), ctx).snapshot;
    const place = '学校 / 二楼 / 实验室';
    const next = applyStage1Output(before, Stage1OutputSchema.parse({
      player_location: place, new_entities: actors.slice(1), presence_map: [present('同桌'),
        { name: '前排同学', mode: 'mentioned' }, { name: '老师', mode: 'remote' }],
      on_scene_updates: [{ name: '同桌', at_player_location: true, location_detail: '旧位置' }],
    }), ctx).snapshot;
    const state = (name: string) => next.entities.find(e => e.name === name)!.state;
    expect(state('学校').location_detail).toBe(place);
    expect(state('同桌').location_detail).toBe(place);
    for (const name of ['前排同学','老师']) expect(state(name)).toMatchObject({ location_detail: '', location_region_id: null });
    const moved = applyWorldDelta(next, WorldDeltaSchema.parse({ entity_updates: [{ name: '同桌', location_region_id: '车站' }] }), ctx);
    expect(moved.snapshot.entities.find(e => e.name === '同桌')!.state.location_detail).toBe('');
    expect(state('同桌').location_detail).toBe(place);
  });

  it('推测即使铭刻也不升级成事实，转述仍保留不确定性', () => {
    const guess = memory({ kind: 'episodic', owner_ids: ['PLAYER'], source_type: 'inferred', summary: '可能延后' });
    const rev = RevisionSchema.parse({ rev_id: 'r1', chat_id: chatId, floor: 1, story_order: 1,
      created_at: 1, snapshot: { entities: [{ entity_id: 'one', kind: 'npc', name: '同桌' }] } });
    const recalled = projectWorldbookEntries(rev, { recalledMemories: [guess] }).find(e => e.id === 'recalled_memories')!;
    expect(recalled.content).toContain('尚未证实');
    expect(recalled.content).not.toContain('均为已发生事实');
    const pinned = projectWorldbookEntries(rev, { pinnedMemories: [{ ...guess, pinned: true }] }).find(e => e.id === 'pinned_memories')!;
    expect(pinned.content).toContain('【未证实】可能延后');
    const pass = applyKnowledgePropagations([guess], [], rev.snapshot.entities,
      [{ memory_id: guess.memory_id, from_name: 'PLAYER', to_name: '同桌', medium: '当面' }],
      {chatId, revId: 'r2', storyDay: 1, storyTime: '12:00', storyOrder: 2});
    expect(pass.mutatedOrAdded[0].is_fallible).toBe(true);
  });

  it('两类详情有独立名额，许多高分单项不能挤掉低分纪要，反过来也一样', async () => {
    for (const dominant of ['chronicle', 'episodic'] as const) {
      const repo = new MemoryWorldRepository();
      const engine = new WorldEngine({ repo, llm: async () => { throw Error('不调用模型'); } });
      const rev = RevisionSchema.parse({ rev_id: 'r1', chat_id: chatId, floor: 90, story_order: 90, created_at: 1, snapshot: {} });
      const records = (['chronicle', 'episodic'] as const).flatMap(kind =>
        Array.from({ length: kind === dominant ? 80 : 9 }, (_, i) => {
          const word = kind + (i + 1);
          return memory({
            kind, memory_id: word, summary: '蓝纸条 ' + word + ' pick' + word + ' mark' + word,
            concepts: kind === dominant ? ['蓝纸条', '储物柜'] : [],
            reveal_order: i + 1, created_at: i, source_type: kind === 'chronicle' ? 'witnessed' : 'told',
          });
        }));
      await repo.commitRound({ revision: rev, memories: records });
      const query = '蓝纸条 储物柜';
      for (const res of [await engine.prepareMainAiContext(chatId, query, { detailLimit: 4 }),
        await engine.prepareMainAiContextLocalFallback(chatId, rev, query, '超时', 4)]) {
        expect(res.recalledMemories.filter(m => m.kind === 'chronicle')).toHaveLength(4);
        expect(res.recalledMemories.filter(m => m.kind === 'episodic')).toHaveLength(6);
        expect(res.fixedIds).toHaveLength(2);
      }
    }
  });

  it('同楼亲历已由详细纪要原样覆盖时不重复发送，保留个人知情、独有细节、推测和原始记录', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw Error('不调用模型'); } });
    const rev = RevisionSchema.parse({ rev_id: 'r1', chat_id: chatId, floor: 1, story_order: 1, created_at: 1,
      snapshot: { entities: [
        { entity_id: 'teacher', name: '老师', kind: 'npc' },
        { entity_id: 'hidden', name: '隐藏旁观人', kind: 'npc', visibility: 'secret' },
      ] } });
    const fact = '主角把蓝纸条放进储物柜';
    const episodic = { kind: 'episodic' as const, owner_ids: ['PLAYER'] };
    const records = [
      memory({ summary: '寄存纸条', full_text: fact + '，随后离开。', key_dialogue: '主角：我先走了。' }),
      memory({ ...episodic, memory_id: 'copy', summary: fact }),
      memory({ ...episodic, memory_id: 'private', summary: '蓝纸条背面的电话号码只有主角看过' }),
      memory({ ...episodic, memory_id: 'guess', summary: '老师猜蓝纸条可能是给她的', source_type: 'inferred' }),
      memory({ ...episodic, memory_id: 'witness', summary: '蓝纸条被收起', visibility: 'public', owner_ids: ['teacher', 'hidden'] }),
    ];
    await repo.commitRound({ revision: rev, memories: records });
    for (const res of [await engine.prepareMainAiContext(chatId, '蓝纸条', { skipRecentChronicles: 0 }),
      await engine.prepareMainAiContextLocalFallback(chatId, rev, '蓝纸条', '超时', 20, 0)]) {
      expect(res.recalledMemories.map(m => m.memory_id).sort()).toEqual(['guess', 'mem_old', 'private', 'witness']);
      const prompt = projectWorldbookEntries(rev, res).find(e => e.id === 'recalled_memories')!.content;
      expect(prompt).toContain('亲历人 · 老师');
      expect(prompt).not.toContain('隐藏旁观人');
      expect(prompt.split(fact)).toHaveLength(2);
    }
    expect(await repo.listMemories(chatId)).toHaveLength(5);
    const alone = await engine.prepareMainAiContext(chatId, '储物柜');
    expect(alone.recalledMemories.some(m => m.memory_id === 'copy')).toBe(true);
  });

  it('本地无匹配时只给固定近况，常规和超时两条路径都不强塞无关全文', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw Error('不调用模型'); } });
    const rev = RevisionSchema.parse({ rev_id: 'r1', chat_id: chatId, floor: 6, story_order: 6, created_at: 1, snapshot: {} });
    const records = Array.from({length: 6}, (_, i) => memory({
      memory_id: 'note' + i, summary: '舞台排练' + i, reveal_order: i+1, created_at: i,
    }));
    await repo.commitRound({ revision: rev, memories: records });
    for (const result of [await engine.prepareMainAiContext(chatId, '嗯。', { detailLimit: 4 }),
      await engine.prepareMainAiContextLocalFallback(chatId, rev, '嗯。', '模拟超时', 4)]) {
      expect(result.chronicleIndex).toHaveLength(6);
      expect(result.recalledMemories.map(m => m.memory_id)).toEqual(['note3', 'note4']);
    }
  });

  it('同楼亲历不会被含有相同字样的否定句吞掉，已覆盖的记录也不占额外名额', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => { throw Error('不可调用模型'); } });
    const rev = RevisionSchema.parse({ rev_id: 'r1', chat_id: chatId, floor: 1, story_order: 1, created_at: 1, snapshot: {} });
    const fact = '交表凭证已领';
    const other = (id: string, summary: string, concepts: string[] = []) =>
      memory({ kind: 'episodic', memory_id: id, summary, owner_ids: ['PLAYER'], concepts });
    await repo.commitRound({ revision: rev, memories: [
      memory({ summary: '两人分头办理', full_text: '同桌没有确认交表凭证已领。主角核实了交表时间。' }),
      other('different', fact),
      other('copy', '主角核实了交表时间', ['交表', '核实', '时间']),
      ...['校门排队', '车站集合', '报到延期', '领用铅笔', '打印凭证'].map((text, i) => other('detail' + i, '交表' + text)),
    ] });
    const query = '交表 核实 时间';
    for (const result of [await engine.prepareMainAiContext(chatId, query, { skipRecentChronicles: 0 }),
      await engine.prepareMainAiContextLocalFallback(chatId, rev, query, '超时', 20, 0)]) {
      const ids = result.recalledMemories.map(m => m.memory_id);
      expect(ids).toContain('different');
      expect(ids).not.toContain('copy');
      expect(ids).toHaveLength(7);
    }
  });

  it('原约、部分履行、剩余义务与最终履约沿一个编号演进，回退不会带回后来的结果', async () => {
    const repo = new MemoryWorldRepository();
    const messages: string[] = [];
    let facts: object = { story_time: '2018-09-04 10:00', continuation_ops: [{ op: 'add', text: '铃响后找同桌' }], new_entities: [actors[0]], presence_map: [present('同桌')],
      new_promises: [{ owner_name: '同桌', title: '还款', content: '共还十八元', due_label: '明天下午四点', due_day: '2018-09-05', due_minute: 960 }] };
    const engine = new WorldEngine({ repo, llm: async req => {
      messages.push(JSON.stringify(req.messages));
      return { usage, tool_calls: [], content: JSON.stringify(facts) };
    } });
    const run = async (floor: number) => (await engine.runRound({chatId, floor, swipeId: 0, latestReply: '第' + floor + '轮'})).revision;
    const start = await run(1);
    const tid = start.snapshot.threads[0].thread_id;
    const update = (status: string, result: string) => ({ presence_map: [present('同桌')], story_time: '2018-09-05 11:00',
      resolved_promise_ids: [{ thread_id: tid, status, result }] });
    facts = update('progressed', '已还十元，仍欠八元');
    const mid = await run(2);
    expect(mid.snapshot.threads).toMatchObject([{ status: 'active', thread_id: tid, content: '共还十八元',
      result: '已还十元，仍欠八元', due_day: start.snapshot.threads[0].due_day, due_minute: 960 }]);
    expect(projectWorldbookEntries(mid).map(e => e.content).join()).toContain('仍欠八元');
    facts = update('completed', '已付清');
    const end = await run(3);
    expect(messages[1]).toContain('铃响后找同桌');
    expect(messages[2]).toContain('仍欠八元');
    expect(end.snapshot.threads).toMatchObject([{ thread_id: tid, status: 'completed', result: '已付清' }]);
    expect((await engine.checkoutRevision(chatId, start.rev_id))?.snapshot.threads[0].result).toBeUndefined();
    expect((await engine.checkoutRevision(chatId, mid.rev_id))?.snapshot.threads[0].result).toContain('仍欠八元');
  });

  it('长正文换场与超过筛选上限时，开放旧约及立约原话供模型评分，不向主角直接塞入低分或过期记录', async () => {
    const repo = new MemoryWorldRepository();
    const quote = '“下午四点来找我，记得带上学生证。”';
    const source = memory({ memory_id: 'origin', summary: '约在办公室见面', key_dialogue: quote });
    const records = Array.from({length: 300}, (_, i) => memory({
      memory_id: 'lecture' + i, summary: '例题讲解' + i, created_at: 10 + i, reveal_order: i + 2,
    }));
    const oldRelay = memory({ source_type: 'told', owner_ids: ['PLAYER'], summary: '旧的转述', memory_id: 'relay' });
    const terms = ['办公室面谈', '归还十八元', '赌约冰水', ...Array.from({ length: 35 }, (_, i) => '排练' + i)];
    const threads = terms.map((title, i) => ({
      thread_id: 'T' + i, kind: 'promise', title, content: title, frozen: true,
      ...(i === 0 ? { due_day: 2, due_minute: 960, source_memory_id: source.memory_id } : {}),
      ...(i === 2 ? { result: '胜负已定，放学请客' } : {}),
    }));
    const rev = RevisionSchema.parse({ rev_id: 'r1', chat_id: chatId, floor: 310, story_order: 310, created_at: 1, snapshot: { threads } });
    await repo.commitRound({ revision: rev, memories: [source, oldRelay, ...records,
      memory({ memory_id: 'secret', summary: '幕后隐情', visibility: 'secret' }),
      memory({ memory_id: 'future', summary: '未来的事', reveal_order: 311 }),
    ] });
    const long = '老师分发量筒，讲台上摆着一套实验装置。'.repeat(100);
    const queries = buildRecallQueriesFromMessages([{ isUser: false, text: long }, { isUser: true, text: '去赴四点的约' }]);
    expect(queries.focusedQuery).toBe('去赴四点的约');
    const coarse: string[] = [];
    const fine: string[] = [];
    const engine = new WorldEngine({ repo, llm: async () => { throw Error('不可请求外部模型'); },
      memoryConfig: { decisions: { baseUrl: 'https://mock.invalid', model: 'sim', keysRaw: 'mock', minScore: 1.8 } },
      fetchFn: async (_, init) => {
        const { input, questions } = JSON.parse(String(init?.body)) as { input: string; questions: Record<string, unknown> };
        if (!input.includes(long) || !input.includes('去赴四点的约')) throw Error('缺少完整上下文');
        const lines = input.split('\n');
        const answers = Object.fromEntries(Object.keys(questions).map((key, i) => {
          const line = lines.find(s => s.startsWith('#' + i + '｜')) ?? '';
          (key.startsWith('c') ? coarse : fine).push(line);
          return [key, { score: line.includes(source.summary) || line.includes(terms[0]) ? 3 : 0, confidence: 1 }];
        }));
        return new Response(JSON.stringify({ answers }));
      },
    });
    const result = await engine.prepareMainAiContext(chatId, queries.focusedQuery, { l3Query: queries.fullContextQuery });
    expect(coarse).toHaveLength(FULL_COARSE_LIMIT);
    for (const text of [source.summary, '16:00', '归还十八元', '胜负已定，放学请客']) expect(coarse.join()).toContain(text);
    expect(coarse.join()).not.toMatch(/幕后隐情|未来的事/);
    expect(fine.join()).toContain(quote);
    expect(result.recalledMemories.map(m => m.memory_id)).toEqual(expect.arrayContaining(['origin','vthr:T0']));
    expect(result.recalledMemories.map(m => m.summary).join()).not.toMatch(/十八元|放学请客/);
    expect(result.chronicleIndex).toHaveLength(250);
    const local = await engine.prepareMainAiContextLocalFallback(chatId, rev, '旧的转述', '超时');
    expect(local.recalledMemories.find(m => m.memory_id === 'relay')?.kind).toBe('episodic');
    for (const track of [result, local]) expect(track.chronicleIndex.some(m => m.memory_id === 'relay')).toBe(false);
    expect((await repo.listMemories(chatId)).find(m => m.memory_id === 'relay')?.kind).toBe('chronicle');
  });

  it('赌约从一比零到胜负已定仍等放学请客，结清后才撤下，旧分支保留原话与进度', async () => {
    const repo = new MemoryWorldRepository();
    const quote = '“谁输了，放学就请对方喝冰水。”';
    const prompts: string[] = [];
    const base = { new_entities: [actors[0]], chronicle_entry: { summary: '体育课打赌', key_dialogue: quote },
      new_promises: [{ owner_name: '同桌', title: '冰水赌约', content: quote, due_label: '放学' }] };
    const progress = (result: string, status = 'progressed') => ({ resolved_promise_ids: [{ thread_id: 'T1', status, result }] });
    const rounds = [base, progress('一比零，胜负未定'), progress('同桌胜，等放学由主角请客'), {}, progress('已交付冰水','completed')];
    const engine = new WorldEngine({ repo, llm: async req => {
      prompts.push(JSON.stringify(req.messages));
      return { usage, tool_calls: [], content: JSON.stringify({ presence_map: [present('同桌')], ...rounds.shift() }) };
    } });
    const run = async (floor: number) => (await engine.runRound({ chatId, floor, swipeId: 0, latestReply: '模拟赛程' })).revision;
    const start = await run(1);
    const first = await run(2);
    await run(3);
    const after = await run(4);
    expect(prompts[2]).toContain('一比零');
    expect(prompts[3]).toContain('等放学由主角请客');
    expect(prompts[3]).not.toContain('一比零');
    expect(after.snapshot.threads).toMatchObject([{ thread_id: 'T1', status: 'active', due_label: '放学',
      result: '同桌胜，等放学由主角请客', content: quote, source_memory_id: start.snapshot.threads[0].source_memory_id }]);
    const recall = async () => (await engine.prepareMainAiContext(chatId, '冰水赌约')).recalledMemories.map(m => m.memory_id);
    expect(await recall()).toContain('vthr:T1');
    expect((await run(5)).snapshot.threads[0].status).toBe('completed');
    expect(await recall()).not.toContain('vthr:T1');
    expect((await engine.checkoutRevision(chatId, first.rev_id))?.snapshot.threads[0].result).toContain('一比零');
    expect((await repo.listMemories(chatId)).find(m => m.memory_id === first.snapshot.threads[0].source_memory_id)?.key_dialogue).toBe(quote);
  });

  it('仅现代公历自动补注星期几，古代/异界/遥远未来与已有星期原文均不动', () => {
    expect(formatStoryTimeWithWeekday('2018-09-04 14:35')).toBe('2018-09-04（周二） 14:35');
    expect(formatStoryTimeWithWeekday('2018年9月7日 晚上')).toBe('2018年9月7日（周五） 晚上');
    expect(formatStoryTimeWithWeekday('2018-09-04（周二） 14:35')).toBe('2018-09-04（周二） 14:35');
    expect(formatStoryTimeWithWeekday('天宝三年七月初七 戌时')).toBe('天宝三年七月初七 戌时');
    expect(formatStoryTimeWithWeekday('新纪元 2388-05-01 09:00')).toBe('新纪元 2388-05-01 09:00');
    expect(formatStoryTimeWithWeekday('第3天 18:00')).toBe('第3天 18:00');
    const rev = RevisionSchema.parse({
      rev_id: 'r_wd', chat_id: chatId, floor: 1, story_order: 1, created_at: 1,
      story_time: '2018-09-04 14:35', snapshot: createEmptySnapshot(),
    });
    expect(projectWorldbookEntries(rev)[0].content).toContain('时刻：2018-09-04（周二） 14:35');
  });

  it('角色对主角印象独立存储与投影，不被单轮流水账覆写，支持手改并屏蔽未曝光秘密名', () => {
    const stanceCtx = { ...ctx, stanceEnabled: true };
    const s1 = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      new_entities: [
        { name: '林秋', kind: 'npc' },
        { name: '隐社', kind: 'faction', visibility: 'secret' },
      ],
      stance_events: [{
        entity_name: '林秋', kind: 'shift', direction: '拉近', strength: '小',
        impression: '热心靠谱但有点爱逞强的同桌',
        evidence: '借出了课堂笔记并帮忙挡了一句嘴',
      }],
    }), stanceCtx).snapshot;
    const npc = s1.entities[0];
    const rel1 = s1.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER')!;
    expect(rel1.impression).toBe('热心靠谱但有点爱逞强的同桌');

    const s2 = applyStage1Output(s1, Stage1OutputSchema.parse({
      stance_events: [{
        entity_name: '林秋', kind: 'shift', direction: '拉近', strength: '微',
        evidence: '走廊偶遇点头打了个招呼',
      }],
    }), stanceCtx).snapshot;
    expect(s2.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER')?.impression)
      .toBe('热心靠谱但有点爱逞强的同桌');

    const s3 = applyWorldDelta(s2, WorldDeltaSchema.parse({
      social_relation_ops: [{
        from_name: '林秋', to_name: 'PLAYER',
        impression: '表面客气实则城府很深的新转学生',
      }],
    }), ctx).snapshot;
    const rev = RevisionSchema.parse({ rev_id: 'r_imp', chat_id: chatId, floor: 3, story_order: 3, created_at: 3, snapshot: s3 });
    const detail = projectWorldbookEntries(rev).find((e) => e.id === `detail:${npc.entity_id}`)!.content;
    expect(detail).toContain('对主角印象：表面客气实则城府很深的新转学生');

    const edited = applyManualEntityPatch(rev, npc.entity_id, { player_impression: '怀疑对方和隐社有关' });
    const hiddenDetail = projectWorldbookEntries(edited).find((e) => e.id === `detail:${npc.entity_id}`)!.content;
    expect(hiddenDetail).not.toContain('隐社');
    const cleared = applyManualEntityPatch(edited, npc.entity_id, { player_impression: '' });
    expect(cleared.snapshot.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER')?.impression).toBeUndefined();
  });

  it('线索更新默认增量追加事实，传 replace_facts=true 时合并精简为新要点', () => {
    const s1 = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      clue_ops: [{
        op: 'upsert', title: '实验签字', visibility: 'public', question: '周五前如何完成监护人核实？',
        confirmed_facts: ['周五前需交表', '尚未收到回信', '要去行政楼问变通办法'],
      }],
    }), ctx).snapshot;
    const cid = s1.clues[0].clue_id;
    const s2 = applyStage1Output(s1, Stage1OutputSchema.parse({
      clue_ops: [{
        op: 'upsert', clue_id: cid, title: '实验签字',
        confirmed_facts: ['行政楼确认须由监护人邮件回执并接核实电话', '逾期至下周二将转副校长核查'],
        replace_facts: true,
      }],
    }), ctx).snapshot;
    expect(s2.clues).toHaveLength(1);
    expect(s2.clues[0].confirmed_facts).toEqual([
      '行政楼确认须由监护人邮件回执并接核实电话',
      '逾期至下周二将转副校长核查',
    ]);
  });

  it('幕后运行轨迹独立记录开场预筛热记忆与主动查记忆查询词，不被底座预览截断淹没', async () => {
    const repo = new MemoryWorldRepository();
    let callIdx = 0;
    const engine = new WorldEngine({
      repo,
      llm: async () => {
        callIdx += 1;
        if (callIdx === 1) {
          return {
            usage, tool_calls: [],
            content: JSON.stringify({
              story_time: '2018-09-04 10:00', time_span_hours: 1,
              new_entities: [{ name: '李明', kind: 'npc', identity_anchor: '邻居', current_goal: '追查失窃货单' }],
              presence_map: [{ name: '李明', mode: 'on_scene' }],
              memory_events: [{
                owner_names: ['李明'], summary: '李明在仓库后门发现一张撕碎的货单回执',
                source_type: 'witnessed', source_detail: '仓库后门',
              }],
            }),
          };
        }
        if (callIdx === 2) {
          return {
            usage, tool_calls: [],
            content: JSON.stringify({
              story_time: '2018-09-04 12:00', time_span_hours: 2,
              presence_map: [],
            }),
          };
        }
        if (callIdx === 3) {
          return {
            usage, content: '',
            tool_calls: [{ id: 'c1', type: 'function', function: { name: 'query_memory', arguments: JSON.stringify({ query: '货单回执' }) } }],
          };
        }
        return {
          usage, content: '',
          tool_calls: [{ id: 'c2', type: 'function', function: { name: 'commit_world_delta', arguments: JSON.stringify({ narrative_note: '李明继续追查货单。' }) } }],
        };
      },
    });
    await engine.runRound({ chatId, floor: 1, swipeId: 0, latestReply: '初见李明' });
    await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: '过了两小时' });
    const traces = await repo.listRunTraces(chatId, 5);
    const t2 = traces.find((t) => t.floor === 2)!;
    expect(t2.stage2_preview?.hot_memories?.some((line) => line.includes('撕碎的货单回执'))).toBe(true);
    expect(t2.stage2_turns[0].calls[0].summary).toContain('查「货单回执」');
  });

  it('线索与物品中的内部代号 PLAYER 自动译为主角名并去重，不与主角真名并排分裂', () => {
    const withNameCtx = { ...ctx, playerName: '林明' };
    const s1 = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      item_ops: [{ op: 'upsert', name: '铜钥匙', owner: 'PLAYER', location: '口袋', brief: '旧门钥匙' }],
      clue_ops: [{
        op: 'upsert', title: '阁楼响动', visibility: 'public', question: '深夜阁楼是谁在走动？',
        knowers: ['房东'], misinformed: ['林明', 'PLAYER'], related_names: ['房东', 'PLAYER'],
      }],
    }), withNameCtx).snapshot;
    expect(s1.items[0].owner).toBe('林明');
    expect(s1.clues[0].misinformed).toEqual(['林明']);
    expect(s1.clues[0].related_names).toEqual(['房东', '林明']);

    // 当主角通过 PLAYER 标记变为知情后，自动从未知/误解名单移出，不残留英文 PLAYER
    const s2 = applyStage1Output(s1, Stage1OutputSchema.parse({
      clue_ops: [{ op: 'upsert', clue_id: s1.clues[0].clue_id, title: '阁楼响动', knowers: ['PLAYER'] }],
    }), withNameCtx).snapshot;
    expect(s2.clues[0].knowers).toEqual(['房东', '林明']);
    expect(s2.clues[0].misinformed).toEqual([]);
    const wb = projectWorldbookEntries(RevisionSchema.parse({
      rev_id: 'r_pl', chat_id: chatId, floor: 2, story_order: 2, created_at: 2, snapshot: s2,
    })).map((e) => e.content).join('\n');
    expect(wb).toContain('属:林明');
    expect(wb).toContain('知情：房东、林明');
    expect(wb).not.toContain('PLAYER');
  });
});
