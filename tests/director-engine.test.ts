import { readFileSync, readdirSync } from 'node:fs';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createDirectorReader, WorldEventBus } from '@/director-bridge/api';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  createEmptyDirectorLedgerState, DirectorActDirectiveSchema, DirectorChapterSchema,
  DirectorConflictSchema, DirectorDilemmaSchema, DirectorForeshadowSchema, DirectorRuntimeStateSchema,
  DirectorGenreSchema, DirectorSettingsSchema, MemoryRecordSchema, RevisionSchema, WorldSnapshotSchema,
  type DirectorEvidenceRef, type DirectorLedgerState, type DirectorObligation,
} from '@/storage/schema';
import {
  DirectorEngine, CIRCUIT_BREAKER_COOLDOWN_MS, type DirectorLlmCaller,
  type DirectorLlmRequest, type DirectorLlmResponse,
} from '@/director/engine';
import {
  collectMandatoryEvidenceIds, evaluateForeshadowWindow, evaluatePayoffGate,
  stampEvidenceRefs, verifyQuoteInText,
} from '@/director/evidence';
import {
  advanceFinale, applyDirectorPatch, BEAT_DELTA, buildChapterContract, buildDirectorReminders,
  canPushRival, clampChapterLength, computeObligationWindow, deriveDirectorMetrics, mergeBookOutline, FINALE_STEPS,
  projectLedgerForPublicView, settleChapterEnd, shouldGenerateBookOutline, suggestWave,
} from '@/director/rules';
import {
  cmdChooseDeathOption, cmdClearFinale, cmdClearLedger, cmdConfirmFinale, cmdEditArcStage,
  cmdEditBookOutline, cmdEditConflictStage, cmdEditContract, cmdEditDeterrenceStatus, cmdEditDilemmaStatus,
  cmdEditDirective, cmdEditForeshadowStatus, cmdRequestFinale, cmdSetPlayerNote, cmdSkipAct,
} from '@/director/commands';
import {
  buildDirectorMessages, computeOnStage, parseDirectorOutput, PRESET_DEFAULTS, renderDirectorMainPrompt,
} from '@/director/prompts';
import {
  adoptInspiration, confirmDiscussionProposal, generateCausalInspirations,
  runDiscussionTurn, snoozeInspirations, swapSingleInspiration,
} from '@/director/co-create';

const chatId = 'book';
const settings = DirectorSettingsSchema.parse({});
const runtime = () => DirectorRuntimeStateSchema.parse({});
const empty = createEmptyDirectorLedgerState;
const revision = (rev_id = 'r1', floor = 1, parent_rev_id: string | null = null, swipe_id = 0) =>
  RevisionSchema.parse({ rev_id, floor, parent_rev_id, swipe_id, chat_id: chatId, created_at: floor,
    floor_content_hash: 'hash' + floor, story_order: floor, stage1_ok: true, snapshot: {} });
const memory = (memory_id: string, created_rev_id = 'r1') => MemoryRecordSchema.parse({
  memory_id, created_rev_id, chat_id: chatId, kind: 'chronicle', summary: 'The red boat',
  full_text: 'The bell rang.', key_dialogue: 'Meet at dawn.', source_type: 'witnessed', created_at: 1, content_hash: 'h',
});
const ref = (memory_id = 'M', floor = 1): DirectorEvidenceRef => ({
  memory_id, floor, swipe_id: 0, floor_content_hash: 'hash' + floor, rev_id: 'r' + floor,
  quote: 'The red boat', summary: 'evidence ' + memory_id, status: '已核',
});
const hook = (id = 1) => DirectorForeshadowSchema.parse({
  id, public_hook: 'public-' + id, private_truth: 'private-' + id, candidate_payoffs: ['candidate-secret'],
  span: '中', status: '潜伏', planted_chapter: 1, planted_scene: 1, last_progress_scene: 1,
  last_progress_chapter: 1, planting_evidence: [ref()],
});
const obligation = (id: string): DirectorObligation => ({
  id, dimension: '冲突', target_id: id, label: 'public duty ' + id, status: '顺延中',
  window: { min_scene: 4, max_scene: 12 }, first_picked_chapter: 1, missed_chapters: 0, opened_chapter: 1,
});
const chapter = () => DirectorChapterSchema.parse({
  number: 1, theme: 'theme', tone: 'original', planned_climax: 'secret-climax', progress: '铺垫', weight: '推进',
  planned_scenes: 15, start_scene: 0, acts: [], current_act: 0, midpoint: { kind: '', content: '', passed: false },
  contract: { wave: '蓄势', obligations: [obligation('a')] },
});
const directive = (directive_id = 'act') => DirectorActDirectiveSchema.parse({
  directive_id, beat: '小胜', beat_finished: false, tier: 2, hard_requirements: ['manual'],
  must_happen: { content: 'event', timing: '将发生', offscreen: false }, public_reveals: ['public fact'],
  avoid_list: ['avoid'], deterrence_note: 'warning',
});
const verification = (directive_id = 'act', fulfilled = true) => ({ directive_id, fulfilled, note: 'x', evidence: [] });
const opts = { currentRevId: 'r2', settings };
function populated(): DirectorLedgerState {
  const state = empty();
  state.chapter = chapter();
  state.directive = directive();
  state.foreshadows = [hook()];
  state.foreshadow_stats.planted_ids = [1];
  state.conflicts = [DirectorConflictSchema.parse({ id: 'a', name: 'Rival', opponent: 'B', stakes: '',
    intensity: 2, stage: '铺垫', next_move: '', pushback_count: 0, last_rival_scene: 0 })];
  state.dilemmas = [DirectorDilemmaSchema.parse({ id: 'd', name: 'Bridge', subject_id: 'B', pressure_source: '',
    option_a: 'a', option_b: 'b', status: '酝酿', created_scene: 0 })];
  state.arcs = [{ entity_id: 'b', name: 'B', flaw: '', stage: '初始', next_catalyst: '', stage_evidence: [],
    betrayal_crack: { trigger: 'trigger-secret', stage: '潜伏', evidence: [] } }];
  state.deterrences = [{ id: 't', name: 'T', low_tier_scope: '', status: '生效', high_tier_exposure: 'exposure-secret' }];
  state.book_outline = { tone: '', core_question: '', desire: '', b_line: '', vulnerabilities: [], generated_scene: 0,
    truths: [{ id: 'truth', content: 'outline-secret', revealed: false, evidence: [] }], character_subplots: [] };
  return state;
}

describe('真实证据与分支', () => {
  it('只接受逐字子串，包括原有空白、大小写和标点', () => {
    expect(verifyQuoteInText('A\tred  boat', ' “ 「red\nboat」 ” ')).toBe(false);
    expect(verifyQuoteInText('A\tred  boat', 'red  boat')).toBe(true);
    expect(verifyQuoteInText('A red boat', '“「『red boat』」”')).toBe(false);
    expect(verifyQuoteInText('Red boat', 'red boat')).toBe(false);
    expect(verifyQuoteInText('Red boat', 'Red, boat')).toBe(false);
    expect(verifyQuoteInText('正文', '“ ”')).toBe(false);
  });

  it('真实读取拒绝旁支、失效、伪造编号、错误版本与楼层，仅真实来源可引用本楼正文', async () => {
    const repo = new MemoryWorldRepository();
    await repo.saveRevision(revision());
    await repo.saveRevision(revision('side', 2, 'r1', 1), false);
    const head = revision('r2', 2, 'r1');
    await repo.saveRevision(head);
    await repo.upsertMemories([memory('M'), memory('now', 'r2'), memory('side', 'side'),
      { ...memory('old'), invalidated_rev_ids: ['r2'] }, { ...memory('future'), reveal_order: 3 }]);
    const reader = await createDirectorReader({ repo }).open({ chatId, scope: 'god' });
    const now = { ...ref('now', 2), quote: 'floor only' };
    const stamped = await stampEvidenceRefs([
      ref(), { ...ref(), quote: 'bell rang.' }, { ...ref(), quote: 'Meet at dawn.' }, now,
      { ...now, memory_id: 'fake' }, ref('m'), ref('old'), ref('future'), { ...ref('side', 2), rev_id: 'side' },
      { ...now, floor: 1 }, { ...now, swipe_id: 1 }, { ...now, floor_content_hash: 'wrong' },
      { ...ref(), rev_id: 'r2' }, { ...ref(), quote: 'floor only' }, { ...ref(), quote: 'not in source' },
    ], { revision: head, currentFloorText: 'floor only', lookupMemoriesByIds: reader.lookupMemoriesByIds });
    expect(stamped.filter(s => s.status === '已核')).toHaveLength(4);
    expect(stamped.slice(4).every(s => s.status === '待核' && s.pending_reason)).toBe(true);
  });

  it('复杂伏笔需要更早、独立的已核来源，全部待核不可兑现', () => {
    const f = hook();
    expect(evaluatePayoffGate(f, [ref('M', 2)], 'r2')).toBe(false);
    expect(evaluatePayoffGate(f, [ref('N')], 'r2')).toBe(false);
    expect(evaluatePayoffGate(f, [ref('N', 2)], 'r2')).toBe(true);
    f.planting_evidence[0].status = '待核';
    f.echo_evidence.push(ref('echo'));
    expect(evaluatePayoffGate(f, [ref('N', 2)], 'r2')).toBe(false);
    f.planting_evidence = [];
    expect(evaluatePayoffGate(f, [ref('N', 2)], 'r2')).toBe(true);
    f.echo_evidence = [];
    f.private_truth = '';
    expect(evaluatePayoffGate(f, [ref('N', 2)], 'r2')).toBe(true);
    f.public_hook = 'A'.repeat(41);
    expect(evaluatePayoffGate(f, [ref('N', 2)], 'r2')).toBe(false);
  });

  it('按编号去重保留大小写，选最新三次回响，补入早期待核、队列和章内目标', () => {
    const state = populated();
    state.pending_evidence_ids = ['m', 'm', 'M'];
    const f = state.foreshadows[0];
    f.echo_evidence = ['old', 'skip', '1', '2', '3'].map(k => ref(k));
    f.echo_evidence[0].status = '待核';
    f.payoff_evidence = [ref('pay')];
    expect(collectMandatoryEvidenceIds(state, settings).sort()).toEqual(['1', '2', '3', 'M', 'a', 'm', 'old', 'pay']);
  });
});

