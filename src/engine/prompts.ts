import {
  isEntityRomanceActive,
  type ChatMeta,
  type MemoryRecord,
  type WorldSnapshot,
} from '@/storage/schema';
import {
  collectStage1PluginPrompts,
  collectStage2PluginPrompts,
  isPluginEnabled,
} from '@/rules/plugins';
import type {
  AutonomousRelationSignal,
  BeliefInflectionCandidate,
  CoLocationCollision,
  MetricCrisisAlert,
  NarrativePacingSignal,
} from '@/rules/world-rules';
import type { LlmMessage, LlmToolDef } from './llm-client';

const AUTONOMY_RULE: Record<ChatMeta['switches']['autonomy'], string> = {
  calm: '自主度：静水。保持温和守序的日常推进，不制造剧烈个人转折。',
  living: '自主度：活水。允许个人尺度的不可逆小决定（换差事、失约放弃、NPC 间闹翻或结盟）。',
  wild: '自主度：野生。允许高风险暗线与危机在无人干预时走向局部转折或提前摊牌。',
};

const EMOTION_ZH: Record<string, string> = {
  cold_war: '冷战',
  jealous: '吃醋',
  solitude: '独处缓冲',
  crisis: '裂痕预警',
  ruptured: '已破局',
};

function formatNpcPlayerTag(
  e: WorldSnapshot['entities'][number],
  rel: WorldSnapshot['relations'][number] | undefined,
  includeNeutralStance: boolean,
  stanceEnabled = true,
): string {
  if (e.kind !== 'npc' || e.status === 'deceased') return '';
  const romanceOn = isEntityRomanceActive(e);
  const emo =
    rel?.emotion_state && rel.emotion_state !== 'normal'
      ? `·${EMOTION_ZH[rel.emotion_state] ?? rel.emotion_state}`
      : '';
  if (rel?.emotion_state === 'ruptured') {
    const prefix = romanceOn ? '恋爱:已破局' : '立场:已决裂';
    return `${prefix}${rel.former_title ? `(原${rel.former_title})` : ''}`;
  }
  if (romanceOn) {
    const title = rel?.formal_title && rel.formal_title !== '无' ? `${rel.formal_title}·` : '';
    const extra: string[] = [];
    if (rel?.desire_stage && (rel.desire_stage === '想要' || rel.desire_stage === '饥渴')) {
      extra.push(`欲:${rel.desire_stage}`);
    }
    if (rel?.tags?.length) {
      extra.push(`印象:${rel.tags.slice(0, 4).join('/')}`);
    }
    const suffix = extra.length ? `,${extra.join(',')}` : '';
    return `恋爱:${title}${rel?.affection_stage || '已开启'}${emo}${suffix}`;
  }
  if (stanceEnabled && rel?.stance_stage) {
    if (!includeNeutralStance && rel.stance_stage === '路人' && !emo) return '';
    return `立场:${rel.stance_stage}${emo}`;
  }
  return '';
}

