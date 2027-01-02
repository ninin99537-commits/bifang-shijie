import { z } from 'zod';
import { DirectorLedgerRecordSchema, DirectorSettingsSchema, validDirectorLedgers } from './director-schema';
export * from './director-schema';

// ── 基础枚举（单一事实源） ───────────────────────────────────
export const EntityKindSchema = z.enum(['npc', 'faction', 'region']);
export const EntityStatusSchema = z.enum([
  'active',
  'unintroduced',
  'sleeping_auto',
  'sleeping_manual',
  'deceased',
  'archived',
]);
export const MemoryKindSchema = z.enum(['chronicle', 'episodic', 'rumor', 'reflection', 'pinned']);
export const SimTierSchema = z.enum(['focus', 'peripheral', 'background']);
export const MemorySourceTypeSchema = z.enum(['witnessed', 'told', 'inferred', 'rumor', 'system']);
export const ThreadKindSchema = z.enum(['promise', 'personal_plot', 'world_plot', 'schedule']);
export const ThreadStatusSchema = z.enum(['active', 'incubating', 'converging', 'completed', 'missed', 'cancelled']);
export const PROMISE_ACTIONS = ['completed', 'cancelled', 'rescheduled', 'progressed'] as const;
export const VisibilitySchema = z.enum(['public', 'secret']);
export const RumorStatusSchema = z.enum(['latent', 'ripe', 'adopted', 'dead']);
export const RUMOR_SCOPES = ['local', 'regional', 'global'] as const;
export const RiskLevelSchema = z.enum(['low', 'mid', 'high']);
export const RomanceTemperamentSchema = z.enum(['内敛', '常规', '外放', '慢热', '病娇']);
export const EntityGenderSchema = z.enum(['female', 'male', 'other']);
export const AttachmentStyleSchema = z.enum(['secure', 'anxious', 'avoidant', 'disorganized']);
export const RomanceModeSchema = z.enum(['auto', 'on', 'blocked']);
export const RomanceTargetGenderSchema = z.enum(['opposite', 'female', 'male', 'any']);
export const RelationEmotionStateSchema = z.enum([
  'normal',
  'cold_war',
  'jealous',
  'solitude',
  'crisis',
  'ruptured',
]);
export const AutonomyModeSchema = z.enum(['calm', 'living', 'wild']);
export const CommSpeedSchema = z.enum(['ancient', 'early_modern', 'modern']);

// ── 1. chats ─────────────────────────────────────────────────
export const ChatSwitchesSchema = z.object({
  auto_update: z.boolean().default(true),
  lag_one_floor: z.boolean().default(false),
  backstage_enabled: z.boolean().default(true),
  director_enabled: z.boolean().default(false),
  faction_turn: z.boolean().default(false),
  physiology: z.boolean().default(false),
  skills: z.boolean().default(false),
  stance: z.boolean().default(true),
  /** 是否允许 NPC 在满足自然晋升条件时自主激活情感线（仍受对象性别护栏与单人屏蔽约束） */
  romance_auto: z.boolean().default(true),
  /** 自主恋爱对象性别护栏：默认 opposite（按主角人设性别自动匹配异性，防兄弟/同性配角误入恋爱线） */
  romance_target_gender: RomanceTargetGenderSchema.default('opposite'),
  max_turns: z.number().int().min(2).max(12).default(8),
  min_reply_chars: z.number().int().min(0).max(5000).default(100),
  update_every_n: z.number().int().min(1).max(20).default(1),
  strip_tags: z.array(z.string()).default(['think', 'thought', 'aftertalk']),
  autonomy: AutonomyModeSchema.default('living'),
});

