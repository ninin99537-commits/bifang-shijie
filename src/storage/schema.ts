import { z } from 'zod';

// ── 基础枚举（单一事实源） ───────────────────────────────────
export const EntityKindSchema = z.enum(['npc', 'faction', 'region']);
export const EntityStatusSchema = z.enum([
  'active',
  'sleeping_auto',
  'sleeping_manual',
  'deceased',
  'archived',
]);
export const MemoryKindSchema = z.enum(['episodic', 'rumor', 'reflection', 'pinned']);
export const MemorySourceTypeSchema = z.enum(['witnessed', 'told', 'inferred', 'rumor', 'system']);
export const ThreadKindSchema = z.enum(['promise', 'personal_plot', 'world_plot', 'schedule']);
export const ThreadStatusSchema = z.enum([
  'active',
  'incubating',
  'converging',
  'completed',
  'missed',
  'cancelled',
]);
export const VisibilitySchema = z.enum(['public', 'secret']);
export const RumorStatusSchema = z.enum(['latent', 'ripe', 'adopted', 'dead']);
export const RiskLevelSchema = z.enum(['low', 'mid', 'high']);
export const RomanceTemperamentSchema = z.enum(['内敛', '常规', '外放', '慢热', '病娇']);
export const AutonomyModeSchema = z.enum(['calm', 'living', 'wild']);

// ── 1. chats ─────────────────────────────────────────────────
export const ChatSwitchesSchema = z.object({
  auto_update: z.boolean().default(true),
  lag_one_floor: z.boolean().default(false),
  faction_turn: z.boolean().default(false),
  backstage_theater: z.boolean().default(false),
  physiology: z.boolean().default(false),
  stance: z.boolean().default(true),
  sync_enabled: z.boolean().default(false),
  sync_vectors: z.boolean().default(false),
  max_turns: z.number().int().min(2).max(12).default(8),
  autonomy: AutonomyModeSchema.default('living'),
});

export const ChatMetaSchema = z.object({
  chat_id: z.string(),
  title: z.string(),
  head_rev_id: z.string().nullable().default(null),
  cleared_after_floor: z.number().int().nullable().default(null),
  switches: ChatSwitchesSchema.default(() => ChatSwitchesSchema.parse({})),
  sync_cursor: z
    .object({
      remote_manifest_etag: z.string().optional(),
      last_synced_at: z.number().optional(),
    })
    .default({}),
  updated_at: z.number(),
});

// ── 2. revisions（版本树节点 + 整包不可变热快照） ─────────────
export const ProactiveReachSchema = z.object({
  medium: z.string(),
  message: z.string(),
  stage: z.enum(['delivered', 'escalated']).default('delivered'),
  unanswered_rounds: z.number().int().min(0).default(0),
});

export const EntityStateSchema = z.object({
  location_region_id: z.string().nullable().default(null),
  location_detail: z.string().default(''),
  doing: z.string().default(''),
  mood_state: z.string().default(''),
  next_intent: z.string().default(''),
  attire_items: z.string().optional(),
  injury_stamina: z.string().optional(),
  afterglow_note: z.string().optional(),
  proactive_reach: ProactiveReachSchema.nullable().optional(),
  last_voice_snippet: z.string().optional(),
  core_changed_at_time: z.string().default(''),
  core_stagnant_rounds: z.number().int().min(0).default(0),
  changed_fields: z.array(z.string()).default([]),
});

export const PhysiologyMetaSchema = z.object({
  applicable: z.boolean().default(true),
  cycle_length_days: z.number().int().min(20).max(40).optional(),
  cycle_day: z.number().int().min(1).max(40).optional(),
  phase: z.string().optional(),
  conception_day: z.number().nullable().optional(),
  pregnancy_week: z.number().min(0).max(45).optional(),
  lactation_month: z.number().min(0).max(36).optional(),
  awareness: z.enum(['未知', '疑似', '已确认']).default('未知'),
  protection: z.string().optional(),
  last_checked_day: z.number().nullable().optional(),
  warnings: z.array(z.string()).default([]),
});

