import {
  hashText,
  makeId,
  type EntityRecord,
  type MemoryRecord,
  type SceneRecord,
  type SceneTurn,
  type TokenUsage,
} from '@/storage/schema';
import { searchMemoriesL1 } from '@/memory/retrieval';
import { extractJsonObject, type LlmCaller, type LlmMessage } from './llm-client';

export interface BackstageSceneRequest {
  chatId: string;
  revId: string;
  storyTime: string;
  storyDay: number | null;
  storyOrder: number;
  location: string;
  premise: string;
  kind: 'backstage_theater' | 'on_demand_theater';
  participants: EntityRecord[];
  allMemories: MemoryRecord[];
  rounds?: number; // 交替轮数（默认 2，即 2 人各说 2 句共 4 拍）
  signal?: AbortSignal;
}

export interface BackstageSceneResult {
  scene: SceneRecord;
  memories: MemoryRecord[];
  totalUsage: TokenUsage;
  summariesForDirector: string[];
}

/**
 * 为单个参与者构建严格隔离的视野上下文：
 * 仅包含本人档案、言行习惯、本人拥有且有来源的记忆与公共环境，
 * 绝不泄露其他参与者的私有记忆、内心独白或秘密推进项。
 */
export function buildIsolatedParticipantMessages(
  actor: EntityRecord,
  location: string,
  premise: string,
  otherNames: string[],
  actorMemories: MemoryRecord[],
  transcript: SceneTurn[],
): LlmMessage[] {
  const memLines = actorMemories
    .slice(-8)
    .map(
      (m) =>
        `- [${m.kind}/${m.source_type}] ${m.summary}${m.is_fallible ? '（你深信如此，哪怕可能有误）' : ''}`,
    )
    .join('\n');

  const spokenLines = transcript
    .map((t) => `${t.speaker_name}：${t.text}`)
    .join('\n');

  const system = [
    `你是「${actor.name}」。现在是一场离开主角视野的真实对手戏。`,
    `身份：${actor.identity_anchor || '未记录'}`,
    actor.speech_habit ? `言行习惯：${actor.speech_habit}` : '',
    `你只知道你自己的记忆与眼前对方说出口的话；严禁全知读心。`,
    '输出一个合法 JSON 对象：{"text":"你的台词与可见动作（80~160字）","private_reflection":"一句只有你自己知道的此刻心思（≤50字）"}',
  ]
    .filter(Boolean)
    .join('\n');

  const user = [
    `【地点】${location}`,
    `【在场他人】${otherNames.join('、')}`,
    `【眼下缘由】${premise}`,
    memLines ? `【只属于你的记忆】\n${memLines}` : '【只属于你的记忆】暂无特别往事',
    spokenLines ? `【刚才的对话】\n${spokenLines}` : '【对话开场】由你先开口。',
    '请以你的真实口吻回应一拍。',
  ].join('\n\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

export async function runIsolatedBackstageScene(
  llm: LlmCaller,
  req: BackstageSceneRequest,
): Promise<BackstageSceneResult> {
  const cast = req.participants
    .filter(
      (e) =>
        e.kind === 'npc' &&
        e.status !== 'deceased' &&
        e.status !== 'unintroduced' &&
        e.status !== 'archived',
    )
    .slice(0, 3);
  if (cast.length < 2) {
    throw new Error('隔离小剧场至少需要 2 名在世且已登场的 NPC');
  }
  const rounds = Math.max(1, Math.min(3, req.rounds ?? 2));
  const transcript: SceneTurn[] = [];
  const totalUsage: TokenUsage = { prompt: 0, completion: 0, cached: 0 };

  for (let r = 0; r < rounds; r++) {
    for (const actor of cast) {
      const otherNames = cast.filter((x) => x.entity_id !== actor.entity_id).map((x) => x.name);
      // 物理隔离：只取该角色自己拥有（含历史合并谱系）或公开公共传闻的当前分支可见记忆，先按剧情序升序稳定排序
      // 超过 8 条时保留最近 4 条 + 用本地 L1 按当前缘由/地点检索最相关历史 Top-4，防长聊失忆
      const actorIds = new Set([actor.entity_id, ...(actor.merged_from_ids ?? [])]);
      const ownMems = req.allMemories
        .filter(
          (m) =>
            m.owner_ids.some((id) => actorIds.has(id)) ||
            (m.owner_ids.length === 0 && m.source_type === 'rumor' && m.visibility !== 'secret'),
        )
        .sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
      let pickedMems = ownMems;
      if (ownMems.length > 8) {
        const recent4 = ownMems.slice(-4);
        const olderPool = ownMems.slice(0, -4);
        const ownRevIds = new Set(olderPool.map((m) => m.created_rev_id).filter(Boolean));
        const relevant = searchMemoriesL1(olderPool, [], {
          query: `${req.premise} ${req.location} ${otherNames.join(' ')}`,
          limit: 4,
          max_order: req.storyOrder,
          ancestor_rev_ids: ownRevIds,
        }).hits.map((h) => h.memory);
        const seen = new Set(recent4.map((m) => m.memory_id));
        pickedMems = [
          ...relevant.filter((m) => !seen.has(m.memory_id)),
          ...recent4,
        ].sort((a, b) => a.reveal_order - b.reveal_order || a.created_at - b.created_at);
      }
      const msgs = buildIsolatedParticipantMessages(
        actor,
        req.location,
        req.premise,
        otherNames,
        pickedMems,
        transcript,
      );
      // 不硬编码 maxTokens，交由调用方配置的模型上限生效，避免推理模型因 420 截断
      const resp = await llm({ messages: msgs, signal: req.signal });
      totalUsage.prompt += resp.usage.prompt;
      totalUsage.completion += resp.usage.completion;
      totalUsage.cached += resp.usage.cached;

      let text = '';
      let reflection: string | undefined;
      try {
        const parsed = extractJsonObject(resp.content);
        if (typeof parsed.text === 'string' && parsed.text.trim()) text = parsed.text.trim();
        if (typeof parsed.private_reflection === 'string' && parsed.private_reflection.trim()) {
          reflection = parsed.private_reflection.trim();
        }
      } catch {
        // 回退前先剥离思维链标签，且若疑似截断 JSON 则仅提取可见 text 字段，绝不把 private_reflection 泄露给对手
        const cleaned = resp.content
          .replace(/<(think|thought|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
          .trim();
        const partialText = cleaned.match(/"text"\s*:\s*"((?:\\.|[^"\\])*)"/)?.[1];
        if (partialText) {
          try {
            text = JSON.parse(`"${partialText}"`);
          } catch {
            text = partialText;
          }
        } else if (cleaned.startsWith('{') || cleaned.startsWith('```')) {
          text = '（沉默片刻，未再多言）';
        } else {
          text = cleaned
            .replace(/(?:"?(?:private_)?reflection"?\s*:|(?:内心独白|内心想法|私下想法|此刻心思)\s*[:：])[\s\S]*$/i, '')
            .trim();
        }
      }
      if (!text) text = '（沉默片刻，未再多言）';

      transcript.push({
        speaker_id: actor.entity_id,
        speaker_name: actor.name,
        text,
        private_reflection: reflection,
      });
    }
  }

  const namesLabel = cast.map((c) => c.name).join(' × ');
  const scene: SceneRecord = {
    scene_id: makeId('scn'),
    chat_id: req.chatId,
    rev_id: req.revId,
    kind: req.kind,
    title: `${namesLabel} · ${req.location}`,
    summary: req.premise,
    focal_highlights: [`[幕间对手戏] ${namesLabel} 在 ${req.location}`],
    participant_ids: cast.map((c) => c.entity_id),
    location_region_id: null,
    // 自动幕后对手戏默认保密（避免沉浸见闻剧透）；玩家手动“展开这一幕”才公开可见
    visibility: req.kind === 'backstage_theater' ? 'secret' : 'public',
    narrative_markdown: transcript.map((t) => `**${t.speaker_name}**：${t.text}`).join('\n\n'),
    turns: transcript,
    created_at: Date.now(),
  };

  // 每位参与者各自沉淀一条主观记忆（保留偏见与各自反思）
  const memories: MemoryRecord[] = [];
  const summariesForDirector: string[] = [];
  for (const actor of cast) {
    const lastOwn = [...transcript].reverse().find((t) => t.speaker_id === actor.entity_id);
    const others = cast.filter((x) => x.entity_id !== actor.entity_id).map((x) => x.name).join('、');
    const summary = lastOwn?.private_reflection
      ? `与${others}在${req.location}谈话后：${lastOwn.private_reflection}`
      : `与${others}在${req.location}围绕「${req.premise}」有过一段交锋`;
    summariesForDirector.push(`${actor.name}主观印象：${summary}`);
    memories.push({
      memory_id: makeId('mem'),
      chat_id: req.chatId,
      kind: 'episodic',
      owner_ids: [actor.entity_id],
      entity_ids: cast.map((c) => c.entity_id),
      focal_entity_ids: [actor.entity_id],
      concepts: ['幕间对手戏'],
      open_hooks: [],
      summary,
      propagation_path: [],
      source_type: 'witnessed',
      source_detail: `${req.location}幕间对话（${scene.scene_id}）`,
      // 幕间对手戏沉淀的主观反思严格保密，绝不回流给主 AI 或在沉浸模式下泄出内心独白
      visibility: 'secret',
      is_fallible: true,
      salience: 'high',
      pinned: false,
      locked: false,
      reveal_order: req.storyOrder,
      created_rev_id: req.revId,
      invalidated_rev_id: null,
      content_hash: hashText(summary),
      story_time: req.storyTime,
      story_day: req.storyDay,
      created_at: Date.now(),
    });
  }

  return { scene, memories, totalUsage, summariesForDirector };
}
