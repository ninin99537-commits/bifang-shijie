import {
  BootstrapBatchOutputSchema,
  createEmptySnapshot,
  makeId,
  type BootstrapBatchOutput,
  type EntityRecord,
  type TokenUsage,
  type WorldSnapshot,
} from '@/storage/schema';
import { clampStoryTime, parseStoryDay } from '@/rules/world-rules';
import { extractJsonObject, type LlmCaller, type LlmMessage } from './llm-client';

export interface BootstrapLoreEntry {
  name: string;
  content: string;
  keys: string[];
  constant: boolean;
}

export interface BootstrapSource {
  charName: string;
  description: string;
  scenario: string;
  openingText: string;
  entries: BootstrapLoreEntry[];
}

export interface BootstrapResult {
  snapshot: WorldSnapshot;
  worldBaseline: string;
  storyTime: string;
  storyDay: number | null;
  playerRegionId: string | null;
  batchCount: number;
  usage: TokenUsage;
  notes: string[];
}

const DEFAULT_BATCH_CHAR_BUDGET = 10_000;

/**
 * 按完整条目分批（严禁拦腰截断任何单条内容）：
 * 即使单条超过预算，也整条作为独立一批送入，确保语义完整。
 */
export function partitionLoreEntries(
  entries: readonly BootstrapLoreEntry[],
  maxBatchChars = DEFAULT_BATCH_CHAR_BUDGET,
): BootstrapLoreEntry[][] {
  if (entries.length === 0) return [];
  const batches: BootstrapLoreEntry[][] = [];
  let current: BootstrapLoreEntry[] = [];
  let currentLen = 0;

  for (const entry of entries) {
    const itemLen = entry.name.length + entry.content.length + 24;
    if (current.length > 0 && currentLen + itemLen > maxBatchChars) {
      batches.push(current);
      current = [];
      currentLen = 0;
    }
    current.push(entry);
    currentLen += itemLen;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

function buildBootstrapMessages(input: {
  batchIndex: number;
  totalBatches: number;
  charName: string;
  description: string;
  scenario: string;
  openingText: string;
  entries: readonly BootstrapLoreEntry[];
  existingNames: readonly string[];
}): LlmMessage[] {
  const system = [
    '你是「彼方世界」的世界冷启动建档员。',
    '职责：忠实阅读角色卡设定与原生世界书条目，提取本世界的固定世界观基线、地区骨架、真实组织/派系与已知关键人物。',
    '铁律：',
    '1. 只输出一个合法 JSON 对象，字段严格遵循下方契约；',
    '2. 绝不编造设定中不存在的人物、派系或地名；',
    '3. 只登记有名字/明确身份定位的核心人物，绝不给一次性路人或泛称群演（如“前排金发女生”“几个男生”“路人”）建档；',
    '4. 不要把玩家主角本人建档为 NPC；',
    '5. 若某关键人物只在设定/世界书中被介绍、未在开场白现场出现，appeared_in_opening 必须为 false；',
    '6. world_baseline_fragment 用 100~260 字提炼本批设定中最核心的世界观、时代背景、权力格局与社会规则，供后续每轮稳定引用。',
  ].join('\n');

  const blocks: string[] = [];
  blocks.push(`【冷启动批次】第 ${input.batchIndex + 1} / ${input.totalBatches} 批`);
  if (input.existingNames.length > 0) {
    blocks.push(`【前序批次已建档名称（勿重复新建，可补充）】${input.existingNames.join('、')}`);
  }
  if (input.batchIndex === 0) {
    if (input.charName) blocks.push(`【世界/角色卡名】${input.charName}`);
    if (input.description) blocks.push(`【角色卡设定】\n${input.description}`);
    if (input.scenario) blocks.push(`【初始场景】\n${input.scenario}`);
    if (input.openingText) blocks.push(`【开场白】\n${input.openingText}`);
  }
  if (input.entries.length > 0) {
    const loreText = input.entries
      .map((e) => `### ${e.name}${e.keys.length ? `（关键词：${e.keys.join('、')}）` : ''}\n${e.content}`)
      .join('\n\n');
    blocks.push(`【原生世界书条目（完整未截断）】\n${loreText}`);
  }

  blocks.push(
    [
      '【输出 JSON 契约】',
      '{',
      '  "world_baseline_fragment": "本批提炼的固定世界观要点（无新要点可空字符串）",',
      '  "initial_story_time": "初始时刻字符串（如 2018-09-03 07:30，未提可省略）",',
      '  "player_location": "大地区 / 具体细处（用 / 分隔，未提可省略）",',
      '  "regions": [{"name":"","aliases":[],"identity_anchor":"","location_detail":""}],',
      '  "factions": [{"name":"","aliases":[],"identity_anchor":"","doctrine":"","leverage":"","location_detail":""}],',
      '  "npcs": [{"name":"","aliases":[],"identity_anchor":"","speech_habit":"","location_detail":"","appeared_in_opening":false}],',
      '  "initial_relations": [{"from_name":"人物或组织名","to_name":"人物或组织名","relation_type":"隶属/首领/闺蜜/死对头/敌对势力等","summary":"一句话交代关系","bidirectional":false}],',
      '  "initial_rumors": [{"core_fact":"","mutated_text":"","channels":[]}]',
      '}',
    ].join('\n'),
  );

  return [
    { role: 'system', content: system },
    { role: 'user', content: blocks.join('\n\n') },
  ];
}

function findEntityLoose(entities: EntityRecord[], name: string, aliases?: string[]): EntityRecord | undefined {
  const candidates = [name, ...(aliases ?? [])].map((s) => s.trim().toLowerCase()).filter(Boolean);
  return entities.find((e) => {
    const pool = [e.name, ...e.aliases].map((s) => s.trim().toLowerCase());
    return candidates.some((c) => pool.includes(c));
  });
}

function mergeAliases(existing: string[], extra: string[] | undefined, canonical: string): string[] {
  const set = new Set(existing.map((a) => a.trim()).filter(Boolean));
  for (const a of extra ?? []) {
    const clean = a.trim();
    if (clean && clean !== canonical) set.add(clean);
  }
  return [...set];
}

/**
 * 纯函数：把一个或多个冷启动批次的提炼结果合并为不可变基准 WorldSnapshot。
 * 原设定预载但未在开场白出场的 NPC 默认标为 `unintroduced`（待登场），不污染主 AI 概览与幕后推演。
 */
export function mergeBootstrapOutputs(
  batches: readonly BootstrapBatchOutput[],
): Omit<BootstrapResult, 'batchCount' | 'usage'> {
  const snap = createEmptySnapshot();
  const baselineParts: string[] = [];
  const notes: string[] = [];
  let storyTime = '';
  let playerLocation = '';

  for (const b of batches) {
    if (b.world_baseline_fragment.trim()) {
      baselineParts.push(b.world_baseline_fragment.trim());
    }
    if (!storyTime && b.initial_story_time?.trim()) {
      storyTime = clampStoryTime(b.initial_story_time, '').storyTime;
    }
    if (!playerLocation && b.player_location?.trim()) {
      playerLocation = b.player_location.trim();
    }

    for (const r of b.regions) {
      const name = r.name.trim();
      if (!name) continue;
      const hit = findEntityLoose(snap.entities, name, r.aliases);
      if (hit) {
        hit.aliases = mergeAliases(hit.aliases, r.aliases, hit.name);
        if (!hit.identity_anchor && r.identity_anchor) hit.identity_anchor = r.identity_anchor;
        continue;
      }
      snap.entities.push({
        entity_id: makeId('reg'),
        kind: 'region',
        name,
        aliases: mergeAliases([], r.aliases, name),
        identity_anchor: r.identity_anchor || name,
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: 0,
        last_mentioned_day: null,
        state: {
          location_region_id: null,
          location_detail: r.location_detail ?? name,
          doing: '',
          mood_state: '',
          next_intent: '',
          core_changed_at_time: storyTime,
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      });
    }

    for (const f of b.factions) {
      const name = f.name.trim();
      if (!name) continue;
      const hit = findEntityLoose(snap.entities, name, f.aliases);
      if (hit) {
        hit.aliases = mergeAliases(hit.aliases, f.aliases, hit.name);
        if (!hit.identity_anchor && f.identity_anchor) hit.identity_anchor = f.identity_anchor;
        if (!hit.doctrine && f.doctrine) hit.doctrine = f.doctrine;
        if (!hit.leverage && f.leverage) hit.leverage = f.leverage;
        continue;
      }
      snap.entities.push({
        entity_id: makeId('faction'),
        kind: 'faction',
        name,
        aliases: mergeAliases([], f.aliases, name),
        identity_anchor: f.identity_anchor,
        doctrine: f.doctrine,
        leverage: f.leverage,
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: 0,
        last_mentioned_day: null,
        state: {
          location_region_id: null,
          location_detail: f.location_detail ?? '',
          doing: '',
          mood_state: '',
          next_intent: '',
          core_changed_at_time: storyTime,
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      });
    }

    for (const n of b.npcs) {
      const name = n.name.trim();
      if (!name) continue;
      const hit = findEntityLoose(snap.entities, name, n.aliases);
      if (hit) {
        hit.aliases = mergeAliases(hit.aliases, n.aliases, hit.name);
        if (!hit.identity_anchor && n.identity_anchor) hit.identity_anchor = n.identity_anchor;
        if (!hit.speech_habit && n.speech_habit) hit.speech_habit = n.speech_habit;
        if (n.appeared_in_opening && hit.status === 'unintroduced') {
          hit.status = 'active';
        }
        continue;
      }
      snap.entities.push({
        entity_id: makeId('npc'),
        kind: 'npc',
        name,
        aliases: mergeAliases([], n.aliases, name),
        identity_anchor: n.identity_anchor,
        speech_habit: n.speech_habit,
        locked_fields: [],
        status: n.appeared_in_opening ? 'active' : 'unintroduced',
        last_mentioned_floor: 0,
        last_mentioned_day: null,
        state: {
          location_region_id: null,
          location_detail: n.location_detail ?? '',
          doing: '',
          mood_state: '',
          next_intent: '',
          core_changed_at_time: storyTime,
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      });
    }

    for (const rm of b.initial_rumors) {
      const fact = rm.core_fact.trim();
      if (!fact) continue;
      if (snap.rumors.some((x) => x.core_fact === fact)) continue;
      const channels = (rm.channels ?? [])
        .map((c) => findEntityLoose(snap.entities, c)?.entity_id ?? c)
        .filter(Boolean);
      snap.rumors.push({
        rumor_id: makeId('rum'),
        status: 'ripe',
        core_fact: fact,
        mutated_text: rm.mutated_text?.trim() || fact,
        channels,
        earliest_reveal_day: 0,
        ttl_days: 14,
        visibility: 'public',
      });
    }
  }

  // 所有批次实体聚合完毕后再统一落盘初始关系边（支持跨批引用的人物/组织）
  for (const b of batches) {
    for (const rel of b.initial_relations ?? []) {
      const fromEnt = findEntityLoose(snap.entities, rel.from_name);
      const toEnt = findEntityLoose(snap.entities, rel.to_name);
      if (!fromEnt || !toEnt || fromEnt.entity_id === toEnt.entity_id) continue;
      const upsertEdge = (fromId: string, toId: string) => {
        const exists = snap.relations.find((r) => r.from_id === fromId && r.to_id === toId);
        if (exists) {
          if (!exists.relation_type && rel.relation_type) exists.relation_type = rel.relation_type;
          if (!exists.summary && rel.summary) exists.summary = rel.summary;
          return;
        }
        snap.relations.push({
          from_id: fromId,
          to_id: toId,
          relation_type: rel.relation_type || undefined,
          summary: rel.summary,
          tags: [],
          modifiers: [],
          history_points: [],
        });
      };
      upsertEdge(fromEnt.entity_id, toEnt.entity_id);
      if (rel.bidirectional) upsertEdge(toEnt.entity_id, fromEnt.entity_id);
    }
  }

  const storyDay = parseStoryDay(storyTime, null);
  let playerRegionId: string | null = null;
  if (playerLocation) {
    const regionName = playerLocation.split(/\s*[/｜|]\s*/)[0].trim();
    let region = snap.entities.find(
      (e) => e.kind === 'region' && (e.name === regionName || e.aliases.includes(regionName)),
    );
    if (!region && regionName) {
      region = {
        entity_id: makeId('reg'),
        kind: 'region',
        name: regionName,
        aliases: [],
        identity_anchor: regionName,
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: 0,
        last_mentioned_day: storyDay,
        state: {
          location_region_id: null,
          location_detail: playerLocation,
          doing: '',
          mood_state: '',
          next_intent: '',
          core_changed_at_time: storyTime,
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      };
      snap.entities.push(region);
    } else if (region) {
      region.state.location_detail = playerLocation;
    }
    playerRegionId = region?.entity_id ?? null;
  }

  for (const e of snap.entities) {
    e.last_mentioned_day = storyDay;
    if (e.kind !== 'region' && !e.state.location_region_id && playerRegionId) {
      e.state.location_region_id = playerRegionId;
    }
  }

  const regCount = snap.entities.filter((e) => e.kind === 'region').length;
  const facCount = snap.entities.filter((e) => e.kind === 'faction').length;
  const npcActive = snap.entities.filter((e) => e.kind === 'npc' && e.status === 'active').length;
  const npcPending = snap.entities.filter((e) => e.kind === 'npc' && e.status === 'unintroduced').length;
  notes.push(
    `冷启动建档：地区 ${regCount}、组织 ${facCount}、出场人物 ${npcActive}、待登场人物 ${npcPending}、初始关系边 ${snap.relations.length}`,
  );

  return {
    snapshot: snap,
    worldBaseline: baselineParts.join('\n'),
    storyTime,
    storyDay,
    playerRegionId,
    notes,
  };
}

/** 执行世界冷启动（按完整条目分批提炼角色卡与世界书，绝不截断单条内容） */
export async function runWorldBootstrap(
  llm: LlmCaller,
  source: BootstrapSource,
  options?: {
    maxBatchChars?: number;
    signal?: AbortSignal;
    onProgress?: (stage: string) => void;
  },
): Promise<BootstrapResult> {
  const hasCardText = Boolean(source.description.trim() || source.scenario.trim() || source.openingText.trim());
  const batches = partitionLoreEntries(source.entries, options?.maxBatchChars);
  const effectiveBatches: BootstrapLoreEntry[][] =
    batches.length > 0 ? batches : hasCardText ? [[]] : [];

  if (effectiveBatches.length === 0) {
    return {
      snapshot: createEmptySnapshot(),
      worldBaseline: '',
      storyTime: '',
      storyDay: null,
      playerRegionId: null,
      batchCount: 0,
      usage: { prompt: 0, completion: 0, cached: 0 },
      notes: ['角色卡与世界书无可用初始设定，跳过冷启动'],
    };
  }

  const outputs: BootstrapBatchOutput[] = [];
  const seenNames: string[] = [];
  const totalUsage: TokenUsage = { prompt: 0, completion: 0, cached: 0 };

  for (let i = 0; i < effectiveBatches.length; i++) {
    options?.onProgress?.(`世界冷启动 · 读取设定 (${i + 1}/${effectiveBatches.length})…`);
    const messages = buildBootstrapMessages({
      batchIndex: i,
      totalBatches: effectiveBatches.length,
      charName: source.charName,
      description: source.description,
      scenario: source.scenario,
      openingText: source.openingText,
      entries: effectiveBatches[i],
      existingNames: seenNames,
    });
    const resp = await llm({
      messages,
      temperature: 0.2,
      signal: options?.signal,
    });
    totalUsage.prompt += resp.usage.prompt;
    totalUsage.completion += resp.usage.completion;
    totalUsage.cached += resp.usage.cached;

    const parsed = BootstrapBatchOutputSchema.parse(extractJsonObject(resp.content));
    outputs.push(parsed);
    for (const r of parsed.regions) if (r.name) seenNames.push(r.name);
    for (const f of parsed.factions) if (f.name) seenNames.push(f.name);
    for (const n of parsed.npcs) if (n.name) seenNames.push(n.name);
  }

  const merged = mergeBootstrapOutputs(outputs);
  return {
    ...merged,
    batchCount: effectiveBatches.length,
    usage: totalUsage,
  };
}
