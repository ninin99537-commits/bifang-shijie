import { z } from 'zod';
import { assessNarrativePacing, pickConsequenceEchoes } from '@/rules/world-rules';
import {
  DirectorInspirationStateSchema, resolveRegionChain, type DirectorLedgerState, type DirectorRuntimeState as Runtime,
  type DirectorSettings, type MemoryRecord, type WorldSnapshot,
} from '@/storage/schema';
import { directorPublicAccess, isTerminal, type DirectorAccess } from './evidence';
import { extractJsonObject, type DirectorLlmCaller } from './prompts';

type Candidate = Runtime['inspiration_candidates'][number];
interface PublicTurn {
  runtime: Runtime;
  publicSnapshot: WorldSnapshot;
  publicChronicles: MemoryRecord[];
  ledger: DirectorLedgerState;
  settings: DirectorSettings;
  llmCaller: DirectorLlmCaller;
  signal?: AbortSignal;
  access?: DirectorAccess;
  playerRegionId?: string | null;
  preWorld?: boolean;
  temperatureOverride?: number;
  storyOrder?: number;
  storyDay?: number | null;
}

// 即使用户在工作台打开了剧透，讨论与灵感仍只取公共字段。
function anchors(input: PublicTurn, { visible: safe, hasId }: DirectorAccess) {
  const { publicSnapshot: snapshot, ledger, settings } = input;
  const clean = (text?: string) => text && safe(text) ? text : '';
  const people = snapshot.entities.filter(e => e.status === 'active' && hasId(e.entity_id) && safe(e.name));
  const visible = new Set(['PLAYER', ...people.map(e => e.entity_id)]);
  const threads = snapshot.threads.filter(t => t.visibility === 'public' &&
    (t.status === 'active' || t.status === 'incubating' || t.status === 'converging') &&
    (!t.owner_id || visible.has(t.owner_id)) && t.counterparty_ids.every(id => visible.has(id)) && safe(t.title));
  const memories = input.publicChronicles.filter(m => m.visibility !== 'secret' &&
    m.kind === 'chronicle' && m.entity_ids.every(id => visible.has(id)));
  const timing = {
    storyOrder: input.storyOrder ?? Math.max(ledger.scene_count, ...memories.map(m => m.reveal_order)),
    storyDay: input.storyDay ?? null,
  };
  const chapter = ledger.chapter;
  const currentPlace = resolveRegionChain(input.playerRegionId, new Map(people.map(e => [e.entity_id, e])))
    .reverse().map(e => e.name).join(' / ') || clean(memories[0]?.location);
  return {
    scope: 'public', genre: settings.genre, tier: settings.tier, red_lines: settings.red_lines.filter(safe),
    location: currentPlace, 待接续: snapshot.continuation_points.filter(safe),
    key_dialogue: memories.map(m => clean(m.key_dialogue)).filter(Boolean).filter((_, i) => i < 5),
    chapter: chapter && { theme: clean(chapter.theme), tone: clean(chapter.tone), wave: chapter.contract.wave },
    entities: people.map(e => ({ id: e.entity_id, name: e.name, doing: clean(e.state.doing) })),
    promises: threads.filter(t => t.kind === 'promise').map(t => ({ title: t.title, content: clean(t.content) })),
    threads: threads.filter(t => t.kind !== 'promise').map(t => ({ title: t.title, status: t.status })),
    relations: snapshot.relations.filter(r => r.visibility !== 'secret' && visible.has(r.from_id) && visible.has(r.to_id))
      .map(r => ({ from: r.from_id, to: r.to_id, summary: clean(r.summary) })),
    clues: snapshot.clues.filter(c => c.visibility === 'public' && safe(c.title))
      .map(c => ({ title: c.title, question: clean(c.question) })),
    hooks: ledger.foreshadows.filter(f => !isTerminal(f.status) && f.linked_entity_ids.every(id => visible.has(id)))
      .map(f => f.public_hook).filter(safe),
    chronicles: memories.map(m => m.summary).filter(safe),
    echoes: pickConsequenceEchoes(memories.filter(m => safe(m.summary)), timing)
      .map(m => ({ summary: m.summary, hooks: m.open_hooks.filter(safe) })),
    pacing: assessNarrativePacing({
      ...snapshot, threads, metrics: snapshot.metrics.filter(m => m.visibility === 'public'),
    }, memories, timing),
  };
}

