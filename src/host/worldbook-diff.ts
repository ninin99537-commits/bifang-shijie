import type { WorldbookEntrySpec } from '@/projection/worldbook';
import type { InjectionPosition, InjectionRole } from '@/storage/schema';

export interface InjectionPlacement {
  position: InjectionPosition;
  depth: number;
  role: InjectionRole;
}

const WORLDBOOK_TAG = 'elsewhere_world_entry';

function sameStringKeys(a: unknown, b: readonly string[]): boolean {
  if (!Array.isArray(a) || a.length !== b.length) return false;
  for (let i = 0; i < b.length; i++) {
    if (String(a[i] ?? '') !== b[i]) return false;
  }
  return true;
}

// 宿主可能丢弃 extra，另在世界书标题中保留独立标记，不改写注入正文。
const MANAGED_SUFFIX = ` [${WORLDBOOK_TAG}]`;
function worldbookTitle(entry: Record<string, unknown>): string {
  return String(entry.name ?? entry.comment ?? '').trim();
}
export function isTaggedWorldbookEntry(entry: Record<string, unknown>): boolean {
  const extra = entry.extra as Record<string, unknown> | undefined;
  return extra?.[WORLDBOOK_TAG] === true || worldbookTitle(entry).endsWith(MANAGED_SUFFIX);
}

function buildTargetWorldbookPosition(
  order: number,
  placement?: InjectionPlacement,
): Record<string, unknown> {
  if (!placement || placement.position === 'after_char') {
    return { type: 'after_character_definition', order };
  }
  if (placement.position === 'before_char') {
    return { type: 'before_character_definition', order };
  }
  return { type: 'at_depth', role: placement.role, depth: placement.depth, order };
}

function isWorldbookPositionInSync(
  pos: Record<string, unknown> | undefined,
  placement?: InjectionPlacement,
): boolean {
  if (!placement) return Boolean(pos);
  if (!pos) return false;
  if (placement.position === 'after_char') return pos.type === 'after_character_definition';
  if (placement.position === 'before_char') return pos.type === 'before_character_definition';
  return pos.type === 'at_depth' && pos.role === placement.role && pos.depth === placement.depth;
}

function buildWorldbookEntryPayload(
  spec: WorldbookEntrySpec,
  order: number,
  existing?: Record<string, unknown>,
  placement?: InjectionPlacement,
): Record<string, unknown> {
  const prevStrategy = (existing?.strategy as Record<string, unknown> | undefined) ?? {};
  const prevPosition = (existing?.position as Record<string, unknown> | undefined) ?? {};
  const prevExtra = (existing?.extra as Record<string, unknown> | undefined) ?? {};
  return {
    ...(existing ?? {}),
    name: existing?.name === spec.comment ? spec.comment : spec.comment + MANAGED_SUFFIX,
    enabled: true,
    strategy: {
      ...prevStrategy,
      type: spec.constant ? 'constant' : 'selective',
      keys: spec.constant ? [] : [...spec.keys],
    },
    position: placement
      ? buildTargetWorldbookPosition(order, placement)
      : existing?.position
        ? prevPosition
        : { type: 'after_character_definition', order },
    content: spec.content,
    recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
    extra: { ...prevExtra, [WORLDBOOK_TAG]: true, role: spec.role, specId: spec.id },
  };
}

function isWorldbookEntryInSync(
  entry: Record<string, unknown>,
  spec: WorldbookEntrySpec,
  placement?: InjectionPlacement,
): boolean {
  const strategy = (entry.strategy as { type?: unknown; keys?: unknown } | undefined) ?? {};
  const recursion =
    (entry.recursion as
      | { prevent_incoming?: unknown; prevent_outgoing?: unknown; delay_until?: unknown }
      | undefined) ?? {};
  const extra = (entry.extra as Record<string, unknown> | undefined) ?? {};
  const wantType = spec.constant ? 'constant' : 'selective';
  const wantKeys = spec.constant ? [] : spec.keys;
  return (
    (entry.name === spec.comment || entry.name === spec.comment + MANAGED_SUFFIX) &&
    entry.enabled === true &&
    entry.content === spec.content &&
    strategy.type === wantType &&
    sameStringKeys(strategy.keys, wantKeys) &&
    isWorldbookPositionInSync(entry.position as Record<string, unknown> | undefined, placement) &&
    recursion.prevent_incoming === true &&
    recursion.prevent_outgoing === true &&
    (recursion.delay_until ?? null) === null &&
    (extra[WORLDBOOK_TAG] === true
      ? extra.role === spec.role && extra.specId === spec.id
      : entry.name === spec.comment + MANAGED_SUFFIX)
  );
}

export interface WorldbookDiffPlan {
  changed: boolean;
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
  nextEntries: Array<Record<string, unknown>>;
}

/** 只同步有归属标记的条目。清理时绝不凭标题认领。 */
export function planWorldbookDiff(
  existing: ReadonlyArray<Record<string, unknown>>,
  specs: readonly WorldbookEntrySpec[],
  placement?: InjectionPlacement,
): WorldbookDiffPlan {
  const specById = new Map<string, { spec: WorldbookEntrySpec; idx: number }>();
  const specByComment = new Map<string, { spec: WorldbookEntrySpec; idx: number }>();
  specs.forEach((spec, idx) => {
    specById.set(spec.id, { spec, idx });
    specByComment.set(spec.comment, { spec, idx });
  });
  const seenSpecIds = new Set<string>();
  const nextEntries: Array<Record<string, unknown>> = [];
  let updated = 0, deleted = 0, unchanged = 0;

  for (const item of existing) {
    if (!isTaggedWorldbookEntry(item)) {
      nextEntries.push(item);
      continue;
    }
    const extra = item.extra as Record<string, unknown> | undefined;
    const specId = typeof extra?.specId === 'string' ? extra.specId : '';
    const title = worldbookTitle(item);
    const itemName = title.endsWith(MANAGED_SUFFIX) ? title.slice(0, -MANAGED_SUFFIX.length) : title;
    const match = (specId ? specById.get(specId) : undefined) ?? specByComment.get(itemName);
    if (!match || seenSpecIds.has(match.spec.id)) {
      deleted++;
      continue;
    }
    seenSpecIds.add(match.spec.id);
    if (isWorldbookEntryInSync(item, match.spec, placement)) {
      unchanged++;
      nextEntries.push(item);
    } else {
      updated++;
      nextEntries.push(buildWorldbookEntryPayload(match.spec, 900 + match.idx, item, placement));
    }
  }
  let created = 0;
  specs.forEach((spec, idx) => {
    if (seenSpecIds.has(spec.id)) return;
    created++;
    nextEntries.push(buildWorldbookEntryPayload(spec, 900 + idx, undefined, placement));
  });
  return { changed: created > 0 || updated > 0 || deleted > 0, created, updated, deleted, unchanged, nextEntries };
}