export const EntityRecordSchema = z.object({
  entity_id: z.string(),
  kind: EntityKindSchema,
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  avatar_ref: z.string().optional(),
  identity_anchor: z.string().default(''),
  speech_habit: z.string().optional(),
  birth_date: z.string().optional(),
  locked_fields: z.array(z.string()).default([]),
  status: EntityStatusSchema.default('active'),
  deceased_at: z.string().optional(),
  deceased_reason: z.string().optional(),
  // 组织专属（仅 faction_turn 开启时参与推演）
  doctrine: z.string().optional(),
  leverage: z.string().optional(),
  // 地区专属
  ruler_faction_id: z.string().nullable().optional(),
  // 恋爱模块字段（标记即开）
  romance_enabled: z.boolean().optional(),
  romance_temperament: RomanceTemperamentSchema.optional(),
  // 女性生理监测模块（默认关）
  physiology: PhysiologyMetaSchema.optional(),
  last_mentioned_floor: z.number().int().default(0),
  last_mentioned_day: z.number().nullable().default(null),
  state: EntityStateSchema.default(() => EntityStateSchema.parse({})),
});

export const WorldMetricSchema = z.object({
  metric_id: z.string(),
  name: z.string(),
  kind: z.enum(['pressure', 'growth']),
  value: z.number().min(0).max(100),
  trend: z.enum(['rising', 'stable', 'falling']).default('stable'),
  region_id: z.string().nullable().default(null),
  faction_id: z.string().nullable().default(null),
  visibility: VisibilitySchema.default('public'),
  rationale: z.string().default(''),
});

export const ThreadRecordSchema = z.object({
  thread_id: z.string(),
  kind: ThreadKindSchema,
  owner_id: z.string().nullable().default(null),
  counterparty_ids: z.array(z.string()).default([]),
  location_region_id: z.string().nullable().default(null),
  title: z.string(),
  content: z.string(),
  frozen: z.boolean().default(false),
  source_quote: z.string().optional(),
  visibility: VisibilitySchema.default('public'),
  status: ThreadStatusSchema.default('active'),
  catalyst: z.string().optional(),
  due_day: z.number().nullable().default(null),
  due_label: z.string().optional(),
  missed_outcome: z.string().optional(),
  risk_level: RiskLevelSchema.optional(),
  result: z.string().optional(),
  resolved_mode: z.enum(['on_scene', 'offscreen', 'auto_missed', 'manual']).optional(),
  last_progress_time: z.string().default(''),
  stagnant_rounds: z.number().int().min(0).default(0),
});

export const RelationPointSchema = z.object({
  rev_id: z.string(),
  floor: z.number().int(),
  story_time: z.string(),
  axis: z.enum(['stance', 'affection', 'desire', 'diplomacy']),
  value: z.number().min(0).max(100),
  stage_label: z.string(),
  reason: z.string(),
});

export const RelationEdgeSchema = z.object({
  from_id: z.string(),
  to_id: z.string(),
  summary: z.string().default(''),
  stance_value: z.number().min(0).max(100).optional(),
  stance_stage: z.string().optional(),
  stance_daily_gain: z.number().optional(),
  stance_daily_key: z.string().optional(),
  affection_value: z.number().min(0).max(100).optional(),
  affection_stage: z.string().optional(),
  affection_daily_gain: z.number().optional(),
  affection_daily_key: z.string().optional(),
  desire_value: z.number().min(0).max(100).optional(),
  desire_stage: z.string().optional(),
  formal_title: z.string().optional(),
  tags: z.array(z.string()).default([]),
  last_interaction_day: z.number().nullable().optional(),
  history_points: z.array(RelationPointSchema).default([]),
});

export const RumorRecordSchema = z.object({
  rumor_id: z.string(),
  source_event_id: z.string().optional(),
  status: RumorStatusSchema.default('latent'),
  core_fact: z.string(),
  mutated_text: z.string(),
  channels: z.array(z.string()).default([]),
  earliest_reveal_day: z.number(),
  ttl_days: z.number().positive().default(7),
  visibility: VisibilitySchema.default('public'),
});

