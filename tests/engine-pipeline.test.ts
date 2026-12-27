import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import { WorldEngine, stripReplyTags } from '@/engine/pipeline';
import { projectWorldbookEntries, renderMemoryPrompt } from '@/projection/worldbook';
import { createWorldReadAPI } from '@/director-bridge/api';
import {
  createOpenAiCaller,
  extractTokenUsage,
  fetchModelList,
  formatMessagesForModel,
  type LlmRequest,
  type LlmResponse,
} from '@/engine/llm-client';
import { buildStage2Tools } from '@/engine/prompts';
import { applyWorldInjection, syncWorldbookEntries } from '@/host/st-host';
import { GlobalSettingsSchema, createEmptySnapshot } from '@/storage/schema';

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

      // Call 2: Stage 2 Turn 1 -> 先查记忆（模拟模型返回 reasoning_content，验证不会破坏性地塞回历史）
      if (callCount === 2) {
        return {
          content: '',
          reasoning_content: '内部思考：先查一下旧案相关的历史记录',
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

      // Call 3: Stage 2 Turn 2 -> 提交 world delta（含心声、暗线与反思）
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

    // 2. 前缀缓存一致性校验：Turn 2 的前 2 条消息（Turn 0 底座）必须与 Turn 1 逐字节完全相等，
    //    且默认模型不把 reasoning_content 回传塞进历史消息（防止打断/归零多轮缓存），空正文遵循 OpenAI 规范填 null
    expect(capturedRequests[2].messages.slice(0, 2)).toEqual(
      capturedRequests[1].messages.slice(0, 2),
    );
    const turn2Assistant = capturedRequests[2].messages[2];
    expect(turn2Assistant.role).toBe('assistant');
    expect(turn2Assistant.content).toBeNull();
    expect(turn2Assistant.reasoning_content).toBeUndefined();
    expect(capturedRequests[0].cacheKey).toBe(capturedRequests[1].cacheKey);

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
      modelName: 'deepseek-reasoner',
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
    expect(seenToolChoices[2]).toBe('auto');
    expect(res.revision.stage2_status).toBe('ok');
    expect(res.trace.stage2_turns[1].kind).toBe('final_forced');
  });

  it('extractTokenUsage 兼容多厂商缓存字段，Claude 多轮注入 cache_control 断点', async () => {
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
    // 多跳无尾部 user 消息时，为最后一条非空 assistant 消息附加尾部缓存断点以保持增量缓存命中
    expect(Array.isArray(claudeMsgs[2].content)).toBe(true);

    const deepseekMsgs = formatMessagesForModel('deepseek-chat', msgs);
    expect(deepseekMsgs[0].content).toBe('sys');

    // createOpenAiCaller：cacheKey 仅发无侵入 x-session-id 请求头，不污染 body 的 prompt_cache_key/user
    let sentBody: Record<string, unknown> = {};
    let sentHeaders: Record<string, string> = {};
    const caller = createOpenAiCaller(
      { baseUrl: 'https://example.com/v1', apiKey: 'sk-test', model: 'intl-deepseek-v4.1-flash' },
      async (_input, init) => {
        sentBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        sentHeaders = (init?.headers ?? {}) as Record<string, string>;
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
            usage: { prompt_tokens: 100, completion_tokens: 10, prompt_cache_hit_tokens: 80 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    );
    const callRes = await caller({
      messages: [{ role: 'user', content: 'hi' }],
      cacheKey: 'ew:chat1',
    });
    expect(callRes.usage.cached).toBe(80);
    expect(sentHeaders['x-session-id']).toBe('ew:chat1');
    expect(sentBody.prompt_cache_key).toBeUndefined();
    expect(sentBody.user).toBeUndefined();
  });

  it('shouldAutoRun 屏蔽开场白、过滤标签后的字数闸、每 N 条频率闸、重复楼层与非最新楼层', async () => {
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
    const longText =
      '这是一段足够长的正文回复内容，用于验证幂等守卫在默认一百字最小字数闸下的真实行为表现，确保不会被短文本误判，也能在剥离思考块与附言标签之后准确衡量有效正文的字数长度，让自动推演逻辑稳定可靠。再多补充一段文字以确保总长度稳稳超过一百字阈值，测试覆盖完整无误。';

    expect(stripReplyTags('<think>很多废话</think>正文<aftertalk>附言</aftertalk>', ['think', 'aftertalk'])).toBe('正文');

    // 0 楼开场白拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 0, swipeId: 0, text: longText })).ok).toBe(false);
    // 过短文本 / 剥离思考标签后过短拒绝
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: '太短' })).ok).toBe(false);
    expect(
      (
        await engine.shouldAutoRun({
          chatId,
          floor: 2,
          swipeId: 0,
          text: `<think>${longText}</think>只有几个字`,
        })
      ).ok,
    ).toBe(false);
    // 正常新楼层放行
    expect((await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText })).ok).toBe(true);

    // 频率闸：update_every_n = 2
    const meta = await engine.ensureChat(chatId);
    meta.switches.update_every_n = 2;
    await repo.saveChat(meta);
    expect(
      (await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText, unprocessedAiCount: 1 })).ok,
    ).toBe(false);
    expect(
      (await engine.shouldAutoRun({ chatId, floor: 2, swipeId: 0, text: longText, unprocessedAiCount: 2 })).ok,
    ).toBe(true);
    meta.switches.update_every_n = 1;
    await repo.saveChat(meta);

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

  it('buildStage2Tools 为 commit_world_delta 全部 6 个核心子数组提供完整 properties schema（不再下发 place_traces）', () => {
    const tools = buildStage2Tools();
    const commit = tools.find((t) => t.function.name === 'commit_world_delta')!;
    const props = commit.function.parameters.properties as Record<
      string,
      { items?: { type?: string; properties?: Record<string, unknown> } }
    >;
    const requiredArrays = [
      'entity_updates',
      'thread_ops',
      'metric_ops',
      'rumor_ops',
      'disclosure_ops',
      'memory_appends',
    ];
    for (const key of requiredArrays) {
      expect(props[key]?.items?.type).toBe('object');
      expect(Object.keys(props[key]?.items?.properties ?? {}).length).toBeGreaterThan(0);
    }
    expect(props.place_traces).toBeUndefined();
  });

  it('syncWorldbookEntries 传 current 并在未绑定聊天世界书时自动调用 getOrCreateChatWorldbook', async () => {
    const calls: string[] = [];
    const replaced: Array<{ name: string; entries: Array<Record<string, unknown>> }> = [];
    const prev = (globalThis as Record<string, unknown>).TavernHelper;
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: (chatName: string) => {
        calls.push(`getChatWorldbookName:${chatName}`);
        return null;
      },
      getOrCreateChatWorldbook: async (chatName: string) => {
        calls.push(`getOrCreateChatWorldbook:${chatName}`);
        return 'chat_wb_auto';
      },
      getWorldbook: async () => [{ name: '保留条目', extra: {} }],
      replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
        replaced.push({ name, entries });
      },
    };
    try {
      const ok = await syncWorldbookEntries([
        {
          id: 'overview',
          comment: '【彼方世界】世界与众人概览',
          keys: [],
          constant: true,
          content: '测试内容',
          role: 'overview',
        },
      ]);
      expect(ok).toBe(true);
      expect(calls).toEqual(['getChatWorldbookName:current', 'getOrCreateChatWorldbook:current']);
      expect(replaced).toHaveLength(1);
      expect(replaced[0].name).toBe('chat_wb_auto');
      expect(replaced[0].entries).toHaveLength(2);
    } finally {
      (globalThis as Record<string, unknown>).TavernHelper = prev;
    }
  });

  it('projectWorldbookEntries 传闻 channels 支持按地区名或 location_detail 匹配', () => {
    const snap = createEmptySnapshot();
    snap.entities.push({
      entity_id: 'reg_hs',
      kind: 'region',
      name: '罗伯特·E·李公立高中',
      aliases: [],
      identity_anchor: '',
      locked_fields: [],
      status: 'active',
      last_mentioned_floor: 2,
      last_mentioned_day: 17777,
      state: {
        location_region_id: null,
        location_detail: '罗伯特·E·李公立高中 / 二楼英语教室',
        doing: '',
        mood_state: '',
        next_intent: '',
        core_stagnant_rounds: 0,
        changed_fields: [],
      },
    });
    snap.rumors.push({
      rumor_id: 'r_room',
      status: 'ripe',
      core_fact: '点名规则',
      mutated_text: '哈里斯不按字母顺序点名',
      channels: ['二楼英语教室'],
      earliest_reveal_day: 17777,
      ttl_days: 7,
      visibility: 'public',
    });
    const wb = projectWorldbookEntries({
      rev_id: 'rev_1',
      chat_id: 'c1',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '2018-09-03 08:23',
      story_day: 17777,
      story_order: 2,
      floor_content_hash: 'abc',
      player_region_id: 'reg_hs',
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 0,
      snapshot: snap,
    });
    expect(wb[0].content).toContain('哈里斯不按字母顺序点名');
  });

  it('createOpenAiCaller 提取 reasoning_content 且 Stage 2 多轮原样透传', async () => {
    const caller = createOpenAiCaller(
      { baseUrl: 'https://example.com/v1', apiKey: 'k', model: 'deepseek-v4.1-flash' },
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: '',
                  reasoning_content: '先查一下旧账再提交',
                  tool_calls: [
                    { id: 'c1', type: 'function', function: { name: 'query_memory', arguments: '{}' } },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 100, completion_tokens: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    const resp = await caller({ messages: [{ role: 'user', content: 'hi' }] });
    expect(resp.reasoning_content).toBe('先查一下旧账再提交');

    const repo = new MemoryWorldRepository();
    const seenMessages: LlmRequest['messages'][] = [];
    let turn = 0;
    const engine = new WorldEngine({
      repo,
      modelName: 'deepseek-reasoner',
      llm: async (req) => {
        seenMessages.push(structuredClone(req.messages));
        turn++;
        if (turn === 1) {
          return {
            content: JSON.stringify({
              story_time: '第1天',
              new_entities: [{ name: '林薇', kind: 'npc', identity_anchor: '医女' }],
              presence_map: [],
            }),
            tool_calls: [],
            usage: { prompt: 10, completion: 10, cached: 0 },
          };
        }
        if (turn === 2) {
          return {
            content: '',
            reasoning_content: '推理轨迹_KEEP_ME',
            tool_calls: [
              { id: 'tc_r', type: 'function', function: { name: 'query_memory', arguments: '{"query":"x"}' } },
            ],
            usage: { prompt: 50, completion: 10, cached: 0 },
          };
        }
        return {
          content: '',
          tool_calls: [
            {
              id: 'tc_c',
              type: 'function',
              function: { name: 'commit_world_delta', arguments: '{"narrative_note":"完成"}' },
            },
          ],
          usage: { prompt: 60, completion: 10, cached: 0 },
        };
      },
    });
    await engine.runRound({ chatId: 'c_reason', floor: 1, swipeId: 0, latestReply: '正文' });
    const turn2Assistant = seenMessages[2].find((m) => m.role === 'assistant');
    expect(turn2Assistant?.reasoning_content).toBe('推理轨迹_KEEP_ME');
    expect(turn2Assistant?.content).toBeNull();
  });

  it('switchSwipe 未命中回退父节点、删楼回退至 null 清世界书、checkout/gc/clear/trace 预览', async () => {
    const repo = new MemoryWorldRepository();
    const committed: Array<string | null> = [];
    const engine = new WorldEngine({
      repo,
      modelName: 'test-model',
      onWorldCommitted: (rev) => {
        committed.push(rev?.rev_id ?? null);
      },
      llm: async () => ({
        content: JSON.stringify({
          story_time: '第1天',
          new_entities: [],
          presence_map: [],
        }),
        tool_calls: [],
        usage: { prompt: 12, completion: 8, cached: 0 },
      }),
    });

    const r2 = await engine.runRound({ chatId: 'c_sw', floor: 2, swipeId: 0, latestReply: '第2楼原文' });
    const r4 = await engine.runRound({ chatId: 'c_sw', floor: 4, swipeId: 0, latestReply: '第4楼原文' });
    expect(r4.trace.model).toBe('test-model');
    expect(r4.trace.swipe_id).toBe(0);
    expect(r4.trace.stage1_preview?.request).toContain('第4楼原文');
    expect(r4.trace.stage1_preview?.response).toContain('第1天');

    // 切到第 4 楼未推演的新 swipe 1 -> 自动回退到第 2 楼祖先
    const missRes = await engine.switchSwipe('c_sw', 4, 1);
    expect(missRes.matched).toBe(false);
    expect(missRes.revision?.rev_id).toBe(r2.revision.rev_id);

    // 切回第 4 楼旧 swipe 0 -> 精准命中
    const hitRes = await engine.switchSwipe('c_sw', 4, 0);
    expect(hitRes.matched).toBe(true);
    expect(hitRes.revision?.rev_id).toBe(r4.revision.rev_id);

    // checkout 到 r2 后 GC 清理 r4
    await engine.checkoutRevision('c_sw', r2.revision.rev_id);
    const gc = await engine.gcChatOrphans('c_sw');
    expect(gc.deletedRevisions).toBe(1);

    // 删楼至 0 -> 回退为 null 并通知清空世界书
    const afterDel = await engine.rollbackFloorDelete('c_sw', 0);
    expect(afterDel).toBeNull();
    expect(committed[committed.length - 1]).toBeNull();

    // clearChatData 重置并记录清空锚点
    await engine.clearChatData('c_sw', 2);
    expect((await repo.getChat('c_sw'))?.cleared_after_floor).toBe(2);
  });

  it('fetchModelList 解析模型列表；syncWorldbookEntries 支持 chat/char_primary/off 三目标；GlobalSettings 默认值完整', async () => {
    const models = await fetchModelList(
      { baseUrl: 'https://example.com/v1/chat/completions', apiKey: 'sk-1' },
      async () =>
        new Response(
          JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    expect(models).toEqual(['model-a', 'model-b']);

    const defaults = GlobalSettingsSchema.parse({});
    expect(defaults.worldbook_target).toBe('memory');
    expect(defaults.presets).toEqual({});

    // renderMemoryPrompt：蓝灯常驻 + 绿灯按关键词命中
    const rendered = renderMemoryPrompt(
      [
        { id: 'ov', comment: '【彼方世界】概览', keys: [], constant: true, content: '世界概览', role: 'overview' },
        { id: 'd1', comment: '【彼方世界】玛丽亚', keys: ['玛丽亚'], constant: false, content: '玛丽亚近况', role: 'detail' },
        { id: 'd2', comment: '【彼方世界】哈里斯', keys: ['哈里斯'], constant: false, content: '哈里斯近况', role: 'detail' },
      ],
      '走廊里又遇到了玛丽亚。',
    );
    expect(rendered).toContain('世界概览');
    expect(rendered).toContain('玛丽亚近况');
    expect(rendered).not.toContain('哈里斯近况');

    const prevTh = (globalThis as Record<string, unknown>).TavernHelper;
    const prevSt = (globalThis as Record<string, unknown>).SillyTavern;
    const calledBooks: string[] = [];
    const promptCalls: Array<{ key: string; value: string }> = [];
    const bookStore: Record<string, Array<Record<string, unknown>>> = {
      card_A_wb: [{ name: '原设定A', extra: {} }],
      card_B_wb: [{ name: '原设定B', extra: {} }],
    };
    let activePrimary = 'card_A_wb';
    let created = false;
    (globalThis as Record<string, unknown>).SillyTavern = {
      getContext: () => ({
        setExtensionPrompt: (key: string, value: string) => {
          promptCalls.push({ key, value });
        },
      }),
    };
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: () => null,
      getOrCreateChatWorldbook: async () => {
        created = true;
        return 'should_not_create';
      },
      getCharWorldbookNames: () => ({ primary: activePrimary, additional: [] }),
      getWorldbook: async (name: string) => {
        calledBooks.push(`get:${name}`);
        return bookStore[name] ?? [];
      },
      replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
        calledBooks.push(`set:${name}`);
        bookStore[name] = entries;
      },
    };
    try {
      const sample = [{ id: 'ov', comment: '【彼方世界】概览', keys: [], constant: true, content: 'x', role: 'overview' as const }];

      // memory 模式：写内存提示词，不碰世界书
      expect(await applyWorldInjection(sample, 'memory', '')).toBe(true);
      expect(promptCalls[promptCalls.length - 1].value).toContain('x');
      expect(calledBooks).toEqual([]);

      // off 模式：清空内存提示词，不碰世界书
      expect(await applyWorldInjection([], 'off', '')).toBe(false);
      expect(promptCalls[promptCalls.length - 1].value).toBe('');
      expect(await syncWorldbookEntries([], 'off')).toBe(false);

      // chat 模式空条目：既不新建空白聊天世界书，也不误碰角色卡主世界书
      expect(await syncWorldbookEntries([], 'chat')).toBe(false);
      expect(created).toBe(false);
      expect(calledBooks).toEqual([]);

      // char_primary 模式：清空内存提示词，写入卡A主世界书
      expect(await applyWorldInjection(sample, 'char_primary', '')).toBe(true);
      expect(promptCalls[promptCalls.length - 1].value).toBe('');
      expect(bookStore.card_A_wb).toHaveLength(2);

      // 切到卡B主世界书：应自动清掉卡A主世界书里带标记的旧条目
      activePrimary = 'card_B_wb';
      expect(await syncWorldbookEntries(sample, 'char_primary')).toBe(true);
      expect(bookStore.card_A_wb).toEqual([{ name: '原设定A', extra: {} }]);
      expect(bookStore.card_B_wb).toHaveLength(2);

      // 再从 char_primary 切回 memory：应自动清掉卡B主世界书里的残留条目，避免双重注入
      expect(await applyWorldInjection(sample, 'memory', '')).toBe(true);
      expect(bookStore.card_B_wb).toEqual([{ name: '原设定B', extra: {} }]);
    } finally {
      (globalThis as Record<string, unknown>).TavernHelper = prevTh;
      (globalThis as Record<string, unknown>).SillyTavern = prevSt;
    }
  });

  it('全局关闭清扫世界书：仅含本扩展条目的聊天世界书整本删除并解绑，含他方条目或角色主书仅删本扩展条目', async () => {
    const prevTh = (globalThis as Record<string, unknown>).TavernHelper;
    const prevSt = (globalThis as Record<string, unknown>).SillyTavern;
    const promptValues: string[] = [];
    const deletedBooks: string[] = [];
    const reboundChatBooks: string[] = [];
    let currentChatBook: string | null = 'chat_only_ew';
    const bookStore: Record<string, Array<Record<string, unknown>>> = {
      chat_only_ew: [
        { name: '【彼方世界】世界与众人概览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
      ],
      chat_mixed: [
        { name: '【彼方世界】世界与众人概览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
        { name: '用户自定义设定', extra: {} },
      ],
      char_primary_only_ew: [
        { name: '【彼方世界】世界与众人概览', extra: { elsewhere_world_entry: true, specId: 'overview' } },
      ],
    };

    (globalThis as Record<string, unknown>).SillyTavern = {
      getContext: () => ({
        setExtensionPrompt: (_k: string, value: string) => {
          promptValues.push(value);
        },
      }),
    };
    (globalThis as Record<string, unknown>).TavernHelper = {
      getChatWorldbookName: () => currentChatBook,
      getCharWorldbookNames: () => ({ primary: 'char_primary_only_ew', additional: [] }),
      getGlobalWorldbookNames: () => [],
      rebindChatWorldbook: async (_chat: string, name: string) => {
        reboundChatBooks.push(name);
        currentChatBook = name || null;
      },
      deleteWorldbook: async (name: string) => {
        deletedBooks.push(name);
        delete bookStore[name];
        return true;
      },
      getWorldbook: async (name: string) => bookStore[name] ?? [],
      replaceWorldbook: async (name: string, entries: Array<Record<string, unknown>>) => {
        bookStore[name] = entries;
      },
    };
    try {
      // 场景 1：聊天世界书只有本扩展条目 -> 解绑并整本删除；同时角色主书即使清空也绝不整本删除
      await applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      });
      expect(promptValues[promptValues.length - 1]).toBe('');
      expect(reboundChatBooks).toEqual(['']);
      expect(deletedBooks).toEqual(['chat_only_ew']);
      expect(bookStore.chat_only_ew).toBeUndefined();
      expect(bookStore.char_primary_only_ew).toEqual([]);

      // 场景 2：聊天世界书还装着用户或别的插件条目 -> 仅删本扩展条目，整本书与他方条目完好保留
      currentChatBook = 'chat_mixed';
      await applyWorldInjection([], 'off', '', {
        sweepStaleBooks: true,
        deleteEmptyChatBook: true,
      });
      expect(deletedBooks).toEqual(['chat_only_ew']);
      expect(bookStore.chat_mixed).toEqual([{ name: '用户自定义设定', extra: {} }]);
    } finally {
      (globalThis as Record<string, unknown>).TavernHelper = prevTh;
      (globalThis as Record<string, unknown>).SillyTavern = prevSt;
    }
  });
});
