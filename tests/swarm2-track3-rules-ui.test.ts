import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { createSSRApp, type Component } from 'vue';
import { renderToString } from 'vue/server-renderer';
import {
  ChatBackupSchema, MemoryRecordSchema, RevisionSchema, SceneRecordSchema,
  Stage1OutputSchema, WorldDeltaSchema, WorldSnapshotSchema, createDefaultChatMeta,
  type ChatBackup, type MemoryRecord, type WorldSnapshot,
} from '@/storage/schema';
import { IndexedDbWorldRepository } from '@/storage/indexeddb';
import { MemoryWorldRepository, collectAncestorRevIds, type WorldRepository } from '@/storage/repository';
import { syncChatPull, syncChatPush, type SyncManifest, type SyncTransport } from '@/storage/sync';
import { publicKnowledge } from '@/storage/visibility';
import {
  advanceBackstageClock, applyStage1Output, applyWorldDelta, classifySimulationLod,
} from '@/rules/world-rules';
import { applyManualPhysiologyPatch } from '@/rules/physiology-rules';
import { resolveStoryStep, rebaseSnapshotDays } from '@/rules/story-time';
import { isPluginEnabled } from '@/rules/plugins';
import App from '@/ui/App.vue';
import WorldPage from '@/ui/pages/WorldPage.vue';
import CharactersPage from '@/ui/pages/CharactersPage.vue';

const id = 't3';
const ctx = {
  chatId: id, revId: 'head', storyOrder: 4, floor: 4, storyTime: '第4天 10:00', storyDay: 4, stanceEnabled: true,
};
function rev(rev_id = 'head', parent_rev_id: string | null = null, snapshot: object = {}) {
  return RevisionSchema.parse({
    rev_id, parent_rev_id, chat_id: id, floor: 4, story_order: 4, story_day: 4, story_time: ctx.storyTime,
    snapshot, created_at: 100, player_region_id: 'town',
  });
}
function mem(memory_id: string, created_rev_id: string, patch: Partial<MemoryRecord> = {}) {
  return MemoryRecordSchema.parse({
    memory_id, chat_id: id, created_rev_id, summary: memory_id, content_hash: memory_id,
    created_at: 10, source_type: 'witnessed', ...patch,
  });
}
function scene(scene_id: string, rev_id: string) {
  return SceneRecordSchema.parse({
    scene_id, rev_id, chat_id: id, title: '台账', summary: '登记', narrative_markdown: '登记', created_at: 1,
  });
}
async function seed(repo: WorldRepository) {
  await repo.saveChat(createDefaultChatMeta(id, '本地旧档'));
  await repo.saveRevision(rev('root'));
  await repo.saveRevision(rev('head', 'root'));
  await repo.upsertMemories([mem('keep', 'head')]);
  await repo.saveScene(scene('note', 'head'));
}
async function render(component: Component, props: Record<string, unknown>, setup?: (state: any) => void) {
  const app = createSSRApp(component, props);
  const errors: unknown[] = [];
  app.config.errorHandler = error => { errors.push(error); };
  app.mixin({ created() { if (!this.$parent) setup?.(Reflect.get(this.$, 'setupState')); } });
  const html = await renderToString(app);
  if (errors.length) throw errors[0];
  return html;
}