describe('账本与结算', () => {
  it('局部增量保留未指定记录，显式移除只作用于目标，编号和公开钩子不可重写', () => {
    const prev = populated();
    const next = applyDirectorPatch(prev, parseDirectorOutput(JSON.stringify({
      foreshadows: { upsert: [{ id: 1, public_hook: 'changed', status: '发酵' }] },
    })), opts);
    expect(next.foreshadows[0]).toMatchObject({ public_hook: 'public-1', status: '发酵', planting_evidence: [ref()] });
    expect(next.conflicts).toEqual(prev.conflicts);
    expect(next.chapter).toEqual(prev.chapter);
    expect(next.dilemmas).toEqual(prev.dilemmas);
    const removed = applyDirectorPatch(next, { conflicts: { remove: ['a'] }, obligations: { remove: ['a'] },
      arcs: { remove: ['b'] }, dilemmas: { remove: ['d'] }, deterrences: { remove: ['t'] } }, opts);
    expect([removed.conflicts, removed.arcs, removed.dilemmas, removed.deterrences, removed.chapter!.contract.obligations]
      .every(rows => rows.length === 0)).toBe(true);
    prev.foreshadow_stats.planted_ids.push(5);
    expect(() => applyDirectorPatch(prev, { foreshadows: { upsert: [hook(2)] } }, opts)).toThrow();
  });

  it('引爆、终态互换与撤销严格依赖本轮证据，回退后兑现率为零', () => {
    const state = populated();
    const pay = ref('N', 2);
    const change = (l: DirectorLedgerState, status: ReturnType<typeof hook>['status'], proof = [pay]) =>
      applyDirectorPatch(l, { foreshadows: { upsert: [{ id: 1, status, payoff_evidence: proof }] } }, opts);
    expect(deriveDirectorMetrics(change(state, '已引爆', [ref('M', 2)])).paid).toBe(0);
    const paid = change(state, '已引爆');
    expect(deriveDirectorMetrics(paid)).toMatchObject({ payoffRate: 1, paid: 1, planted: 1 });
    expect(change(paid, '潜伏', [ref()]).foreshadows[0].status).toBe('已引爆');
    expect(change(paid, '已消亡', []).foreshadows[0].status).toBe('已引爆');
    const extinct = change(paid, '已消亡');
    expect(deriveDirectorMetrics(extinct)).toMatchObject({ payoffRate: 0, paid: 0, extinct: 1 });
    expect(deriveDirectorMetrics(change(extinct, '潜伏'))).toMatchObject({ paid: 0, extinct: 0 });
    expect(cmdEditForeshadowStatus(paid, settings, runtime(), { id: 1, status: '潜伏', currentRevId: 'r3' }).ok).toBe(false);
    const reopened = cmdEditForeshadowStatus(paid, settings, runtime(), { id: 1, status: '潜伏', currentRevId: 'r2' });
    expect(deriveDirectorMetrics(reopened.ledger!).payoffRate).toBe(0);
  });

  it('大纲延迟可被丰富历史解除，人工覆盖和已揭晓真相保持不变，终局不反复生成', () => {
    const state = empty();
    const fresh = { storyOrder: 1, recentChronicles: 1 };
    expect(shouldGenerateBookOutline(state, settings, fresh)).toBe(false);
    state.scene_count = 2;
    expect(shouldGenerateBookOutline(state, settings, fresh)).toBe(true);
    const slow = { ...settings, takeover_rounds: 6 };
    expect(shouldGenerateBookOutline(state, slow, fresh)).toBe(false);
    expect(shouldGenerateBookOutline(state, slow, { ...fresh, recentChronicles: 10 })).toBe(true);
    state.finale_step = 3;
    expect(shouldGenerateBookOutline(state, slow, { ...fresh, storyOrder: 20 })).toBe(false);
    const outline = populated().book_outline!;
    outline.manual_override = true;
    outline.truths[0].revealed = true;
    const merged = mergeBookOutline(outline, { truths: [{ id: 'truth', content: 'revised' }], vulnerabilities: Array(9).fill('x') });
    expect(merged.vulnerabilities).toHaveLength(6);
    expect(merged.truths[0].revealed && merged.manual_override).toBe(true);
    state.book_outline = merged;
    expect(applyDirectorPatch(state, { book_outline: { tone: 'bad' } }, opts).book_outline).toEqual(merged);
  });

  it('章长、窗口、饥饿优先、顺延与收势不可倒退', () => {
    expect((['日常', '推进', '重量级'] as const).map(w => [clampChapterLength(w, 0), clampChapterLength(w, 99)]))
      .toEqual([[8, 12], [12, 18], [18, 26]]);
    expect(computeObligationWindow(10, 20)).toEqual({ min_scene: 16, max_scene: 27 });
    const l = populated();
    l.archived_chapters = [chapter()];
    l.chapter!.number = 2;
    const contract = buildChapterContract(l, WorldSnapshotSchema.parse({}), 41);
    expect(contract.obligations).toHaveLength(3);
    expect(contract.obligations.map(o => o.target_id)).toEqual([1, 'd', 'a']);
    l.chapter!.contract.wave = '收势';
    l.scene_count = 9;
    expect(suggestWave(l)).toBe('收势');
    l.foreshadows[0].target_window = { min_chapter: 3, max_chapter: 4 };
    expect([2, 3, 5].map(n => evaluateForeshadowWindow(l.foreshadows[0], n))).toEqual(['premature', 'due', 'overdue']);
  });

  it('未到期不记失约，首次顺延、二次撤下并升级冲突，结算幂等，已核才达成', () => {
    const l = populated();
    const end = (state: DirectorLedgerState) => settleChapterEnd(state, new Set());
    expect(end(l).chapter!.contract.obligations[0].missed_chapters).toBe(0);
    l.scene_count = 16;
    const once = end(l);
    expect(once.chapter!.contract.obligations[0].missed_chapters).toBe(1);
    once.chapter!.progress = '推进';
    const twice = end(once);
    expect(twice.chapter!.contract.obligations[0].status).toBe('已撤下');
    expect(twice.costs).toHaveLength(1);
    expect(twice.conflicts[0].stage).toBe('升级');
    expect(end(twice)).toEqual(twice);
    const verify = (evidence: DirectorEvidenceRef[]) => applyDirectorPatch(l,
      { obligation_verifications: [{ id: 'a', fulfilled: true, evidence }] }, opts);
    expect(verify([]).chapter!.contract.obligations[0].status).toBe('顺延中');
    expect(verify([ref()]).chapter!.contract.obligations[0].status).toBe('已达成');
  });

  it('张力上下限、高潮歇息、两次重试、五场反扑间隔和结构化威慑', () => {
    expect(Object.values(BEAT_DELTA)).toEqual([2, -1, 1, 3, 2, 4, -3, 0]);
    const l = populated();
    l.tension = 9;
    const climax = applyDirectorPatch(l, { directive: { ...directive('high'), beat: '高潮' } }, opts);
    expect(climax.tension).toBe(10);
    const after = applyDirectorPatch(climax, { verification: verification('high') },
      { ...opts, settings: { ...settings, tier: 3 } });
    expect(after.directive?.beat).toBe('余波');
    expect(after.tension).toBe(7);
    expect(applyDirectorPatch(empty(), { directive: directive() }, opts).tension).toBe(0);
    const missed = (state: DirectorLedgerState) => applyDirectorPatch(state, { verification: verification('act', false) }, opts);
    expect(missed(missed(l)).retry_count).toBe(2);
    expect(missed(missed(missed(l))).directive).toBeNull();
    const rival = l.conflicts[0];
    rival.deterred_low_tier = true;
    expect(canPushRival(rival, l)).toBe(false);
    const blocked = applyDirectorPatch(l, { conflicts: { upsert: [
      { ...rival, stage: '升级', next_move: 'new move', pushback_count: 1 },
    ] } }, opts);
    expect(blocked.conflicts[0]).toMatchObject({ stage: '铺垫', next_move: '', pushback_count: 0 });
    l.deterrences[0].status = '失效';
    expect(canPushRival(rival, l)).toBe(false);
    rival.deterred_low_tier = false;
    rival.pushback_count = 1;
    l.scene_count = 4;
    expect(canPushRival(rival, l)).toBe(false);
    l.scene_count++;
    expect(canPushRival(rival, l)).toBe(true);
  });

  it('提醒上限和冷却只作用于发出的条目，不提前点破或重复提醒', () => {
    const l = empty();
    l.foreshadows = Array.from({ length: 11 }, (_, i) => hook(i + 1));
    l.foreshadows[0].postpone_to_chapter = 3;
    const first = buildDirectorReminders(l);
    expect(first.reminders).toHaveLength(7);
    expect(first.cooldowns['hook:1']).toBeUndefined();
    expect(Object.keys(first.cooldowns)).toHaveLength(7);
    l.reminder_cooldowns = first.cooldowns;
    expect(buildDirectorReminders(l).reminders).toHaveLength(3);
    l.scene_count = 3;
    expect(buildDirectorReminders(l).reminders).toEqual(first.reminders);
  });
});