export const ChatMetaSchema = z.object({
  chat_id: z.string(),
  title: z.string(),
  head_rev_id: z.string().nullable().default(null),
  cleared_after_floor: z.number().int().nullable().default(null),
  /** 冷启动提炼的固定常驻世界观基线（后续每轮稳定复用以命中前缀缓存） */
  world_baseline: z.string().default(''),
  /** 冷启动明确报告的传讯速度。手工设置优先。 */
  comm_speed: CommSpeedSchema.optional(),
  bootstrapped_at: z.number().nullable().default(null),
  switches: ChatSwitchesSchema.default(() => ChatSwitchesSchema.parse({})),
  /** 聊天级人物头像存储（entity_id → data:image/*），每人物只存一份，避免随数百楼层快照重复拷贝 */
  entity_avatars: z.record(z.string(), z.string()).default({}),
  sync_cursor: z
    .object({
      remote_manifest_etag: z.string().optional(),
      synced_digest: z.string().optional(),
      last_synced_at: z.number().optional(),
      /** 本机清空尚未发布，保留上次同步的远端版本用于冲突检查。 */
      reset_pending: z.literal(true).optional(),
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
  /** 彼方驱动内核：这段时间真正在推进的目标（与下一步动作 next_intent 切分） */
  current_goal: z.string().optional(),
  /** 彼方驱动内核：卡在心里的刺/纠结/执念（可注入主 AI，不抄工作进度） */
  inner_burden: z.string().optional(),
  /** 彼方驱动内核：私下盘算与暗线计划账本（对玩家见闻视角隐藏；已出场公开人物在绿灯中标注为写手控场底牌供主 AI 把握角色逻辑） */
  secret_scheme: z.string().optional(),
  /** 彼方驱动内核：暗线在外留下的可观察异常迹象（可入主 AI 埋伏笔，不泄底牌） */
  anomaly_trace: z.string().optional(),
  /** 彼方驱动内核：此刻能调动且外人可见的人力/财力/职权/渠道/把柄 */
  resources: z.string().optional(),
  attire_items: z.string().optional(),
  injury_stamina: z.string().optional(),
  afterglow_note: z.string().optional(),
  proactive_reach: ProactiveReachSchema.nullable().optional(),
  last_voice_snippet: z.string().optional(),
  core_stagnant_rounds: z.number().int().min(0).default(0),
  changed_fields: z.array(z.string()).default([]),
});

export const PhysiologyMetaSchema = z.object({
  applicable: z.boolean().default(true),
  cycle_length_days: z.number().int().min(20).max(40).optional(),
  cycle_day: z.number().int().min(1).max(40).optional(),
  phase: z.string().optional(),
  conception_day: z.number().nullable().optional(),
  /** 无公历纪年时受孕的标记：首次出现公历日时以此锚定 conception_day，防止 0 → 42 周一夜暴跳 */
  conception_unanchored: z.boolean().optional(),
  pregnancy_week: z.number().min(0).max(45).optional(),
  /** 精确哺乳天数累加器，避免单日推进 delta/30 四舍五入为 0 导致哺乳期永久停滞 */
  lactation_days: z.number().min(0).max(1100).optional(),
  lactation_month: z.number().min(0).max(36).optional(),
  awareness: z.enum(['未知', '疑似', '已确认']).default('未知'),
  protection: z.string().optional(),
  last_checked_day: z.number().nullable().optional(),
  /** 最近一次受孕判定日及当日已结算的风险累计（同日封顶补差用） */
  last_intercourse_day: z.number().nullable().optional(),
  last_intercourse_factor: z.number().min(0).max(1).optional(),
  last_intercourse_weighted: z.number().min(0).optional(),
  last_intercourse_prob: z.number().min(0).max(1).optional(),
});

export const EntityRecordSchema = z.object({
  entity_id: z.string(),
  kind: EntityKindSchema,
  name: z.string(),
  name_provisional: z.boolean().optional(),
  aliases: z.array(z.string()).default([]),
  /** 合并进当前实体的历史暂代名实体 ID 谱系（保持历史记忆不可变且回滚安全，检索/投影按此归一） */
  merged_from_ids: z.array(z.string()).optional(),
  avatar_ref: z.preprocess((v) => {
    if (typeof v !== 'string') return undefined;
    const trimmed = v.trim();
    if (trimmed.length > 512_000) return undefined;
    return /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(trimmed)
      ? trimmed
      : undefined;
  }, z.string().optional()),
  identity_anchor: z.string().default(''),
  /** 固定外貌/风貌特征（NPC=发色瞳色体型显著特征；地区=建筑气候标志地标；组织=徽记制服风格） */
  appearance: z.string().optional(),
  /** 人物核心性格与处事风格（独立于 identity_anchor 防越聊越 OOC） */
  personality: z.string().optional(),
  /** 公开来历与背景渊源（1~2 句，三类实体共用） */
  background: z.string().optional(),
  /** 年龄或大致年纪（无公历纪年或模糊年纪如“三十出头”时兜底；有确切数字年纪与公历日时自动推导 birth_date） */
  age: z.string().optional(),
  speech_habit: z.string().optional(),
  birth_date: z.string().optional(),
  locked_fields: z.array(z.string()).default([]),
  status: EntityStatusSchema.default('active'),
  /** 三层 LOD 仿真层级（可选手动/系统标定：focus=焦点细演, peripheral=外围时钟, background=静态挂机） */
  sim_tier: SimTierSchema.optional(),
  deceased_at: z.string().optional(),
  deceased_reason: z.string().optional(),
  /** 统一结构隶属上级 ID：子地区→父地区；子组织/社团→父组织或所属机构/地区 */
  parent_id: z.string().nullable().optional(),
  /** 公开性：保密组织/隐秘据点/秘密人物严禁注入主 AI 蓝灯/绿灯防剧透 */
  visibility: VisibilitySchema.optional(),
  /** 由保密转为公开时的楼层与剧情日（用于短期内向主 AI 提示「近期刚曝光」，避免角色装作早就知道） */
  revealed_at_floor: z.number().int().optional(),
  revealed_at_day: z.number().int().optional(),
  /** 曝光/浮出水面的简短缘由（≤30字） */
  reveal_note: z.string().optional(),
  // 组织专属（吸收烟火组织模型）
  doctrine: z.string().optional(),
  leverage: z.string().optional(),
  faction_goal: z.string().optional(),
  territory: z.string().optional(),
  leader_name: z.string().optional(),
  external_relations: z.string().optional(),
  // 地区专属（吸收烟火地区模型）
  ruler_faction_id: z.string().nullable().optional(),
  controller: z.string().optional(),
  situation: z.string().optional(),
  adjacent_region_ids: z.array(z.string()).optional(),
  // 恋爱与依恋人格字段（统一三态自主控制：auto / on / blocked）
  gender: EntityGenderSchema.optional(),
  romance_mode: RomanceModeSchema.optional(),
  romance_temperament: RomanceTemperamentSchema.optional(),
  attachment_style: AttachmentStyleSchema.optional(),
  /** 角色不可触碰的绝对底线（1 句短语，蓄意踩中将触发关系裂痕/摊牌） */
  core_boundary: z.string().optional(),
  /** 重大变故/信念拐点在角色身上留下的长期经历留痕（上限 3 条，不动原 personality 防 OOC） */
  scars: z.array(z.string()).optional(),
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
  /** 上次高压阈值引爆的剧情日（用于冷却防连环爆） */
  last_burst_day: z.number().nullable().optional(),
});

export const ThreadRecordSchema = z.object({
  thread_id: z.string(),
  source_memory_id: z.string().optional(),
  kind: ThreadKindSchema,
  owner_id: z.string().nullable().default(null),
  counterparty_ids: z.array(z.string()).default([]),
  location_region_id: z.string().nullable().default(null),
  title: z.string(),
  content: z.string(),
  frozen: z.boolean().default(false),
  visibility: VisibilitySchema.default('public'),
  status: ThreadStatusSchema.default('active'),
  catalyst: z.string().optional(),
  due_day: z.number().nullable().default(null),
  /** 约定最终期限在当天的分钟数，null 表示只确定到日。 */
  due_minute: z.number().int().min(0).max(1439).nullable().optional(),
  due_label: z.string().optional(),
  missed_outcome: z.string().optional(),
  risk_level: RiskLevelSchema.optional(),
  /** Blades in the Dark 风格进度时钟（总格数 2~12 与当前推进格数） */
  clock_steps: z.number().int().min(2).max(12).optional(),
  clock_progress: z.number().int().min(0).max(12).optional(),
  result: z.string().optional(),
  /** 本地保密暗线/事态的外在反常表象（不泄底牌，供蓝灯【本地异象】零剧透注入） */
  external_sign: z.string().optional(),
  /** 了结/失效的剧情日（供长聊 30 天只读窗口裁剪） */
  ended_day: z.number().nullable().optional(),
  /** 了结/失效时的楼层号（供无公历世界裁剪近期残迹） */
  ended_floor: z.number().int().nullable().optional(),
  last_progress_time: z.string().default(''),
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

export const RelationModifierSchema = z.object({
  modifier_id: z.string(),
  label: z.string(),
  polarity: z.enum(['positive', 'negative', 'complex']).default('complex'),
  intensity: z.enum(['微', '小', '中', '大']).default('小'),
  source_story_time: z.string().default(''),
  expires_day: z.number().nullable().optional(),
  unresolved: z.boolean().default(true),
  visibility: VisibilitySchema.optional(),
});

export const RelationEdgeSchema = z.object({
  /** 组织明确授予个人的代表权限；范围原话交给模型核对。 */
  mandate: z.string().optional(),
  from_id: z.string(),
  to_id: z.string(),
  /** 有向关系定位（如 闺蜜 / 死对头 / 隶属 / 首领 / 同班 / 暗恋 / 敌对势力） */
  relation_type: z.string().optional(),
  summary: z.string().default(''),
  /** from 对 to 的主观印象/偏见（凝练一句话，绝不用单轮事件流水账覆写） */
  impression: z.string().optional(),
  /** 关系边的可见性（幕后新建或秘密勾结边为 secret，严禁注入主 AI 防剧透） */
  visibility: VisibilitySchema.optional(),
  stance_value: z.number().min(0).max(100).optional(),
  stance_stage: z.string().optional(),
  stance_daily_gain: z.number().optional(),
  stance_daily_key: z.string().optional(),
  /** 正交社会维度：信任度（非对称，from 对 to 的主观感知） */
  trust_value: z.number().min(0).max(100).optional(),
  affection_value: z.number().min(0).max(100).optional(),
  affection_stage: z.string().optional(),
  affection_daily_gain: z.number().optional(),
  affection_daily_key: z.string().optional(),
  desire_value: z.number().min(0).max(100).optional(),
  desire_stage: z.string().optional(),
  formal_title: z.string().optional(),
  former_title: z.string().optional(),
  tags: z.array(z.string()).default([]),
  /** 具名心结/恩情印记（Crusader Kings 风格可解释修正项） */
  modifiers: z.array(RelationModifierSchema).default([]),
  /** 非公事实质私人互动累计轮数（自然晋升情感线用，公事/路人永不计入） */
  private_interaction_count: z.number().int().min(0).optional(),
  /** 连续未被主角直接互动的幕后轮数（忽N：驱动试探来信、冷战与长期失联自主离开） */
  neglect_rounds: z.number().int().min(0).optional(),
  /** 有限周期情绪态（冷战/吃醋/独处缓冲/裂痕预警/已破局） */
  emotion_state: RelationEmotionStateSchema.optional(),
  emotion_turns_left: z.number().int().min(0).optional(),
  /** T+2 降阶/裂痕缓冲计数（防单次摩擦骤降或秒分手） */
  crisis_strikes: z.number().int().min(0).optional(),
  /** 轻浮讨好锁信（需连续真诚互动或危机相护解锁） */
  trust_locked: z.boolean().optional(),
  trust_unlock_progress: z.number().int().min(0).optional(),
  /** 已达成的关系里程碑卡点（如 倾吐心事 / 危机相护 / 双向告白） */
  unlocked_milestones: z.array(z.string()).optional(),
  /** 历史是否曾进入亲密/恋人期（用于老友/旧爱保底与破局重开记忆） */
  ever_reached_intimate: z.boolean().optional(),
  /** 连续同质套路好感事件计数（边际递减防复读刷分） */
  last_affection_type: z.string().optional(),
  repeat_affection_streak: z.number().int().min(0).optional(),
  last_interaction_day: z.number().nullable().optional(),
  last_stance_decay_day: z.number().nullable().optional(),
  last_desire_decay_day: z.number().nullable().optional(),
  history_points: z.array(RelationPointSchema).default([]),
});

export const RumorRecordSchema = z.object({
  rumor_id: z.string(),
  status: RumorStatusSchema.default('latent'),
  core_fact: z.string(),
  mutated_text: z.string(),
  channels: z.array(z.string()).default([]),
  earliest_reveal_day: z.number(),
  ttl_days: z.number().positive().default(7),
  visibility: VisibilitySchema.default('public'),
  /** 发源地区 ID 与产生日（供邻近/远方传播时滞计算） */
  origin_region_id: z.string().nullable().optional(),
  created_day: z.number().nullable().optional(),
  spread_scope: z.enum(RUMOR_SCOPES).optional(),
  /** 事发地可见的表象，不随风声向外传播。 */
  external_sign: z.string().optional(),
});

export const DisclosureEdgeSchema = z.object({
  edge_id: z.string(),
  subject_id: z.string(),
  relation: z.enum(['实为', '曝光为', '隶属真相']),
  object_id: z.string(),
  reveal_order: z.number().int().min(0),
  locked: z.boolean().default(false),
});

export const ResourceFieldSchema = z.object({ path: z.array(z.string()).min(1), value: z.number() });
export type ResourceField = z.infer<typeof ResourceFieldSchema>;
export const resourceFieldKey = (field: ResourceField) => JSON.stringify(field.path);
export const resourceFieldName = (field: ResourceField) => field.path.join(' / ');
export const linkedResourceNames = (fields?: ResourceField[]) =>
  new Set(fields?.flatMap(f => [resourceFieldName(f), f.path.at(-1)!]));
const resourceText = z.string().trim().min(1);
const StoryResourceSchema = z.object({ name: resourceText, value: resourceText });
export type StoryResource = z.infer<typeof StoryResourceSchema>;

export const ProtagonistStateSchema = z.object({
  resource_fields: z.array(ResourceFieldSchema).min(1).optional(),
  story_resources: z.array(StoryResourceSchema).optional(),
  resource_note_reviewed: z.literal(true).optional(),
  resource_note_exclusions: z.array(resourceText).min(1).optional(),
  gender: EntityGenderSchema.optional(),
  identity: z.string().default(''),
  outfit: z.string().default(''),
  status: z.string().default(''),
  status_until_day: z.number().nullable().optional(),
  status_until_label: z.string().optional(),
  resources: z.string().default(''),
});

/** 重要物品（仅信物/钥匙/证据/关键装备，不收日用品与游戏品质） */
export const KeyItemRecordSchema = z.object({
  item_id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  owner: z.string().default('主角'),
  location: z.string().default(''),
  brief: z.string().default(''),
  detail: z.string().optional(),
  status: z.string().optional(),
  quantity: z.number().int().min(0).optional(),
});

export const ClueKindSchema = z.enum(['clue', 'info_gap', 'foreshadow']);

/** 未解线索与信息差活账本（结案即移出并由纪要承接历史；secret 仅幕后可见，严禁透给主 AI） */
export const ClueRecordSchema = z.object({
  clue_id: z.string(),
  title: z.string(),
  kind: ClueKindSchema.default('clue'),
  visibility: VisibilitySchema.default('public'),
  question: z.string(),
  related_names: z.array(z.string()).default([]),
  knowers: z.array(z.string()).default([]),
  misinformed: z.array(z.string()).default([]),
  confirmed_facts: z.array(z.string()).default([]),
  next_step: z.string().optional(),
});

/** 主角技能（单聊开关 skills 启用时记录与投影） */
export const ProtagonistSkillSchema = z.object({
  skill_id: z.string(),
  name: z.string(),
  aliases: z.array(z.string()).default([]),
  kind: z.string().optional(),
  level: z.string().optional(),
  brief: z.string().default(''),
  effect: z.string().optional(),
});

/** 幕后时间累加时钟（随不可变快照落盘，删楼/重 roll 自动回滚） */
export const BackstageClockSchema = z.object({
  pending_hours: z.number().min(0).default(0),
  rhythm_hours: z.number().min(0).default(0),
});

export const WorldSnapshotSchema = z.object({
  entities: z.array(EntityRecordSchema).default([]),
  metrics: z.array(WorldMetricSchema).default([]),
  threads: z.array(ThreadRecordSchema).default([]),
  relations: z.array(RelationEdgeSchema).default([]),
  rumors: z.array(RumorRecordSchema).default([]),
  disclosure_edges: z.array(DisclosureEdgeSchema).default([]),
  /** 本轮只对下发清单中的编号作增量处理。 */
  continuation_points: z.array(z.string()).default([]),
  /** 这一批待接续的起始编号。删除或改写后不把旧编号发给别的事项。 */
  continuation_start: z.number().int().positive().optional(),
  /** 主角动态状态（衣着、状态及自动恢复日、资源、当前身份） */
  protagonist: ProtagonistStateSchema.optional(),
  /** 重要物品活账本 */
  items: z.array(KeyItemRecordSchema).default([]),
  /** 未解线索与信息差活账本 */
  clues: z.array(ClueRecordSchema).default([]),
  /** 主角技能列表（受 switches.skills 控制） */
  skills: z.array(ProtagonistSkillSchema).default([]),
  last_round_highlights: z.array(z.string()).default([]),
  last_faction_turn_day: z.number().nullable().default(null),
  /** 上次重大世界变动/推进的剧情日（供 Stage 2 【节奏事实】使用） */
  last_major_change_day: z.number().nullable().optional(),
  /** 当前天气/天时（带 weather_day 锚点，跨日未重提自动失效防连下七天暴雨） */
  weather: z.string().optional(),
  weather_day: z.number().nullable().optional(),
  /** 幕后碎片时间与长期节奏累加时钟 */
  backstage_clock: BackstageClockSchema.optional(),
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
export const PropagationHopSchema = z.object({
  from_id: z.string(),
  to_id: z.string(),
  medium: z.string().default('口头转述'),
  story_time: z.string().default(''),
  distorted: z.boolean().default(false),
});

export const MemoryRecordSchema = z.object({
  memory_id: z.string(),
  chat_id: z.string(),
  kind: MemoryKindSchema.default('episodic'),
  owner_ids: z.array(z.string()).default([]),
  entity_ids: z.array(z.string()).default([]),
  /** 核心焦点实体 ID（用于混合召回主/次权重加权） */
  focal_entity_ids: z.array(z.string()).default([]),
  concepts: z.array(z.string()).default([]),
  /** 未结伏笔/线索短语（用于 BM25F 高权域召回） */
  open_hooks: z.array(z.string()).default([]),
  /** 事发地点（主要用于正面剧情纪要目录索引与检索） */
  location: z.string().optional(),
  summary: z.string(),
  full_text: z.string().optional(),
  /** 重要原话台词（保留原文语感，绝不截断） */
  key_dialogue: z.string().optional(),
  /** 知情传播链（谁 → 经什么渠道 → 告诉了谁） */
  propagation_path: z.array(PropagationHopSchema).default([]),
  origin_memory_id: z.string().optional(),
  major_change: z.boolean().optional(),
  source_type: MemorySourceTypeSchema,
  source_detail: z.string().default(''),
  /** 公开性：幕后私密记忆、保密暗线结果标为 secret，严禁回流主 AI 与沉浸视角 */
  visibility: VisibilitySchema.optional(),
  is_fallible: z.boolean().optional(),
  salience: z.enum(['milestone', 'high', 'normal', 'low']).default('normal'),
  pinned: z.boolean().default(false),
  locked: z.boolean().default(false),
  reveal_order: z.number().int().min(0).default(0),
  created_rev_id: z.string(),
  /** 双时态多分支失效锚点集合：当前分支祖先链包含任一 rev_id 时视为已被新事实取代（回滚自动复活） */
  invalidated_rev_ids: z.array(z.string()).default([]),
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

// ── 5. scenes（冷表：每轮幕后台账） ──────────────────────────
export const SceneRecordSchema = z.object({
  scene_id: z.string(),
  chat_id: z.string(),
  rev_id: z.string(),
  kind: z.literal('round_note').catch('round_note'),
  title: z.string(),
  summary: z.string(),
  focal_highlights: z.array(z.string()).default([]),
  participant_ids: z.array(z.string()).default([]),
  location_region_id: z.string().nullable().default(null),
  visibility: VisibilitySchema.default('public'),
  narrative_markdown: z.string(),
  created_at: z.number().finite().min(0),
});

export const MemoryModeSchema = z.enum([
  'full',
  'degraded_no_l3',
  'degraded_no_l2',
  'fallback_local',
]);
export type MemoryMode = z.infer<typeof MemoryModeSchema>;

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
  swipe_id: z.number().int().optional(),
  model: z.string().optional(),
  stage2_model: z.string().optional(),
  created_at: z.number(),
  duration_ms: z.number(),
  stage1_usage: TokenUsageSchema,
  stage2_turns: z.array(RunTraceTurnSchema).default([]),
  memory_mode: MemoryModeSchema.default('fallback_local'),
  degrade_reasons: z.array(z.string()).default([]),
  notes: z.array(z.string()).default([]),
  stage1_preview: z.object({ request: z.string(), response: z.string() }).optional(),
  stage2_preview: z.object({
    turn0_request: z.string(),
    final_delta: z.string(),
    hot_memories: z.array(z.string()).optional(),
  }).optional(),
  error: z.string().optional(),
});

// ── 全局设置与单聊备份契约（Zod SSOT） ───────────────────────
export const WorldbookTargetSchema = z.enum(['memory', 'chat', 'char_primary', 'off']);
export const InjectionPositionSchema = z.enum(['in_chat', 'after_char', 'before_char']);
export const InjectionRoleSchema = z.enum(['system', 'user', 'assistant']);

export const LlmPresetSchema = z.object({
  baseUrl: z.string().default(''),
  apiKey: z.string().default(''),
  model: z.string().default(''),
  temperature: z.number().min(0).max(2).default(0.3),
  maxTokens: z.number().int().min(256).max(65536).default(4096),
  timeoutMs: z.number().int().min(5000).max(600000).optional(),
});

export const EmbeddingConfigSchema = z.object({
  baseUrl: z.string(),
  apiKey: z.string(),
  model: z.string(),
  timeoutMs: z.number().int().min(2000).max(120000).optional(),
});

export const DEFAULT_DECISIONS_MIN_SCORE = 1.4;
export const DEFAULT_LLM_RERANK_TIMEOUT_MS = 45_000;

export const LlmRerankConfigSchema = z.object({
  baseUrl: z.string(),
  apiKey: z.string().default(''),
  model: z.string(),
  timeoutMs: z.number().int().min(2000).max(120000).optional(),
});

export const DecisionsConfigSchema = z.object({
  /** 语义精排总开关（默认开启；关闭后保留下方密钥与模型配置，仅用本地+向量且零精排请求） */
  enabled: z.boolean().optional(),
  baseUrl: z.string().default(''),
  keysRaw: z.string().default(''),
  model: z.string().default(''),
  timeoutMs: z.number().int().min(2000).max(120000).optional(),
  minScore: z.number().min(0).max(3).optional(),
  /** 可选通用聊天/本地快速模型精排：配了谷歌决策时作安全拦截/故障自动备胎；留空谷歌决策时直接作主力精排 */
  fallbackLlm: LlmRerankConfigSchema.optional(),
  /** 实验性开关：用决策模型对未命中关键词的高价值绿灯档案做克制语义补亮（默认关闭） */
  semanticGreenlight: z.boolean().optional(),
});

export const EXTRA_RECALL_LIMIT = 6;

export const MemoryConfigSchema = z.object({
  embedding: EmbeddingConfigSchema.optional(),
  decisions: DecisionsConfigSchema.optional(),
  /** 详细纪要独立上限，含近期保底。其余记忆另计。 */
  detailLimit: z.number().int().min(1).max(50).optional(),
  /** 可选：发给酒馆 AI 时仅保留最近 N 条消息（0/未设 = 不干预，自动识别酒馆可见楼层） */
  visibleMessageLimit: z.number().int().min(0).max(200).optional(),
});

export const BootstrapLoreSourceKindSchema = z.enum(['char_primary', 'char_additional', 'chat', 'global']);

export const BootstrapLoreCandidateSchema = z.object({
  entry_key: z.string(),
  book_name: z.string(),
  source_kind: BootstrapLoreSourceKindSchema,
  uid: z.string(),
  name: z.string(),
  content: z.string(),
  keys: z.array(z.string()).default([]),
  constant: z.boolean().default(false),
  enabled: z.boolean().default(true),
  has_script: z.boolean().default(false),
  char_count: z.number().int().min(0).default(0),
  /** 仅用于清单预览与 AI 智能筛选的短线索，严禁替代 content 参与冷启动建档 */
  preview: z.string().default(''),
  default_selected: z.boolean().default(true),
});

export const BootstrapLoreCatalogSchema = z.object({
  char_key: z.string(),
  char_name: z.string(),
  player_name: z.string().optional(),
  player_persona: z.string().optional(),
  description: z.string(),
  scenario: z.string(),
  opening_text: z.string(),
  entries: z.array(BootstrapLoreCandidateSchema).default([]),
});

export const BootstrapTemplateSchema = z.object({
  char_key: z.string().min(1),
  char_name: z.string().default(''),
  source_hash: z.string().default(''),
  world_baseline: z.string().default(''),
  comm_speed: CommSpeedSchema.optional(),
  story_time: z.string().default(''),
  story_day: z.number().nullable().default(null),
  player_region_id: z.string().nullable().default(null),
  snapshot: WorldSnapshotSchema,
  created_at: z.number(),
});

export const LlmConfigSchema = LlmPresetSchema.extend({
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(256).max(65536).optional(),
});
export const UiThemeSchema = z.enum(['auto', 'jade', 'mist', 'paper', 'cream', 'night']);
export const GlobalSettingsSchema = z.object({
  enabled: z.boolean().default(true), // 全局总开关：关闭后停用一切调用并清理注入
  default_chat_switches: ChatSwitchesSchema.partial().optional(),
  ui_theme: UiThemeSchema.default('auto'), // 界面主题：自适应/青石夜雨/晴岚清蓝/素纸青墨/柔杏暖白/深空柔夜
  llm: LlmPresetSchema.default(() => LlmPresetSchema.parse({})),
  backstage_llm: LlmPresetSchema.optional(), // 可选独立 Stage 2 幕后主脑模型
  director_llm: LlmConfigSchema.optional(),
  director: DirectorSettingsSchema.default(() => DirectorSettingsSchema.parse({})),
  presets: z.record(z.string(), LlmPresetSchema).default({}),
  worldbook_target: WorldbookTargetSchema.default('memory'),
  injection_position: InjectionPositionSchema.default('in_chat'), // 默认聊天流内保护缓存
  injection_depth: z.number().int().min(0).max(20).default(1), // 仅 in_chat 生效
  injection_role: InjectionRoleSchema.default('system'),
  bootstrap_batch_chars: z.number().int().min(10_000).max(300_000).default(60_000), // 冷启动单批预算
  hide_orb: z.boolean().default(false),
  auto_sync: z.boolean().default(false), // 跨端自动增量推送 + 切聊安全自动拉取（冲突时停手）
  memory: MemoryConfigSchema.default({}),
  bootstrap_lore_selection: z.record(z.string(), z.array(z.string())).default({}), // 按卡记忆勾选键
});

/** 导入、同步和清理都必须从指定节点完整回溯到根。重复经过的公共祖先只查一次。 */
export function completeBranchIds(
  revisions: readonly Pick<RevisionHeader, 'rev_id' | 'parent_rev_id'>[],
  head: string | null, additional: readonly string[] = [],
): Set<string> | null {
  const parents = new Map(revisions.map(r => [r.rev_id, r.parent_rev_id]));
  if (parents.size !== revisions.length) return null;
  const ids = new Set<string>();
  for (const start of [head, ...additional]) {
    if (start === null || ids.has(start)) continue;
    const path = new Set<string>();
    let id: string | null = start;
    while (id !== null && !ids.has(id)) {
      const parent = parents.get(id);
      if (!id?.trim() || parent === undefined || path.has(id)) return null;
      path.add(id);
      id = parent;
    }
    for (const key of path) ids.add(key);
  }
  return ids;
}

export const ChatBackupSchema = z
  .object({
    version: z.literal(1),
    exported_at: z.number(),
    chat: ChatMetaSchema,
    revisions: z.array(RevisionSchema),
    memories: z.array(MemoryRecordSchema),
    scenes: z.array(SceneRecordSchema),
    director_ledgers: z.array(DirectorLedgerRecordSchema).optional(),
  })
  .superRefine((data, ctx) => {
    const cid = data.chat.chat_id;
    for (const key of ['revisions', 'memories', 'scenes'] as const) {
      data[key].forEach((row, i) => {
        if (row.chat_id !== cid) ctx.addIssue({
          code: 'custom', path: [key, i, 'chat_id'], message: `${key} chat_id 不属于当前聊天`,
        });
      });
    }
    const valid = completeBranchIds(data.revisions, data.chat.head_rev_id, data.revisions.map(r => r.rev_id));
    const fail = (message: string) => ctx.addIssue({ code: 'custom', message });
    if (!cid.trim()) return fail('备份聊天编号为空');
    if (!valid) return fail('备份头版本或祖先链不完整、循环，或版本编号重复');
    if (!validDirectorLedgers(data.director_ledgers ?? [], cid, valid, data.revisions)) {
      return fail('导演账本聊天、版本或伏笔记录不符');
    }
    const memories = new Set<string>(), scenes = new Set<string>();
    for (const m of data.memories) {
      if (!m.memory_id.trim() || memories.has(m.memory_id)) return fail('备份记忆编号为空或重复');
      if (!valid.has(m.created_rev_id) || m.invalidated_rev_ids.some(id => !valid.has(id))) {
        return fail('备份记忆的创建或失效版本不存在');
      }
      memories.add(m.memory_id);
    }
    for (const s of data.scenes) {
      if (!s.scene_id.trim() || scenes.has(s.scene_id)) return fail('备份纪要编号为空或重复');
      if (!valid.has(s.rev_id)) return fail('备份纪要所属版本不存在');
      scenes.add(s.scene_id);
    }
  });

export const SyncManifestSchema = z.object({
  chat_id: z.string(),
  schema_ver: z.literal([1, 2]),
  head_rev_id: z.string().nullable(),
  cleared: z.literal(true).optional(),
  etag: z.string(),
  parent_etag: z.string().nullable().optional(),
  updated_at: z.number(),
  files: z.object({
    chat_meta: z.string().optional(),
    chat_meta_hash: z.string().optional(),
    /** 非空存档的头快照路径 */
    head_snapshot: z.string().optional(),
    /** 旧版全量修订包路径（仅拉取旧版远端时读取） */
    revisions: z.string().optional(),
    /** 每个修订版的分片路径，文件名为 <rev_id>.json */
    rev_files: z.array(z.string()).optional(),
    /** 本次清单对应修订版内容指纹表（rev_id → hash），用于检测原地编辑后精准重传 */
    rev_hashes: z.record(z.string(), z.string()).optional(),
    memories: z.string(),
    memories_hash: z.string().optional(),
    director_ledgers: z.string().min(1).optional(),
    director_ledgers_hash: z.string().min(1).optional(),
    scenes: z.array(z.string()).default([]),
  }),
}).refine(({ schema_ver, files: f }) => schema_ver === 2
  ? !!f.director_ledgers && !!f.director_ledgers_hash
  : !f.director_ledgers && !f.director_ledgers_hash, 'v2 导演账本清单与协议版本不符');

// ── LLM 边界宽松原语（仅用于 AI 输出解析，6 张存储表保持 100% 严格） ──
function llmStr(fallback = '') {
  return z.preprocess((v) => {
    if (v === null || v === undefined) return fallback;
    if (typeof v === 'string') return v.trim();
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return fallback;
  }, z.string());
}

function llmOptStr() {
  return z.preprocess((v) => {
    if (v === null || v === undefined) return undefined;
    if (typeof v === 'string') {
      const t = v.trim();
      return t === '' ? undefined : t;
    }
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    return undefined;
  }, z.string().optional());
}

function llmStrArr() {
  return z.preprocess((v) => {
    const values = Array.isArray(v) ? v : typeof v === 'string' ? [v] : [];
    return values.flatMap((s) => typeof s === 'string' && s.trim() ? [s.trim()] : []);
  }, z.array(z.string()));
}

function llmOptStrArr() {
  return z.preprocess((v) => v == null ? undefined : v, llmStrArr().optional());
}

function parseLooseNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v === 'string') {
    if (!/^[+-]?\d+(?:\.\d+)?$/.test(v.trim())) return undefined;
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
}

function llmOptNum(min?: number, max?: number) {
  return z.preprocess((v) => {
    const n = parseLooseNumber(v);
    if (n === undefined) return undefined;
    let out = n;
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return out;
  }, z.number().optional());
}

function llmOptInt(min?: number, max?: number) {
  return z.preprocess((v) => {
    const n = parseLooseNumber(v);
    if (n === undefined) return undefined;
    let out = Math.round(n);
    if (min !== undefined && out < min) out = min;
    if (max !== undefined && out > max) out = max;
    return out;
  }, z.number().optional());
}

function llmOptBool() {
  return z.preprocess((v) => {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') {
      const low = v.trim().toLowerCase();
      if (low === 'true' || low === '1' || low === '是') return true;
      if (low === 'false' || low === '0' || low === '否') return false;
    }
    return undefined;
  }, z.boolean().optional());
}

/** 校验公历年月日是否真实存在（拒绝 2025-02-31 静默顺延） */
export function isValidGregorianYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = month === 2 ? (isLeap ? 29 : 28) : MONTH_DAYS_NON_LEAP[month - 1];
  return day <= maxDay;
}

/** 构造安全 UTC 纪元日（修复 JS Date.UTC 对 0~99 年强制加 1900 的百年偏移坑，超界返回 NaN 供上游过滤） */
export function utcDateToEpochDay(year: number, month: number, day: number): number {
  const d = new Date(0);
  d.setUTCFullYear(year, month - 1, day);
  d.setUTCHours(0, 0, 0, 0);
  const ms = d.getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 86_400_000) : Number.NaN;
}

export const CALENDAR_YMD_RE = /(?<!\d)(\d{3,6})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})(?!\d)/;
const STORY_DAY_RE = /(?:第\s*(\d+)\s*[天日]|\bday\s*(\d+)\b(?!:\d{2}))/i;
const DAY_INPUT_RE = new RegExp('^(?:' + CALENDAR_YMD_RE.source + '日?|' + STORY_DAY_RE.source + ')$', 'i');
const WEEKDAY_ZH = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] as const;
const HAS_WEEKDAY_RE = /星期[一二三四五六日天]|周[一二三四五六日天]|礼拜[一二三四五六日天]|\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/i;
/** 仅在明确为 1900~2100 现代公历且原文未标星期时补注星期几；古代/星历/异界/第几天原样不动。 */
export function formatStoryTimeWithWeekday(storyTime: string): string {
  const clean = storyTime.trim();
  if (!clean || HAS_WEEKDAY_RE.test(clean)) return storyTime;
  const m = clean.match(/(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})(?:日|号)?/);
  if (!m) return storyTime;
  const [full, y, mo, d] = [m[0], Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1900 || y > 2100 || !isValidGregorianYmd(y, mo, d)) return storyTime;
  return storyTime.replace(full, `${full}（${WEEKDAY_ZH[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()]}）`);
}