// ── Stage 1：现场书记员（唯一看见本轮正文与玩家输入） ─────────
export function buildStage1Messages(input: {
  chat: ChatMeta;
  baseSnapshot: WorldSnapshot;
  previousStoryTime: string;
  previousStoryDay: number | null;
  latestReply: string;
  userInput: string;
  /** 是否为多楼合批输入（每 N 楼更新一次或批量补录时为 true，提示模型完整提取全部合批楼层事实） */
  isMultiFloorBatch?: boolean;
  playerName?: string;
  playerPersona?: string;
  recentContext?: string;
  worldLore?: string;
}): LlmMessage[] {
  const entityNameById = new Map(input.baseSnapshot.entities.map((e) => [e.entity_id, e.name]));
  const playerRelByNpcId = new Map(
    input.baseSnapshot.relations
      .filter((r) => r.to_id === 'PLAYER')
      .map((r) => [r.from_id, r]),
  );
  const stanceOn = isPluginEnabled('stance', input.chat, input.baseSnapshot, input.previousStoryDay);
  const romanceOn = isPluginEnabled('romance', input.chat, input.baseSnapshot, input.previousStoryDay);
  const activeNames = input.baseSnapshot.entities
    .filter((e) => e.status !== 'archived' && e.status !== 'unintroduced')
    .map((e) => {
      const tags: string[] = [e.kind];
      if (e.parent_id && entityNameById.has(e.parent_id)) {
        tags.push(`隶属:${entityNameById.get(e.parent_id)}`);
      }
      if (e.status === 'deceased') tags.push('已故');
      if (e.name_provisional) tags.push('暂代名');
      if (e.kind === 'npc' && e.status !== 'deceased') {
        const relTag = formatNpcPlayerTag(e, playerRelByNpcId.get(e.entity_id), true, stanceOn);
        if (relTag) tags.push(relTag);
        if (romanceOn && e.romance_mode === 'blocked') tags.push('屏蔽恋爱');
      }
      if (e.aliases.length) tags.push(`别名:${e.aliases.join('/')}`);
      return `${e.name}(${tags.join(',')})`;
    })
    .join('、');

  const pendingNames = input.baseSnapshot.entities
    .filter((e) => e.status === 'unintroduced')
    .map((e) => `${e.name}(${e.kind}${e.identity_anchor ? `:${e.identity_anchor}` : ''})`)
    .join('；');

  const activePromises = input.baseSnapshot.threads
    .filter((t) => t.kind === 'promise' && t.status === 'active')
    .map((t) => `${t.thread_id}: ${t.title} — ${t.content}`)
    .join('\n');

  const proto = input.baseSnapshot.protagonist;
  const protoLine = proto
    ? [
        proto.identity ? `身份:${proto.identity}` : '',
        proto.outfit ? `衣着:${proto.outfit}` : '',
        proto.status
          ? `状态:${proto.status}${proto.status_until_label ? `(${proto.status_until_label})` : ''}`
          : '',
        proto.resources ? `资源:${proto.resources}` : '',
      ]
        .filter(Boolean)
        .join('｜')
    : '';
  const itemsText = (input.baseSnapshot.items ?? [])
    .map(
      (it) =>
        `- ${it.name}${it.quantity !== undefined ? `×${it.quantity}` : ''}（属:${it.owner}${it.location ? `｜存:${it.location}` : ''}${it.status ? `｜${it.status}` : ''}）${it.brief ? `：${it.brief}` : ''}`,
    )
    .join('\n');
  const cluesText = (input.baseSnapshot.clues ?? [])
    .map(
      (c) =>
        `- ${c.clue_id}[${c.visibility}] ${c.title}：${c.question}` +
        (c.knowers.length ? `｜知情:${c.knowers.join('、')}` : '') +
        (c.misinformed.length ? `｜未知/误解:${c.misinformed.join('、')}` : ''),
    )
    .join('\n');
  const skillsText =
    input.chat.switches.skills && (input.baseSnapshot.skills ?? []).length > 0
      ? (input.baseSnapshot.skills ?? [])
          .map(
            (s) =>
              `- ${s.name}${s.kind || s.level ? `（${[s.kind, s.level].filter(Boolean).join('·')}）` : ''}${s.brief ? `：${s.brief}` : ''}`,
          )
          .join('\n')
      : '';

  const pluginPrompts = collectStage1PluginPrompts(
    input.chat,
    input.baseSnapshot,
    input.previousStoryDay,
  );

  const system = [
    '你是「彼方世界」的 Stage 1 现场书记员。',
    '职责：只从本轮正文与玩家输入中精准提取客观现场事实，严禁编造未发生的情节，严禁预测幕后角色活动。',
    '铁律：',
    '1. 只输出一个合法 JSON 对象，字段名严格遵循下方契约；',
    '2. 已故角色绝不复活；锁定字段不要改写；',
    '3. 建档准入门槛（严守）：',
    '   - 严禁给一次性功能路人/群演/纯背景板（如未互动的路过行人、普通围观者、无名摊贩/店员/车夫）建档；',
    '   - 不要把玩家主角本人建档为 NPC；',
    '   - 仅当角色有明确姓名或持续剧情价值/实质互动时才建档；若重要角色尚未报真名，可用稳定特征作暂代名并置 name_provisional: true；',
    '   - 若先前以暂代名建档的角色在本轮揭晓真名，必须写入 entity_renames，绝不另建重复档案；',
    '   - 若「待登场设定实体」中的人物/组织在本轮正文出现，直接在 presence_map 用其正式名登记即可自动激活，不要重复建档；',
    '4. 新承诺（new_promises）写入后即冻结，必须保留具体物品名/地点/时间，严禁泛化；',
    '5. 若本轮正文有实质剧情推进，请填 chronicle_entry（正面剧情纪要）：忠实记录事件经过，并将最关键的台词原话/金句/誓言完整放进 key_dialogue（勿改写、勿截断）；纯过渡/无进展可省略；',
    '   - 纪要写法铁律：①摒弃“权力滤镜”，禁止将正常亲密互动或调情脑补定性为“支配/掌控/瓦解抵抗/屈服/臣服”；②严禁在末尾加抒情总结或氛围升华废话（如“度过了难忘的一夜”“感情得到升华”），必须以最后一个具体动作或对白直接句号收尾；',
    '6. 现场活账本（增量维护，未变省略）：',
    '   - continuation_points：当前场景末尾尚未回应的话茬、未答的问题或待接动作（每轮重算，已回应的移除，每条≤20字，最多4条，无则空数组）；',
    '   - protagonist_update：仅记主角随剧情变化的动态衣着(outfit)、身体/异常状态(status，恢复填"正常"，临时状态可填 status_until_label)、随身资源/金钱(resources)、当前头衔身份(identity)；不重复抄静态外貌背景；',
    '   - item_ops：仅收关键道具/信物/钥匙/证据/重要装备，绝不收常见日用品；物品被彻底消耗/损毁/丢弃时先写入本轮纪要再 op="remove"；',
    '   - clue_ops：集中追踪未解谜团/伏笔/角色间信息差（明确写清 knowers 知情者 与 misinformed 未知/误解者，严禁填泛称）；线索已解决、证伪或永久失效时，先把结果写进纪要再 op="resolve" 移出；',
    '7. memory_events 与 chronicle_entry 严禁双写重复：本楼公开正面发生了什么已由 chronicle_entry 承接，memory_events 仅用于记录「特定角色独占/片面认知、带 supersedes_hint 推翻旧事的事实更正、或传闻/推断」；source_type 为 witnessed/told 时必须写明 source_detail；',
    '8. 角色间的非对称关系（NPC↔NPC、NPC↔组织、或对主角的具名心结/恩情印记）写进 social_relation_ops；仅当主角的公开重大事迹在某组织或地区形成公认风评时，才写入 from_name=组织或地区名、to_name=主角 的风评边（普通日常禁填）；若本轮发生了某人把已知消息转述给另一人（无论如实或传歪），写进 knowledge_propagations；',
    `9. ${stanceOn || romanceOn ? '立场与恋爱只报方向/类型/强度/依据，严禁输出数字；' : ''}on_scene_updates 中的 current_goal / inner_burden / resources / anomaly_trace 属于长期核心档案，仅当本轮正文明确揭示了新的长期变化时才填写，未提及一律省略，严禁写“未在正文显露/无”或用单场琐事、穿着物品覆盖原有长期档案；未实质变动的字段直接省略，严禁为“显得有变化”换词润色。`,
    pluginPrompts,
  ]
    .filter(Boolean)
    .join('\n\n');

  // 固定基线与契约置顶，动态本轮字段放后，最大化前缀缓存复用
  const playerProfile =
    input.playerName?.trim() || input.playerPersona?.trim()
      ? [
          '【主角档案（玩家本人，严禁建档为 NPC；关系网中代表主角 PLAYER）】',
          input.playerName?.trim() ? `姓名：${input.playerName.trim()}` : '',
          input.playerPersona?.trim() ? input.playerPersona.trim() : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';
  const staticUser = [
    input.worldLore ? `【常驻世界观基线】\n${input.worldLore}` : '',
    playerProfile,
    [
      '【输出 JSON 契约】',
      '{',
      '  "story_time": "字符串（若正文未推进时间则沿用上一轮）",',
      '  "time_span_hours": "本轮经过的小时数(数字，同分钟未推进填0，无法判断省略)",',
      '  "weather": "仅正文明确提及天气/天时变化时填10字内短语如阴雨微凉/暴雨，未提务必省略",',
      '  "player_location": "大地区 / 具体细处（用 / 分隔，勿用 ·）",',
      '  "continuation_points": ["当前场景尚未回应的话茬/问题/待接动作(每轮重算,≤20字,无则空数组)"],',
      '  "protagonist_update": {"identity":"仅新头衔/身份变化时填","outfit":"仅衣着变化时填","status":"仅伤病/疲劳/异常状态变化时填(恢复填正常)","status_until_label":"预计恢复时间/天数(选填)","resources":"仅金钱/体力/关键资源变化时填"},',
      '  "item_ops": [{"op":"upsert|remove","name":"关键物品名","aliases":["常用简称(选填)"],"owner":"主角或角色名","location":"存放处","brief":"≤20字一句话简介","detail":"仅需记住详细来历或效果时填(将作绿灯)","status":"如已装备/破损/遗失(选填)","quantity":1}],',
      '  "clue_ops": [{"op":"upsert|resolve","clue_id":"更新或结案已有线索时填","title":"线索简短称呼","kind":"clue|info_gap|foreshadow","visibility":"public|secret","question":"≤60字核心问题","related_names":[],"knowers":["知情者具体名"],"misinformed":["未知或误解者具体名"],"confirmed_facts":["已核实事实"],"next_step":"触发条件或下一步(选填)","resolution":"仅op=resolve时填一句话结案结果"}],',
      ...(input.chat.switches.skills
        ? [
            '  "skill_ops": [{"op":"upsert|remove","name":"技能名","aliases":["简称(选填)"],"kind":"主动|被动|异能等","level":"阶段/等级","brief":"≤20字简介","effect":"详细效果说明(选填,将作绿灯)"}],',
          ]
        : []),
      `  "presence_map": [{"name":"","mode":"on_scene|mentioned|remote","interaction_kind":"${romanceOn ? 'private|business|romantic_signal|conflict(仅on_scene/remote填：纯公事/点单/汇报填business，普通私聊填private，明确追求/私约/暧昧试探/危机相救填romantic_signal，正面冲突填conflict)' : 'private|business|conflict(仅on_scene/remote填：纯公事填business，普通私聊填private，正面冲突填conflict)'}"}],`,
      '  "new_entities": [{"name":"","aliases":["常用简称/名字部分/外号/称号(外文全名拆出常用名，禁填泛词或多人共用姓，选填)"],"kind":"npc|faction|region","gender":"female|male|other(仅npc填)","age":"年龄或大致年纪如18岁/三十出头(仅npc，正文提及才填)","birth_date":"YYYY-MM-DD或MM-DD(仅正文明确提生日才填；代码会自动按年龄推导)","appearance":"固定外貌/地区风貌/组织标识风格(正文提及才填)","personality":"核心性格与处事风格(仅npc，正文提及才填)","background":"公开身世来历或地区组织渊源1~2句(正文提及才填)","attachment_style":"secure|anxious|avoidant|disorganized(仅重要npc选填)","core_boundary":"1句绝对底线(选填)","parent_name":"子地区/子组织所属上级名(选填)","region_name":"常驻地区名(选填)","identity_anchor":"","speech_habit":"","current_goal":"","inner_burden":"","resources":"","location_detail":"","situation":"地区局势潜规则(仅region选填)","controller":"地区主事方(仅region选填)","adjacent_names":["邻近地区名(仅region选填)"],"leader_name":"组织负责人(仅faction选填)","faction_goal":"组织诉求(仅faction选填)","doctrine":"组织底线(仅faction选填)","leverage":"组织筹码(仅faction选填)","territory":"组织范围(仅faction选填)","external_relations":"外部关系(region/faction选填)","visibility":"public|secret(region/faction选填)","name_provisional":false}],',
      '  "entity_renames": [{"from_name":"旧暂代名","to_name":"正式真名"}],',
      '  "on_scene_updates": [{"name":"","aliases":["正文新出现的常用简称或外号(选填，禁填泛词)"],"doing":"","mood_state":"","next_intent":"","location_detail":"","attire_items":"","injury_stamina":"仅明显伤势或体力异常变化时填，否则省略","afterglow_note":"","add_scar":"仅角色经历不可逆重大创伤/丧失/顿悟留下长期习惯或性格印记时填≤25字短句，普通日常严禁填","current_goal":"仅长期目标新变时填，否则省略","inner_burden":"仅新心结暴露时填，否则省略","anomaly_trace":"仅明显异常时填，否则省略","resources":"仅重大筹码变化时填，否则省略","gender":"仅首次明确性别时补填","age":"仅正文新透露年龄时补填","birth_date":"仅正文新透露真实生日时补填","appearance":"仅正文新补充固定外貌/风貌时填","personality":"仅正文新显露核心性格时填","background":"仅正文新透露过往来历/渊源时填","speech_habit":"仅首次明确口癖时补填","core_boundary":"仅首次明确绝对底线时补填","attachment_style":"仅首次明确依恋类型时补填","situation":"地区局势新变时填","controller":"地区主事方新变时填","adjacent_names":["新明确的邻近地区(选填)"],"leader_name":"组织负责人新揭晓时填","faction_goal":"组织诉求新变时填","doctrine":"组织底线新揭晓时填","leverage":"组织筹码新变时填","territory":"组织范围新变时填","external_relations":"外部关系新变时填"}],',
      '  "chronicle_entry": {"location":"","summary":"一句话纪要概要（供时间线目录）","detail":"完整客观事件经过","key_dialogue":"最值得记住的一两句原话台词（选填）","focal_names":[],"entity_names":[],"concepts":[],"open_hooks":[],"salience":"milestone|high|normal|low"},',
      '  "new_promises": [{"owner_name":"","title":"","content":"","source_quote":"","due_label":"明天/周五/第5天（选填）"}],',
      '  "resolved_promise_ids": [{"thread_id":"T1","status":"completed|cancelled","result":""}],',
      ...(stanceOn ? ['  "stance_events": [],'] : []),
      ...(romanceOn ? ['  "romance_events": [],'] : []),
      ...(input.chat.switches.physiology ? ['  "physiology_events": [],'] : []),
      '  "social_relation_ops": [{"from_name":"","to_name":"","relation_type":"","summary":"","trust_delta":0,"respect_delta":0,"bidirectional":false,"add_modifier":{"label":"具名心结或恩情","polarity":"positive|negative|complex","intensity":"微|小|中|大","ttl_days":30},"resolve_modifier_label":""}],',
      '  "knowledge_propagations": [{"memory_hint":"源事件关键词","from_name":"转述者","to_name":"听者","medium":"当面/短信/传闻","distorted_summary":"若传歪则填走样版本，如实转述省略"}],',
      '  "memory_events": [{"owner_names":[],"entity_names":[],"focal_names":[],"concepts":[],"open_hooks":[],"summary":"","source_type":"witnessed|told|inferred|rumor","source_detail":"","salience":"milestone|high|normal|low","supersedes_hint":""}],',
      '  "world_ripples": [{"title":"","content":"","visibility":"public|secret","channels":[],"mutated_text":""}],',
      '  "deceased_reports": [{"name":"","deceased_at":"","reason":""}]',
      '}',
    ].join('\n'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const dynamicUser = [
    `【上一轮权威时间】${input.previousStoryTime || '未知'}`,
    protoLine ? `【主角当前动态】${protoLine}` : '',
    `【已活跃实体】${activeNames || '无'}`,
    pendingNames ? `【待登场设定实体（出场直接复用名称，勿重复建档）】\n${pendingNames}` : '',
    activePromises ? `【进行中承诺】\n${activePromises}` : '',
    itemsText ? `【已登记重要物品（变动时用 item_ops 增量更新或 remove）】\n${itemsText}` : '',
    cluesText ? `【当前未解线索与信息差（更新/结案用 clue_ops）】\n${cluesText}` : '',
    skillsText ? `【当前已掌握主角技能（变动时用 skill_ops）】\n${skillsText}` : '',
    input.recentContext ? `【前情提要（仅供代词指代参考，勿重复提取旧事）】\n${input.recentContext}` : '',
    input.userInput ? `【本轮玩家输入】\n${input.userInput}` : '',
    input.isMultiFloorBatch
      ? `【本轮合并待提取正文（含多楼连续剧情，请按时间顺序完整提取其中全部新事实、道具、承诺、线索与纪要，勿遗漏中间楼层）】\n${input.latestReply}`
      : `【本轮最新正文】\n${input.latestReply}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: `${staticUser}\n\n${dynamicUser}`,
      cache_prefix_len: staticUser.length,
    },
  ];
}

// ── Stage 2：幕后世界主脑（物理隔离：函数签名根本不收正文与玩家输入！） ─
export function buildStage2Turn0Messages(input: {
  chat: ChatMeta;
  snapshot: WorldSnapshot;
  storyTime: string;
  storyDay: number | null;
  storyOrder: number;
  timeSpanHours: number | null;
  playerName?: string;
  playerPersona?: string;
  focusNpcIds: string[];
  peripheralNpcIds?: string[];
  peripheralFactionIds?: string[];
  /** 允许幕后可见的 NPC ID 集合（用于隔离在场与待登场角色的关系与个人暗线） */
  offscreenNpcIds?: readonly string[];
  /** 是否支持原生 tools（false 如复用酒馆 generateRaw 时在末尾附紧凑 JSON 契约） */
  toolsSupported?: boolean;
  hotMemories: MemoryRecord[];
  consequenceEchoes?: MemoryRecord[];
  worldLore?: string;
  collisions?: CoLocationCollision[];
  beliefInflections?: BeliefInflectionCandidate[];
  metricCrises?: MetricCrisisAlert[];
  autonomousRelationSignals?: AutonomousRelationSignal[];
  pacingSignal?: NarrativePacingSignal;
}): LlmMessage[] {
  const focusSet = new Set(input.focusNpcIds);
  const peripheralSet = new Set(input.peripheralNpcIds ?? []);
  const focusNpcs = input.snapshot.entities.filter(
    (e) => e.kind === 'npc' && e.status === 'active' && focusSet.has(e.entity_id),
  );
  const peripheralNpcs = input.snapshot.entities.filter(
    (e) => e.kind === 'npc' && e.status === 'active' && peripheralSet.has(e.entity_id),
  );
  const factionOn = Boolean(input.chat.switches.faction_turn);
  const factionSet = input.peripheralFactionIds ? new Set(input.peripheralFactionIds) : null;
  const activeFactions = factionOn
    ? input.snapshot.entities.filter(
        (e) =>
          e.kind === 'faction' &&
          e.status === 'active' &&
          e.sim_tier !== 'background' &&
          (!factionSet || factionSet.has(e.entity_id)),
      )
    : [];
  const regions = input.snapshot.entities.filter((e) => e.kind === 'region' && e.status === 'active');

  const entityById = new Map(input.snapshot.entities.map((e) => [e.entity_id, e]));
  const nameById = new Map(input.snapshot.entities.map((e) => [e.entity_id, e.name]));
  const nameOf = (id: string) => (id === 'PLAYER' ? '主角' : (nameById.get(id) ?? id));
  const offscreenSet = input.offscreenNpcIds ? new Set(input.offscreenNpcIds) : null;
  const isStage2VisibleEntity = (id: string, allowFactionReputation = false): boolean => {
    if (id === 'PLAYER') return true;
    const ent = entityById.get(id);
    if (!ent || ent.status !== 'active') return false;
    if (ent.kind === 'faction' && !factionOn && !allowFactionReputation) return false;
    if (ent.kind === 'npc' && offscreenSet && !offscreenSet.has(ent.entity_id)) return false;
    return true;
  };

  const metricsText = input.snapshot.metrics
    .map((m) => `- ${m.name}[${m.kind}] ${m.value}/100 (${m.trend}) ${m.rationale}`)
    .join('\n');
  const threadsText = input.snapshot.threads
    .filter((t) => {
      if (t.status !== 'active' && t.status !== 'incubating' && t.status !== 'converging') return false;
      if (!t.owner_id) return true;
      const owner = entityById.get(t.owner_id);
      if (!owner) return false;
      if (owner.status !== 'active') return false;
      if (owner.kind === 'faction' && !factionOn) return false;
      if (owner.kind === 'npc' && t.kind === 'personal_plot' && offscreenSet && !offscreenSet.has(owner.entity_id)) {
        return false;
      }
      return true;
    })
    .map(
      (t) =>
        `- ${t.thread_id}[${t.kind}/${t.visibility}/${t.status}]` +
        (t.clock_steps ? `[时钟 ${t.clock_progress ?? 0}/${t.clock_steps}]` : '') +
        ` ${t.title}：${t.content}` +
        (t.due_day !== null ? `（截止日:${t.due_day}）` : '') +
        (t.catalyst ? ` 引信:${t.catalyst}` : ''),
    )
    .join('\n');
  const playerRelByNpcId = new Map(
    input.snapshot.relations
      .filter((r) => r.to_id === 'PLAYER')
      .map((r) => [r.from_id, r]),
  );
  const focusNpcText = focusNpcs
    .map((e) => {
      const rel = playerRelByNpcId.get(e.entity_id);
      const relTag = formatNpcPlayerTag(e, rel, false, input.chat.switches.stance);
      return (
        `- ${e.name}(id=${e.entity_id})｜${e.identity_anchor}` +
        (e.speech_habit ? `｜腔调:${e.speech_habit}` : '') +
        (relTag ? `｜对主角:${relTag}` : '') +
        `｜位置:${e.state.location_detail || '未知'}｜在做:${e.state.doing || '未知'}｜意图:${e.state.next_intent || '无'}` +
        (e.state.current_goal ? `｜目标:${e.state.current_goal}` : '') +
        (e.state.inner_burden ? `｜心事:${e.state.inner_burden}` : '') +
        (e.state.secret_scheme ? `｜暗线账本:${e.state.secret_scheme}` : '') +
        (e.state.anomaly_trace ? `｜异常痕迹:${e.state.anomaly_trace}` : '') +
        (e.state.resources ? `｜筹码:${e.state.resources}` : '')
      );
    })
    .join('\n');
  const peripheralNpcText = peripheralNpcs
    .map(
      (e) =>
        `- ${e.name}(id=${e.entity_id})｜位置:${e.state.location_detail || '未知'}｜在做:${e.state.doing || '静处'}` +
        (e.state.current_goal ? `｜目标:${e.state.current_goal}` : ''),
    )
    .join('\n');
  const factionText = activeFactions
    .map(
      (e) =>
        `- ${e.name}(id=${e.entity_id}${e.visibility === 'secret' ? ',保密' : ''}${e.parent_id ? `,隶属:${nameOf(e.parent_id)}` : ''})｜${e.identity_anchor}` +
        (e.faction_goal ? `｜目标:${e.faction_goal}` : '') +
        (e.state.doing ? `｜动向:${e.state.doing}` : '') +
        (e.state.mood_state ? `｜现状:${e.state.mood_state}` : '') +
        (e.doctrine ? `｜底线:${e.doctrine}` : '') +
        (e.leverage ? `｜筹码:${e.leverage}` : '') +
        (e.leader_name ? `｜负责人:${e.leader_name}` : ''),
    )
    .join('\n');
  const entityKindById = new Map(input.snapshot.entities.map((e) => [e.entity_id, e.kind]));
  const socialRelText = input.snapshot.relations
    .filter((r) => {
      if (r.from_id === 'PLAYER') return false;
      const isPublicGroupRep =
        r.to_id === 'PLAYER' &&
        (entityKindById.get(r.from_id) === 'faction' || entityKindById.get(r.from_id) === 'region') &&
        Boolean(r.relation_type || r.summary);
      if (!isStage2VisibleEntity(r.from_id, isPublicGroupRep) || !isStage2VisibleEntity(r.to_id)) {
        return false;
      }
      if (r.to_id !== 'PLAYER') return true;
      // 放行组织/地区对主角的公认风评边，以及带未解心结印记的 NPC→PLAYER 边
      return isPublicGroupRep || (r.modifiers?.some((m) => m.unresolved) ?? false);
    })
    .slice(0, 16)
    .map((r) => {
      const mods = (r.modifiers ?? [])
        .filter((m) => m.unresolved)
        .map((m) => `${m.label}(${m.polarity}/${m.intensity})`)
        .join('、');
      return `- ${nameOf(r.from_id)} → ${nameOf(r.to_id)}${r.relation_type ? `[${r.relation_type}]` : ''}：${r.summary || '—'}${mods ? `｜印记:${mods}` : ''}`;
    })
    .join('\n');
  const regionText = regions
    .map(
      (r) =>
        `- ${r.name}(id=${r.entity_id}${r.parent_id ? `,隶属:${nameOf(r.parent_id)}` : ''})` +
        (r.controller ? `｜主事:${r.controller}` : '') +
        (r.situation ? `｜局势:${r.situation}` : r.identity_anchor ? `｜${r.identity_anchor}` : ''),
    )
    .join('\n');
  const memText = input.hotMemories
    .slice(0, 12)
    .map((m) => {
      const owners =
        m.owner_ids.length > 0 ? m.owner_ids.map(nameOf).join('、') : '公开';
      return `- [${m.kind}/${m.source_type}｜知情者:${owners}] ${m.summary}${m.is_fallible ? '（可能带偏见/走样）' : ''}`;
    })
    .join('\n');
  const rumorText = input.snapshot.rumors
    .filter((r) => r.status === 'latent' || r.status === 'ripe')
    .map((r) => `- ${r.rumor_id}[${r.status}] ${r.mutated_text}`)
    .join('\n');
  const clueText = (input.snapshot.clues ?? [])
    .map(
      (c) =>
        `- ${c.clue_id}[${c.visibility}/${c.kind}] ${c.title}：${c.question}` +
        (c.knowers.length ? `｜知情:${c.knowers.join('、')}` : '') +
        (c.misinformed.length ? `｜未知/误解:${c.misinformed.join('、')}` : '') +
        (c.confirmed_facts.length ? `｜已确认:${c.confirmed_facts.join('；')}` : ''),
    )
    .join('\n');

  const pluginPrompt = collectStage2PluginPrompts(input.chat, input.snapshot, input.storyDay);
  const spanLabel =
    input.timeSpanHours !== null && Number.isFinite(input.timeSpanHours)
      ? `${input.timeSpanHours} 小时`
      : '未明（按极短间隔克制推演）';

  const system = [
    '你是「彼方世界」的 Stage 2 幕后世界主脑。',
    '物理隔离铁律：你看不见本轮主角的现场正文与玩家输入；你只负责推演镜头之外已建档人物与势力的合理演化。',
    AUTONOMY_RULE[input.chat.switches.autonomy],
    '硬性工作准则：',
    '1. 零幽灵实体铁律：严禁凭空捏造实体名单之外的新人物或虚构 entity_id！所有 entity_updates、thread_ops.owner_id、memory_appends.owner_ids、social_relation_ops、knowledge_propagations 必须严格使用下方已建档的真实实体 ID 或名称；',
    '2. 三层 LOD 分层推演：Tier 1 焦点人物可细致推演其行动与意图；Tier 2 外围人物与组织仅在时间充分流逝时通过 thread_ops.clock_delta 推进 1 格进度时钟（或微调状态），切勿每轮让全图角色同时抢戏；',
    '3. 时间尺度铁律：严格匹配【当前权威时刻】与【本轮流逝时长】推演——若仅过去几分钟至半小时，绝不编造跨越半天的事件链；若当前时刻已进入后续时段（如从清晨推进到正午、或上一场活动已经结束），先前时段人物必须同步进入当前时段的合理状态，不得停留在已结束的旧场次；无实质变化时保持克制，不要硬凑戏；',
    '4. 冲突与阻力裁决：个人高/中风险暗线推进前调用 roll_resistance 掷阻力签；若两个已建档人物/组织之间发生直接对抗、争夺或撞破秘密，必须调用 resolve_conflict 进行多方冲突裁决，并严格按裁决结果落实双方实质得失、关系印记与传闻/异常痕迹；',
    '5. 关系与知情联动：角色间态度变化、心结产生/化解写进 social_relation_ops；仅当主角的公开大事件在某组织/地区形成公认风评时，才更新 from_name=组织或地区、to_name=主角 的风评边；幕后消息沿关系边转述或传歪写进 knowledge_propagations；',
    '6. 幕后纪要定位：commit_world_delta.narrative_note 只写冷峻客观的【幕后变动台账】（3~5 条要点，格式：主体 → 动作/决策 → 客观结果或痕迹），严禁写成散文、心理描写或小说式正文；',
    '7. 零剧透渗透与现场残迹：保密暗线推进、完结(complete)或冲突裁决在当地留下旁人可见的反常表象或物理残迹时，请填 external_sign（只写表象/物证，绝不泄底牌；完结后仍会在当地保留数日供主角撞见）；人物因暗线露出的违和感填 anomaly_trace；被旁人撞见的风声进 rumor_ops；',
    '8. 严禁复活已故角色，严禁篡改冻结的 promise.content，严禁写主角现场行为；某项状态未实质变化时原样照抄或省略，严禁换词润色；幕后非公开跨地传信须基于已有关系边，无既有关系的异地人物不得凭空瞬移情报；metric_ops 仅维护全图/地区/阵营级宏观刻度，严禁为单个普通人物新建个人私事刻度（个人困境用 personal_plot 时钟）。',
  ]
    .filter(Boolean)
    .join('\n\n');

  // 停滞提醒与幕后行动强制结账（移植老彼方 3 轮 / 5 轮停滞闸）
  const stagnantNpcs = focusNpcs.filter((e) => e.state.core_stagnant_rounds >= 3);
  const forceCheckoutNpcs =
    input.chat.switches.autonomy === 'calm'
      ? []
      : focusNpcs.filter(
          (e) =>
            e.state.core_stagnant_rounds >= 5 ||
            input.snapshot.threads.some(
              (t) =>
                t.owner_id === e.entity_id &&
                (t.status === 'converging' ||
                  (t.due_day !== null && input.storyDay !== null && t.due_day <= input.storyDay)),
            ),
        );
  const stagnantBlock =
    stagnantNpcs.length > 0
      ? `【核心状态久未变化（≥3 轮）】${stagnantNpcs.map((e) => `${e.name}(已停留 ${e.state.core_stagnant_rounds} 轮)`).join('、')}。除睡眠/拘禁/病重等客观受限外，请结合其独立身份与目标推动实质生活进展，不要继续原地踏步。`
      : '';
  const checkoutBlock =
    forceCheckoutNpcs.length > 0
      ? `【幕后行动强制结账】${forceCheckoutNpcs.map((e) => e.name).join('、')} 的目标或暗线已久滞/到期：请在本轮果断给出阶段性结果（做成 / 搞砸受挫 / 被迫改道三选一），禁止继续无限期观望。`
      : '';

  // 节奏事实与张弛导演信号（客观报距上次重大变动天数 + 近况烈度定调，绝非强制配额）
  const paceParts: string[] = [];
  if (input.storyDay !== null) {
    const lastMajor = input.snapshot.last_major_change_day;
    const gapText =
      lastMajor !== null && lastMajor !== undefined
        ? Math.max(0, input.storyDay - lastMajor) === 0
          ? '当日'
          : `约 ${Math.max(0, input.storyDay - lastMajor)} 世界日`
        : '尚无记录';
    paceParts.push(`截至本轮，距上次重大世界变动：${gapText}。`);
  }
  if (input.pacingSignal?.directive) {
    paceParts.push(input.pacingSignal.directive);
  }
  const paceBlock =
    paceParts.length > 0
      ? `【节奏事实】${paceParts.join(' ')}（仅供参考，并非配额，零新增始终合法）`
      : '';

  // 只读已结束线索窗口裁剪（近 30 世界日内防重开，更早从略防长聊上下文膨胀）
  const endedThreads = input.snapshot.threads.filter(
    (t) => t.status === 'completed' || t.status === 'missed' || t.status === 'cancelled',
  );
  let skippedEnded = 0;
  const recentEndedLines = endedThreads
    .filter((t) => {
      if (input.storyDay === null || t.ended_day === null || t.ended_day === undefined) return true;
      if (input.storyDay - t.ended_day > 30) {
        skippedEnded++;
        return false;
      }
      return true;
    })
    .slice(-10)
    .map((t) => `- ${t.thread_id}「${t.title}」(${t.status})${t.result ? `：${t.result}` : ''}`);
  const endedBlock =
    recentEndedLines.length > 0 || skippedEnded > 0
      ? `【近期已了结线索（只读，严禁重开）】\n${recentEndedLines.join('\n') || '（无近 30 日内了结项）'}${skippedEnded > 0 ? `\n（另有 ${skippedEnded} 条 30 日前已了结旧线索从略）` : ''}`
      : '';

  const crisisBlock =
    (input.metricCrises?.length ?? 0) > 0
      ? `【宏观危机引爆令（高压触顶，本轮必须结算爆发）】\n` +
        input.metricCrises!
          .map(
            (c) =>
              `- ${c.name}（当前 ${c.value}/100，${c.visibility === 'secret' ? '暗流' : '公开'}）：${c.rationale || '压力已达临界点'} → 请在本轮将其转化为一次不可逆的实质事件（写入 world_plot/rumor_ops/entity_updates），并在 metric_ops 中把该刻度主动回调 20~35 点泄压。`,
          )
          .join('\n')
      : '';

  const collisionBlock =
    (input.collisions?.length ?? 0) > 0
      ? `【时空碰撞雷达（同地/利益交锋机会）】\n` +
        input.collisions!
          .map(
            (c) =>
              `- [${c.place}] ${c.actors.map((a) => `${a.name}(${a.id})`).join(' × ')}｜${c.tension}`,
          )
          .join('\n') +
        '\n（以上为本时段同地或利益对撞方；如有戏剧价值，可顺势推演幕后偶遇、撞破秘密或调用 resolve_conflict 裁决胜负）'
      : '';

  const inflectionBlock =
    (input.beliefInflections?.length ?? 0) > 0
      ? `【信念拐点·可触发人生/目标质变】\n` +
        input.beliefInflections!
          .map(
            (b) =>
              `- ${b.name}(${b.entity_id}) 当前目标：「${b.current_goal || '无'}」` +
              (b.reflections.length ? `｜累计信念：${b.reflections.join('；')}` : '') +
              (b.unresolvedStrongModifiers.length
                ? `｜未解强印记：${b.unresolvedStrongModifiers.join('、')}`
                : ''),
          )
          .join('\n') +
        '\n（上述人物已积累足够心理转折，本轮可授权其发生不可逆的目标/暗线转向，正式改写 current_goal 或 secret_scheme、记入反思结晶，并可在 entity_updates.add_scar 沉淀 1 条经历留痕）'
      : '';

  const echoBlock =
    (input.consequenceEchoes?.length ?? 0) > 0
      ? `【过往因果回声（旧伏笔与未了后果，可自然呼应，非强制）】\n` +
        input.consequenceEchoes!
          .map(
            (m) =>
              `- (${m.story_time || `序${m.reveal_order}`}) ${m.summary}` +
              (m.open_hooks?.length ? `｜未结伏笔:${m.open_hooks.join('、')}` : ''),
          )
          .join('\n')
      : '';

  const relationSignalBlock =
    (input.autonomousRelationSignals?.length ?? 0) > 0
      ? `【关系自主动态雷达（忽视度 / 情绪缓冲 / 摊牌临界）】\n` +
        input.autonomousRelationSignals!
          .map(
            (s) =>
              `- ${s.name}(${s.stage}${s.attachment_style ? `,${s.attachment_style}` : ''})｜失联${s.neglect_rounds}轮｜当前态:${s.emotion_state}` +
              (s.core_boundary ? `｜底线:${s.core_boundary}` : '') +
              (s.unresolved_neg_modifiers.length
                ? `｜未解负心结:${s.unresolved_neg_modifiers.join('、')}`
                : '') +
              ` → ${s.directive}`,
          )
          .join('\n') +
        '\n（以上角色拥有独立人格与底线，不会无条件等待或一味讨好；可按需结合 entity_updates.proactive_reach 与 autonomous_relation_ops 自主推进）'
      : '';

  // 常驻世界观基线置顶，最大化跨轮与多跳前缀缓存命中
  const playerProfile =
    input.playerName?.trim() || input.playerPersona?.trim()
      ? [
          '【主角档案（玩家本人，严禁建档或编造其现场行为；关系网中代表 PLAYER）】',
          input.playerName?.trim() ? `姓名：${input.playerName.trim()}` : '',
          input.playerPersona?.trim() ? input.playerPersona.trim() : '',
        ]
          .filter(Boolean)
          .join('\n')
      : '';
  const staticTurn0 = [
    input.worldLore ? `【常驻世界观基线】\n${input.worldLore}` : '',
    playerProfile,
  ]
    .filter(Boolean)
    .join('\n\n');

  const dynamicTurn0 = [
    `【当前权威时刻】${input.storyTime || '未知'}（剧情日:${input.storyDay ?? '未知'}｜剧情序:${input.storyOrder}｜本轮流逝时长:${spanLabel}${input.snapshot.weather ? `｜天时:${input.snapshot.weather}` : ''}）`,
    pluginPrompt,
    paceBlock,
    crisisBlock,
    stagnantBlock,
    checkoutBlock,
    collisionBlock,
    inflectionBlock,
    relationSignalBlock,
    `【Tier 1 · 焦点幕后 NPC（细推演，${focusNpcs.length} 人）】\n${focusNpcText || '无'}`,
    peripheralNpcText ? `【Tier 2 · 外围幕后 NPC（按时钟低频推进，${peripheralNpcs.length} 人）】\n${peripheralNpcText}` : '',
    factionText ? `【Tier 2 · 已知活跃组织/势力（${activeFactions.length} 个）】\n${factionText}` : '',
    socialRelText ? `【当前关键关系网与未解印记】\n${socialRelText}` : '',
    regionText ? `【已知地区层级与局势】\n${regionText}` : '',
    metricsText ? `【宏观局势刻度】\n${metricsText}` : '',
    threadsText ? `【活跃推进项与进度时钟】\n${threadsText}` : '',
    endedBlock,
    clueText ? `【当前未解线索与信息差（幕后角色须严守知情/未知边界，变动可用 clue_ops）】\n${clueText}` : '',
    rumorText ? `【活跃传闻】\n${rumorText}` : '',
    memText ? `【预筛热记忆】\n${memText}` : '',
    echoBlock,
    input.toolsSupported === false
      ? '【当前接口不支持原生工具调用：请直接输出单个合法 JSON 对象（不要包裹 Markdown 解释），结构为】\n' +
        '{"narrative_note":"3~5条客观幕后台账","focal_highlights":["1~3条头条"],"voice_snippets":[{"entity_name":"","text":""}],"entity_updates":[{"name":"","doing":"","mood_state":"","next_intent":"","current_goal":"","inner_burden":"","secret_scheme":"","anomaly_trace":"","resources":"","location_detail":"","afterglow_note":"","proactive_reach":{"medium":"","message":""}}],"thread_ops":[{"op":"add|update|complete|cancel","thread_id":"","kind":"personal_plot|world_plot|schedule","owner_id":"","title":"","content":"","visibility":"public|secret","clock_steps":6,"clock_delta":1,"external_sign":"","result":""}],"metric_ops":[],"rumor_ops":[],"disclosure_ops":[],"memory_appends":[],"reflections":[],"social_relation_ops":[],"autonomous_relation_ops":[],"knowledge_propagations":[],"clue_ops":[]}\n若无实质变动，仅填 narrative_note 与空数组即可。'
      : `请开始推演：结合各人物的目标/心事/暗线账本${factionOn ? '与组织的诉求/动向' : ''}推进实质变化；暗线行动在外留下可观察伏笔时可写入 anomaly_trace、external_sign 或 rumor_ops（绝不向公开字段泄底牌）。如已掌握全部信息，可直接调用 commit_world_delta；若本轮确实无实质幕后变动，提交空变更集即可。`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: staticTurn0 ? `${staticTurn0}\n\n${dynamicTurn0}` : dynamicTurn0,
      ...(staticTurn0 ? { cache_prefix_len: staticTurn0.length } : {}),
    },
  ];
}

// ── Stage 2 正交工具集（4 把核心；开启小剧场开关才下发第 5 把） ──
export function buildStage2Tools(options?: {
  theaterEnabled?: boolean;
  factionTurnEnabled?: boolean;
}): LlmToolDef[] {
  const tools: LlmToolDef[] = [
    {
      type: 'function',
      function: {
        name: 'query_memory',
        description: '从当前分支可见记忆库中检索旧账（带延迟揭晓防剧透门禁与盲区雷达）。',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: '检索关键词或问题' },
            entity_ids: { type: 'array', items: { type: 'string' }, description: '限定实体 ID' },
            kinds: {
              type: 'array',
              items: { type: 'string', enum: ['chronicle', 'episodic', 'rumor', 'reflection', 'pinned'] },
            },
            sort_by: { type: 'string', enum: ['hybrid', 'rarity', 'diversity'] },
            limit: { type: 'integer', minimum: 1, maximum: 15 },
          },
          required: ['query'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'inspect_entity',
        description: '按需精读指定实体的冷档案：完整关系边、历史推进项、组织底线与筹码。',
        parameters: {
          type: 'object',
          properties: {
            entity_ids: { type: 'array', items: { type: 'string' } },
          },
          required: ['entity_ids'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'roll_resistance',
        description: '对单个主体的中/高风险暗线或行动进行代码随机阻力掷骰，决定成败与摩擦代价。',
        parameters: {
          type: 'object',
          properties: {
            actor_id: { type: 'string' },
            action: { type: 'string' },
            risk_level: { type: 'string', enum: ['low', 'mid', 'high'] },
          },
          required: ['actor_id', 'action', 'risk_level'],
        },
      },
    },
    {
      type: 'function',
      function: {
        name: 'resolve_conflict',
        description:
          'Concordia 式多方冲突裁决：当两名已建档人物/组织之间发生直接对抗、争夺地盘/筹码或撞破秘密时，按双方实力筹码与代码随机掷骰裁定胜负与现实代价。',
        parameters: {
          type: 'object',
          properties: {
            initiator_id: { type: 'string', description: '主动出击方的已建档实体 ID 或名称' },
            target_id: { type: 'string', description: '对抗/防守方的已建档实体 ID 或名称' },
            stakes: { type: 'string', description: '本次冲突争夺的具体赌注或事件' },
            initiator_edge: {
              type: 'string',
              enum: ['advantage', 'even', 'disadvantage'],
              description: '发起方当前局势相对优劣势',
            },
            risk_level: { type: 'string', enum: ['low', 'mid', 'high'] },
          },
          required: ['initiator_id', 'target_id', 'stakes'],
        },
      },
    },
  ];

  if (options?.theaterEnabled) {
    tools.push({
      type: 'function',
      function: {
        name: 'run_backstage_scene',
        description:
          '每轮最多调用 1 次：拉 2~3 名在世未出场 NPC 进入各自隔离视角的对手戏实演，生成带偏见的主观记忆。',
        parameters: {
          type: 'object',
          properties: {
            participant_ids: {
              type: 'array',
              items: { type: 'string' },
              minItems: 2,
              maxItems: 3,
            },
            location: { type: 'string' },
            premise: { type: 'string' },
          },
          required: ['participant_ids', 'location', 'premise'],
        },
      },
    });
  }

  tools.push({
    type: 'function',
    function: {
      name: 'commit_world_delta',
      description: '提交本轮幕后推演的全部实质变更、手记焦点、一句心声与可选反思信念结晶。',
      parameters: {
        type: 'object',
        properties: {
          narrative_note: {
            type: 'string',
            description: '客观《幕后变动台账》（3~5 条简明事实要点：主体 → 动作/决策 → 客观结果或痕迹；禁止写成散文或小说正文）',
          },
          focal_highlights: {
            type: 'array',
            items: { type: 'string' },
            description: '本轮最有戏剧张力的 1~3 条焦点头条',
          },
          voice_snippets: {
            type: 'array',
            items: {
              type: 'object',
              properties: { entity_name: { type: 'string' }, text: { type: 'string' } },
              required: ['entity_name', 'text'],
            },
          },
          entity_updates: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                entity_id: { type: 'string' },
                name: { type: 'string' },
                doing: { type: 'string' },
                mood_state: { type: 'string' },
                next_intent: { type: 'string' },
                current_goal: { type: 'string', description: '这段时间在推进的实质目标' },
                inner_burden: { type: 'string', description: '卡在心里的刺/纠结（公开可感知）' },
                secret_scheme: { type: 'string', description: '私下盘算与暗线计划（仅幕后可见，不入主AI）' },
                anomaly_trace: { type: 'string', description: '暗线在外留下的可观察异常痕迹（不泄底牌）' },
                resources: { type: 'string', description: '此刻能调动且外人可见的人力/财力/渠道/把柄' },
                location_detail: { type: 'string' },
                location_region_id: { type: 'string' },
                afterglow_note: { type: 'string' },
                add_scar: {
                  type: 'string',
                  description:
                    '仅在角色触发信念拐点、破局或重大冲突反噬时沉淀 1 条长期经历留痕（≤25字，如习惯/心防变化）；普通轮次禁填（会被代码门控拦截）',
                },
                ...(options?.factionTurnEnabled
                  ? {
                      doctrine: { type: 'string' },
                      leverage: { type: 'string' },
                      faction_goal: { type: 'string', description: '组织核心诉求/目标' },
                      territory: { type: 'string', description: '组织覆盖范围' },
                      leader_name: { type: 'string', description: '组织负责人' },
                    }
                  : {}),
                external_relations: { type: 'string', description: '地区或组织的对外关系' },
                situation: { type: 'string', description: '地区当前局势/社会氛围' },
                controller: { type: 'string', description: '地区主事方' },
                visibility: {
                  type: 'string',
                  enum: ['public', 'secret'],
                  description: '仅当原保密组织/地区曝光转公开时填 public；严禁把已公开的社团/地区改为 secret（保密计划写进 secret_scheme 或 thread_ops）',
                },
                proactive_reach: {
                  type: 'object',
                  properties: {
                    medium: { type: 'string' },
                    message: { type: 'string' },
                  },
                  required: ['medium', 'message'],
                },
              },
              required: ['name'],
            },
          },
          thread_ops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['add', 'update', 'complete', 'cancel'] },
                thread_id: { type: 'string' },
                kind: { type: 'string', enum: ['personal_plot', 'world_plot', 'schedule'] },
                owner_id: { type: 'string' },
                location_region_id: { type: 'string', description: '线索关联地区名或 ID（无归属者的公共/区域世界线建议填）' },
                title: { type: 'string' },
                content: { type: 'string' },
                visibility: { type: 'string', enum: ['public', 'secret'] },
                catalyst: { type: 'string' },
                due_day: { type: 'number' },
                due_label: { type: 'string' },
                missed_outcome: { type: 'string' },
                risk_level: { type: 'string', enum: ['low', 'mid', 'high'] },
                clock_steps: { type: 'integer', minimum: 2, maximum: 12, description: '进度时钟总格数（如 4/6/8）' },
                clock_delta: { type: 'integer', minimum: -4, maximum: 4, description: '本轮时钟推进/回退格数' },
                external_sign: { type: 'string', description: '保密暗线在当地留下的纯表象反常征兆（绝不泄底牌）' },
                result: { type: 'string' },
              },
              required: ['op'],
            },
          },
          metric_ops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                metric_id: { type: 'string' },
                name: { type: 'string' },
                kind: { type: 'string', enum: ['pressure', 'growth'] },
                delta: { type: 'number' },
                value: { type: 'number' },
                trend: { type: 'string', enum: ['rising', 'stable', 'falling'] },
                region_id: { type: 'string' },
                ...(options?.factionTurnEnabled ? { faction_id: { type: 'string' } } : {}),
                visibility: { type: 'string', enum: ['public', 'secret'] },
                rationale: { type: 'string' },
              },
              required: ['name'],
            },
          },
          rumor_ops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['add', 'mutate', 'adopt'] },
                rumor_id: { type: 'string' },
                core_fact: { type: 'string' },
                mutated_text: { type: 'string' },
                channels: { type: 'array', items: { type: 'string' } },
                earliest_reveal_day: { type: 'number' },
                ttl_days: { type: 'number' },
                visibility: { type: 'string', enum: ['public', 'secret'] },
                origin_region_id: { type: 'string', description: '传闻发源地区名或 ID' },
                spread_scope: {
                  type: 'string',
                  enum: ['local', 'regional', 'global'],
                  description: 'local=仅发源地可见，regional=同区/邻区，global=全域传播',
                },
                external_sign: { type: 'string', description: '保密传闻在发源地可见的零剧透反常表象' },
              },
              required: ['op'],
            },
          },
          disclosure_ops: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                subject_id: { type: 'string' },
                relation: { type: 'string', enum: ['实为', '曝光为', '隶属真相'] },
                object_id: { type: 'string' },
                reveal_order: {
                  type: 'integer',
                  description: '揭晓剧情序：尚未公开曝光的秘密马甲/隶属填 999999；仅在已公开揭晓时填当前剧情序',
                },
              },
              required: ['subject_id', 'relation', 'object_id'],
            },
          },
          memory_appends: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                owner_ids: { type: 'array', items: { type: 'string' } },
                entity_ids: { type: 'array', items: { type: 'string' } },
                focal_entity_ids: { type: 'array', items: { type: 'string' } },
                concepts: { type: 'array', items: { type: 'string' } },
                open_hooks: { type: 'array', items: { type: 'string' } },
                summary: { type: 'string' },
                full_text: { type: 'string' },
                source_type: { type: 'string', enum: ['witnessed', 'told', 'inferred', 'rumor'] },
                source_detail: { type: 'string' },
                visibility: {
                  type: 'string',
                  enum: ['public', 'secret'],
                  description: '默认 secret（仅幕后可用）；仅当属于公开新闻/传闻时填 public',
                },
                is_fallible: { type: 'boolean' },
                salience: { type: 'string', enum: ['milestone', 'high', 'normal', 'low'] },
                supersedes_hint: { type: 'string' },
              },
              required: ['summary', 'source_type', 'source_detail'],
            },
          },
          reflections: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                entity_id: { type: 'string' },
                trigger: { type: 'string' },
                insight: { type: 'string' },
              },
              required: ['entity_id', 'insight'],
            },
          },
          social_relation_ops: {
            type: 'array',
            description: '非对称全实体关系变动与具名心结/恩情印记（仅限已建档真实实体）',
            items: {
              type: 'object',
              properties: {
                from_name: { type: 'string' },
                to_name: { type: 'string' },
                relation_type: { type: 'string' },
                summary: { type: 'string' },
                trust_delta: { type: 'number' },
                respect_delta: { type: 'number' },
                bidirectional: { type: 'boolean' },
                add_modifier: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    polarity: { type: 'string', enum: ['positive', 'negative', 'complex'] },
                    intensity: { type: 'string', enum: ['微', '小', '中', '大'] },
                    ttl_days: { type: 'integer' },
                  },
                  required: ['label'],
                },
                resolve_modifier_label: { type: 'string' },
              },
              required: ['from_name', 'to_name'],
            },
          },
          autonomous_relation_ops: {
            type: 'array',
            description:
              '幕后活跃角色对主角的自主情绪态与底线反应（冷战/独处缓冲/裂痕摊牌预警/长期失联≥10轮主动留信离开/情绪平复）',
            items: {
              type: 'object',
              properties: {
                entity_name: { type: 'string' },
                action: {
                  type: 'string',
                  enum: ['cold_war', 'solitude', 'crisis_warning', 'rupture_leave', 'ease_mood'],
                },
                reason: { type: 'string' },
                attachment_style: {
                  type: 'string',
                  enum: ['secure', 'anxious', 'avoidant', 'disorganized'],
                },
                core_boundary: { type: 'string' },
              },
              required: ['entity_name', 'action', 'reason'],
            },
          },
          knowledge_propagations: {
            type: 'array',
            description: '信息沿关系边传播（如实转述或走样传话）',
            items: {
              type: 'object',
              properties: {
                memory_hint: { type: 'string' },
                from_name: { type: 'string' },
                to_name: { type: 'string' },
                medium: { type: 'string' },
                distorted_summary: { type: 'string' },
              },
              required: ['memory_hint', 'from_name', 'to_name'],
            },
          },
          clue_ops: {
            type: 'array',
            description: '幕后新增/更新/结案未解线索与信息差（幕后新产生的秘密默认 visibility=secret 防剧透；角色得知真相时同步更新 knowers/misinformed）',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['upsert', 'resolve'] },
                clue_id: { type: 'string' },
                title: { type: 'string' },
                kind: { type: 'string', enum: ['clue', 'info_gap', 'foreshadow'] },
                visibility: { type: 'string', enum: ['public', 'secret'] },
                question: { type: 'string' },
                related_names: { type: 'array', items: { type: 'string' } },
                knowers: { type: 'array', items: { type: 'string' } },
                misinformed: { type: 'array', items: { type: 'string' } },
                confirmed_facts: { type: 'array', items: { type: 'string' } },
                next_step: { type: 'string' },
                resolution: { type: 'string' },
              },
              required: ['op', 'title'],
            },
          },
          ...(options?.factionTurnEnabled ? { faction_turn_ran: { type: 'boolean' } } : {}),
        },
        required: ['narrative_note'],
      },
    },
  });

  return tools;
}
