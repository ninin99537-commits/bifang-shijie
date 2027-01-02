import {
  createEmptySnapshot, deriveBirthDateFromAge, makeId,
  type BootstrapBatchOutput, type EntityRecord, type WorldSnapshot, type TokenUsage,
} from '@/storage/schema';
import { clampStoryTime, updateStoryResources } from '@/rules/world-rules';
import { stanceMidpointForStage } from '@/rules/relation-rules';
import { normalizePlayerLabel, upsertClue } from '@/storage/clues';
import { advanceStoryDay, promiseDeadline } from '@/rules/story-time';

export interface BootstrapResult {
  snapshot: WorldSnapshot;
  worldBaseline: string;
  commSpeed?: BootstrapBatchOutput['comm_speed'];
  storyTime: string;
  storyDay: number | null;
  playerRegionId: string | null;
  batchCount: number;
  usage: TokenUsage;
  notes: string[];
}

function findEntityLoose(
  entities: EntityRecord[],
  name: string,
  aliases?: string[],
  kind?: EntityRecord['kind'],
): EntityRecord | undefined {
  const candidates = [name, ...(aliases ?? [])].map((s) => s.trim().toLowerCase()).filter(Boolean);
  return entities.find((e) => {
    if (kind && e.kind !== kind) return false;
    const pool = [e.name, ...e.aliases].map((s) => s.trim().toLowerCase());
    return candidates.some((c) => pool.includes(c));
  });
}

function isPlayerSelfName(name: string, playerName?: string): boolean {
  const clean = name.trim();
  if (!clean) return false;
  if (clean === 'PLAYER' || clean === '主角' || clean === '玩家' || clean === '你') return true;
  return Boolean(playerName?.trim() && clean.toLowerCase() === playerName.trim().toLowerCase());
}

function cleanField(val: string | undefined): string | undefined {
  const s = String(val ?? '').trim();
  return s ? s : undefined;
}

function mergeAliases(existing: string[], extra: string[] | undefined, canonical: string, incoming = canonical): string[] {
  const set = new Set(
    existing
      .map((a) => a.trim())
      .filter((a) => a && a !== canonical),
  );
  if (incoming !== canonical) set.add(incoming);
  for (const a of extra ?? []) {
    const clean = a.trim();
    if (clean && clean !== canonical) set.add(clean);
  }
  return [...set];
}

function wouldCreateParentCycle(
  entities: readonly EntityRecord[],
  childId: string,
  candidateParentId: string,
): boolean {
  if (childId === candidateParentId) return true;
  const byId = new Map(entities.map((e) => [e.entity_id, e]));
  let cursor: string | null | undefined = candidateParentId;
  const visited = new Set<string>([childId]);
  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = byId.get(cursor)?.parent_id;
  }
  return false;
}

const MACRO_METRIC_LIMIT = 8;

/**
 * 纯函数：把一个或多个冷启动批次的提炼结果合并为不可变基准 WorldSnapshot。
 * 原设定预载但未在开场白出场的 NPC 默认标为 `unintroduced`（待登场），不污染主 AI 概览与幕后推演。
 */
