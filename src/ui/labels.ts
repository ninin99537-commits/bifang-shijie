import {
  AttachmentStyleSchema,
  EntityGenderSchema,
  InjectionPositionSchema,
  InjectionRoleSchema,
  isEntityRomanceActive,
  effectiveMemoryKind,
  isNarrativeRecord,
  RomanceModeSchema,
  RomanceTargetGenderSchema,
  RomanceTemperamentSchema,
} from '@/storage/schema';
import type {
  AttachmentStyle,
  AutonomyMode,
  ClueKind,
  EntityGender,
  EntityState,
  EntityStatus,
  InjectionPosition,
  InjectionRole,
  MemoryKind,
  MemoryRecord,
  MemorySourceType,
  PhysiologyMeta,
  RelationEdge,
  RelationEmotionState,
  Revision,
  RomanceMode,
  RomanceTargetGender,
  RumorStatus,
  RunTrace,
  SceneRecord,
  SimTier,
  ThreadKind,
  ThreadStatus,
  UiTheme,
  WorldMetric,
  WorldbookTarget,
} from '@/storage/schema';

/**
 * 枚举 → 人话标签。键类型由 Zod 单一事实源推导：
 * 存储层新增枚举值而这里没跟上时，TypeScript 直接报错。
 */
export const ENTITY_STATUS_LABEL: Record<EntityStatus, string> = {
  active: '活跃',
  unintroduced: '待登场',
  sleeping_auto: '自动休眠',
  sleeping_manual: '手动休眠',
  deceased: '已故',
  archived: '已归档',
};

/** 状态标签的配色档：只有活跃与已故需要被看见，其余保持中性 */
export const ENTITY_STATUS_CLASS: Record<EntityStatus, string> = {
  active: 'is-ok',
  unintroduced: '',
  sleeping_auto: '',
  sleeping_manual: '',
  deceased: 'is-bad',
  archived: '',
};

export { isEntityRomanceActive };

/** 一段关系的人话标签：恋爱轴优先，否则立场轴；沉浸见闻下不露数值。人物页与关系网共用。 */
export function relationLabel(
  rel: RelationEdge | undefined,
  romanceEnabled: boolean,
  immersive: boolean,
): string {
  if (!rel) return '';
  if (rel.emotion_state === 'ruptured') {
    return `已破局${rel.former_title ? `（原为${rel.former_title}）` : ''}`;
  }
  const title = rel.formal_title && rel.formal_title !== '无' ? `${rel.formal_title} · ` : '';
  if (romanceEnabled && rel.affection_stage) {
    return `${title}${rel.affection_stage}${immersive ? '' : ` (${rel.affection_value ?? 0})`}`;
  }
  if (rel.stance_stage) {
    return `立场：${rel.stance_stage}${immersive ? '' : ` (${rel.stance_value ?? 50})`}`;
  }
  return '';
}

export const GENDER_LABEL: Record<EntityGender, string> = {
  female: '女',
  male: '男',
  other: '其他',
};
export const GENDER_OPTIONS = EntityGenderSchema.options;

export const ROMANCE_MODE_LABEL: Record<RomanceMode, string> = {
  auto: '自主判断',
  on: '恋爱中',
  blocked: '屏蔽恋爱',
};
export const ROMANCE_MODE_OPTIONS = RomanceModeSchema.options;
export const STANCE_STAGE_OPTIONS = ['对立', '提防', '路人', '相熟', '交好', '亲近'] as const;
export const AFFECTION_STAGE_OPTIONS = ['陌生', '认识', '熟悉', '朋友', '暧昧', '倾心', '挚爱'] as const;

export const ROMANCE_TARGET_GENDER_LABEL: Record<RomanceTargetGender, string> = {
  opposite: '仅异性（按主角人设自动识别）',
  female: '仅女性',
  male: '仅男性',
  any: '不限性别',
};
export const ROMANCE_TARGET_GENDER_OPTIONS = RomanceTargetGenderSchema.options;

