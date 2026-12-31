import { hashText, type ChatMeta, type RevisionHeader } from '@/storage/schema';
import { resolveRollbackOnDelete } from '@/storage/repository';

type Message = { floor: number; isUser: boolean; text: string };

/** 重算与切换分支都从目标楼之前的同一祖先开始，清空之前的正文不回填。 */
export function floorBoundary(headers: readonly RevisionHeader[], chat: ChatMeta, floor: number) {
  const parent = resolveRollbackOnDelete(headers, chat.head_rev_id, floor - 1);
  const base = Math.max(parent?.floor ?? 0, chat.cleared_after_floor ?? 0);
  return { parent, from: Math.min(base, floor - 1) };
}

/** 手改与原楼同楼号，保留原祖先上的记忆。跨楼比对时只沿完整的同楼编辑链寻址。 */
export function isCompleteRevision(rev: Pick<RevisionHeader, 'stage1_ok' | 'stage2_status'>) {
  return rev.stage1_ok && rev.stage2_status !== 'failed';
}

export function findSwipeRevision(
  headers: readonly RevisionHeader[], boundary: ReturnType<typeof floorBoundary>,
  floor: number, swipeId: number, content?: string | readonly Message[],
) {
  const byId = new Map(headers.map(h => [h.rev_id, h]));
  const parentId = boundary.parent?.rev_id ?? null;
  const candidates = headers.filter(h => h.floor === floor && h.swipe_id === swipeId && isCompleteRevision(h));
  return candidates.sort((a, b) => b.created_at - a.created_at).find(h => {
    let current = h;
    const seen = new Set<string>();
    while (current.parent_rev_id !== parentId) {
      if (!current.parent_rev_id || seen.has(current.rev_id)) return false;
      seen.add(current.rev_id);
      const prev = byId.get(current.parent_rev_id);
      // 幕后等待时手改会明确跳过幕后。原现场只能作为祖先，不能单独命中。
      if (!prev?.stage1_ok || prev.floor !== floor || prev.swipe_id !== swipeId ||
          prev.floor_content_hash !== h.floor_content_hash) return false;
      current = prev;
    }
    if (!content) return !h.floor_content_hash.includes(':');
    return typeof content === 'string' ? h.floor_content_hash === content : matchesFloorContent(h, content, boundary);
  });
}

export function floorContentHash(payload: {
  latestReply: string; latestFloorRawText?: string; userInput?: string; isMultiFloorBatch?: boolean;
  batchFromFloor?: number;
}) {
  const raw = hashText(payload.latestFloorRawText ?? payload.latestReply);
  if (!payload.isMultiFloorBatch && !payload.userInput && payload.batchFromFloor === undefined) return raw;
  const batch = hashText(JSON.stringify([payload.latestReply, payload.userInput ?? '']));
  return payload.batchFromFloor === undefined ? `${raw}:${batch}` : `${raw}:${batch}:${payload.batchFromFloor}`;
}

/** 补录保留首条回复前的玩家输入。仅清空、跳楼导致起点晚于父存档时，才需随哈希记下边界。 */
export function packBranchFloor(
  messages: readonly Message[], boundary: ReturnType<typeof floorBoundary>, floor: number,
  { firstAiFloor, savedHash }: { firstAiFloor?: number; savedHash?: string } = {},
) {
  const saved = Number(savedHash?.split(':')[2]);
  let from = Number.isSafeInteger(saved) && saved < floor ? Math.max(boundary.from, saved) : boundary.from;
  if (firstAiFloor !== undefined) {
    const previous = [...messages].reverse().find(m => !m.isUser && m.floor < firstAiFloor && m.floor > from);
    if (previous) from = previous.floor;
  }
  return {
    ...buildFloorRangePayload(messages, from, floor),
    ...(from > (boundary.parent?.floor ?? 0) ? { batchFromFloor: from } : {}),
  };
}

export function matchesFloorContent(header: RevisionHeader, messages: readonly Message[], boundary: ReturnType<typeof floorBoundary>) {
  const payload = packBranchFloor(messages, boundary, header.floor, { savedHash: header.floor_content_hash });
  return isCompleteRevision(header) && floorContentHash(payload) === header.floor_content_hash;
}

