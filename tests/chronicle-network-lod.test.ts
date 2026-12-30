import { describe, expect, it } from 'vitest';
import { MemoryWorldRepository } from '@/storage/repository';
import {
  BootstrapBatchOutputSchema,
  RelationEdgeSchema,
  RevisionSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  hashText,
  type EntityRecord,
  type MemoryRecord,
  type Revision,
} from '@/storage/schema';
import {
  applyStage1Output,
  applyWorldDelta,
  classifySimulationLod,
} from '@/rules/world-rules';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { WorldEngine } from '@/engine/pipeline';
import { buildStage1Messages, buildStage2Tools, buildStage2Turn0Messages } from '@/engine/prompts';
import { projectWorldbookEntries } from '@/projection/worldbook';

function mkNpc(
  id: string,
  name: string,
  opts?: { floor?: number; simTier?: EntityRecord['sim_tier']; status?: EntityRecord['status'] },
): EntityRecord {
  return {
    entity_id: id,
    kind: 'npc',
    name,
    aliases: [],
    identity_anchor: `${name}身份`,
    locked_fields: [],
    status: opts?.status ?? 'active',
    ...(opts?.simTier ? { sim_tier: opts.simTier } : {}),
    last_mentioned_floor: opts?.floor ?? 0,
    last_mentioned_day: 1,
    state: {
      location_region_id: null,
      location_detail: '',
      doing: '',
      mood_state: '',
      next_intent: '',
      core_stagnant_rounds: 0,
      changed_fields: [],
    },
  };
}

function mkChronicle(chatId: string, revId: string, order: number, summary: string, extra?: Partial<MemoryRecord>): MemoryRecord {
  return {
    memory_id: `chr_${order}`,
    chat_id: chatId,
    kind: 'chronicle',
    owner_ids: [],
    entity_ids: [],
    focal_entity_ids: [],
    concepts: [],
    open_hooks: [],
    location: '校园',
    summary,
    propagation_path: [],
    source_type: 'witnessed',
    source_detail: `第 ${order} 楼正面剧情纪要`,
    salience: 'normal',
    pinned: false,
    locked: false,
    reveal_order: order,
    created_rev_id: revId,
    invalidated_rev_ids: [],
    content_hash: hashText(summary),
    story_time: `第${order}天`,
    story_day: order,
    created_at: order,
    ...extra,
  };
}