export const ATTACHMENT_STYLE_LABEL: Record<AttachmentStyle, string> = {
  secure: '安全型',
  anxious: '焦虑型',
  avoidant: '回避型',
  disorganized: '混乱型',
};
export const ATTACHMENT_STYLE_OPTIONS = AttachmentStyleSchema.options;

export const RELATION_EMOTION_LABEL: Record<RelationEmotionState, string> = {
  normal: '平稳',
  cold_war: '冷战中',
  jealous: '吃醋中',
  solitude: '独处缓冲',
  crisis: '裂痕预警',
  ruptured: '已破局',
};

export const MEMORY_KIND_LABEL: Record<MemoryKind, string> = {
  chronicle: '剧情纪要',
  episodic: '单项记忆',
  rumor: '传闻',
  reflection: '信念结晶',
  pinned: '铭刻',
};

export const SIM_TIER_LABEL: Record<SimTier, string> = {
  focus: '焦点细演',
  peripheral: '外围时钟',
  background: '静默背景',
};

export const MEMORY_SOURCE_LABEL: Record<MemorySourceType, string> = {
  witnessed: '亲历',
  told: '听人说起',
  inferred: '自己推测',
  rumor: '道听途说',
  system: '系统记录',
};

export function recallCounts(memories: readonly MemoryRecord[]): string {
  const count = memories.filter(isNarrativeRecord).length;
  return `纪要 ${count} 条 · 其他 ${memories.length - count} 条`;
}

export function memoryKindLabel(m: MemoryRecord): string {
  if (m.memory_id.startsWith('vthr:')) return m.concepts[0] || MEMORY_KIND_LABEL.episodic;
  return MEMORY_KIND_LABEL[effectiveMemoryKind(m)];
}

export const THREAD_KIND_LABEL: Record<ThreadKind, string> = {
  promise: '承诺',
  personal_plot: '个人暗线',
  world_plot: '世界暗线',
  schedule: '日程',
};

export const CLUE_KIND_LABEL: Record<ClueKind, string> = {
  clue: '线索',
  info_gap: '信息差',
  foreshadow: '伏笔',
};

export const THREAD_STATUS_LABEL: Record<ThreadStatus, string> = {
  active: '进行中',
  incubating: '酝酿中',
  converging: '将至',
  completed: '已了结',
  missed: '已错过',
  cancelled: '已作废',
};

export const RUMOR_STATUS_LABEL: Record<RumorStatus, string> = {
  latent: '未传开',
  ripe: '正在流传',
  adopted: '已采信',
  dead: '已平息',
};

export const METRIC_KIND_LABEL: Record<WorldMetric['kind'], string> = {
  pressure: '压力',
  growth: '积累',
};

export const TREND_LABEL: Record<WorldMetric['trend'], string> = {
  rising: '上升',
  stable: '平稳',
  falling: '回落',
};

export const SCENE_KIND_LABEL: Record<SceneRecord['kind'], string> = {
  round_note: '幕后台账',
};

export const STAGE2_STATUS_LABEL: Record<Revision['stage2_status'], string> = {
  ok: '完成',
  skipped: '跳过',
  degraded: '降级',
  failed: '失败',
};

export const MEMORY_MODE_LABEL: Record<RunTrace['memory_mode'], string> = {
  full: '三路满配',
  degraded_no_l3: '本地+向量',
  degraded_no_l2: '本地+精排',
  fallback_local: '仅本地召回',
};

export const WORLDBOOK_TARGET_LABEL: Record<WorldbookTarget, string> = {
  memory: '原生内存注入',
  chat: '当前聊天世界书',
  char_primary: '角色卡主世界书',
  off: '关闭注入',
};

export const INJECTION_POSITION_LABEL: Record<InjectionPosition, string> = {
  in_chat: '聊天流内（推荐 · 保护主 AI 缓存）',
  after_char: '角色卡定义后（兼容传统）',
  before_char: '角色卡定义前（置顶）',
};
export const INJECTION_POSITION_OPTIONS = InjectionPositionSchema.options;

export const INJECTION_ROLE_LABEL: Record<InjectionRole, string> = {
  system: '系统（System）',
  user: '用户（User）',
  assistant: '助手（Assistant）',
};
export const INJECTION_ROLE_OPTIONS = InjectionRoleSchema.options;

