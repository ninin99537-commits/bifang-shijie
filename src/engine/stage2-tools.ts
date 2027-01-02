import { z } from 'zod';
import { FactionDecisionSchema, GoalOutcomeSchema, RUMOR_SCOPES, WorldDeltaSchema, type WorldDelta } from '@/storage/schema';
import { extractJsonObject, type LlmToolDef } from './llm-client';

export const goalFields = z.toJSONSchema(GoalOutcomeSchema);
export const rumorChannels = 'channels 只填参与传播的已建档人物、组织或地区的准确名称或编号，不填人群泛称、媒介或闲聊方式。';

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

/** 直接读取本轮下发的工具契约，阻止宽松解析把错误的变更列表清空。 */
export function toolArgumentError(tool: LlmToolDef | undefined, input: unknown): string | undefined {
  if (!tool) return '该工具在本轮不可用';
  function check(schema: Record<string, unknown>, value: unknown, path: string): string | undefined {
    if (Array.isArray(schema.anyOf)) {
      if (schema.anyOf.some(branch => !check(branch, value, path))) return;
      return path + ' 格式无效';
    }
    if (schema.type === 'array') {
      const item = schema.items as Record<string, unknown>;
      if (!Array.isArray(value) || (item.type === 'string' && value.some(v => typeof v !== 'string'))) {
        return path + (item.type === 'string' ? ' 必须是字符串数组' : ' 必须是数组');
      }
      if (value.length < Number(schema.minItems)) return path + ' 条目不足';
      for (const [i, v] of value.entries()) {
        const err = check(item, v, `${path}[${i}]`);
        if (err) return err;
      }
    } else if (schema.type === 'object') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return path + ' 必须是对象';
      const props = schema.properties as Record<string, Record<string, unknown>>;
      const data = value as Record<string, unknown>;
      for (const [key, v] of Object.entries(data)) {
        if (!Object.hasOwn(props, key)) return key + ' 不在本轮工具契约中';
        const err = check(props[key], v, path ? path + '.' + key : key);
        if (err) return err;
      }
      for (const key of (schema.required ?? []) as string[]) {
        if (!Object.hasOwn(data, key) || (typeof data[key] === 'string' && !data[key].trim())) {
          return (path ? path + '.' : '') + key + ' 必填';
        }
      }
    } else if (schema.type === 'integer' ? !Number.isInteger(value) : typeof value !== schema.type) {
      return path + ' 类型错误';
    } else if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
      return path + ' 须选 ' + schema.enum.join('|');
    } else if (typeof value === 'string' && (value.trim().length < Number(schema.minLength) ||
        (typeof schema.pattern === 'string' && !new RegExp(schema.pattern).test(value)))) {
      return path + ' 格式无效';
    } else if (typeof value === 'number' && (value < Number(schema.minimum) || value > Number(schema.maximum))) {
      return path + ' 超出允许范围';
    }
    return undefined;
  }
  return check(tool.function.parameters, input, '');
}

/** 文本提交与原生工具共用同一份解包、契约校验和业务校验。 */
export function parseStage2Commit(tool: LlmToolDef, input: Record<string, unknown>): WorldDelta {
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (name && name !== tool.function.name) throw new Error('非提交工具: ' + name);
  const args = input[tool.function.name] ?? input.arguments ?? input;
  const raw = typeof args === 'string' ? extractJsonObject(args) : args;
  const error = toolArgumentError(tool, raw);
  if (error) throw new Error(error);
  const parsed = WorldDeltaSchema.parse(raw);
  if (parsed.thread_ops.some(op => op.op === 'add' ? !op.title || !op.content : !op.thread_id))
    throw new Error('thread_ops 新增须填 title 和 content，其他操作须填 thread_id');
  if (parsed.rumor_ops.some(op => op.op === 'add' ? !op.core_fact : !op.rumor_id))
    throw new Error('rumor_ops 新增须填 core_fact，其他操作须填 rumor_id');
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const output = parsed[key as keyof WorldDelta];
    if (Array.isArray(value) && value.some(item => typeof item === 'object') && (!Array.isArray(output) || output.length !== value.length)) {
      throw new Error(key + ' 包含无效变更，请修正后提交');
    }
  }
  return parsed;
}
