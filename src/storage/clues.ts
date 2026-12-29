import { makeId, type ClueRecord } from './schema';

/** 标题标识一件事。公开问题和秘密答案永远分账，问法和分类可以变。 */
export function clueTitleKey(title: string) {
  return title.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** 将模型内部代号 PLAYER（及有主角名时的泛称）统一归整为主角真名或「主角」，防止同人分裂并排。 */
export function normalizePlayerLabel(raw: string, playerName?: string): string {
  const clean = raw.trim();
  if (!clean) return '';
  const target = playerName?.trim() || '主角';
  if (/^player$/i.test(clean)) return target;
  if (playerName?.trim() && (clean === '主角' || clean === '玩家')) return target;
  return clean;
}

function union(previous: string[] = [], incoming: string[] = [], limit = Infinity, playerName?: string) {
  const values = new Set<string>();
  const add = (raw: string) => {
    const value = normalizePlayerLabel(raw, playerName);
    if (value) values.add(value);
  };
  for (const raw of previous) add(raw);
  for (const raw of incoming) {
    if (values.size >= limit) break;
    add(raw);
  }
  return [...values];
}

type CluePatch = Partial<ClueRecord> & Pick<ClueRecord, 'title'> & { replace_facts?: boolean };

/** 保留首次建档的编号，后续只更新本次提供的内容。合并已存记录不丢弃历史事实。 */
function combine(old: ClueRecord | undefined, patch: CluePatch, stored: boolean, playerName?: string): ClueRecord | undefined {
  const title = patch.title.trim();
  const question = patch.question?.trim() || old?.question;
  if (!title || !question) return;
  const knowers = union(old?.knowers, patch.knowers, stored ? Infinity : 10, playerName);
  const misinformed = union(old?.misinformed, patch.misinformed, Infinity, playerName).filter(name => !knowers.includes(name));
  const nextStep = patch.next_step === undefined ? old?.next_step : patch.next_step.trim();
  const replaceFacts = !stored && Boolean(patch.replace_facts) && Boolean(patch.confirmed_facts?.some(s => s.trim()));
  return {
    clue_id: old?.clue_id ?? patch.clue_id ?? makeId('clu'),
    title: old?.title ?? title,
    kind: patch.kind ?? old?.kind ?? 'clue',
    visibility: patch.visibility ?? 'public',
    question,
    related_names: union(old?.related_names, patch.related_names, stored ? Infinity : 8, playerName),
    knowers,
    misinformed: stored ? misinformed : misinformed.slice(0, Math.max(10, old?.misinformed.length ?? 0)),
    confirmed_facts: replaceFacts
      ? union([], patch.confirmed_facts, 6)
      : union(old?.confirmed_facts, patch.confirmed_facts, stored ? Infinity : 6),
    ...(nextStep ? { next_step: nextStep } : {}),
  };
}

export function upsertClue(rows: ClueRecord[], patch: CluePatch, playerName?: string) {
  const target = clueTitleKey(patch.title);
  const index = rows.findIndex(row => row.visibility === (patch.visibility ?? 'public') && clueTitleKey(row.title) === target);
  const row = combine(rows[index], patch, false, playerName);
  if (!row) return;
  if (index >= 0) rows[index] = row;
  else rows.push(row);
}

/** 已分裂的存档也按同一规则读出，不回写旧楼。 */
export function normalizeClues(rows: readonly ClueRecord[], playerName?: string) {
  const result = new Map<string, ClueRecord>();
  for (const row of rows) {
    const key = row.visibility + ':' + clueTitleKey(row.title);
    const merged = combine(result.get(key), row, true, playerName);
    if (merged) result.set(key, merged);
  }
  return [...result.values()];
}
