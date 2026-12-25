import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  Stage1OutputSchema,
  WorldDeltaSchema,
  createEmptySnapshot,
  hashText,
  type EntityRecord,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';
import {
  applyStage1Output,
  applyWorldDelta,
  classifySimulationLod,
} from '@/rules/world-rules';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { WorldEngine } from '@/engine/pipeline';
import { projectWorldbookEntries } from '@/projection/worldbook';

function mkNpc(
  id: string,
  name: string,
  opts?: { floor?: number; simTier?: EntityRecord['sim_tier']; status?: EntityRecord['status'] },
): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: `${name}身份`,
    locked_fields: [],
    status: opts?.status ?? 'active',
    ...(opts?.simTier ? { sim_tier: opts.simTier } : {}),
    last_mentioned_floor: opts?.floor ?? 0,
    last_mentioned_day: 1,
    state: {
      location_region_id: null,
      location_detail: '',
      doing: '',
      mood_state: '',
      next_intent: '',
      core_changed_at_time: '',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
  };
}

function mkChronicle(chatId: string, revId: string, order: number, summary: string, extra?: Partial<MemoryRecord>): MemoryRecord {
  return {
    memory_id: `chr_${order}`,
    chat_id: chatId,
    kind: 'chronicle',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    location: '校园',
    summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: `第 ${order} 楼正面剧情纪要`,
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: order,
    created_rev_id: revId,
    invalidated_rev_id: null,
    content_hash: hashText(summary),
    story_time: `第${order}天`,
    story_day: order,
    created_at: order,
    ...extra,
  };
}

