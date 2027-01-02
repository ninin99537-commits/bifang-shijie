import {
  ChatSwitchesSchema,
  isEntityRomanceActive,
  type ChatMeta,
  type ChatSwitches,
  type EntityRecord,
  type WorldSnapshot,
} from '@/storage/schema';
import { PROTECTION_LABELS } from './physiology-rules';
import { isLiveNpc } from './social-contact';

export interface ModulePlugin {
  id: string;
  isEnabled: (chat: Pick<ChatMeta, 'switches'>, snapshot: WorldSnapshot, storyDay: number | null) => boolean;
  stage1Prompt?: () => string;
  stage2Prompt?: (snapshot: WorldSnapshot) => string;
}

const FACTION_TURN_INTERVAL_DAYS = 3;

export function isActiveFaction(e: EntityRecord): boolean {
  return e.kind === 'faction' && e.status === 'active' && e.sim_tier !== 'background';
}

export const BUILTIN_PLUGINS: readonly ModulePlugin[] = [
  {
    id: 'stance',
    isEnabled: (chat) => chat.switches.stance,
    stage1Prompt: () =>
      [
        '【立场事件（仅非恋爱在场 NPC）】只记针对主角的明确态度或变化。默认路人无需初始化，点名、例行告知或在场不构成立场事件；但设定上本就是亲属、旧识、挚友或旧敌且尚未定立场者，首次互动务必先用 kind="init" 填符合关系的 init_stage（如亲近/交好/相熟/提防），勿跳过 init 直接 shift。',
        '只报事实：stance_events 每项含 entity_name、kind("init"|"shift")、init_stage("对立"|"提防"|"路人"|"相熟"|"交好"|"亲近"，kind="init"时填)、direction("拉近"|"疏远")、strength("微"|"小"|"中"|"大")、impression(他眼里对主角的一句话主观印象或偏见，仅成型或明显扭转时选填，勿抄事件经过)、evidence(正文原文依据)。严禁输出数字。',
      ].join('\n'),
  },
  {
    id: 'romance',
    isEnabled: (chat, snapshot) =>
      chat.switches.romance_auto || snapshot.entities.some(e => isLiveNpc(e) && isEntityRomanceActive(e)),
    stage1Prompt: () =>
      [
        '【恋爱与自主情感事件（仅已开启恋爱线或本轮明确触发情感转折的 NPC）】',
        '只报事实：romance_events 每项含 entity_name、axis("init"|"affection"|"desire"|"title"|"tags"|"boundary"|"mood"|"rupture"|"reconcile")、direction("up"|"down"，affection/desire 增减方向)、type、strength("微"|"小"|"中"|"大")、milestone(达成关系卡点如"倾吐心事"/"危机相护"/"双向告白"时填)、attachment_style("secure"|"anxious"|"avoidant"|"disorganized"，首次明确可填)、core_boundary(1句核心底线，首次明确可填)、impression(他眼里对主角的一句话主观印象或偏见，仅成型或扭转时选填)、init_affection_stage("陌生"|"认识"|"熟悉"|"朋友"|"暧昧"|"倾心"|"挚爱")、init_desire_stage("无感"|"有性趣"|"想要"|"饥渴")、init_title("无"|"恋人"|"订婚"|"夫妻"|"炮友"，无名分省略)、tags、evidence(名分/破局/和解必填原文依据)。',
        '铁律：好感下降填 direction="down"（或 type="冷落爽约"|"言语伤人"|"失信欺骗"|"越界"）；情欲回落填 direction="down" 且 type 严格选 "性行为"|"自慰"|"冷静收场"；axis="boundary" 仅限主角真正触犯底线惹怒对方造成信任受损或冷战时填，type 严格三选一 "越界强行"|"踩底线"|"轻浮广撒网"（禁自造词；普通害羞避忌、双方自愿时的提醒、或仅补充 core_boundary 绝不报 boundary，core_boundary 可附在 init/affection 上）；axis="mood" 仅限角色产生负面情绪波动时填，type 严格三选一 "吃醋"|"独处缓冲"（指角色烦躁/受挫/想回避主角、要求一个人静一静，绝非与主角二人独处！）|"冷战"（禁自造词）；正文出现双方明确分手/死心决裂用 axis="rupture"（单次小争吵严禁报 rupture）；重大弥补重开或破冰用 axis="reconcile"；axis="title" 时 type 严格选 "确认关系"|"婚约"|"结婚"|"无恋爱的性关系"|"分手"|"离婚"（禁自造词）；tags 严格仅限 "青梅竹马"|"主仆"|"单恋"|"冷战"|"心结"|"猜忌"|"占有欲"|"依赖"|"口是心非"|"敌意"|"恐惧"|"厌恶"。严禁输出数字。',
      ].join('\n'),
  },
  {
    id: 'physiology',
    isEnabled: (chat) => chat.switches.physiology,
    stage1Prompt: () =>
      [
        '【女性生理事件（仅可怀孕角色，开关已启用）】',
        `只报事实：physiology_events 每项含 entity_name、kind("init"|"intercourse"|"emergency_pill"|"awareness"|"birth"|"wean"，intercourse仅限实质插入性交结束/射精时记一次，过程进行中未结束及非插入亲密禁报；事后服紧急避孕药填emergency_pill)、applicable(布尔，选填)、cycle_day(1~40，init选填)、protection(严格选以下之一，禁自造词：${PROTECTION_LABELS.map((x) => `"${x}"`).join('|')})、count、awareness("未知"|"疑似"|"已确认")、evidence。严禁自行判断是否怀孕。`,
      ].join('\n'),
  },
  {
    id: 'skills',
    isEnabled: (chat) => Boolean(chat.switches.skills),
    stage1Prompt: () =>
      [
        '【主角技能变动（开关已启用）】',
        '仅当正文明确写到主角习得新技能、技能升级/进阶、或失去技能时填 skill_ops：每项含 op("upsert"|"remove")、name、aliases(常用简称，选填)、kind(如主动/被动/异能/法术)、level(等级/阶段)、brief(≤20字一句话简介)、effect(具体效果说明，无细则可省)。未变化时留空数组。',
      ].join('\n'),
  },
  {
    id: 'faction-turn',
    isEnabled: (chat, snapshot, storyDay) => {
      if (!chat.switches.faction_turn) return false;
      if (!snapshot.entities.some(isActiveFaction)) return false;
      const highPressure = snapshot.metrics.some((m) => m.kind === 'pressure' && m.value >= 75);
      if (snapshot.last_faction_turn_day === null) return true;
      if (storyDay === null || storyDay === snapshot.last_faction_turn_day) return false;
      // 兼容：从无日历哨兵 0 首次进入 1970 年前负纪元日时放行，避免 elapsed < 0 永久锁死
      if (storyDay < 0 && snapshot.last_faction_turn_day === 0) return true;
      const elapsed = storyDay - snapshot.last_faction_turn_day;
      if (elapsed >= FACTION_TURN_INTERVAL_DAYS) return true;
      // 高压刻度可提前触发，但同一剧情日内仍保持冷却防连环刷屏
      return highPressure && elapsed >= 1;
    },
    stage2Prompt: (snapshot) => {
      const lines = snapshot.entities
        .filter(isActiveFaction)
        .map(
          (f) =>
            `- ${f.name}（id=${f.entity_id}）｜底线：${f.doctrine || '未设定'}｜筹码：${f.leverage || '未设定'}`,
        );
      return [
        '【本轮触发：势力博弈回合】',
        '组织与成员分别权衡利益。只按【活跃组织】权限名单采用离场负责人、受托人或组织集体决策，成员提议与私交不算组织决定。凡在 entity_updates、thread_ops 或 metric_ops 中改动某组织或其归属暗线/刻度，必须同步在 faction_decisions 登记该组织及代表编号（集体决策的 actor_id 填组织自身编号，evidence 写清权限依据、取舍与得失），否则会被系统拦截；没有依据可不行动。回合结束标记 faction_turn_ran=true。',
        ...lines,
      ].join('\n');
    },
  },
];