/** 明示纪年优先。只有时分、没有日期时才用纪元日大小推断。 */
export function isCalendarDayMode(time: string | undefined, day: number | null): boolean {
  if (time && CALENDAR_YMD_RE.test(time)) return parseStoryDay(time) !== null;
  if (time && (parseStoryDay(time) !== null || /[年月日历纪]/.test(time))) return false;
  return day !== null && Math.abs(day) > 1000;
}

/** 公历优先于同一句中的「第几天」，提取契约和剧情时钟共用。 */
export function parseStoryDay(text: string, fallbackDay: number | null = null): number | null {
  const date = text.match(CALENDAR_YMD_RE);
  if (date) {
    const [, y, m, d] = date.map(Number);
    const epoch = isValidGregorianYmd(y, m, d) ? utcDateToEpochDay(y, m, d) : NaN;
    return Number.isFinite(epoch) ? epoch : fallbackDay;
  }
  const day = text.match(STORY_DAY_RE);
  const n = day ? Number(day[1] ?? day[2]) : NaN;
  return Number.isSafeInteger(n) ? n : fallbackDay;
}

function llmDay() {
  return z.preprocess((v) => {
    if (typeof v === 'number') return Number.isFinite(v) ? Math.trunc(v) : null;
    if (typeof v !== 'string') return null;
    if (!/^-?\d+$/.test(v.trim())) {
      return DAY_INPUT_RE.test(v.trim()) ? parseStoryDay(v.trim()) : null;
    }
    return Number.isSafeInteger(Number(v)) ? Number(v) : null;
  }, z.number().nullable());
}

