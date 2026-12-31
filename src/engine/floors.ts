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
}) {
  const raw = hashText(payload.latestFloorRawText ?? payload.latestReply);
  return payload.isMultiFloorBatch ? `${raw}:${hashText(JSON.stringify([payload.latestReply, payload.userInput ?? '']))}` : raw;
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