export const DisclosureEdgeSchema = z.object({
  edge_id: z.string(),
  subject_id: z.string(),
  relation: z.enum(['实为', '曝光为', '隶属真相']),
  object_id: z.string(),
  reveal_order: z.number().int().min(0),
  evidence_memory_id: z.string().optional(),
  locked: z.boolean().default(false),
});

export const PlaceTraceSchema = z.object({
  trace_id: z.string(),
  place_key: z.string(),
  source_entity_id: z.string().nullable().default(null),
  description: z.string(),
  expires_day: z.number().nullable().default(null),
});

export const WorldSnapshotSchema = z.object({
  entities: z.array(EntityRecordSchema).default([]),
  metrics: z.array(WorldMetricSchema).default([]),
  threads: z.array(ThreadRecordSchema).default([]),
  relations: z.array(RelationEdgeSchema).default([]),
  rumors: z.array(RumorRecordSchema).default([]),
  disclosure_edges: z.array(DisclosureEdgeSchema).default([]),
  place_traces: z.array(PlaceTraceSchema).default([]),
  last_round_highlights: z.array(z.string()).default([]),
  last_faction_turn_day: z.number().nullable().default(null),
});

export const RevisionSchema = z.object({
  rev_id: z.string(),
  chat_id: z.string(),
  floor: z.number().int(),
  swipe_id: z.number().int().default(0),
  parent_rev_id: z.string().nullable().default(null),
  story_time: z.string().default(''),
  story_day: z.number().nullable().default(null),
  story_order: z.number().int().min(0).default(0),
  floor_content_hash: z.string().default(''),
  player_region_id: z.string().nullable().default(null),
  stage1_ok: z.boolean().default(false),
  stage2_status: z.enum(['ok', 'skipped', 'degraded', 'failed']).default('skipped'),
  created_at: z.number(),
  snapshot: WorldSnapshotSchema,
});

// ── 3. memories ──────────────────────────────────────────────
export const MemoryRecordSchema = z.object({
  memory_id: z.string(),
  chat_id: z.string(),
  kind: MemoryKindSchema.default('episodic'),
  owner_ids: z.array(z.string()).default([]),
  entity_ids: z.array(z.string()).default([]),
  concepts: z.array(z.string()).default([]),
  summary: z.string(),
  full_text: z.string().optional(),
  source_type: MemorySourceTypeSchema,
  source_detail: z.string().default(''),
  is_fallible: z.boolean().optional(),
  truth_ref_id: z.string().optional(),
  salience: z.enum(['milestone', 'high', 'normal', 'low']).default('normal'),
  pinned: z.boolean().default(false),
  locked: z.boolean().default(false),
  reveal_order: z.number().int().min(0).default(0),
  created_rev_id: z.string(),
  content_hash: z.string(),
  story_time: z.string().default(''),
  story_day: z.number().nullable().default(null),
  created_at: z.number(),
});

// ── 4. memory_vectors（冷表） ────────────────────────────────
export const MemoryVectorSchema = z.object({
  memory_id: z.string(),
  model: z.string(),
  chat_id: z.string(),
  dimension: z.number().int().positive(),
  content_hash: z.string(),
  vec_f32b64: z.string(),
  updated_at: z.number(),
});

// ── 5. scenes（冷表） ────────────────────────────────────────
export const SceneTurnSchema = z.object({
  speaker_id: z.string(),
  speaker_name: z.string(),
  text: z.string(),
  private_reflection: z.string().optional(),
});

export const SceneRecordSchema = z.object({
  scene_id: z.string(),
  chat_id: z.string(),
  rev_id: z.string(),
  kind: z.enum(['round_note', 'backstage_theater', 'on_demand_theater']).default('round_note'),
  title: z.string(),
  summary: z.string(),
  focal_highlights: z.array(z.string()).default([]),
  participant_ids: z.array(z.string()).default([]),
  location_region_id: z.string().nullable().default(null),
  visibility: VisibilitySchema.default('public'),
  narrative_markdown: z.string(),
  turns: z.array(SceneTurnSchema).optional(),
  created_at: z.number(),
});

// ── 6. run_traces（冷表） ────────────────────────────────────
export const TokenUsageSchema = z.object({
  prompt: z.number().int().min(0).default(0),
  completion: z.number().int().min(0).default(0),
  cached: z.number().int().min(0).default(0),
});