function llmEnum<const T extends readonly [string, ...string[]]>(
  values: T,
  fallback: T[number],
  aliases: Record<string, T[number]> = {},
) {
  const allowed = new Set<string>(values);
  return z.preprocess((v) => {
    if (typeof v !== 'string') return fallback;
    const raw = v.trim();
    if (allowed.has(raw)) return raw;
    const low = raw.toLowerCase();
    if (allowed.has(low)) return low;
    if (Object.hasOwn(aliases, raw)) return aliases[raw];
    if (Object.hasOwn(aliases, low)) return aliases[low];
    return fallback;
  }, z.enum(values));
}

function llmOptEnum<const T extends readonly [string, ...string[]]>(
  values: T,
  aliases: Record<string, T[number]> = {},
) {
  const allowed = new Set<string>(values);
  return z.preprocess((v) => {
    if (typeof v !== 'string') return undefined;
    const raw = v.trim();
    if (!raw) return undefined;
    if (allowed.has(raw)) return raw;
    const low = raw.toLowerCase();
    if (allowed.has(low)) return low;
    if (Object.hasOwn(aliases, raw)) return aliases[raw];
    if (Object.hasOwn(aliases, low)) return aliases[low];
    return undefined;
  }, z.enum(values).optional());
}

function llmSafeArray<S extends z.ZodTypeAny>(itemSchema: S) {
  return z.preprocess(
    (v) => (Array.isArray(v) ? v : []),
    z.array(z.unknown()).transform((arr): z.output<S>[] => {
      const out: z.output<S>[] = [];
      for (const item of arr) {
        const res = itemSchema.safeParse(item);
        if (res.success) out.push(res.data);
      }
      return out;
    }),
  );
}

/** 若模型把描述性期限（如“明天”）填进 due_day 且 due_label 为空，无损迁回 due_label */
function normalizeDueObject(v: unknown): unknown {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return v;
  const { due_day, due_label } = v as Record<string, unknown>;
  if (typeof due_label === 'string' && due_label.trim()) return v;
  if (typeof due_day !== 'string' || !due_day.trim() || /^-?\d+$/.test(due_day.trim())) return v;
  return { ...v, due_label: due_day.trim() };
}

const SOURCE_TYPE_ALIASES: Record<string, z.infer<typeof MemorySourceTypeSchema>> = {
  亲历: 'witnessed', 目击: 'witnessed', 听某人说: 'told', 听说: 'told',
  转述: 'told', 推测: 'inferred', 推断: 'inferred', 传闻: 'rumor',
  流言: 'rumor', 系统: 'system',
};

const VISIBILITY_ALIASES: Record<string, z.infer<typeof VisibilitySchema>> = {
  公开: 'public', 保密: 'secret', 私密: 'secret', 隐秘: 'secret',
  暗线: 'secret',
};

const SALIENCE_ALIASES: Record<string, 'milestone' | 'high' | 'normal' | 'low'> = {
  medium: 'normal', mid: 'normal', 一般: 'normal', 重要: 'high',
  关键: 'milestone', 里程碑: 'milestone', 低: 'low',
};

const PRESENCE_ALIASES: Record<string, 'on_scene' | 'mentioned' | 'remote'> = {
  在场: 'on_scene', 同场: 'on_scene', 仅提及: 'mentioned', 提及: 'mentioned',
  远端联络: 'remote', 远端: 'remote', 传讯: 'remote',
};

const ENTITY_KIND_ALIASES: Record<string, z.infer<typeof EntityKindSchema>> = {
  人物: 'npc', 角色: 'npc', 组织: 'faction', 势力: 'faction',
  地区: 'region', 地点: 'region',
};

const THREAD_KIND_ALIASES: Record<string, z.infer<typeof ThreadKindSchema>> = {
  承诺: 'promise', 约定: 'promise', 个人暗线: 'personal_plot', 暗线: 'personal_plot',
  世界暗线: 'world_plot', 日程: 'schedule',
};

const RISK_ALIASES: Record<string, z.infer<typeof RiskLevelSchema>> = {
  低: 'low', 中: 'mid', medium: 'mid', 高: 'high',
};

const TREND_ALIASES: Record<string, 'rising' | 'stable' | 'falling'> = {
  上升: 'rising', 涨: 'rising', 平稳: 'stable', 稳定: 'stable',
  下降: 'falling', 跌: 'falling',
};

const STRENGTH_ALIASES: Record<string, '微' | '小' | '中' | '大'> = {
  轻微: '微', 极微: '微', 轻: '微', tiny: '微',
  较小: '小', small: '小', 中等: '中', 适中: '中',
  medium: '中', 强烈: '大', 强: '大', 重大: '大',
  large: '大',
};

// ── Stage 1 输出契约（唯一看见本轮正文） ─────────────────────
export const StanceEventInputSchema = z.object({
  entity_name: llmStr(),
  kind: llmEnum(['init', 'shift'] as const, 'shift', { 开局: 'init', 变动: 'shift' }),
  direction: llmOptEnum(['拉近', '疏远'] as const, { 涨: '拉近', 亲近: '拉近', 落: '疏远', 降温: '疏远' }),
  strength: llmOptEnum(['微', '小', '中', '大'] as const, STRENGTH_ALIASES),
  init_stage: llmOptEnum(['对立', '提防', '路人', '相熟', '交好', '亲近'] as const),
  impression: llmOptStr(),
  evidence: llmStr(),
});

const GENDER_ALIASES: Record<string, z.infer<typeof EntityGenderSchema>> = {
  女: 'female', 女性: 'female', 女生: 'female', 少女: 'female', woman: 'female', girl: 'female', f: 'female',
  男: 'male', 男性: 'male', 男生: 'male', 少年: 'male', man: 'male', boy: 'male', m: 'male',
  其他: 'other', 非二元: 'other',
};
const ATTACHMENT_ALIASES: Record<string, z.infer<typeof AttachmentStyleSchema>> = {
  安全: 'secure', 安全型: 'secure', 安: 'secure', 焦虑: 'anxious', 焦虑型: 'anxious', 焦: 'anxious',
  回避: 'avoidant', 回避型: 'avoidant', 避: 'avoidant', 混乱: 'disorganized', 混乱型: 'disorganized', 乱: 'disorganized',
};
const INTERACTION_KIND_ALIASES: Record<string, 'private' | 'business' | 'romantic_signal' | 'conflict'> = {
  私人: 'private', 私聊: 'private', 普通私聊: 'private', 日常: 'private',
  公事: 'business', 事务: 'business', 公务: 'business', 点单: 'business', 汇报: 'business',
  暧昧: 'romantic_signal', 暧昧试探: 'romantic_signal', 私约: 'romantic_signal',
  追求: 'romantic_signal', 表白: 'romantic_signal', 约会: 'romantic_signal', 危机相救: 'romantic_signal',
  冲突: 'conflict', 争吵: 'conflict',
};

export const RomanceEventInputSchema = z.object({
  entity_name: llmStr(),
  axis: llmOptEnum(
    ['init', 'affection', 'desire', 'title', 'tags', 'boundary', 'mood', 'rupture', 'reconcile'] as const,
    {
      开局: 'init',
      好感: 'affection',
      情欲: 'desire',
      名分: 'title',
      标签: 'tags',
      底线: 'boundary',
      越界: 'boundary',
      情绪: 'mood',
      吃醋: 'mood',
      冷战: 'mood',
      独处: 'mood',
      破局: 'rupture',
      分手: 'rupture',
      决裂: 'rupture',
      断联: 'rupture',
      breakup: 'rupture',
      和解: 'reconcile',
      弥补: 'reconcile',
    },
  ),
  type: llmStr(),
  direction: llmOptEnum(['up', 'down'] as const, { 上升: 'up', 增加: 'up', 升温: 'up', 拉近: 'up', 下降: 'down', 减少: 'down', 降温: 'down', 疏远: 'down', 回落: 'down' }),
  strength: llmOptEnum(['微', '小', '中', '大'] as const, STRENGTH_ALIASES),
  init_affection_stage: llmOptStr(),
  init_desire_stage: llmOptStr(),
  init_title: llmOptStr(),
  milestone: llmOptStr(),
  attachment_style: llmOptEnum(['secure', 'anxious', 'avoidant', 'disorganized'] as const, ATTACHMENT_ALIASES),
  core_boundary: llmOptStr(),
  impression: llmOptStr(),
  tags: llmStrArr().optional(),
  evidence: llmStr(),
});