describe('原子命令、终局与公开指导', () => {
  it('新增和恢复共用三项上限，非法组合不改变章调，合法替换一次提交', () => {
    const l = populated();
    l.chapter!.contract.obligations.push(obligation('b'), obligation('c'), { ...obligation('d'), status: '已撤下' });
    const before = structuredClone(l);
    const edit = (patch: object) => cmdEditContract(l, settings, runtime(), { tone: 'changed', ...patch });
    expect(edit({ add: { id: 'e', dimension: '冲突', target_id: 'e', label: 'E' } }).ok).toBe(false);
    expect(edit({ restore: 'd' }).ok).toBe(false);
    expect(edit({ planned_scenes: -1 }).ok).toBe(false);
    expect(edit({ withdraw: 'a', restore: 'invalid' }).ok).toBe(false);
    expect(edit({ withdraw: 'a', restore: 'd' }).ledger!.chapter!.tone).toBe('changed');
    expect(l).toEqual(before);
  });

  it('手动编辑、跳过、清空与运行时备注隔离', () => {
    const l = populated();
    const args = [l, settings, runtime()] as const;
    expect(cmdSkipAct(l, { ...settings, calm_mode: true }, runtime()).ok).toBe(false);
    const skipped = cmdSkipAct(...args).ledger!;
    expect(cmdEditDirective(skipped, settings, runtime(), { hard_requirements: ['new'] }).ledger!.directive)
      .toMatchObject({ skipped: false, hard_requirements: ['new'] });
    expect(cmdEditConflictStage(...args, { id: 'a', stage: '升级' }).ledger!.conflicts[0].stage).toBe('升级');
    expect(cmdEditArcStage(...args, { entity_id: 'b', stage: '裂缝' }).ledger!.arcs[0].stage).toBe('裂缝');
    expect(cmdEditDilemmaStatus(...args, { id: 'd', status: '摊牌' }).ledger!.dilemmas[0].status).toBe('摊牌');
    expect(cmdEditDeterrenceStatus(...args, { id: 't', status: '失效' }).ledger!.deterrences[0].status).toBe('失效');
    expect(cmdEditBookOutline(...args, { tone: 'tone' }).ledger!.book_outline!.manual_override).toBe(true);
    expect(cmdClearLedger(...args).ledger).toBeNull();
    expect(cmdSetPlayerNote(...args, { text: 'note' }).runtime!.player_note.remaining_rounds).toBe(1);
  });

  it('五步只认本步结构化核验，重复完成不跳步', () => {
    const request = cmdRequestFinale(empty(), settings, runtime()).ledger!;
    const l = cmdConfirmFinale(request, settings, runtime()).ledger!;
    const proof = { ...verification(), evidence: [ref()] };
    for (let step = 1; step <= 5; step++) {
      advanceFinale(l, step, verification('anything', false));
      expect(l.finale_step).toBe(step);
      expect(l.ended).toBe(false);
      advanceFinale(l, step, proof);
      advanceFinale(l, step, proof);
      expect(l.finale_step).toBe(Math.min(step + 1, 5));
    }
    expect(l.ended).toBe(true);
    expect(cmdClearFinale(l, settings, runtime()).ledger!).toMatchObject({ ended: false, finale_step: 0 });
    const last = populated();
    last.finale_step = 5;
    expect(applyDirectorPatch(last, { finale_step: 5, verification: verification() }, opts).ended).toBe(false);
    expect(applyDirectorPatch(last, { finale_step: 5, verification: proof }, opts).ended).toBe(true);
  });

  it('死亡必须有本轮已核依据且主角未受保护，三项选择互斥', () => {
    const death = (proof: DirectorEvidenceRef[], protectedIds: string[] = []) => applyDirectorPatch(empty(), {
      protagonist_death: { entity_id: 'PLAYER', confirmed: true, evidence: proof },
    }, { ...opts, settings: { ...settings, protected_entity_ids: protectedIds } });
    expect(death([ref()]).pending_death).toBe(false);
    expect(death([{ ...ref('N', 2), status: '待核' }]).pending_death).toBe(false);
    expect(death([ref('N', 2)], ['PLAYER']).pending_death).toBe(false);
    const l = death([ref('N', 2)]);
    expect(l.pending_death).toBe(true);
    const choose = (choice: string, successor_entity_id?: string) =>
      cmdChooseDeathOption(l, settings, runtime(), { choice, successor_entity_id }, publicSnapshot);
    expect(choose('视角转移').ok).toBe(false);
    expect(choose('视角转移', 'S').ok).toBe(false);
    expect(choose('视角转移', 'B').ledger!.successor_entity_id).toBe('B');
    expect(choose('世界观内复活').ledger!.pending_death).toBe(false);
    expect(choose('剧终结算').ledger!.ended).toBe(true);
  });

  it('公开投影逐项揭晓，正文使用公开字段，终局与红线模式保持最新限制', () => {
    const l = populated();
    l.scene_count = 5;
    l.foreshadows[0].echo_evidence = [{ ...ref(), status: '待核', summary: 'pending-secret' }];
    const rt = runtime();
    const cfg = { ...settings, red_lines: ['new line'] };
    const hidden = ['private-1', 'outline-secret', 'pending-secret', 'exposure-secret', 'candidate-secret', 'trigger-secret'];
    const view = JSON.stringify(projectLedgerForPublicView(l, cfg));
    for (const secret of hidden) expect(view).not.toContain(secret);
    expect(projectLedgerForPublicView(l, cfg, new Set(['truth:truth'])).book_outline!.truths).toHaveLength(1);
    for (const step of [0, 1, 5]) {
      l.finale_step = step;
      const text = renderDirectorMainPrompt(l, { ...cfg, spoiler_hide_secrets: false }, rt, true);
      for (const secret of [...hidden, 'secret-climax']) expect(text).not.toContain(secret);
      expect(text.includes('public duty')).toBe(step !== 5);
      for (const item of ['theme', 'original', 'manual', 'new line', 'event', 'avoid', 'public fact', 'warning']) {
        expect(text).toContain(item);
      }
    }
    expect(computeOnStage(empty(), cfg, rt, true).kind).toBe('只红线');
    expect(renderDirectorMainPrompt(empty(), cfg, rt, true)).toContain('new line');
    expect(renderDirectorMainPrompt(l, cfg, rt, false)).toBe('');
  });

  it('JSON 容忍外层说明、围栏和尾逗号，字符串原样保留，非法核验被拒绝', () => {
    const body = '{"pending_evidence_ids":["M,}", "m",],}';
    expect(parseDirectorOutput('text\n~~~json\n' + body + '\n~~~')).toEqual({ pending_evidence_ids: ['M,}', 'm'] });
    for (const invalid of ['{', '{"verification":null}', '{"verification":{}}', '{"bad":true}']) {
      expect(() => parseDirectorOutput(invalid)).toThrow();
    }
    expect(Object.keys(PRESET_DEFAULTS)).toHaveLength(3);
  });
});

