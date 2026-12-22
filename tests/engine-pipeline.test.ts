import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import { WorldEngine } from '@/engine/pipeline';
import { projectWorldbookEntries } from '@/projection/worldbook';
import { createWorldReadAPI } from '@/director-bridge/api';
import {
  extractTokenUsage,
  formatMessagesForModel,
  type LlmRequest,
  type LlmResponse,
} from '@/engine/llm-client';

describe('双阶段缓存 Agent 管线与防全知投影', () => {
  it('验证物理隔离、前缀缓存一致、tool_calls 循环、cached_tokens 统计与世界书防剧透', async () => {
    const repo = new MemoryWorldRepository();
    const capturedRequests: LlmRequest[] = [];
    const committedEvents: string[] = [];
    let callCount = 0;

    const SECRET_PHRASE = '绝密现场暗号_BLUE_WHALE_9981';
    const USER_PHRASE = '玩家私密内心戏_USER_ONLY_7732';

    const mockLlm = async (req: LlmRequest): Promise<LlmResponse> => {
      capturedRequests.push(structuredClone(req));
      callCount++;

      // Call 1: Stage 1 现场书记员
      if (callCount === 1) {
        return {
          content: JSON.stringify({
            story_time: '第2天 09:00',
            player_location: '青石镇·茶馆',
            presence_map: [{ name: '沈言', mode: 'on_scene' }],
            new_entities: [
              { name: '沈言', kind: 'npc', identity_anchor: '茶馆掌柜', location_detail: '茶馆' },
              { name: '林薇', kind: 'npc', identity_anchor: '医馆女医', location_detail: '医馆·后院' },
            ],
            on_scene_updates: [{ name: '沈言', doing: '煮茶', mood_state: '警惕' }],
            new_promises: [],
            resolved_promise_ids: [],
            stance_events: [
              { entity_name: '沈言', kind: 'init', init_stage: '相熟', evidence: '老顾客' },
            ],
            romance_events: [],
            memory_events: [
              {
                owner_names: ['沈言'],
                entity_names: ['沈言'],
                summary: '主角在茶馆压低声音问起旧案',
                source_type: 'witnessed',
                source_detail: '茶馆现场对话',
                salience: 'normal',
              },
            ],
            world_ripples: [],
            deceased_reports: [],
          }),
          tool_calls: [],
          usage: { prompt: 400, completion: 180, cached: 0 },
        };
      }

      // Call 2: Stage 2 Turn 1 -> 先查记忆
      if (callCount === 2) {
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc_1',
              type: 'function',
              function: {
                name: 'query_memory',
                arguments: JSON.stringify({ query: '旧案' }),
              },
            },
          ],
          usage: { prompt: 600, completion: 40, cached: 0 },
        };
      }

      // Call 3: Stage 2 Turn 2 -> 提交 world delta（含心声、场所痕迹、暗线与反思）
      return {
        content: '',
        tool_calls: [
          {
            id: 'tc_2',
            type: 'function',
            function: {
              name: 'commit_world_delta',
              arguments: JSON.stringify({
                narrative_note: '医馆后院的药炉一直烧到巳时，林薇撕掉了一页残账。',
                focal_highlights: ['林薇在医馆后院毁掉了半页旧账'],
                voice_snippets: [{ entity_name: '林薇', text: '……这件事绝不能让沈言先察觉。' }],
                entity_updates: [
                  { name: '林薇', doing: '焚烧残账', mood_state: '不安', next_intent: '藏起药方底册' },
                ],
                thread_ops: [
                  {
                    op: 'add',
                    kind: 'personal_plot',
                    title: '隐藏残账',
                    content: '绝对机密的暗线内容_TOP_SECRET',
                    visibility: 'secret',
                  },
                ],
                place_traces: [
                  { place_key: '医馆后院', description: '药炉边有几片未烧尽的账页灰烬。' },
                ],
                reflections: [
                  { entity_id: '林薇', trigger: '独自焚账', insight: '往后不能再轻信任何外人。' },
                ],
              }),
            },
          },
        ],
        usage: { prompt: 720, completion: 160, cached: 580 },
      };
    };

    const engine = new WorldEngine({ repo, llm: mockLlm });
    engine.events.on('round:committed', (e) => committedEvents.push(e.revId));

    const result = await engine.runRound({
      chatId: 'chat_main',
      floor: 2,
      swipeId: 0,
      latestReply: `茶馆里沈言忽然压低声音，说出${SECRET_PHRASE}。`,
      userInput: `我暗自想到${USER_PHRASE}`,
    });

    // 1. 物理隔离校验：Stage 2 所有请求均不得包含本轮正文与玩家输入
    const stage2Turn1Serialized = JSON.stringify(capturedRequests[1].messages);
    const stage2Turn2Serialized = JSON.stringify(capturedRequests[2].messages);
    expect(stage2Turn1Serialized).not.toContain(SECRET_PHRASE);
    expect(stage2Turn1Serialized).not.toContain(USER_PHRASE);
    expect(stage2Turn2Serialized).not.toContain(SECRET_PHRASE);
    expect(stage2Turn2Serialized).not.toContain(USER_PHRASE);

    // 2. 前缀缓存一致性校验：Turn 2 的前 2 条消息（Turn 0 底座）必须与 Turn 1 逐字节完全相等
    expect(capturedRequests[2].messages.slice(0, 2)).toEqual(
      capturedRequests[1].messages.slice(0, 2),
    );

    // 3. 轨迹与 cached_tokens 记录校验
    expect(result.trace.stage2_turns.length).toBe(2);
    expect(result.trace.stage2_turns[1].usage.cached).toBe(580);
    expect(result.scene?.narrative_markdown).toContain('林薇撕掉了一页残账');
    expect(committedEvents).toEqual([result.revision.rev_id]);

    // 4. 世界书投影防剧透校验：不得泄密 secret 暗线或 reflection
    const wb = projectWorldbookEntries(result.revision);
    const allWbText = wb.map((e) => e.content).join('\n');
    expect(allWbText).not.toContain('TOP_SECRET');
    expect(allWbText).not.toContain('往后不能再轻信任何外人');
    expect(wb.some((e) => e.role === 'trace' && e.keys.includes('医馆后院'))).toBe(true);

    // 5. 导演预留只读 API 可正常查询
    const readApi = createWorldReadAPI(repo);
    const npcs = await readApi.getActiveEntities('chat_main', 'npc');
    expect(npcs.map((n) => n.name).sort()).toEqual(['林薇', '沈言']);
    const memRes = await readApi.searchMemories('chat_main', { query: '轻信' });
    expect(memRes.hits.some((h) => h.memory.kind === 'reflection')).toBe(true);
  });

  it('Stage 2 撞到 max_turns 时强制 tool_choice=none 收官且不丢 Stage 1 结果', async () => {
    const repo = new MemoryWorldRepository();
    let call = 0;
    const seenToolChoices: Array<string | undefined> = [];

    const engine = new WorldEngine({
      repo,
      llm: async (req) => {
        seenToolChoices.push(req.tool_choice);
        call++;
        if (call === 1) {
          return {
            content: JSON.stringify({
              story_time: '第1天',
              new_entities: [{ name: '林薇', kind: 'npc', identity_anchor: '女医' }],
              presence_map: [],
            }),
            tool_calls: [],
            usage: { prompt: 100, completion: 50, cached: 0 },
          };
        }
        if (call === 2) {
          return {
            content: '',
            tool_calls: [
              { id: 't1', type: 'function', function: { name: 'query_memory', arguments: '{"query":"x"}' } },
            ],
            usage: { prompt: 100, completion: 20, cached: 0 },
          };
        }
        return {
          content: JSON.stringify({
            narrative_note: '最后一轮强制收官',
            focal_highlights: ['强制收官成功'],
          }),
          tool_calls: [],
          usage: { prompt: 120, completion: 30, cached: 90 },
        };
      },
    });

    const chat = await engine.ensureChat('c_cap');
    chat.switches.max_turns = 2;
    await repo.saveChat(chat);

    const res = await engine.runRound({
      chatId: 'c_cap',
      floor: 1,
      swipeId: 0,
      latestReply: '正文',
    });

    expect(seenToolChoices[1]).toBe('auto');
    expect(seenToolChoices[2]).toBe('none');
    expect(res.revision.stage2_status).toBe('ok');
    expect(res.trace.stage2_turns[1].kind).toBe('final_forced');
  });

  it('extractTokenUsage 兼容多厂商缓存字段，Claude 多轮注入 cache_control 断点', () => {
    expect(
      extractTokenUsage({
        prompt_tokens: 1000,
        completion_tokens: 100,
        prompt_tokens_details: { cache_read_input_tokens: 800 },
      }).cached,
    ).toBe(800);
    expect(extractTokenUsage({ input_tokens: 500, cache_read_tokens: 420 }).cached).toBe(420);
    expect(extractTokenUsage({ promptTokenCount: 900, cachedContentTokenCount: 700 }).cached).toBe(700);

    const msgs = [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: 'turn0' },
      { role: 'assistant' as const, content: 'ok' },
    ];
    const claudeMsgs = formatMessagesForModel('claude-sonnet-4-5', msgs);
    expect(Array.isArray(claudeMsgs[0].content)).toBe(true);
    expect(Array.isArray(claudeMsgs[1].content)).toBe(true);
    expect(claudeMsgs[2].content).toBe('ok');

    const deepseekMsgs = formatMessagesForModel('deepseek-chat', msgs);
    expect(deepseekMsgs[0].content).toBe('sys');
  });

  it('shouldAutoRun 屏蔽开场白、重复楼层与非最新楼层，放行新楼层/新 swipe/编辑', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({
      repo,
      llm: async () => ({
        content: JSON.stringify({ story_time: '第1天', new_entities: [], presence_map: [] }),
        tool_calls: [],
        usage: { prompt: 10, completion: 10, cached: 0 },
      }),
    });
    const chatId = 'c_guard';
    const longText = '这是一段足够长的正文回复内容，用于验证幂等守卫是否正常工作。';

    // 0 楼开场白拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 0, swipeId: 0, text: longText })).ok).toBe(false);
    // 过短文本拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: '太短' })).ok).toBe(false);
    // 正常新楼层放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText })).ok).toBe(true);

    // 跑完第 2 楼 swipe 0 后：同楼同 swipe 同文本拒绝重复推演
    await engine.runRound({ chatId, floor: 2, swipeId: 0, latestReply: longText });
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText })).ok).toBe(false);

    // 同楼层重 roll（swipe 1）放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 1, text: longText })).ok).toBe(true);
    // 同楼层文本被编辑（哈希变化）放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: `${longText}补充` })).ok).toBe(true);
    // 旧楼层（1 < head.floor 2）拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 1, swipeId: 0, text: longText })).ok).toBe(false);
    // 更高新楼层放行
    expect((await engine.shouldAutoRun({ chatId, floor: 4, swipeId: 0, text: longText })).ok).toBe(true);
  });
});
