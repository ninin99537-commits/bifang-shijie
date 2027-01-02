import { z } from 'zod';
import { isMemoryInvalidatedInBranch, type WorldRepository } from '@/storage/repository';
import {
  hashText, isNarrativeRecord, type ChatMeta, type MemoryRecord, type MemoryRuntimeConfig,
  type Revision, type RunTrace, type Stage1Output, type WorldDelta, type WorldSnapshot,
} from '@/storage/schema';
import { publicKnowledge } from '@/storage/visibility';
import { searchMemoriesHybrid, type HybridSearchOptions } from '@/memory/hybrid-retriever';
import { resolveModulePolicy } from '@/rules/plugins';
import { isBackstageEntity, isOpenFact } from '@/rules/social-contact';
import { storyMinutes } from '@/rules/story-time';
import {
  applyWorldDelta, assessNarrativePacing, classifySimulationLod, detectAutonomousRelationSignals,
  detectBeliefInflections, detectCoLocationCollisions, detectMetricCrises, findEntity,
  pickConsequenceEchoes, resolveConflict, rollResistance, type advanceBackstageClock, type ApplyContext,
} from '@/rules/world-rules';
import { extractJsonObject, type LlmCaller, type LlmMessage } from './llm-client';
import { buildStage2Turn0Messages, formatBackstageMemory } from './prompts';
import { buildStage2Tools, parseStage2Commit, toolArgumentError } from './stage2-tools';

const MEMORY_MODE_RANK: Record<RunTrace['memory_mode'], number> = {
  fallback_local: 0,
  degraded_no_l2: 1,
  degraded_no_l3: 2,
  full: 3,
};

/** 只把已离场者交给幕后，调度与工具使用同一份名单。 */
export function planStage2(chat: ChatMeta, snapshot: WorldSnapshot, s1Parsed: Stage1Output,
  missedThreadIds: readonly string[], { floor, storyDay }: ApplyContext) {
  // 提前算出在场/互动角色（覆盖 presence_map 与 on_scene_updates；不把 new_entities 中提及的幕后人物误判为在场）
  const interactiveRefs = new Set<string>();
  for (const p of s1Parsed.presence_map) {
    if (p.mode === 'on_scene' || p.mode === 'remote') interactiveRefs.add(p.name);
  }
  for (const u of s1Parsed.on_scene_updates) {
    if (u.name?.trim()) interactiveRefs.add(u.name.trim());
  }
  const interactiveEntityIds = new Set<string>();
  for (const ref of interactiveRefs) {
    const hit = findEntity(snapshot.entities, ref);
    if (hit) interactiveEntityIds.add(hit.entity_id);
  }
  const offscreenNpcs = snapshot.entities.filter(
    (e) =>
      e.kind === 'npc' &&
      e.status === 'active' &&
      !interactiveEntityIds.has(e.entity_id) &&
      !interactiveRefs.has(e.entity_id) &&
      !interactiveRefs.has(e.name) &&
      !e.aliases.some((a) => interactiveRefs.has(a)),
  );
  const policy = resolveModulePolicy(chat.switches, snapshot, { storyDay });
  const factionTurnActive = chat.switches.backstage_enabled && policy.factionTurnEnabled;
  const lod = classifySimulationLod(
    snapshot, floor, offscreenNpcs.map((e) => e.entity_id),
    6, factionTurnActive, missedThreadIds,
  );
  const offscreenIds = [...lod.focusNpcIds, ...lod.peripheralNpcIds];
  const scope = { allowedOffscreenIds: new Set(offscreenIds), factionTurnEnabled: factionTurnActive };

  // 计算幕后双轨时间累加器（仅把归属活跃幕后方或公共世界线的线程计入急件/宏观工作，彻底隔离待登场/在场/关闭的势力线程）
  const entityByIdS1 = new Map(snapshot.entities.map((e) => [e.entity_id, e]));
  const activeNonPromiseThreads = snapshot.threads.filter((t) => {
    if (
      t.frozen || t.kind === 'promise' ||
      (t.status !== 'active' && t.status !== 'incubating' && t.status !== 'converging')
    ) {
      return false;
    }
    if (!t.owner_id) return t.kind !== 'personal_plot';
    const owner = entityByIdS1.get(t.owner_id);
    return owner && isBackstageEntity(owner, scope);
  });
  const metricCrises = detectMetricCrises(snapshot.metrics.filter(m => factionTurnActive || !m.faction_id), storyDay, chat.switches.autonomy);
  return { lod, offscreenIds, scope, activeNonPromiseThreads, metricCrises };
}