export const RunTraceTurnSchema = z.object({
  turn: z.number().int(),
  kind: z.enum(['tools', 'final', 'final_forced']),
  llm_ms: z.number(),
  tool_ms: z.number(),
  usage: TokenUsageSchema,
  calls: z.array(
    z.object({
      name: z.string(),
      args_preview: z.string(),
      summary: z.string(),
      ms: z.number(),
    }),
  ),
});

export const RunTraceSchema = z.object({
  run_id: z.string(),
  chat_id: z.string(),
  rev_id: z.string().nullable().default(null),
  floor: z.number().int(),
  created_at: z.number(),
  duration_ms: z.number(),
  stage1_usage: TokenUsageSchema,
  stage2_turns: z.array(RunTraceTurnSchema).default([]),
  memory_mode: z
    .enum(['full', 'degraded_no_l3', 'degraded_no_l2', 'fallback_local'])
    .default('fallback_local'),
  degrade_reasons: z.array(z.string()).default([]),
  error: z.string().optional(),
});

// ── Stage 1 输出契约（唯一看见本轮正文） ─────────────────────
export const StanceEventInputSchema = z.object({
  entity_name: z.string(),
  kind: z.enum(['init', 'shift']).default('shift'),
  direction: z.enum(['拉近', '疏远']).optional(),
  strength: z.enum(['微', '小', '中', '大']).optional(),
  init_stage: z.enum(['对立', '提防', '路人', '相熟', '交好', '亲近']).optional(),
  evidence: z.string(),
});

export const RomanceEventInputSchema = z.object({
  entity_name: z.string(),
  axis: z.enum(['init', 'affection', 'desire', 'title', 'tags']),
  type: z.string(),
  strength: z.enum(['微', '小', '中', '大']).optional(),
  init_affection_stage: z.string().optional(),
  init_desire_stage: z.string().optional(),
  init_title: z.string().optional(),
  tags: z.array(z.string()).optional(),
  evidence: z.string().default(''),
});

export const PhysiologyEventInputSchema = z.object({
  entity_name: z.string(),
  kind: z.enum(['init', 'intercourse', 'awareness', 'birth']),
  protection: z.string().optional(),
  count: z.number().int().min(1).max(10).default(1),
  awareness: z.enum(['未知', '疑似', '已确认']).optional(),
  applicable: z.boolean().optional(),
  cycle_day: z.number().int().min(1).max(40).optional(),
  evidence: z.string().default(''),
});

export const Stage1OutputSchema = z.object({
  story_time: z.string().default(''),
  time_span_hours: z.number().min(0).optional(),
  player_location: z.string().default(''),
  presence_map: z
    .array(
      z.object({
        name: z.string(),
        mode: z.enum(['on_scene', 'mentioned', 'remote']),
      }),
    )
    .default([]),
  new_entities: z
    .array(
      z.object({
        name: z.string(),
        kind: EntityKindSchema.default('npc'),
        identity_anchor: z.string().default(''),
        speech_habit: z.string().optional(),
        location_detail: z.string().optional(),
        aliases: z.array(z.string()).optional(),
      }),
    )
    .default([]),
  on_scene_updates: z
    .array(
      z.object({
        name: z.string(),
        doing: z.string().optional(),
        mood_state: z.string().optional(),
        next_intent: z.string().optional(),
        location_detail: z.string().optional(),
        attire_items: z.string().optional(),
        injury_stamina: z.string().optional(),
        afterglow_note: z.string().optional(),
      }),
    )
    .default([]),
  new_promises: z
    .array(
      z.object({
        owner_name: z.string(),
        title: z.string(),
        content: z.string(),
        source_quote: z.string().default(''),
        due_day: z.number().nullable().optional(),
        due_label: z.string().optional(),
      }),
    )
    .default([]),
  resolved_promise_ids: z
    .array(
      z.object({
        thread_id: z.string(),
        status: z.enum(['completed', 'cancelled']),
        result: z.string().default(''),
      }),
    )
    .default([]),
  stance_events: z.array(StanceEventInputSchema).default([]),
  romance_events: z.array(RomanceEventInputSchema).default([]),
  physiology_events: z.array(PhysiologyEventInputSchema).default([]),
  memory_events: z
    .array(
      z.object({
        owner_names: z.array(z.string()).default([]),
        entity_names: z.array(z.string()).default([]),
        summary: z.string(),
        source_type: MemorySourceTypeSchema.default('witnessed'),
        source_detail: z.string().default(''),
        salience: z.enum(['milestone', 'high', 'normal', 'low']).default('normal'),
      }),
    )
    .default([]),
  world_ripples: z
    .array(
      z.object({
        title: z.string(),
        content: z.string(),
        visibility: VisibilitySchema.default('public'),
        channels: z.array(z.string()).default([]),
        mutated_text: z.string().optional(),
      }),
    )
    .default([]),
  deceased_reports: z
    .array(
      z.object({
        name: z.string(),
        deceased_at: z.string().default(''),
        reason: z.string().default(''),
      }),
    )
    .default([]),
});