function promiseGate() {
  let resolve!: (response: DirectorLlmResponse) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<DirectorLlmResponse>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const json = (data: unknown) => ({ content: JSON.stringify(data) });
const publicSnapshot = WorldSnapshotSchema.parse({
  entities: [{ entity_id: 'B', kind: 'npc', name: 'Bob', state: { secret_scheme: 'hidden-plan' } },
    { entity_id: 'S', kind: 'npc', name: 'secret-name', visibility: 'secret' }],
  threads: [{ thread_id: 'p', kind: 'promise', title: 'promise', content: 'Meet at noon' },
    { thread_id: 's', kind: 'personal_plot', title: 'secret-thread', content: '', visibility: 'secret' }],
  clues: [{ clue_id: 'c', title: 'key', question: 'Which door?' }],
  relations: [{ from_id: 'B', to_id: 'PLAYER', summary: 'old friends' }],
});
const inspirationCaller: DirectorLlmCaller = async req => {
  const { categories } = JSON.parse(req.messages[1].content!) as { categories: string[] };
  return json({ candidates: categories.map(category => ({ category, title: category, suggestion: 'ask Bob', public_reason: 'an old friend' })) });
};
const coInput = () => ({
  ledger: populated(), runtime: runtime(), settings: { ...settings, spoiler_hide_secrets: false },
  publicSnapshot, publicChronicles: [memory('M')], llmCaller: vi.fn(inspirationCaller),
});

describe('公开共创', () => {
  it('角色口吻与中性建议分离，新消息立即作废旧提议，空摘要不可确认', async () => {
    const input = coInput();
    const gate = promiseGate();
    input.llmCaller.mockResolvedValueOnce(json({ reply: 'persona', summary: 'neutral' })).mockReturnValueOnce(gate.promise);
    const first = await runDiscussionTurn({ ...input, userMessage: 'first' });
    expect(first).toEqual({ reply: 'persona', summary: 'neutral' });
    const rt = input.runtime;
    expect(rt.pending_proposal).toMatchObject({ message_id: rt.history[1].id, summary: 'neutral' });
    const second = runDiscussionTurn({ ...input, userMessage: 'second' });
    expect(rt.pending_proposal).toBeNull();
    expect(confirmDiscussionProposal(rt, 'r1')).toBe(false);
    gate.resolve(json({ reply: 'no proposal', summary: '' }));
    await second;
    expect(rt.pending_proposal).toBeNull();
    expect(new Set(rt.history.map(m => m.id)).size).toBe(4);
    const prompt = JSON.stringify(input.llmCaller.mock.calls);
    expect(prompt).not.toContain('hidden-plan');
    expect(prompt).not.toContain('private-1');
  });

  it('每轮两个角度避开前两轮，单换保留其余候选，三条也不重复，暂缓期间不调用', async () => {
    const input = coInput();
    const rt = input.runtime;
    const rounds = [];
    for (let i = 0; i < 3; i++) rounds.push(await generateCausalInspirations({ ...input, count: 2 }));
    expect(new Set(rounds.flat().map(c => c.category)).size).toBe(6);
    const rows = await generateCausalInspirations(input);
    expect(rows).toHaveLength(3);
    const kept = rows[1].id;
    const old = rows[0].id;
    const swapped = await swapSingleInspiration({ ...input, candidateId: old });
    expect(swapped.id).not.toBe(old);
    expect(rt.inspiration_candidates[1].id).toBe(kept);
    expect(new Set(rows.map(r => r.category)).size).toBe(3);
    expect(adoptInspiration(rt, old, 'r1')).toBe(false);
    expect(adoptInspiration(rt, kept, 'r1')).toBe(true);
    expect(rt.adopted_oneshot_guide).toMatchObject({ source: 'inspiration', text: 'ask Bob' });
    snoozeInspirations(rt, 2);
    expect(await generateCausalInspirations(input)).toEqual([]);
    expect(input.llmCaller).toHaveBeenCalledTimes(5);
    const prompt = JSON.stringify(input.llmCaller.mock.calls);
    for (const item of ['Meet at noon', 'old friends', 'public-1', 'Which door?', 'pacing', 'echoes']) expect(prompt).toContain(item);
    for (const item of ['secret-name', 'hidden-plan', 'secret-thread', 'trigger-secret', 'private-1']) expect(prompt).not.toContain(item);
  });

  it('模型返回重复分类时拒绝整组，不覆盖原结果', async () => {
    const input = coInput();
    const rows = await generateCausalInspirations(input);
    const { category, title, suggestion, public_reason } = rows[0];
    input.llmCaller.mockResolvedValueOnce(json({ candidates: Array(3).fill({ category, title, suggestion, public_reason }) }));
    await expect(generateCausalInspirations(input)).rejects.toThrow();
    expect(input.runtime.inspiration_candidates).toEqual(rows);
  });
});

async function fixture(enabled = true, temperatureOverride?: number) {
  const repo = new MemoryWorldRepository();
  const events = new WorldEventBus();
  await repo.saveRevision({ ...revision(), snapshot: publicSnapshot });
  const chat = (await repo.getChat(chatId))!;
  chat.switches.director_enabled = enabled;
  chat.switches.backstage_enabled = false;
  await repo.saveChat(chat);
  await repo.upsertMemories([memory('M')]);
  const config = DirectorSettingsSchema.parse({ onboarded: true });
  const caller = vi.fn<DirectorLlmCaller>(async () => json({}));
  const writes = vi.spyOn(repo, 'saveDirectorLedger');
  const guidance = vi.fn();
  const reader = createDirectorReader({ repo });
  const open = vi.spyOn(reader, 'open');
  const floor = vi.fn((_id: string, h: { floor: number; swipe_id: number; floor_content_hash: string }) => ({
    text: 'floor only', floor: h.floor, swipe_id: h.swipe_id, floor_content_hash: h.floor_content_hash,
  }));
  const engine = new DirectorEngine({
    repo, events, reader, getSettings: () => config, getLlmCaller: () => caller,
    getChatEnabled: async id => (await repo.getChat(id))!.switches.director_enabled,
    getFloorContext: floor, onGuidanceUpdated: guidance, temperatureOverride,
  });
  const snapshot = () => engine.getSnapshot(chatId);
  const run = () => engine.runManualOrchestrate(chatId);
  const round = (revId = 'r1', n = 1) => events.emit('round:committed',
    { chatId, revId, floor: n, storyTime: '', highlights: [] });
  const note = () => engine.runCommand(chatId, { type: 'save-note', text: 'remember', remaining_rounds: 2 });
  return { engine, events, repo, caller, config, writes, guidance, open, floor, snapshot, run, round, note };
}

function toolCall(args: object): DirectorLlmResponse {
  return { content: '', tool_calls: [{ id: 'tool', type: 'function',
    function: { name: 'lookup_evidence', arguments: JSON.stringify(args) } }] };
}

describe('导演编排集成', () => {
  it('关闭开关后自动、手动、讨论、灵感、清空均零调用、零写入，正文为空', async () => {
    const f = await fixture(false);
    f.config.red_lines = ['hidden'];
    f.round();
    await f.run();
    await f.engine.sendDiscussion(chatId, 'question');
    await f.engine.generateInspirations(chatId);
    await f.engine.runCommand(chatId, { type: 'clear-ledger' });
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toBe('');
    expect(f.open).not.toHaveBeenCalled();
    expect(f.writes).not.toHaveBeenCalled();
    expect(f.caller).not.toHaveBeenCalled();
    expect((await f.snapshot()).busy).toBe(false);
  });

  it('幕后关闭仍在提交时工作，真实记忆逐条覆核，指纹不符不发起请求，清空显式落 null', async () => {
    const f = await fixture();
    const listener = vi.fn();
    const stop = f.engine.subscribe(listener);
    const row = hook();
    row.planting_evidence = [ref(), { ...ref('fake'), quote: 'floor only' }];
    f.caller.mockResolvedValueOnce(json({ foreshadows: { upsert: [row] }, directive: directive() }));
    f.round();
    await vi.waitFor(() => expect(f.guidance).toHaveBeenCalledWith(chatId, 'r1'));
    const snap = await f.snapshot();
    expect(snap.ledger!.foreshadows[0].planting_evidence.map(r => r.status)).toEqual(['已核', '待核']);
    expect(snap.ledger!.pending_evidence_ids).toEqual(['fake']);
    expect(snap.runtime.last_trace?.rev_id).toBe('r1');
    expect(f.caller.mock.calls[0][0].temperature).toBe(0.8);
    expect(listener).toHaveBeenCalled();
    stop();
    f.floor.mockReturnValueOnce({ text: 'changed', floor: 1, swipe_id: 0, floor_content_hash: 'wrong' });
    await f.run();
    expect(f.caller).toHaveBeenCalledTimes(1);
    await f.engine.runCommand(chatId, { type: 'clear-ledger' });
    expect((await f.repo.getDirectorLedger(chatId, 'r1'))!.state).toBeNull();
    f.engine.dispose();
    f.round();
    expect(f.caller).toHaveBeenCalledTimes(1);
  });

  it('只用公开视图讨论和生成灵感，采纳的建议在对应版本只用一次', async () => {
    const f = await fixture();
    f.caller.mockResolvedValueOnce(json({ reply: 'persona', summary: 'neutral' }));
    await f.engine.sendDiscussion(chatId, 'question');
    await f.engine.confirmProposal(chatId);
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toContain('neutral');
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).not.toContain('persona');
    await f.engine.consumeOneShotAfterMainGen(chatId, 'stale');
    expect((await f.snapshot()).runtime.adopted_oneshot_guide).not.toBeNull();
    const guide = (await f.snapshot()).runtime.adopted_oneshot_guide!;
    f.engine.markOneShotDelivered(chatId, guide.id, 'r1');
    await f.engine.consumeOneShotAfterMainGen(chatId, guide.id);
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toBe('');
    f.caller.mockImplementation(inspirationCaller);
    await f.engine.generateInspirations(chatId);
    const items = (await f.snapshot()).runtime.inspiration_candidates;
    await f.engine.swapInspiration(chatId, items[0].id);
    await f.engine.adoptInspiration(chatId, items[1].id);
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toContain('ask Bob');
    await f.engine.clearAdoptedGuide(chatId);
    expect(f.open.mock.calls.filter(([req]) => req.scope === 'public')).toHaveLength(3);
    expect(JSON.stringify(f.caller.mock.calls)).not.toContain('hidden-plan');
    expect(f.writes).not.toHaveBeenCalled();
  });

  it('等待期间正文变动导致指纹失效时屏蔽结果，保留原备注', async () => {
    const f = await fixture();
    await f.note();
    f.caller.mockImplementationOnce(async () => {
      f.floor.mockReturnValue({ text: 'edit', floor: 1, swipe_id: 0, floor_content_hash: 'edited' });
      return json({ directive: directive() });
    });
    await f.run();
    expect(f.writes).not.toHaveBeenCalled();
    expect((await f.snapshot()).runtime.player_note.remaining_rounds).toBe(2);
  });

  it('编排过程中已消费的建议不会随草稿写回，未消费的建议不会跨版本注入', async () => {
    const f = await fixture();
    const adopt = async () => {
      f.caller.mockResolvedValueOnce(json({ reply: 'persona', summary: 'one-shot' }));
      await f.engine.sendDiscussion(chatId, 'question');
      await f.engine.confirmProposal(chatId);
    };
    await adopt();
    const guide = (await f.snapshot()).runtime.adopted_oneshot_guide!;
    f.engine.markOneShotDelivered(chatId, guide.id, 'r1');
    const gate = promiseGate();
    f.caller.mockReturnValueOnce(gate.promise);
    const work = f.run();
    await vi.waitFor(() => expect(f.caller).toHaveBeenCalledTimes(2));
    await f.engine.consumeOneShotAfterMainGen(chatId, guide.id);
    gate.resolve(json({}));
    expect((await work).ok).toBe(true);
    expect((await f.snapshot()).runtime.adopted_oneshot_guide).toBeNull();
    await adopt();
    await f.repo.saveRevision(revision('r2', 2, 'r1'));
    expect(await f.engine.getActiveMainPrompt(chatId, 'r2')).not.toContain('one-shot');
  });

  it.each(['branch', 'new-round', 'disable', 'head-only', 'clear'] as const)('迟到的成功或失败在 %s 后无副作用', async change => {
    const f = await fixture();
    await f.note();
    const gate = promiseGate();
    f.caller.mockReturnValueOnce(gate.promise);
    const pending = f.run();
    await vi.waitFor(() => expect(f.caller).toHaveBeenCalledTimes(1));
    expect((await f.snapshot()).busy).toBe(true);
    if (change === 'branch') f.events.emit('branch:changed', { chatId, revId: 'r1', reason: 'rollback' });
    if (change === 'head-only' || change === 'new-round') await f.repo.saveRevision(revision('r2', 2, 'r1'));
    if (change === 'new-round') {
      f.caller.mockResolvedValueOnce(json({ directive: directive('latest') }));
      f.round('r2', 2);
      await vi.waitFor(() => expect(f.guidance).toHaveBeenCalledWith(chatId, 'r2'));
    }
    if (change === 'disable') {
      const chat = (await f.repo.getChat(chatId))!;
      chat.switches.director_enabled = false;
      await f.repo.saveChat(chat);
      f.events.emit('world:mutated', { chatId });
    }
    if (change === 'clear') await f.engine.runCommand(chatId, { type: 'clear-ledger' });
    if (change === 'new-round' || change === 'disable') gate.reject(new Error('late'));
    else gate.resolve(json({ directive: directive('stale') }));
    await pending;
    const snap = await f.snapshot();
    if (change !== 'head-only') expect(f.caller.mock.calls[0][0].signal!.aborted).toBe(true);
    expect(snap.runtime.player_note.remaining_rounds).toBe(change === 'new-round' ? 1 : change === 'clear' ? 0 : 2);
    expect(snap.runtime.circuit_breaker.failures).toBe(0);
    expect(f.writes).toHaveBeenCalledTimes(change === 'new-round' || change === 'clear' ? 1 : 0);
    if (change === 'new-round') expect(snap.ledger?.directive?.directive_id).toBe('latest');
    expect(snap.busy).toBe(false);
  });

  it.each([{ memory_ids: ['M'] }, { query: 'boat' }])('只读查询只允许一轮 %j，第二次关闭工具', async args => {
    const f = await fixture();
    f.caller.mockResolvedValueOnce(toolCall(args)).mockResolvedValueOnce(json({ directive: directive() }));
    expect((await f.run()).ok).toBe(true);
    expect(f.caller).toHaveBeenCalledTimes(2);
    const final: DirectorLlmRequest = f.caller.mock.calls[1][0];
    expect(final.tools).toBeUndefined();
    expect(final.tool_choice).toBe('none');
    expect(final.messages.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'tool' });
    expect((await f.snapshot()).runtime.last_trace!.used_lookup).toBe(true);
    f.caller.mockResolvedValue(toolCall(args));
    expect((await f.run()).ok).toBe(false);
    expect(f.caller).toHaveBeenCalledTimes(4);
    expect(f.writes).toHaveBeenCalledTimes(1);
  });

  it('三次失败暂停十分钟，到期恢复且只成功消耗一次备注，平静对账降温', async () => {
    const f = await fixture();
    await f.note();
    f.config.calm_mode = true;
    f.caller.mockResolvedValue(json({ verification: null }));
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    try {
      for (let i = 0; i < 4; i++) await f.run();
      expect((await f.snapshot()).runtime.circuit_breaker).toMatchObject({ failures: 3, auto_paused: true });
      clock.mockReturnValue(999 + CIRCUIT_BREAKER_COOLDOWN_MS);
      await f.run();
      expect(f.caller).toHaveBeenCalledTimes(3);
      expect(f.caller.mock.calls[0][0].temperature).toBe(0.2);
      f.caller.mockResolvedValueOnce(json({}));
      clock.mockReturnValue(1000 + CIRCUIT_BREAKER_COOLDOWN_MS);
      expect((await f.run()).ok).toBe(true);
      expect((await f.snapshot()).runtime).toMatchObject({
        player_note: { remaining_rounds: 1 }, circuit_breaker: { failures: 0, auto_paused: false },
      });
    } finally {
      clock.mockRestore();
    }
  });
});