const discussionSchema = z.strictObject({ reply: z.string().trim().min(1), summary: z.string().trim() });
const opening = '世界尚未建立，先聊玩家想体验的氛围与开场。用假设邀请玩家挑选，不虚构已经发生的经历。';

export async function runDiscussionTurn(input: PublicTurn & { userMessage: string }) {
  const { runtime, signal, userMessage, llmCaller, settings } = input;
  const access = input.access ?? directorPublicAccess(input.ledger, input.publicSnapshot);
  runtime.pending_proposal = null;
  if (!access.visible(userMessage)) throw new Error('请只讨论公开内容');
  const user = { id: crypto.randomUUID(), role: 'user' as const, reply: userMessage, summary: '', at: Date.now() };
  runtime.history.push(user);
  signal?.throwIfAborted();
  const response = await llmCaller({
    temperature: input.temperatureOverride ?? 0.8, signal, messages: [
      { role: 'system', content: [
        access.visible(settings.persona_prompt) ? settings.persona_prompt : '你是玩家的剧情讨论伙伴初月。',
        input.preWorld ? opening : '从玩家刚做的选择或一句原话谈起，问清玩家想保留或改变什么。',
        '只谈公开经历与可选走向，尊重玩家决定，不揭示幕后。只返回 JSON 对象。',
        'reply 用你的口吻回应。summary 是可直接交给正文作者的一次性中性建议，去掉人设与对话口吻。没有明确建议则填空字符串。',
      ].join('\n') },
      { role: 'user', content: JSON.stringify(anchors(input, access)) },
      ...runtime.history.filter(m => access.visible(m.reply)).map(m => ({ role: m.role, content: m.reply })),
    ],
  });
  signal?.throwIfAborted();
  const result = discussionSchema.parse(extractJsonObject(response.content));
  if (!access.visible(result.reply)) throw new Error('回复包含未公开信息');
  if (!access.visible(result.summary)) result.summary = '';
  if (runtime.history.at(-1)?.id !== user.id) return result;
  const message_id = crypto.randomUUID();
  runtime.history.push({ id: message_id, role: 'assistant', ...result, at: Date.now() });
  runtime.pending_proposal = result.summary ? { message_id, summary: result.summary } : null;
  return result;
}

export function confirmDiscussionProposal(runtime: Runtime, currentRevId: string | null) {
  const p = runtime.pending_proposal;
  if (!p || runtime.history.at(-1)?.id !== p.message_id) return false;
  runtime.adopted_oneshot_guide = {
    id: p.message_id, text: p.summary, source: 'discussion', adopted_at_rev_id: currentRevId,
  };
  runtime.pending_proposal = null;
  return true;
}

export function discardDiscussionProposal(runtime: Runtime) {
  runtime.pending_proposal = null;
}

export function clearAdoptedGuide(runtime: Runtime) {
  runtime.adopted_oneshot_guide = null;
}

const angles = {
  人物主动牵引: '由在场者已有诉求发起行动', 旧约与余波回响: '让未了约定或旧事留下后果',
  关系升温或裂痕: '让具体相处改变双方距离', 环境与生活新景: '借眼前环境展开生活细节',
  局部风声与变数: '以当地公开动向引入小变化', 伏笔轻触与留白: '轻触既有线索，保留解释空间',
};