interface Stage2Input {
  repo: WorldRepository;
  llm: LlmCaller;
  model: string;
  memoryConfig?: MemoryRuntimeConfig;
  fetchFn?: typeof fetch;
  signal: AbortSignal;
  onProgress?: (stage: string) => void;
  chat: ChatMeta;
  ctx: ApplyContext;
  plan: ReturnType<typeof planStage2>;
  baseRev: Revision;
  parentRev: Revision | null;
  ancestorIds: Set<string>;
  clockStep: ReturnType<typeof advanceBackstageClock>;
  timeSpanHours: number | null;
  playerPersona?: string;
  worldLore?: string;
  trace: RunTrace;
  notes: string[];
}

/** 返回候选结算，版本仲裁、落盘与失败降级由 WorldEngine 负责。 */
export async function runStage2(input: Stage2Input) {
  const { chat, ctx, plan, baseRev, parentRev, ancestorIds, clockStep, timeSpanHours, trace, notes,
    signal: runSignal, llm: backstageLlm, repo } = input;
  const { chatId, revId, storyOrder, storyDay, storyTime } = ctx;
  const { snapshot } = baseRev;
  const { lod, offscreenIds, scope, metricCrises } = plan;
  const { factionTurnEnabled: factionTurnActive } = scope;
  const rawBranchMemories = await repo.listMemories(chatId, {
    revIds: ancestorIds,
    maxRevealOrder: storyOrder,
  });
  // 只向幕后展示有人知悉的记忆和过往公共事实。提及一个人不等于他在场听到了。
  const backstageEntities = snapshot.entities.filter((e) => isBackstageEntity(e, scope));
  const participants = new Set(backstageEntities.map((e) => e.entity_id));
  const owners = new Set(backstageEntities.flatMap((e) => [e.entity_id, ...(e.merged_from_ids ?? [])]));
  const allMemories = rawBranchMemories.filter((m) => !isNarrativeRecord(m) && !isMemoryInvalidatedInBranch(m, ancestorIds) &&
    (m.owner_ids.some((id) => owners.has(id)) || (m.created_rev_id !== revId && isOpenFact(m))));
  const focusSet = new Set(lod.focusNpcIds);
  const focusNpcs = backstageEntities.filter(e => focusSet.has(e.entity_id));
  const publicView = publicKnowledge(baseRev, chat.comm_speed);
  // 开场预筛和主动查询只用本地与向量，精排留给正文召回。
  async function search(request: Omit<HybridSearchOptions['request'], 'entities' | 'max_order' | 'ancestor_rev_ids'>) {
    const result = await searchMemoriesHybrid({
      chatId, repo, allMemories, publicView, disclosureEdges: snapshot.disclosure_edges,
      request: { ...request, entities: snapshot.entities, max_order: storyOrder, ancestor_rev_ids: ancestorIds },
      config: input.memoryConfig, skipL3: true, fetchFn: input.fetchFn, signal: runSignal,
    });
    if (MEMORY_MODE_RANK[result.mode] > MEMORY_MODE_RANK[trace.memory_mode]) trace.memory_mode = result.mode;
    trace.degrade_reasons.push(...result.degrade_reasons);
    return result;
  }
  const hotSearch = focusNpcs.length ? await search({
    query: focusNpcs.map(e => [e.name, e.state.current_goal, e.state.next_intent].join(' ')).join(' '),
    entity_ids: lod.focusNpcIds, strict_entity_scope: false, limit: 10,
  }) : { hits: [] };
  const hotMemories = hotSearch.hits.map((h) => h.memory);
  const collisions = detectCoLocationCollisions(snapshot, offscreenIds, 4, factionTurnActive, {
    focusNpcIds: lod.focusNpcIds, hotMemories, knownMemories: allMemories,
  });
  const beliefInflections = detectBeliefInflections(
    snapshot,
    allMemories,
    lod.focusNpcIds,
    ancestorIds,
  );
  const { romanceEnabled, stanceEnabled } = resolveModulePolicy(chat.switches, snapshot, { storyDay });
  const autonomousRelationSignals = romanceEnabled ? detectAutonomousRelationSignals(snapshot, offscreenIds) : [];
  const consequenceEchoes = pickConsequenceEchoes(allMemories, {
    storyDay,
    storyOrder,
    ancestorRevIds: ancestorIds,
    excludeIds: new Set(hotMemories.map((m) => m.memory_id)),
    maxItems: 2,
  });
  const pacingSignal = assessNarrativePacing(snapshot, allMemories, {
    storyDay,
    storyOrder,
    ancestorRevIds: ancestorIds,
  });
  // 经历留痕(scars)代码级准入门控：仅放行本轮触发信念拐点、危机/破局态、或后续经历冲突/反噬的实体
  const scarEligibleEntityIds = new Set<string>(beliefInflections.map((b) => b.entity_id));
  for (const rel of snapshot.relations) {
    if (
      rel.to_id === 'PLAYER' &&
      (rel.emotion_state === 'crisis' || rel.emotion_state === 'ruptured')
    ) {
      scarEligibleEntityIds.add(rel.from_id);
    }
  }

  const prevPendingHours = parentRev?.snapshot.backstage_clock?.pending_hours ?? 0;
  const displayTimeSpanHours =
    timeSpanHours === null && clockStep.dayAdvanced === 0 && prevPendingHours === 0 &&
      (storyMinutes(parentRev?.story_time ?? '') === null || storyMinutes(storyTime) === null)
      ? null
      : clockStep.stage2SpanHours;

  // Turn 0 固定前缀（绝不传入 latestReply 与 userInput；传入累计真实流逝时长）
  const messages: LlmMessage[] = buildStage2Turn0Messages({
    chat,
    floor: ctx.floor,
    snapshot,
    storyTime,
    storyDay,
    storyOrder,
    timeSpanHours: displayTimeSpanHours,
    playerName: ctx.playerName,
    playerPersona: input.playerPersona,
    focusNpcIds: lod.focusNpcIds,
    peripheralNpcIds: lod.peripheralNpcIds,
    peripheralFactionIds: lod.peripheralFactionIds,
    offscreenNpcIds: offscreenIds,
    missedPromises: lod.missedPromises,
    hotMemories,
    consequenceEchoes,
    worldLore: input.worldLore,
    collisions,
    beliefInflections,
    metricCrises,
    autonomousRelationSignals,
    pacingSignal,
  });
  const tools = buildStage2Tools({
    factionTurnEnabled: factionTurnActive,
    romanceEnabled,
  });
  const commitOnlyTools = tools.filter((t) => t.function.name === 'commit_world_delta');
  const maxTurns = chat.switches.max_turns;
  let committedDelta: WorldDelta | null = null;
  let committedDeltaRaw = '';
  const turn0Preview = messages.map((m) => `[${m.role}]\n${m.content ?? ''}`).join('\n\n---\n\n');
  let nudgedNoToolCall = false;
  for (let turn = 1; turn <= maxTurns; turn++) {
    if (runSignal.aborted) throw new DOMException('已中断', 'AbortError');
    input.onProgress?.(`Stage 2 · 幕后主脑思考 (${turn}/${maxTurns})…`);
    const isLast = turn === maxTurns;
    if (isLast && turn > 1) {
      messages.push({
        role: 'user',
        content:
          '已到达最后一轮，请立即停止调用查询工具，直接调用 commit_world_delta 提交本轮幕后变更集。',
      });
    }
    const tReq = Date.now();
    // 最后一轮仅保留 commit_world_delta 工具而非 tool_choice:'none'，确保中转站不剥离工具定义
    const activeTools = isLast && commitOnlyTools.length > 0 ? commitOnlyTools : tools;
    const resp = await backstageLlm({
      messages,
      ...(activeTools.length ? { tools: activeTools, tool_choice: 'auto' } : {}),
      cacheKey: `ew:${hashText(chatId)}`,
      signal: runSignal,
    });
    const llmMs = Date.now() - tReq;

    if (!resp.tool_calls.length) {
      if (resp.content.trim()) {
        try {
          committedDelta = parseStage2Commit(commitOnlyTools[0], extractJsonObject(resp.content));
          committedDeltaRaw = resp.content;
        } catch {
          notes.push(`Stage 2 第 ${turn} 轮未提交结构化 delta`);
        }
      }
      trace.stage2_turns.push({
        turn,
        kind: isLast ? 'final_forced' : 'final',
        llm_ms: llmMs,
        tool_ms: 0,
        usage: resp.usage,
        calls: [],
      });
      if (!committedDelta && !isLast && !nudgedNoToolCall) {
        nudgedNoToolCall = true;
        messages.push({ role: 'assistant', content: resp.content || '（未调用工具）' });
        messages.push({
          role: 'user',
          content:
            '请调用 commit_world_delta 工具提交本轮幕后变更集（若确实无变动，传入 narrative_note 与空数组即可）。',
        });
        continue;
      }
      break;
    }

    // 实测多数 OpenAI 兼容网关/反代回传 reasoning_content 会打断或归零多轮前缀缓存并重复计费，
    // 仅对官方强制校验 reasoning_content 的 deepseek-reasoner 保留该字段；空正文按规范填 null。
    const keepReasoning = /deepseek-reasoner/i.test(input.model);
    messages.push({
      role: 'assistant',
      content: resp.content || null,
      ...(keepReasoning && resp.reasoning_content
        ? { reasoning_content: resp.reasoning_content }
        : {}),
      tool_calls: resp.tool_calls,
    });

    const tTool = Date.now();
    const callLogs: RunTrace['stage2_turns'][number]['calls'] = [];

    for (const tc of resp.tool_calls) {
      const fnName = tc.function.name;
      const rawArgs = tc.function.arguments || '{}';
      const cStart = Date.now();
      let parsedArgs: Record<string, unknown> = {};
      let argsParseError = false;
      try {
        const parsed = JSON.parse(rawArgs);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedArgs = parsed as Record<string, unknown>;
        } else {
          argsParseError = true;
        }
      } catch {
        argsParseError = true;
      }

      let resultText = '';
      let summary = '';
      const definition = activeTools.find(t => t.function.name === fnName);
      const invalid = fnName === 'commit_world_delta' ? undefined : toolArgumentError(definition, parsedArgs);

      if (argsParseError) {
        resultText = JSON.stringify({
          ok: false,
          error: '工具参数 JSON 解析失败（可能被截断或格式非法），请重新输出完整合法 JSON',
        });
        summary = '参数JSON解析失败';
      } else if (invalid) {
        summary = invalid;
        resultText = JSON.stringify({ ok: false, error: summary });
      } else if (fnName === 'query_memory') {
        const res = await search({
          query: String(parsedArgs.query ?? ''),
          entity_ids: parsedArgs.entity_ids as string[] | undefined,
          kinds: parsedArgs.kinds as MemoryRecord['kind'][] | undefined,
          sort_by:
            parsedArgs.sort_by === 'rarity' || parsedArgs.sort_by === 'diversity'
              ? parsedArgs.sort_by
              : 'hybrid',
          limit:
            typeof parsedArgs.limit === 'number' && Number.isFinite(parsedArgs.limit)
              ? Math.max(1, Math.min(15, Math.round(parsedArgs.limit)))
              : 8,
        });
        const lines = res.hits.map(({ memory }) => formatBackstageMemory(memory, snapshot.entities));
        resultText = [...lines, res.radar].join('\n');
        const modeTag = res.mode === 'degraded_no_l3' ? '本地+向量' : res.mode === 'fallback_local' ? '仅本地' : res.mode;
        const qText = String(parsedArgs.query ?? '').trim();
        summary = `${qText ? `查「${qText}」` : ''}命中 ${res.hits.length} 条 (${modeTag})`;
      } else if (fnName === 'inspect_entity') {
        const ids = Array.isArray(parsedArgs.entity_ids)
          ? (parsedArgs.entity_ids as string[])
          : [];
        const details = ids.map((id) => {
          const e = findEntity(snapshot.entities, id);
          if (!e) return { id, error: '未找到实体' };
          if (!participants.has(e.entity_id)) return { id, error: '不在本轮幕后名单，禁止精读与推演' };
          // 精读完整冷档案，并将关系裁剪为无裸数值、无 60 条历史点的语义摘要
          const relSummaries = snapshot.relations
            .filter((r) => (r.from_id === e.entity_id || r.to_id === e.entity_id) &&
              [r.from_id, r.to_id].every((id) => id === 'PLAYER' || participants.has(id)))
            .map((r) => ({
              from_id: r.from_id,
              to_id: r.to_id,
              relation_type: r.relation_type,
              mandate: r.mandate,
              summary: r.summary,
              stance_stage: stanceEnabled ? r.stance_stage : undefined,
              affection_stage: r.affection_stage,
              desire_stage: r.desire_stage,
              formal_title: r.formal_title,
              emotion_state: r.emotion_state,
              tags: r.tags,
              unresolved_modifiers: (r.modifiers ?? [])
                .filter((m) => m.unresolved)
                .map((m) => `${m.label}(${m.polarity}/${m.intensity})`),
            }));
          return {
            entity_id: e.entity_id,
            name: e.name,
            aliases: e.aliases,
            kind: e.kind,
            status: e.status,
            identity_anchor: e.identity_anchor,
            appearance: e.appearance,
            personality: e.personality,
            background: e.background,
            speech_habit: e.speech_habit,
            core_boundary: e.core_boundary,
            attachment_style: e.attachment_style,
            doctrine: e.doctrine,
            leverage: e.leverage,
            faction_goal: e.faction_goal,
            territory: e.territory,
            leader_name: e.leader_name,
            situation: e.situation,
            controller: e.controller,
            external_relations: e.external_relations,
            state: e.state,
            threads: snapshot.threads.filter((t) => t.owner_id === e.entity_id),
            relations: relSummaries,
          };
        });
        resultText = JSON.stringify(details);
        summary = `精读 ${details.length} 个实体`;
      } else if (fnName === 'roll_resistance') {
        const risk =
          parsedArgs.risk_level === 'high' || parsedArgs.risk_level === 'low'
            ? parsedArgs.risk_level
            : 'mid';
        const rolled = rollResistance(
          String(parsedArgs.actor_id ?? ''),
          String(parsedArgs.action ?? ''),
          risk,
          ctx.rng,
        );
        if (rolled.outcome === '反噬暴露') {
          const actorEnt = findEntity(snapshot.entities, rolled.actor_id);
          if (actorEnt) scarEligibleEntityIds.add(actorEnt.entity_id);
        }
        resultText = JSON.stringify(rolled);
        summary = `${rolled.outcome} (${rolled.roll})`;
      } else if (fnName === 'resolve_conflict') {
        const edge =
          parsedArgs.initiator_edge === 'advantage' ||
          parsedArgs.initiator_edge === 'disadvantage'
            ? parsedArgs.initiator_edge
            : 'even';
        const risk =
          parsedArgs.risk_level === 'high' || parsedArgs.risk_level === 'low'
            ? parsedArgs.risk_level
            : 'mid';
        const verdict = resolveConflict(
          { ...snapshot, entities: backstageEntities },
          {
            initiator_id: String(parsedArgs.initiator_id ?? ''),
            target_id: String(parsedArgs.target_id ?? ''),
            stakes: String(parsedArgs.stakes ?? ''),
            initiator_edge: edge,
            risk_level: risk,
          },
          ctx.rng,
        );
        if (verdict.ok) {
          scarEligibleEntityIds.add(verdict.initiator_id);
          scarEligibleEntityIds.add(verdict.target_id);
        }
        resultText = JSON.stringify(verdict);
        summary = verdict.ok
          ? `${verdict.outcome} (${verdict.adjusted_score})`
          : `拦截:${verdict.error ?? '无效实体'}`;
      } else if (fnName === 'commit_world_delta') {
        try {
          committedDelta = parseStage2Commit(commitOnlyTools[0], parsedArgs);
          committedDeltaRaw = rawArgs;
          resultText = JSON.stringify({ ok: true });
          summary = '已接收变更集';
        } catch (err) {
          resultText = JSON.stringify({
            ok: false,
            error:
              err instanceof z.ZodError
                ? z.prettifyError(err)
                : err instanceof Error
                  ? err.message
                  : '参数校验失败',
          });
          summary = '校验失败';
        }
      } else {
        resultText = JSON.stringify({ error: `未知工具: ${fnName}` });
        summary = '未知工具';
      }

      messages.push({ role: 'tool', tool_call_id: tc.id, content: resultText });
      callLogs.push({
        name: fnName,
        summary,
        ms: Date.now() - cStart,
      });
      if (committedDelta) break;
    }

    trace.stage2_turns.push({
      turn,
      kind: committedDelta ? 'final' : 'tools',
      llm_ms: llmMs,
      tool_ms: Date.now() - tTool,
      usage: resp.usage,
      calls: callLogs,
    });
    if (committedDelta) break;
  }

  trace.stage2_preview = {
    turn0_request: turn0Preview,
    final_delta: committedDeltaRaw,
    hot_memories: hotSearch.hits.map(({ memory, score }) =>
      `[${score.toFixed(2)}] ${formatBackstageMemory(memory, snapshot.entities)}`,
    ),
  };
  if (!committedDelta) return null;
  runSignal.throwIfAborted();
  const result = applyWorldDelta(snapshot, committedDelta, {
    ...ctx, ...scope, ancestorRevIds: ancestorIds, existingMemories: allMemories,
    focusNpcIds: focusSet, rhythmSteps: clockStep.rhythmSteps, scarEligibleEntityIds,
  });
  result.snapshot.backstage_clock = clockStep.clockAfterStage2;
  return result;
}