function backstage(ledger = populated(), config = settings) {
  return buildDirectorMessages({ ledger, settings: config, snapshot: publicSnapshot,
    reminders: [], mandatoryMemories: [], recentChronicles: [], recalledMemories: [], currentFloorText: '',
    playerNote: '', needBookOutline: false, allowLookupTool: false })[0].content!;
}

async function storeLedger(f: Awaited<ReturnType<typeof fixture>>, state = populated()) {
  await f.repo.saveDirectorLedger({ rev_id: 'r1', chat_id: chatId, state, schema_version: 1, updated_at: 1 });
  f.writes.mockClear();
}

describe('表演、节奏和章法', () => {
  it('正文只给最紧迫的窗口内公开锚点，拒绝、绕开和提前解决都可以结清', () => {
    const state = populated();
    state.scene_count = 5;
    state.chapter!.contract.obligations.push(
      { ...obligation('early'), window: { min_scene: 6, max_scene: 7 } },
      { ...obligation('late'), window: { min_scene: 1, max_scene: 4 } },
      { ...obligation('now'), dimension: '伏笔', target_id: 1, window: { min_scene: 5, max_scene: 5 } });
    const prompt = renderDirectorMainPrompt(state, settings, runtime(), true);
    expect(prompt).toContain('承接玩家最新行动，用人物反应和可观察细节自然呈现；已发生的只写余波，场外的只写合理获知过程。绝不代写玩家行动、决定、心理或台词，不播报导演术语。');
    expect(prompt).toContain('public-1');
    expect(prompt).not.toContain('public duty');
    expect(backstage(state)).toContain('主动拒绝、绕开或提前解决');
    const settled = applyDirectorPatch(state, { verification: verification(),
      obligation_verifications: [{ id: 'a', fulfilled: true, evidence: [ref()] }] }, opts);
    expect(settled.directive).toBeNull();
    expect(settled.chapter!.contract.obligations[0].status).toBe('已达成');
    expect(buildDirectorReminders(settled).cooldowns['rival:a']).toBeUndefined();
  });

  it('四档不混用催促、代价或反扑规则', () => {
    const l = populated();
    l.scene_count = 10;
    l.quiet_scenes = 5;
    l.costless_win_streak = 4;
    const light = { ...settings, tier: 1 as const };
    const gentle = backstage(l, light);
    expect(gentle).toContain('纯粹快乐、持续低张力');
    expect(gentle).not.toContain('最多两次');
    expect(backstage(l)).toContain('温暖慢热');
    expect(backstage(l)).toContain('不主动安排死亡');
    expect(backstage(l, { ...settings, tier: 3 })).toContain('受挫、冲突收束或伏笔兑现后，允许 1–2 场');
    expect(backstage(l, { ...settings, tier: 4 })).toContain('微光');
    expect(Object.keys(buildDirectorReminders(l, light).cooldowns)).toEqual(['hook:1']);
    expect(buildDirectorReminders(l, { tier: 4 }).cooldowns.wins).toBe(10);
    const next = applyDirectorPatch(l, { verification: verification('act', false),
      conflicts: { upsert: [{ id: 'a', pushback_count: 1, intensity: 8, stage: '升级' }] } },
    { ...opts, settings: light });
    expect(next).toMatchObject({ retry_count: 0, directive: null, costless_win_streak: 0 });
    expect(next.conflicts[0]).toMatchObject({ intensity: 2, stage: '铺垫', pushback_count: 0 });
    l.conflicts[0].pushback_count = 2;
    expect(canPushRival(l.conflicts[0], l, 2)).toBe(false);
    expect(canPushRival(l.conflicts[0], l, 3)).toBe(true);
    expect(applyDirectorPatch(l, { conflicts: { upsert: [{ id: 'a', pushback_count: 3 }] } }, opts)
      .conflicts[0].pushback_count).toBe(2);
  });

  it('保留上章中点，开章有生活幕，收势超两场或到第四十场会提醒', () => {
    const state = populated();
    state.chapter!.midpoint = { kind: '假失败', content: 'x', passed: true };
    const end = settleChapterEnd(state, new Set());
    expect(end.last_midpoint_kind).toBe('假失败');
    const system = backstage(end);
    for (const text of ['3–5 幕', '生活幕', '假失败', '真实发生后才填 passed=true', '收势只收拢已有线索',
      '换人、换场合或换形式才记新回响，每章同线最多 3 次', '兑现必须改变人物判断或行动', '不可挽回', '永久挡住低阶杂兵',
      '同级或高阶对手、制度、信用、资源或核心关系']) expect(system).toContain(text);
    const { contract, number, start_scene, progress, ...opening } = chapter();
    end.last_midpoint_kind = '';
    const next = applyDirectorPatch(end, { chapter: { ...opening, progress: '铺垫' } }, opts);
    expect(next.last_midpoint_kind).toBe('假失败');
    expect(next.archived_chapters).toHaveLength(1);
    const close = (played: number) => buildDirectorReminders({ ...state, scene_count: played }).cooldowns['close:1'];
    expect(close(16)).toBeUndefined();
    expect(close(17)).toBe(17);
    state.chapter!.planned_scenes = 42;
    expect(close(40)).toBe(40);
  });

  it('十种风味各有可选支点，终局允许成功并在画面上停住', () => {
    const flavors = DirectorGenreSchema.options.filter(genre => genre !== '不限').map(genre =>
      backstage(empty(), { ...settings, genre }).split('\n').find(row => row.startsWith(genre + '（核心风味｜可选支点）')));
    expect(flavors.every(Boolean)).toBe(true);
    expect(new Set(flavors).size).toBe(10);
    expect(FINALE_STEPS).toEqual(['召集', '检验方案', '回应结果', '落定选择', '落幕']);
    const state = { ...populated(), finale_step: 3 };
    expect(backstage(state)).toContain('准备充分的方案允许干净利落地成功');
    expect(renderDirectorMainPrompt(state, settings, runtime(), true)).toContain('回应结果');
    state.finale_step = 5;
    expect(renderDirectorMainPrompt(state, settings, runtime(), true)).toContain('停在具体动作或画面上，不留新钩子');
  });

  it('继承章约和建议，但不重播旧幕，红线模式与熔断状态一致', async () => {
    const f = await fixture();
    const state = populated();
    state.scene_count = 5;
    await storeLedger(f, state);
    f.config.red_lines = ['boundary'];
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toContain('manual');
    await f.repo.saveRevision(revision('r2', 2, 'r1'));
    f.caller.mockResolvedValueOnce(json({ reply: 'ok', summary: 'new idea' }));
    await f.engine.sendDiscussion(chatId, 'next');
    await f.engine.confirmProposal(chatId);
    const text = await f.engine.getActiveMainPrompt(chatId, 'r2');
    for (const item of ['theme', 'original', '蓄势', 'public duty a', 'boundary', 'new idea']) expect(text).toContain(item);
    for (const item of ['event', 'manual', 'public fact', 'warning']) expect(text).not.toContain(item);
    await f.run();
    expect((await f.snapshot()).ledger!.directive).toBeNull();
    const rt = runtime();
    state.directive = null;
    expect(computeOnStage(state, f.config, rt, true).kind).toBe('只红线');
    expect(renderDirectorMainPrompt(state, f.config, rt, true)).toBe('红线 · boundary');
    state.directive = directive();
    rt.circuit_breaker.auto_paused = true;
    expect(computeOnStage(state, f.config, rt, true).kind).toBe('只红线');
    expect(renderDirectorMainPrompt(state, f.config, rt, true)).toBe('红线 · boundary');
    expect(computeOnStage(state, settings, rt, true).kind).toBe('跳过');
    expect(renderDirectorMainPrompt(state, settings, rt, true)).toBe('');
  });
});