export function isPluginEnabled(
  id: string,
  chat: Pick<ChatMeta, 'switches'>,
  snapshot: WorldSnapshot,
  storyDay: number | null,
): boolean {
  const plugin = BUILTIN_PLUGINS.find((p) => p.id === id);
  return plugin ? plugin.isEnabled(chat, snapshot, storyDay) : false;
}

/** 与提示共用插件的生效条件。正文授权不消耗组织回合，已有恋爱线不依赖自动晋升。 */
export function resolveModulePolicy(
  switches: Partial<ChatSwitches>,
  snapshot: WorldSnapshot,
  { storyDay = null, factionTurnActive }: {
    storyDay?: number | null;
    /** 幕后提交沿用调度时已判定的本轮资格，不再按结算日重算冷却。 */
    factionTurnActive?: boolean;
  } = {},
) {
  const chat = { switches: ChatSwitchesSchema.parse(switches) };
  const enabled = (id: string) => isPluginEnabled(id, chat, snapshot, storyDay);
  return {
    physiologyEnabled: enabled('physiology'),
    skillsEnabled: enabled('skills'),
    factionDelegationEnabled: chat.switches.faction_turn,
    factionTurnEnabled: chat.switches.faction_turn && (factionTurnActive ?? enabled('faction-turn')),
    stanceEnabled: enabled('stance'),
    romanceAuto: chat.switches.romance_auto,
    romanceEnabled: enabled('romance'),
  };
}

export type ModulePolicy = ReturnType<typeof resolveModulePolicy>;

export function collectStage1PluginPrompts(
  chat: ChatMeta,
  snapshot: WorldSnapshot,
  storyDay: number | null,
): string {
  return BUILTIN_PLUGINS.filter((p) => p.stage1Prompt && p.isEnabled(chat, snapshot, storyDay))
    .map((p) => p.stage1Prompt!())
    .join('\n\n');
}

export function collectStage2PluginPrompts(
  chat: ChatMeta,
  snapshot: WorldSnapshot,
  storyDay: number | null,
): string {
  return BUILTIN_PLUGINS.filter((p) => p.stage2Prompt && p.isEnabled(chat, snapshot, storyDay))
    .map((p) => p.stage2Prompt!(snapshot))
    .join('\n\n');
}