export const AutonomousRelationOpInputSchema = z.object({
  entity_name: llmStr(),
  action: llmOptEnum(
    ['cold_war', 'solitude', 'crisis_warning', 'rupture_leave', 'ease_mood'] as const,
    {
      冷战: 'cold_war',
      独处: 'solitude',
      裂痕预警: 'crisis_warning',
      摊牌预警: 'crisis_warning',
      crisis: 'crisis_warning',
      主动离开: 'rupture_leave',
      主动分手: 'rupture_leave',
      breakup: 'rupture_leave',
      rupture: 'rupture_leave',
      缓和: 'ease_mood',
      平复: 'ease_mood',
    },
  ),
  reason: llmStr(),
  attachment_style: llmOptEnum(['secure', 'anxious', 'avoidant', 'disorganized'] as const, ATTACHMENT_ALIASES),
  core_boundary: llmOptStr(),
});

export const PhysiologyEventInputSchema = z.object({
  entity_name: llmStr(),
  kind: llmEnum(['init', 'intercourse', 'emergency_pill', 'awareness', 'birth', 'wean', 'ignore'] as const, 'ignore', {
    初始化: 'init',
    性行为: 'intercourse', 事后药: 'emergency_pill', 紧急避孕药: 'emergency_pill', 事后避孕: 'emergency_pill',
    知晓: 'awareness',
    分娩: 'birth',
    断奶: 'wean',
  }),
  protection: llmOptStr(),
  count: llmOptNum(1, 10).transform((n) => (n !== undefined ? Math.max(1, Math.min(10, Math.round(n))) : 1)),
  awareness: llmOptEnum(['未知', '疑似', '已确认'] as const),
  applicable: llmOptBool(),
  cycle_day: llmOptInt(1, 40),
  evidence: llmStr(),
});

const deadlineInput = {
  due_day: llmDay().optional(),
  due_minute: z.number().int().min(0).max(1439).nullish().catch(null),
  due_label: llmOptStr(),
};

const PromiseInputSchema = z.preprocess(
  normalizeDueObject,
  z.object({
    owner_name: llmStr(),
    title: llmStr(),
    content: llmStr(),
    ...deadlineInput,
  }),
);

export const SocialRelationOpInputSchema = z.object({
  delegation: z.object({
    action: z.enum(['grant', 'revoke']), evidence: z.string().trim().min(1),
  }).optional().catch(undefined),
  from_name: llmStr(),
  to_name: llmStr(),
  relation_type: llmOptStr(),
  summary: llmOptStr(),
  impression: llmOptStr(),
  trust_delta: llmOptNum(-30, 30),
  add_modifier: z.preprocess(
    (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined),
    z
      .object({
        label: llmStr(),
        polarity: llmEnum(['positive', 'negative', 'complex'] as const, 'complex', {
          正面: 'positive',
          恩情: 'positive',
          负面: 'negative',
          心结: 'negative',
          复杂: 'complex',
        }),
        intensity: llmEnum(['微', '小', '中', '大'] as const, '小', STRENGTH_ALIASES),
        ttl_days: llmOptInt(1, 365),
      })
      .optional(),
  ),
  resolve_modifier_label: llmOptStr(),
});

export const KnowledgePropagationInputSchema = z.object({
  memory_id: z.string().trim().min(1),
  from_name: llmStr(),
  to_name: llmStr(),
  medium: llmStr('口头转述'),
  is_public: llmOptBool(),
  distorted_summary: llmOptStr(),
});

export const DialogueLineSchema = z.object({
  speaker_name: z.string().trim().min(1),
  text: z.string().trim().min(1),
});

export const ChronicleEntryInputSchema = z.object({
  major_change: llmOptBool(),
  location: llmOptStr(),
  summary: llmStr(),
  detail: llmOptStr(),
  key_dialogue: z.union([z.string().trim(), llmSafeArray(DialogueLineSchema)]).optional(),
  focal_names: llmStrArr().optional(),
  entity_names: llmStrArr().optional(),
  concepts: llmStrArr().optional(),
  open_hooks: llmStrArr().optional(),
  salience: llmEnum(['milestone', 'high', 'normal', 'low'] as const, 'normal', SALIENCE_ALIASES),
});

const CLUE_KIND_ALIASES: Record<string, z.infer<typeof ClueKindSchema>> = {
  线索: 'clue',
  谜团: 'clue',
  信息差: 'info_gap',
  秘密: 'info_gap',
  误解: 'info_gap',
  伏笔: 'foreshadow',
  悬念: 'foreshadow',
};

const resourceValue = z.union([resourceText, z.number().transform(String)]);
export const ProtagonistUpdateInputSchema = z.object({
  gender: EntityGenderSchema.optional().catch(undefined), identity: llmOptStr(), outfit: llmOptStr(),
  clear_status: llmOptBool(), status: llmOptStr(), status_until_day: llmDay().optional(), status_until_label: llmOptStr(),
  resource_changes: llmSafeArray(StoryResourceSchema.extend({ value: resourceValue.nullable() })).optional(),
  note_resources: z.array(StoryResourceSchema.extend({ value: resourceValue }))
    .refine(rows => new Set(rows.map(row => row.name)).size === rows.length).optional().catch(undefined),
});

export const KeyItemOpInputSchema = z.object({
  op: llmEnum(['upsert', 'remove'] as const, 'upsert', {
    add: 'upsert',
    update: 'upsert',
    新增: 'upsert',
    更新: 'upsert',
    delete: 'remove',
    删除: 'remove',
    移除: 'remove',
    消耗: 'remove',
  }),
  name: llmStr(),
  aliases: llmStrArr().optional(),
  owner: llmOptStr(),
  location: llmOptStr(),
  brief: llmOptStr(),
  detail: llmOptStr(),
  status: llmOptStr(),
  quantity: llmOptInt(0, 999999),
});

export const ClueOpInputSchema = z.object({
  op: llmEnum(['upsert', 'resolve'] as const, 'upsert', {
    add: 'upsert',
    update: 'upsert',
    新增: 'upsert',
    更新: 'upsert',
    delete: 'resolve',
    close: 'resolve',
    remove: 'resolve',
    结案: 'resolve',
    解决: 'resolve',
    删除: 'resolve',
    证伪: 'resolve',
  }),
  clue_id: llmOptStr(),
  title: llmStr(),
  kind: llmOptEnum(['clue', 'info_gap', 'foreshadow'] as const, CLUE_KIND_ALIASES),
  visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
  question: llmOptStr(),
  related_names: llmStrArr().optional(),
  knowers: llmOptStrArr(),
  misinformed: llmOptStrArr(),
  confirmed_facts: llmStrArr().optional(),
  replace_facts: llmOptBool(),
  next_step: llmOptStr(),
  resolution: llmOptStr(),
});

export const ProtagonistSkillOpInputSchema = z.object({
  op: llmEnum(['upsert', 'remove'] as const, 'upsert', {
    add: 'upsert',
    update: 'upsert',
    新增: 'upsert',
    更新: 'upsert',
    升级: 'upsert',
    delete: 'remove',
    删除: 'remove',
    移除: 'remove',
  }),
  name: llmStr(),
  aliases: llmStrArr().optional(),
  kind: llmOptStr(),
  level: llmOptStr(),
  brief: llmOptStr(),
  effect: llmOptStr(),
});

const rumorLocationInput = {
  origin_region_id: z.preprocess((v) => typeof v === 'string' ? v.trim() || undefined : v, z.string().nullish()),
  spread_scope: llmOptEnum(RUMOR_SCOPES, { 本地: 'local', 区域: 'regional', 全域: 'global' }),
  external_sign: llmOptStr(),
};

export const GoalOutcomeSchema = z.object({
  target: z.enum(['current_goal', 'secret_scheme']),
  result: z.enum(['advanced', 'setback', 'redirected']),
  change: z.enum(['resources', 'current_goal', 'secret_scheme']),
  evidence: z.string().trim().min(1),
});

const profileFields = {
  aliases: llmStrArr().optional(),
  gender: llmOptEnum(['female', 'male', 'other'] as const, GENDER_ALIASES),
  attachment_style: llmOptEnum(['secure', 'anxious', 'avoidant', 'disorganized'] as const, ATTACHMENT_ALIASES),
  core_boundary: llmOptStr(),
  appearance: llmOptStr(),
  personality: llmOptStr(),
  background: llmOptStr(),
  age: llmOptStr(),
  birth_date: llmOptStr(),
  speech_habit: llmOptStr(),
};

const actorUpdate = {
  name: llmStr(),
  doing: llmOptStr(),
  mood_state: llmOptStr(),
  next_intent: llmOptStr(),
  current_goal: llmOptStr(),
  goal_outcome: GoalOutcomeSchema.optional().catch(undefined),
  inner_burden: llmOptStr(),
  anomaly_trace: llmOptStr(),
  resources: llmOptStr(),
  location_detail: llmOptStr(),
  afterglow_note: llmOptStr(),
  add_scar: llmOptStr(),
};

export const Stage1OutputSchema = z.object({
  story_time: llmStr(),
  time_span_hours: llmOptNum(0),
  days_elapsed: llmOptNum(),
  weather: llmOptStr(),
  player_location: llmStr(),
  player_gender: EntityGenderSchema.optional().catch(undefined),
  continuation_ops: llmSafeArray(z.object({
    op: z.enum(['add', 'keep', 'wait', 'completed', 'invalidated']),
    point_id: llmOptStr(),
    text: llmOptStr(),
    condition: llmOptStr(),
    evidence: z.string().trim().optional().catch(undefined),
  })),
  /** 主角动态变化（仅发生变化时填写对应字段，未变省略） */
  protagonist_update: ProtagonistUpdateInputSchema.optional().catch(undefined),
  item_ops: llmSafeArray(KeyItemOpInputSchema),
  clue_ops: llmSafeArray(ClueOpInputSchema),
  skill_ops: llmSafeArray(ProtagonistSkillOpInputSchema),
  presence_map: llmSafeArray(
    z.object({
      name: llmStr(),
      mode: llmEnum(['on_scene', 'mentioned', 'remote'] as const, 'mentioned', PRESENCE_ALIASES),
      interaction_kind: llmOptEnum(
        ['private', 'business', 'romantic_signal', 'conflict'] as const,
        INTERACTION_KIND_ALIASES,
      ),
    }),
  ),
  new_entities: llmSafeArray(
    z.object({
      name: llmStr(),
      kind: llmEnum(['npc', 'faction', 'region'] as const, 'npc', ENTITY_KIND_ALIASES),
      ...profileFields,
      identity_anchor: llmStr(),
      parent_name: llmOptStr(),
      region_name: llmOptStr(),
      location_detail: llmOptStr(),
      current_goal: llmOptStr(),
      inner_burden: llmOptStr(),
      resources: llmOptStr(),
      situation: llmOptStr(),
      controller: llmOptStr(),
      faction_goal: llmOptStr(),
      doctrine: llmOptStr(),
      leverage: llmOptStr(),
      leader_name: llmOptStr(),
      territory: llmOptStr(),
      external_relations: llmOptStr(),
      adjacent_names: llmStrArr().optional(),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      name_provisional: llmOptBool(),
    }),
  ),
  entity_renames: llmSafeArray(
    z.object({
      from_name: llmStr(),
      to_name: llmStr(),
    }),
  ),
  on_scene_updates: llmSafeArray(
    z.object({
      ...actorUpdate,
      at_player_location: llmOptBool(),
      region_name: llmOptStr(),
      attire_items: llmOptStr(),
      injury_stamina: llmOptStr(),
      ...profileFields,
      identity_anchor: llmOptStr(),
      situation: llmOptStr(),
      controller: llmOptStr(),
      faction_goal: llmOptStr(),
      doctrine: llmOptStr(),
      leverage: llmOptStr(),
      leader_name: llmOptStr(),
      territory: llmOptStr(),
      external_relations: llmOptStr(),
      adjacent_names: llmStrArr().optional(),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      reveal_note: llmOptStr(),
    }),
  ),
  /** 本轮正面剧情纪要（无实质进展可留空/省略） */
  chronicle_entry: z.preprocess(
    (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : undefined),
    ChronicleEntryInputSchema.optional(),
  ),
  new_promises: llmSafeArray(PromiseInputSchema),
  resolved_promise_ids: llmSafeArray(
    z.object({
      thread_id: llmStr(),
      status: llmOptEnum(PROMISE_ACTIONS, {
        已完成: 'completed', 履约: 'completed', 已作废: 'cancelled', 取消: 'cancelled',
        改期: 'rescheduled', 延期: 'rescheduled',
      }),
      ...deadlineInput,
      result: llmStr(),
    }),
  ),
  stance_events: llmSafeArray(StanceEventInputSchema),
  romance_events: llmSafeArray(RomanceEventInputSchema),
  social_relation_ops: llmSafeArray(SocialRelationOpInputSchema),
  knowledge_propagations: llmSafeArray(KnowledgePropagationInputSchema),
  physiology_events: llmSafeArray(PhysiologyEventInputSchema),
  memory_events: llmSafeArray(
    z.object({
      major_change: llmOptBool(),
      owner_names: llmStrArr(),
      speaker_name: llmOptStr(),
      medium: llmOptStr(),
      entity_names: llmStrArr(),
      focal_names: llmStrArr().optional(),
      concepts: llmStrArr().optional(),
      open_hooks: llmStrArr().optional(),
      summary: llmStr(),
      source_type: llmOptEnum(['witnessed', 'told', 'inferred', 'rumor', 'system'] as const, SOURCE_TYPE_ALIASES)
        .pipe(MemorySourceTypeSchema),
      source_detail: llmStr(),
      salience: llmEnum(['milestone', 'high', 'normal', 'low'] as const, 'normal', SALIENCE_ALIASES),
      supersedes_id: llmOptStr(),
    }),
  ),
  world_ripples: llmSafeArray(
    z.object({
      title: llmStr(),
      content: llmStr(),
      visibility: llmEnum(['public', 'secret'] as const, 'public', VISIBILITY_ALIASES),
      channels: llmStrArr(),
      mutated_text: llmOptStr(),
      ...rumorLocationInput,
    }),
  ),
  deceased_reports: llmSafeArray(
    z.object({
      name: llmStr(),
      deceased_at: llmStr(),
      reason: llmStr(),
    }),
  ),
});