describe.each(['内存', 'IndexedDB'])('%s 的存档完整性', kind => {
  async function run(test: (repo: WorldRepository) => Promise<void>) {
    const repo = kind === '内存' ? new MemoryWorldRepository() : new IndexedDbWorldRepository('track3-' + crypto.randomUUID());
    try {
      await seed(repo);
      await test(repo);
    } finally {
      if (repo instanceof IndexedDbWorldRepository) await repo.close();
    }
  }

  it('1 · 铭刻保留完整来路，普通旁支和失效锚点可清理，铭刻不串入当前分支', () => run(async repo => {
    for (const [key, parent] of [['fork', 'root'], ['pin', 'fork'], ['mark', 'root'], ['trash', 'pin']]) {
      await repo.saveRevision(rev(key, parent), false);
    }
    await repo.upsertMemories([
      mem('keep', 'head', { invalidated_rev_ids: ['trash'] }), mem('backstory', 'fork'),
      mem('manual', 'pin', { pinned: true }), mem('event', 'mark', { kind: 'pinned' }), mem('junk', 'trash'),
    ]);
    await repo.saveScene(scene('side', 'fork'));
    await repo.saveScene(scene('old', 'trash'));
    expect(await repo.gcOrphans(id, new Set())).toEqual({ deletedRevisions: 1, deletedMemories: 1, deletedScenes: 1 });
    const data = ChatBackupSchema.parse(await repo.exportChatBundle(id));
    expect(data.chat.head_rev_id).toBe('head');
    expect(data.revisions.map(r => r.rev_id).sort()).toEqual(['fork', 'head', 'mark', 'pin', 'root']);
    expect(data.memories.map(m => m.memory_id).sort()).toEqual(['backstory', 'event', 'keep', 'manual']);
    expect(data.scenes.map(s => s.scene_id).sort()).toEqual(['note', 'side']);
    const revIds = collectAncestorRevIds(data.revisions, data.chat.head_rev_id);
    expect(await repo.listMemories(id, { revIds })).toMatchObject([{ memory_id: 'keep', invalidated_rev_ids: [] }]);
  }));

  it('1 · 铭刻来路断裂时整次停止，不能先删再报错', () => run(async repo => {
    await repo.saveRevision(rev('trash'), false);
    await repo.upsertMemories([mem('orphan', 'missing', { pinned: true })]);
    await expect(repo.gcOrphans(id, new Set())).rejects.toThrow('分支不完整');
    expect(await repo.getRevision('trash')).toBeTruthy();
    expect(await repo.listMemories(id)).toHaveLength(2);
  }));

  it('3 · 重号、断链、环、归属错误和其他聊天的编号均先拒绝，旧档完整保留', () => run(async repo => {
    const saved = (await repo.exportChatBundle(id))!;
    const foreign = { ...rev('taken'), chat_id: 'other' };
    await repo.saveChat(createDefaultChatMeta('other'));
    await repo.saveRevision(foreign);
    const corruptions: Array<(b: ChatBackup) => void> = [
      b => { b.chat.head_rev_id = 'absent'; },
      b => { b.revisions.push(rev('root')); },
      b => { b.revisions.push(rev('side', 'missing')); },
      b => { b.revisions.push(rev('a', 'b'), rev('b', 'a')); },
      b => { b.revisions.push(rev('taken')); },
      b => { b.memories.push(mem('keep', 'root')); },
      b => { b.memories[0].created_rev_id = 'absent'; },
      b => { b.memories[0].invalidated_rev_ids.push('absent'); },
      b => { b.scenes.push(scene('note', 'root')); },
      b => { b.scenes[0].rev_id = 'absent'; },
      b => { b.scenes[0].chat_id = 'other'; },
    ];
    for (const breakData of corruptions) {
      const bad = structuredClone(saved);
      bad.chat.title = '损坏的导入';
      breakData(bad);
      await expect(repo.importChatBundle(bad)).rejects.toThrow();
      expect(await repo.exportChatBundle(id)).toMatchObject({
        chat: saved.chat, revisions: saved.revisions, memories: saved.memories, scenes: saved.scenes,
      });
    }
    await repo.importChatBundle({ ...saved, chat: { ...saved.chat, title: '完整备份' } });
    expect((await repo.getChat(id))?.title).toBe('完整备份');
    expect((await repo.getRevision('taken'))?.chat_id).toBe('other');
  }));
});

