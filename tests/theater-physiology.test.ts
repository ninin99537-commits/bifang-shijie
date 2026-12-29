import { describe, expect, it } from 'vitest';
import { applyPhysiologyEvents } from '@/rules/physiology-rules';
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
      observed_fields: ['afterglow_note'],
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
  };
}

describe('生理监测与防剧透投影', () => {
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
});