// ── Stage 2 commit_world_delta 参数契约（物理隔离） ───────────
const optionalReference = z.preprocess(
  v => v === null ? null : typeof v === 'string' ? v.trim() || undefined : undefined,
  z.string().nullish(),
);

const ThreadOpInputSchema = z.preprocess(
  normalizeDueObject,
  z.object({
    op: llmEnum(['add', 'update', 'complete', 'cancel'] as const, 'update', {
      create: 'add',
      新增: 'add',
      更新: 'update',
      完成: 'complete',
      取消: 'cancel',
    }),
    thread_id: llmOptStr(),
    kind: llmOptEnum(['promise', 'personal_plot', 'world_plot', 'schedule'] as const, THREAD_KIND_ALIASES),
    owner_id: optionalReference,
    location_region_id: optionalReference,
    title: llmOptStr(),
    content: llmOptStr(),
    visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
    catalyst: llmOptStr(),
    due_day: llmDay().optional(),
    due_label: llmOptStr(),
    missed_outcome: llmOptStr(),
    risk_level: llmOptEnum(['low', 'mid', 'high'] as const, RISK_ALIASES),
    clock_steps: llmOptInt(2, 12),
    clock_delta: llmOptInt(-4, 4),
    external_sign: llmOptStr(),
    result: llmOptStr(),
  }),
);

export const FACTION_DECISION_CONCEPT = '组织决策';
export const FactionDecisionSchema = z.object({
  faction_id: z.string().trim().min(1),
  actor_id: z.string().trim().min(1),
  evidence: z.string().trim().min(1),
});

export const WorldDeltaSchema = z.object({
  faction_decisions: llmSafeArray(FactionDecisionSchema).optional(),
  narrative_note: llmStr(),
  focal_highlights: llmStrArr(),
  voice_snippets: llmSafeArray(
    z.object({ entity_name: llmStr(), text: llmStr() }),
  ),
  entity_updates: llmSafeArray(
    z.object({
      entity_id: llmOptStr(),
      ...actorUpdate,
      secret_scheme: llmOptStr(),
      clear_secret_scheme: llmOptBool(),
      location_region_id: optionalReference,
      doctrine: llmOptStr(),
      leverage: llmOptStr(),
      faction_goal: llmOptStr(),
      territory: llmOptStr(),
      leader_name: llmOptStr(),
      external_relations: llmOptStr(),
      situation: llmOptStr(),
      controller: llmOptStr(),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      reveal_note: llmOptStr(),
      proactive_reach: z.preprocess(
        (v) => {
          if (v === undefined || v === '') return undefined;
          if (v === null || v === false) return null;
          if (typeof v === 'object' && !Array.isArray(v)) {
            const msg = String((v as Record<string, unknown>).message ?? '').trim();
            if (!msg) return undefined;
            return v;
          }
          return undefined;
        },
        z.object({ medium: llmStr(), message: llmStr() }).nullable().optional(),
      ),
    }),
  ),
  thread_ops: llmSafeArray(ThreadOpInputSchema),
  metric_ops: llmSafeArray(
    z.object({
      metric_id: llmOptStr(),
      personal_owner: llmOptStr(),
      name: llmStr(),
      kind: llmEnum(['pressure', 'growth'] as const, 'pressure', { 压力: 'pressure', 积累: 'growth' }),
      delta: llmOptNum(),
      value: llmOptNum(0, 100),
      trend: llmOptEnum(['rising', 'stable', 'falling'] as const, TREND_ALIASES),
      region_id: optionalReference,
      faction_id: optionalReference,
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      rationale: llmStr(),
    }),
  ),
  rumor_ops: llmSafeArray(
    z.object({
      op: llmEnum(['add', 'mutate', 'adopt'] as const, 'add'),
      rumor_id: llmOptStr(),
      core_fact: llmOptStr(),
      mutated_text: llmOptStr(),
      channels: llmStrArr().optional(),
      earliest_reveal_day: llmDay().optional(),
      ttl_days: llmOptNum(1),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      ...rumorLocationInput,
    }),
  ),
  disclosure_ops: llmSafeArray(
    z.object({
      subject_id: llmStr(),
      relation: llmEnum(['实为', '曝光为', '隶属真相'] as const, '实为'),
      object_id: llmStr(),
      reveal_order: llmOptInt(0),
    }),
  ),
  memory_appends: llmSafeArray(
    z.object({
      major_change: llmOptBool(),
      owner_ids: llmStrArr(),
      entity_ids: llmStrArr(),
      focal_entity_ids: llmStrArr().optional(),
      concepts: llmStrArr(),
      open_hooks: llmStrArr().optional(),
      summary: llmStr(),
      full_text: llmOptStr(),
      source_type: llmEnum(
        ['witnessed', 'told', 'inferred', 'rumor', 'system'] as const,
        'inferred',
        SOURCE_TYPE_ALIASES,
      ),
      source_detail: llmStr(),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      is_fallible: llmOptBool(),
      salience: llmEnum(['milestone', 'high', 'normal', 'low'] as const, 'normal', SALIENCE_ALIASES),
      supersedes_id: llmOptStr(),
    }),
  ),
  reflections: llmSafeArray(
    z.object({
      entity_id: llmStr(),
      trigger: llmStr(),
      insight: llmStr(),
    }),
  ),
  social_relation_ops: llmSafeArray(SocialRelationOpInputSchema),
  autonomous_relation_ops: llmSafeArray(AutonomousRelationOpInputSchema),
  knowledge_propagations: llmSafeArray(KnowledgePropagationInputSchema),
  clue_ops: llmSafeArray(ClueOpInputSchema),
  faction_turn_ran: llmOptBool(),
});

// ── 世界冷启动（Bootstrap）输出契约 ───────────────────────────
export const BootstrapBatchOutputSchema = z.object({
  world_baseline_fragment: llmStr(),
  comm_speed: CommSpeedSchema.optional().catch(undefined),
  initial_story_time: llmOptStr(),
  player_location: llmOptStr(),
  regions: llmSafeArray(
    z.object({
      name: llmStr(),
      aliases: llmStrArr().optional(),
      parent_name: llmOptStr(),
      identity_anchor: llmStr(),
      appearance: llmOptStr(),
      background: llmOptStr(),
      situation: llmOptStr(),
      controller: llmOptStr(),
      external_relations: llmOptStr(),
      adjacent_names: llmStrArr().optional(),
      location_detail: llmOptStr(),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
    }),
  ),
  factions: llmSafeArray(
    z.object({
      name: llmStr(),
      aliases: llmStrArr().optional(),
      parent_name: llmOptStr(),
      region_name: llmOptStr(),
      identity_anchor: llmStr(),
      appearance: llmOptStr(),
      background: llmOptStr(),
      faction_goal: llmOptStr(),
      doing: llmOptStr(),
      mood_state: llmOptStr(),
      doctrine: llmOptStr(),
      leverage: llmOptStr(),
      territory: llmOptStr(),
      leader_name: llmOptStr(),
      external_relations: llmOptStr(),
      location_detail: llmOptStr(),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
    }),
  ),
  npcs: llmSafeArray(
    z.object({
      name: llmStr(),
      ...profileFields,
      identity_anchor: llmStr(),
      current_goal: llmOptStr(),
      inner_burden: llmOptStr(),
      secret_scheme: llmOptStr(),
      resources: llmOptStr(),
      attire_items: llmOptStr(),
      location_detail: llmOptStr(),
      region_name: llmOptStr(),
      appeared_in_opening: llmOptBool(),
    }),
  ),
  initial_relations: llmSafeArray(
    z.object({
      from_name: llmStr(), to_name: llmStr(), relation_type: llmStr(), summary: llmStr(),
      stance_stage: llmOptEnum(['对立', '提防', '路人', '相熟', '交好', '亲近'] as const),
    }),
  ),
  initial_threads: llmSafeArray(
    z.object({
      kind: llmEnum(['promise', 'personal_plot', 'world_plot', 'schedule'] as const, 'world_plot', THREAD_KIND_ALIASES),
      owner_name: llmOptStr(),
      title: llmStr(),
      content: llmStr(),
      visibility: llmEnum(['public', 'secret'] as const, 'public', VISIBILITY_ALIASES),
      catalyst: llmOptStr(),
      ...deadlineInput,
      clock_steps: llmOptInt(2, 12),
      clock_progress: llmOptInt(0, 12),
      external_sign: llmOptStr(),
    }),
  ),
  initial_metrics: llmSafeArray(
    z.object({
      personal_owner: llmOptStr(),
      name: llmStr(),
      kind: llmEnum(['pressure', 'growth'] as const, 'pressure', { 压力: 'pressure', 积累: 'growth' }),
      value: llmOptNum(0, 100),
      trend: llmEnum(['rising', 'stable', 'falling'] as const, 'stable', TREND_ALIASES),
      visibility: llmEnum(['public', 'secret'] as const, 'public', VISIBILITY_ALIASES),
      rationale: llmStr(),
    }),
  ),
  initial_rumors: llmSafeArray(
    z.object({
      core_fact: llmStr(),
      mutated_text: llmOptStr(),
      channels: llmStrArr().optional(),
      visibility: llmEnum(['public', 'secret'] as const, 'public', VISIBILITY_ALIASES),
    }),
  ),
  protagonist: ProtagonistUpdateInputSchema.optional().catch(undefined),
  initial_items: llmSafeArray(
    z.object({
      name: llmStr(),
      aliases: llmStrArr().optional(),
      owner: llmOptStr(),
      location: llmOptStr(),
      brief: llmOptStr(),
      detail: llmOptStr(),
      status: llmOptStr(),
      quantity: llmOptInt(0, 999999),
    }),
  ).optional(),
  initial_clues: llmSafeArray(
    z.object({
      title: llmStr(),
      kind: llmOptEnum(['clue', 'info_gap', 'foreshadow'] as const, CLUE_KIND_ALIASES),
      visibility: llmOptEnum(['public', 'secret'] as const, VISIBILITY_ALIASES),
      question: llmStr(),
      related_names: llmStrArr().optional(),
      knowers: llmStrArr().optional(),
      misinformed: llmStrArr().optional(),
      confirmed_facts: llmStrArr().optional(),
      next_step: llmOptStr(),
    }),
  ).optional(),
  initial_skills: llmSafeArray(
    z.object({
      name: llmStr(),
      aliases: llmStrArr().optional(),
      kind: llmOptStr(),
      level: llmOptStr(),
      brief: llmOptStr(),
      effect: llmOptStr(),
    }),
  ).optional(),
});