describe('证据、公开边界与合并', () => {
  it('按公开记忆集合盖章，本楼独有引文在下一楼仍有效，伪造、失效或错指纹不行', async () => {
    const f = await fixture();
    await f.repo.upsertMemories([{ ...memory('hidden'), visibility: 'secret' }]);
    const floorRef = { ...ref(), quote: 'floor only' };
    const secret = { ...ref('hidden'), is_public: true };
    const fake = { ...ref('fake'), is_public: true };
    f.caller.mockResolvedValueOnce(json({ foreshadows: { upsert: [{ ...hook(), planting_evidence: [floorRef, secret, fake] }] } }));
    expect((await f.run()).ok).toBe(true);
    const citations = async () => (await f.snapshot()).ledger!.foreshadows[0].planting_evidence;
    expect((await citations()).map(r => [r.status, r.is_public])).toEqual([['已核', true], ['已核', false], ['待核', false]]);
    await f.repo.saveRevision(revision('r2', 2, 'r1'));
    f.caller.mockResolvedValueOnce(json({ costs: [{ scene: 2, content: '', evidence: [
      { ...floorRef, quote: 'fabrication' }, { ...floorRef, floor_content_hash: 'wrong' },
    ] }] }));
    expect((await f.run()).ok).toBe(true);
    expect((await citations())[0]).toMatchObject({ status: '已核', is_public: true });
    expect((await f.snapshot()).ledger!.costs[0].evidence.every(r => r.status === '待核' && !r.is_public)).toBe(true);
    await f.repo.upsertMemories([{ ...memory('M'), invalidated_rev_ids: ['r2'] }]);
    await f.run();
    expect((await citations())[0]).toMatchObject({ status: '待核', is_public: false });
  });

  it('同编号可改正引文，短线不能自证，清空真相也不能降低兑现条件', async () => {
    const f = await fixture();
    const row = hook();
    row.planting_evidence[0].quote = 'bad quote';
    f.caller.mockResolvedValueOnce(json({ foreshadows: { upsert: [row] } }));
    await f.run();
    expect((await f.snapshot()).ledger!.foreshadows[0].planting_evidence[0].status).toBe('待核');
    f.caller.mockResolvedValueOnce(json({ foreshadows: { upsert: [{ id: 1, planting_evidence: [ref()] }] } }));
    await f.run();
    expect((await f.snapshot()).ledger!.foreshadows[0].planting_evidence).toEqual([{ ...ref(), is_public: true }]);
    expect(evaluatePayoffGate({ ...hook(), private_truth: '' }, [ref()], 'r1')).toBe(false);
    const next = applyDirectorPatch(populated(), { foreshadows: { upsert: [{
      id: 1, private_truth: '', status: '已引爆', payoff_evidence: [ref('other')],
    }] } }, opts);
    expect(next.foreshadows[0]).toMatchObject({ private_truth: 'private-1', status: '潜伏' });
  });

  it('局部改动保留证据、裂痕、威慑和已揭晓状态，过滤秘密角色与已收档冲突', () => {
    const state = populated();
    state.arcs[0].entity_id = 'B';
    state.arcs[0].stage_evidence = [ref()];
    state.conflicts[0].stage_evidence = [ref()];
    state.conflicts[0].deterred_low_tier = true;
    state.book_outline!.truths[0].revealed = true;
    const patch = parseDirectorOutput(JSON.stringify({
      arcs: { upsert: [{ entity_id: 'B', stage: '裂缝' }, { ...state.arcs[0], entity_id: 'S', name: 'masked' }] },
      conflicts: { upsert: [{ id: 'a', stakes: 'test' }] },
      book_outline: { truths: [{ id: 'truth', revealed: false }] },
      obligations: { upsert: [{ ...obligation('S'), dimension: '命运', label: 'masked' }] },
    }));
    const next = applyDirectorPatch(state, patch, { ...opts, snapshot: publicSnapshot });
    expect(next.arcs).toEqual([{ ...state.arcs[0], stage: '裂缝' }]);
    const nested = applyDirectorPatch(next, { arcs: { upsert: [{ entity_id: 'B',
      betrayal_crack: { stage: '动摇' } }] } }, opts);
    expect(nested.arcs[0].betrayal_crack).toMatchObject({ trigger: 'trigger-secret', stage: '动摇' });
    expect(next.conflicts[0]).toEqual({ ...state.conflicts[0], stakes: 'test' });
    expect(next.book_outline!.truths[0].revealed).toBe(true);
    expect(next.chapter!.contract.obligations).toEqual([]);
    state.scene_count = 5;
    state.conflicts[0].next_move = 'low-tier-pressure';
    state.directive!.hard_requirements.push('copied low-tier-pressure');
    expect(renderDirectorMainPrompt(state, settings, runtime(), true)).not.toContain('low-tier-pressure');
    expect(renderDirectorMainPrompt(state, settings, runtime(), true)).not.toContain('public duty');
    state.conflicts[0].stage = '已收档';
    state.conflicts[0].deterred_low_tier = false;
    state.arcs[0].entity_id = 'S';
    state.archived_chapters = [chapter()];
    state.foreshadows[0].linked_entity_ids = ['S'];
    const rows = buildChapterContract(state, publicSnapshot, 10).obligations;
    expect(rows.some(o => ['S', 'a', 1].includes(o.target_id))).toBe(false);
  });

  it('伏笔和冲突的单独提醒也须等待窗口，改章调或原样保存不覆盖自定窗口', () => {
    const state = populated();
    state.chapter!.contract.obligations.push({ ...obligation('hook'), dimension: '伏笔', target_id: 1 });
    expect(buildDirectorReminders(state).reminders).toEqual([]);
    state.scene_count = 4;
    expect(buildDirectorReminders(state).cooldowns).toMatchObject({ 'hook:1': 4, 'rival:a': 4 });
    const edited = (planned_scenes: number) => cmdEditContract(state, settings, runtime(),
      { tone: 'soft', planned_scenes }).ledger!.chapter!.contract.obligations[0].window;
    expect(edited(15)).toEqual({ min_scene: 4, max_scene: 12 });
    expect(edited(18)).toEqual(computeObligationWindow(0, 18));
  });

  it('终局和死亡同轮时先等玩家选择，只有公开活跃人物可接手', async () => {
    const state = { ...populated(), finale_step: 5 };
    const verified = { ...verification(), evidence: [ref('end', 2)] };
    const pending = applyDirectorPatch(state, { finale_step: 5, verification: verified,
      protagonist_death: { entity_id: 'PLAYER', confirmed: true, evidence: verified.evidence } }, opts);
    expect(pending).toMatchObject({ ended: false, pending_death: true });
    advanceFinale(pending, 5, verified);
    expect(pending.ended).toBe(false);
    advanceFinale(state, 5, { ...verified, evidence: [{ ...ref(), status: '待核' }] });
    expect(state.ended).toBe(false);
    pending.ended = true;
    expect(cmdChooseDeathOption(pending, settings, runtime(), { choice: '世界观内复活' }).ledger)
      .toMatchObject({ ended: false, pending_death: false });
    const f = await fixture();
    const successorCandidates = WorldSnapshotSchema.parse({ entities: [...publicSnapshot.entities,
      { entity_id: 'inactive', kind: 'npc', status: 'unintroduced', name: 'A' },
      { entity_id: 'place', kind: 'region', name: 'Pier' }] });
    await f.repo.saveRevision({ ...revision(), snapshot: successorCandidates });
    await storeLedger(f, pending);
    const transfer = (successorId: string) => f.engine.runCommand(chatId, { type: 'resolve-death', choice: '视角转移', successorId });
    expect((await transfer('S')).ok).toBe(false);
    expect((await transfer('unknown')).ok).toBe(false);
    expect((await transfer('inactive')).ok).toBe(false);
    expect((await transfer('place')).ok).toBe(false);
    expect((await transfer('B')).ok).toBe(true);
    expect((await f.snapshot()).ledger).toMatchObject({ ended: false, pending_death: false, successor_entity_id: 'B' });
  });

  it('思考块中的空对象不能吞掉答案，引号内的标记按原文保留', () => {
    const data = { pending_evidence_ids: ['<think>literal</think>'] };
    expect(parseDirectorOutput('<think>{}</think>\n<thought>{"fake":1}</thought>' + JSON.stringify(data))).toEqual(data);
  });
});

