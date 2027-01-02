import type { z } from 'zod';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  ChatMetaSchema, ClueRecordSchema, DirectorLedgerRecordSchema, EntityRecordSchema,
  MemoryRecordSchema, RelationEdgeSchema, RevisionSchema, RumorRecordSchema,
  ThreadRecordSchema, WorldSnapshotSchema, hashText, type Revision, type SceneRecord,
} from '@/storage/schema';

const START = Date.UTC(2024, 0, 1);
const CHAT = 'chat';
const ROOT = 'r1';

export function makeClock(startMs = START) {
  let time = startMs;
  return {
    now: () => time,
    advance: (ms = 1) => time += ms,
  };
}

/** 可直接传给接收 Math.random 的函数，每个实例独立推进。 */
export function makeSeededRng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

// 输入允许省略嵌套默认值（如 state、switches），输出始终是完整的落盘类型。
type Overrides<S extends z.ZodType> = Partial<z.input<S>>;

function fixture<S extends z.ZodObject>(schema: S, defaults: z.input<S>) {
  return (overrides: Overrides<S> = {}): z.output<S> => schema.parse({ ...defaults, ...overrides });
}

export function makeChatMeta(overrides: Overrides<typeof ChatMetaSchema> = {}) {
  const id = overrides.chat_id ?? CHAT;
  return ChatMetaSchema.parse({ chat_id: id, title: id, updated_at: START, ...overrides });
}

export const makeEntity = fixture(EntityRecordSchema, {
  entity_id: 'npc1', name: '阿澄', kind: 'npc',
});

export const makeRelation = fixture(RelationEdgeSchema, { from_id: 'npc1', to_id: 'PLAYER' });

export function makeMemory(overrides: Overrides<typeof MemoryRecordSchema> = {}) {
  const summary = overrides.summary ?? '渡船已靠岸';
  return MemoryRecordSchema.parse({
    memory_id: 'm1', chat_id: CHAT, created_rev_id: ROOT, created_at: START,
    source_type: 'witnessed', visibility: 'public', summary, content_hash: hashText(summary),
    ...overrides,
  });
}

export const makeThread = fixture(ThreadRecordSchema, {
  thread_id: 't1', kind: 'promise', title: '赴约', content: '在渡口见面',
});

export const makeRumor = fixture(RumorRecordSchema, {
  rumor_id: 'rumor1', status: 'ripe', core_fact: '渡口封闭', mutated_text: '听说渡口封闭', earliest_reveal_day: 1,
});

export const makeClue = fixture(ClueRecordSchema, {
  clue_id: 'clue1', title: '空船', question: '船夫去了哪里？',
});

export const makeSnapshot = fixture(WorldSnapshotSchema, {});

export function makeRevision(overrides: Overrides<typeof RevisionSchema> = {}) {
  const floor = overrides.floor ?? 1;
  return RevisionSchema.parse({
    rev_id: ROOT, chat_id: CHAT, floor, story_order: floor, stage1_ok: true,
    created_at: START + floor - 1, snapshot: {}, ...overrides,
  });
}

export const makeDirectorLedger = fixture(DirectorLedgerRecordSchema, {
  chat_id: CHAT, rev_id: ROOT, updated_at: START, state: {},
});

type RepoSeed = {
  chat?: Overrides<typeof ChatMetaSchema>;
  revisions?: number | readonly (string | Overrides<typeof RevisionSchema>)[];
  memories?: readonly Overrides<typeof MemoryRecordSchema>[];
  scenes?: readonly SceneRecord[];
  director_ledgers?: readonly Overrides<typeof DirectorLedgerRecordSchema>[];
};

/**
 * await makeTestRepo({ revisions: ['root', 'middle', 'head'], memories: [{ summary: '开船' }] })
 * 数量生成 r1…rN，数组按顺序串联，显式 parent_rev_id 可分叉。未指定版本的记录归到当前头。
 */
export async function makeTestRepo(seed: RepoSeed = {}) {
  const repo = new MemoryWorldRepository();
  const chat = makeChatMeta(seed.chat);
  const { chat_id } = chat;
  const rows = seed.revisions ?? 1;
  const revisions: Revision[] = [];
  const chain = typeof rows === 'number' ? Array.from({ length: rows }, (_, i) => 'r' + (i + 1)) : rows;
  for (const row of chain) {
    const floor = revisions.length + 1;
    revisions.push(makeRevision({
      chat_id, floor, rev_id: 'r' + floor, parent_rev_id: revisions.at(-1)?.rev_id ?? null,
      ...(typeof row === 'string' ? { rev_id: row } : row),
    }));
  }
  if (seed.chat?.head_rev_id === undefined) chat.head_rev_id = revisions.at(-1)?.rev_id ?? null;
  const head = chat.head_rev_id ?? ROOT;
  // 走真实备份入口，断链、跨聊天和悬空引用在准备数据时就会失败。
  await repo.importChatBundle({
    version: 1, exported_at: START, chat, revisions, scenes: [...(seed.scenes ?? [])],
    memories: seed.memories?.map((m, i) => makeMemory({
      chat_id, created_rev_id: head, memory_id: 'm' + (i + 1), ...m,
    })) ?? [],
    director_ledgers: seed.director_ledgers?.map(row => makeDirectorLedger({ chat_id, rev_id: head, ...row })),
  });
  return repo;
}
