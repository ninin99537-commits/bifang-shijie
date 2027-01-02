import type {
  DirectorEvidenceRef as Ref, DirectorForeshadow as Hook, DirectorLedgerState as Ledger,
  DirectorSettings, MemoryRecord, RevisionHeader, WorldSnapshot,
} from '@/storage/schema';
import { publicAccess } from '@/storage/visibility';

export function verifyQuoteInText(source: string, quote: string): boolean {
  return !!quote.trim() && source.includes(quote);
}

type Source = Pick<RevisionHeader, 'rev_id' | 'floor' | 'swipe_id' | 'floor_content_hash'>;
export interface EvidenceContext {
  revision: Source;
  currentFloorText: string;
  lookupMemoriesByIds(ids: readonly string[]): Promise<MemoryRecord[]>;
  lookupPublicMemoriesByIds?(ids: readonly string[]): Promise<MemoryRecord[]>;
  /** 只信任上次已落盘的引用，绝不采信模型自报的核验结果。 */
  previous?: readonly Ref[];
  /** 只传当前分支的目录，用于比对历史楼层和同楼的两阶段版本。 */
  ancestors?: ReadonlyMap<string, Source>;
}

function sameFloor(a: Source, b: Source) {
  return a.floor === b.floor && a.swipe_id === b.swipe_id && a.floor_content_hash === b.floor_content_hash;
}

const citationKey = (r: Ref) => JSON.stringify([r.memory_id, r.rev_id, r.floor, r.swipe_id, r.floor_content_hash, r.quote]);

function check(ref: Ref, memory: MemoryRecord | undefined, ctx: EvidenceContext, previous: Set<string>) {
  if (!memory) return '当前分支无可见记忆';
  const { revision, ancestors } = ctx;
  const source = ancestors?.get(memory.created_rev_id);
  const cited = ancestors?.get(ref.rev_id);
  if (ancestors && (!source || !cited || !sameFloor(ref, cited))) return '来源版本或楼层不符';
  if (memory.created_rev_id !== ref.rev_id &&
    !(source && cited && source.floor_content_hash && sameFloor(source, cited))) return '记忆版本不符';
  const current = ref.floor === revision.floor || ref.rev_id === revision.rev_id;
  if (current && (!revision.floor_content_hash || !sameFloor(ref, revision))) return '当前楼层、候选或指纹不符';
  // 楼层原文不一定收录在纪要里。沿完整祖先链复用同一指纹下核实过的逐字引用。
  if (!current && cited?.floor_content_hash && previous.has(citationKey(ref))) return;
  const texts = [memory.summary, memory.full_text, memory.key_dialogue];
  if (current && ref.rev_id === revision.rev_id) texts.push(ctx.currentFloorText);
  if (!texts.some(text => text && verifyQuoteInText(text, ref.quote))) return '原文中找不到完整引文';
  return undefined;
}

export async function stampEvidenceRefs(refs: readonly Ref[], ctx: EvidenceContext): Promise<Ref[]> {
  if (!refs.length) return [];
  const ids = [...new Set(refs.map(r => r.memory_id))];
  const [rows, publicRows] = await Promise.all([ctx.lookupMemoriesByIds(ids), ctx.lookupPublicMemoriesByIds?.(ids)]);
  const publicIds = new Set(publicRows?.map(m => m.memory_id));
  const previous = new Set(ctx.previous?.filter(r => r.status === '已核').map(citationKey));
  const memories = new Map(rows.map(m => [m.memory_id, m]));
  return refs.map(({ pending_reason: _, ...ref }) => {
    const reason = check(ref, memories.get(ref.memory_id), ctx, previous);
    return reason ? { ...ref, status: '待核', pending_reason: reason, is_public: false }
      : { ...ref, status: '已核', is_public: publicIds.has(ref.memory_id) };
  });
}

/** 仅遍历已通过契约解析的账本与增量。引用可能嵌套在真相、代价、倒戈等多处。 */
export function evidenceRefsIn(value: unknown): Ref[] {
  if (!value || typeof value !== 'object') return [];
  if ('memory_id' in value && 'quote' in value && 'rev_id' in value) return [value as Ref];
  return Object.values(value).flatMap(evidenceRefsIn);
}