// ── Stage 2 commit_world_delta 参数契约（物理隔离） ───────────
export const WorldDeltaSchema = z.object({
  narrative_note: z.string().default(''),
  focal_highlights: z.array(z.string()).default([]),
  voice_snippets: z
    .array(z.object({ entity_name: z.string(), text: z.string() }))
    .default([]),
  entity_updates: z
    .array(
      z.object({
        entity_id: z.string().optional(),
        name: z.string(),
        doing: z.string().optional(),
        mood_state: z.string().optional(),
        next_intent: z.string().optional(),
        location_detail: z.string().optional(),
        location_region_id: z.string().nullable().optional(),
        afterglow_note: z.string().optional(),
        doctrine: z.string().optional(),
        leverage: z.string().optional(),
        proactive_reach: z
          .object({ medium: z.string(), message: z.string() })
          .nullable()
          .optional(),
      }),
    )
    .default([]),
  thread_ops: z
    .array(
      z.object({
        op: z.enum(['add', 'update', 'complete', 'cancel']),
        thread_id: z.string().optional(),
        kind: ThreadKindSchema.optional(),
        owner_id: z.string().nullable().optional(),
        title: z.string().optional(),
        content: z.string().optional(),
        visibility: VisibilitySchema.optional(),
        catalyst: z.string().optional(),
        due_day: z.number().nullable().optional(),
        due_label: z.string().optional(),
        missed_outcome: z.string().optional(),
        risk_level: RiskLevelSchema.optional(),
        result: z.string().optional(),
      }),
    )
    .default([]),
  metric_ops: z
    .array(
      z.object({
        metric_id: z.string().optional(),
        name: z.string(),
        kind: z.enum(['pressure', 'growth']).default('pressure'),
        delta: z.number().optional(),
        value: z.number().optional(),
        trend: z.enum(['rising', 'stable', 'falling']).optional(),
        region_id: z.string().nullable().optional(),
        faction_id: z.string().nullable().optional(),
        visibility: VisibilitySchema.default('public'),
        rationale: z.string().default(''),
      }),
    )
    .default([]),
  rumor_ops: z
    .array(
      z.object({
        op: z.enum(['add', 'mutate', 'adopt']),
        rumor_id: z.string().optional(),
        core_fact: z.string().optional(),
        mutated_text: z.string().optional(),
        channels: z.array(z.string()).optional(),
        earliest_reveal_day: z.number().optional(),
        ttl_days: z.number().positive().optional(),
        visibility: VisibilitySchema.optional(),
      }),
    )
    .default([]),
  disclosure_ops: z
    .array(
      z.object({
        subject_id: z.string(),
        relation: z.enum(['实为', '曝光为', '隶属真相']),
        object_id: z.string(),
        reveal_order: z.number().int().min(0).optional(),
      }),
    )
    .default([]),
  place_traces: z
    .array(
      z.object({
        place_key: z.string(),
        source_entity_id: z.string().nullable().optional(),
        description: z.string(),
        expires_day: z.number().nullable().optional(),
      }),
    )
    .default([]),
  memory_appends: z
    .array(
      z.object({
        owner_ids: z.array(z.string()).default([]),
        entity_ids: z.array(z.string()).default([]),
        concepts: z.array(z.string()).default([]),
        summary: z.string(),
        full_text: z.string().optional(),
        source_type: MemorySourceTypeSchema,
        source_detail: z.string().default(''),
        is_fallible: z.boolean().optional(),
        salience: z.enum(['milestone', 'high', 'normal', 'low']).default('normal'),
      }),
    )
    .default([]),
  reflections: z
    .array(
      z.object({
        entity_id: z.string(),
        trigger: z.string().default(''),
        insight: z.string(),
      }),
    )
    .default([]),
  faction_turn_ran: z.boolean().optional(),
});