describe('正文与初月共享公开边界', () => {
  it('正文、两类共创输入和返回值都阻断秘密原文，地点、接续、档位和原话照常保留', async () => {
    const f = await fixture();
    f.config.spoiler_hide_secrets = false;
    const snapshot = WorldSnapshotSchema.parse({
      ...publicSnapshot, continuation_points: ['归还油纸伞', 'secret-alias'],
      entities: [publicSnapshot.entities[0], { ...publicSnapshot.entities[1], aliases: ['secret-alias'] },
        { entity_id: 'port', kind: 'region', name: '青石码头' }],
      rumors: [{ rumor_id: 'rum', core_fact: 'hidden-fact', mutated_text: 'unheard-rumor', earliest_reveal_day: 8 }],
    });
    await f.repo.saveRevision({ ...revision(), player_region_id: 'port', snapshot });
    const state = populated();
    const privateText = ['secret-alias', 'unheard-rumor', 'hidden-fact', 'hidden-plan', 'private-1',
      'candidate-secret', 'outline-secret', 'exposure-secret', 'trigger-secret', 'pending-secret'];
    state.foreshadows[0].echo_evidence = [{ ...ref(), status: '待核', summary: 'pending-secret' }];
    state.foreshadows[0].public_hook = 'copied hidden-fact';
    state.chapter!.theme = 'copied secret-alias';
    state.chapter!.tone = 'copied outline-secret';
    state.directive!.hard_requirements = privateText.map(s => 'copied ' + s);
    state.directive!.avoid_list = ['unheard-rumor'];
    state.directive!.must_happen!.content = 'candidate-secret';
    state.directive!.deterrence_note = 'exposure-secret';
    await storeLedger(f, state);
    const main = await f.engine.getActiveMainPrompt(chatId, 'r1');
    expect(main).toContain('public fact');
    f.caller.mockResolvedValueOnce(json({ reply: '可以慢慢聊', summary: 'copied trigger-secret' }));
    expect((await f.engine.sendDiscussion(chatId, '下一幕呢')).ok).toBe(true);
    expect((await f.snapshot()).runtime.pending_proposal).toBeNull();
    f.caller.mockImplementationOnce(async req => {
      const { categories } = JSON.parse(req.messages[1].content!);
      return json({ candidates: categories.map((category: string, i: number) => ({
        category, title: '试探', suggestion: i === 0 ? 'hidden-fact' : '先问他', public_reason: i === 1 ? 'secret-alias' : '旧约',
      })) });
    });
    expect((await f.engine.generateInspirations(chatId)).ok).toBe(true);
    const result = (await f.snapshot()).runtime;
    expect(result.inspiration_candidates).toHaveLength(1);
    for (const [req] of f.caller.mock.calls) {
      const text = JSON.stringify(req.messages);
      for (const item of ['青石码头', '待接续', '归还油纸伞', 'Meet at dawn.']) expect(text).toContain(item);
      expect(JSON.parse(req.messages[1].content!).tier).toBe(2);
      for (const secret of privateText) expect(main + text + JSON.stringify(result)).not.toContain(secret);
    }
    expect(f.caller.mock.calls[1][0].messages[0].content).toContain('一个意料之外却合情合理的可能');
    f.caller.mockResolvedValueOnce(json({ reply: 'copied private-1', summary: '' }));
    expect((await f.engine.sendDiscussion(chatId, '再想想')).ok).toBe(false);
    expect(JSON.stringify((await f.snapshot()).runtime)).not.toContain('private-1');
  });

  it('没有世界版本也可以讨论、采纳、换灵感和只下发红线，不创建账本', async () => {
    const f = await fixture(true, 0);
    const chat = (await f.repo.getChat(chatId))!;
    await f.repo.saveChat({ ...chat, head_rev_id: null });
    f.config.red_lines = ['不代写'];
    expect(await f.engine.getActiveMainPrompt(chatId, null)).toBe('红线 · 不代写');
    f.caller.mockResolvedValueOnce(json({ reply: '雨天如何？', summary: '从雨夜开始' }));
    expect((await f.engine.sendDiscussion(chatId, '慢热')).ok).toBe(true);
    expect((await f.engine.confirmProposal(chatId)).ok).toBe(true);
    expect(await f.engine.getActiveMainPrompt(chatId, null)).toContain('从雨夜开始');
    f.caller.mockImplementation(inspirationCaller);
    expect((await f.engine.generateInspirations(chatId, 2)).ok).toBe(true);
    const ideas = (await f.snapshot()).runtime.inspiration_candidates;
    expect((await f.engine.swapInspiration(chatId, ideas[0].id)).ok).toBe(true);
    expect((await f.engine.adoptInspiration(chatId, ideas[1].id)).ok).toBe(true);
    expect(await f.engine.getActiveMainPrompt(chatId, null)).toContain('ask Bob');
    for (const [req] of f.caller.mock.calls) {
      expect(req.messages[0].content).toContain('氛围与开场');
      expect(req.temperature).toBe(0);
    }
    expect(f.open).not.toHaveBeenCalled();
    expect(f.writes).not.toHaveBeenCalled();
  });
});