/** 打包单楼或多楼连续剧情（修 update_every_n > 1 跳楼丢档 & 供老存档批量补录共用） */
export function buildFloorRangePayload(
  messages: readonly Message[],
  fromFloorExclusive: number,
  toFloorInclusive: number,
): {
  latestReply: string;
  latestFloorRawText: string;
  userInput: string;
  recentContext: string;
  isMultiFloorBatch: boolean;
} {
  const rangeMsgs = messages.filter(
    (m) => m.floor > fromFloorExclusive && m.floor <= toFloorInclusive,
  );
  const aiInRange = rangeMsgs.filter((m) => !m.isUser);
  const targetAi = aiInRange[aiInRange.length - 1];
  const latestFloorRawText = targetAi?.text ?? '';

  if (aiInRange.length <= 1) {
    const users = rangeMsgs.filter(m => m.isUser && m.floor < (targetAi?.floor ?? toFloorInclusive));
    const recentContext = messages
      .filter((m) => m.floor <= fromFloorExclusive)
      .slice(-3)
      .map((m) => `${m.isUser ? '玩家' : '正文'}（第 ${m.floor} 楼）：${m.text}`)
      .join('\n\n');
    return {
      latestReply: latestFloorRawText,
      latestFloorRawText,
      userInput: users.map(m => m.text).join('\n\n'),
      recentContext,
      isMultiFloorBatch: false,
    };
  }

  const combined = rangeMsgs
    .map((m) => `【第 ${m.floor} 楼 · ${m.isUser ? '玩家输入' : 'AI 正文'}】\n${m.text}`)
    .join('\n\n');
  const recentContext = messages
    .filter((m) => m.floor <= fromFloorExclusive)
    .slice(-3)
    .map((m) => `${m.isUser ? '玩家' : '正文'}（第 ${m.floor} 楼）：${m.text}`)
    .join('\n\n');
  return {
    latestReply: combined,
    latestFloorRawText,
    userInput: '',
    recentContext,
    isMultiFloorBatch: true,
  };
}

/** 内置始终剥离的常见酒馆元标签（大纲、选项、MVU 脚本等；保留 <time_start>/<time_end> 供精准提取时间与地点） */
const BUILTIN_META_TAGS = [
  'ink_plan',
  'ink_draft',
  'options',
  'UpdateVariable',
  'Analysis',
  'StatusPlaceHolderImpl',
] as const;

export function mergedStripTags(userTags?: readonly string[]): string[] {
  return [...new Set([...(userTags ?? ['think', 'thought', 'aftertalk']), ...BUILTIN_META_TAGS])];
}

/**
 * 一次扫描 + 栈式配对标签过滤（移植老彼方/老烟火共用避坑逻辑）：
 * - 闭标签只配栈里最近的同名开标签，块内未闭合开标签随块作废，绝不会让思维链里一条 stray 开标签吞光正文；
 * - 配不上对的孤立开/闭标签与自闭合标签仅删除标签自身，绝不删到别处；
 * - 剥离 HTML 注释与 Subtext 思维链注释块，并按长名优先防短前缀误匹配。
 */
export function stripReplyTags(text: string, tags: readonly string[]): string {
  const input = String(text ?? '').replace(/<!--[\s\S]*?-->/g, '');
  const normNames = [
    ...new Set(
      tags
        .map((raw) => raw.trim().replace(/^<|>$/g, '').replace(/~+$/g, '').trim().toLowerCase())
        .filter(Boolean),
    ),
  ].sort((a, b) => b.length - a.length);
  if (normNames.length === 0) return input.trim();

  const escaped = normNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const tokenRe = new RegExp(
    `<(\\/)?(${escaped})(?![a-zA-Z0-9_-])([^>]*)>`,
    'gi',
  );

  interface OpenTok {
    name: string;
    start: number;
    end: number;
  }
  const stack: OpenTok[] = [];
  const removals: Array<[number, number]> = [];
  let m: RegExpExecArray | null;

  while ((m = tokenRe.exec(input)) !== null) {
    const isClose = Boolean(m[1]);
    const name = m[2].toLowerCase();
    const tail = m[3] ?? '';
    const start = m.index;
    const end = start + m[0].length;
    const selfClosing = !isClose && /\/\s*$/.test(tail);

    if (selfClosing) {
      removals.push([start, end]);
      continue;
    }
    if (!isClose) {
      stack.push({ name, start, end });
      continue;
    }
    // 闭标签：从栈顶向栈底找最近的同名开标签
    let hitIdx = -1;
    for (let i = stack.length - 1; i >= 0; i--) {
      if (stack[i].name === name) {
        hitIdx = i;
        break;
      }
    }
    if (hitIdx >= 0) {
      const openTok = stack[hitIdx];
      // 块内未闭合的 stray 开标签随块一起作废，绝不跨块去吞后面的正文
      stack.length = hitIdx;
      removals.push([openTok.start, end]);
    } else {
      // 孤立闭标签：只删标签本身
      removals.push([start, end]);
    }
  }
  // 剩余未闭合的孤立开标签：只删标签本身
  for (const stray of stack) {
    removals.push([stray.start, stray.end]);
  }
  if (removals.length === 0) return input.trim();

  // 合并重叠/嵌套区间后一次切出
  removals.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of removals) {
    const prev = merged[merged.length - 1];
    if (prev && s <= prev[1]) {
      if (e > prev[1]) prev[1] = e;
    } else {
      merged.push([s, e]);
    }
  }
  let out = '';
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) out += input.slice(cursor, s);
    cursor = e;
  }
  if (cursor < input.length) out += input.slice(cursor);
  return out.trim();
}