// ── 类型全部由 Zod 推导 ──────────────────────────────────────
export type EntityKind = z.infer<typeof EntityKindSchema>;
export type EntityStatus = z.infer<typeof EntityStatusSchema>;
export type SimTier = z.infer<typeof SimTierSchema>;
export type MemoryKind = z.infer<typeof MemoryKindSchema>;
export type MemorySourceType = z.infer<typeof MemorySourceTypeSchema>;
export type ThreadKind = z.infer<typeof ThreadKindSchema>;
export type ThreadStatus = z.infer<typeof ThreadStatusSchema>;
export type Visibility = z.infer<typeof VisibilitySchema>;
export type RumorStatus = z.infer<typeof RumorStatusSchema>;
export type RiskLevel = z.infer<typeof RiskLevelSchema>;
export type RomanceTemperament = z.infer<typeof RomanceTemperamentSchema>;
export type EntityGender = z.infer<typeof EntityGenderSchema>;
export type AttachmentStyle = z.infer<typeof AttachmentStyleSchema>;
export type RomanceMode = z.infer<typeof RomanceModeSchema>;
export type RomanceTargetGender = z.infer<typeof RomanceTargetGenderSchema>;
export type RelationEmotionState = z.infer<typeof RelationEmotionStateSchema>;
export type AutonomyMode = z.infer<typeof AutonomyModeSchema>;
export type CommSpeed = z.infer<typeof CommSpeedSchema>;
export type ChatSwitches = z.infer<typeof ChatSwitchesSchema>;
export type ChatMeta = z.infer<typeof ChatMetaSchema>;
export type EntityState = z.infer<typeof EntityStateSchema>;
export type PhysiologyMeta = z.infer<typeof PhysiologyMetaSchema>;
export type EntityRecord = z.infer<typeof EntityRecordSchema>;
export type WorldMetric = z.infer<typeof WorldMetricSchema>;
export type ThreadRecord = z.infer<typeof ThreadRecordSchema>;
export type RelationPoint = z.infer<typeof RelationPointSchema>;
export type RelationModifier = z.infer<typeof RelationModifierSchema>;
export type RelationEdge = z.infer<typeof RelationEdgeSchema>;
export type RumorRecord = z.infer<typeof RumorRecordSchema>;
export type DisclosureEdge = z.infer<typeof DisclosureEdgeSchema>;
export type ProtagonistState = z.infer<typeof ProtagonistStateSchema>;
export const activeResourceNote = (p: ProtagonistState) =>
  !p.resource_note_reviewed && !p.resource_note_exclusions && !p.resource_fields && !p.story_resources?.length ? p.resources : '';
export type KeyItemRecord = z.infer<typeof KeyItemRecordSchema>;
export type ClueKind = z.infer<typeof ClueKindSchema>;
export type ClueRecord = z.infer<typeof ClueRecordSchema>;
export type ProtagonistSkill = z.infer<typeof ProtagonistSkillSchema>;
export type WorldSnapshot = z.infer<typeof WorldSnapshotSchema>;
export type Revision = z.infer<typeof RevisionSchema>;
/** 轻量修订版目录头（不含大体积 snapshot，用于版本树寻址、祖先链与历史列表展示） */
export type RevisionHeader = Omit<Revision, 'snapshot'>;

export function extractRevisionHeader(rev: Revision): RevisionHeader {
  return {
    rev_id: rev.rev_id,
    chat_id: rev.chat_id,
    floor: rev.floor,
    swipe_id: rev.swipe_id,
    parent_rev_id: rev.parent_rev_id,
    story_time: rev.story_time,
    story_day: rev.story_day,
    story_order: rev.story_order,
    floor_content_hash: rev.floor_content_hash,
    player_region_id: rev.player_region_id,
    stage1_ok: rev.stage1_ok,
    stage2_status: rev.stage2_status,
    created_at: rev.created_at,
  };
}
export type PropagationHop = z.infer<typeof PropagationHopSchema>;
export type MemoryRecord = z.infer<typeof MemoryRecordSchema>;

/** 整楼纪要供叙事回顾。人物知识只来自单项记录或玩家明确授权的手动补录。 */
export function isNarrativeRecord(m: MemoryRecord): boolean {
  return m.kind === 'chronicle' && m.source_type !== 'told' && !m.propagation_path.length;
}
export function effectiveMemoryKind(m: MemoryRecord): MemoryKind {
  return m.kind === 'chronicle' && !isNarrativeRecord(m) ? 'episodic' : m.kind;
}
export function isUncertainMemory(m: MemoryRecord): boolean {
  return !!m.is_fallible || m.kind === 'rumor' || m.source_type === 'rumor' || m.source_type === 'inferred';
}
export type MemoryVector = z.infer<typeof MemoryVectorSchema>;
export type ManualPhysiologyPatch = { mode: 'clear' | 'inapplicable' | 'cycle' | 'ovulation' | 'pregnant' | 'lactation'; weeks?: number; awareness?: '未知' | '疑似' | '已确认'; months?: number };
export type SceneRecord = z.infer<typeof SceneRecordSchema>;
export type TokenUsage = z.infer<typeof TokenUsageSchema>;
export type RunTrace = z.infer<typeof RunTraceSchema>;
export type WorldbookTarget = z.infer<typeof WorldbookTargetSchema>;
export type InjectionPosition = z.infer<typeof InjectionPositionSchema>;
export type InjectionRole = z.infer<typeof InjectionRoleSchema>;
export type BootstrapLoreSourceKind = z.infer<typeof BootstrapLoreSourceKindSchema>;
export type BootstrapLoreCandidate = z.infer<typeof BootstrapLoreCandidateSchema>;
export type BootstrapLoreCatalog = z.infer<typeof BootstrapLoreCatalogSchema>;
export type BootstrapTemplate = z.infer<typeof BootstrapTemplateSchema>;
export type LlmPreset = z.infer<typeof LlmPresetSchema>;
export type LlmConfig = z.infer<typeof LlmConfigSchema>;
export type EmbeddingConfig = z.infer<typeof EmbeddingConfigSchema>;
export type LlmRerankConfig = z.infer<typeof LlmRerankConfigSchema>;
export type DecisionsConfig = z.infer<typeof DecisionsConfigSchema>;
export type MemoryRuntimeConfig = z.infer<typeof MemoryConfigSchema>;
export type UiTheme = z.infer<typeof UiThemeSchema>;
export type GlobalSettings = z.infer<typeof GlobalSettingsSchema>;
export type ChatBackup = z.infer<typeof ChatBackupSchema>;
export type SyncManifest = z.infer<typeof SyncManifestSchema>;
export type StanceEventInput = z.infer<typeof StanceEventInputSchema>;
export type RomanceEventInput = z.infer<typeof RomanceEventInputSchema>;
export type AutonomousRelationOpInput = z.infer<typeof AutonomousRelationOpInputSchema>;
export type SocialRelationOpInput = z.infer<typeof SocialRelationOpInputSchema>;
export type KnowledgePropagationInput = z.infer<typeof KnowledgePropagationInputSchema>;
export type ChronicleEntryInput = z.infer<typeof ChronicleEntryInputSchema>;
export type ProtagonistUpdateInput = z.infer<typeof ProtagonistUpdateInputSchema>;
export type KeyItemOpInput = z.infer<typeof KeyItemOpInputSchema>;
export type ClueOpInput = z.infer<typeof ClueOpInputSchema>;
export type ProtagonistSkillOpInput = z.infer<typeof ProtagonistSkillOpInputSchema>;
export type PhysiologyEventInput = z.infer<typeof PhysiologyEventInputSchema>;
export type Stage1Output = z.infer<typeof Stage1OutputSchema>;
export type WorldDelta = z.infer<typeof WorldDeltaSchema>;
export type BootstrapBatchOutput = z.infer<typeof BootstrapBatchOutputSchema>;

// ── 工厂与轻量确定性指纹 ─────────────────────────────────────
export function createDefaultChatMeta(chatId: string, title = chatId, defaultSwitches?: Partial<ChatSwitches>): ChatMeta {
  return ChatMetaSchema.parse({
    chat_id: chatId, title,
    switches: ChatSwitchesSchema.parse(defaultSwitches ?? {}),
    updated_at: Date.now(),
  });
}

export function createEmptySnapshot(): WorldSnapshot {
  return WorldSnapshotSchema.parse({});
}

export function cloneSnapshot(snapshot: WorldSnapshot): WorldSnapshot {
  return structuredClone(snapshot);
}

/** 判断原保密实体是否属于「近期刚刚曝光/浮出水面」（窗口：近 3 楼且近 2 剧情日内），用于提醒主 AI 演出初闻/震惊反应 */
export function isEntityRecentlyRevealed(
  e: Pick<EntityRecord, 'visibility' | 'revealed_at_floor' | 'revealed_at_day'>,
  currentFloor: number,
  currentDay: number | null,
): boolean {
  if (e.visibility === 'secret') return false;
  if (e.revealed_at_floor == null) return false;
  if (currentFloor < e.revealed_at_floor || currentFloor - e.revealed_at_floor > 3) return false;
  if (
    e.revealed_at_day != null &&
    currentDay != null &&
    (currentDay < e.revealed_at_day || currentDay - e.revealed_at_day > 2)
  ) {
    return false;
  }
  return true;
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

let idSeq = 0;
export function makeId(prefix: string): string {
  idSeq = (idSeq + 1) & 0xffff;
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : `${Math.random().toString(36).slice(2, 8)}${Math.random().toString(36).slice(2, 6)}`;
  return `${prefix}_${Date.now().toString(36)}_${idSeq.toString(36)}_${rand}`;
}

const MONTH_DAYS_NON_LEAP = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

export function parseGregorianYmd(text?: string): { year: number; month: number; day: number } | null {
  const s = String(text ?? '').trim();
  if (!s) return null;
  const m = s.match(/(\d{4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})/);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 100 || year > 9999 || !isValidGregorianYmd(year, month, day)) return null;
  return { year, month, day };
}

function parseMonthDayOnly(text?: string): { month: number; day: number } | null {
  const s = String(text ?? '').trim();
  if (!s || /\d{4}/.test(s)) return null;
  const m = s.match(/(?:^|\D)(\d{1,2})\s*[-/月.]\s*(\d{1,2})(?:\s*日|号|$|\D)/);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > (month === 2 ? 29 : MONTH_DAYS_NON_LEAP[month - 1])) {
    return null;
  }
  return { month, day };
}