/** 公开出口共用同一个判定。世界的保密边界由当前分支给出，账本再补充未公开原文。 */
export function directorPublicAccess(ledger: Ledger | null, snapshot?: WorldSnapshot, worldVisible?: (s: string) => boolean) {
  const hidden: string[] = [];
  if (!worldVisible) for (const r of snapshot?.rumors ?? []) {
    hidden.push(r.core_fact, r.mutated_text, r.external_sign ?? '');
  }
  if (ledger) {
    if (ledger.chapter?.planned_climax) hidden.push(ledger.chapter.planned_climax);
    for (const c of ledger.conflicts) if (c.deterred_low_tier) hidden.push(c.next_move);
    for (const t of ledger.book_outline?.truths ?? []) if (!t.revealed) hidden.push(t.content);
    for (const f of ledger.foreshadows) {
      hidden.push(f.private_truth, ...f.candidate_payoffs, ...f.payoff_conditions, f.misdirection ?? '');
    }
    for (const d of ledger.deterrences) if (d.high_tier_exposure) hidden.push(d.high_tier_exposure);
    for (const a of ledger.arcs) if (a.betrayal_crack) hidden.push(a.betrayal_crack.trigger);
    for (const r of evidenceRefsIn(ledger)) {
      if (r.status !== '已核' || r.is_public !== true) hidden.push(r.summary, r.quote);
    }
  }
  const access = publicAccess(snapshot?.entities, hidden);
  return {
    hasId: access.hasId,
    visible: (text: string) => access.visible(text) && (!worldVisible || worldVisible(text)),
  };
}
export type DirectorAccess = ReturnType<typeof directorPublicAccess>;

/** 只改本轮草稿，模型上报的核验状态一律由真实来源覆盖。 */
export async function verifyDraftEvidence(draft: unknown, ctx: EvidenceContext) {
  const refs = evidenceRefsIn(draft);
  const stamped = await stampEvidenceRefs(refs, ctx);
  refs.forEach((ref, i) => {
    delete ref.pending_reason;
    Object.assign(ref, stamped[i]);
  });
}

export const isTerminal = (status: Hook['status']) => status === '已引爆' || status === '已消亡';

export function evaluatePayoffGate(f: Hook, payoffEvidence: readonly Ref[], currentRevId: string): boolean {
  const verified = payoffEvidence.filter(r => r.status === '已核');
  if (!verified.length || (isTerminal(f.status) && !verified.some(r => r.rev_id === currentRevId))) return false;
  if (f.planting_evidence.length && !f.planting_evidence.some(r => r.status === '已核')) return false;
  const paidIds = new Set(payoffEvidence.map(r => r.memory_id));
  if (f.planting_evidence.some(r => paidIds.has(r.memory_id))) return false;
  if (!f.private_truth && !f.target_window && f.public_hook.length <= 40) return true;
  return [...f.planting_evidence, ...f.echo_evidence].some(r =>
    r.status === '已核' && !paidIds.has(r.memory_id) && verified.some(p => r.floor < p.floor));
}

export function evaluateForeshadowWindow(f: Hook, currentChapter: number) {
  if (isTerminal(f.status)) return 'closed';
  const bounds = f.target_window;
  if (currentChapter < Math.max(f.postpone_to_chapter ?? 0, bounds?.min_chapter ?? 0)) return 'premature';
  if (bounds && currentChapter > bounds.max_chapter) return 'overdue';
  if (bounds || f.status === '待兑现') return 'due';
  if (currentChapter - f.last_progress_chapter >= 3 || f.status === '潜伏') return 'dormant';
  return 'open';
}

export function collectMandatoryEvidenceIds(ledger: Ledger, settings: DirectorSettings): string[] {
  const ids = new Set(ledger.pending_evidence_ids);
  for (const r of evidenceRefsIn(ledger)) if (r.status === '待核') ids.add(r.memory_id);
  const targets = new Set(ledger.chapter?.contract.obligations
    .filter(o => o.status === '顺延中').map(o => o.target_id));
  for (const target of targets) if (typeof target === 'string') ids.add(target);
  const add = (refs: Ref[]) => refs.forEach(r => ids.add(r.memory_id));
  for (const f of ledger.foreshadows) {
    add(f.planting_evidence);
    add(f.payoff_evidence);
    add(f.echo_evidence.slice(-3));
  }
  for (const c of ledger.conflicts) if (targets.has(c.id)) add(c.stage_evidence);
  for (const a of ledger.arcs) {
    if (targets.has(a.entity_id) || settings.protected_entity_ids.includes(a.entity_id)) add(evidenceRefsIn(a));
  }
  return [...ids];
}