export const AUTONOMY_LABEL: Record<AutonomyMode, string> = {
  calm: '静水',
  living: '活水',
  wild: '野生',
};

/** 情感倾向的可选值直接取自 Schema：存储层增删取值，下拉框自动跟上 */
export const ROMANCE_TEMPERAMENT_OPTIONS = RomanceTemperamentSchema.options;

export const REACH_STAGE_LABEL: Record<
  NonNullable<EntityState['proactive_reach']>['stage'],
  string
> = {
  delivered: '已送达',
  escalated: '催促',
};

/**
 * 界面上需要单独判断的枚举取值，集中在这里。
 * 写成 satisfies：Schema 里删掉或改名会直接编译报错，不会悄悄失配。
 */
export const AWARENESS_CONFIRMED = '已确认' satisfies PhysiologyMeta['awareness'];
export const REACH_ESCALATED = 'escalated' satisfies NonNullable<
  EntityState['proactive_reach']
>['stage'];

/** 主脑工具名 → 人话；未登记的工具按原名显示 */
const TOOL_LABEL: Record<string, string> = {
  query_memory: '查记忆',
  inspect_entity: '查人物',
  roll_resistance: '掷阻力签',
  resolve_conflict: '冲突裁决',
  commit_world_delta: '提交变更',
};

export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name;
}

const STATE_FIELD_LABEL: Record<string, string> = {
  location_detail: '位置',
  doing: '在做',
  mood_state: '状态',
  next_intent: '打算',
  current_goal: '目标',
  inner_burden: '心事',
  secret_scheme: '暗线账本',
  anomaly_trace: '异常痕迹',
  resources: '筹码',
  attire_items: '随身',
  injury_stamina: '身体',
  afterglow_note: '余波',
  proactive_reach: '来信',
  last_voice_snippet: '心声',
  doctrine: '底线',
  leverage: '筹码',
  faction_goal: '诉求',
  territory: '范围',
  leader_name: '负责人',
  external_relations: '外部关系',
  situation: '局势',
  controller: '主事方',
  scars: '经历留痕',
  aliases: '别名',
  appearance: '外貌',
  personality: '性格',
  background: '来历',
  speech_habit: '言行',
  core_boundary: '底线',
  age: '年纪',
  birth_date: '生日',
  gender: '性别',
};

export const UI_THEME_OPTIONS: ReadonlyArray<{
  id: UiTheme;
  name: string;
  desc: string;
  swatch: string;
}> = [
  { id: 'auto', name: '自适应', desc: '跟随系统浅 / 深色', swatch: 'linear-gradient(135deg,#fafdff 50%,#171b24 50%)' },
  { id: 'jade', name: '青石夜雨', desc: '深青黛底 · 暖金', swatch: 'linear-gradient(135deg,#102226 50%,#f1cb8e 50%)' },
  { id: 'mist', name: '晴岚清蓝', desc: '通透冷白 · 靛蓝', swatch: 'linear-gradient(135deg,#fafdff,#3b59cd)' },
  { id: 'paper', name: '素纸青墨', desc: '温润米白 · 苍翠', swatch: 'linear-gradient(135deg,#f7f4ee,#3d6352)' },
  { id: 'cream', name: '柔杏暖白', desc: '浅杏杂志 · 丹绯', swatch: 'linear-gradient(135deg,#fdf9f6,#a44f49)' },
  { id: 'night', name: '深空柔夜', desc: '深蓝灰底 · 护眼', swatch: 'linear-gradient(135deg,#171b24,#a6bcff)' },
];

export const UI_THEME_LABEL: Record<UiTheme, string> = {
  auto: '自适应',
  jade: '青石夜雨',
  paper: '素纸青墨',
  mist: '晴岚清蓝',
  cream: '柔杏暖白',
  night: '深空柔夜',
};

/** 本轮变动字段名 → 人话；未登记的按原样显示 */
export function stateFieldLabel(key: string): string {
  return STATE_FIELD_LABEL[key] ?? key;
}
