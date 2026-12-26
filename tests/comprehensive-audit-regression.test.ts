import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EntityRecordSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  evaluateRumorPropagation,
  hashText,
  resolveRegionChain,
  utcDateToEpochDay,
  type EntityRecord,
  type MemoryRecord,
  type RelationEdge,
  type Revision,
} from '@/storage/schema';
import { WorldEventBus } from '@/storage/events';
import {
  MemoryWorldRepository,
  normalizeRevision,
  resolveRollbackOnEdit,
} from '@/storage/repository';
import {
  checkRemoteSyncUpdate,
  syncChatPull,
  syncChatPush,
  type SyncTransport,
} from '@/storage/sync';
import {
  applyKnowledgePropagations,
  applyStage1Output,
  applyWorldDelta,
  parseStoryDay,
  reconcileIncomingMemories,
} from '@/rules/world-rules';
import { applyRomanceEvents, applySocialRelationOps } from '@/rules/relation-rules';
import { applyPhysiologyEvents } from '@/rules/physiology-rules';
import { expandEntitiesWithDisclosures, searchMemoriesL1 } from '@/memory/retrieval';
import { searchMemoriesHybrid } from '@/memory/hybrid-retriever';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { createWorldReadAPI } from '@/director-bridge/api';
import {
  createOpenAiCaller,
  extractJsonObject,
  extractTokenUsage,
  formatMessagesForModel,
  type LlmCaller,
} from '@/engine/llm-client';
import { WorldEngine } from '@/engine/pipeline';
import {
  applyWorldInjection,
  loadGlobalSettings,
  subscribeHostEvents,
} from '@/host/st-host';

function mkNpc(id: string, name: string, extra?: Partial<EntityRecord>): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: `${name}的身份`,
    locked_fields: [],
    status: 'active',
    last_mentioned_floor: 1,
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
    ...extra,
  };
}

function mkMem(id: string, revId: string, summary: string, extra?: Partial<MemoryRecord>): MemoryRecord {
  return {
    memory_id: id,
    chat_id: 'c_reg',
    kind: 'episodic',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: '现场',
    visibility: 'public',
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: 1,
    created_rev_id: revId,
    invalidated_rev_id: null,
    content_hash: hashText(summary),
    story_time: '第1天',
    story_day: 1,
    created_at: 100,
    ...extra,
  };
}

