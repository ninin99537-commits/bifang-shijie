import { describe, expect, it } from 'vitest';
import {
  BootstrapBatchOutputSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
  createDefaultChatMeta,
  createEmptySnapshot,
  type Revision,
} from '@/storage/schema';
import { applyStage1Output, applyWorldDelta, parseStoryDay } from '@/rules/world-rules';
import { mergeBootstrapOutputs } from '@/engine/bootstrap';
import { buildStage1Messages } from '@/engine/prompts';
import { projectWorldbookEntries } from '@/projection/worldbook';

function makeRev(snapshot: ReturnType<typeof createEmptySnapshot>, storyTime: string): Revision {
  return {
    rev_id: 'rev_test',
    chat_id: 'chat_1',
    floor: 1,
    swipe_id: 0,
    parent_rev_id: null,
    story_time: storyTime,
    story_day: parseStoryDay(storyTime, null),
    story_order: 1,
    floor_content_hash: 'h1',
    player_region_id: null,
    stage1_ok: true,
    stage2_status: 'skipped',
    created_at: Date.now(),
    snapshot,
  };
}

describe('续接点、主角动态、重要物品、未解线索与可选技能表', () => {
  it('Stage 1 落地续接点重算、主角状态跨日自动恢复、物品蓝绿灯投影与消耗移除', () => {
    const base = createEmptySnapshot();
    const day10 = parseStoryDay('2026-03-10 10:00', null)!;
    const s1 = Stage1OutputSchema.parse({
      story_time: '2026-03-10 10:00',
      player_location: '旧城区 / 当铺',
      continuation_ops: [{ op: 'add', text: '老板正等你回答是否典当怀表' }],
      protagonist_update: {
        identity: '见习调查员',
        outfit: '深灰风衣、黑色皮靴',
        status: '左肩擦伤',
        status_until_label: '2天后',
        status_until_day: day10 + 2,
        resource_changes: [{ name: '银币', value: 45 }],
      },
      item_ops: [
        {
          op: 'upsert',
          name: '黄铜怀表',
          aliases: ['怀表', '旧表'],
          owner: '主角',
          location: '风衣内袋',
          brief: '刻有徽记的停摆怀表',
          detail: '表盖内侧刻着一行极小的日期与编号，似乎能开启档案柜暗格。',
          status: '随身携带',
        },
        {
          op: 'upsert',
          name: '铜钥匙',
          owner: '主角',
          location: '裤兜',
          brief: '后门备用钥匙',
        },
      ],
    });

    const applied1 = applyStage1Output(base, s1, {
      chatId: 'chat_1',
      revId: 'rev_1',
      floor: 1,
      storyTime: '2026-03-10 10:00',
      storyDay: day10,
      storyOrder: 1,
      stanceEnabled: true,
    });

    expect(applied1.snapshot.continuation_points).toEqual(['老板正等你回答是否典当怀表']);
    expect(applied1.snapshot.protagonist?.outfit).toBe('深灰风衣、黑色皮靴');
    expect(applied1.snapshot.protagonist?.status).toBe('左肩擦伤');
    expect(applied1.snapshot.protagonist?.status_until_day).toBe(day10 + 2);
    expect(applied1.snapshot.items).toHaveLength(2);

    // 蓝灯含待接续、主角近况、两件物品索引；绿灯仅为带 detail 的「黄铜怀表」生成，不为无 detail 的「铜钥匙」建冗余绿灯
    const entries1 = projectWorldbookEntries(makeRev(applied1.snapshot, '2026-03-10 10:00'));
    const overview1 = entries1.find((e) => e.id === 'overview');
    expect(overview1?.constant).toBe(true);
    expect(overview1?.content).toContain('待接续：老板正等你回答是否典当怀表');
    expect(overview1?.content).toContain('【主角近况】');
    expect(overview1?.content).toContain('银币 45');
    expect(overview1?.content).toContain('左肩擦伤');
    expect(overview1?.content).toContain('【重要物品】');
    expect(overview1?.content).toContain('黄铜怀表');
    expect(overview1?.content).toContain('铜钥匙');

    const watchDetail = entries1.find((e) => e.comment === '【彼方世界】重要物品·黄铜怀表');
    expect(watchDetail?.constant).toBe(false);
    expect(watchDetail?.keys).toEqual(['黄铜怀表', '怀表', '旧表']);
    expect(watchDetail?.content).toContain('档案柜暗格');
    expect(entries1.some((e) => e.comment === '【彼方世界】重要物品·铜钥匙')).toBe(false);

    // 两天后进入第 2 轮：旧异常状态自动恢复清空，续接点清空，铜钥匙被移除
    const day12 = parseStoryDay('2026-03-12 09:00', null)!;
    const s2 = Stage1OutputSchema.parse({
      story_time: '2026-03-12 09:00',
      player_location: '旧城区 / 街口',
      continuation_ops: [{ op: 'completed', point_id: 'C1', evidence: '主角已答复' }],
      item_ops: [{ op: 'remove', name: '铜钥匙' }],
    });
    const applied2 = applyStage1Output(applied1.snapshot, s2, {
      chatId: 'chat_1',
      revId: 'rev_2',
      floor: 2,
      storyTime: '2026-03-12 09:00',
      storyDay: day12,
      storyOrder: 2,
      stanceEnabled: true,
    });

    expect(applied2.snapshot.continuation_points).toEqual([]);
    expect(applied2.snapshot.protagonist?.status).toBe('');
    expect(applied2.snapshot.protagonist?.outfit).toBe('深灰风衣、黑色皮靴');
    expect(applied2.snapshot.items.map((x) => x.name)).toEqual(['黄铜怀表']);

    // 不再靠中文状态词表猜测自动删物品：仅在显式 op="remove" 或 quantity=0 时移除，避免误删玩家道具
    const s3 = Stage1OutputSchema.parse({
      story_time: '2026-03-12 11:00',
      player_location: '旧城区 / 街口',
      item_ops: [
        { op: 'upsert', name: '黄铜怀表', status: '破损' },
        { op: 'upsert', name: '止血药', owner: '主角', brief: '急救药剂', quantity: 0 },
      ],
    });
    const applied3 = applyStage1Output(applied2.snapshot, s3, {
      chatId: 'chat_1',
      revId: 'rev_3',
      floor: 3,
      storyTime: '2026-03-12 11:00',
      storyDay: day12,
      storyOrder: 3,
      stanceEnabled: true,
    });
    expect(applied3.snapshot.items.map((x) => `${x.name}:${x.status}`)).toEqual(['黄铜怀表:破损']);

    const s4 = Stage1OutputSchema.parse({
      story_time: '2026-03-12 12:00',
      player_location: '旧城区 / 街口',
      item_ops: [{ op: 'remove', name: '黄铜怀表' }],
    });
    const applied4 = applyStage1Output(applied3.snapshot, s4, {
      chatId: 'chat_1',
      revId: 'rev_4',
      floor: 4,
      storyTime: '2026-03-12 12:00',
      storyDay: day12,
      storyOrder: 4,
      stanceEnabled: true,
    });
    expect(applied4.snapshot.items).toHaveLength(0);
    expect(applied4.notes.some((n) => n.includes('移除物品:黄铜怀表'))).toBe(true);
  });

  it('未解线索与信息差：独立蓝灯严格屏蔽 secret 幕后线索，结案后立即移出', () => {
    const base = createEmptySnapshot();
    const s1 = Stage1OutputSchema.parse({
      story_time: '2026-03-10 21:00',
      player_location: '旧楼',
      clue_ops: [
        {
          op: 'upsert',
          title: '顶楼夜间灯光',
          kind: 'info_gap',
          visibility: 'public',
          question: '深夜是谁在已封锁的顶楼点灯',
          knowers: ['守夜人'],
          misinformed: ['主角', '保安队长'],
          confirmed_facts: ['每晚十点后亮灯二十分钟'],
          next_step: '蹲守楼梯口',
        },
      ],
    });
    const applied1 = applyStage1Output(base, s1, {
      chatId: 'chat_1',
      revId: 'rev_1',
      floor: 1,
      storyTime: '2026-03-10 21:00',
      storyDay: 10,
      storyOrder: 1,
      stanceEnabled: true,
    });

    // Stage 2 幕后新增一条 secret 线索（主角尚未知晓）
    const delta = WorldDeltaSchema.parse({
      narrative_note: '幕后发现密室交易。',
      clue_ops: [
        {
          op: 'upsert',
          title: '地下账本转移',
          kind: 'foreshadow',
          visibility: 'secret',
          question: '幕后金主正在连夜转移真实账本',
          knowers: ['管家'],
          misinformed: ['主角'],
        },
      ],
    });
    const applied2 = applyWorldDelta(applied1.snapshot, delta, {
      chatId: 'chat_1',
      revId: 'rev_1',
      floor: 1,
      storyTime: '2026-03-10 21:00',
      storyDay: 10,
      storyOrder: 1,
      stanceEnabled: true,
    });

    expect(applied2.snapshot.clues).toHaveLength(2);
    const entries = projectWorldbookEntries(makeRev(applied2.snapshot, '2026-03-10 21:00'));
    const clueEntry = entries.find((e) => e.id === 'clues');
    expect(clueEntry?.constant).toBe(true);
    expect(clueEntry?.comment).toBe('【彼方世界】未解线索与信息差');
    expect(clueEntry?.content).toContain('顶楼夜间灯光');
    expect(clueEntry?.content).toContain('未知/误解：主角、保安队长');
    expect(clueEntry?.content).not.toContain('地下账本转移');
    expect(clueEntry?.content).not.toContain('管家');

    // 结案后自动移出活账本，且无公开线索时不生成空蓝灯条目
    const pubId = applied2.snapshot.clues.find((c) => c.title === '顶楼夜间灯光')!.clue_id;
    const s2 = Stage1OutputSchema.parse({
      story_time: '2026-03-10 22:30',
      player_location: '旧楼',
      clue_ops: [{ op: 'resolve', clue_id: pubId, title: '顶楼夜间灯光', resolution: '已查明是守夜人偷偷修无线电' }],
    });
    const applied3 = applyStage1Output(applied2.snapshot, s2, {
      chatId: 'chat_1',
      revId: 'rev_2',
      floor: 2,
      storyTime: '2026-03-10 22:30',
      storyDay: 10,
      storyOrder: 2,
      stanceEnabled: true,
    });
    expect(applied3.snapshot.clues.map((c) => c.title)).toEqual(['地下账本转移']);
    const entriesAfter = projectWorldbookEntries(makeRev(applied3.snapshot, '2026-03-10 22:30'));
    expect(entriesAfter.some((e) => e.id === 'clues')).toBe(false);
  });

  it('主角技能开关关闭时零提示词、零落地、零世界书投影；开启后生成蓝灯清单与绿灯详情', () => {
    const chatOff = createDefaultChatMeta('chat_off');
    expect(chatOff.switches.skills).toBe(false);

    const msgsOff = buildStage1Messages({
      chat: chatOff,
      baseSnapshot: createEmptySnapshot(),
      previousStoryTime: '',
      previousStoryDay: null,
      latestReply: '测试正文',
      userInput: '测试输入',
    });
    expect(msgsOff.map((m) => m.content).join('\n')).not.toContain('skill_ops');
    expect(msgsOff.map((m) => m.content).join('\n')).not.toContain('主角技能变动');

    const skillPayload = Stage1OutputSchema.parse({
      story_time: '第1天 清晨',
      player_location: '训练场',
      skill_ops: [
        {
          op: 'upsert',
          name: '霜纹剑步',
          aliases: ['剑步'],
          kind: '主动',
          level: '初窥',
          brief: '短距折跃并冻结落点',
          effect: '消耗少量灵力瞬移三步，落脚处凝结冰霜拖慢追击者。',
        },
      ],
    });

    // 关闭时拒绝落地
    const offRes = applyStage1Output(createEmptySnapshot(), skillPayload, {
      chatId: 'chat_off',
      revId: 'rev_1',
      floor: 1,
      storyTime: '第1天 清晨',
      storyDay: 1,
      storyOrder: 1,
      stanceEnabled: true,
      skillsEnabled: false,
    });
    expect(offRes.snapshot.skills).toHaveLength(0);

    // 开启时正常下发提示词、落地并投影蓝绿灯
    const chatOn = createDefaultChatMeta('chat_on');
    chatOn.switches.skills = true;
    const msgsOn = buildStage1Messages({
      chat: chatOn,
      baseSnapshot: createEmptySnapshot(),
      previousStoryTime: '',
      previousStoryDay: null,
      latestReply: '测试正文',
      userInput: '测试输入',
    });
    expect(msgsOn.map((m) => m.content).join('\n')).toContain('skill_ops');
    expect(msgsOn.map((m) => m.content).join('\n')).toContain('主角技能变动');

    const onRes = applyStage1Output(createEmptySnapshot(), skillPayload, {
      chatId: 'chat_on',
      revId: 'rev_1',
      floor: 1,
      storyTime: '第1天 清晨',
      storyDay: 1,
      storyOrder: 1,
      stanceEnabled: true,
      skillsEnabled: true,
    });
    expect(onRes.snapshot.skills).toHaveLength(1);

    const entriesOffView = projectWorldbookEntries(makeRev(onRes.snapshot, '第1天 清晨'), {
      skillsEnabled: false,
    });
    expect(entriesOffView.some((e) => e.content.includes('霜纹剑步'))).toBe(false);

    const entriesOnView = projectWorldbookEntries(makeRev(onRes.snapshot, '第1天 清晨'), {
      skillsEnabled: true,
    });
    const ov = entriesOnView.find((e) => e.id === 'overview');
    expect(ov?.content).toContain('【主角技能】');
    expect(ov?.content).toContain('霜纹剑步（主动·初窥）');
    const detail = entriesOnView.find((e) => e.comment === '【彼方世界】主角技能·霜纹剑步');
    expect(detail?.constant).toBe(false);
    expect(detail?.keys).toEqual(['霜纹剑步', '剑步']);
    expect(detail?.content).toContain('凝结冰霜');
  });

  it('开局按项接收多个设定批次的资源，同一项沿用先前确定的余量', () => {
    const outputs = [
      [{ name: '工分', value: 0 }, { name: '余粮', value: '三天' }],
      [{ name: '工分', value: 10 }, { name: '通行次数', value: '两次' }],
    ].map(resource_changes => BootstrapBatchOutputSchema.parse({ protagonist: { resource_changes } }));
    const { snapshot } = mergeBootstrapOutputs(outputs);
    expect(snapshot.protagonist?.story_resources).toEqual([
      { name: '工分', value: '0' }, { name: '余粮', value: '三天' }, { name: '通行次数', value: '两次' },
    ]);
    expect(snapshot.protagonist?.resource_fields).toBeUndefined();
  });

  it('冷启动支持合并主角动态、初始重要物品、初始线索及（开启时的）初始技能', () => {
    const batch = BootstrapBatchOutputSchema.parse({
      world_baseline_fragment: '近未来港城设定。',
      initial_story_time: '2035-04-01 08:00',
      player_location: '港城 / 公寓',
      protagonist: {
        identity: '自由记者',
        outfit: '卡其色夹克、牛仔裤',
        resource_changes: [{ name: '信用点', value: 1200 }],
      },
      initial_items: [
        {
          name: '加密存储卡',
          owner: '主角',
          location: '相机包夹层',
          brief: '匿名线人寄来的存储卡',
          detail: '需要旧型号读卡器与密码才能解锁。',
        },
      ],
      initial_clues: [
        {
          title: '匿名线人的真实身份',
          kind: 'clue',
          visibility: 'public',
          question: '寄出加密存储卡的线人是谁',
          knowers: ['线人'],
          misinformed: ['主角'],
        },
      ],
      initial_skills: [
        {
          name: '快速速记',
          kind: '被动',
          level: '熟练',
          brief: '能精准复述听过的对话',
        },
      ],
    });

    const withoutSkills = mergeBootstrapOutputs([batch], { skillsEnabled: false });
    expect(withoutSkills.snapshot.protagonist?.identity).toBe('自由记者');
    expect(withoutSkills.snapshot.items).toHaveLength(1);
    expect(withoutSkills.snapshot.clues).toHaveLength(1);
    expect(withoutSkills.snapshot.skills).toHaveLength(0);

    const title = '匿名线人的真实身份';
    const supplement = BootstrapBatchOutputSchema.parse({ initial_clues: [
      { title, visibility: 'secret', question: '线人藏在哪里？', confirmed_facts: ['藏在港口'] },
      { title, visibility: 'public', question: '如何联系线人？', confirmed_facts: ['收到存储卡'] },
    ] });
    expect(mergeBootstrapOutputs([batch, supplement]).snapshot.clues).toMatchObject([
      { visibility: 'public', question: '如何联系线人？', knowers: ['线人'], confirmed_facts: ['收到存储卡'] },
      { visibility: 'secret', question: '线人藏在哪里？', knowers: [], confirmed_facts: ['藏在港口'] },
    ]);

    const withSkills = mergeBootstrapOutputs([batch], { skillsEnabled: true });
    expect(withSkills.snapshot.skills).toHaveLength(1);
    expect(withSkills.snapshot.skills[0].name).toBe('快速速记');
  });
});