function selectAngles(runtime: Runtime, count: number, exclude: string[]) {
  const recent = runtime.recent_inspiration_categories.slice(-2);
  // 连续两轮各取三项会用尽六个角度。先取未用项，再从较早一轮轮换。
  const rank = (name: string) => recent.at(-1)?.includes(name) ? 2 : recent.at(-2)?.includes(name) ? 1 : 0;
  return Object.keys(angles).filter(name => !exclude.includes(name))
    .sort((a, b) => rank(a) - rank(b)).filter((_, i) => i < count);
}

const ideaSchema = DirectorInspirationStateSchema.shape.inspiration_candidates.unwrap().element
  .omit({ id: true }).strict().refine(row => row.title.trim() && row.suggestion.trim() && row.public_reason.trim());

async function requestIdeas(input: PublicTurn, categories: string[]): Promise<Candidate[]> {
  const { signal } = input;
  const access = input.access ?? directorPublicAccess(input.ledger, input.publicSnapshot);
  signal?.throwIfAborted();
  const response = await input.llmCaller({
    temperature: input.temperatureOverride ?? 0.8, signal, messages: [
      { role: 'system', content: [
        '你是初月，每个指定角度各给一条不同的可选灵感。抓住当前场景或公开因果里的一个具体细节，给出一个意料之外却合情合理的可能，说明它会改变什么，允许玩家直接拒绝；资料尚少时围绕玩家想体验的氛围展开。',
        input.preWorld ? opening : 'public_reason 只引用玩家已知事实，禁止剧透或虚构前提。',
        '仅返回 JSON {"candidates":[{"category":"","title":"","suggestion":"","public_reason":""}]}。',
      ].join('\n') },
      { role: 'user', content: JSON.stringify({ ...anchors(input, access), categories,
        angles: Object.fromEntries(Object.entries(angles).filter(([key]) => categories.includes(key))) }) },
    ],
  });
  signal?.throwIfAborted();
  const { candidates } = z.strictObject({ candidates: z.array(ideaSchema).length(categories.length) })
    .parse(extractJsonObject(response.content));
  const rows = new Map(candidates.map(row => [row.category, row]));
  return categories.map(category => {
    const row = rows.get(category);
    if (!row) throw new Error('灵感角度重复或不符');
    return { ...row, id: crypto.randomUUID() };
  }).filter(c => [c.title, c.suggestion, c.public_reason].every(access.visible));
}

export async function generateCausalInspirations(input: PublicTurn & { count?: number }) {
  const { runtime } = input;
  if (runtime.player_note.snooze_rounds > 0) return [];
  const categories = selectAngles(runtime, input.count === 2 ? 2 : 3, []);
  const rows = await requestIdeas(input, categories);
  runtime.inspiration_candidates = rows;
  runtime.recent_inspiration_categories = [...runtime.recent_inspiration_categories.slice(-1), categories];
  return rows;
}

export function adoptInspiration(runtime: Runtime, candidateId: string, currentRevId: string | null) {
  const row = runtime.inspiration_candidates.find(c => c.id === candidateId);
  if (!row) return false;
  runtime.adopted_oneshot_guide = {
    id: row.id, text: row.suggestion, source: 'inspiration', adopted_at_rev_id: currentRevId,
  };
  runtime.inspiration_candidates = [];
  return true;
}

export async function swapSingleInspiration(input: PublicTurn & { candidateId: string }) {
  const { runtime } = input;
  const rows = runtime.inspiration_candidates;
  const index = rows.findIndex(c => c.id === input.candidateId);
  if (index < 0) throw new Error('未找到要替换的灵感');
  const [next] = await requestIdeas(input, selectAngles(runtime, 1, rows.map(c => c.category)));
  if (!next) throw new Error('没有可公开的灵感');
  rows[index] = next;
  runtime.recent_inspiration_categories = [
    ...runtime.recent_inspiration_categories.slice(-2, -1), rows.map(c => c.category),
  ];
  return next;
}

export function snoozeInspirations(runtime: Runtime, rounds: number) {
  runtime.inspiration_candidates = [];
  runtime.player_note.snooze_rounds = z.number().int().nonnegative().parse(rounds);
}