it('3 · 应先验档，覆盖提示明确指向已有聊天，取消后不打断推演或写库', async () => {
  const repo = new MemoryWorldRepository();
  await seed(repo);
  const backup = (await repo.exportChatBundle(id))!;
  backup.chat.title = '文件里的名称';
  const engine = { repo, setDefaultChatSwitches: vi.fn(), bumpChatEpoch: vi.fn() };
  const write = vi.spyOn(repo, 'importChatBundle');
  const confirm = vi.fn(() => false);
  let importFile!: (file: Pick<File, 'text'>) => Promise<void>;
  await render(App, { engine }, page => { importFile = page.onImportChat; });
  vi.stubGlobal('window', { confirm });
  try {
    await importFile({ text: async () => JSON.stringify({ ...backup, revisions: [] }) });
    expect(confirm).not.toHaveBeenCalled();
    await importFile({ text: async () => JSON.stringify(backup) });
    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/本地旧档[\s\S]*t3[\s\S]*覆盖[\s\S]*无法撤销/));
    expect(engine.bumpChatEpoch).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

async function pair() {
  const a = new MemoryWorldRepository(), b = new MemoryWorldRepository();
  const files = new Map<string, unknown>();
  const io: SyncTransport = {
    async readJson<T>(key: string) { return structuredClone(files.get(key) ?? null) as T | null; },
    async writeJson(key, data) { files.set(key, structuredClone(data)); },
  };
  await seed(a);
  await syncChatPush(a, io, id);
  expect((await syncChatPull(b, io, id)).status).toBe('synced');
  const path = [...files.keys()].find(k => k.endsWith('/manifest.json'))!;
  const current = () => files.get(path) as SyncManifest;
  return { a, b, io, files, path, current };
}

describe('跨端提交与祖先链', () => {
  it.each(['提交编号', '头版本'])('2 · 写后回读发现%s被覆盖，不能推进本机游标', async changed => {
    const { a, io, files, path, current } = await pair();
    const base = current();
    const cursor = (await a.getChat(id))!.sync_cursor;
    await a.saveRevision(rev('a', 'head'));
    const raced: SyncTransport = { ...io, async writeJson(key, data) {
      await io.writeJson(key, data);
      if (key === path) files.set(path, changed === '提交编号'
        ? { ...current(), etag: 'v_other', parent_etag: base.etag }
        : { ...current(), head_rev_id: 'other' });
    } };
    expect((await syncChatPush(a, raced, id)).status).toBe('conflict');
    expect((await a.getChat(id))!.sync_cursor).toEqual(cursor);
    expect([...files.keys()].filter(k => k.endsWith('/commit.json'))).toHaveLength(2);
  });

  it('2 · 两端均通过写前检查时，迟到写入造成的同头分叉下次拉取必须报警', async () => {
    const { a, b, io, path, current } = await pair();
    const base = current().etag;
    for (const [repo, title] of [[a, '甲端'], [b, '乙端']] as const) {
      await repo.saveChat({ ...(await repo.getChat(id))!, title });
    }
    let bCommit = '';
    const late: SyncTransport = { ...io, async writeJson(key, data) {
      if (key === path) {
        expect((await syncChatPush(b, io, id)).status).toBe('synced');
        bCommit = current().etag;
      }
      await io.writeJson(key, data);
    } };
    expect((await syncChatPush(a, late, id)).status).toBe('synced');
    expect(current().parent_etag).toBe(base);
    expect(current().etag).not.toBe(bCommit);
    expect((await syncChatPull(b, io, id)).status).toBe('conflict');
    expect((await b.getChat(id))!.title).toBe('乙端');
    expect((await syncChatPush(b, io, id)).status).toBe('conflict');
  });

  it('2/4 · 多次连续提交可追溯，同头同长度祖先的原地修改能推送，本地改动不能被拉取覆盖', async () => {
    const { a, b, io, current } = await pair();
    const original = current().files.rev_hashes!;
    await a.saveRevision(rev('root', null, { weather: '小雨' }), false);
    expect((await syncChatPush(a, io, id)).status).toBe('synced');
    expect(current().files.rev_hashes!.root).not.toBe(original.root);
    expect(current().files.rev_hashes!.head).toBe(original.head);
    await a.saveRevision(rev('root', null, { weather: '晴天' }), false);
    await syncChatPush(a, io, id);
    expect((await syncChatPull(b, io, id)).status).toBe('synced');
    expect((await b.getRevision('root'))!.snapshot.weather).toBe('晴天');
    await b.saveRevision(rev('unrelated', null, { weather: '强风' }), false);
    expect((await syncChatPush(b, io, id)).status).toBe('noop');
    await b.saveRevision(rev('root', null, { weather: '大雪' }), false);
    expect((await syncChatPull(b, io, id)).status).toBe('conflict');
    expect((await b.getRevision('root'))!.snapshot.weather).toBe('大雪');
  });

  it('4 · 推送不携带旁支失效记录，拉取也不会抹掉本机的旁支更正', async () => {
    const { a, b, io } = await pair();
    await b.saveRevision(rev('side', 'head'), false);
    await b.upsertMemories([mem('keep', 'head', { invalidated_rev_ids: ['side'] })]);
    expect((await syncChatPush(b, io, id)).status).toBe('noop');
    await a.upsertMemories([mem('keep', 'head', { summary: '主线校对' })]);
    await syncChatPush(a, io, id);
    expect((await syncChatPull(b, io, id)).status).toBe('synced');
    expect(await b.listMemories(id)).toMatchObject([{ summary: '主线校对', invalidated_rev_ids: ['side'] }]);
    expect((await syncChatPush(b, io, id)).status).toBe('noop');
  });
});

const npc = { entity_id: 'n', kind: 'npc', name: '林青' };
const faction = { entity_id: 'f', kind: 'faction', name: '船行' };
const world = (extra: object = {}) => WorldSnapshotSchema.parse({ entities: [npc], ...extra });
const scope = { ...ctx, allowedOffscreenIds: new Set(['n']), focusNpcIds: new Set(['n']), factionTurnEnabled: true };
const decide = (evidence: string, actor_id = 'n') => ({ faction_id: 'f', actor_id, evidence });
const delta = (ops: object) => WorldDeltaSchema.parse({ narrative_note: '台账', focal_highlights: ['变化'], ...ops });

describe('关系公开、揭名和来信', () => {
  it.each(['summary', 'relation_type', 'impression'])('5 · 只公开本轮授权的 %s，不带出其余文案、标签和秘密印记', key => {
    const snap = world({ entities: [faction, npc], relations: [{
      from_id: 'f', to_id: 'n', visibility: 'secret', summary: '密谋潜入', tags: ['密约'],
      relation_type: '密使', impression: '暗中器重', trust_value: 64,
      modifiers: [{ modifier_id: 'old', label: '隐情' }, { modifier_id: 'known', label: '旧恩', visibility: 'public' }],
    }] });
    const result = applyStage1Output(snap, Stage1OutputSchema.parse({
      social_relation_ops: [{ from_name: '船行', to_name: '林青', [key]: '公开往来' }],
    }), ctx);
    const visible = publicKnowledge(rev('head', null, result.snapshot)).revision.snapshot.relations;
    expect(visible).toMatchObject([{ visibility: 'public', [key]: '公开往来', trust_value: 64, tags: [], modifiers: [{ label: '旧恩' }] }]);
    expect(JSON.stringify(visible)).not.toMatch(/密谋|密约|密使|暗中器重|隐情/);
    expect(snap.relations[0].summary).toBe('密谋潜入');
  });

  it.each([false, true])('6 · 揭名时保留委托并允许新身份更正旧事实，其他知情人与回滚不受影响，倒序 %s', reverse => {
    const relations = [
      { from_id: 'f', to_id: 'alias', mandate: '签发船票', visibility: 'secret' },
      { from_id: 'f', to_id: 'n', summary: '同事', visibility: 'public' },
    ];
    const snap = world({
      entities: [npc, faction, { ...npc, entity_id: 'alias', name: '青衣人', name_provisional: true },
        { ...npc, entity_id: 'w', name: '见证人' }],
      relations: reverse ? relations.reverse() : relations,
    });
    const old = mem('ticket', 'root', { owner_ids: ['alias', 'w'], visibility: 'public' });
    const options = { ...scope, existingMemories: [old], ancestorRevIds: new Set(['root', 'head']) };
    const result = applyStage1Output(snap, Stage1OutputSchema.parse({
      entity_renames: [{ from_name: '青衣人', to_name: '林青' }],
      presence_map: [{ name: '林青', mode: 'on_scene' }],
      memory_events: [{ owner_names: ['林青'], summary: '船票已退', supersedes_id: 'ticket', source_type: 'witnessed', source_detail: '核对票据' }],
    }), options);
    expect(result.snapshot.relations).toMatchObject([{ from_id: 'f', to_id: 'n', mandate: '签发船票', summary: '同事' }]);
    expect(result.memories.find(m => m.memory_id === 'ticket')?.invalidated_rev_ids).toEqual(['head']);
    expect(result.memories.find(m => m.origin_memory_id === 'ticket')?.owner_ids).toEqual(['w']);
    expect(old.invalidated_rev_ids).toEqual([]);
    const after = applyWorldDelta(result.snapshot, delta({
      faction_decisions: [decide('获委托后重发船票')],
      memory_appends: [{ owner_ids: ['n'], visibility: 'public', summary: '已换票', supersedes_id: 'ticket' }],
    }), options);
    expect(after.snapshot.entities.find(e => e.entity_id === 'f')?.state.doing).toBe('获委托后重发船票');
    expect(after.memories.find(m => m.memory_id === 'ticket')?.invalidated_rev_ids).toEqual(['head']);
  });

  it('7 · 只投递最后一封合规来信，初次投递不算无视，达到真实等待条件才可告别', () => {
    const snap = world({
      entities: [{ ...npc, romance_mode: 'on' }],
      relations: [{ from_id: 'n', to_id: 'PLAYER', neglect_rounds: 10, formal_title: '恋人' }],
    });
    const letter = (message: string, medium = '短信') => ({ entity_id: 'n', proactive_reach: { message, medium } });
    const leave = { autonomous_relation_ops: [{ entity_name: '林青', action: 'rupture_leave', reason: '长期失联' }] };
    const proposals = delta({ ...leave, entity_updates: [letter('一'), letter('二'), letter('三'), letter('四', '当面')] });
    const first = applyWorldDelta(snap, proposals, { ...scope, rhythmSteps: 2 });
    expect(first.snapshot.entities[0].state.proactive_reach).toMatchObject({ message: '三', unanswered_rounds: 0, stage: 'delivered' });
    expect(first.snapshot.relations[0]).toMatchObject({ emotion_state: 'crisis', formal_title: '恋人' });
    expect(first.memories).toHaveLength(0);
    const repeated = applyWorldDelta(first.snapshot, proposals, { ...scope, rhythmSteps: 0 }).snapshot;
    expect(repeated.entities[0].state.proactive_reach!.unanswered_rounds).toBe(0);
    const wait = applyWorldDelta(repeated, delta({ entity_updates: [letter('五'), letter('六')] }), { ...scope, rhythmSteps: 1 });
    expect(wait.snapshot.entities[0].state.proactive_reach).toMatchObject({ message: '六', unanswered_rounds: 1 });
    const final = applyWorldDelta(wait.snapshot, delta(leave), scope);
    expect(final.snapshot.relations[0].emotion_state).toBe('ruptured');
    expect(final.memories.some(m => m.pinned)).toBe(true);
  });
});

describe('日历、物品与暗线', () => {
  const physiology = { applicable: true, conception_day: 17, last_checked_day: 41, last_intercourse_day: 25,
    pregnancy_week: 3, awareness: '未知' as const, phase: '孕3周' };
  it('8 · 剧情日与公历双向转换只移动日期，实际经过的两天保留', () => {
    const snap = world({ entities: [{ ...npc, physiology }] });
    const toDate = resolveStoryStep({ prevStoryTime: '第41天', prevStoryDay: 41, storyTime: '2024-10-04', daysElapsed: 2 });
    expect(toDate).toEqual({ storyDay: 20000, dayAdvanced: 2, calendarShift: 19957 });
    rebaseSnapshotDays(snap, toDate.calendarShift!, '2024-10-04');
    expect(snap.entities[0].physiology).toMatchObject({
      conception_day: 19974, last_checked_day: 19998, last_intercourse_day: 19982, pregnancy_week: 3,
    });
    const back = resolveStoryStep({ prevStoryTime: '2024-10-04', prevStoryDay: 20000, storyTime: '第43天', daysElapsed: 0 });
    expect(back.dayAdvanced).toBe(0);
    rebaseSnapshotDays(snap, back.calendarShift!, '第43天');
    expect(snap.entities[0].physiology).toEqual(physiology);
  });

  it('8 · 人物编辑只改知晓状态时保留非整周受孕日，明确改孕周仍可重算', async () => {
    const revision = rev('head', null, { entities: [{ ...npc, gender: 'female', physiology }] });
    const onUpdateEntity = vi.fn();
    await render(CharactersPage, { revision, immersive: false, memories: [], physiologyEnabled: true, onUpdateEntity }, page => {
      page.openEditForm(page.selectedNpc);
      page.editDraft.physio_awareness = '已确认';
      page.submitEditForm(page.selectedNpc);
    });
    const patch = onUpdateEntity.mock.calls[0][1].manual_physiology;
    expect(patch).toEqual({ mode: 'pregnant', awareness: '已确认' });
    expect(applyManualPhysiologyPatch(physiology, patch, 41)).toEqual({ ...physiology, awareness: '已确认' });
    expect(applyManualPhysiologyPatch(physiology, { ...patch, weeks: 3 }, 41)?.conception_day).toBe(17);
    expect(applyManualPhysiologyPatch(physiology, { ...patch, weeks: 4 }, 41)?.conception_day).toBe(13);
  });

  it('9 · 物品与技能共享消歧规则，重名别称不删不改，正名优先，唯一别称可用', () => {
    const rows = [{ name: '甲', aliases: ['共同', '乙'] }, { name: '乙', aliases: ['共同', '专属'] }];
    const snap = world({
      items: rows.map(r => ({ ...r, item_id: r.name })), skills: rows.map(r => ({ ...r, skill_id: r.name })),
    });
    function apply(name: string, op = 'remove') {
      const ops = [{ name, op, brief: '变动' }];
      return applyStage1Output(snap, Stage1OutputSchema.parse({ item_ops: ops, skill_ops: ops }), { ...ctx, skillsEnabled: true });
    }
    for (const op of ['remove', 'upsert']) {
      const result = apply('共同', op);
      expect(result.snapshot.items).toEqual(snap.items);
      expect(result.snapshot.skills).toEqual(snap.skills);
      expect(result.notes.filter(n => n.includes('歧义'))).toHaveLength(2);
    }
    for (const key of ['乙', '专属']) {
      const result = apply(key);
      expect(result.snapshot.items).toEqual([snap.items[0]]);
      expect(result.snapshot.skills).toEqual([snap.skills[0]]);
    }
  });

  it('10 · 新建即满、缩容到满格、负进度回退与手动调格同步变更状态，终态不可推进', async () => {
    const add = { op: 'add', kind: 'world_plot', title: '开闸', content: '放水', clock_steps: 3, clock_delta: 4 };
    const created = applyWorldDelta(world(), delta({ thread_ops: [add] }), scope);
    const t = created.snapshot.threads[0];
    expect(t).toMatchObject({ status: 'converging', clock_progress: 3 });
    const update = (snap: WorldSnapshot, patch: object) => applyWorldDelta(snap, delta({
      thread_ops: [{ op: 'update', thread_id: t.thread_id, ...patch }],
    }), scope).snapshot;
    const back = update(created.snapshot, { clock_delta: -1 });
    expect(back.threads[0]).toMatchObject({ status: 'active', clock_progress: 2 });
    expect(update(back, { clock_steps: 2 }).threads[0]).toMatchObject({ status: 'converging', clock_progress: 2 });
    const onUpdateThread = vi.fn();
    await render(WorldPage, { revision: rev('head', null, back), immersive: false, onUpdateThread }, page => {
      page.activeTab = 'threads';
      page.advanceClock(page.worldThreads[0]);
      page.advanceClock(t);
      page.advanceClock({ ...t, status: 'completed' });
      page.advanceClock({ ...t, frozen: true });
    });
    expect(onUpdateThread.mock.calls).toEqual([
      [t.thread_id, { status: 'converging', clock_steps: 3, clock_progress: 3 }],
      [t.thread_id, { status: 'active', clock_steps: 3, clock_progress: 1 }],
    ]);
  });
});

describe('11 · 幕后资格与时间', () => {
  const snap = world({ entities: [
    npc, { ...npc, entity_id: 'present', name: '在场者' },
    { ...npc, entity_id: 'quiet', name: '静默者', sim_tier: 'background' },
    { ...npc, entity_id: 'outer', name: '外围者', sim_tier: 'peripheral' },
  ] });
  const away = { ...scope, allowedOffscreenIds: new Set(['n', 'quiet', 'outer']) };

  it.each(['present', 'quiet'])('拦截 %s 的传闻、揭晓、来信和暗线，单独被拒不生成纪要', target => {
    const ops = {
      rumor_ops: [{ op: 'add', core_fact: '禁用传闻', channels: [target] }],
      disclosure_ops: [{ subject_id: 'n', object_id: target, relation: '实为', reveal_order: 1 }],
      entity_updates: [{ entity_id: target, doing: '禁用行动', proactive_reach: { medium: '短信', message: '越界' } }],
      thread_ops: [{ op: 'add', owner_id: target, title: '越界暗线', content: '无法创建' }],
    };
    const blocked = applyWorldDelta(snap, delta(ops), away);
    expect(blocked.roundNote).toBe('');
    expect(blocked.snapshot).toMatchObject({ rumors: [], disclosure_edges: [], threads: [], last_round_highlights: [] });
    const mixed = applyWorldDelta(snap, delta({
      ...ops, entity_updates: [...ops.entity_updates, { entity_id: 'n', doing: '核对名录' }],
      rumor_ops: [...ops.rumor_ops, { op: 'add', core_fact: '传闻', channels: ['n', target] }],
      disclosure_ops: [...ops.disclosure_ops, { subject_id: 'n', object_id: 'outer', relation: '实为', reveal_order: 2 }],
    }), away);
    expect(mixed.snapshot.rumors).toMatchObject([{ channels: ['n'] }]);
    expect(mixed.snapshot.disclosure_edges).toMatchObject([{ object_id: 'outer' }]);
    expect(mixed.snapshot.entities[0].state.doing).toBe('核对名录');
    expect(mixed.snapshot.entities.find(e => e.entity_id === target)).toEqual(snap.entities.find(e => e.entity_id === target));
  });

  it('外围不可被保底提拔，也不能借错误的焦点名单投信、反思、增加冷落或自主演出', () => {
    const only = world({
      entities: [{ ...npc, sim_tier: 'peripheral', romance_mode: 'on' }],
      relations: [{ from_id: 'n', to_id: 'PLAYER', neglect_rounds: 2 }],
    });
    expect(classifySimulationLod(only, 100, ['n'])).toMatchObject({ focusNpcIds: [], peripheralNpcIds: ['n'] });
    const result = applyWorldDelta(only, delta({
      entity_updates: [{ entity_id: 'n', proactive_reach: { medium: '短信', message: '越界' } }],
      voice_snippets: [{ entity_name: '林青', text: '越界' }],
      reflections: [{ entity_id: 'n', insight: '越界' }],
      autonomous_relation_ops: [{ entity_name: '林青', action: 'cold_war' }],
    }), scope);
    expect(result.roundNote).toBe('');
    expect(result.memories).toEqual([]);
    expect(result.snapshot.entities).toEqual(only.entities);
    expect(result.snapshot.relations).toEqual(only.relations);
  });

  it.each([
    [0, '10:00', '10:00', 0], [0, '10:00', '10:15', 0.25], [0, '10:00', '12:30', 2.5],
    [1, '23:45', '00:15', 0.5], [2, '23:30', '00:30', 25],
  ] as const)('相隔 %i 天的 %s 至 %s 按明确钟点推算时长', (days, from, to, expected) => {
    const step = advanceBackstageClock({
      prevStoryDay: 4, storyDay: 4 + days, prevStoryTime: from, storyTime: to,
      timeSpanHours: null, hasUrgentEvent: false,
    });
    expect(step.effectiveDeltaHours).toBe(expected);
    expect(step.shouldRunStage2).toBe(expected >= 0.5);
  });

  it('空报执行、拒签和禁用不消耗冷却，实际签署后即使高压也不能在同日连刷', () => {
    const org = world({ entities: [npc, { ...faction, leader_name: npc.name }],
      metrics: [{ metric_id: 'risk', name: '风浪', kind: 'pressure', value: 85 }] });
    const chat = createDefaultChatMeta(id, id, { faction_turn: true });
    const run = (ops: object, enabled = true, storyDay: number | null = 4) =>
      applyWorldDelta(org, delta(ops), { ...scope, storyDay, factionTurnEnabled: enabled }).snapshot;
    const valid = { faction_decisions: [decide('领航避险')] };
    expect(run({ faction_turn_ran: true }).last_faction_turn_day).toBeNull();
    expect(run({ faction_turn_ran: true, faction_decisions: [decide('无权签署', 'fake')] }).last_faction_turn_day).toBeNull();
    expect(run(valid, false).last_faction_turn_day).toBeNull();
    expect(isPluginEnabled('faction-turn', chat, org, 4)).toBe(true);
    const signed = run(valid);
    expect(signed.last_faction_turn_day).toBe(4);
    expect(isPluginEnabled('faction-turn', chat, signed, 4)).toBe(false);
    expect(isPluginEnabled('faction-turn', chat, signed, 5)).toBe(true);
    const undated = run(valid, true, null);
    expect(undated.last_faction_turn_day).toBe(0);
    expect(isPluginEnabled('faction-turn', chat, undated, null)).toBe(false);
  });
});

describe('12 · 卡片按视角展示', () => {
  it('组织只看本组织最近有效的决策、签署人与依据，隐名后不通过旧记录泄漏', async () => {
    const snap = world({ entities: [npc, { ...faction, leader_name: npc.name }, { ...faction, entity_id: 'other', name: '别家' }] });
    const signed = applyWorldDelta(snap, delta({ faction_decisions: [decide('查验通行证后放行')] }), scope);
    const record = signed.memories[0];
    const invalid = { ...record, invalidated_rev_ids: ['head'], summary: '已作废' };
    const chat = createDefaultChatMeta(id, id, { faction_turn: true });
    let decisions: MemoryRecord[] = [];
    await render(App, { engine: { setDefaultChatSwitches: vi.fn(), repo: new MemoryWorldRepository() } }, page => {
      page.chat = chat;
      page.memories = [
        { ...record, summary: '更早决策', reveal_order: 1 }, record, invalid,
        { ...record, owner_ids: ['other'], summary: '别家的决定' },
        { ...record, summary: '密令撤船', visibility: 'secret', created_at: record.created_at + 1 },
        { ...record, summary: '未到揭晓时间', reveal_order: 5 },
        { ...record, summary: '日常记录', concepts: [] },
      ];
      decisions = page.factionDecisions;
      expect(decisions.map(m => m.summary)).toEqual(['更早决策', record.summary, '别家的决定', '密令撤船', '未到揭晓时间']);
      page.chat = createDefaultChatMeta(id);
      expect(page.factionDecisions).toEqual([]);
    });
    const show = (immersive: boolean) => render(WorldPage, { revision: rev('head', null, signed.snapshot), immersive, decisions },
      page => { page.activeTab = 'factions'; });
    const visible = await show(true);
    expect(visible).toMatch(/最近决策[\s\S]*签署人[\s\S]*林青[\s\S]*决策依据[\s\S]*查验通行证后放行/);
    expect(visible).not.toMatch(/密令撤船|未到揭晓|更早决策|别家的决定/);
    expect(await show(false)).toContain('密令撤船');
    signed.snapshot.entities[0].visibility = 'secret';
    expect(await show(true)).not.toMatch(/林青|最近决策|查验通行证后放行/);
    expect(await show(false)).toContain('林青');
    const onUpdateEntity = vi.fn();
    await render(WorldPage, { revision: rev('head', null, signed.snapshot), immersive: true, decisions, onUpdateEntity }, page => {
      page.openEntityEdit(page.activeFaction);
      expect(page.entityDraft.doing).toBe('');
      page.saveEntityEdit(page.activeFaction);
    });
    expect(onUpdateEntity.mock.calls[0][1]).not.toHaveProperty('state');
  });

  it('个人暗线显示时钟和期限，沉浸模式仅显示公开、当地可见的征兆，屏蔽秘密姓名和结案项', async () => {
    const plot = {
      thread_id: 'p', owner_id: 'n', kind: 'personal_plot', title: '修堤', content: '搬运沙袋', location_region_id: 'town',
      clock_steps: 4, clock_progress: 3, due_day: 7, due_minute: 630, external_sign: '渡口堆了石料',
    };
    const revision = rev('head', null, {
      entities: [npc, { ...npc, entity_id: 'hidden', name: '隐名者', visibility: 'secret' },
        { kind: 'region', entity_id: 'town', name: '港口' }, { kind: 'region', entity_id: 'far', name: '山村' }],
      threads: [plot,
        { ...plot, thread_id: 's', visibility: 'secret', title: '密约', clock_steps: 8, due_day: 12, external_sign: '旧宅灯亮' },
        { ...plot, thread_id: 'hidden', external_sign: '隐名者的信号', due_label: '隐名者抵达时' },
        { ...plot, thread_id: 'away', location_region_id: 'far', external_sign: '山村起烟' },
        { ...plot, thread_id: 'done', status: 'completed', title: '已完工' },
      ],
    });
    const show = (immersive: boolean) => render(CharactersPage, { revision, memories: [], immersive, physiologyEnabled: false });
    const local = await show(true);
    expect(local).toMatch(/修堤[\s\S]*3\/4[\s\S]*第7天 10:30[\s\S]*渡口堆了石料/);
    expect(local).not.toMatch(/密约|3\/8|第12天|旧宅灯亮|隐名者|山村起烟|已完工/);
    const all = await show(false);
    expect(all).toMatch(/密约[\s\S]*3\/8[\s\S]*第12天[\s\S]*旧宅灯亮/);
    expect(all).toContain('山村起烟');
    expect(all).not.toContain('已完工');
  });
});