describe('新人物的动机和署名对白', () => {
  const chat = createDefaultChatMeta('c_script');
  const ctx = { chatId: chat.chat_id, revId: 'r1', floor: 1, storyTime: '上午', storyDay: 1, storyOrder: 1, stanceEnabled: false };

  it('一次交涉保留双方条件、反问和答复，原话进入详情及铭刻，不把整段授予在场人', async () => {
    const repo = new MemoryWorldRepository();
    const lines = [
      { speaker_name: 'PLAYER', text: '我交押金，但要先验货。' },
      { speaker_name: '柳掌柜', text: '要是货对不上呢？' },
      { speaker_name: 'PLAYER', text: '退押金。运费我出。' },
    ];
    const engine = new WorldEngine({ repo, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({
        new_entities: [{ name: '柳青', kind: 'npc', aliases: ['柳掌柜'] }],
        presence_map: [{ name: '柳青', mode: 'on_scene' }],
        chronicle_entry: {
          summary: '两人谈妥验货与退款条件', detail: '柳青听完条件，收下押金。',
          key_dialogue: [...lines, null, { speaker_name: '柳青', text: '只在旧楼出现的台词' }, { text: '不明' }],
        },
      }),
    }) });
    const { revision } = await engine.runRound({
      chatId: chat.chat_id, floor: 1, swipeId: 0, playerName: '秦川', userInput: lines[0].text,
      latestReply: '柳掌柜问：“要是货对不上呢？”秦川回答：“退押金。运费我出。”',
      recentContext: '只在旧楼出现的台词',
    });
    const recalled = await engine.prepareMainAiContext(chat.chat_id, '退押金', { skipRecentChronicles: 0 });
    const [m] = recalled.recalledMemories;
    const dialogue = '秦川：我交押金，但要先验货。\n柳青：要是货对不上呢？\n秦川：退押金。运费我出。';
    expect(m.key_dialogue).toBe(dialogue);
    expect(m.owner_ids).toEqual([]);
    expect(m.entity_ids).toContain('PLAYER');
    expect(m.content_hash).toBe(hashText(`${m.summary}|${m.full_text}|${dialogue}`));
    const entries = projectWorldbookEntries(revision, recalled);
    expect(entries.find(e => e.role === 'memory')?.content).toContain(dialogue);
    expect(entries.find(e => e.role === 'chronicle_index')?.content).not.toContain('运费我出');
    const pinned = projectWorldbookEntries(revision, { pinnedMemories: [{ ...m, pinned: true }] });
    expect(pinned.find(e => e.id === 'pinned_memories')?.content).toContain(dialogue);
  });

  it('同一人被旁白隔开的原话按原文分段署名，省略数按模型提交的条数计算', async () => {
    const repo = new MemoryWorldRepository();
    const engine = new WorldEngine({ repo, llm: async () => ({
      usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
      content: JSON.stringify({
        new_entities: [{ name: '柳青', kind: 'npc', aliases: ['柳掌柜'] }],
        presence_map: [{ name: '柳青', mode: 'on_scene' }],
        chronicle_entry: { summary: '双方定下交货顺序', key_dialogue: [
          { speaker_name: 'PLAYER', text: '先看样品。验完再付。' },
          { speaker_name: '柳掌柜', text: '可以。箱子你开。钥匙给你。' },
          { speaker_name: '柳青', text: '尾款全免。' },
          { speaker_name: 'PLAYER', text: '成交。' },
        ] },
      }),
    }) });
    const { revision } = await engine.runRound({
      chatId: chat.chat_id, floor: 2, swipeId: 0, playerName: '秦川',
      userInput: '“先看样品。”我指了指货单，“验完再付。”',
      latestReply: '柳掌柜点头：“可以。”她弯下腰，抬起木箱，“箱子你开。”她又说，“钥匙给你。”秦川说：“成交。”',
      recentContext: '尾款全免。',
    });
    const recall = await engine.prepareMainAiContext(chat.chat_id, '交货顺序', { skipRecentChronicles: 0 });
    const m = recall.recalledMemories.find(m => m.kind === 'chronicle')!;
    const expected = '秦川：先看样品。\n秦川：验完再付。\n柳青：可以。\n柳青：箱子你开。\n柳青：钥匙给你。\n秦川：成交。';
    expect(m.key_dialogue).toBe(expected);
    expect(m.owner_ids).toEqual([]);
    expect(m.entity_ids).toEqual(expect.arrayContaining(['PLAYER', revision.snapshot.entities[0].entity_id]));
    expect(projectWorldbookEntries(revision, recall).find(e => e.role === 'memory')?.content).toContain(expected);
    expect((await repo.listRunTraces(chat.chat_id))[0].notes).toContain('未能核对原文或说话人，略过 1 句对白');
  });

  it('不跨发言人、楼层或段落拼接，不跳过引文、不截取半句、不接受改写', () => {
    const snapshot = createEmptySnapshot();
    const npc = mkNpc('npc_a', '柳青');
    npc.aliases = ['柳掌柜'];
    snapshot.entities.push(npc);
    const record = (text: string, ...dialogueSources: string[]) => applyStage1Output(snapshot,
      Stage1OutputSchema.parse({ chronicle_entry: { summary: '验货', key_dialogue: [{ speaker_name: 'PLAYER', text }] } }),
      { ...ctx, playerName: '秦川', dialogueSources },
    ).memories.find(m => m.kind === 'chronicle')?.key_dialogue;
    const exact = '先验货。再付款。';
    for (const sources of [
      ['“先验货。”柳掌柜笑着说，“再付款。”'],
      ['“先验货。”另一人说：“再付款。”'],
      ['“先验货。”他停下来，', '“再付款。”'],
      ['“先验货。”\n【第 4 楼 · AI 正文】\n“再付款。”'],
      ['“先验货。”他接着说，“等一等。”他补充，“再付款。”'],
      ['“说好了先验货。”他指着单子，“再付款。”'],
      ['“先验货。”他指着单子，“再付款。最后发货。”'],
      ['“先验货。”他指着单子，“再收款。”'],
    ]) expect(record(exact, ...sources)).toBeUndefined();
    expect(record(exact, '「先验货。」我摊开单子，「再付款。」')).toBe('秦川：先验货。\n秦川：再付款。');
    expect(record(exact, '“先验货。”他交代完毕。另一个人接着说，“再付款。”')).toBeUndefined();
    expect(record(exact, '“先验货。”他指着单子，「再付款。」')).toBeUndefined();
    expect(record(exact, '“先验货。”他指着单子，“再付款！”')).toBeUndefined();
    expect(record('Wait,please.', '"Wait," I said, "please."')).toBe('秦川：Wait,\n秦川：please.');
  });

  it('旧档能续补身份、说话方式和长期目标，重复证据只记一次，保护手动锁定项和原快照', () => {
    const base = createEmptySnapshot();
    const npc = mkNpc('npc_a', '柳青');
    Object.assign(npc, { identity_anchor: '掌柜', speech_habit: '简短', locked_fields: ['core_boundary', 'resources'] });
    base.entities.push(npc);
    const detail = { name: '柳青', identity_anchor: '替商队保管寄售货物', speech_habit: '谈价时先反问对方的底线',
      personality: '涉及赔付就逐项核实条款', current_goal: '凑齐货款赎回店契', resources: '不该写入', core_boundary: '不该写入' };
    const update = Stage1OutputSchema.parse({ on_scene_updates: [detail] });
    const next = applyStage1Output(base, update, ctx).snapshot;
    const again = applyStage1Output(next, update, ctx).snapshot.entities[0];
    expect(again.identity_anchor).toBe('掌柜；替商队保管寄售货物');
    expect(again.speech_habit).toBe('简短；谈价时先反问对方的底线');
    expect(again.state.current_goal).toBe(detail.current_goal);
    expect(again.state.resources).toBeUndefined();
    expect(again.core_boundary).toBeUndefined();
    expect(again.state.changed_fields).toEqual([]);
    expect(npc.identity_anchor).toBe('掌柜');
    expect(npc.state.current_goal).toBeUndefined();
    const duplicate = applyStage1Output(next, Stage1OutputSchema.parse({ new_entities: [detail] }), ctx);
    expect(duplicate.snapshot.entities).toHaveLength(1);
    expect(duplicate.snapshot.entities[0].core_boundary).toBeUndefined();
  });

  it('现场提示点出档案缺口，幕后焦点看得到处事方式和底线，传闻渠道限定为已建档实体', () => {
    const snapshot = createEmptySnapshot();
    const npc = mkNpc('npc_a', '柳青');
    npc.identity_anchor = '';
    npc.personality = '涉及赔付就逐项核实条款';
    npc.core_boundary = '不替人作假账';
    npc.state.secret_scheme = '另藏了一本账簿';
    npc.locked_fields = ['resources'];
    snapshot.entities.push(npc);
    const s1 = buildStage1Messages({ chat, baseSnapshot: snapshot, previousStoryTime: '', previousStoryDay: null,
      latestReply: '柳青又问了两次定金能否退回。', userInput: '' }).map(m => m.content).join('\n');
    expect(s1).toMatch(/"key_dialogue":\s*\[\{.*"speaker_name".*"text"/);
    expect(s1).toContain('被动作或旁白隔开时分条署名');
    expect(s1).not.toContain('一两句原话');
    expect(s1).not.toContain(npc.state.secret_scheme);
    const roster = s1.split('【已活跃实体】')[1].split('\n')[0];
    expect(roster).toContain('identity_anchor');
    expect(roster).toContain('speech_habit');
    expect(roster).toContain('current_goal');
    expect(roster).not.toContain('resources');
    expect(roster).toContain(npc.personality);
    const s2 = buildStage2Turn0Messages({ chat, snapshot, storyTime: '午后', storyDay: 1, storyOrder: 1,
      timeSpanHours: 1, focusNpcIds: [npc.entity_id], hotMemories: [] }).map(m => m.content).join('\n');
    expect(s2).toContain(npc.personality);
    expect(s2).toContain(npc.core_boundary);
    for (const spec of [s1, JSON.stringify(buildStage2Tools())]) expect(spec).toMatch(/channels.{0,120}已建档/);
  });

  it('单字别名不误中普通词，真名和长别名可按关联或出场人物找到旧纪要', () => {
    const snapshot = createEmptySnapshot();
    snapshot.entities.push({ ...mkNpc('npc_a', '青'), aliases: ['安', '柳掌柜'] });
    const old = mkChronicle(chat.chat_id, 'r1', 1, '青曾拒收定金', { entity_ids: ['npc_a'] });
    const focal = mkChronicle(chat.chat_id, 'r2', 2, '青已退回押金', { focal_entity_ids: ['npc_a'] });
    const other = mkChronicle(chat.chat_id, 'r3', 3, '青石桥已修好', { entity_ids: ['npc_b'] });
    const prompt = (latestReply: string, ...priorMemories: MemoryRecord[]) => buildStage1Messages({
      chat, baseSnapshot: snapshot, previousStoryTime: '', previousStoryDay: null, userInput: '', latestReply, priorMemories,
    }).map(m => m.content).join('\n');
    expect(prompt('这里很安全。', old)).not.toContain(old.summary);
    expect(prompt('青来了。', old, other)).toContain(old.summary);
    expect(prompt('柳掌柜来了。', focal)).toContain(focal.summary);
  });

  it('再次遇到旧人时只参考当前分支中相关的公开纪要，不把旧对白当新事实或传话凭据', async () => {
    const repo = new MemoryWorldRepository();
    const requests: string[] = [];
    const engine = new WorldEngine({ repo, llm: async ({ messages }) => {
      requests.push(messages.map(m => m.content).join('\n'));
      return { usage: { prompt: 0, completion: 0, cached: 0 }, tool_calls: [],
        content: JSON.stringify({ presence_map: [{ name: '柳青', mode: 'on_scene' }],
          new_entities: requests.length === 1 ? [{ name: '柳青', kind: 'npc', aliases: ['柳掌柜'] }] : [] }) };
    } });
    const run = (floor: number) => engine.runRound({ chatId: chat.chat_id, floor, swipeId: 0, latestReply: '柳掌柜请人验货。' });
    const { revision } = await run(1);
    const old = mkChronicle(chat.chat_id, revision.rev_id, 1, '柳青上次拒绝先付款', {
      entity_ids: [revision.snapshot.entities[0].entity_id], key_dialogue: '没有署名的旧台词',
    });
    await repo.upsertMemories([old,
      { ...old, memory_id: 'gone', summary: '柳青已撤回的说法', invalidated_rev_ids: [revision.rev_id] },
      { ...old, memory_id: 'hidden', summary: '柳青的秘密', visibility: 'secret' },
      { ...old, memory_id: 'other', summary: '柳青在别的分支', created_rev_id: 'side' },
      { ...old, memory_id: 'future', summary: '柳青尚未揭晓', reveal_order: 100 },
      { ...old, memory_id: 'hearsay', summary: '柳青的传言', source_type: 'rumor' },
    ]);
    await run(2);
    expect(requests[1]).toContain(old.summary);
    expect(requests[1]).not.toContain(old.memory_id);
    expect(requests[1]).not.toMatch(/没有署名的旧台词|柳青已撤回|柳青的秘密|柳青在别的分支|柳青尚未揭晓|柳青的传言/);
  });
});