describe('全维度深度审计回归测试集', () => {
  it('P0-1: styles.css 复选框选择器不覆写 .ew-switch 且无未定义 CSS 变量', () => {
    const entryPath = resolve(__dirname, '../src/ui/styles.css');
    const entryDir = resolve(__dirname, '../src/ui');
    const entryCss = readFileSync(entryPath, 'utf8');
    const importedCss = [...entryCss.matchAll(/@import\s+['"](.+?)['"]\s*;/g)]
      .map((m) => readFileSync(resolve(entryDir, m[1]), 'utf8'))
      .join('\n');
    const css = `${entryCss}\n${importedCss}`;
    const checkboxLines = css
      .split(/\r?\n/)
      .filter((l) => l.includes("input[type='checkbox']"));
    expect(checkboxLines.length).toBeGreaterThan(0);
    for (const line of checkboxLines) {
      expect(line).toContain(':not(.ew-switch)');
    }
    expect(css).not.toContain('var(--ew-ok');
    expect(css).not.toContain('var(--ew-r-sm');
    expect(css).not.toContain('var(--ew-danger)');
  });

  it('P0-2: 高信任角色越界后 crisis_strikes 绝不同轮归零，二次越界稳定升格 crisis', () => {
    const npc = mkNpc('n1', '林晚', { romance_mode: 'on' });
    const rels: RelationEdge[] = [
      {
        from_id: 'n1',
        to_id: 'PLAYER',
        summary: '恋人',
        affection_value: 82,
        affection_stage: '倾心',
        trust_value: 75,
        tags: [],
        modifiers: [],
        history_points: [],
      },
    ];
    applyRomanceEvents(
      rels,
      [npc],
      [{ entity_name: '林晚', axis: 'boundary', type: '强迫越界', strength: '中', evidence: '蓄意踩底线' }],
      { revId: 'r1', floor: 1, storyTime: '第1天', storyDay: 1 },
    );
    expect(rels[0].crisis_strikes).toBe(1);
    expect(rels[0].emotion_state).toBe('cold_war');

    applyRomanceEvents(
      rels,
      [npc],
      [{ entity_name: '林晚', axis: 'boundary', type: '强迫越界', strength: '中', evidence: '再次踩底线' }],
      { revId: 'r2', floor: 2, storyTime: '第2天', storyDay: 2 },
    );
    expect(rels[0].crisis_strikes).toBe(2);
    expect(rels[0].emotion_state).toBe('crisis');
  });

  it('P0-3: 知情传播不可变派生、无知者禁泄密、不复活刚失效旧记忆、告知主角自动升格 public', () => {
    const a = mkNpc('npc_a', '林婉');
    const b = mkNpc('npc_b', '周珩');
    const c = mkNpc('npc_c', '陈默');
    const secretMem = mkMem('m_sec', 'r1', '密室里藏着伪造印章', {
      owner_ids: ['npc_a'],
      entity_ids: ['npc_a'],
      visibility: 'secret',
    });
    const staleMem = mkMem('m_stale', 'r1', '明晚在南门接头', {
      owner_ids: ['npc_a'],
      entity_ids: ['npc_a'],
      visibility: 'secret',
    });

    const res = applyKnowledgePropagations(
      [secretMem, staleMem],
      [],
      [a, b, c],
      [
        // 无知者 b 试图传播 a 的秘密 → 必须拦截
        { memory_hint: '伪造印章', from_name: '周珩', to_name: '陈默', medium: '口头' },
        // 知情者 a 试图传播本轮刚标失效的 staleMem → 必须拦截不复活
        { memory_hint: '南门接头', from_name: '林婉', to_name: '周珩', medium: '密信' },
        // 知情者 a 如实告知主角 → 派生 visibility=public 且不改写 m_sec
        { memory_hint: '伪造印章', from_name: '林婉', to_name: '主角', medium: '当面坦白' },
      ],
      {
        chatId: 'c_reg',
        revId: 'r2',
        storyTime: '第2天',
        storyDay: 2,
        storyOrder: 2,
        invalidatedInRoundIds: new Set(['m_stale']),
      },
    );

    expect(res.mutatedOrAdded.some((m) => m.memory_id === 'm_sec')).toBe(false);
    expect(res.mutatedOrAdded.some((m) => m.memory_id === 'm_stale')).toBe(false);
    const toldPlayer = res.mutatedOrAdded.find((m) => m.truth_ref_id === 'm_sec');
    expect(toldPlayer).toBeDefined();
    expect(toldPlayer?.visibility).toBe('public');
    expect(toldPlayer?.created_rev_id).toBe('r2');
    expect(res.notes.filter((n) => n.includes('传播拦截')).length).toBe(2);
  });

  it('P0-4: 暂代名合并保留 merged_from_ids 供历史记忆召回、游玩新进度覆盖旧预载壳、同步物品/线索改名并拦截改名为主角', () => {
    const snap = createEmptySnapshot();
    const preloaded = mkNpc('npc_real', '沈青岚', {
      status: 'unintroduced',
      last_mentioned_floor: 0,
      last_mentioned_day: null,
    });
    const provisional = mkNpc('npc_prov', '黑衣刀客', {
      name_provisional: true,
      last_mentioned_floor: 5,
      last_mentioned_day: 3,
      state: {
        location_region_id: null,
        location_detail: '雨夜茶楼',
        doing: '擦拭长刀',
        mood_state: '警惕',
        next_intent: '查探密函',
        core_changed_at_time: '第3天',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    snap.entities.push(preloaded, provisional);
    snap.relations.push(
      {
        from_id: 'npc_real',
        to_id: 'PLAYER',
        summary: '预载默认',
        stance_value: 40,
        stance_stage: '路人',
        tags: [],
        modifiers: [],
        history_points: [],
      },
      {
        from_id: 'npc_prov',
        to_id: 'PLAYER',
        summary: '并肩退敌',
        stance_value: 74,
        stance_stage: '交好',
        last_interaction_day: 3,
        tags: [],
        modifiers: [],
        history_points: [
          { rev_id: 'r5', floor: 5, story_time: '第3天', axis: 'stance', value: 74, stage_label: '交好', reason: '救命' },
        ],
      },
    );
    snap.items.push({
      item_id: 'it1',
      name: '青铜令牌',
      aliases: [],
      owner: '黑衣刀客',
      location: '怀中',
      brief: '旧令牌',
    });
    snap.clues.push({
      clue_id: 'cl1',
      title: '刺客来历',
      kind: 'clue',
      visibility: 'public',
      question: '幕后指使是谁',
      related_names: ['黑衣刀客'],
      knowers: ['黑衣刀客'],
      misinformed: [],
      confirmed_facts: [],
      updated_floor: 5,
    });

    const out = Stage1OutputSchema.parse({
      story_time: '第3天 晚',
      player_location: '雨夜茶楼',
      entity_renames: [
        { from_name: '黑衣刀客', to_name: '沈青岚' },
        { from_name: '沈青岚', to_name: '陆远' }, // 试图改名为主角名 → 必须拦截
      ],
    });
    const applied = applyStage1Output(snap, out, {
      chatId: 'c_reg',
      revId: 'r6',
      floor: 6,
      storyTime: '第3天 晚',
      storyDay: 3,
      storyOrder: 6,
      stanceEnabled: true,
      playerName: '陆远',
    });

    const merged = applied.snapshot.entities.find((e) => e.entity_id === 'npc_real')!;
    expect(merged.name).toBe('沈青岚');
    expect(merged.status).toBe('active');
    expect(merged.merged_from_ids).toContain('npc_prov');
    expect(merged.state.doing).toBe('擦拭长刀');
    expect(applied.snapshot.items[0].owner).toBe('沈青岚');
    expect(applied.snapshot.clues[0].knowers).toEqual(['沈青岚']);
    const rel = applied.snapshot.relations.find((r) => r.from_id === 'npc_real' && r.to_id === 'PLAYER');
    expect(rel?.stance_value).toBe(74);
    expect(applied.notes.some((n) => n.includes('拦截将NPC改名为主角'))).toBe(true);

    // 历史记忆仍挂着旧实体 ID npc_prov，用真名「沈青岚」检索也能通过 merged_from_ids 精准命中
    const oldMem = mkMem('m_old_prov', 'r3', '在雨夜茶楼赠予了青铜令牌', {
      owner_ids: ['npc_prov'],
      entity_ids: ['npc_prov'],
    });
    const searchRes = searchMemoriesL1([oldMem], [], {
      query: '令牌',
      entity_ids: ['沈青岚'],
      strict_entity_scope: true,
      entities: applied.snapshot.entities,
      max_order: 6,
      ancestor_rev_ids: new Set(['r3', 'r6']),
    });
    expect(searchRes.hits.map((h) => h.memory.memory_id)).toEqual(['m_old_prov']);
  });

  it('P0-5: syncChatPull 拦截本地未同步分叉不静默覆盖，syncChatPush 写入不可变版本化分片', async () => {
    const files = new Map<string, unknown>();
    const transport: SyncTransport = {
      async readJson<T>(p: string) {
        const v = files.get(p);
        return v === undefined ? null : (structuredClone(v) as T);
      },
      async writeJson(p: string, d: unknown) {
        files.set(p, structuredClone(d));
      },
    };
    const mkRev = (id: string, floor: number, parent: string | null): Revision => ({
      rev_id: id,
      chat_id: 'c_sync',
      floor,
      swipe_id: 0,
      parent_rev_id: parent,
      story_time: `第${floor}天`,
      story_day: floor,
      story_order: floor,
      floor_content_hash: id,
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: floor * 10,
      snapshot: createEmptySnapshot(),
    });

    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();
    await repoA.saveChat(createDefaultChatMeta('c_sync'));
    await repoA.saveRevision(mkRev('r1', 1, null), true);
    await syncChatPush(repoA, transport, 'c_sync');

    await repoB.saveChat(createDefaultChatMeta('c_sync'));
    await syncChatPull(repoB, transport, 'c_sync');

    // A 推送 r2_a（生成带新 etag 的不可变分片，不覆盖 r1 分片）
    await repoA.saveRevision(mkRev('r2_a', 2, 'r1'), true);
    await syncChatPush(repoA, transport, 'c_sync');
    const headFiles = [...files.keys()].filter((k) => k.includes('head-snapshot_'));
    expect(headFiles.length).toBeGreaterThanOrEqual(2);

    // B 本地已推进到 r2_b，再拉取必须返回 conflict 且保留本地 r2_b
    await repoB.saveRevision(mkRev('r2_b', 2, 'r1'), true);
    const pullRes = await syncChatPull(repoB, transport, 'c_sync');
    expect(pullRes.status).toBe('conflict');
    expect((await repoB.getChat('c_sync'))?.head_rev_id).toBe('r2_b');
  });

  it('P1: 1925 年历史剧本相对天数准确换算 + 新建 growth 刻度不受虚拟 50 钳制 + 线索增量互斥与 Stage 2 禁删公开线索', () => {
    const snap = createEmptySnapshot();
    const npc = mkNpc('n1', '沈渊');
    snap.entities.push(npc);
    snap.clues.push({
      clue_id: 'clu_pub',
      title: '租界密电',
      kind: 'clue',
      visibility: 'public',
      question: '密电来自何处',
      related_names: [],
      knowers: ['沈渊'],
      misinformed: ['巡捕房', '主角'],
      confirmed_facts: [],
      updated_floor: 1,
    });
    const day1925 = parseStoryDay('1925-03-10');
    expect(day1925).toBe(utcDateToEpochDay(1925, 3, 10));
    expect(day1925!).toBeLessThan(0);

    // Stage 1 增量更新线索：主角新得知真相 → 合并进 knowers 且自动从 misinformed 移除
    const s1 = applyStage1Output(
      snap,
      Stage1OutputSchema.parse({
        story_time: '1925-03-10 下午',
        player_location: '上海租界',
        clue_ops: [{ op: 'upsert', clue_id: 'clu_pub', title: '租界密电', knowers: ['主角'] }],
      }),
      {
        chatId: 'c_reg',
        revId: 'r1',
        floor: 1,
        storyTime: '1925-03-10 下午',
        storyDay: day1925,
        storyOrder: 1,
        stanceEnabled: true,
      },
    );
    expect(s1.snapshot.clues[0].knowers).toEqual(['沈渊', '主角']);
    expect(s1.snapshot.clues[0].misinformed).toEqual(['巡捕房']);

    // Stage 2: 1925 年新建相对天数 due_day=3 应落为 day1925+3；新建 growth 刻度 value=10 不被抬到 42；禁止删公开线索
    const s2 = applyWorldDelta(
      s1.snapshot,
      WorldDeltaSchema.parse({
        narrative_note: '- 暗线推进',
        thread_ops: [
          { op: 'add', kind: 'world_plot', title: '码头封锁', content: '三日后封锁', due_day: 3 },
        ],
        metric_ops: [{ name: '商会声望', kind: 'growth', value: 10 }],
        clue_ops: [{ op: 'resolve', clue_id: 'clu_pub', title: '租界密电', resolution: '私自结案' }],
      }),
      {
        chatId: 'c_reg',
        revId: 'r2',
        floor: 2,
        storyTime: '1925-03-10 傍晚',
        storyDay: day1925,
        storyOrder: 2,
        stanceEnabled: true,
      },
    );
    expect(s2.snapshot.threads[0].due_day).toBe(day1925! + 3);
    expect(s2.snapshot.metrics[0].value).toBe(10);
    expect(s2.snapshot.clues).toHaveLength(1);
    expect(s2.notes.some((n) => n.includes('物理隔离拦截'))).toBe(true);
  });

  it('P1: 生理规则哺乳 6 个月后恢复周期推进（不卡死排卵期）、init 校正不偏、跳过 unintroduced', () => {
    const mom = mkNpc('n_mom', '林柔', {
      physiology: {
        applicable: true,
        cycle_length_days: 28,
        cycle_day: 14,
        conception_day: 10,
        pregnancy_week: 40,
        awareness: '已确认',
        last_checked_day: 290,
        warnings: [],
      },
    });
    const pending = mkNpc('n_un', '未登场', { status: 'unintroduced' });

    // 分娩重置 cycle_day=1；7 个月后（+210 天）进入哺乳期 >= 6 月并自然推进周期日而非卡在 14
    applyPhysiologyEvents(
      [mom, pending],
      [
        { entity_name: '林柔', kind: 'birth', count: 1, evidence: '分娩' },
        { entity_name: '未登场', kind: 'init', cycle_day: 14, count: 1, evidence: '' },
      ],
      290,
    );
    expect(mom.physiology?.cycle_day).toBe(1);
    expect(pending.physiology).toBeUndefined();

    applyPhysiologyEvents([mom], [], 500);
    expect(mom.physiology?.lactation_month).toBe(7);
    expect(mom.physiology?.cycle_day).not.toBe(14);

    // init 校正 cycle_day=3 同轮不被 delta 推偏
    applyPhysiologyEvents(
      [mom],
      [{ entity_name: '林柔', kind: 'init', cycle_day: 3, count: 1, evidence: '校正' }],
      510,
    );
    expect(mom.physiology?.cycle_day).toBe(3);
  });

  it('P1: 世界书防剧透 + director-bridge 同源传闻作用域 + L1/L2 实体隔离与相似度下限 + 编辑未建 Rev 楼层回滚', async () => {
    const snap = createEmptySnapshot();
    const regA: EntityRecord = {
      ...mkNpc('reg_a', '青州'),
      kind: 'region',
      appearance: '青砖白瓦临江',
      background: '百年商埠',
    };
    const regB: EntityRecord = { ...mkNpc('reg_b', '北境'), kind: 'region' };
    const secretFac: EntityRecord = { ...mkNpc('fac_sec', '暗影会'), kind: 'faction', visibility: 'secret' };
    const secretNpc = mkNpc('npc_sec', '幕后黑手', { visibility: 'secret' });
    const activeNpc = mkNpc('npc_a', '苏青');
    snap.entities.push(regA, regB, secretFac, secretNpc, activeNpc);
    snap.relations.push({
      from_id: 'npc_a',
      to_id: 'PLAYER',
      summary: '同事',
      stance_value: 60,
      stance_stage: '相熟',
      tags: [],
      modifiers: [],
      history_points: [],
    });
    snap.disclosure_edges.push({
      edge_id: 'd1',
      subject_id: 'npc_a',
      relation: '隶属真相',
      object_id: 'fac_sec',
      reveal_order: 1,
      locked: false,
    });
    snap.rumors.push({
      rumor_id: 'r_far_reg',
      status: 'ripe',
      core_fact: '北境限区消息',
      mutated_text: '北境城主颁布宵禁令',
      channels: ['reg_b'],
      earliest_reveal_day: 1,
      ttl_days: 7,
      visibility: 'public',
      origin_region_id: 'reg_b',
      created_day: 1,
      spread_scope: 'regional',
    });
    snap.threads.push({
      thread_id: 'T1',
      kind: 'world_plot',
      owner_id: null,
      counterparty_ids: [],
      location_region_id: null,
      title: '无地域暗线',
      content: '秘密行动',
      frozen: false,
      visibility: 'secret',
      status: 'active',
      due_day: null,
      external_sign: '远方星象异变',
      last_progress_time: '第2天',
      stagnant_rounds: 0,
    });

    const rev: Revision = {
      rev_id: 'rev_2',
      chat_id: 'c_reg',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天',
      story_day: 2,
      story_order: 2,
      floor_content_hash: 'h',
      player_region_id: 'reg_a',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 20,
      snapshot: snap,
    };

    const entries = projectWorldbookEntries(rev, { commSpeed: 'modern', stanceEnabled: false });
    const overview = entries.find((e) => e.id === 'overview')!.content;
    // 当前地区投影风貌与渊源；无地域暗线不进本地异象；现代模式仍尊重 regional 作用域；保密 NPC 不可见
    expect(overview).toContain('青砖白瓦临江');
    expect(overview).toContain('百年商埠');
    expect(overview).not.toContain('远方星象异变');
    expect(overview).not.toContain('北境城主颁布宵禁令');
    expect(overview).not.toContain('幕后黑手');
    // 隶属真相与 secret 组织名绝不泄漏到人物绿灯 keys；关闭 stance 不投影立场列
    const npcEntry = entries.find((e) => e.id === 'detail:npc_a')!;
    expect(npcEntry.keys).not.toContain('暗影会');
    expect(npcEntry.content).not.toContain('立场：相熟');

    // director-bridge 同源过滤 regional 传闻
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_reg');
    chat.comm_speed = 'modern';
    await repo.saveChat(chat);
    await repo.saveRevision(rev, true);
    const api = createWorldReadAPI(repo);
    expect(await api.getReachableRumors('c_reg')).toHaveLength(0);

    // 混合召回严格实体隔离 + L2 低相似度过滤
    const memA = mkMem('ma', 'rev_2', '苏青在茶馆听见暗号', { owner_ids: ['npc_a'], entity_ids: ['npc_a'] });
    const memOther = mkMem('mb', 'rev_2', '路人在码头卸载茶馆货物', {
      owner_ids: ['npc_other'],
      entity_ids: ['npc_other'],
      pinned: true,
    });
    const hybrid = await searchMemoriesHybrid({
      chatId: 'c_reg',
      repo,
      allMemories: [memA, memOther],
      disclosureEdges: [],
      request: {
        query: '茶馆',
        entity_ids: ['npc_a'],
        entities: snap.entities,
        max_order: 2,
        ancestor_rev_ids: new Set(['rev_2']),
      },
      config: {
        embedding: { baseUrl: 'https://mock', apiKey: 'k', model: 'm' },
      },
      fetchFn: (async (_url: unknown, init: RequestInit | undefined) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { input: string[] };
        // 返回几乎正交的低相似度向量（query=[1,0], doc=[0,1] -> sim=0 < 0.25）
        const vecs = body.input.map((t, idx) => ({
          index: idx,
          embedding: t === '茶馆' ? [1, 0] : [0, 1],
        }));
        return new Response(JSON.stringify({ data: vecs }), { status: 200 });
      }) as typeof fetch,
    });
    expect(hybrid.hits.map((h) => h.memory.memory_id)).toEqual(['ma']);

    // 编辑未建 Revision 的楼层（如 floor 4 用户消息），floor 5 必须回退到 floor 3
    const r3: Revision = { ...rev, rev_id: 'r3', floor: 3, parent_rev_id: null };
    const r5: Revision = { ...rev, rev_id: 'r5', floor: 5, parent_rev_id: 'r3' };
    const rb = resolveRollbackOnEdit([r3, r5], 'r5', 4, hashText('修改后的第4楼用户消息'));
    expect(rb.invalidated).toBe(true);
    expect(rb.target?.rev_id).toBe('r3');
  });

  it('P1/P2: Stage 2 节制 0 小时 + 文本非提交工具不吞空成功 + llm-client HTTP 200 error & 脱敏 + avatar_ref 协议守卫', async () => {
    // avatar_ref 拒绝外链，接受 data:image/*
    const parsedBad = EntityRecordSchema.parse({
      entity_id: 'n1',
      kind: 'npc',
      name: '甲',
      avatar_ref: 'https://evil.example/tracker.png',
    });
    expect(parsedBad.avatar_ref).toBeUndefined();
    const parsedGood = EntityRecordSchema.parse({
      entity_id: 'n1',
      kind: 'npc',
      name: '甲',
      avatar_ref: 'data:image/jpeg;base64,AAAA',
    });
    expect(parsedGood.avatar_ref).toBe('data:image/jpeg;base64,AAAA');

    // extractJsonObject 剥离 <thinking> 且取尾部最终对象
    const extracted = extractJsonObject(
      '<thinking>示例 {"wrong":1}</thinking>\n前言 {"hint":true}\n最终结果 {"narrative_note":"完成"}',
    );
    expect(extracted).toEqual({ narrative_note: '完成' });

    // llm-client 拦截 HTTP 200 { error } 并脱敏 API Key
    const caller = createOpenAiCaller(
      { baseUrl: 'https://mock.api', apiKey: 'sk-super-secret-key-999', model: 'gpt-test' },
      (async () =>
        new Response(
          JSON.stringify({ error: { message: 'invalid key sk-super-secret-key-999 rejected' } }),
          { status: 200 },
        )) as typeof fetch,
    );
    await expect(caller({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(
      /invalid key \*\*\* rejected/,
    );

    // Stage 2 time_span_hours === 0 自动跳过；中断回滚后同楼同文本不被 shouldAutoRun 误拦截
    const repo = new MemoryWorldRepository();
    const chat = createDefaultChatMeta('c_zero');
    await repo.saveChat(chat);
    let calls = 0;
    const engine = new WorldEngine({
      repo,
      llm: async () => {
        calls++;
        return {
          content: JSON.stringify({
            story_time: '第1天 10:00',
            time_span_hours: 0,
            player_location: '书房',
            new_entities: [{ name: '顾临', kind: 'npc', identity_anchor: '幕后人' }],
          }),
          tool_calls: [],
          usage: { prompt: 10, completion: 10, cached: 0 },
        };
      },
    });
    const res = await engine.runRound({
      chatId: 'c_zero',
      floor: 1,
      swipeId: 0,
      latestReply: '两人简单打了个照面，前后不到半分钟。',
    });
    expect(calls).toBe(1);
    expect(res.revision.stage2_status).toBe('skipped');
    expect(res.notes.some((n) => n.includes('跳过 Stage 2'))).toBe(true);
  });

  it('P1: st-host 迁移后清理旧明文密钥 + rebind 失败时中止 deleteWorldbook 防悬空绑定', async () => {
    const store = new Map<string, string>([
      ['elsewhere_world_llm_config_v1', JSON.stringify({ baseUrl: 'https://a', apiKey: 'secret', model: 'm' })],
      ['elsewhere_world_memory_config_v1', JSON.stringify({})],
    ]);
    const origLS = globalThis.localStorage;
    const origTH = (globalThis as Record<string, unknown>).TavernHelper;
    let deletedBook = false;
    let replacedCount = 0;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
    });
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: () => 'chat_wb_1',
      getCharWorldbookNames: () => ({ primary: null, additional: [] }),
      getGlobalWorldbookNames: () => [],
      getWorldbook: async () => [
        { uid: 1, name: '【彼方世界】总览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
      ],
      rebindChatWorldbook: async () => {
        throw new Error('rebind not supported');
      },
      deleteWorldbook: async () => {
        deletedBook = true;
        return true;
      },
      replaceWorldbook: async () => {
        replacedCount++;
      },
    };
    try {
      const migrated = loadGlobalSettings();
      expect(migrated.llm.model).toBe('m');
      expect(store.has('elsewhere_world_llm_config_v1')).toBe(false);
      expect(store.has('elsewhere_world_memory_config_v1')).toBe(false);

      await applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      });
      expect(deletedBook).toBe(false);
      expect(replacedCount).toBeGreaterThanOrEqual(1);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: origLS });
      (globalThis as Record<string, unknown>).TavernHelper = origTH;
    }
  });

  it('P0/P1 多维审计回归：宿主异步等待、backstage_clock 保留、跨聊导入拦截、同步恢复与只读事件视图', async () => {
    // 1. subscribeHostEvents 必须 return Promise 链，确保 SillyTavern 能 await onBeforeGenerate
    const listeners = new Map<string, (...args: unknown[]) => unknown>();
    const origST = (globalThis as Record<string, unknown>).SillyTavern;
    (globalThis as Record<string, unknown>).SillyTavern = {
      getContext: () => ({
        eventSource: {
          on: (ev: string, fn: (...args: unknown[]) => unknown) => listeners.set(ev, fn),
          removeListener: (ev: string) => listeners.delete(ev),
        },
        event_types: { GENERATION_AFTER_COMMANDS: 'GEN_AFTER' },
      }),
    };
    let finished = false;
    try {
      const dispose = subscribeHostEvents({
        onBeforeGenerate: async () => {
          await new Promise((r) => setTimeout(r, 15));
          finished = true;
        },
      });
      const handler = listeners.get('GEN_AFTER');
      expect(handler).toBeTypeOf('function');
      const ret = handler?.();
      expect(ret).toBeInstanceOf(Promise);
      await ret;
      expect(finished).toBe(true);
      dispose();
    } finally {
      (globalThis as Record<string, unknown>).SillyTavern = origST;
    }

    // 2. normalizeRevision 必须保留 backstage_clock，绝不跨轮归零
    const revWithClock: Revision = {
      rev_id: 'rev_clk',
      chat_id: 'c_clk',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第1天 10:00',
      story_day: 1,
      story_order: 2,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'skipped',
      created_at: 10,
      snapshot: {
        ...createEmptySnapshot(),
        backstage_clock: { pending_hours: 0.4, rhythm_hours: 1.5 },
      },
    };
    expect(normalizeRevision(revWithClock).snapshot.backstage_clock).toEqual({
      pending_hours: 0.4,
      rhythm_hours: 1.5,
    });

    // 3. importChatBundle 拒绝跨聊篡改与跨聊主键冲突
    const repo = new MemoryWorldRepository();
    await repo.saveChat(createDefaultChatMeta('chat_A'));
    await repo.saveRevision({ ...revWithClock, rev_id: 'rev_shared', chat_id: 'chat_A' }, true);
    await expect(
      repo.importChatBundle({
        version: 1,
        exported_at: Date.now(),
        chat: createDefaultChatMeta('chat_B'),
        revisions: [{ ...revWithClock, rev_id: 'rev_shared', chat_id: 'chat_B' }],
        memories: [],
        scenes: [],
      }),
    ).rejects.toThrow(/属于其他聊天/);
    await expect(
      repo.importChatBundle({
        version: 1,
        exported_at: Date.now(),
        chat: createDefaultChatMeta('chat_B'),
        revisions: [{ ...revWithClock, rev_id: 'rev_poison', chat_id: 'chat_A' }],
        memories: [],
        scenes: [],
      }),
    ).rejects.toThrow();

    // 4. resetChatData 清空 sync_cursor + force pull 可恢复 + 删除记忆同步对账 + checkRemoteSyncUpdate 检测同 head 变更
    const files = new Map<string, unknown>();
    const transport: SyncTransport = {
      async readJson<T>(p: string) {
        const v = files.get(p);
        return v === undefined ? null : (structuredClone(v) as T);
      },
      async writeJson(p: string, d: unknown) {
        files.set(p, structuredClone(d));
      },
    };
    const repoA = new MemoryWorldRepository();
    const repoB = new MemoryWorldRepository();
    await repoA.saveChat(createDefaultChatMeta('c_sync2'));
    await repoA.saveRevision({ ...revWithClock, rev_id: 'r1', chat_id: 'c_sync2' }, true);
    const mem1: MemoryRecord = {
      memory_id: 'm_del_test',
      chat_id: 'c_sync2',
      kind: 'episodic',
      owner_ids: [],
      entity_ids: [],
      focal_entity_ids: [],
      concepts: [],
      open_hooks: [],
      propagation_path: [],
      summary: '待删除记忆',
      source_type: 'witnessed',
      source_detail: '现场',
      visibility: 'public',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: 2,
      created_rev_id: 'r1',
      invalidated_rev_id: null,
      content_hash: hashText('待删除记忆'),
      story_time: '第1天',
      story_day: 1,
      created_at: 100,
    };
    await repoA.upsertMemories([mem1]);
    await syncChatPush(repoA, transport, 'c_sync2');
    await syncChatPull(repoB, transport, 'c_sync2');
    expect((await repoB.listMemories('c_sync2')).map((m) => m.memory_id)).toEqual(['m_del_test']);

    // 设备 A 删除记忆并在同 head 下再推 -> 设备 B checkRemoteSyncUpdate 必须报 hasUpdate=true 且拉取后同步删除
    await repoA.deleteMemory('c_sync2', 'm_del_test');
    await syncChatPush(repoA, transport, 'c_sync2');
    const probe = await checkRemoteSyncUpdate(repoB, transport, 'c_sync2');
    expect(probe.hasUpdate).toBe(true);
    await syncChatPull(repoB, transport, 'c_sync2');
    expect(await repoB.listMemories('c_sync2')).toHaveLength(0);

    // 清空本地后 sync_cursor 归零，可重新从云端拉回
    await repoB.resetChatData('c_sync2', 2);
    expect((await repoB.getChat('c_sync2'))?.sync_cursor.remote_manifest_etag).toBeUndefined();
    const restored = await syncChatPull(repoB, transport, 'c_sync2');
    expect(restored.status).toBe('synced');
    expect((await repoB.getChat('c_sync2'))?.head_rev_id).toBe('r1');

    // 5. WorldEventBus.readonlyView 不暴露 emit
    const bus = new WorldEventBus();
    const ro = bus.readonlyView() as unknown as Record<string, unknown>;
    expect(typeof ro.on).toBe('function');
    expect(ro.emit).toBeUndefined();
  });

  it('P0/P1 防剧透与核心规则回归：幕后关系保密、知情传播、chronicle 防失效、生理数学与实体/揭晓边边界', async () => {
    const steward = mkNpc('npc_steward', '管家');
    const mastermind = mkNpc('npc_boss', '黑手老祖', { visibility: 'secret' });
    const guild: EntityRecord = {
      ...mkNpc('fac_guild', '商会'),
      kind: 'faction',
      leader_name: '黑手老祖',
    };
    const snap = createEmptySnapshot();
    snap.entities.push(steward, mastermind, guild);
    snap.relations.push({
      from_id: steward.entity_id,
      to_id: guild.entity_id,
      relation_type: '生意往来',
      summary: '采购日常物资',
      tags: [],
      modifiers: [],
      history_points: [],
    });

    // 1. 幕后修改既有公开关系不覆写表面 relation_type/summary，且新建幕后关系标 secret；世界书同时隐藏秘密关系与秘密负责人
    applySocialRelationOps(
      snap.relations,
      snap.entities,
      [
        {
          from_name: '管家',
          to_name: '商会',
          relation_type: '暗中勾结',
          summary: '出卖府邸机密',
          bidirectional: false,
          add_modifier: { label: '密谋分赃', polarity: 'complex', intensity: '大' },
        },
      ],
      {
        revId: 'r1',
        floor: 2,
        storyTime: '第2天',
        storyDay: 2,
        isOffscreen: true,
        allowedOffscreenIds: new Set(['npc_steward']),
        factionTurnEnabled: true,
      },
    );
    expect(snap.relations[0].relation_type).toBe('生意往来');
    const wbEntries = projectWorldbookEntries(
      {
        rev_id: 'r1',
        chat_id: 'c_sec',
        floor: 2,
        swipe_id: 0,
        parent_rev_id: null,
        story_time: '第2天',
        story_day: 2,
        story_order: 2,
        floor_content_hash: 'h',
        player_region_id: null,
        stage1_ok: true,
        stage2_status: 'ok',
        created_at: 10,
        snapshot: snap,
      },
      { stanceEnabled: true },
    );
    const wbAll = wbEntries.map((e) => `${e.keys.join(',')} ${e.content}`).join('\n');
    expect(wbAll).not.toContain('暗中勾结');
    expect(wbAll).not.toContain('密谋分赃');
    expect(wbAll).not.toContain('黑手老祖');

    // 2. applyKnowledgePropagations：PLAYER 不得泄露他人 secret reflection，Stage 2 不得直接传信给 PLAYER
    const secretRef: MemoryRecord = {
      memory_id: 'm_ref_sec',
      chat_id: 'c_sec',
      kind: 'reflection',
      owner_ids: ['npc_steward'],
      entity_ids: ['npc_steward'],
      focal_entity_ids: ['npc_steward'],
      concepts: ['密室'],
      open_hooks: [],
      propagation_path: [],
      summary: '今晚三更去密室毁账本',
      source_type: 'inferred',
      source_detail: '反思',
      visibility: 'secret',
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: 2,
      created_rev_id: 'r1',
      invalidated_rev_id: null,
      content_hash: hashText('密室毁账本'),
      story_time: '第2天',
      story_day: 2,
      created_at: 10,
    };
    const p1 = applyKnowledgePropagations(
      [secretRef],
      [],
      snap.entities,
      [{ memory_hint: '密室毁账本', from_name: '主角', to_name: '商会', medium: '当面' }],
      { chatId: 'c_sec', revId: 'r2', storyTime: '第2天', storyDay: 2, storyOrder: 3 },
    );
    expect(p1.mutatedOrAdded).toHaveLength(0);
    const p2 = applyKnowledgePropagations(
      [secretRef],
      [],
      snap.entities,
      [{ memory_hint: '密室毁账本', from_name: '管家', to_name: '主角', medium: '密信' }],
      {
        chatId: 'c_sec',
        revId: 'r2',
        storyTime: '第2天',
        storyDay: 2,
        storyOrder: 3,
        enforceRemoteRelationGate: true,
      },
    );
    expect(p2.mutatedOrAdded).toHaveLength(0);

    // 3. reconcileIncomingMemories 禁止 secret 记忆或 supersedes_hint 失效正面 chronicle
    const pubChronicle: MemoryRecord = {
      ...secretRef,
      memory_id: 'm_chr_1',
      kind: 'chronicle',
      visibility: 'public',
      summary: '管家在学院门前辞行离开学院',
    };
    const rec = reconcileIncomingMemories(
      [pubChronicle],
      [
        {
          record: {
            ...secretRef,
            memory_id: 'm_sec_new',
            kind: 'episodic',
            visibility: 'secret',
            summary: '管家暗中折返学院地窖',
          },
          supersedesHint: '离开学院',
        },
      ],
      'r2',
    );
    expect(rec.toUpsert.find((m) => m.memory_id === 'm_chr_1')).toBeUndefined();

    // 4. 生理数学：无日历受孕首入公历不暴跳 42 周 + 单日哺乳不卡死在 0 + 男性不自动建档
    const female = mkNpc('npc_f', '苏晴', { gender: 'female' });
    const male = mkNpc('npc_m', '赵刚', { gender: 'male' });
    applyPhysiologyEvents(
      [female, male],
      [
        { entity_name: '苏晴', kind: 'init', cycle_day: 14, protection: '无', count: 1, evidence: '初始化' },
        { entity_name: '苏晴', kind: 'intercourse', protection: '无', count: 1, evidence: '亲密' },
        { entity_name: '赵刚', kind: 'intercourse', protection: '无', count: 1, evidence: '测试男性不初始化' },
      ],
      null,
      () => 0.01,
    );
    expect(male.physiology).toBeUndefined();
    expect(female.physiology?.conception_unanchored).toBe(true);
    const day2025 = utcDateToEpochDay(2025, 9, 1);
    applyPhysiologyEvents([female], [], day2025);
    applyPhysiologyEvents([female], [], day2025 + 1);
    expect(female.physiology?.pregnancy_week).toBe(0);
    expect(female.physiology?.awareness).toBe('未知');

    // 分娩后连续 60 次单日推进，哺乳月数正常走到 2.0 月（不再卡死在 0）
    applyPhysiologyEvents(
      [female],
      [{ entity_name: '苏晴', kind: 'birth', count: 1, evidence: '分娩' }],
      day2025 + 2,
    );
    for (let d = 1; d <= 60; d++) {
      applyPhysiologyEvents([female], [], day2025 + 2 + d);
    }
    expect(female.physiology?.lactation_month).toBe(2);

    // 5. 同名 region 不再吞掉同名 faction + expandEntitiesWithDisclosures 不经「隶属真相」串成员
    const s1 = applyStage1Output(
      createEmptySnapshot(),
      Stage1OutputSchema.parse({
        story_time: '第1天',
        player_location: '青云宗 / 大殿',
        new_entities: [{ name: '青云宗', kind: 'faction', identity_anchor: '名门正派' }],
      }),
      {
        chatId: 'c_kind',
        revId: 'r1',
        floor: 1,
        storyTime: '第1天',
        storyDay: 1,
        storyOrder: 1,
        stanceEnabled: true,
        physiologyEnabled: false,
      },
    );
    expect(s1.snapshot.entities.some((e) => e.kind === 'region' && e.name === '青云宗')).toBe(true);
    expect(s1.snapshot.entities.some((e) => e.kind === 'faction' && e.name === '青云宗')).toBe(true);

    const expanded = expandEntitiesWithDisclosures(
      ['npc_a'],
      [
        { edge_id: 'e1', subject_id: 'npc_a', relation: '隶属真相', object_id: 'fac_x', reveal_order: 1, locked: false },
        { edge_id: 'e2', subject_id: 'npc_b', relation: '隶属真相', object_id: 'fac_x', reveal_order: 1, locked: false },
      ],
      5,
    );
    expect(expanded.has('npc_b')).toBe(false);

    // 6. Stage 2 complete 保留 external_sign + 既有延迟边解锁触发 revealedEdges + 无日历 faction_turn_ran 落锚点
    const snap2 = createEmptySnapshot();
    snap2.entities.push(mkNpc('npc_a', '林薇'), mkNpc('npc_b', '影客'));
    snap2.threads.push({
      thread_id: 'T1',
      kind: 'world_plot',
      owner_id: null,
      counterparty_ids: [],
      location_region_id: null,
      title: '暗中窃符',
      content: '夜间潜入',
      frozen: false,
      visibility: 'secret',
      status: 'active',
      due_day: null,
      last_progress_time: '',
      stagnant_rounds: 0,
    });
    snap2.disclosure_edges.push({
      edge_id: 'd_delay',
      subject_id: 'npc_a',
      relation: '实为',
      object_id: 'npc_b',
      reveal_order: 999999,
      locked: false,
    });
    const dRes = applyWorldDelta(
      snap2,
      WorldDeltaSchema.parse({
        narrative_note: '1. 完成窃符',
        thread_ops: [{ op: 'complete', thread_id: 'T1', result: '已得手', external_sign: '窗棂留焦痕' }],
        disclosure_ops: [{ subject_id: 'npc_a', relation: '实为', object_id: 'npc_b', reveal_order: 3 }],
        faction_turn_ran: true,
      }),
      {
        chatId: 'c_d',
        revId: 'r3',
        floor: 3,
        storyTime: '午后',
        storyDay: null,
        storyOrder: 3,
        stanceEnabled: true,
        factionTurnEnabled: true,
        physiologyEnabled: false,
      },
    );
    expect(dRes.snapshot.threads[0].external_sign).toBe('窗棂留焦痕');
    expect(dRes.snapshot.threads[0].ended_floor).toBe(3);
    expect(dRes.revealedEdges).toHaveLength(1);
    expect(dRes.snapshot.last_faction_turn_day).toBe(0);

    // 7. 传闻同城兄弟子区按 adjacent 计算而非 far
    const capital: EntityRecord = { ...mkNpc('reg_cap', '京城'), kind: 'region' };
    const east: EntityRecord = { ...mkNpc('reg_east', '东市'), kind: 'region', parent_id: 'reg_cap' };
    const west: EntityRecord = { ...mkNpc('reg_west', '西市'), kind: 'region', parent_id: 'reg_cap' };
    const byId = new Map([capital, east, west].map((e) => [e.entity_id, e]));
    const prop = evaluateRumorPropagation(
      {
        rumor_id: 'rum_sub',
        status: 'ripe',
        core_fact: '米价涨了',
        mutated_text: '东市米价涨了',
        channels: [],
        earliest_reveal_day: 1,
        ttl_days: 7,
        visibility: 'public',
        origin_region_id: 'reg_east',
        created_day: 1,
        spread_scope: 'regional',
      },
      resolveRegionChain('reg_west', byId),
      byId,
      1,
      'modern',
    );
    expect(prop.relation).toBe('adjacent');
    expect(prop.reachable).toBe(true);
  });

  it('P1 LLM 兼容回归：x-session-id CORS 自动回退、Claude role=tool 纯串、Anthropic usage 与无工具宿主 Stage 2', async () => {
    // 1. Claude role='tool' 保持纯字符串
    const formatted = formatMessagesForModel('claude-sonnet-4-5', [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'u1' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'q', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'c1', content: '{"ok":true}' },
    ]);
    expect(typeof formatted[3].content).toBe('string');

    // 2. Anthropic 原生 usage 中 prompt 包含 cached，避免命中率 > 100%
    const usage = extractTokenUsage({
      input_tokens: 100,
      cache_read_input_tokens: 400,
      cache_creation_input_tokens: 50,
      output_tokens: 20,
    });
    expect(usage.prompt).toBe(550);
    expect(usage.cached).toBe(400);

    // 3. CORS TypeError 时自动去除 x-session-id 重试 + 对象形态 tool_calls.arguments 归一
    let fetchCalls = 0;
    const caller = createOpenAiCaller(
      { baseUrl: 'https://strict-cors.example/v1', apiKey: 'k', model: 'gpt-4o', temperature: 0.3, maxTokens: 1024 },
      async (_url, init) => {
        fetchCalls++;
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        if (hdrs['x-session-id']) {
          throw new TypeError('Failed to fetch');
        }
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '',
                  tool_calls: [{ function: { name: 'commit_world_delta', arguments: { narrative_note: 'ok' } } }],
                },
              },
            ],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );
    const resp = await caller({ messages: [{ role: 'user', content: 'hi' }], cacheKey: 'ew:1' });
    expect(fetchCalls).toBe(2);
    expect(resp.tool_calls[0].id).toMatch(/^call_0_/);
    expect(JSON.parse(resp.tool_calls[0].function.arguments)).toEqual({ narrative_note: 'ok' });

    // 4. supportsTools=false（如复用酒馆主接口）时 Stage 2 自动走 JSON 契约成功提交不降级
    let step = 0;
    let s2SawJsonContract = false;
    const hostStyleLlm: LlmCaller = async (req) => {
      step++;
      if (step === 1) {
        return {
          content: JSON.stringify({
            story_time: '第1天 10:00',
            time_span_hours: 1,
            new_entities: [{ name: '林薇', kind: 'npc', identity_anchor: '女医' }],
            presence_map: [],
          }),
          tool_calls: [],
          usage: { prompt: 10, completion: 10, cached: 0 },
        };
      }
      s2SawJsonContract =
        !req.tools && req.messages.some((m) => String(m.content ?? '').includes('不支持原生工具调用'));
      return {
        content: JSON.stringify({
          narrative_note: '1. 林薇整理药柜',
          focal_highlights: ['林薇在医馆整理药柜'],
        }),
        tool_calls: [],
        usage: { prompt: 20, completion: 10, cached: 0 },
      };
    };
    hostStyleLlm.supportsTools = false;
    const engine = new WorldEngine({ repo: new MemoryWorldRepository(), llm: hostStyleLlm });
    const round = await engine.runRound({
      chatId: 'c_notools',
      floor: 1,
      swipeId: 0,
      latestReply: '上午街市热闹。',
    });
    expect(s2SawJsonContract).toBe(true);
    expect(round.revision.stage2_status).toBe('ok');
  });
});
