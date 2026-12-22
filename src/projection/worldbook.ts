import type { EntityRecord, MemoryRecord, Revision } from '@/storage/schema';

export interface WorldbookEntrySpec {
  id: string;
  comment: string;
  keys: string[];
  constant: boolean;
  content: string;
  role: 'overview' | 'detail' | 'trace' | 'archive' | 'reunion' | 'memory';
}

export const WORLDBOOK_PREFIX = '【彼方世界】';

function visibleAliasesForEntity(entity: EntityRecord, rev: Revision): string[] {
  const names = new Set([entity.name, ...entity.aliases]);
  // 仅合并已到达 reveal_order 的揭晓边，绝不提前泄漏马甲别名
  for (const edge of rev.snapshot.disclosure_edges) {
    if (edge.reveal_order > rev.story_order) continue;
    if (edge.subject_id === entity.entity_id) {
      const target = rev.snapshot.entities.find((e) => e.entity_id === edge.object_id);
      if (target) names.add(target.name);
    } else if (edge.object_id === entity.entity_id) {
      const src = rev.snapshot.entities.find((e) => e.entity_id === edge.subject_id);
      if (src) names.add(src.name);
    }
  }
  return [...names].filter(Boolean);
}

export interface WorldbookOptions {
  physiologyEnabled?: boolean;
  reunionFloorGap?: number;
  reunionDayGap?: number;
  /** 混合召回后回流给主 AI 的相关历史记忆（自动过滤隐藏反思与未揭晓内容） */
  recalledMemories?: readonly MemoryRecord[];
}