function parseExactNumericAge(ageText?: string): number | null {
  const s = String(ageText ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(?:约|大约|年约|现年|age\s*)?(\d{1,3})\s*(?:周岁|岁|years?\s*old|yo|y\/o)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0 && n <= 150 ? n : null;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 进行中约定的 result 表示本次确认的进展，完成后由最终结果替换。 */
export function formatThreadContent(t: ThreadRecord): string {
  return t.kind === 'promise' && t.status === 'active' && t.result
    ? '原约「' + t.content + '」｜当前进展（以此为准）' + t.result
    : t.content;
}

/** 手动调格和幕后推进共用同一条满格、回退规则。 */
export function threadClockPatch(t: ThreadRecord, progress: number, steps: number) {
  const clock_progress = Math.max(0, Math.min(steps, progress));
  const status: ThreadStatus = clock_progress === steps ? 'converging'
    : t.status === 'converging' ? 'active' : t.status;
  return { clock_steps: steps, clock_progress, status };
}

/** 仅接受 24 小时制时间。说明文字与相对日期一律由模型结合剧情判定。 */
export function parseClockMinutes(text: string): number | null {
  const clock = text.trim().match(/(?:^|[T\s])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return clock ? Number(clock[1]) * 60 + Number(clock[2]) : null;
}

export function deadlineFields(t: ThreadRecord, calendar: boolean) {
  const day = t.due_day;
  const date = day == null ? null : new Date(day * 86_400_000);
  const minute = t.due_minute;
  return {
    day: calendar
      ? date && Number.isFinite(date.getTime()) ? date.toISOString().split('T')[0] : ''
      : String(day ?? ''),
    clock: day == null || minute == null ? '' : `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`,
  };
}

/** 同时给出原约和锚定的最终期限，避免次日把「明天」又往后推一天。 */
export function formatPromiseTime(t: ThreadRecord): string {
  const label = t.due_label ? `「${t.due_label}」` : '';
  if (t.due_day === null) return label;
  const calendar = isCalendarDayMode(t.last_progress_time, t.due_day);
  const { day, clock } = deadlineFields(t, calendar);
  const deadline = (calendar ? day : `第${day}天`) + (clock ? ' ' + clock : '');
  return '（截至' + deadline + (label && deadline !== t.due_label ? '，立约时说' + label : '') + '）';
}

/**
 * 按年龄与当前公历时刻确定性推导出生日期（YYYY-MM-DD）：
 * - 已有完整 YYYY-MM-DD 生日直接规范化保留；
 * - 已有 MM-DD 生日且有确切数字年龄 → 结合 storyTime 自动补全准确出生年份；
 * - 无生日但有确切数字年龄与公历 storyTime → 用 seedKey 确定性均匀散列到全年 365 天（避免模型扎堆同一天生日）；
 * - 模糊年纪（如“三十出头”）或无公历纪年世界 → 保持原样不编造假年份。
 */
export function deriveBirthDateFromAge(
  ageText: string | undefined,
  existingBirthDate: string | undefined,
  storyTime: string | undefined,
  seedKey: string,
): string | undefined {
  const cleanBirth = String(existingBirthDate ?? '').trim();
  const fullBirth = parseGregorianYmd(cleanBirth);
  if (fullBirth) {
    return `${String(fullBirth.year).padStart(4, '0')}-${pad2(fullBirth.month)}-${pad2(fullBirth.day)}`;
  }

  const story = parseGregorianYmd(storyTime);
  const ageNum = parseExactNumericAge(ageText);
  const mdOnly = parseMonthDayOnly(cleanBirth);

  if (mdOnly) {
    if (story && ageNum !== null) {
      const passed =
        mdOnly.month < story.month || (mdOnly.month === story.month && mdOnly.day <= story.day);
      const birthYear = story.year - ageNum - (passed ? 0 : 1);
      if (birthYear >= 100) {
        const safeDay =
          mdOnly.month === 2 && mdOnly.day === 29 && !isValidGregorianYmd(birthYear, 2, 29)
            ? 28
            : mdOnly.day;
        return `${String(birthYear).padStart(4, '0')}-${pad2(mdOnly.month)}-${pad2(safeDay)}`;
      }
    }
    return `${pad2(mdOnly.month)}-${pad2(mdOnly.day)}`;
  }

  if (story && ageNum !== null) {
    const hashNum = parseInt(hashText(seedKey), 16);
    let dayOfYear = Math.abs(hashNum) % 365;
    let month = 1;
    for (let i = 0; i < MONTH_DAYS_NON_LEAP.length; i++) {
      if (dayOfYear < MONTH_DAYS_NON_LEAP[i]) {
        month = i + 1;
        break;
      }
      dayOfYear -= MONTH_DAYS_NON_LEAP[i];
    }
    const day = dayOfYear + 1;
    const passed = month < story.month || (month === story.month && day <= story.day);
    const birthYear = story.year - ageNum - (passed ? 0 : 1);
    if (birthYear >= 100) {
      return `${String(birthYear).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
    }
  }

  return cleanBirth || undefined;
}

/** 根据出生日期与当前剧情时刻动态计算精确年龄（跨生日自动长一岁；无公历时回退 age 文本） */
export function computeDisplayAge(birthDate: string | undefined, storyTime: string | undefined, fallbackAge?: string): string {
  const b = parseGregorianYmd(birthDate);
  const s = parseGregorianYmd(storyTime);
  if (b && s) {
    const months = (s.year - b.year) * 12 + (s.month - b.month) - (s.day < b.day ? 1 : 0);
    const yrs = Math.floor(months / 12);
    if (yrs > 0 && yrs <= 200) return `${yrs}岁`;
    if (yrs === 0) {
      if (months >= 1) return `${months}个月`;
      const days = utcDateToEpochDay(s.year, s.month, s.day) - utcDateToEpochDay(b.year, b.month, b.day);
      return days > 0 ? `${days}天` : '刚出生';
    }
  }
  return String(fallbackAge ?? '').trim();
}

/** 计算距下次公历生日的临近提醒（0天=今日生日，1~3天=X天后生日，其余返回空串；兼容跨年与闰日） */
export function computeBirthdayReminder(
  birthDate: string | undefined,
  storyTime: string | undefined,
): string {
  const s = parseGregorianYmd(storyTime);
  if (!s) return '';
  const bFull = parseGregorianYmd(birthDate);
  const bMd = bFull ? { month: bFull.month, day: bFull.day } : parseMonthDayOnly(birthDate);
  if (!bMd) return '';
  const safeDay = (yr: number, mo: number, dy: number): number => {
    if (mo === 2 && dy === 29) {
      const leap = (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0;
      return leap ? 29 : 28;
    }
    return dy;
  };
  const utcMs = (yr: number, mo: number, dy: number) => Date.UTC(yr, mo - 1, dy);
  const todayMs = utcMs(s.year, s.month, s.day);
  let targetMs = utcMs(s.year, bMd.month, safeDay(s.year, bMd.month, bMd.day));
  if (targetMs < todayMs) {
    targetMs = utcMs(s.year + 1, bMd.month, safeDay(s.year + 1, bMd.month, bMd.day));
  }
  const diffDays = Math.round((targetMs - todayMs) / 86_400_000);
  if (diffDays === 0) return '今日生日';
  if (diffDays > 0 && diffDays <= 3) return `${diffDays}天后生日`;
  return '';
}

// ── 跨层共享领域契约纯函数（SSOT：rules / memory / projection / director-bridge 共用） ──

/** 统一三态恋爱激活判定（单一事实源，仅认 romance_mode === 'on'） */
export function isEntityRomanceActive(
  entity: Pick<EntityRecord, 'romance_mode'> | null | undefined,
): boolean {
  return entity?.romance_mode === 'on';
}

/** 构造历史暂代名合并 ID → 当前主实体 ID 映射表（支持多级合并链，零原地改写历史记忆） */
export function buildEntityCanonicalMap(entities: readonly EntityRecord[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const e of entities) {
    if (e.status === 'archived') continue;
    for (const oldId of e.merged_from_ids ?? []) {
      if (oldId && oldId !== e.entity_id) map.set(oldId, e.entity_id);
    }
  }
  // 路径压缩（防多跳合并链）
  for (const [k, v] of map) {
    let cur = v;
    const seen = new Set<string>([k]);
    while (map.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = map.get(cur)!;
    }
    map.set(k, cur);
  }
  return map;
}

/** 将实体 ID 归一化到合并后的当前主实体 ID */
export function canonicalizeEntityId(
  id: string,
  canonicalMap: ReadonlyMap<string, string>,
): string {
  return canonicalMap.get(id) ?? id;
}

/** 将一组目标实体 ID 双向扩展为其合并谱系内的全部等价 ID（供检索匹配历史记忆） */
export function expandMergedEntityIds(
  ids: Iterable<string>,
  entities: readonly EntityRecord[],
): Set<string> {
  const canonicalMap = buildEntityCanonicalMap(entities);
  const reverse = new Map<string, string[]>();
  for (const [oldId, curId] of canonicalMap) {
    const arr = reverse.get(curId) ?? [];
    arr.push(oldId);
    reverse.set(curId, arr);
  }
  const out = new Set<string>();
  for (const id of ids) {
    if (!id) continue;
    const canon = canonicalMap.get(id) ?? id;
    out.add(id);
    out.add(canon);
    for (const oldId of reverse.get(canon) ?? []) out.add(oldId);
  }
  return out;
}

/** 沿 parent_id 收集地区继承链（自身 → 父大区 → 祖先大区，防环） */
export function resolveRegionChain(
  regionId: string | null | undefined,
  entityById: ReadonlyMap<string, EntityRecord>,
): EntityRecord[] {
  const chain: EntityRecord[] = [];
  const seen = new Set<string>();
  let cur = regionId ? entityById.get(regionId) : undefined;
  while (cur && cur.kind === 'region' && !seen.has(cur.entity_id)) {
    seen.add(cur.entity_id);
    chain.push(cur);
    cur = cur.parent_id ? entityById.get(cur.parent_id) : undefined;
  }
  return chain;
}

export const COMM_DELAY_DAYS: Record<CommSpeed, { adjacent: number; far: number }> = {
  ancient: { adjacent: 4, far: 7 },
  early_modern: { adjacent: 1, far: 2 },
  modern: { adjacent: 0, far: 0 },
};

/** 主角、幕后人物与只读查询共用传播规则。地区链从听者所在地向上排列。 */
export function evaluateRumorPropagation(
  rumor: RumorRecord,
  playerRegionChain: readonly EntityRecord[],
  entityById: ReadonlyMap<string, EntityRecord>,
  storyDay: number | null,
  commSpeed: CommSpeed | undefined,
): { reachable: boolean; delayDays: number; relation: 'local' | 'adjacent' | 'far' } {
  const playerIds = new Set(playerRegionChain.map((r) => r.entity_id));
  const originId = rumor.origin_region_id ?? rumor.channels.find((c) => entityById.get(c)?.kind === 'region') ?? null;
  const originChain = resolveRegionChain(originId, entityById);
  // 明确发源地后，其他渠道不能扩大本地范围。未指定编号时可用渠道中的地区全名或别名定位。
  const local = originId ? playerIds.has(originId) : rumor.channels.some((channel) => {
    const name = channel.trim();
    return name && playerRegionChain.some((reg) => name === reg.name || reg.aliases.includes(name));
  });
  if (rumor.spread_scope === 'local' && !local) {
    return { reachable: false, delayDays: 0, relation: 'far' };
  }

  let relation: 'local' | 'adjacent' | 'far' = 'far';
  if (local || originChain.some((r) => r.entity_id === playerRegionChain[0]?.entity_id)) {
    relation = 'local';
  } else if (playerRegionChain.some((reg) => originChain.some((origin) =>
    reg.entity_id === origin.entity_id ||
    reg.adjacent_region_ids?.includes(origin.entity_id) ||
    origin.adjacent_region_ids?.includes(reg.entity_id),
  ))) {
    // 兄弟地区共享祖先，只按邻区传播。
    relation = 'adjacent';
  }

  // 地域范围先于速度判定。缺少地区依据的区域传闻不能当作每个地方的本地消息。
  if (rumor.spread_scope === 'regional' && relation === 'far') {
    return { reachable: false, delayDays: 0, relation };
  }
  if (!commSpeed || commSpeed === 'modern' || relation === 'local') {
    return { reachable: true, delayDays: 0, relation };
  }

  // 古代/近代传播时滞
  const table = COMM_DELAY_DAYS[commSpeed];
  const delayDays = relation === 'adjacent' ? table.adjacent : table.far;
  if (
    storyDay !== null &&
    rumor.created_day !== null &&
    rumor.created_day !== undefined &&
    rumor.created_day + delayDays > storyDay
  ) {
    return { reachable: false, delayDays, relation };
  }
  return { reachable: true, delayDays, relation };
}

/** 收集当前传到听者所在地的成熟公开传闻。 */
export function collectReachablePublicRumors(
  rumors: readonly RumorRecord[],
  playerRegionId: string | null,
  entities: readonly EntityRecord[],
  storyDay: number | null,
  commSpeed: CommSpeed | undefined,
): Array<{ rumor: RumorRecord; relation: 'local' | 'adjacent' | 'far'; delayDays: number }> {
  const entityById = new Map(entities.map((e) => [e.entity_id, e]));
  const playerRegionChain = resolveRegionChain(playerRegionId, entityById);
  const out: Array<{ rumor: RumorRecord; relation: 'local' | 'adjacent' | 'far'; delayDays: number }> = [];
  for (const r of rumors) {
    if (r.status !== 'ripe' || r.visibility !== 'public') continue;
    const ev = evaluateRumorPropagation(r, playerRegionChain, entityById, storyDay, commSpeed);
    if (ev.reachable) {
      out.push({ rumor: r, relation: ev.relation, delayDays: ev.delayDays });
    }
  }
  return out;
}
