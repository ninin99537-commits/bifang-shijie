import { z } from 'zod';
import {
  type DialogueLineSchema, FactionDecisionSchema, GoalOutcomeSchema,
  formatPromiseTime, formatStoryTimeWithWeekday, formatThreadContent,
  isCalendarDayMode, isEntityRomanceActive, isNarrativeRecord, isUncertainMemory,
  PROMISE_ACTIONS,
  RUMOR_SCOPES,
  type ChatMeta,
  type MemoryRecord,
  type Stage1Output,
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
import { factionRepresentatives, isBackstageEntity, isOpenFact } from '@/rules/social-contact';
import { formatResources, projectBackstageEnvironment } from '@/projection/worldbook';
import type { LlmMessage, LlmToolDef } from './llm-client';

const AUTONOMY_RULE: Record<ChatMeta['switches']['autonomy'], string> = {
  calm: '自主度：静水。保持温和守序的日常推进，不制造剧烈个人转折。',
  living: '自主度：活水。允许个人尺度的不可逆小决定（换差事、失约放弃、NPC 间闹翻或结盟）。',
  wild: '自主度：野生。允许高风险暗线与危机在无人干预时走向局部转折或提前摊牌。',
};

const EMOTION_ZH: Record<string, string> = {
  cold_war: '冷战', jealous: '吃醋', solitude: '独处缓冲', crisis: '裂痕预警', ruptured: '已破局',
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

const GOAL_RULE = '对照本人原有目标。确有得失才在该人物更新附 goal_outcome，target 指原目标所在字段，change 指本次发生实际变化并同时填写的字段，evidence 说明事件、得失与下一次机会。受阻但无损失、改写、等候不报。改道必须更新原目标。已有个人线用时钟净进退或结案，不重复造线。';

const DEADLINE_RULE = 'due_label 保留原话。结合立约当日、备选与宽限给最后期限 due_day。公历填 YYYY-MM-DD，非公历按剧情日序号推算（本轮剧情日=上轮剧情日+days_elapsed，如本轮第6天，三天后填9）。确切钟点另给 due_minute（0至1439，16:00为960）。含糊、周期或条件未定时省略相应数字。';

const goalFields = z.toJSONSchema(GoalOutcomeSchema);
const dialogueLine = { speaker_name: '说话人姓名或稳定称谓，玩家填PLAYER', text: '连续逐字原话，不含外层引号。被动作或旁白隔开时分条署名，即使同一人也不要合并' } satisfies z.infer<typeof DialogueLineSchema>;
const rumorChannels = 'channels 只填参与传播的已建档人物、组织或地区的准确名称或编号，不填人群泛称、媒介或闲聊方式。';
const npcProfile = {
  identity_anchor: '公开身份、日常职责及与当前处境的联系', personality: '面对什么情境，习惯怎样选择',
  speech_habit: '从实际台词归纳称呼、语气和句式', current_goal: '持续争取的具体结果及阻碍，区别于下一步动作',
  inner_burden: '可从言行看出的持续顾虑或两难', resources: '实际能调动的公开人脉、职权或渠道',
} satisfies Partial<Stage1Output['on_scene_updates'][number]>;
const profileContract = JSON.stringify(npcProfile).slice(1, -1);

function playerRelations(snapshot: WorldSnapshot) {
  return new Map(snapshot.relations.filter(r => r.to_id === 'PLAYER').map(r => [r.from_id, r]));
}

function playerProfile(input: { playerName?: string; playerPersona?: string }, rule: string) {
  const name = input.playerName?.trim(), persona = input.playerPersona?.trim();
  return name || persona ? [`【主角档案（${rule}）】`, name && `姓名：${name}`, persona].filter(Boolean).join('\n') : '';
}

// ── Stage 1：现场书记员（唯一看见本轮正文与玩家输入） ─────────
export function buildStage1Messages(input: {
  chat: ChatMeta;
  baseSnapshot: WorldSnapshot;
  priorMemories?: readonly MemoryRecord[];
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
  const playerRelByNpcId = playerRelations(input.baseSnapshot);
  const stanceOn = isPluginEnabled('stance', input.chat, input.baseSnapshot, input.previousStoryDay);
  const romanceOn = isPluginEnabled('romance', input.chat, input.baseSnapshot, input.previousStoryDay);
  const scene = input.userInput + '\n' + input.latestReply;
  const prior = input.priorMemories ?? [];
  const involved = new Set(input.baseSnapshot.entities
    .filter(e => e.status !== 'archived' && [e.name, ...e.aliases].some(n => n.trim() && scene.includes(n)))
    .flatMap(e => [e.entity_id, ...(e.merged_from_ids ?? [])]));
  // 先为本轮出现的每个人留一条本人所知，再选相关旧事，按发生顺序展示完整条目。
  const factsById = new Map<string, MemoryRecord>();
  const old = prior.filter(m => !isNarrativeRecord(m) && m.kind !== 'reflection' && m.visibility !== 'secret').reverse();
  const addFact = (m?: MemoryRecord) => { if (m && factsById.size < 12) factsById.set(m.memory_id, m); };
  for (const id of involved) addFact(old.find(m => m.owner_ids.includes(id)));
  for (const m of old) {
    if ([...m.owner_ids, ...m.entity_ids, ...m.focal_entity_ids].some(id => involved.has(id))) addFact(m);
  }
  const facts = [...factsById.values()].sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
  const batchFloors = input.isMultiFloorBatch
    ? [...input.latestReply.matchAll(/^【第 (\d+) 楼 · AI 正文】$/gm)].map(m => m[1]) : [];
  const dialogueBudget = input.isMultiFloorBatch
    ? `合批按每个正文楼分别选 0~4 句，合计最多 ${4 * Math.max(2, batchFloors.length)} 句。逐楼核对立约、反转和隐情，勿只选末楼；`
    : '普通单楼严控 0~4 句（过渡楼 0~2 句，无关键台词省略），仅重磅摊牌、密集立约时可放宽至最多 6 句。';
  const pastChronicles = prior.filter(m => isNarrativeRecord(m) && !isUncertainMemory(m)).reverse();
  const evidence = new Set<string>();
  const activeNames = input.baseSnapshot.entities
    .filter((e) => e.status !== 'archived' && e.status !== 'unintroduced')
    .map((e) => {
      const tags: string[] = [e.kind];
      if (e.parent_id && entityNameById.has(e.parent_id)) {
        tags.push(`隶属:${entityNameById.get(e.parent_id)}`);
      }
      if (e.status === 'deceased') tags.push(e.kind === 'faction' ? '已消亡' : '已故');
      if (e.visibility === 'secret') tags.push('保密');
      if (e.name_provisional) tags.push('暂代名');
      if (e.kind === 'npc' && e.status !== 'deceased') {
        const names = [e.name, ...e.aliases.filter(n => n.trim().length >= 2)].filter(Boolean);
        if (e.status === 'active' && e.visibility !== 'secret' && names.some(n => scene.includes(n))) {
          const profile = { identity_anchor: e.identity_anchor === e.name ? '' : e.identity_anchor,
            personality: e.personality, speech_habit: e.speech_habit, inner_burden: e.state.inner_burden,
            current_goal: e.state.current_goal, resources: e.state.resources } satisfies Record<keyof typeof npcProfile, string | undefined>;
          const gaps = Object.entries(profile).filter(([k, v]) => !v && !e.locked_fields.includes(k)).map(([k]) => k);
          if (gaps.length) {
            tags.push(`可据实补:${gaps.join('/')}`);
            const matchesId = (id: string) => id === e.entity_id || e.merged_from_ids?.includes(id);
            const last = pastChronicles.find(m => m.entity_ids.some(matchesId) || m.focal_entity_ids.some(matchesId));
            if (last) evidence.add(last.summary);
          }
          if (profile.identity_anchor) tags.push(`身份:${profile.identity_anchor}`);
          if (e.personality) tags.push(`性格:${e.personality}`);
          if (e.speech_habit) tags.push(`言行:${e.speech_habit}`);
        }
        if (e.state.current_goal) tags.push(`目标:${e.state.current_goal}`);
        if (e.state.resources) tags.push(`筹码:${e.state.resources}`);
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
    .map(e => `${e.name}(${e.kind}${e.visibility === 'secret' ? ',保密' : ''}${e.identity_anchor ? `:${e.identity_anchor}` : ''})`)
    .join('；');

  const activePromises = input.baseSnapshot.threads
    .filter((t) => t.kind === 'promise' && t.status === 'active')
    .map((t) => `${t.thread_id} ${t.owner_id ? entityNameById.get(t.owner_id) ?? '' : ''}「${t.title}」${formatThreadContent(t)} ${formatPromiseTime(t)}`)
    .join('\n');

  const proto = input.baseSnapshot.protagonist;
  const resources = proto && formatResources(proto, true);
  const pendingNote = proto?.resource_note_reviewed ? '' : proto?.resources;
  const protoLine = proto
    ? [
        proto.identity ? `身份:${proto.identity}` : '',
        proto.outfit ? `衣着:${proto.outfit}` : '',
        proto.status
          ? `状态:${proto.status}${proto.status_until_label ? `(${proto.status_until_label})` : ''}`
          : '',
        resources ? `资源:${resources}` : '',
      ]
        .filter(Boolean).join('｜')
    : '';
  const itemsText = input.baseSnapshot.items.map(it =>
    `- ${it.name}${it.quantity !== undefined ? `×${it.quantity}` : ''}（属:${it.owner}${it.location ? `｜存:${it.location}` : ''}${it.status ? `｜${it.status}` : ''}）${it.brief ? `：${it.brief}` : ''}`,
  ).join('\n');
  const cluesText = (input.baseSnapshot.clues ?? [])
    .map(
      (c) =>
        `- ${c.clue_id}[${c.visibility}] ${c.title}：${c.question}` +
        (c.knowers.length ? `｜知情:${c.knowers.join('、')}` : '') +
        (c.misinformed.length ? `｜未知/误解:${c.misinformed.join('、')}` : ''),
    )
    .join('\n');
  const skillsText = input.chat.switches.skills ? input.baseSnapshot.skills.map(s =>
    `- ${s.name}${s.kind || s.level ? `（${[s.kind, s.level].filter(Boolean).join('·')}）` : ''}${s.brief ? `：${s.brief}` : ''}`,
  ).join('\n') : '';

  const pluginPrompts = collectStage1PluginPrompts(input.chat, input.baseSnapshot, input.previousStoryDay);

  const system = [
    '你是「彼方世界」的 Stage 1 现场书记员。',
    '职责：只从本轮正文与玩家输入中精准提取客观现场事实，严禁编造未发生的情节，严禁预测幕后角色活动。',
    '铁律：',
    '1. 只输出一个合法 JSON 对象，字段名严格遵循下方契约；',
    '2. 已故人物与已消亡组织绝不复活。正文明确确认人物死亡或组织消亡、解散时才填 deceased_reports，暂时失联或停摆不算。锁定字段不要改写。',
    '3. 建档准入门槛（严守）：',
    '   - 严禁给一次性功能路人/群演/纯背景板（如未互动的路过行人、普通围观者、无名摊贩/店员/车夫）建档；',
    '   - 不要把玩家主角本人建档为 NPC；',
    '   - 建档看持续作用。报过姓名、点名、一次答疑或履行日常职责都不足以建档。未报真名但反复参与、承担待履行责任或掌握关键线索者，才用可辨认的稳定称呼暂代并置 name_provisional: true；',
    '   - 若先前以暂代名建档的角色在本轮揭晓真名，必须写入 entity_renames，绝不另建重复档案；',
    '   - 「待登场设定实体」用正式名登记 presence_map，不重复建档。当面登场填 on_scene，远程互动填 remote，仅提及填 mentioned，不填 on_scene_updates；',
    '   - 新建有持续戏份的人物时逐项核对身份、处事方式、说话习惯、目标、顾虑和可用资源。身份写清他是谁、平时负责什么、眼下为什么做这件事。再出场用 on_scene_updates 补缺或细化过短的旧档。只写本轮有依据的增量，不抄已有描述，不因名单标了缺项就替离场者补档。新人物在场或远程互动也要报告当下状态。',
    '   - 可以从实际称呼、说话方式、连续选择和付出的代价归纳人物特点。用具体情境和行为写完整短句，例如“谈价总先问谁担损失，再开价”，不要只填“谨慎”。单次情绪不定性，临时动作不当长期目标。没有证据就省略，尤其不能猜年龄、外貌、身世、绝对底线或秘密。',
    '4. 只提取新立的承诺，owner_name 必须明确填写与主角相约的建档对方，仅主角自己的计划填 PLAYER。content 冻结保留原约、物品和地点，禁止塞入临时比分或进度。' + DEADLINE_RULE,
    '   - 对照进行中承诺，按原编号填 resolved_promise_ids。条件确定（如赌约已分胜负）、部分履行（如归还部分欠款）填 progressed，result 完整写清当前已完成与剩余义务，不重抄旧进度，不改期，不另建约定。仅正文确认全部履约、取消或双方改期时用相应终态或改期。改期填新期限，不另建约定。仅提及、打算或到期不算履约，系统会在本轮事实结算后检查错过。',
    '5. 有实质进展时填 chronicle_entry。summary 具名概括谁做了什么、结果如何；detail 依次交代起因、双方行动、条件、结果和未了之事，区分事实与转述。纯过渡可省略。',
    `   - key_dialogue 只摘录最关键的原话：${dialogueBudget}只保留改变决定、关系、约定、信息差/说漏嘴的半句话或极具辨识度的金句（立约条件与回应若缺一不可则成对保留）；严禁摘抄打招呼寒暄（早上好/我回来了）、纯应和垫话（嗯/知道了/行吧）和日常动作口令（快吃/洗手/小心脚下），这些写入 detail 即可。按发生顺序逐句署名逐字摘录，不得改写、截断、杜撰、照抄前情或把旁白和玩家指令当台词，说话人不明不猜。`,
    '   - 纪要写法铁律：①摒弃“权力滤镜”，禁止将正常亲密互动或调情脑补定性为“支配/掌控/瓦解抵抗/屈服/臣服”；②严禁在末尾加抒情总结或氛围升华废话（如“度过了难忘的一夜”“感情得到升华”），必须以最后一个具体动作或对白直接句号收尾；',
    '6. 现场活账本（增量维护，未变省略）：',
    '   - continuation_ops：仅照抄本次清单的 point_id，每项一次。keep 保留，wait 条件未到原样保留，completed 已回应或 invalidated 确定失效必须给出本轮依据 evidence。换场、换话题不算完成。新增用 add，省略 point_id，text 写待接动作，condition 写触发条件。不要重报旧项或重复承诺。',
    '   - protagonist_update：仅记主角动态衣着(outfit)、身体/异常状态(status，恢复用 clear_status=true，临时状态可填 status_until_label，自动恢复日另给 status_until_day)、身份(identity)。resource_changes 只报归主角所有或由主角保管支配的随身资源（已耗尽、交还他人或放回公共处的填 null 移出，勿把他人/公用财物记成主角资源）；新建名须简短稳定（如“现金”“物资”），改删已有项时 name 必须一字不差照抄下方引号内原名或填编号 R1/R2。每项只报一次，value 填变动后余量含单位（零有效），明确失去填 null，未兑现的约定不入账。' + (proto?.resource_fields ? '已关联变量只读，不得用别名重复计入。若已有剧情项确定与关联项是同一笔，用原名和 null 移除重复的剧情项。其余资源照常更新。' : ''),
    '   - item_ops：仅收关键道具/信物/钥匙/证据/重要装备，绝不收常见日用品；物品被彻底消耗/损毁/丢弃时先写入本轮纪要再 op="remove"；',
    '   - clue_ops：同一件事保留原题，用已有 clue_id 更新问题与进展，不因换问法另开一条。不同事件取能区分的标题。主角已察觉的问题标 public，隐藏答案单独记 secret。只揭开一部分时，公开面只写主角已知内容，标题也不得泄密。knowers 知情者和 misinformed 未知或误解者填具体名字，主角用 PLAYER。转述、猜想不写入 confirmed_facts。已过时的短期过渡线索及时 resolve 移出；同一条线索事实积累过多时，在 confirmed_facts 合并精简为 3~5 条核心要点并设 replace_facts=true。结案先记入纪要，再按对应 clue_id 执行 resolve。',
    '   - on_scene_updates 的 doing 和 next_intent 只写正文已表现的动作和明确透露的打算。换动作后没报新打算会清空旧打算，原计划仍有效时请重报。只提及或没有回复不能推断对方私下的行动和动机。',
    '7. chronicle_entry 只记录整楼经过和原话，含传闻时明确是谁说的；待办写 open_hooks，保留时间与条件。整楼不给任何角色当作个人见闻。逐件用 memory_events 只记有后续影响的认知差异、需追踪或能传递的具体事实。仅主角自己做过的普通动作已入纪要就不再复述；不得因此省略其他人的知情范围、私下见闻或更正。owner_names 只填实际听到或看见该件事的人，主角用 PLAYER。同场、提及、被议论都不算知情；私聊、内心推断与公开规则务必分开。每项需注明 source_detail，推测用 inferred，传闻用 rumor。',
    '首次当面或远程告知用 told，双方须在 presence_map 标明在场或远程，speaker_name 填说话者，owner_names 仅填一名听者，medium 填渠道；summary 只写实际转述内容。其他来源省略说话者和渠道。听者的私人反应另记。旧事直接转述用 knowledge_propagations.memory_id，纠正本人旧认知用 supersedes_id，只照抄下列编号，缺编号不得用文字替代或重复登记。',
    '   - 只有确有可流传的风声或可见痕迹才写 world_ripples。origin_region_id 填实际发源地区名或编号，省略表示主角所在地。仅影响所在地的局部事态用 local。已传开的说法写 public 的 mutated_text，需经人传开才填 channels。没有具体传播者就不要虚构渠道或提前公开。只有痕迹则填 secret，external_sign 只写当地可见表象。私聊不写成风声。' + rumorChannels,
    '8. 角色间的非对称关系（NPC↔NPC、NPC↔组织、或对主角的印象/偏见与具名心结/恩情印记）写进 social_relation_ops。每条只写 from_name 对 to_name 的态度、信任、心结，以及（看法成型或明显扭转时）一句话主观印象/偏见 impression（勿抄单轮事件经过）。双方各有依据时交换姓名分写两条，分别说明各自的判断与行动，不复制，不替玩家猜态度。例行服务和同场不建立关系。仅当主角的公开重大事迹在某组织或地区形成公认风评时，才写入 from_name=组织或地区名、to_name=主角 的风评边（普通日常禁填）；',
    input.chat.switches.faction_turn ? '正文明确授予或撤销代表权，才在组织→个人的 social_relation_ops 附 delegation:{action:"grant|revoke",evidence:"原文权限和范围"}。加入、隶属、私交不算授权。' : '',
    GOAL_RULE + '现场只核对 current_goal，不得读取或填写私下计划。只有明确位于主角当前地点才填 at_player_location=true，否则填 region_name 和 location_detail。',
    `9. ${stanceOn || romanceOn ? '立场与恋爱只报方向/类型/强度/依据，严禁输出数字；' : ''}current_goal / inner_burden / resources 缺失时可依据本轮明确言行首次归纳；已有值仅在确有长期变化时更新，禁止用琐事、衣物、猜测或“无”覆盖。anomaly_trace 只写可观察异常。未实质变动的字段直接省略，严禁换词润色。`,
    pluginPrompts,
  ]
    .filter(Boolean).join('\n\n');

  // 固定基线与契约置顶，动态本轮字段放后，最大化前缀缓存复用
  const staticUser = [
    input.worldLore ? `【常驻世界观基线】\n${input.worldLore}` : '',
    playerProfile(input, '玩家本人，严禁建档为 NPC；关系网中代表主角 PLAYER'),
    [
      '【输出 JSON 契约】',
      '{',
      '  "story_time": "字符串（若正文未推进时间则沿用上一轮）",',
      '  "time_span_hours": "本轮经过的小时数(数字，同分钟未推进填0，无法判断省略)",',
      '  "days_elapsed": "自上轮跨过的自然日数（非负整数，同日0，次日1，三天后3，闭关半年180，无法判断省略）",',
      '  "weather": "仅正文明确提及天气/天时变化时填10字内短语如阴雨微凉/暴雨，未提务必省略",',
      '  "player_location": "大地区 / 具体细处（用 / 分隔，勿用 ·）",',
    '  "continuation_ops": [{"op":"add|keep|wait|completed|invalidated","point_id":"C1","text":"","condition":"","evidence":""}],',
    input.chat.switches.romance_auto && input.chat.switches.romance_target_gender === 'opposite' && !proto?.gender
      ? '  "player_gender": "female|male|other（仅人设或正文明确时填，无依据省略）",' : '',
      `  "protagonist_update": {"identity":"仅新头衔/身份变化时填","outfit":"仅衣着变化时填","status":"仅伤病/疲劳/异常状态变化时填。已恢复或【主角当前动态】的状态误留旧地点、已结束的开场动作时填 clear_status=true","status_until_label":"预计恢复时间/天数(选填)","status_until_day":"自动恢复日，按 due_day 规则推算","resource_changes":[{"name":"新建用简短名，改删照抄原名或编号R1","value":"当前余量或状态(失去/交还填null)"}]${pendingNote ? ',"note_resources":[{"name":"旧备注中的资源名","value":"原余量含单位"}]' : ''}},`,
      '  "item_ops": [{"op":"upsert|remove","name":"关键物品名","aliases":["常用简称(选填)"],"owner":"主角或角色名","location":"存放处","brief":"≤20字一句话简介","detail":"仅需记住详细来历或效果时填(将作绿灯)","status":"如已装备/破损/遗失(选填)","quantity":1}],',
      '  "clue_ops": [{"op":"upsert|resolve","clue_id":"更新或结案已有线索时填","title":"线索简短称呼","kind":"clue|info_gap|foreshadow(严格三选一禁自造词：线索填clue，信息差/隐情填info_gap，伏笔填foreshadow)","visibility":"public|secret","question":"≤60字核心问题","related_names":[],"knowers":["知情者具体名"],"misinformed":["未知或误解者具体名"],"confirmed_facts":["已核实事实"],"replace_facts":false,"next_step":"触发条件或下一步(选填)","resolution":"仅op=resolve时填一句话结案结果"}],',
      ...(input.chat.switches.skills ? ['  "skill_ops": [{"op":"upsert|remove","name":"技能名","aliases":["简称(选填)"],"kind":"主动|被动|异能等","level":"阶段/等级","brief":"≤20字简介","effect":"详细效果说明(选填,将作绿灯)"}],'] : []),
      `  "presence_map": [{"name":"","mode":"on_scene|mentioned|remote","interaction_kind":"${romanceOn ? '日常|公事|暧昧|冲突(仅on_scene/remote填，严格四选一禁自造词或英文：纯公事/点单/汇报填公事，明确追求/私约/暧昧试探/危机相救填暧昧，正面冲突填冲突，其余一切日常相处/闲聊/家人朋友邻里互动一律填日常)' : '日常|公事|冲突(仅on_scene/remote填，严格三选一禁自造词或英文：纯公事填公事，正面冲突填冲突，其余一切日常相处/闲聊/家人朋友邻里互动一律填日常)'}"}],`,
      `  "new_entities": [{"name":"","aliases":["常用简称/名字部分/外号/称号(外文全名拆出常用名，禁填泛词或多人共用姓，选填)"],"kind":"npc|faction|region","gender":"female|male|other(仅npc填)","age":"年龄或大致年纪如18岁/三十出头(仅npc，正文提及才填)","birth_date":"YYYY-MM-DD或MM-DD(仅正文明确提生日才填；代码会自动按年龄推导)","appearance":"固定外貌/地区风貌/组织标识风格(正文提及才填)","background":"公开身世来历或地区组织渊源1~2句(正文提及才填)","attachment_style":"secure|anxious|avoidant|disorganized(仅重要npc选填)","core_boundary":"1句绝对底线(选填)","parent_name":"子地区/子组织所属上级名(选填)","region_name":"常驻地区名(选填)",${profileContract},"location_detail":"","situation":"地区局势潜规则(仅region选填)","controller":"地区主事方(仅region选填)","adjacent_names":["邻近地区名(仅region选填)"],"leader_name":"组织负责人(仅faction选填)","faction_goal":"组织诉求(仅faction选填)","doctrine":"组织底线(仅faction选填)","leverage":"组织筹码(仅faction选填)","territory":"组织范围(仅faction选填)","external_relations":"外部关系(region/faction选填)","visibility":"public|secret(region/faction选填)","name_provisional":false}],`,
      '  "entity_renames": [{"from_name":"旧暂代名","to_name":"正式真名"}],',
      `  "on_scene_updates": [{"name":"","goal_outcome":${JSON.stringify(goalFields)},"region_name":"","at_player_location":false,"aliases":["正文新出现的常用简称或外号(选填，禁填泛词)"],"doing":"","mood_state":"","next_intent":"","location_detail":"","attire_items":"仅衣着或随身物变动时填当前完整穿着与关键随身物(保留未脱下衣物，禁只写新配件漏掉衣服；未变省略)","injury_stamina":"仅明显伤势或体力异常变化时填，否则省略","afterglow_note":"","add_scar":"仅角色经历不可逆重大创伤/丧失/顿悟留下长期习惯或性格印记时填≤25字短句，普通日常严禁填",${profileContract},"anomaly_trace":"仅明显异常时填，否则省略","gender":"仅首次明确性别时补填","age":"仅正文新透露年龄时补填","birth_date":"仅正文新透露真实生日时补填","appearance":"仅正文新补充固定外貌/风貌时填(增量补充勿抹原设定，未变省略)","background":"仅正文新透露重要长期身世/渊源时填(增量补充勿抹原设定，单场闲聊琐事禁填)","core_boundary":"仅首次明确绝对底线时补填","attachment_style":"仅首次明确依恋类型时补填","situation":"地区局势新变时填","controller":"地区主事方新变时填","adjacent_names":["新明确的邻近地区(选填)"],"leader_name":"组织负责人新揭晓时填","faction_goal":"组织诉求新变时填","doctrine":"组织底线新揭晓时填","leverage":"组织筹码新变时填","territory":"组织范围新变时填","external_relations":"外部关系新变时填","visibility":"仅当原标[保密]的人物/组织/地区在本轮正文露面或曝光时填public","reveal_note":"仅曝光转公开时填≤18字缘由(如当众现身/据点被撞破)"}],`,
      `  "chronicle_entry": {"major_change":"仅重大变故填true","location":"","summary":"一句话纪要概要（供时间线目录）","detail":"完整客观事件经过","key_dialogue":[${JSON.stringify(dialogueLine)}],"focal_names":["在场或远程互动的当事人"],"entity_names":["所有出场及被提及的实体"],"concepts":[],"open_hooks":[],"salience":"milestone|high|normal|low"},`,
      '  "new_promises": [{"owner_name":"","title":"","content":"","due_day":null,"due_minute":null,"due_label":"如明天下午四点、今天下午、本周五或下周二（选填）"}],',
      `  "resolved_promise_ids": [{"thread_id":"T1","status":"${PROMISE_ACTIONS.join('|')}","result":"正文依据","due_day":null,"due_minute":null,"due_label":"仅改期填新约时间"}],`,
      ...(stanceOn ? ['  "stance_events": [],'] : []),
      ...(romanceOn ? ['  "romance_events": [],'] : []),
      ...(input.chat.switches.physiology ? ['  "physiology_events": [],'] : []),
      '  "social_relation_ops": [{"from_name":"","to_name":"","relation_type":"","summary":"","impression":"对对方的一句话主观印象或偏见(仅成型或扭转时填)","trust_delta":0,"add_modifier":{"label":"具名心结或恩情","polarity":"positive|negative|complex","intensity":"微|小|中|大","ttl_days":30},"resolve_modifier_label":""}],',
      '  "knowledge_propagations": [{"memory_id":"已有记忆编号","from_name":"转述者","to_name":"听者","medium":"当面/短信/传闻","is_public":false,"distorted_summary":"若传歪则填走样版本，如实转述省略"}],',
      '  "memory_events": [{"major_change":"仅重大变故填true","owner_names":[],"speaker_name":"","medium":"","entity_names":[],"focal_names":[],"concepts":[],"open_hooks":[],"summary":"","source_type":"witnessed|told|inferred|rumor","source_detail":"","salience":"milestone|high|normal|low","supersedes_id":""}],',
      `  "world_ripples": [{"title":"","content":"","visibility":"public|secret","channels":[],"mutated_text":"","origin_region_id":"","spread_scope":"${RUMOR_SCOPES.join('|')}","external_sign":""}],`,
    '  "deceased_reports": [{"name":"已故人物或已消亡/解散组织名","deceased_at":"","reason":""}]',
      '}',
    ].join('\n'),
  ].filter(Boolean).join('\n\n');
  const day = input.previousStoryDay;
  const dayHint = day != null && !isCalendarDayMode(input.previousStoryTime, day) ? `（剧情日：第 ${day} 天）` : '';
  const dynamicUser = [
    `【上一轮权威时间】${input.previousStoryTime ? formatStoryTimeWithWeekday(input.previousStoryTime) : '未知'}${dayHint}`,
    input.baseSnapshot.continuation_points?.length ? '【待接续，检查条件与完成情况】' + input.baseSnapshot.continuation_points.map((s, i) => `C${i + (input.baseSnapshot.continuation_start ?? 1)} ${s}`).join('；') : '',
    protoLine ? `【主角当前动态】${protoLine}` : '',
    proto?.story_resources?.length ? '【已有剧情资源（改删时 name 照抄引号内原名或填编号）】' + proto.story_resources.map((r, i) => `R${i + 1} ${JSON.stringify(r.name)}=${JSON.stringify(r.value)}`).join('；') : '',
    pendingNote ? `【待整理的旧资源备注，仅供核对】${JSON.stringify(pendingNote)}\n在 protagonist_update.note_resources 中逐项列出本人知情、未被现有记录覆盖的旧资源，每项只列一次。排除同义项与未兑现的约定。确无余项才填 []，无法判断则省略该字段。本轮变化另填 resource_changes，名称与整理结果一致。` : '',
    pendingNote && proto?.resource_note_exclusions ? `旧备注中以下名称及其同义项不再补入：${JSON.stringify(proto.resource_note_exclusions)}。本轮重新取得仍按变动记录。` : '',
    `【已活跃实体】${activeNames || '无'}`,
    pendingNames ? `【待登场设定实体（出场直接复用名称，勿重复建档）】\n${pendingNames}` : '',
    evidence.size ? '【已发生的公开剧情，仅与本轮言行对照补档，不重记、不推定人物知情】\n' + [...evidence].join('\n') : '',
    facts.length ? '【可引用的旧认知，按编号引用，知情人须一致】\n' + facts.map(m => formatBackstageMemory(m, input.baseSnapshot.entities)).join('\n') : '',
    activePromises ? `【进行中承诺】\n${activePromises}` : '',
    itemsText ? `【已登记重要物品（变动时用 item_ops 增量更新或 remove）】\n${itemsText}` : '',
    cluesText ? `【当前未解线索与信息差（更新/结案用 clue_ops）】\n${cluesText}` : '',
    skillsText ? `【当前已掌握主角技能（变动时用 skill_ops）】\n${skillsText}` : '',
    input.recentContext ? `【前情提要（仅供代词指代参考，勿重复提取旧事）】\n${input.recentContext}` : '',
    input.userInput ? `【本轮玩家输入】\n${input.userInput}` : '',
    input.isMultiFloorBatch
      ? `【本轮合并待提取正文（含多楼连续剧情，请按时间顺序完整提取其中全部新事实、道具、承诺、线索与纪要，勿遗漏中间楼层。chronicle_entry.summary 串起各楼转折，detail 按正文楼号${batchFloors.join("、")}分段逐楼记录完整经过、结果与未决事项，纯过渡可略）】\n${input.latestReply}`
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

export function formatBackstageMemory(m: MemoryRecord, entities: WorldSnapshot['entities']): string {
  const nameOf = (id: string) => id === 'PLAYER' ? '主角' :
    entities.find((e) => e.entity_id === id || e.merged_from_ids?.includes(id))?.name ?? id;
  const owners = m.owner_ids.map(nameOf).join('、') || (isOpenFact(m) ? '公开' : '未指定，禁传');
  const last = m.propagation_path.at(-1);
  const via = last ? `｜转述人:${nameOf(last.from_id)}（${last.medium}）` : '';
  const scope = m.kind === 'reflection' ? '｜内心反思，禁传' : m.visibility === 'secret' ? '｜保密' : '';
  const hooks = m.open_hooks.length ? `｜未结伏笔:${m.open_hooks.join('、')}` : '';
  return `- [${m.memory_id}｜${m.kind}/${m.source_type}${scope}｜知情者:${owners}${via}${isUncertainMemory(m) ? '｜可能失真' : ''}] (${m.story_time}) ${m.summary}${hooks}`;
}

export function buildStage2Turn0Messages(input: {
  chat: ChatMeta;
  floor?: number;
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
  missedPromises?: WorldSnapshot['threads'];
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
  const activeNpcs = input.snapshot.entities.filter(e => e.kind === 'npc' && e.status === 'active');
  const focusNpcs = activeNpcs.filter(e => focusSet.has(e.entity_id));
  const peripheralNpcs = activeNpcs.filter(e => peripheralSet.has(e.entity_id));
  const factionOn = isPluginEnabled('faction-turn', input.chat, input.snapshot, input.storyDay);
  const factionSet = input.peripheralFactionIds ? new Set(input.peripheralFactionIds) : null;
  const activeFactions = factionOn ? input.snapshot.entities.filter(e =>
    e.kind === 'faction' && e.status === 'active' && e.sim_tier !== 'background' &&
    (!factionSet || factionSet.has(e.entity_id)),
  ) : [];
  const regions = input.snapshot.entities.filter((e) => e.kind === 'region' && e.status === 'active');

  const entityById = new Map(input.snapshot.entities.map((e) => [e.entity_id, e]));
  const nameOf = (id: string) => (id === 'PLAYER' ? '主角' : (entityById.get(id)?.name ?? id));
  const offscreenSet = input.offscreenNpcIds ? new Set(input.offscreenNpcIds) : null;
  const scope = { allowedOffscreenIds: offscreenSet ?? undefined, factionTurnEnabled: factionOn };
  const visible = (id: string) => {
    const entity = entityById.get(id);
    return entity && isBackstageEntity(entity, scope);
  };
  const metricsText = input.snapshot.metrics.filter((m) => factionOn || !m.faction_id)
    .map((m) => `- ${m.name}[${m.kind}] ${m.value}/100 (${m.trend}) ${m.rationale}`)
    .join('\n');
  const activeThreads = input.snapshot.threads.filter((t) => {
    if (t.status !== 'active' && t.status !== 'incubating' && t.status !== 'converging') return false;
    if (t.kind === 'promise') return !!t.owner_id && (focusSet.has(t.owner_id) || peripheralSet.has(t.owner_id));
    return !t.frozen && (t.owner_id ? visible(t.owner_id) : t.kind !== 'personal_plot');
  });
  const threadsText = activeThreads
    .map(
      (t) =>
        `- ${t.thread_id}[${t.kind}/${t.visibility}/${t.status}]` +
        (t.owner_id && (t.kind === 'personal_plot' || t.kind === 'promise') ? `[归属:${nameOf(t.owner_id)}]` : '') +
        (t.clock_steps ? `[时钟 ${t.clock_progress ?? 0}/${t.clock_steps}]` : '') +
        ` ${t.title}：${formatThreadContent(t)}` +
        (t.kind === 'promise' ? formatPromiseTime(t) : t.due_day !== null ? `（截止日:${t.due_day}）` : '') +
        (t.catalyst ? ` 引信:${t.catalyst}` : ''),
    )
    .join('\n');
  const playerRelByNpcId = playerRelations(input.snapshot);
  const focusNpcText = focusNpcs
    .map((e) => {
      const rel = playerRelByNpcId.get(e.entity_id);
      const relTag = formatNpcPlayerTag(e, rel, false, input.chat.switches.stance);
      return (
        `- ${e.name}(id=${e.entity_id}${e.visibility === 'secret' ? ',保密' : ''})｜${e.identity_anchor}` +
        (e.personality ? `｜处事:${e.personality}` : '') +
        (e.core_boundary ? `｜底线:${e.core_boundary}` : '') +
        (e.speech_habit ? `｜腔调:${e.speech_habit}` : '') +
        (relTag ? `｜对主角:${relTag}` : '') +
        `｜位置:${e.state.location_detail || '未知'}｜在做:${e.state.doing || '未知'}｜意图:${e.state.next_intent || '无'}` +
        (e.state.current_goal ? `｜目标:${e.state.current_goal}` : e.locked_fields.includes('current_goal') ? '' : '｜目标待辨') +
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
        `- ${e.name}(id=${e.entity_id}${e.visibility === 'secret' ? ',保密' : ''})｜位置:${e.state.location_detail || '未知'}｜在做:${e.state.doing || '静处'}` +
        (e.state.current_goal ? `｜目标:${e.state.current_goal}` : ''),
    )
    .join('\n');
  const factionText = activeFactions.map(e => {
    const reps = [...factionRepresentatives(input.snapshot, e, scope)].map(([id, actor]) =>
      `${actor.name}(id=${id})：${actor.mandate ?? '负责人'}`);
    return (
      `- ${e.name}(id=${e.entity_id}${e.visibility === 'secret' ? ',保密' : ''}${e.parent_id ? `,隶属:${nameOf(e.parent_id)}` : ''})｜${e.identity_anchor}` +
      (e.faction_goal ? `｜目标:${e.faction_goal}` : '') +
      (e.state.doing ? `｜动向:${e.state.doing}` : '') +
      (e.state.mood_state ? `｜现状:${e.state.mood_state}` : '') +
      (e.doctrine ? `｜底线:${e.doctrine}` : '') +
      (e.leverage ? `｜筹码:${e.leverage}` : '') +
      (e.leader_name ? `｜负责人:${e.leader_name}` : '') +
      `｜本轮可代表组织的离场人及权限：${reps.join('；') || '无'}`);
  }).join('\n');
  const relationPriority = (r: WorldSnapshot['relations'][number]) => {
    const paired = input.collisions?.some((c) => c.actors.every((a) => a.id === r.from_id || a.id === r.to_id));
    return (paired ? 4 : 0) + Number(focusSet.has(r.from_id)) + Number(focusSet.has(r.to_id)) +
      Number(r.modifiers.some((m) => m.unresolved));
  };
  const socialRelText = input.snapshot.relations
    .filter((r) => {
      const from = entityById.get(r.from_id);
      if (!from || !visible(r.from_id)) return false;
      if (r.to_id !== 'PLAYER') return visible(r.from_id) && visible(r.to_id);
      if (from.kind === 'npc') return visible(r.from_id) && r.modifiers.some((m) => m.unresolved);
      return from.status === 'active' && r.visibility !== 'secret' && Boolean(r.relation_type || r.summary);
    })
    .sort((a, b) => relationPriority(b) - relationPriority(a))
    .slice(0, 16)
    .map((r) => {
      const mods = (r.modifiers ?? [])
        .filter((m) => m.unresolved)
        .map((m) => `${m.label}(${m.polarity}/${m.intensity})`)
        .join('、');
      const trust = r.trust_value == null ? '' : `｜信任:${r.trust_value}/100`;
      return `- ${nameOf(r.from_id)} → ${nameOf(r.to_id)}${r.relation_type ? `[${r.relation_type}]` : ''}${r.visibility === 'secret' ? '[保密]' : ''}：${r.summary || '—'}${trust}${mods ? `｜印记:${mods}` : ''}`;
    })
    .join('\n');
  const regionText = regions
    .map(
      (r) =>
        `- ${r.name}(id=${r.entity_id}${r.visibility === 'secret' ? ',保密' : ''}${r.parent_id ? `,隶属:${nameOf(r.parent_id)}` : ''})` +
        (factionOn && r.controller ? `｜主事:${r.controller}` : '') +
        (r.situation ? `｜局势:${r.situation}` : r.identity_anchor ? `｜${r.identity_anchor}` : ''),
    )
    .join('\n');
  const memText = input.hotMemories.slice(0, 12).map((m) => formatBackstageMemory(m, input.snapshot.entities)).join('\n');
  const environment = projectBackstageEnvironment(input, [...focusNpcs, ...peripheralNpcs, ...activeFactions], input.chat.comm_speed);
  const observers = new Set([...focusNpcs, ...peripheralNpcs, ...activeFactions].flatMap((e) => [e.name, e.entity_id, ...e.aliases]));
  const clueText = (input.snapshot.clues ?? [])
    .filter((c) => c.knowers.some((name) => observers.has(name)))
    .map(
      (c) =>
        `- ${c.clue_id}[${c.visibility}/${c.kind}] ${c.title}：${c.question}` +
        (c.knowers.length ? `｜知情:${c.knowers.join('、')}` : '') +
        (c.misinformed.length ? `｜未知/误解:${c.misinformed.join('、')}` : '') +
        (c.confirmed_facts.length ? `｜已确认:${c.confirmed_facts.join('；')}` : ''),
    )
    .join('\n');

  const pluginPrompt = collectStage2PluginPrompts(input.chat, input.snapshot, input.storyDay);
  const hours = Number.isFinite(input.timeSpanHours) ? input.timeSpanHours : null;
  const bigSkip = hours !== null && hours >= 168;
  const spanLabel = bigSkip
    ? `约 ${Math.round(hours / 24)} 天（${hours} 小时）`
    : hours === null ? '未明（按极短间隔克制推演）' : `${hours} 小时`;
  const system = [
    '你是「彼方世界」的 Stage 2 幕后世界主脑。',
    '物理隔离铁律：你看不见本轮主角的现场正文与玩家输入；你只负责推演镜头之外已建档人物与势力的合理演化。',
    AUTONOMY_RULE[input.chat.switches.autonomy],
    '硬性工作准则：',
    '1. 零幽灵实体铁律：严禁凭空捏造实体名单之外的新人物或虚构 entity_id！所有 entity_updates、thread_ops.owner_id、memory_appends.owner_ids、social_relation_ops、knowledge_propagations 必须严格使用下方已建档的真实实体 ID 或名称；',
    '2. 三层 LOD 分层推演：Tier 1 焦点人物可细致推演其行动与意图；Tier 2 外围人物与组织仅在时间充分流逝时通过 thread_ops.clock_delta 推进 1 格进度时钟（或微调状态），切勿每轮让全图角色同时抢戏；',
    '3. 时间尺度铁律：严格匹配【当前权威时刻】与【本轮流逝时长】推演——若仅过去几分钟至半小时，绝不编造跨越半天的事件链；若当前时刻已进入后续时段（如从清晨推进到正午、或上一场活动已经结束），先前时段人物必须同步进入当前时段的合理状态，不得停留在已结束的旧场次；无实质变化时保持克制，不要硬凑戏；' + (bigSkip ? '本轮已跨多天甚至数月，当日或隔夜的掩饰和“昨晚”的痕迹已过时，按当前时刻更新或清除。过期的 secret_scheme 有后续则更新，明确失效则用 clear_secret_scheme=true 清除。' : ''),
    '4. 冲突与阻力裁决：个人高/中风险暗线推进前调用 roll_resistance 掷阻力签；若两个已建档人物/组织之间发生直接对抗、争夺或撞破秘密，必须调用 resolve_conflict 进行多方冲突裁决，并严格按裁决结果落实双方实质得失、关系印记与传闻/异常痕迹；',
    '对目标待辨的焦点人物，依据其身份、处事方式、本人知情的未了事项及既有选择，判断是否已有持续追求。若有，用 current_goal 写他想争取什么、面临什么阻碍，首次补全不算得失。只写公开可感知的动机，隐情只入 secret_scheme。证据不足就留空，禁止把下一步动作、围着主角等候或例行杂务当成人生目标。',
    '5. 先看离场人物之间有无互相需要的事。结合各自目标、筹码、信任和知情范围判断是否求助、协作、交换条件、拒绝或保密。若确有互动，记录对双方的实际影响，勿只轮流更新位置与杂务。态度确有改变才写 social_relation_ops。每条只写发起方对另一方的态度，双方有变化就分写两条，禁止照抄或代主角表态。仅主角公开大事形成公认风评才写组织或地区对主角的风评边。',
    '消息仅限知情者使用，提及≠知情。确实转述才写 knowledge_propagations，逐跳注明来源记忆、双方与渠道，私下告知不等于公开，传歪保留误传版本。只有形成风声或留下痕迹才写 rumor_ops 并注明发源地和范围，不要用 memory_appends 重复登记。新产生的个人后续事项在本人记忆里用 open_hooks 记录。',
    '结合已知旧事和本地见闻，核对未了事项是否已结清，再判断谁有理由改变路线、习惯、准备或计划。当地可见不等于已目击，听说不等于证实。不得凭表象猜出内情、把幕后账本当作常识或把过往打算当作结果。只写真实变化，允许无反应。',
    '6. 幕后纪要定位：commit_world_delta.narrative_note 只写冷峻客观的【幕后变动台账】（按实际变动逐条写，无变动只填“无变化”，格式：主体 → 动作/决策 → 客观结果或痕迹；面向玩家阅读，只写中文名，严禁写出 npc_xxx / T_xxx 等内部 ID），严禁写成散文、心理描写或小说式正文；',
    '7. 舞台近况与写手控场底牌：公开人物的近况（位置、正在做什么、打算、情绪等）会展示给主 AI 用于衔接舞台；换动作时只报仍有效的下一步，不报会清掉旧打算。私下筹划与暗线计划写入 secret_scheme（对玩家见闻视角隐藏，对已出场公开人物会以“写手控场底牌”标给主 AI 把控对手戏逻辑，严禁提前泄底）。保密暗线推进、完结或冲突在当地留下可见物证时填 external_sign，人物露出的违和感填 anomaly_trace，被撞见的风声进 rumor_ops，这些公开迹象只写可观察表象，不泄露底牌。',
    GOAL_RULE + '私下计划明确收尾才用 clear_secret_scheme=true，不能由措辞推断完成。幕后推进项的 due_label 保留时间原话，due_day 填公历 YYYY-MM-DD 或非公历的剧情日序号，日期不明时省略。clue_ops 只维护幕后保密线索，不得公开或更改主角已知内容。',
    '8. 严禁复活已故人物或已消亡组织。玩家约定 promise 只读，未到最后期限不得判失约，严禁替主角行动、答复、改期或履约。某项状态未实质变化时省略，严禁换词润色。传话双方限离场名单，须同处具体地点或原有联络渠道，不可凭本轮新建关系、挪动位置或自称公开绕过。proactive_reach 仅限离场角色经远程或异步渠道（短信/留言/纸条/书信/托人带口信等）主动联络主角，严禁填“当面吩咐/面对面/现场”。metric_ops 仅维护全图/地区/阵营级宏观刻度（更新已有刻度务必照抄原名，禁另起近义名重复建刻度），个人困境用 personal_plot 时钟。',
  ]
    .filter(Boolean)
    .join('\n\n');

  // 只催办本人可以推进的事。玩家承诺留给正文结算。
  const actionable = activeThreads.filter((t) => t.kind !== 'promise' && t.owner_id);
  const stagnantNpcs = focusNpcs.filter((e) => {
    if (e.state.core_stagnant_rounds < 3) return false;
    if (e.state.current_goal?.trim() || e.state.secret_scheme?.trim()) return true;
    return actionable.some((t) => t.kind === 'personal_plot' && t.owner_id === e.entity_id);
  });
  const forceCheckoutNpcs = input.chat.switches.autonomy === 'calm' ? [] : focusNpcs.filter((e) => {
    if (stagnantNpcs.includes(e) && e.state.core_stagnant_rounds >= 5) return true;
    return actionable.some((t) => t.owner_id === e.entity_id && (t.status === 'converging' ||
      (t.due_day !== null && input.storyDay !== null && t.due_day <= input.storyDay)));
  });
  const stagnantBlock =
    stagnantNpcs.length > 0
      ? `【核心状态久未变化（≥3 轮）】${stagnantNpcs.map((e) => `${e.name}(${e.state.core_stagnant_rounds} 轮)`).join('、')}。结合本人目标、阻碍和可用筹码，决定下一步。换地点、换心情、重复日常不算进展。睡眠、等待约定时刻等受限期间允许静止。`
      : '';
  const checkoutBlock =
    forceCheckoutNpcs.length > 0
      ? `【幕后行动强制结账】${forceCheckoutNpcs.map((e) => e.name).join('、')} 在时间和条件允许时给出阶段性结果（做成、受挫或改道）。把实际得失写回已有个人暗线的进度或结局，目标、私下计划或资源确有变化才更新对应项。严禁用改写措辞凑进展或替主角履约。`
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
  if (input.pacingSignal?.directive) paceParts.push(input.pacingSignal.directive);
  const paceBlock =
    paceParts.length > 0
      ? `【节奏事实】${paceParts.join(' ')}（仅供参考，并非配额，零新增始终合法）`
      : '';

  // 只读已结束线索窗口裁剪（近 30 世界日内防重开，更早从略防长聊上下文膨胀）
  const endedThreads = input.snapshot.threads.filter(
    (t) => t.kind !== 'promise' && (t.status === 'completed' || t.status === 'missed' || t.status === 'cancelled'),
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
    .map((t) => `- ${t.thread_id}「${t.title}」(${t.status}/${t.visibility})${t.result ? `：${t.result}` : ''}`);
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

  const collisionBlock = input.collisions?.length
    ? ['【时空碰撞雷达（可选的配角互动）】',
        ...input.collisions.map((c) => `- [${c.place}] ${c.actors.map((a) => a.name).join(' × ')}｜${c.tension}`),
        '只提示机会，不代表已碰面或已告知。权衡动机、保密代价、联络手段和时间，外围人物仅作必要回应。可以不联系，无需制造冲突。',
      ].join('\n')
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

  const echoBlock = input.consequenceEchoes?.length
    ? '【过往因果回声（旧伏笔与未了后果，可自然呼应，非强制）】\n' +
      input.consequenceEchoes.map((m) => formatBackstageMemory(m, input.snapshot.entities)).join('\n')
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
  const staticTurn0 = [
    input.worldLore ? `【常驻世界观基线】\n${input.worldLore}` : '',
    playerProfile(input, '玩家本人，严禁建档或编造其现场行为；关系网中代表 PLAYER'),
  ]
    .filter(Boolean)
    .join('\n\n');

  const dynamicTurn0 = [
    `【当前权威时刻】${input.storyTime ? formatStoryTimeWithWeekday(input.storyTime) : '未知'}（剧情日:${input.storyDay ?? '未知'}｜剧情序:${input.storyOrder}｜本轮流逝时长:${spanLabel}${input.snapshot.weather ? `｜天时:${input.snapshot.weather}` : ''}）`,
    pluginPrompt,
    paceBlock,
    crisisBlock,
    input.missedPromises?.length
      ? '【本轮错过的约定（只读）】仅表示已过期且未见履约记录。只推演当事人凭自身所知的反应，按时间、关系和处境决定等候、尝试联系（proactive_reach）或另作安排，也可无变化。不得猜测主角缘由或固定扣好感。\n' +
        input.missedPromises.map((t) => `- ${nameOf(t.owner_id!)}「${t.title}」${formatThreadContent(t)} ${formatPromiseTime(t)}`).join('\n')
      : '',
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
    environment ? `【各地见闻（仅限列名者有机会接触）】\n${environment}` : '',
    memText ? `【预筛热记忆】\n${memText}` : '',
    echoBlock,
    `请开始推演：结合各人物的目标/心事/暗线账本${factionOn ? '与组织的诉求/动向' : ''}推进实质变化；暗线行动在外留下可观察伏笔时可写入 anomaly_trace、external_sign 或 rumor_ops（绝不向公开字段泄底牌）。如已掌握全部信息，可直接调用 commit_world_delta；若本轮确实无实质幕后变动，提交空变更集即可。`,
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

// ── Stage 2 正交工具集（4 把核心查询/裁决 + 1 把提交） ──────────
export function buildStage2Tools(options?: {
  factionTurnEnabled?: boolean;
  romanceEnabled?: boolean;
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
            entity_ids: { type: 'array', items: { type: 'string', minLength: 1 }, description: '限定实体 ID' },
            kinds: { type: 'array', items: { type: 'string', enum: ['episodic', 'rumor', 'reflection', 'pinned'] } },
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
            entity_ids: { type: 'array', minItems: 1, items: { type: 'string', minLength: 1 } },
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
            initiator_edge: { type: 'string', enum: ['advantage', 'even', 'disadvantage'], description: '发起方当前局势相对优劣势' },
            risk_level: { type: 'string', enum: ['low', 'mid', 'high'] },
          },
          required: ['initiator_id', 'target_id', 'stakes'],
        },
      },
    },
  ];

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
            description: '客观《幕后变动台账》（逐项简记生效事实，无变动填“无变化”：主体 → 动作/决策 → 客观结果或痕迹；只写中文名，严禁夹带 npc_xxx/T_xxx 等内部 ID；禁止写成散文或小说正文）',
          },
          focal_highlights: {
            type: 'array', items: { type: 'string' }, description: '本轮台账至多 3 条焦点，限上帝视角。无进展留空。',
          },
          voice_snippets: {
            type: 'array',
            items: { type: 'object', properties: { entity_name: { type: 'string' }, text: { type: 'string' } }, required: ['entity_name', 'text'] },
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
                goal_outcome: goalFields, clear_secret_scheme: { type: 'boolean' },
                secret_scheme: { type: 'string', description: '私下盘算与暗线计划（对玩家见闻视角隐藏；已出场公开人物会作为写手控场底牌供主AI把控对手戏）' },
                anomaly_trace: { type: 'string', description: '暗线在外留下的可观察异常痕迹（不泄底牌）' },
                resources: { type: 'string', description: '此刻能调动且外人可见的人力/财力/渠道/把柄' },
                location_detail: { type: 'string' },
                location_region_id: { type: 'string' },
                afterglow_note: { type: 'string' },
                add_scar: { type: 'string', description: '仅信念拐点、破局或重大冲突反噬可留一条长期影响' },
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
                ...(options?.factionTurnEnabled ? { controller: { type: 'string', description: '地区主事方' } } : {}),
                visibility: { type: 'string', enum: ['public', 'secret'],
                  description: '当原保密人物/组织/地区因走漏风声、身份败露或主动走向前台时填 public（并填 reveal_note）；严禁把已公开实体改为 secret' },
                reveal_note: { type: 'string', description: '仅当 visibility 由 secret 转为 public 时填≤20字曝光经过（如主动亮明旗号/据点泄露）' },
                proactive_reach: {
                  type: 'object',
                  description: '仅离场角色经远程/异步渠道主动联络主角时填（短信/留言/纸条/书信/托人带口信等）；严禁填当面吩咐或面对面交谈',
                  properties: {
                    medium: { type: 'string', description: '远程或异步渠道（如短信/留言/纸条/书信/托人带话；禁填当面/面对面/现场）' },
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
            description: '新增须填 title 和 content，其他操作须填 thread_id。',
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
                visibility: { type: 'string', enum: ['public', 'secret'],
                  description: '默认 world_plot/schedule 为 public（含社会暗面与公开矛盾），仅尚未出手的私密阴谋或个人私密盘算填 secret；暗线走漏或摊牌曝光时改 public', },
                catalyst: { type: 'string' },
                due_day: { anyOf: [{ type: 'integer' }, { type: 'string', pattern: '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' }] },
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
                personal_owner: { type: 'string', description: '仅个人压力项填当事人，将被拒绝，改用个人时钟' },
                name: { type: 'string' },
                kind: { type: 'string', enum: ['pressure', 'growth'] },
                delta: { type: 'number' },
                value: { type: 'number' },
                trend: { type: 'string', enum: ['rising', 'stable', 'falling'] },
                region_id: { type: 'string' },
                ...(options?.factionTurnEnabled ? { faction_id: { type: 'string' } } : {}),
                visibility: { type: 'string', enum: ['public', 'secret'],
                  description: '默认 public（含治安/黑市/帮派/阶层张力等社会氛围）；仅真隐秘体系暴露风险等幕后刻度填 secret', },
                rationale: { type: 'string' },
              },
              required: ['name'],
            },
          },
          rumor_ops: {
            type: 'array',
            description: '新增须填 core_fact，其他操作须填 rumor_id。',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['add', 'mutate', 'adopt'] },
                rumor_id: { type: 'string' },
                core_fact: { type: 'string' },
                mutated_text: { type: 'string' },
                channels: { type: 'array', items: { type: 'string' }, description: rumorChannels },
                earliest_reveal_day: { type: 'number' },
                ttl_days: { type: 'number' },
                visibility: { type: 'string', enum: ['public', 'secret'],
                  description: '默认 public（公开风声/当地流言）；仅极小圈子私传、外人无从听闻的隐秘传闻填 secret', },
                origin_region_id: { type: 'string', description: '传闻发源地区名或 ID' },
                spread_scope: { type: 'string', enum: [...RUMOR_SCOPES],
                  description: 'local=仅发源地可见，regional=同区/邻区，global=全域传播', },
                external_sign: { type: 'string', description: '仅在发源地可见的表象，不写内情' },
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
                owner_ids: { type: 'array', items: { type: 'string' }, description: '实际知情者，个人听闻必填' },
                entity_ids: { type: 'array', items: { type: 'string' } },
                focal_entity_ids: { type: 'array', items: { type: 'string' } },
                concepts: { type: 'array', items: { type: 'string' } },
                open_hooks: { type: 'array', items: { type: 'string' } },
                major_change: { type: 'boolean', description: '仅重大变故填 true' },
                summary: { type: 'string' },
                full_text: { type: 'string' },
                source_type: { type: 'string', enum: ['witnessed', 'inferred', 'rumor'] },
                source_detail: { type: 'string' },
                visibility: { type: 'string', enum: ['public', 'secret'],
                  description: '默认 secret。个人听闻限本人，公开风声只用 rumor_ops，其他公开事件可填 public。', },
                is_fallible: { type: 'boolean' },
                salience: { type: 'string', enum: ['milestone', 'high', 'normal', 'low'] },
                supersedes_id: { type: 'string', description: '仅纠正明确知情人的旧记忆，未收到更正者不变，照抄其编号，禁止填写文字' },
              },
              required: ['summary', 'source_type', 'source_detail'],
            },
          },
          reflections: {
            type: 'array',
            items: {
              type: 'object',
              properties: { entity_id: { type: 'string' }, trigger: { type: 'string' }, insight: { type: 'string' } },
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
                impression: { type: 'string', description: 'from眼里对to的一句话主观印象或偏见（仅成型或明显扭转时填，勿抄事件经过）' },
                trust_delta: { type: 'number' },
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
          ...(options?.romanceEnabled === false ? {} : {
          autonomous_relation_ops: {
            type: 'array',
            description:
              '仅限已开启恋爱线的幕后角色对主角的自主情绪态与底线反应（冷战/独处缓冲/裂痕摊牌预警/长期失联≥10轮主动留信离开/情绪平复）',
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
          }),
          knowledge_propagations: {
            type: 'array',
            description: '已发生的转述，按先后顺序逐跳记录。禁传反思或他人私事，知情者可选择保密。',
            items: {
              type: 'object',
              properties: {
                memory_id: { type: 'string', description: '照抄源记忆编号，同轮接力沿用该编号，只能转述收到的版本；无编号禁止猜测' },
                from_name: { type: 'string' }, to_name: { type: 'string' },
                medium: { type: 'string', description: '实际渠道，如当面、短信或书信' },
                is_public: { type: 'boolean', description: '私下传话填 false，秘密不得转公开' },
                distorted_summary: { type: 'string', description: '仅传歪时写听者收到的版本' },
              },
              required: ['memory_id', 'from_name', 'to_name', 'medium'],
            },
          },
          clue_ops: {
            type: 'array',
            description: '幕后新增/更新/结案未解线索与信息差（只能操作 secret，不得改写主角已知问题或授予主角知情权；角色得知真相时同步更新 knowers/misinformed）',
            items: {
              type: 'object',
              properties: {
                op: { type: 'string', enum: ['upsert', 'resolve'] },
                clue_id: { type: 'string' },
                title: { type: 'string' },
                kind: { type: 'string', enum: ['clue', 'info_gap', 'foreshadow'] },
                visibility: { type: 'string', enum: ['secret'],
                  description: '仅限幕后保密线索。公开与揭晓由现场结算。', },
                question: { type: 'string' },
                related_names: { type: 'array', items: { type: 'string' } },
                knowers: { type: 'array', items: { type: 'string' } },
                misinformed: { type: 'array', items: { type: 'string' } },
                confirmed_facts: { type: 'array', items: { type: 'string' } },
                replace_facts: { type: 'boolean', description: '合并精简已有事实列表为3~5条要点时填true' },
                next_step: { type: 'string' },
                resolution: { type: 'string' },
              },
              required: ['op', 'title'],
            },
          },
          ...(options?.factionTurnEnabled ? {
            faction_turn_ran: { type: 'boolean' },
            faction_decisions: { type: 'array', items: z.toJSONSchema(FactionDecisionSchema) },
          } : {}),
        },
        required: ['narrative_note'],
      },
    },
  });

  return tools;
}
