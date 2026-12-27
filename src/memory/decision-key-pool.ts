/**
 * 跨插件共享的 Gemini Decisions 密钥池（与剧情导演 / 老烟火 / 老彼方共用 __tavernDecisionSharedState_v1__ 协议）：
 * - 密钥与端点统一哈希后入槽，槽内零明文 Key；
 * - 任一插件触发 429/401/403 冷却或占用在途租约时，其余插件立刻自动避让改用下一把 Key；
 * - 单测中可通过 new DecisionKeyPool({ isolated: true }) 隔离本地内存状态。
 */

const SHARED_SLOT_KEY = '__tavernDecisionSharedState_v1__';

interface SharedDecisionState {
  roundRobinIndex: Record<string, number>;
  cooldowns: Record<string, { until: number; reason: string }>;
  leases: Record<string, { until: number; owner: string }>;
}

/** 与共用决策接口完全一致的 128-bit 短哈希（用于跨插件互通冷却键，绝不写明文 Key） */
function decisionHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b1;
  let h4 = 0x85ebca6b;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c + i * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 + c * 0x9e3779b1, 0x27d4eb2f) >>> 0;
  }
  return [h1, h2, h3, h4].map((x) => x.toString(16).padStart(8, '0')).join('');
}

function keySlotId(key: string): string {
  return key ? `k:${decisionHash(key)}` : '';
}

function getSharedDecisionState(): SharedDecisionState {
  const root = globalThis as unknown as Record<string, unknown>;
  let state = root[SHARED_SLOT_KEY] as SharedDecisionState | undefined;
  if (!state || typeof state !== 'object') {
    state = {
      roundRobinIndex: Object.create(null) as Record<string, number>,
      cooldowns: Object.create(null) as Record<string, { until: number; reason: string }>,
      leases: Object.create(null) as Record<string, { until: number; owner: string }>,
    };
    root[SHARED_SLOT_KEY] = state;
  } else {
    if (!state.roundRobinIndex || typeof state.roundRobinIndex !== 'object') {
      state.roundRobinIndex = Object.create(null) as Record<string, number>;
    }
    if (!state.cooldowns || typeof state.cooldowns !== 'object') {
      state.cooldowns = Object.create(null) as Record<string, { until: number; reason: string }>;
    }
    if (!state.leases || typeof state.leases !== 'object') {
      state.leases = Object.create(null) as Record<string, { until: number; owner: string }>;
    }
  }
  return state;
}

export function parseDecisionKeys(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const clean = line.replace(/#.*$/, '').trim();
    if (!clean) continue;
    for (const part of clean.split(/[,;，；]/)) {
      const k = part.trim();
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
  }
  return out;
}

export class DecisionKeyPool {
  private readonly isolated: boolean;
  private localCursor = 0;
  private localCooldowns = new Map<string, number>();

  constructor(opts?: { isolated?: boolean }) {
    this.isolated = opts?.isolated ?? true;
  }

  acquire(keys: string[], now = Date.now(), bucket = 'default'): string | null {
    if (keys.length === 0) return null;
    if (this.isolated) {
      for (let i = 0; i < keys.length; i++) {
        const idx = (this.localCursor + i) % keys.length;
        const key = keys[idx];
        if (now >= (this.localCooldowns.get(key) ?? 0)) {
          this.localCursor = (idx + 1) % keys.length;
          return key;
        }
      }
      return null;
    }

    const shared = getSharedDecisionState();
    const bucketKey = `p:ew:${decisionHash(`${bucket}:${keys.join('\u0000')}`)}`;
    const start = Number(shared.roundRobinIndex[bucketKey] ?? 0) || 0;
    let leasedFallback: { key: string; idx: number } | null = null;
    for (let i = 0; i < keys.length; i++) {
      const idx = (start + i) % keys.length;
      const key = keys[idx];
      const kid = keySlotId(key);
      const cd = shared.cooldowns[kid];
      if (cd && now < cd.until) continue;
      const lease = shared.leases[kid];
      if (lease && now < lease.until) {
        if (!leasedFallback) leasedFallback = { key, idx };
        continue;
      }
      shared.roundRobinIndex[bucketKey] = (idx + 1) % keys.length;
      return key;
    }
    if (leasedFallback) {
      shared.roundRobinIndex[bucketKey] = (leasedFallback.idx + 1) % keys.length;
      return leasedFallback.key;
    }
    return null;
  }

  lease(key: string, ms: number, owner: string, now = Date.now()): void {
    if (this.isolated || !key) return;
    const shared = getSharedDecisionState();
    shared.leases[keySlotId(key)] = { until: now + ms, owner };
  }

  release(key: string, owner: string): void {
    if (this.isolated || !key) return;
    const shared = getSharedDecisionState();
    const kid = keySlotId(key);
    if (shared.leases[kid]?.owner === owner) delete shared.leases[kid];
  }

  cool(key: string, ms: number, now = Date.now(), reason = 'cooldown'): void {
    if (this.isolated) {
      this.localCooldowns.set(key, now + ms);
      return;
    }
    const shared = getSharedDecisionState();
    shared.cooldowns[keySlotId(key)] = { until: now + ms, reason };
  }
}

export const sharedDecisionKeyPool = new DecisionKeyPool({ isolated: false });