export function mergeBootstrapOutputs(
  batches: readonly BootstrapBatchOutput[],
  options?: { playerName?: string; skillsEnabled?: boolean },
): Omit<BootstrapResult, 'batchCount' | 'usage'> {
  const snap = createEmptySnapshot();
  const baselineParts: string[] = [];
  const notes: string[] = [];
  let storyTime = '';
  let playerLocation = '';

  const pendingParentLinks: Array<{ entityId: string; parentName: string; kind: EntityRecord['kind'] }> = [];
  const pendingRegionLinks: Array<{ entityId: string; regionName: string }> = [];
  const pendingAdjacentLinks: Array<{ entityId: string; adjacentNames: string[] }> = [];

  // 跨批预扫 storyTime 与 playerLocation，确保无论哪一批提供初始日期，所有批次的 NPC 均可正确推导生日
  for (const b of batches) {
    if (!storyTime && b.initial_story_time?.trim()) {
      storyTime = clampStoryTime(b.initial_story_time, '').storyTime;
    }
    if (!playerLocation && b.player_location?.trim()) {
      playerLocation = b.player_location.trim();
    }
  }

  const storyDay = advanceStoryDay({ storyTime, prevStoryDay: null });
  for (const b of batches) {
    if (b.world_baseline_fragment.trim()) {
      baselineParts.push(b.world_baseline_fragment.trim());
    }

    if (b.protagonist) {
      const p = snap.protagonist ?? { identity: '', outfit: '', status: '', resources: '' };
      if (!p.gender && b.protagonist.gender) p.gender = b.protagonist.gender;
      if (!p.identity && b.protagonist.identity) {
        p.identity = b.protagonist.identity.trim();
      }
      if (!p.outfit && b.protagonist.outfit) {
        p.outfit = b.protagonist.outfit.trim();
      }
      if (!p.status && b.protagonist.status) {
        p.status = b.protagonist.status.trim();
      }
      const known = new Set(p.story_resources?.map(row => row.name));
      updateStoryResources(p, { resource_changes: b.protagonist.resource_changes?.filter(row => !known.has(row.name)) });
      if (p.gender || p.identity || p.outfit || p.status || p.story_resources) {
        snap.protagonist = p;
      }
    }

    for (const it of b.initial_items ?? []) {
      const name = it.name.trim();
      if (!name) continue;
      const itemKeys = [name, ...(it.aliases ?? [])].map((x) => x.trim().toLowerCase()).filter(Boolean);
      if (
        snap.items.some((x) =>
          [x.name, ...x.aliases].some((k) => itemKeys.includes(k.trim().toLowerCase())),
        )
      ) {
        continue;
      }
      snap.items.push({
        item_id: makeId('itm'),
        name,
        aliases: mergeAliases([], it.aliases, name),
        owner: it.owner ? normalizePlayerLabel(it.owner, options?.playerName) : (options?.playerName?.trim() || '主角'),
        location: it.location ? it.location.trim() : '',
        brief: it.brief ? it.brief.trim() : '',
        ...(it.detail ? { detail: it.detail.trim() } : {}),
        ...(it.status ? { status: it.status.trim() } : {}),
        ...(it.quantity !== undefined ? { quantity: it.quantity } : {}),
      });
    }

    for (const clue of b.initial_clues ?? []) upsertClue(snap.clues, clue, options?.playerName);

    if (options?.skillsEnabled) {
      for (const sk of b.initial_skills ?? []) {
        const name = sk.name.trim();
        if (!name) continue;
        const skillKeys = [name, ...(sk.aliases ?? [])].map((x) => x.trim().toLowerCase()).filter(Boolean);
        if (
          snap.skills.some((x) =>
            [x.name, ...x.aliases].some((k) => skillKeys.includes(k.trim().toLowerCase())),
          )
        ) {
          continue;
        }
        snap.skills.push({
          skill_id: makeId('skl'),
          name,
          aliases: mergeAliases([], sk.aliases, name),
          ...(sk.kind ? { kind: sk.kind.trim() } : {}),
          ...(sk.level ? { level: sk.level.trim() } : {}),
          brief: sk.brief ? sk.brief.trim() : '',
          ...(sk.effect ? { effect: sk.effect.trim() } : {}),
        });
      }
    }

    for (const r of b.regions) {
      const name = r.name.trim();
      if (!name) continue;
      const anchor = cleanField(r.identity_anchor);
      const appearance = cleanField(r.appearance);
      const background = cleanField(r.background);
      const situation = cleanField(r.situation);
      const controller = cleanField(r.controller);
      const externalRelations = cleanField(r.external_relations);
      const locationDetail = cleanField(r.location_detail);
      const hit = findEntityLoose(snap.entities, name, r.aliases, 'region');
      if (hit) {
        hit.aliases = mergeAliases(hit.aliases, r.aliases, hit.name, name);
        if ((!hit.identity_anchor || hit.identity_anchor === hit.name) && anchor) {
          hit.identity_anchor = anchor;
        }
        if (!hit.appearance && appearance) hit.appearance = appearance;
        if (!hit.background && background) hit.background = background;
        if (!hit.situation && situation) hit.situation = situation;
        if (!hit.controller && controller) hit.controller = controller;
        if (!hit.external_relations && externalRelations) hit.external_relations = externalRelations;
        if (r.visibility === 'secret' || (!hit.visibility && r.visibility)) {
          hit.visibility = r.visibility;
        }
        if (locationDetail && (!hit.state.location_detail || hit.state.location_detail === hit.name)) {
          hit.state.location_detail = locationDetail;
        }
        if (cleanField(r.parent_name)) {
          pendingParentLinks.push({ entityId: hit.entity_id, parentName: r.parent_name!.trim(), kind: 'region' });
        }
        if (r.adjacent_names?.length) pendingAdjacentLinks.push({ entityId: hit.entity_id, adjacentNames: r.adjacent_names });
        continue;
      }
      const id = makeId('reg');
      snap.entities.push({
        entity_id: id,
        kind: 'region',
        name,
        aliases: mergeAliases([], r.aliases, name),
        merged_from_ids: [],
        identity_anchor: anchor || name,
        ...(appearance ? { appearance } : {}),
        ...(background ? { background } : {}),
        ...(situation ? { situation } : {}),
        ...(controller ? { controller } : {}),
        ...(externalRelations ? { external_relations: externalRelations } : {}),
        ...(r.visibility ? { visibility: r.visibility } : {}),
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: 0,
        last_mentioned_day: null,
        state: {
          location_region_id: null,
          location_detail: locationDetail ?? name,
          doing: '',
          mood_state: '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      });
      if (cleanField(r.parent_name)) {
        pendingParentLinks.push({ entityId: id, parentName: r.parent_name!.trim(), kind: 'region' });
      }
      if (r.adjacent_names?.length) pendingAdjacentLinks.push({ entityId: id, adjacentNames: r.adjacent_names });
    }

    for (const f of b.factions) {
      const name = f.name.trim();
      if (!name) continue;
      const anchor = cleanField(f.identity_anchor);
      const appearance = cleanField(f.appearance);
      const background = cleanField(f.background);
      const doctrine = cleanField(f.doctrine);
      const leverage = cleanField(f.leverage);
      const factionGoal = cleanField(f.faction_goal);
      const territory = cleanField(f.territory);
      const leaderName = cleanField(f.leader_name);
      const externalRelations = cleanField(f.external_relations);
      const locationDetail = cleanField(f.location_detail);
      const doing = cleanField(f.doing);
      const moodState = cleanField(f.mood_state);
      const hit = findEntityLoose(snap.entities, name, f.aliases, 'faction');
      if (hit) {
        hit.aliases = mergeAliases(hit.aliases, f.aliases, hit.name, name);
        if ((!hit.identity_anchor || hit.identity_anchor === hit.name) && anchor) {
          hit.identity_anchor = anchor;
        }
        if (!hit.appearance && appearance) hit.appearance = appearance;
        if (!hit.background && background) hit.background = background;
        if (!hit.doctrine && doctrine) hit.doctrine = doctrine;
        if (!hit.leverage && leverage) hit.leverage = leverage;
        if (!hit.faction_goal && factionGoal) hit.faction_goal = factionGoal;
        if (!hit.territory && territory) hit.territory = territory;
        if (!hit.leader_name && leaderName) hit.leader_name = leaderName;
        if (!hit.external_relations && externalRelations) hit.external_relations = externalRelations;
        if (f.visibility === 'secret' || (!hit.visibility && f.visibility)) {
          hit.visibility = f.visibility;
        }
        if (!hit.state.location_detail && locationDetail) {
          hit.state.location_detail = locationDetail;
        }
        if (!hit.state.doing && doing) hit.state.doing = doing;
        if (!hit.state.mood_state && moodState) hit.state.mood_state = moodState;
        if (cleanField(f.parent_name)) {
          pendingParentLinks.push({ entityId: hit.entity_id, parentName: f.parent_name!.trim(), kind: 'faction' });
        }
        if (cleanField(f.region_name)) {
          pendingRegionLinks.push({ entityId: hit.entity_id, regionName: f.region_name!.trim() });
        }
        continue;
      }
      const id = makeId('faction');
      snap.entities.push({
        entity_id: id,
        kind: 'faction',
        name,
        aliases: mergeAliases([], f.aliases, name),
        merged_from_ids: [],
        identity_anchor: anchor || '',
        ...(appearance ? { appearance } : {}),
        ...(background ? { background } : {}),
        ...(doctrine ? { doctrine } : {}),
        ...(leverage ? { leverage } : {}),
        ...(factionGoal ? { faction_goal: factionGoal } : {}),
        ...(territory ? { territory } : {}),
        ...(leaderName ? { leader_name: leaderName } : {}),
        ...(externalRelations ? { external_relations: externalRelations } : {}),
        ...(f.visibility ? { visibility: f.visibility } : {}),
        locked_fields: [],
        status: 'active',
        last_mentioned_floor: 0,
        last_mentioned_day: null,
        state: {
          location_region_id: null,
          location_detail: locationDetail ?? '',
          doing: doing ?? '',
          mood_state: moodState ?? '',
          next_intent: '',
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      });
      if (cleanField(f.parent_name)) {
        pendingParentLinks.push({ entityId: id, parentName: f.parent_name!.trim(), kind: 'faction' });
      }
      if (cleanField(f.region_name)) {
        pendingRegionLinks.push({ entityId: id, regionName: f.region_name!.trim() });
      }
    }

    for (const n of b.npcs) {
      const name = n.name.trim();
      if (!name || isPlayerSelfName(name, options?.playerName)) continue;
      const anchor = cleanField(n.identity_anchor);
      const speechHabit = cleanField(n.speech_habit);
      const appearance = cleanField(n.appearance);
      const personality = cleanField(n.personality);
      const background = cleanField(n.background);
      const age = cleanField(n.age);
      const birthDate = cleanField(n.birth_date);
      const coreBoundary = cleanField(n.core_boundary);
      const locationDetail = cleanField(n.location_detail);
      const currentGoal = cleanField(n.current_goal);
      const innerBurden = cleanField(n.inner_burden);
      const secretScheme = cleanField(n.secret_scheme);
      const resources = cleanField(n.resources);
      const attireItems = cleanField(n.attire_items);
      const safeAliases = (n.aliases ?? []).filter((a) => !isPlayerSelfName(a, options?.playerName));
      const hit = findEntityLoose(snap.entities, name, safeAliases, 'npc');
      if (hit) {
        hit.aliases = mergeAliases(hit.aliases, safeAliases, hit.name, name);
        if ((!hit.identity_anchor || hit.identity_anchor === hit.name) && anchor) {
          hit.identity_anchor = anchor;
        }
        if (!hit.speech_habit && speechHabit) hit.speech_habit = speechHabit;
        if (!hit.appearance && appearance) hit.appearance = appearance;
        if (!hit.personality && personality) hit.personality = personality;
        if (!hit.background && background) hit.background = background;
        if (!hit.age && age) hit.age = age;
        const derivedHitBirth = deriveBirthDateFromAge(
          age ?? hit.age,
          birthDate ?? hit.birth_date,
          storyTime,
          `boot:${hit.name}`,
        );
        if (derivedHitBirth) hit.birth_date = derivedHitBirth;
        if ((!hit.gender || hit.gender === 'other') && n.gender) hit.gender = n.gender;
        if (!hit.attachment_style && n.attachment_style) hit.attachment_style = n.attachment_style;
        if (!hit.core_boundary && coreBoundary) hit.core_boundary = coreBoundary;
        if (!hit.state.location_detail && locationDetail) {
          hit.state.location_detail = locationDetail;
        }
        if (!hit.state.current_goal && currentGoal) hit.state.current_goal = currentGoal;
        if (!hit.state.inner_burden && innerBurden) hit.state.inner_burden = innerBurden;
        if (!hit.state.secret_scheme && secretScheme) hit.state.secret_scheme = secretScheme;
        if (!hit.state.resources && resources) hit.state.resources = resources;
        if (!hit.state.attire_items && attireItems) hit.state.attire_items = attireItems;
        if (n.appeared_in_opening && hit.status === 'unintroduced') {
          hit.status = 'active';
        }
        if (cleanField(n.region_name)) {
          pendingRegionLinks.push({ entityId: hit.entity_id, regionName: n.region_name!.trim() });
        }
        continue;
      }
      const id = makeId('npc');
      const derivedBirth = deriveBirthDateFromAge(age, birthDate, storyTime, `boot:${name}`);
      snap.entities.push({
        entity_id: id,
        kind: 'npc',
        name,
        aliases: mergeAliases([], safeAliases, name),
        merged_from_ids: [],
        identity_anchor: anchor || '',
        ...(appearance ? { appearance } : {}),
        ...(personality ? { personality } : {}),
        ...(background ? { background } : {}),
        ...(age ? { age } : {}),
        speech_habit: speechHabit,
        ...(n.gender ? { gender: n.gender } : {}),
        ...(n.attachment_style ? { attachment_style: n.attachment_style } : {}),
        ...(coreBoundary ? { core_boundary: coreBoundary } : {}),
        ...(derivedBirth ? { birth_date: derivedBirth } : {}),
        locked_fields: [],
        status: n.appeared_in_opening ? 'active' : 'unintroduced',
        last_mentioned_floor: 0,
        last_mentioned_day: null,
        state: {
          location_region_id: null,
          location_detail: locationDetail ?? '',
          doing: '',
          mood_state: '',
          next_intent: '',
          ...(currentGoal ? { current_goal: currentGoal } : {}),
          ...(innerBurden ? { inner_burden: innerBurden } : {}),
          ...(secretScheme ? { secret_scheme: secretScheme } : {}),
          ...(resources ? { resources } : {}),
          ...(attireItems ? { attire_items: attireItems } : {}),
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      });
      if (cleanField(n.region_name)) {
        pendingRegionLinks.push({ entityId: id, regionName: n.region_name!.trim() });
      }
    }

    // initial_rumors / initial_metrics 均延后至全部批次实体聚合后统一解析，确保跨批实体 ID 命中
  }

  // 所有批次实体聚合完毕后，先落显式 region_name，再落 parent_id 兜底，避免粗粒度 parent 覆盖精确驻地
  const byId = new Map(snap.entities.map((e) => [e.entity_id, e]));
  const regionsOnly = snap.entities.filter((e) => e.kind === 'region');
  const factionsOnly = snap.entities.filter((e) => e.kind === 'faction');
  for (const link of pendingRegionLinks) {
    const ent = byId.get(link.entityId);
    if (!ent || ent.state.location_region_id) continue;
    const reg = findEntityLoose(regionsOnly, link.regionName, undefined, 'region');
    if (reg && reg.entity_id !== ent.entity_id) {
      ent.state.location_region_id = reg.entity_id;
    }
  }
  for (const link of pendingParentLinks) {
    const child = byId.get(link.entityId);
    if (!child || child.parent_id) continue;
    const candidates =
      link.kind === 'region'
        ? regionsOnly
        : snap.entities.filter((e) => e.kind === 'faction' || e.kind === 'region');
    const parent = findEntityLoose(candidates, link.parentName);
    if (parent && !wouldCreateParentCycle(snap.entities, child.entity_id, parent.entity_id)) {
      child.parent_id = parent.entity_id;
      if (child.kind === 'region' && !child.state.location_region_id) {
        child.state.location_region_id = parent.entity_id;
      }
      if (child.kind === 'faction' && parent.kind === 'region' && !child.state.location_region_id) {
        child.state.location_region_id = parent.entity_id;
      }
    }
  }
  for (const link of pendingAdjacentLinks) {
    const reg = byId.get(link.entityId);
    if (!reg) continue;
    const ids = new Set(reg.adjacent_region_ids ?? []);
    for (const adjName of link.adjacentNames) {
      const target = findEntityLoose(regionsOnly, adjName, undefined, 'region');
      if (target && target.entity_id !== reg.entity_id) ids.add(target.entity_id);
    }
    if (ids.size > 0) reg.adjacent_region_ids = [...ids];
  }
  for (const reg of regionsOnly) {
    if (reg.controller && !reg.ruler_faction_id) {
      const fac = findEntityLoose(factionsOnly, reg.controller, undefined, 'faction');
      if (fac) reg.ruler_faction_id = fac.entity_id;
    }
  }

  // 所有批次实体聚合完毕后再统一落盘初始传闻、初始关系边与开局暗线/日程
  for (const b of batches) {
    for (const rm of b.initial_rumors ?? []) {
      const fact = rm.core_fact.trim();
      if (!fact) continue;
      if (snap.rumors.some((x) => x.core_fact === fact)) continue;
      const channels = [
        ...new Set(
          (rm.channels ?? [])
            .map((c) => findEntityLoose(snap.entities, c)?.entity_id)
            .filter((x): x is string => Boolean(x)),
        ),
      ];
      const originRegion = channels.find((c) => byId.get(c)?.kind === 'region') ?? null;
      snap.rumors.push({
        rumor_id: makeId('rum'),
        status: 'ripe',
        core_fact: fact,
        mutated_text: rm.mutated_text?.trim() || fact,
        channels,
        earliest_reveal_day: 0,
        ttl_days: 14,
        visibility: rm.visibility ?? 'public',
        origin_region_id: originRegion,
        created_day: null,
        spread_scope: 'regional',
      });
    }
    const resolveRelEndpoint = (refName: string): string | null => {
      if (isPlayerSelfName(refName, options?.playerName)) return 'PLAYER';
      return findEntityLoose(snap.entities, refName)?.entity_id ?? null;
    };
    for (const rel of b.initial_relations ?? []) {
      const fromId = resolveRelEndpoint(rel.from_name);
      const toId = resolveRelEndpoint(rel.to_name);
      if (!fromId || !toId || fromId === toId) continue;
      const type = rel.relation_type.trim(), summary = rel.summary.trim();
      const stanceStage = toId === 'PLAYER' && rel.stance_stage && rel.stance_stage !== '路人' ? rel.stance_stage : undefined;
      const stanceVal = stanceStage ? stanceMidpointForStage(stanceStage) : null;
      if (!type && !summary && !stanceStage) continue;
      const existing = snap.relations.find(r => r.from_id === fromId && r.to_id === toId);
      if (existing) {
        if (type && !existing.relation_type) existing.relation_type = type;
        if (summary && !existing.summary) existing.summary = summary;
        if (stanceStage && stanceVal !== null && existing.stance_value === undefined) {
          existing.stance_stage = stanceStage; existing.stance_value = stanceVal;
        }
      } else {
        snap.relations.push({
          from_id: fromId, to_id: toId, relation_type: type || undefined, summary,
          ...(stanceStage && stanceVal !== null ? { stance_stage: stanceStage, stance_value: stanceVal } : {}),
          tags: [], modifiers: [], history_points: [],
        });
      }
    }

    for (const th of b.initial_threads ?? []) {
      const title = th.title.trim();
      if (!title || snap.threads.some((t) => t.title === title)) continue;
      const owner = th.owner_name ? findEntityLoose(snap.entities, th.owner_name) : undefined;
      const steps = th.clock_steps;
      const progress =
        steps !== undefined ? Math.max(0, Math.min(steps, th.clock_progress ?? 0)) : undefined;
      snap.threads.push({
        thread_id: makeId('T'),
        kind: th.kind,
        owner_id: owner?.entity_id ?? null,
        counterparty_ids: th.kind === 'promise' ? ['PLAYER'] : [],
        location_region_id: owner?.kind === 'region' ? owner.entity_id : (owner?.state.location_region_id ?? null),
        title,
        content: th.content,
        frozen: th.kind === 'promise',
        visibility: th.visibility,
        status: 'active',
        ...(th.catalyst ? { catalyst: th.catalyst } : {}),
        ...promiseDeadline(th, storyDay, storyTime),
        ...(th.external_sign ? { external_sign: th.external_sign } : {}),
        ...(steps !== undefined ? { clock_steps: steps, clock_progress: progress } : {}),
        last_progress_time: storyTime,
      });
    }
  }

  // 个人压力按明确归属转入个人时钟，宏观刻度按正式名称、类别和可见范围合并。
  const npcsOnly = snap.entities.filter((e) => e.kind === 'npc');
  const rawMetrics = batches.flatMap((b) => b.initial_metrics ?? []);
  const macroCandidates: typeof snap.metrics = [];
  for (const m of rawMetrics) {
    const name = m.name.trim();
    if (!name) continue;
    const val = Math.max(0, Math.min(100, Math.round(m.value ?? 45)));
    const personalOwner = m.personal_owner ? findEntityLoose(npcsOnly, m.personal_owner) : undefined;
    if (m.personal_owner && !personalOwner) continue;
    if (personalOwner) {
      if (!snap.threads.some((t) => t.title === name)) {
        snap.threads.push({
          thread_id: makeId('T'),
          kind: 'personal_plot',
          owner_id: personalOwner.entity_id,
          counterparty_ids: [],
          location_region_id: personalOwner.state.location_region_id ?? null,
          title: name,
          content: m.rationale.trim() || `${personalOwner.name}面临的持续个人压力（${name}）`,
          frozen: false,
          visibility: m.visibility,
          status: 'active',
          due_day: null,
          clock_steps: 6,
          clock_progress: Math.max(1, Math.min(5, Math.round((val / 100) * 5))),
          last_progress_time: storyTime,
        });
      }
      continue;
    }
    const dup = macroCandidates.find((x) => x.name === name && x.kind === m.kind && x.visibility === m.visibility);
    if (dup) {
      dup.value = Math.max(dup.value, val);
      if (m.rationale.trim() && dup.rationale !== m.rationale.trim()) {
        dup.rationale = dup.rationale ? `${dup.rationale}；${m.rationale.trim()}` : m.rationale.trim();
      }
      continue;
    }
    macroCandidates.push({
      metric_id: makeId('met'),
      name,
      kind: m.kind,
      value: val,
      trend: m.trend,
      region_id: null,
      faction_id: null,
      visibility: m.visibility,
      rationale: m.rationale,
    });
  }
  macroCandidates.sort((a, b) => {
    const pubDiff = (b.visibility === 'public' ? 1 : 0) - (a.visibility === 'public' ? 1 : 0);
    if (pubDiff !== 0) return pubDiff;
    return b.value - a.value;
  });
  snap.metrics.push(...macroCandidates.slice(0, MACRO_METRIC_LIMIT));

  for (const rm of snap.rumors) {
    if (storyDay !== null) {
      rm.earliest_reveal_day = storyDay;
      rm.created_day = storyDay;
    }
  }
  let playerRegionId: string | null = null;
  if (playerLocation) {
    const segs = playerLocation
      .split(/\s*[/｜|]\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    // 优先从最具体到最宏观匹配已有地区（避免把宏观国家或大区错建为当前局部地区）
    let region: EntityRecord | undefined;
    for (let idx = segs.length - 1; idx >= 0; idx--) {
      region = findEntityLoose(regionsOnly, segs[idx]);
      if (region) break;
    }
    if (!region && segs[0]) {
      region = {
        entity_id: makeId('reg'),
        kind: 'region',
        name: segs[0],
        aliases: [],
        identity_anchor: segs[0],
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
          core_stagnant_rounds: 0,
          changed_fields: [],
        },
      };
      snap.entities.push(region);
    }
    playerRegionId = region?.entity_id ?? null;
  }

  for (const e of snap.entities) {
    e.last_mentioned_day = storyDay;
    // 只为开场白已在场（active）且未写驻地的 NPC 兜底玩家所在地区，绝不把远方未登场人物或组织强行塞进开场教室
    if (e.kind === 'npc' && e.status === 'active' && !e.state.location_region_id && playerRegionId) {
      e.state.location_region_id = playerRegionId;
    }
  }

  const regCount = snap.entities.filter((e) => e.kind === 'region').length;
  const subRegCount = snap.entities.filter((e) => e.kind === 'region' && Boolean(e.parent_id)).length;
  const facCount = snap.entities.filter((e) => e.kind === 'faction').length;
  const npcActive = snap.entities.filter((e) => e.kind === 'npc' && e.status === 'active').length;
  const npcPending = snap.entities.filter((e) => e.kind === 'npc' && e.status === 'unintroduced').length;
  notes.push(
    `冷启动建档：地区 ${regCount}（子区 ${subRegCount}）、组织 ${facCount}、出场人物 ${npcActive}、待登场人物 ${npcPending}、初始关系边 ${snap.relations.length}、开局线索 ${snap.threads.length}、局势刻度 ${snap.metrics.length}`,
  );

  return {
    snapshot: snap,
    worldBaseline: baselineParts.join('\n'),
    commSpeed: batches.find((b) => b.comm_speed)?.comm_speed,
    storyTime,
    storyDay,
    playerRegionId,
    notes,
  };
}
