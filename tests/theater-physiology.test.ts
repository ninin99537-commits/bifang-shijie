import { describe, expect, it } from 'vitest';
import { applyManualPhysiologyPatch, applyPhysiologyEvents } from '@/rules/physiology-rules';
import { applyManualEntityPatch } from '@/engine/manual-ops';
import { projectWorldbookEntries } from '@/projection/worldbook';
import {
  createEmptySnapshot,
  type EntityRecord,
  type Revision,
} from '@/storage/schema';

function mkNpc(id: string, name: string): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: `${name}的身份`,
    speech_habit: '简短冷静',
    locked_fields: [],
    status: 'active',
    last_mentioned_floor: 1,
    last_mentioned_day: 1,
    state: {
      location_region_id: null,
      location_detail: '医馆',
      doing: '静坐',
      mood_state: '平静',
      next_intent: '打探',
      afterglow_note: '神色明显消瘦',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
  };
}

describe('生理监测与防剧透投影', () => {
  it('无日期时手填孕周，首次获知日期保留孕周，七天后正常递增', () => {
    const npc = mkNpc('n', '甲');
    npc.physiology = applyManualPhysiologyPatch(undefined, { mode: 'pregnant', weeks: 12 }, null);
    applyPhysiologyEvents([npc], [], 20000);
    expect(npc.physiology).toMatchObject({ conception_day: 19916, pregnancy_week: 12, conception_unanchored: false });
    applyPhysiologyEvents([npc], [], 20007);
    expect(npc.physiology?.pregnancy_week).toBe(13);
  });
  it('生理监测按代码掷骰受孕、未知防护跳过判定、未确认孕期不泄密给世界书', () => {
    const npc = mkNpc('npc_1', '苏璃');
    const warnNotes = applyPhysiologyEvents(
      [npc],
      [
        { entity_name: '苏璃', kind: 'init', cycle_day: 14, count: 1, evidence: '设定' },
        { entity_name: '苏璃', kind: 'intercourse', protection: '未知神奇草药', count: 1, evidence: '' },
      ],
      10,
      () => 0.0,
    );
    expect(npc.physiology?.conception_day).toBeUndefined();
    expect(warnNotes.length).toBe(0);

    // 无防护 + 必中 rng -> 受孕但本人未知
    applyPhysiologyEvents(
      [npc],
      [{ entity_name: '苏璃', kind: 'intercourse', protection: '无', count: 2, evidence: '正文' }],
      10,
      () => 0.01,
    );
    expect(npc.physiology?.conception_day).toBe(10);
    expect(npc.physiology?.awareness).toBe('未知');

    // 世界书防剧透：awareness !== '已确认' 时不透出孕0周；同时满足阔别阈值应出 reunion 条目
    const snap = createEmptySnapshot();
    snap.entities.push(npc);
    const rev: Revision = {
      rev_id: 'r20',
      chat_id: 'c1',
      floor: 20,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第20天',
      story_day: 20,
      story_order: 20,
      floor_content_hash: 'abc',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 20,
      snapshot: snap,
    };
    const wbHidden = projectWorldbookEntries(rev, { physiologyEnabled: true });
    expect(wbHidden.map((e) => e.content).join('\n')).not.toContain('孕0周');
    expect(wbHidden.some((e) => e.role === 'reunion')).toBe(true);

    // 确认后允许投影
    npc.physiology!.awareness = '已确认';
    const wbShown = projectWorldbookEntries(rev, { physiologyEnabled: true });
    expect(wbShown.map((e) => e.content).join('\n')).toContain('生理：孕0周');
  });

  it('手动设定排卵期/怀孕/哺乳期并与大时间跳跃无缝衔接（6周疑似、分娩、18个月自动断奶与清空）', () => {
    const npc = mkNpc('npc_2', '林晚');
    const snap = createEmptySnapshot();
    snap.entities.push(npc);
    const rev: Revision = {
      rev_id: 'r100',
      chat_id: 'c_phys',
      floor: 10,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第100天',
      story_day: 100,
      story_order: 10,
      floor_content_hash: 'h1',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 100,
      snapshot: snap,
    };

    // 1. 手动设为排卵期
    const rOv = applyManualEntityPatch(rev, 'npc_2', { manual_physiology: { mode: 'ovulation' } });
    expect(rOv.snapshot.entities[0].physiology?.phase).toBe('排卵期');
    expect(rOv.snapshot.entities[0].physiology?.cycle_day).toBe(14);

    // 2. 手动设为孕0周（本人未知），大时间跳跃 +42 天后自动升为孕6周且知晓转疑似
    const rPreg = applyManualEntityPatch(rOv, 'npc_2', {
      manual_physiology: { mode: 'pregnant', weeks: 0, awareness: '未知' },
    });
    expect(rPreg.snapshot.entities[0].physiology?.conception_day).toBe(100);
    expect(rPreg.snapshot.entities[0].physiology?.phase).toBe('孕0周');
    const jumped = structuredClone(rPreg.snapshot.entities);
    applyPhysiologyEvents(jumped, [], 142);
    expect(jumped[0].physiology?.phase).toBe('孕6周');
    expect(jumped[0].physiology?.awareness).toBe('疑似');

    // 3. 分娩转哺乳期，再手动设哺乳17个月并大时间跳跃 +35 天自动断奶恢复周期
    applyPhysiologyEvents(jumped, [{ entity_name: '林晚', kind: 'birth', count: 1, evidence: '顺利生产' }], 370);
    expect(jumped[0].physiology?.phase).toBe('哺乳期0月');
    const rLac = applyManualEntityPatch(
      { ...rev, story_day: 400, snapshot: { ...snap, entities: jumped } },
      'npc_2',
      { manual_physiology: { mode: 'lactation', months: 17 } },
    );
    expect(rLac.snapshot.entities[0].physiology?.phase).toBe('哺乳期17月');
    const weaned = structuredClone(rLac.snapshot.entities);
    applyPhysiologyEvents(weaned, [], 435);
    expect(weaned[0].physiology?.lactation_month).toBeUndefined();
    expect(weaned[0].physiology?.phase).toBe('月经期');

    // 4. 清空记录彻底移除 physiology 字段
    const rCleared = applyManualEntityPatch(rLac, 'npc_2', { manual_physiology: { mode: 'clear' } });
    expect(rCleared.snapshot.entities[0].physiology).toBeUndefined();
  });

  it('同日封顶补差：先戴套未中、同日再无防护按差额补判，且每次未受孕均写明透明日志', () => {
    const npc = mkNpc('npc_3', '沈宁');
    npc.physiology = { applicable: true, cycle_length_days: 28, cycle_day: 14, phase: '排卵期', awareness: '未知', last_checked_day: 200 };

    // 1. 同日第一次戴套（1.5%）未中，记录明确日志
    const n1 = applyPhysiologyEvents(
      [npc],
      [{ entity_name: '沈宁', kind: 'intercourse', protection: '避孕套', count: 1, evidence: '' }],
      200,
      () => 0.5,
    );
    expect(npc.physiology.conception_day).toBeUndefined();
    expect(n1.join('\n')).toContain('未受孕（排卵期·避孕套，概率 1.5%）');

    // 2. 同日第二次无防护，总概率升至 ~30.15%，补判概率 ~29.1%，rng=0.2 命中受孕
    const n2 = applyPhysiologyEvents(
      [npc],
      [{ entity_name: '沈宁', kind: 'intercourse', protection: '无', count: 1, evidence: '' }],
      200,
      () => 0.2,
    );
    expect(npc.physiology.conception_day).toBe(200);
    expect(npc.physiology.awareness).toBe('未知');
    expect(n2.join('\n')).toContain('触发受孕（本人未知，排卵期·无·同日补判');
  });

  it('72小时阶梯式事后紧急避孕药：次日90%可阻断、失败仍保持未知、超72小时无效', () => {
    const npcA = mkNpc('npc_pill_a', '许清');
    npcA.physiology = {
      applicable: true, cycle_length_days: 28, cycle_day: 1, conception_day: 100,
      pregnancy_week: 0, phase: '孕0周', awareness: '未知', last_checked_day: 100,
    };
    // 1. 次日（1天内，90%阻断率），rng=0.5 阻断成功撤回受孕并回归黄体期
    const okNotes = applyPhysiologyEvents(
      [npcA],
      [{ entity_name: '许清', kind: 'emergency_pill', count: 1, evidence: '次日清晨服下紧急避孕药' }],
      101,
      () => 0.5,
    );
    expect(npcA.physiology.conception_day).toBeNull();
    expect(npcA.physiology.phase).toBe('排卵期');
    expect(okNotes.join('\n')).toContain('阻断成功');

    // 2. 第2天（85%阻断率），rng=0.9 阻断失败仍怀着且本人未知
    const npcB = mkNpc('npc_pill_b', '周禾');
    npcB.physiology = {
      applicable: true, cycle_length_days: 28, cycle_day: 1, conception_day: 100,
      pregnancy_week: 0, phase: '孕0周', awareness: '未知', last_checked_day: 100,
    };
    const failNotes = applyPhysiologyEvents(
      [npcB],
      [{ entity_name: '周禾', kind: 'emergency_pill', count: 1, evidence: '两天后买药服下' }],
      102,
      () => 0.9,
    );
    expect(npcB.physiology.conception_day).toBe(100);
    expect(npcB.physiology.awareness).toBe('未知');
    expect(failNotes.join('\n')).toContain('阻断失败');

    // 3. 第4天（超72小时），即使 rng=0.0 也无效
    const lateNotes = applyPhysiologyEvents(
      [npcB],
      [{ entity_name: '周禾', kind: 'emergency_pill', count: 1, evidence: '四天后才吃药' }],
      104,
      () => 0.0,
    );
    expect(npcB.physiology.conception_day).toBe(100);
    expect(lateNotes.join('\n')).toContain('已超72小时窗口期');
  });
});