describe('正面剧情纪要（250 索引）、非对称关系网、知情传播链、LOD 与进度时钟', () => {
  it('正面剧情纪要保留完整原话台词，<=250 全量注入目录，>250 按混合召回精选 250 条再按序排好', async () => {
    const repo = new MemoryWorldRepository();
    const chatId = 'c_chr';
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    await engine.ensureChat(chatId, '测试聊');
    const rev: Revision = {
      rev_id: 'rev_head',
      chat_id: chatId,
      floor: 300,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第300天',
      story_day: 300,
      story_order: 300,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 300,
      snapshot: createEmptySnapshot(),
    };
    await repo.saveRevision(rev, true);

    // 1) <=250 条场景：5 条纪要全部进目录，且回溯详情包含原话台词
    const five = [
      mkChronicle(chatId, 'rev_head', 1, '开学英语课被点名', {
        key_dialogue: '“别编故事，我要听真事。”',
        full_text: '哈里斯先生把保温杯重重顿在讲台上。',
      }),
      mkChronicle(chatId, 'rev_head', 2, '午休在食堂偶遇拉拉队长'),
      mkChronicle(chatId, 'rev_head', 3, '放学后在储物柜发现匿名纸条', { open_hooks: ['匿名纸条'] }),
    ];
    await repo.upsertMemories(five);
    const ctxSmall = await engine.prepareMainAiContext(chatId, '匿名纸条 英语课', { indexLimit: 250 });
    expect(ctxSmall.chronicleIndex.map((m) => m.memory_id)).toEqual(['chr_1', 'chr_2', 'chr_3']);

    const entries = projectWorldbookEntries(rev, {
      chronicleIndex: ctxSmall.chronicleIndex,
      recalledMemories: [five[0]],
    });
    const idxEntry = entries.find((e) => e.role === 'chronicle_index');
    const memEntry = entries.find((e) => e.role === 'memory');
    expect(idxEntry?.content).toContain('开学英语课被点名');
    expect(idxEntry?.content).toContain('储物柜发现匿名纸条');
    expect(memEntry?.content).toContain('重要原话：「“别编故事，我要听真事。”」');

    // 2) >250 条场景：写入 260 条纪要，测试最近 50 条固定保底（chr_211..chr_260）+ 早年高相关精选（chr_50）
    const bulk: MemoryRecord[] = [];
    for (let i = 4; i <= 260; i++) {
      bulk.push(
        mkChronicle(
          chatId,
          'rev_head',
          i,
          i === 50 ? '体育馆地下室查明匿名纸条幕后黑手' : `校园日常记录第 ${i} 段平淡琐事`,
          i === 50 ? { open_hooks: ['匿名纸条'], salience: 'milestone' } : undefined,
        ),
      );
    }
    await repo.upsertMemories(bulk);

    const ctxLarge = await engine.prepareMainAiContext(chatId, '匿名纸条 体育馆地下室', {
      indexLimit: 250,
    });
    expect(ctxLarge.chronicleIndex.length).toBeLessThanOrEqual(250);
    // 早年高相关纪要 chr_50 被召回精选
    expect(ctxLarge.chronicleIndex.some((m) => m.memory_id === 'chr_50')).toBe(true);
    // 最近 50 条（chr_211..chr_260）全部保底在目录中
    expect(ctxLarge.chronicleIndex.some((m) => m.memory_id === 'chr_211')).toBe(true);
    expect(ctxLarge.chronicleIndex.some((m) => m.memory_id === 'chr_260')).toBe(true);
    // 详情回溯跳过最新 1 条（chr_260），固定保底倒数第 2~3 条（chr_258, chr_259）
    expect(ctxLarge.recalledMemories.some((m) => m.memory_id === 'chr_258')).toBe(true);
    expect(ctxLarge.recalledMemories.some((m) => m.memory_id === 'chr_259')).toBe(true);
    // 严格按剧情序升序输出
    for (let i = 1; i < ctxLarge.chronicleIndex.length; i++) {
      expect(ctxLarge.chronicleIndex[i].reveal_order).toBeGreaterThanOrEqual(
        ctxLarge.chronicleIndex[i - 1].reveal_order,
      );
    }
  });

  it('冷启动抽取初始关系网 + 非对称 NPC↔NPC/组织边与具名心结印记 + 人物明细投影', () => {
    const boot = mergeBootstrapOutputs([
      {
        world_baseline_fragment: '美高社团体系',
        regions: [{ name: '李高中', identity_anchor: '公立高中' }],
        factions: [{ name: '逆者拉拉队', identity_anchor: '校园女生派系' }],
        npcs: [
          { name: '凯特琳', identity_anchor: '拉拉队长', appeared_in_opening: true },
          { name: '艾米', identity_anchor: '副队长', appeared_in_opening: true },
        ],
        initial_relations: [
          { from_name: '凯特琳', to_name: '逆者拉拉队', relation_type: '首领', summary: '绝对核心' },
          { from_name: '艾米', to_name: '凯特琳', relation_type: '表面顺从', summary: '暗中嫉妒', bidirectional: false },
        ],
        initial_threads: [],
        initial_metrics: [],
        initial_rumors: [],
      },
    ]);

    expect(boot.snapshot.relations).toHaveLength(2);
    const kId = boot.snapshot.entities.find((e) => e.name === '凯特琳')!.entity_id;
    const aId = boot.snapshot.entities.find((e) => e.name === '艾米')!.entity_id;
    // 验证非对称性：有 艾米→凯特琳，但没有 凯特琳→艾米
    expect(boot.snapshot.relations.some((r) => r.from_id === aId && r.to_id === kId)).toBe(true);
    expect(boot.snapshot.relations.some((r) => r.from_id === kId && r.to_id === aId)).toBe(false);

    // Stage 1 写入具名心结印记与正面纪要
    const s1 = Stage1OutputSchema.parse({
      story_time: '第2天',
      player_location: '李高中 / 走廊',
      presence_map: [{ name: '凯特琳', mode: 'on_scene' }, { name: '艾米', mode: 'on_scene' }],
      chronicle_entry: {
        location: '走廊',
        summary: '走廊对峙中主角替凯特琳解了围',
        key_dialogue: '“这次算我欠你的。”',
        focal_names: ['凯特琳'],
      },
      social_relation_ops: [
        {
          from_name: '凯特琳',
          to_name: '主角',
          trust_delta: 8,
          add_modifier: { label: '走廊替我解围', polarity: 'positive', intensity: '中', ttl_days: 30 },
        },
        {
          from_name: '幽灵人物',
          to_name: '凯特琳',
          summary: '应被拦截',
        },
      ],
    });
    const applied = applyStage1Output(boot.snapshot, s1, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });

    const kToPlayer = applied.snapshot.relations.find((r) => r.from_id === kId && r.to_id === 'PLAYER');
    expect(kToPlayer?.modifiers[0]?.label).toBe('走廊替我解围');
    expect(applied.notes.some((n) => n.includes('关系拦截'))).toBe(true);
    expect(applied.memories.some((m) => m.kind === 'chronicle' && m.key_dialogue === '“这次算我欠你的。”')).toBe(
      true,
    );

    // 人物明细投影自动带出人际关系与未解心结印记
    const wb = projectWorldbookEntries({
      rev_id: 'r2',
      chat_id: 'c1',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天',
      story_day: 2,
      story_order: 2,
      floor_content_hash: 'h2',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 2,
      snapshot: applied.snapshot,
    });
    const kDetail = wb.find((e) => e.id === `detail:${kId}`)?.content ?? '';
    expect(kDetail).toContain('逆者拉拉队(首领)');
    expect(kDetail).toContain('走廊替我解围');
  });

  it('知情传播链支持如实转述扩 owner_ids 与走样传话派生 fallible 记忆', () => {
    const snap = createEmptySnapshot();
    const a = mkNpc('npc_a', '林婉');
    const b = mkNpc('npc_b', '周珩');
    const c = mkNpc('npc_c', '陈默');
    snap.entities.push(a, b, c);

    const origin: MemoryRecord = {
      memory_id: 'mem_src',
      chat_id: 'c1',
      kind: 'episodic',
      owner_ids: ['npc_a'],
      entity_ids: ['npc_a'],
      focal_entity_ids: ['npc_a'],
      concepts: ['账本'],
      open_hooks: [],
      summary: '林婉在储藏室发现了缺页的旧账本',
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: '亲眼目击',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: 1,
      created_rev_id: 'r1',
      invalidated_rev_id: null,
      content_hash: hashText('林婉在储藏室发现了缺页的旧账本'),
      story_time: '第1天',
      story_day: 1,
      created_at: 1,
    };

    const delta = WorldDeltaSchema.parse({
      narrative_note: '- 林婉 → 告知周珩账本缺页；周珩传话给陈默时添油加醋',
      knowledge_propagations: [
        { memory_hint: '缺页的旧账本', from_name: '林婉', to_name: '周珩', medium: '密信' },
        {
          memory_hint: '缺页的旧账本',
          from_name: '周珩',
          to_name: '陈默',
          medium: '酒馆闲聊',
          distorted_summary: '听说有人烧毁了全部账本准备卷款跑路',
        },
      ],
    });

    const res = applyWorldDelta(snap, delta, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
      existingMemories: [origin],
    });

    // 不可变传播原则：绝不原地篡改 r1 原记忆 mem_src（保障删楼/重 roll 零污染），而是派生 r2 新记忆并支持同轮多跳
    expect(res.memories.find((m) => m.memory_id === 'mem_src')).toBeUndefined();
    const relayedToB = res.memories.find(
      (m) => !m.is_fallible && m.truth_ref_id === 'mem_src' && m.owner_ids.includes('npc_b'),
    );
    expect(relayedToB).toBeDefined();
    expect(relayedToB?.created_rev_id).toBe('r2');
    expect(relayedToB?.propagation_path).toHaveLength(1);

    const distorted = res.memories.find((m) => m.is_fallible && m.truth_ref_id === 'mem_src');
    expect(distorted?.owner_ids).toEqual(['npc_c']);
    expect(distorted?.propagation_path).toHaveLength(2);
    expect(distorted?.summary).toContain('烧毁了全部账本');
  });

  it('三层 LOD 分层调度（Tier 1 ≤6 人）与进度时钟推进至满格自动 converging', () => {
    const snap = createEmptySnapshot();
    const ids: string[] = [];
    for (let i = 1; i <= 9; i++) {
      const npc = mkNpc(`npc_${i}`, `角色${i}`, { floor: i <= 7 ? 10 : 1 });
      snap.entities.push(npc);
      ids.push(npc.entity_id);
    }
    snap.entities.push(mkNpc('npc_pending', '未登场', { status: 'unintroduced' }));

    const lod = classifySimulationLod(snap, 10, ids, 6);
    expect(lod.focusNpcIds).toHaveLength(6);
    expect(lod.peripheralNpcIds).toHaveLength(3);

    // 进度时钟建档 + 推进到满格自动转 converging
    const d1 = WorldDeltaSchema.parse({
      narrative_note: '- 暗线推进',
      thread_ops: [
        {
          op: 'add',
          kind: 'world_plot',
          owner_id: 'npc_1',
          title: '校委会突击检查',
          content: '教务处筹备突击搜查储物柜',
          clock_steps: 4,
          clock_delta: 2,
        },
      ],
    });
    const r1 = applyWorldDelta(snap, d1, {
      chatId: 'c1',
      revId: 'r1',
      floor: 1,
      storyTime: '第1天',
      storyDay: 1,
      storyOrder: 1,
      stanceEnabled: true,
    });
    expect(r1.snapshot.threads[0].clock_progress).toBe(2);
    expect(r1.snapshot.threads[0].status).toBe('active');

    const d2 = WorldDeltaSchema.parse({
      narrative_note: '- 暗线满格',
      thread_ops: [{ op: 'update', thread_id: 'T1', clock_delta: 2 }],
    });
    const r2 = applyWorldDelta(r1.snapshot, d2, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });
    expect(r2.snapshot.threads[0].clock_progress).toBe(4);
    expect(r2.snapshot.threads[0].status).toBe('converging');
    expect(r2.notes.some((n) => n.includes('时钟满格'))).toBe(true);
  });
});
