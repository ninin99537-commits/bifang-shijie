import { describe, expect, it } from 'vitest';
import { runIsolatedBackstageScene } from '@/engine/theater';
import { applyPhysiologyEvents } from '@/rules/physiology-rules';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { buildStage2Tools } from '@/engine/prompts';
import {
  createEmptySnapshot,
  hashText,
  type EntityRecord,
  type MemoryRecord,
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
      core_changed_at_time: '第1天',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
  };
}

describe('隔离双人小剧场与生理监测防剧透', () => {
  it('参与者 A 的上下文严格不包含 B 的私有记忆；工具仅在开关开启时下发', async () => {
    expect(buildStage2Tools({ theaterEnabled: false }).some((t) => t.function.name === 'run_backstage_scene')).toBe(false);
    expect(buildStage2Tools({ theaterEnabled: true }).some((t) => t.function.name === 'run_backstage_scene')).toBe(true);

    const a = mkNpc('npc_a', '林薇');
    const b = mkNpc('npc_b', '沈言');
    const mems: MemoryRecord[] = [
      {
        memory_id: 'ma',
        chat_id: 'c1',
        kind: 'episodic',
        owner_ids: ['npc_a'],
        entity_ids: ['npc_a'],
        focal_entity_ids: ['npc_a'],
        concepts: [],
        open_hooks: [],
        summary: 'LINWEI_SECRET_ONLY_99',
        propagation_path: [],
        source_type: 'witnessed',
        source_detail: '私密',
        salience: 'high',
        pinned: false,
        locked: false,
        reveal_order: 1,
        created_rev_id: 'r1',
        invalidated_rev_id: null,
        content_hash: hashText('a'),
        story_time: '第1天',
        story_day: 1,
        created_at: 1,
      },
      {
        memory_id: 'mb',
        chat_id: 'c1',
        kind: 'episodic',
        owner_ids: ['npc_b'],
        entity_ids: ['npc_b'],
        focal_entity_ids: ['npc_b'],
        concepts: [],
        open_hooks: [],
        summary: 'SHENYAN_SECRET_ONLY_88',
        propagation_path: [],
        source_type: 'witnessed',
        source_detail: '私密',
        salience: 'high',
        pinned: false,
        locked: false,
        reveal_order: 1,
        created_rev_id: 'r1',
        invalidated_rev_id: null,
        content_hash: hashText('b'),
        story_time: '第1天',
        story_day: 1,
        created_at: 2,
      },
    ];

    const seenByActor: Record<string, string> = {};
    const res = await runIsolatedBackstageScene(
      async (req) => {
        const sys = req.messages[0].content ?? '';
        const body = JSON.stringify(req.messages);
        if (sys.includes('你是「林薇」')) seenByActor.a = body;
        if (sys.includes('你是「沈言」')) seenByActor.b = body;
        return {
          content: JSON.stringify({ text: '试探了一句。', private_reflection: '他似乎在隐瞒什么。' }),
          tool_calls: [],
          usage: { prompt: 100, completion: 30, cached: 0 },
        };
      },
      {
        chatId: 'c1',
        revId: 'r1',
        storyTime: '第2天',
        storyDay: 2,
        storyOrder: 2,
        location: '医馆后院',
        premise: '核对旧账',
        kind: 'backstage_theater',
        participants: [a, b],
        allMemories: mems,
        rounds: 2,
      },
    );

    expect(seenByActor.a).toContain('LINWEI_SECRET_ONLY_99');
    expect(seenByActor.a).not.toContain('SHENYAN_SECRET_ONLY_88');
    expect(seenByActor.b).toContain('SHENYAN_SECRET_ONLY_88');
    expect(seenByActor.b).not.toContain('LINWEI_SECRET_ONLY_99');
    expect(res.scene.turns?.length).toBe(4);
    expect(res.memories.every((m) => m.is_fallible === true)).toBe(true);
  });

  it('生理监测按代码掷骰受孕、缺防护跳过告警、未确认孕期不泄密给世界书', () => {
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
    expect(npc.physiology?.warnings.length).toBe(1);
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