describe('编排提交与交付', () => {
  it('保存时再检查版本和开关，拒写不消耗备注、暂缓轮次或发布指导，同楼重跑只扣一次', async () => {
    const f = await fixture();
    await f.note();
    await f.engine.snoozeInspirations(chatId, 3);
    f.guidance.mockClear();
    f.writes.mockResolvedValueOnce(false);
    expect((await f.run()).ok).toBe(false);
    expect(f.writes.mock.calls[0][1]).toEqual({ expectedHeadRevId: 'r1', requireDirectorEnabled: true });
    expect(f.guidance).not.toHaveBeenCalled();
    const note = async () => (await f.snapshot()).runtime.player_note;
    expect(await note()).toMatchObject({ remaining_rounds: 2, snooze_rounds: 3 });
    expect((await f.snapshot()).runtime.last_trace).toBeUndefined();
    expect((await f.run()).ok).toBe(true);
    expect((await f.run()).ok).toBe(true);
    expect(await note()).toMatchObject({ remaining_rounds: 1, snooze_rounds: 2 });
    await f.repo.saveRevision(revision('r2', 2, 'r1'));
    await f.run();
    expect(await note()).toMatchObject({ text: '', remaining_rounds: 0, snooze_rounds: 1 });
  });

  it.each(['external', 'host', 'edited'] as const)('过期楼层 %s 的迟到成功和失败都不记账、不熔断', async reason => {
    for (const reject of [true, false]) {
      const f = await fixture();
      const gate = promiseGate();
      f.caller.mockReturnValueOnce(gate.promise);
      const pending = f.run();
      await vi.waitFor(() => expect(f.caller).toHaveBeenCalledOnce());
      if (reason === 'external') f.engine.notifyExternalReplacement(chatId);
      if (reason === 'host') f.engine.notifyHostActivity(chatId);
      if (reason === 'edited') f.floor.mockReturnValue({ floor: 1, swipe_id: 0, floor_content_hash: 'different', text: '' });
      if (reject) gate.reject(new Error('HTTP 500'));
      else gate.resolve(json({ directive: directive() }));
      expect((await pending).ok).toBe(false);
      expect(f.writes).not.toHaveBeenCalled();
      expect(f.guidance).not.toHaveBeenCalled();
      expect((await f.snapshot()).runtime.circuit_breaker.failures).toBe(0);
    }
  });

  it('过期编辑和空版本预期均不得覆盖新版本', async () => {
    const f = await fixture();
    await storeLedger(f);
    for (const expectedRevId of ['other', null]) {
      expect((await f.engine.runCommand(chatId, { type: 'skip-directive' }, { expectedRevId })).ok).toBe(false);
    }
    expect(f.writes).not.toHaveBeenCalled();
    expect((await f.engine.runCommand(chatId, { type: 'skip-directive' }, { expectedRevId: 'r1' })).ok).toBe(true);
  });

  it('未完成引导或未到接管轮次时只暂停自动编排，手动、红线和一次性建议可用', async () => {
    const f = await fixture();
    f.config.onboarded = false;
    f.config.red_lines = ['boundary'];
    f.round();
    await vi.waitFor(async () => expect((await f.snapshot()).busy).toBe(false));
    expect(f.caller).not.toHaveBeenCalled();
    f.config.onboarded = true;
    f.config.takeover_rounds = 2;
    f.round();
    await vi.waitFor(async () => expect((await f.snapshot()).busy).toBe(false));
    expect(f.caller).not.toHaveBeenCalled();
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toBe('红线 · boundary');
    f.caller.mockResolvedValueOnce(json({ reply: 'ok', summary: 'guide' }));
    await f.engine.sendDiscussion(chatId, 'next');
    await f.engine.confirmProposal(chatId);
    expect(await f.engine.getActiveMainPrompt(chatId, 'r1')).toContain('guide');
    expect((await f.run()).ok).toBe(true);
    await f.repo.saveRevision(revision('r2', 2, 'r1'));
    f.round('r2', 2);
    await vi.waitFor(() => expect(f.guidance).toHaveBeenCalledWith(chatId, 'r2'));
    expect(f.writes).toHaveBeenCalledTimes(2);
  });

  it.each([{ auto_orchestrate: false }, { onboarded: false }, { interval_rounds: 2 }, { takeover_rounds: 2 }])(
    '同一版本的自动编排不满足条件 %j 时，不中断手动编排', async config => {
      const f = await fixture();
      Object.assign(f.config, config);
      const gate = promiseGate();
      f.caller.mockReturnValueOnce(gate.promise);
      const manual = f.run();
      await vi.waitFor(() => expect(f.caller).toHaveBeenCalledTimes(1));
      f.round();
      await new Promise(resolve => setTimeout(resolve, 0));
      expect(f.caller.mock.calls[0][0].signal?.aborted).toBe(false);
      expect((await f.snapshot()).busy).toBe(true);
      gate.resolve(json({ directive: directive('manual') }));
      expect((await manual).ok).toBe(true);
      expect(f.caller).toHaveBeenCalledTimes(1);
      expect(f.writes).toHaveBeenCalledTimes(1);
      expect((await f.snapshot()).ledger?.directive?.directive_id).toBe('manual');
    });

  it.each([new Error('HTTP 400: rejected'), { code: 'unsupported_tools' }, { status: 400 }, new Error('断流')])(
    '无结构化工具拒绝分类时不重发 %j', async error => {
      const f = await fixture();
      f.caller.mockRejectedValueOnce(error);
      expect((await f.run()).ok).toBe(false);
      expect(f.caller).toHaveBeenCalledTimes(1);
      expect(f.writes).not.toHaveBeenCalled();
    });

  it('明确拒绝工具时只重试一次，不带工具和工具说明，保留显式温度', async () => {
    const error = { kind: 'tool_unsupported' };
    const f = await fixture(true, 0);
    f.caller.mockRejectedValueOnce(error).mockResolvedValueOnce(json({ directive: directive() }));
    expect((await f.run()).ok).toBe(true);
    expect(f.caller).toHaveBeenCalledTimes(2);
    const [first, plain] = f.caller.mock.calls.map(call => call[0]);
    expect(first.tools).toHaveLength(1);
    expect(first.temperature).toBe(0);
    expect(plain.temperature).toBe(0);
    expect(plain.tools).toBeUndefined();
    expect(plain.tool_choice).toBeUndefined();
    expect(plain.messages[0].content).not.toContain('lookup_evidence');
    expect((await f.snapshot()).runtime.circuit_breaker.failures).toBe(0);
    f.caller.mockRejectedValue(error);
    expect((await f.run()).ok).toBe(false);
    expect(f.caller).toHaveBeenCalledTimes(4);
    expect((await f.snapshot()).runtime.circuit_breaker.failures).toBe(1);
    f.caller.mockRejectedValue(new Error('HTTP 503: unavailable'));
    await f.run();
    expect(f.caller).toHaveBeenCalledTimes(5);
  });

  it('未送达不消耗，中途换建议让新建议留到下一版本，旧回执不可复用', async () => {
    const f = await fixture();
    const adopt = async (summary: string) => {
      f.caller.mockResolvedValueOnce(json({ reply: 'yes', summary }));
      await f.engine.sendDiscussion(chatId, 'please');
      await f.engine.confirmProposal(chatId);
      return (await f.snapshot()).runtime.adopted_oneshot_guide!.id;
    };
    const old = await adopt('first');
    await f.engine.getActiveMainPrompt(chatId, 'r1');
    expect(f.engine.markOneShotDelivered(chatId, old, 'stale')).toBe(false);
    f.events.emit('recall:updated', { chatId, revId: 'r1', at: 1, mode: 'fallback_local', degradeReasons: ['failed'],
      chronicleIndexCount: 0, fixedIds: [], recalledMemories: [] });
    await f.engine.consumeOneShotAfterMainGen(chatId, 'r1');
    await f.engine.consumeOneShotAfterMainGen(chatId, old);
    expect((await f.snapshot()).runtime.adopted_oneshot_guide?.id).toBe(old);
    expect(f.engine.markOneShotDelivered(chatId, old, 'r1')).toBe(true);
    const second = await adopt('second');
    await f.engine.consumeOneShotAfterMainGen(chatId, old);
    await f.repo.saveRevision(revision('r2', 2, 'r1'));
    expect(await f.engine.getActiveMainPrompt(chatId, 'r2')).toContain('second');
    expect((await f.snapshot()).runtime.adopted_oneshot_guide?.adopted_at_rev_id).toBe('r2');
    expect(f.engine.markOneShotDelivered(chatId, second, 'r2')).toBe(true);
    await f.engine.consumeOneShotAfterMainGen(chatId, old);
    expect((await f.snapshot()).runtime.adopted_oneshot_guide?.id).toBe(second);
    await f.engine.consumeOneShotAfterMainGen(chatId, second);
    expect((await f.snapshot()).runtime.adopted_oneshot_guide).toBeNull();
  });
});

it('导演源码没有自然语言正则、词表匹配或硬切片，且各文件在预算内', () => {
  const limits: Record<string, number> = {
    'evidence.ts': 350, 'rules.ts': 650, 'commands.ts': 450, 'prompts.ts': 550, 'co-create.ts': 380, 'engine.ts': 550,
  };
  expect(readdirSync('src/director').sort()).toEqual(Object.keys(limits).sort());
  for (const [name, limit] of Object.entries(limits)) {
    const source = readFileSync('src/director/' + name, 'utf8');
    expect(source.trimEnd().split('\n').length).toBeLessThanOrEqual(limit);
    expect(source).not.toMatch(/new RegExp|\.match(?:All)?\(|\.test\(|\.slice\(0,|\.toLowerCase\(|\.toUpperCase\(/);
    const tree = ts.createSourceFile(name, source, ts.ScriptTarget.Latest);
    const check = (node: ts.Node) => {
      if (ts.isRegularExpressionLiteral(node)) throw new Error(name + ' 不允许正则判断');
      ts.forEachChild(node, check);
    };
    check(tree);
  }
});