describe('正面剧情纪要（250 索引）、非对称关系网、知情传播链、LOD 与进度时钟', () => {
  it('正面剧情纪要保留完整原话台词，<=250 全量注入目录，>250 按混合召回精选 250 条再按序排好', async () => {
    const repo = new MemoryWorldRepository();
    const chatId = 'c_chr';
    const engine = new WorldEngine({
      repo,
      llm: async () => ({ content: '{}', tool_calls: [], usage: { prompt: 0, completion: 0, cached: 0 } }),
    });
    await engine.ensureChat(chatId, '测试聊');
    const rev: Revision = {
      rev_id: 'rev_head',
      chat_id: chatId,
      floor: 300,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第300天',
      story_day: 300,
      story_order: 300,
      floor_content_hash: 'h',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 300,
      snapshot: createEmptySnapshot(),
    };
    await repo.saveRevision(rev, true);

    // 1) <=250 条场景：5 条纪要全部进目录，且回溯详情包含原话台词
    const five = [
      mkChronicle(chatId, 'rev_head', 1, '开学英语课被点名', {
        key_dialogue: '“别编故事，我要听真事。”',
        full_text: '哈里斯先生把保温杯重重顿在讲台上。',
      }),
      mkChronicle(chatId, 'rev_head', 2, '午休在食堂偶遇拉拉队长'),
      mkChronicle(chatId, 'rev_head', 3, '放学后在储物柜发现匿名纸条', { open_hooks: ['匿名纸条'] }),
    ];
    await repo.upsertMemories(five);
    const ctxSmall = await engine.prepareMainAiContext(chatId, '匿名纸条 英语课', { indexLimit: 250 });
    expect(ctxSmall.chronicleIndex.map((m) => m.memory_id)).toEqual(['chr_1', 'chr_2', 'chr_3']);

    const entries = projectWorldbookEntries(rev, {
      chronicleIndex: ctxSmall.chronicleIndex,
      recalledMemories: [five[0]],
    });
    const idxEntry = entries.find((e) => e.role === 'chronicle_index');
    const memEntry = entries.find((e) => e.role === 'memory');
    expect(idxEntry?.content).toContain('开学英语课被点名');
    expect(idxEntry?.content).toContain('储物柜发现匿名纸条');
    expect(memEntry?.content).toContain('重要原话：「“别编故事，我要听真事。”」');

    // 2) >250 条场景：写入 260 条纪要，测试最近 50 条固定保底（chr_211..chr_260）+ 早年高相关精选（chr_50）
    const bulk: MemoryRecord[] = [];
    for (let i = 4; i <= 260; i++) {
      bulk.push(
        mkChronicle(
          chatId,
          'rev_head',
          i,
          i === 50 ? '体育馆地下室查明匿名纸条幕后黑手' : `校园日常记录第 ${i} 段平淡琐事`,
          i === 50 ? { open_hooks: ['匿名纸条'], salience: 'milestone' } : undefined,
        ),
      );
    }
    await repo.upsertMemories(bulk);

    const ctxLarge = await engine.prepareMainAiContext(chatId, '匿名纸条 体育馆地下室', {
      indexLimit: 250,
    });
    expect(ctxLarge.chronicleIndex.length).toBeLessThanOrEqual(250);
    // 早年高相关纪要 chr_50 被召回精选
    expect(ctxLarge.chronicleIndex.some((m) => m.memory_id === 'chr_50')).toBe(true);
    // 最近 50 条（chr_211..chr_260）全部保底在目录中
    expect(ctxLarge.chronicleIndex.some((m) => m.memory_id === 'chr_211')).toBe(true);
    expect(ctxLarge.chronicleIndex.some((m) => m.memory_id === 'chr_260')).toBe(true);
    // 详情回溯跳过最新 1 条（chr_260），固定保底倒数第 2~3 条（chr_258, chr_259）
    expect(ctxLarge.recalledMemories.some((m) => m.memory_id === 'chr_258')).toBe(true);
    expect(ctxLarge.recalledMemories.some((m) => m.memory_id === 'chr_259')).toBe(true);
    // 严格按剧情序升序输出
    for (let i = 1; i < ctxLarge.chronicleIndex.length; i++) {
      expect(ctxLarge.chronicleIndex[i].reveal_order).toBeGreaterThanOrEqual(
        ctxLarge.chronicleIndex[i - 1].reveal_order,
      );
    }
  });

  it('冷启动和后续互动只结算有依据的方向，误填双向也不能替对方欠情或改变信任', () => {
    const a = '艾米', b = '凯特琳';
    const forward = { from_name: a, to_name: b, relation_type: '受助者', summary: '欠队长一次人情', bidirectional: true };
    const boot = mergeBootstrapOutputs([BootstrapBatchOutputSchema.parse({
      npcs: [a, b].map(name => ({ name, appeared_in_opening: true })), initial_relations: [forward],
    })]);
    expect.soft(boot.snapshot.relations).toHaveLength(1);
    const ctx = { chatId: 'c', revId: 'r', floor: 2, storyDay: 1, storyTime: '下午', storyOrder: 2, stanceEnabled: true };
    const snapshot = createEmptySnapshot();
    snapshot.entities = [mkNpc('a', a), mkNpc('b', b)];
    const ops = [
      { ...forward, trust_delta: 8, add_modifier: { label: '替我解围' } },
      { from_name: b, to_name: a, relation_type: '队长', summary: '仍在考察队员', trust_delta: -3 },
    ];
    const result = applyStage1Output(snapshot, Stage1OutputSchema.parse({ social_relation_ops: ops }), ctx).snapshot;
    expect(result.relations).toMatchObject([
      { from_id: 'a', to_id: 'b', trust_value: 58, modifiers: [{ label: '替我解围' }] },
      { from_id: 'b', to_id: 'a', trust_value: 47, summary: '仍在考察队员', modifiers: [] },
    ]);
  });

  it('暂代名可保留待核验的老师，例行点名的路人初值和空操作不形成关系', () => {
    const name = '科学课男老师';
    const ctx = { chatId: 'c', revId: 'r', floor: 2, storyDay: 1, storyTime: '下午', storyOrder: 2, stanceEnabled: true };
    const start = applyStage1Output(createEmptySnapshot(), Stage1OutputSchema.parse({
      new_entities: [{ name, kind: 'npc', name_provisional: true, identity_anchor: '负责周五核验补交的签字件' }],
      presence_map: [{ name, mode: 'on_scene' }],
      stance_events: [{ entity_name: name, kind: 'init', init_stage: '路人', evidence: '向全班点名' }],
      social_relation_ops: [{ from_name: 'PLAYER', to_name: name, trust_delta: 0 }],
    }), ctx).snapshot;
    expect(start.entities).toMatchObject([{ name, name_provisional: true }]);
    expect(start.relations).toEqual([]);
    const next = applyStage1Output(start, Stage1OutputSchema.parse({
      stance_events: [{ entity_name: name, kind: 'shift', direction: '拉近', strength: '微', evidence: '发现主角主动纠正自己的错分' }],
    }), ctx).snapshot;
    expect(next.relations).toMatchObject([{ from_id: start.entities[0].entity_id, to_id: 'PLAYER', stance_value: 44 }]);
  });

  it('冷启动抽取初始关系网 + 非对称 NPC↔NPC/组织边与具名心结印记 + 人物明细投影', () => {
    const boot = mergeBootstrapOutputs([
      {
        world_baseline_fragment: '美高社团体系',
        regions: [{ name: '李高中', identity_anchor: '公立高中' }],
        factions: [{ name: '逆者拉拉队', identity_anchor: '校园女生派系' }],
        npcs: [
          { name: '凯特琳', identity_anchor: '拉拉队长', appeared_in_opening: true },
          { name: '艾米', identity_anchor: '副队长', appeared_in_opening: true },
        ],
        initial_relations: [
          { from_name: '凯特琳', to_name: '逆者拉拉队', relation_type: '首领', summary: '绝对核心' },
          { from_name: '艾米', to_name: '凯特琳', relation_type: '表面顺从', summary: '暗中嫉妒' },
        ],
        initial_threads: [],
        initial_metrics: [],
        initial_rumors: [],
      },
    ]);

    expect(boot.snapshot.relations).toHaveLength(2);
    const kId = boot.snapshot.entities.find((e) => e.name === '凯特琳')!.entity_id;
    const aId = boot.snapshot.entities.find((e) => e.name === '艾米')!.entity_id;
    // 验证非对称性：有 艾米→凯特琳，但没有 凯特琳→艾米
    expect(boot.snapshot.relations.some((r) => r.from_id === aId && r.to_id === kId)).toBe(true);
    expect(boot.snapshot.relations.some((r) => r.from_id === kId && r.to_id === aId)).toBe(false);

    // Stage 1 写入具名心结印记与正面纪要
    const s1 = Stage1OutputSchema.parse({
      story_time: '第2天',
      player_location: '李高中 / 走廊',
      presence_map: [{ name: '凯特琳', mode: 'on_scene' }, { name: '艾米', mode: 'on_scene' }],
      chronicle_entry: {
        location: '走廊',
        summary: '走廊对峙中主角替凯特琳解了围',
        key_dialogue: '“这次算我欠你的。”',
        focal_names: ['凯特琳'],
      },
      social_relation_ops: [
        {
          from_name: '凯特琳',
          to_name: '主角',
          trust_delta: 8,
          add_modifier: { label: '走廊替我解围', polarity: 'positive', intensity: '中', ttl_days: 30 },
        },
        {
          from_name: '幽灵人物',
          to_name: '凯特琳',
          summary: '应被拦截',
        },
      ],
    });
    const applied = applyStage1Output(boot.snapshot, s1, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });

    const kToPlayer = applied.snapshot.relations.find((r) => r.from_id === kId && r.to_id === 'PLAYER');
    expect(kToPlayer?.modifiers[0]?.label).toBe('走廊替我解围');
    expect(applied.notes.some((n) => n.includes('关系拦截'))).toBe(true);
    expect(applied.memories.some((m) => m.kind === 'chronicle' && m.key_dialogue === '“这次算我欠你的。”')).toBe(
      true,
    );

    // 人物明细投影自动带出人际关系与未解心结印记
    const wb = projectWorldbookEntries({
      rev_id: 'r2',
      chat_id: 'c1',
      floor: 2,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第2天',
      story_day: 2,
      story_order: 2,
      floor_content_hash: 'h2',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 2,
      snapshot: applied.snapshot,
    });
    const kDetail = wb.find((e) => e.id === `detail:${kId}`)?.content ?? '';
    expect(kDetail).toContain('逆者拉拉队(首领)');
    expect(kDetail).toContain('走廊替我解围');
  });

  function relayScene() {
    const snap = createEmptySnapshot();
    const a = mkNpc('npc_a', '林婉');
    const b = mkNpc('npc_b', '周珩');
    const c = mkNpc('npc_c', '陈默');
    snap.entities.push(a, b, c);
    for (const npc of snap.entities) npc.state.location_detail = '药铺后堂';
    const origin = mkChronicle('c1', 'r1', 1, '林婉在储藏室发现了缺页的旧账本', {
      kind: 'episodic', visibility: 'secret', owner_ids: [a.entity_id], entity_ids: [a.entity_id],
    });
    const ctx = {
      chatId: 'c1', revId: 'r2', floor: 2, storyTime: '第2天', storyDay: 2, storyOrder: 2,
      stanceEnabled: true, existingMemories: [origin], factionTurnEnabled: false,
      allowedOffscreenIds: new Set(snap.entities.map((e) => e.entity_id)),
    };
    const relay = { memory_id: origin.memory_id, from_name: a.name, to_name: b.name, medium: '当面' };
    return { snap, a, b, c, origin, ctx, relay };
  }

  it('同地知情人按编号接力传话，走样后继续如实转述也保留完整路径与失真标记', () => {
    const { snap, origin, ctx, relay } = relayScene();
    const d = mkNpc('npc_d', '赵远');
    d.state.location_detail = '药铺后堂';
    snap.entities.push(d);
    ctx.allowedOffscreenIds.add(d.entity_id);
    const delta = WorldDeltaSchema.parse({
      knowledge_propagations: [
        relay,
        {
          memory_id: origin.memory_id,
          from_name: '周珩',
          to_name: '陈默',
          medium: '耳语',
          distorted_summary: '听说有人烧毁了全部账本准备卷款跑路',
        },
        { memory_id: origin.memory_id, from_name: '陈默', to_name: '赵远', medium: '当面' },
      ],
    });
    const res = applyWorldDelta(snap, delta, ctx);
    expect(res.memories.find((m) => m.memory_id === origin.memory_id)).toBeUndefined();
    expect(origin.owner_ids).toEqual(['npc_a']);
    expect(origin.propagation_path).toEqual([]);
    const relayedToB = res.memories.find(
      (m) => !m.is_fallible && m.source_type === 'told' && m.owner_ids.includes('npc_b'),
    );
    expect(relayedToB).toBeDefined();
    expect(relayedToB?.created_rev_id).toBe('r2');
    expect(relayedToB?.propagation_path).toHaveLength(1);

    const distorted = res.memories.find((m) => m.is_fallible && m.source_type === 'told');
    expect(distorted?.owner_ids).toEqual(['npc_c']);
    expect(distorted?.propagation_path).toHaveLength(2);
    expect(distorted?.summary).toContain('烧毁了全部账本');
    expect(res.memories.find((m) => m.owner_ids.includes(d.entity_id))).toMatchObject({
      visibility: 'secret', is_fallible: true, summary: distorted?.summary,
      propagation_path: [
        { from_id: 'npc_a', to_id: 'npc_b', distorted: false },
        { from_id: 'npc_b', to_id: 'npc_c', distorted: true },
        { from_id: 'npc_c', to_id: 'npc_d', distorted: false },
      ],
    });
  });

  it('在场人员不能在幕后收发消息，待登场者与关闭的势力同样隔离', () => {
    const { snap, a, b, c, origin, ctx, relay } = relayScene();
    ctx.allowedOffscreenIds.delete(b.entity_id);
    c.status = 'unintroduced';
    const faction = { ...mkNpc('guild', '商会'), kind: 'faction' as const };
    faction.state.location_detail = a.state.location_detail;
    snap.entities.push(faction);
    for (const excluded of [b, c, faction]) {
      for (const [from, to] of [[a, excluded], [excluded, a]]) {
        origin.owner_ids = [from.entity_id];
        const delta = WorldDeltaSchema.parse({
          knowledge_propagations: [{ ...relay, from_name: from.name, to_name: to.name }],
        });
        expect(applyWorldDelta(snap, delta, ctx).memories, from.name + '→' + to.name).toEqual([]);
      }
    }
  });

  it.each([
    { reason: '位置未知', place: '' },
    { reason: '同一区域不同地点', place: '渡口', region: 'town' },
    { reason: '本轮临时建立关系', place: '码头', social_relation_ops: [{ from_name: '林婉', to_name: '周珩', relation_type: '同门' }] },
    { reason: '本轮临时搬到一处', place: '书房', entity_updates: [{ name: '周珩', location_detail: '药铺后堂' }] },
    { reason: '自称公开传播', place: '城门', is_public: true },
  ])('$reason 不能作为陌生人传话的依据', ({ place, region, is_public, social_relation_ops, entity_updates }) => {
    const { snap, a, b, ctx, relay } = relayScene();
    b.state.location_detail = place;
    if (region) {
      snap.entities.push({ ...mkNpc(region, '青石镇'), kind: 'region' });
      a.state.location_region_id = b.state.location_region_id = region;
    }
    const delta = WorldDeltaSchema.parse({
      knowledge_propagations: [{ ...relay, medium: '密信', is_public }],
      social_relation_ops, entity_updates,
    });
    expect(applyWorldDelta(snap, delta, ctx).memories).toEqual([]);
  });

  it.each([
    ['无人目击的纪要', { kind: 'chronicle', visibility: 'public', owner_ids: [] }],
    ['无人认领的传闻', { kind: 'rumor', source_type: 'rumor', visibility: 'public', owner_ids: [] }],
    ['无主的秘密', { owner_ids: [] }],
    ['心中反思', { kind: 'reflection' }],
    ['仅被提及的事', { owner_ids: ['npc_c'], entity_ids: ['npc_a'], focal_entity_ids: ['npc_a'] }],
  ] satisfies [string, Partial<MemoryRecord>][])('不能把%s当作消息来源', (_, patch) => {
    const { snap, origin, ctx, relay } = relayScene();
    Object.assign(origin, patch);
    const delta = WorldDeltaSchema.parse({ knowledge_propagations: [relay] });
    expect(applyWorldDelta(snap, delta, ctx).memories).toEqual([]);
  });

  it('异地旧识可私下转述公开来源，重复发送与回传不增加副本', () => {
    const { snap, a, b, origin, ctx, relay } = relayScene();
    b.state.location_detail = '渡口';
    snap.relations.push(RelationEdgeSchema.parse({ from_id: a.entity_id, to_id: b.entity_id, relation_type: '同门' }));
    origin.visibility = 'public';
    relay.medium = '密信';
    const delta = WorldDeltaSchema.parse({
      knowledge_propagations: [relay, { ...relay, from_name: b.name, to_name: a.name }, relay],
    });
    const { memories } = applyWorldDelta(snap, delta, ctx);
    expect(memories).toMatchObject([{
      visibility: 'secret', owner_ids: [b.entity_id], summary: origin.summary,
      propagation_path: [{ from_id: a.entity_id, to_id: b.entity_id, medium: '密信' }],
    }]);
  });

  it('地点名称相似、不同校区各自的办公室都不能让陌生人当面传话', () => {
    const { snap, a, b, ctx, relay } = relayScene();
    a.state.location_detail = '南校区/办公室';
    b.state.location_detail = '北校区/办公室';
    const delta = WorldDeltaSchema.parse({ knowledge_propagations: [relay] });
    expect(applyWorldDelta(snap, delta, ctx).memories).toEqual([]);
  });

  it('相似的消息不能猜，精确点名只传指定版本，保密原文不可自报公开', () => {
    const { snap, a, ctx, relay, origin } = relayScene();
    a.merged_from_ids = ['old_a'];
    const other = { ...origin, memory_id: 'mem_other', owner_ids: ['old_a'], summary: '缺页的旧账本已被取走' };
    ctx.existingMemories.push(other);
    const send = (memory_id: string) => applyWorldDelta(snap, WorldDeltaSchema.parse({
      knowledge_propagations: [{ ...relay, is_public: true, memory_id }],
    }), ctx).memories;
    expect(send('缺页的旧账本')).toEqual([]);
    expect(send(origin.summary)).toEqual([]);
    expect(send(other.memory_id)).toMatchObject([{ summary: other.summary, visibility: 'secret' }]);
  });

  it('三层 LOD 分层调度（Tier 1 ≤6 人）与进度时钟推进至满格自动 converging', () => {
    const snap = createEmptySnapshot();
    const ids: string[] = [];
    for (let i = 1; i <= 9; i++) {
      const npc = mkNpc(`npc_${i}`, `角色${i}`, { floor: i <= 7 ? 10 : 1 });
      snap.entities.push(npc);
      ids.push(npc.entity_id);
    }
    snap.entities.push(mkNpc('npc_pending', '未登场', { status: 'unintroduced' }));

    const lod = classifySimulationLod(snap, 10, ids, 6);
    expect(lod.focusNpcIds).toHaveLength(6);
    expect(lod.peripheralNpcIds).toHaveLength(3);

    // 进度时钟建档 + 推进到满格自动转 converging
    const d1 = WorldDeltaSchema.parse({
      narrative_note: '- 暗线推进',
      thread_ops: [
        {
          op: 'add',
          kind: 'world_plot',
          owner_id: 'npc_1',
          title: '校委会突击检查',
          content: '教务处筹备突击搜查储物柜',
          clock_steps: 4,
          clock_delta: 2,
        },
      ],
    });
    const r1 = applyWorldDelta(snap, d1, {
      chatId: 'c1',
      revId: 'r1',
      floor: 1,
      storyTime: '第1天',
      storyDay: 1,
      storyOrder: 1,
      stanceEnabled: true,
    });
    expect(r1.snapshot.threads[0].clock_progress).toBe(2);
    expect(r1.snapshot.threads[0].status).toBe('active');

    const d2 = WorldDeltaSchema.parse({
      narrative_note: '- 暗线满格',
      thread_ops: [{ op: 'update', thread_id: 'T1', clock_delta: 2 }],
    });
    const r2 = applyWorldDelta(r1.snapshot, d2, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });
    expect(r2.snapshot.threads[0].clock_progress).toBe(4);
    expect(r2.snapshot.threads[0].status).toBe('converging');
    expect(r2.notes.some((n) => n.includes('时钟满格'))).toBe(true);
  });

  it('剧情纪要准确区分出场当事人与仅被提及人物，且幕后主动来信工具明确禁用当面渠道', () => {
    const snap = createEmptySnapshot();
    snap.entities.push(
      mkNpc('npc_a', '林清'),
      mkNpc('npc_b', '周明'),
      mkNpc('npc_c', '陈姨'),
    );
    const out = Stage1OutputSchema.parse({
      story_time: '第2天 08:00',
      player_location: '老宅 / 客厅',
      presence_map: [
        { name: '林清', mode: 'on_scene', interaction_kind: 'private' },
        { name: '周明', mode: 'on_scene', interaction_kind: 'private' },
        { name: '陈姨', mode: 'mentioned' },
      ],
      chronicle_entry: {
        summary: '林清和周明在客厅聊起陈姨一早出门买菜的事。',
        detail: '林清先开口，周明在一旁附和，两人都提到陈姨已经去了镇口菜市。',
        // 故意漏填同场的周明、误把仅提及的陈姨放进 focal_names，验证落盘按 presence_map 自动纠偏
        focal_names: ['林清', '陈姨'],
        entity_names: ['林清', '周明', '陈姨'],
      },
    });
    const applied = applyStage1Output(snap, out, {
      chatId: 'c1',
      revId: 'r2',
      floor: 2,
      storyTime: '第2天 08:00',
      storyDay: 2,
      storyOrder: 2,
      stanceEnabled: true,
    });
    const ch = applied.memories.find((m) => m.kind === 'chronicle')!;
    expect(ch).toBeDefined();
    expect(ch.owner_ids).toEqual([]);
    expect(ch.focal_entity_ids).toContain('npc_a');
    expect(ch.focal_entity_ids).toContain('npc_b');
    expect(ch.focal_entity_ids).not.toContain('npc_c');
    expect(ch.entity_ids).toEqual(expect.arrayContaining(['npc_a', 'npc_b', 'npc_c']));

    const tools = buildStage2Tools();
    const commitTool = tools.find((t) => t.function.name === 'commit_world_delta')!;
    const toolJson = JSON.stringify(commitTool.function.parameters);
    expect(toolJson).toContain('远程/异步渠道');
    expect(toolJson).toContain('严禁填当面');
  });

  it('人物明细整条排除原约或进展提到保密人物、势力的公开约定', () => {
    const promise = { kind: 'promise', owner_id: 'npc_a', title: '约定', visibility: 'public' };
    const rev = RevisionSchema.parse({
      rev_id: 'r1', chat_id: 'c1', floor: 1, created_at: 1,
      snapshot: {
        entities: [mkNpc('npc_a', '林清'), { ...mkNpc('npc_b', '周明'), visibility: 'secret' },
          { ...mkNpc('guild', '青龙会'), kind: 'faction', visibility: 'secret' }],
        threads: [
          { ...promise, thread_id: 't1', content: '明日归还钥匙' },
          { ...promise, thread_id: 't2', content: '替周明保管账本' },
          { ...promise, thread_id: 't3', content: '约好交货', result: '青龙会已派人' },
        ],
      },
    });
    const detail = projectWorldbookEntries(rev).find(e => e.id === 'detail:npc_a')!.content;
    expect(detail).toContain('未了约定：明日归还钥匙');
    expect(detail).not.toMatch(/周明|账本|约好交货|青龙会/);
  });

  it('世界书目录/铭刻/回溯统一带防全知导语与出场/知情署名，且绝不泄露保密或未登场人物', () => {
    const snap = createEmptySnapshot();
    const secretNpc = { ...mkNpc('npc_sec', '暗线接头人'), visibility: 'secret' as const };
    snap.entities.push(
      mkNpc('npc_a', '林清'),
      mkNpc('npc_b', '周明'),
      mkNpc('npc_c', '陈姨'),
      mkNpc('npc_unintro', '未登场表哥', { status: 'unintroduced' }),
      secretNpc,
    );
    const rev: Revision = {
      rev_id: 'r5',
      chat_id: 'c1',
      floor: 5,
      swipe_id: 0,
      parent_rev_id: null,
      story_time: '第3天 09:00',
      story_day: 3,
      story_order: 5,
      floor_content_hash: 'h5',
      player_region_id: null,
      stage1_ok: true,
      stage2_status: 'ok',
      created_at: 5,
      snapshot: snap,
    };
    const mkRec = (patch: Partial<MemoryRecord>): MemoryRecord => ({
      memory_id: 'm1',
      chat_id: 'c1',
      kind: 'chronicle',
      owner_ids: [],
      entity_ids: [],
      focal_entity_ids: [],
      concepts: [],
      open_hooks: [],
      propagation_path: [],
      summary: '摘要',
      source_type: 'witnessed',
      source_detail: '第 2 楼正面剧情纪要',
      visibility: 'public',
      salience: 'normal',
      pinned: false,
      locked: false,
      reveal_order: 2,
      created_rev_id: 'r2',
      invalidated_rev_ids: [],
      content_hash: 'hm1',
      story_time: '第2天 23:00',
      story_day: 2,
      location: '走廊',
      created_at: 2,
      ...patch,
    });

    const chMem = mkRec({
      memory_id: 'm_ch',
      kind: 'chronicle',
      summary: '深夜在走廊低声商议旧钥匙去向',
      entity_ids: ['PLAYER', 'npc_a', 'npc_c', 'npc_sec', 'npc_unintro'],
      focal_entity_ids: ['PLAYER', 'npc_a', 'npc_sec', 'npc_unintro'],
    });
    const pinnedMem = mkRec({
      memory_id: 'm_pin',
      kind: 'episodic',
      pinned: true,
      owner_ids: ['PLAYER', 'npc_a', 'npc_sec'],
      summary: '深夜定下不向第三人透露仓库钥匙的口头约定',
    });
    const toldMem = mkRec({
      memory_id: 'm_told',
      kind: 'episodic',
      source_type: 'told',
      source_detail: '林清私下告知周明',
      owner_ids: ['npc_b'],
      summary: '周明私下得知阁楼门锁换过',
    });
    const guessMem = mkRec({
      memory_id: 'm_guess',
      kind: 'episodic',
      source_type: 'inferred',
      source_detail: '陈姨自行推断',
      owner_ids: ['npc_c'],
      summary: '陈姨怀疑昨晚有人进过柴房',
    });

    const wb = projectWorldbookEntries(rev, {
      pinnedMemories: [pinnedMem],
      chronicleIndex: [chMem],
      recalledMemories: [chMem, toldMem, guessMem],
    });

    const pinned = wb.find((e) => e.id === 'pinned_memories')!.content;
    const index = wb.find((e) => e.id === 'chronicle_index')!.content;
    const recalled = wb.find((e) => e.id === 'recalled_memories')!.content;

    // 1. 三块统一带防全知导语
    expect(pinned).toContain('绝非全员共享记忆');
    expect(index).toContain('绝非全员共享记忆');
    expect(recalled).toContain('绝非全员共享记忆');
    expect(recalled).toContain('严禁跨人全知');

    // 2. 目录和回溯都列出主角及公开出场人物，排除仅提及、保密及未登场人物
    expect(index).toContain('[第2天 23:00｜走廊｜出场:主角、林清]');
    expect(index).not.toContain('暗线接头人');
    expect(index).not.toContain('未登场表哥');
    expect(index).not.toContain('陈姨');

    // 3. 铭刻与回溯按来源标清 出场 / 仅亲历人 / 仅听闻 / 仅推测，且零保密泄漏
    expect(pinned).toContain('（仅亲历人 · 主角、林清）');
    expect(pinned).not.toContain('暗线接头人');
    expect(recalled).toContain('（出场：主角、林清）');
    expect(recalled).toContain('（仅听闻：周明）');
    expect(recalled).toContain('（仅推测：陈姨）');
    expect(recalled).not.toContain('暗线接头人');
    expect(recalled).not.toContain('未登场表哥');
  });
});