// ── 类型全部由 Zod 推导 ──────────────────────────────────────
export type EntityKind = z.infer<typeof EntityKindSchema>;
export type EntityStatus = z.infer<typeof EntityStatusSchema>;
export type MemoryKind = z.infer<typeof MemoryKindSchema>;
export type MemorySourceType = z.infer<typeof MemorySourceTypeSchema>;
export type ThreadKind = z.infer<typeof ThreadKindSchema>;
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;
export type Visibility = z.infer<typeof VisibilitySchema>;
export type RumorStatus = z.infer<typeof RumorStatusSchema>;
export type RiskLevel = z.infer<typeof RiskLevelSchema>;
export type RomanceTemperament = z.infer<typeof RomanceTemperamentSchema>;
export type AutonomyMode = z.infer<typeof AutonomyModeSchema>;
export type ChatSwitches = z.infer<typeof ChatSwitchesSchema>;
export type ChatMeta = z.infer<typeof ChatMetaSchema>;
export type EntityState = z.infer<typeof EntityStateSchema>;
export type PhysiologyMeta = z.infer<typeof PhysiologyMetaSchema>;
export type EntityRecord = z.infer<typeof EntityRecordSchema>;
export type WorldMetric = z.infer<typeof WorldMetricSchema>;
export type ThreadRecord = z.infer<typeof ThreadRecordSchema>;
export type RelationPoint = z.infer<typeof RelationPointSchema>;
export type RelationEdge = z.infer<typeof RelationEdgeSchema>;
export type RumorRecord = z.infer<typeof RumorRecordSchema>;
export type DisclosureEdge = z.infer<typeof DisclosureEdgeSchema>;
export type PlaceTrace = z.infer<typeof PlaceTraceSchema>;
export type WorldSnapshot = z.infer<typeof WorldSnapshotSchema>;
export type Revision = z.infer<typeof RevisionSchema>;
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>;
export type MemoryVector = z.infer<typeof MemoryVectorSchema>;
export type SceneRecord = z.infer<typeof SceneRecordSchema>;
export type SceneTurn = z.infer<typeof SceneTurnSchema>;
export type TokenUsage = z.infer<typeof TokenUsageSchema>;
export type RunTrace = z.infer<typeof RunTraceSchema>;
export type StanceEventInput = z.infer<typeof StanceEventInputSchema>;
export type RomanceEventInput = z.infer<typeof RomanceEventInputSchema>;
export type PhysiologyEventInput = z.infer<typeof PhysiologyEventInputSchema>;
export type Stage1Output = z.infer<typeof Stage1OutputSchema>;
export type WorldDelta = z.infer<typeof WorldDeltaSchema>;

// ── 工厂与轻量确定性指纹 ─────────────────────────────────────
export function createDefaultChatMeta(chatId: string, title = chatId): ChatMeta {
  return ChatMetaSchema.parse({
    chat_id: chatId,
    title,
    head_rev_id: null,
    cleared_after_floor: null,
    updated_at: Date.now(),
  });
}

export function createEmptySnapshot(): WorldSnapshot {
  return WorldSnapshotSchema.parse({});
}

export function cloneSnapshot(snapshot: WorldSnapshot): WorldSnapshot {
  return structuredClone(snapshot);
}

/** 轻量确定性指纹（FNV-1a 32-bit 十六进制，零加密依赖，同步快速） */
export function hashText(text: string): string {
  const s = String(text ?? '');
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}
