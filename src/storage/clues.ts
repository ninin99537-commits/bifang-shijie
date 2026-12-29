import { makeId, type ClueRecord } from './schema';

/** 标题标识一件事。公开问题和秘密答案永远分账，问法和分类可以变。 */
export function clueTitleKey(title: string) {
  return title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function union(previous: string[] = [], incoming: string[] = [], limit = Infinity) {
  const values = new Set(previous);
  for (const raw of incoming) {
    if (values.size >= limit) break;
    const value = raw.trim();
    if (value) values.add(value);
  }
  return [...values];
}

type CluePatch = Partial<ClueRecord> & Pick<ClueRecord, 'title'> & { replace_facts?: boolean };

/** 保留首次建档的编号，后续只更新本次提供的内容。合并已存记录不丢弃历史事实。 */
function combine(old: ClueRecord | undefined, patch: CluePatch, stored: boolean): ClueRecord | undefined {
  const title = patch.title.trim();
  const question = patch.question?.trim() || old?.question;
  if (!title || !question) return;
  const knowers = union(old?.knowers, patch.knowers, stored ? Infinity : 10);
  const misinformed = union(old?.misinformed, patch.misinformed).filter(name => !knowers.includes(name));
  const nextStep = patch.next_step === undefined ? old?.next_step : patch.next_step.trim();
  const replaceFacts = !stored && Boolean(patch.replace_facts) && Boolean(patch.confirmed_facts?.some(s => s.trim()));
  return {
    clue_id: old?.clue_id ?? patch.clue_id ?? makeId('clu'),
    title: old?.title ?? title,
    kind: patch.kind ?? old?.kind ?? 'clue',
    visibility: patch.visibility ?? 'public',
    question,
    related_names: union(old?.related_names, patch.related_names, stored ? Infinity : 8),
    knowers,
    misinformed: stored ? misinformed : misinformed.slice(0, Math.max(10, old?.misinformed.length ?? 0)),
    confirmed_facts: replaceFacts
      ? union([], patch.confirmed_facts, 6)
      : union(old?.confirmed_facts, patch.confirmed_facts, stored ? Infinity : 6),
    ...(nextStep ? { next_step: nextStep } : {}),
  };
}

export function upsertClue(rows: ClueRecord[], patch: CluePatch) {
  const target = clueTitleKey(patch.title);
  const index = rows.findIndex(row => row.visibility === (patch.visibility ?? 'public') && clueTitleKey(row.title) === target);
  const row = combine(rows[index], patch, false);
  if (!row) return;
  if (index >= 0) rows[index] = row;
  else rows.push(row);
}

/** 已分裂的存档也按同一规则读出，不回写旧楼。 */
export function normalizeClues(rows: readonly ClueRecord[]) {
  const result = new Map<string, ClueRecord>();
  for (const row of rows) {
    const key = row.visibility + ':' + clueTitleKey(row.title);
    const merged = combine(result.get(key), row, true);
    if (merged) result.set(key, merged);
  }
  return [...result.values()];
}
