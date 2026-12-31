import { hashText, type ChatMeta, type RevisionHeader } from '@/storage/schema';
import { resolveRollbackOnDelete } from '@/storage/repository';

type Message = { floor: number; isUser: boolean; text: string };

/** 重算与切换分支都从目标楼之前的同一祖先开始，清空之前的正文不回填。 */
export function floorBoundary(headers: readonly RevisionHeader[], chat: ChatMeta, floor: number) {
  const parent = resolveRollbackOnDelete(headers, chat.head_rev_id, floor - 1);
  const base = Math.max(parent?.floor ?? 0, chat.cleared_after_floor ?? 0);
  return { parent, from: Math.min(base, floor - 1) };
}

export function floorContentHash(payload: {
  latestReply: string; latestFloorRawText?: string; userInput?: string; isMultiFloorBatch?: boolean;
  batchFromFloor?: number;
}) {
  const raw = hashText(payload.latestFloorRawText ?? payload.latestReply);
  if (!payload.isMultiFloorBatch && payload.batchFromFloor === undefined) return raw;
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
  return floorContentHash(payload) === header.floor_content_hash;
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
    const prevUser = [...messages]
      .reverse()
      .find((m) => m.isUser && m.floor < (targetAi?.floor ?? toFloorInclusive));
    const recentContext = messages
      .filter((m) => m.floor < (targetAi?.floor ?? toFloorInclusive) && m.floor !== prevUser?.floor)
      .slice(-3)
      .map((m) => `${m.isUser ? '玩家' : '正文'}（第 ${m.floor} 楼）：${m.text}`)
      .join('\n\n');
    return {
      latestReply: latestFloorRawText,
      latestFloorRawText,
      userInput: prevUser?.text ?? '',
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