/** 纯函数：从不可变 Revision 快照投影出零剧透的世界书条目 */
export function projectWorldbookEntries(
  rev: Revision,
  opts?: WorldbookOptions,
): WorldbookEntrySpec[] {
  const snap = rev.snapshot;
  const entries: WorldbookEntrySpec[] = [];

  const activeNpcs = snap.entities.filter((e) => e.kind === 'npc' && e.status === 'active');
  const playerRegion = snap.entities.find((e) => e.entity_id === rev.player_region_id);

  // 1. 蓝灯总览：仅公开、地域可达、极低 token
  const reachableRumors = snap.rumors.filter(
    (r) =>
      r.visibility === 'public' &&
      r.status === 'ripe' &&
      (r.channels.length === 0 ||
        (rev.player_region_id !== null && r.channels.includes(rev.player_region_id)) ||
        (playerRegion !== undefined &&
          r.channels.some(
            (c) =>
              c === playerRegion.name ||
              playerRegion.state.location_detail.includes(c) ||
              c.includes(playerRegion.name),
          ))),
  );
  const publicMetrics = snap.metrics.filter((m) => m.visibility === 'public');
  const overviewLines: string[] = [];
  if (rev.story_time) overviewLines.push(`时刻：${rev.story_time}`);
  if (playerRegion) overviewLines.push(`所在：${playerRegion.name}`);
  if (publicMetrics.length > 0) {
    overviewLines.push(
      '局势：' + publicMetrics.map((m) => `${m.name}(${m.value}/${m.trend})`).join('；'),
    );
  }
  if (reachableRumors.length > 0) {
    overviewLines.push('传闻：' + reachableRumors.map((r) => r.mutated_text).join('；'));
  }
  if (activeNpcs.length > 0) {
    overviewLines.push('众人近况：');
    for (const npc of activeNpcs) {
      const parts = [
        npc.name,
        npc.state.location_detail || '位置未明',
        npc.state.doing || '静处',
        npc.state.next_intent ? `拟:${npc.state.next_intent}` : '',
        npc.state.afterglow_note ? `(${npc.state.afterglow_note})` : '',
      ].filter(Boolean);
      overviewLines.push(`- ${parts.join('｜')}`);
    }
  }
  if (overviewLines.length > 0) {
    entries.push({
      id: 'overview',
      comment: `${WORLDBOOK_PREFIX}世界与众人概览`,
      keys: [],
      constant: true,
      content: overviewLines.join('\n'),
      role: 'overview',
    });
  }

  // 2. 绿灯人物明细（严格屏蔽 secret 暗线与内部数值）
  for (const npc of activeNpcs) {
    const rel = snap.relations.find((r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER');
    const publicPromises = snap.threads.filter(
      (t) =>
        t.kind === 'promise' &&
        t.owner_id === npc.entity_id &&
        t.status === 'active' &&
        t.visibility === 'public',
    );
    const lines = [
      `【${npc.name}】${npc.identity_anchor || ''}`,
      npc.speech_habit ? `言行：${npc.speech_habit}` : '',
      `位置：${npc.state.location_detail || '未知'}`,
      `在做：${npc.state.doing || '未记录'}`,
      `状态：${npc.state.mood_state || '平静'}`,
      npc.state.next_intent ? `打算：${npc.state.next_intent}` : '',
      npc.state.injury_stamina ? `身体：${npc.state.injury_stamina}` : '',
      npc.state.attire_items ? `随身：${npc.state.attire_items}` : '',
      npc.romance_enabled && rel?.affection_stage
        ? `关系：${rel.formal_title ? `${rel.formal_title}·` : ''}${rel.affection_stage}`
        : rel?.stance_stage
          ? `立场：${rel.stance_stage}`
          : '',
      // 生理监测防全知：未确认孕期绝不透出给主 AI
      opts?.physiologyEnabled && npc.physiology?.applicable && npc.physiology.phase
        ? npc.physiology.conception_day != null && npc.physiology.awareness !== '已确认'
          ? ''
          : `生理：${npc.physiology.phase}`
        : '',
      publicPromises.length > 0
        ? `未了约定：${publicPromises.map((p) => p.content).join('；')}`
        : '',
    ].filter(Boolean);

    entries.push({
      id: `detail:${npc.entity_id}`,
      comment: `${WORLDBOOK_PREFIX}人物明细·${npc.name}`,
      keys: visibleAliasesForEntity(npc, rev),
      constant: false,
      content: lines.join('\n'),
      role: 'detail',
    });

    // 阔别重逢桥接条目（达到楼层/天数阈值且有值得回响的状态或承诺）
    const floorGap = rev.floor - npc.last_mentioned_floor;
    const dayGap =
      rev.story_day !== null && npc.last_mentioned_day !== null
        ? rev.story_day - npc.last_mentioned_day
        : 0;
    const isReunion =
      floorGap >= (opts?.reunionFloorGap ?? 10) || dayGap >= (opts?.reunionDayGap ?? 5);
    if (isReunion && (npc.state.afterglow_note || publicPromises.length > 0)) {
      const rLines = [
        `【阔别重逢·${npc.name}】距上次交集已过 ${dayGap > 0 ? `${dayGap} 天` : `${floorGap} 楼`}`,
        npc.state.afterglow_note ? `期间变化：${npc.state.afterglow_note}` : '',
        publicPromises.length > 0
          ? `旧约未了：${publicPromises.map((p) => p.content).join('；')}`
          : '',
      ].filter(Boolean);
      entries.push({
        id: `reunion:${npc.entity_id}`,
        comment: `${WORLDBOOK_PREFIX}阔别重逢·${npc.name}`,
        keys: visibleAliasesForEntity(npc, rev),
        constant: false,
        content: rLines.join('\n'),
        role: 'reunion',
      });
    }
  }

  // 3. 绿灯 0-token 场所痕迹（按场所聚合成条，不唤醒不在场人物整卡）
  const tracesByPlace = new Map<string, string[]>();
  for (const tr of snap.place_traces) {
    if (tr.expires_day !== null && rev.story_day !== null && tr.expires_day < rev.story_day) {
      continue;
    }
    const list = tracesByPlace.get(tr.place_key) ?? [];
    list.push(tr.description);
    tracesByPlace.set(tr.place_key, list);
  }
  for (const [place, descs] of tracesByPlace) {
    entries.push({
      id: `trace:${place}`,
      comment: `${WORLDBOOK_PREFIX}场所痕迹·${place}`,
      keys: [place],
      constant: false,
      content: `【${place}·可观察迹象】\n${descs.map((d) => `- ${d}`).join('\n')}`,
      role: 'trace',
    });
  }

  // 4. 绿灯冷档 / 已故档案
  for (const npc of snap.entities) {
    if (npc.kind !== 'npc') continue;
    if (npc.status === 'deceased') {
      entries.push({
        id: `archive:${npc.entity_id}`,
        comment: `${WORLDBOOK_PREFIX}已故档案·${npc.name}`,
        keys: visibleAliasesForEntity(npc, rev),
        constant: false,
        content: [
          `【已故档案】${npc.name}`,
          `生前：${npc.identity_anchor || '未记录'}`,
          `死亡时间：${npc.deceased_at || '未知'}`,
          `死因：${npc.deceased_reason || '未知'}`,
        ].join('\n'),
        role: 'archive',
      });
    } else if (npc.status === 'sleeping_auto' || npc.status === 'sleeping_manual') {
      entries.push({
        id: `archive:${npc.entity_id}`,
        comment: `${WORLDBOOK_PREFIX}冷档案·${npc.name}`,
        keys: visibleAliasesForEntity(npc, rev),
        constant: false,
        content: `【久未出场·${npc.name}】${npc.identity_anchor}（上次见于第 ${npc.last_mentioned_floor} 楼）`,
        role: 'archive',
      });
    }
  }

  // 5. 相关历史记忆回流（混合召回结果，零剧透过滤隐藏反思与超前揭晓序）
  const recalled = (opts?.recalledMemories ?? []).filter(
    (m) => m.kind !== 'reflection' && m.reveal_order <= rev.story_order,
  );
  if (recalled.length > 0) {
    const memLines = recalled.map((m) => {
      const timeTag = m.story_time ? `[${m.story_time}] ` : '';
      const srcTag = m.source_detail.trim() ? `（依据：${m.source_detail.trim()}）` : '';
      return `- ${timeTag}${m.summary}${srcTag}`;
    });
    entries.push({
      id: 'recalled_memories',
      comment: `${WORLDBOOK_PREFIX}相关历史记忆回溯`,
      keys: [],
      constant: true,
      content: memLines.join('\n'),
      role: 'memory',
    });
  }

  return entries;
}

/** 纯函数：将投影条目按常驻蓝灯 + 最近正文关键词命中拼装为原生内存注入文本 */
export function renderMemoryPrompt(entries: WorldbookEntrySpec[], recentText: string): string {
  if (!entries.length) return '';
  const haystack = String(recentText ?? '').toLowerCase();
  const picked: string[] = [];
  for (const entry of entries) {
    if (entry.constant) {
      if (entry.content.trim()) picked.push(`### ${entry.comment}\n${entry.content.trim()}`);
      continue;
    }
    const matched = entry.keys.some((k) => {
      const needle = k.trim().toLowerCase();
      return needle.length > 0 && haystack.includes(needle);
    });
    if (matched && entry.content.trim()) {
      picked.push(`### ${entry.comment}\n${entry.content.trim()}`);
    }
  }
  if (!picked.length) return '';
  return `[彼方世界·幕后状态]\n${picked.join('\n\n')}`;
}
