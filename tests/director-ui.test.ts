import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { compile, createRenderer, createSSRApp, h, isVNode, nextTick, ssrContextKey, type Component, type VNode } from 'vue';
import { compileScript, parse } from 'vue/compiler-sfc';
import { renderToString } from 'vue/server-renderer';
import {
  DirectorLedgerStateSchema, DirectorRuntimeStateSchema, DirectorSettingsSchema, EntityRecordSchema, LlmConfigSchema, RevisionSchema,
} from '@/storage/schema';
import DirectorPage from '@/ui/pages/DirectorPage.vue';
import DirectorLedgerView from '@/ui/pages/DirectorLedgerView.vue';
import DirectorCoCreate from '@/ui/pages/DirectorCoCreate.vue';
import NowPage from '@/ui/pages/NowPage.vue';

const settings = DirectorSettingsSchema.parse({ onboarded: true });
const inspiration = {
  id: 'boat', category: '旧约', title: '再到渡口', suggestion: '去问问摆渡人。', public_reason: '昨日他答应等你。',
};
const runtime = DirectorRuntimeStateSchema.parse({
  history: [
    { id: 'ask', role: 'user', reply: '今晚能再见面吗？', summary: '', at: 1 },
    { id: 'answer', role: 'assistant', reply: '我替你把渡船留一会儿。', summary: '不应展示的历史摘要', at: 2 },
  ],
  pending_proposal: { message_id: 'answer', summary: '末班船晚一刻开。' },
  inspiration_candidates: [inspiration, { ...inspiration, id: 'rain', title: '雨夜同行', public_reason: '你们只带了一把伞。' }],
});
const evidence = {
  memory_id: 'witness', rev_id: 'branch', floor: 7, swipe_id: 0, floor_content_hash: 'fixture',
  summary: '摆渡人认出了绣花鞋。', quote: '这是她的鞋。', status: '待核',
};
const ledger = DirectorLedgerStateSchema.parse({
  book_outline: {
    tone: '清淡', core_question: '家在哪里？', desire: '归乡', b_line: '修船', vulnerabilities: ['怕水'],
    truths: [
      { id: 'visible', content: '桥已断。', revealed: true },
      { id: 'veiled', content: '桥是船主拆的。' },
    ], generated_scene: 1,
  },
  foreshadow_stats: { planted_ids: [1, 2, 3, 4], paid_off_ids: [1, 2], extinct_ids: [3] },
  foreshadows: [{
    id: 4, public_hook: '岸边有一只鞋。', private_truth: '鞋底缝了密信。', span: '短', status: '埋下',
    candidate_payoffs: ['密信将揭开身世。'], payoff_conditions: ['认出暗号。'], misdirection: '鞋印是伪造的。',
    planting_evidence: [evidence, { ...evidence, memory_id: 'river', status: '已核', summary: '有人来过河岸。' }],
    planted_chapter: 1, planted_scene: 1, last_progress_chapter: 1, last_progress_scene: 1,
  }],
  arcs: [{
    entity_id: 'friend', name: '青禾', flaw: '急躁', stage: '初始', next_catalyst: '会收到一封家书。',
    betrayal_crack: { stage: '潜伏', trigger: '听到笛声就倒戈。' },
  }],
  deterrences: [{ id: 'fog', name: '河雾', status: '生效', low_tier_scope: '小船', high_tier_exposure: '船队知道暗道。' }],
  directive: { directive_id: 'act', beat: '日常', beat_finished: false, tier: 1, hard_requirements: ['走到岸边'], public_reveals: [], avoid_list: ['催促'] },
});
const chapter = {
  number: 2, theme: '重逢', tone: '轻松', progress: '推进', weight: '日常', planned_scenes: 10,
  planned_climax: '', start_scene: 1, acts: [], current_act: 0, midpoint: { kind: '', passed: false, content: '' },
  contract: { wave: '蓄势', obligations: [1, 2, 3, 4].map(n => ({
    id: String(n), label: '约定之' + n, dimension: '伏笔', target_id: n, window: { min_scene: 1, max_scene: 8 },
    status: n < 3 ? '顺延中' : '已撤下', opened_chapter: 1, first_picked_chapter: 1, missed_chapters: 0,
  })) },
};
const friend = EntityRecordSchema.parse({ entity_id: 'friend', kind: 'npc', name: '青禾' });
const covert = EntityRecordSchema.parse({ ...friend, entity_id: 'spy', name: '暗桩', visibility: 'secret' });
const common = { chatId: 'port', revId: 'branch', immersive: true, ledger, settings, busy: false, entities: [friend, covert] };
const director = {
  ...common, runtime, directorEnabled: true, onStageKind: '下令',
  presetDefaults: { light: { tier: 1, interval_rounds: 3 }, standard: { tier: 2 }, strict: { tier: 4 } },
};
const now = {
  revision: null, scenes: [], immersive: true, busy: false, skillsEnabled: false,
  unprocessedAiFloors: [], directorTopInspiration: inspiration, directorOnStageLabel: '等待开场',
};
const secrets = [
  '鞋底缝了密信。', '密信将揭开身世。', '认出暗号。', '鞋印是伪造的。', '桥是船主拆的。',
  '船队知道暗道。', evidence.summary, '听到笛声就倒戈。', '会收到一封家书。',
];

function render(component: Component, props: object, prepare?: (state: Record<string, unknown>) => void) {
  const app = createSSRApp(component, { ...props });
  if (prepare) app.mixin({ created() {
    if (!this.$parent) prepare(Reflect.get(this.$, 'setupState'));
  } });
  return renderToString(app, { modules: new Set<string>() });
}

type TestNode = { parent?: TestNode; children?: TestNode[] };
function remove(node: TestNode) {
  const siblings = node.parent?.children;
  if (siblings) siblings.splice(siblings.indexOf(node), 1);
  node.parent = undefined;
}
const renderer = createRenderer<TestNode, TestNode>({
  patchProp() {}, setText() {}, setElementText() {}, remove,
  insert(node, parent, before) {
    remove(node);
    node.parent = parent;
    const children = parent.children ??= [];
    children.splice(before ? children.indexOf(before) : children.length, 0, node);
  },
  createElement: () => Object.assign(new EventTarget(), { children: [] }), createText: () => ({}), createComment: () => ({}),
  parentNode: node => node.parent ?? null,
  nextSibling(node) {
    const siblings = node.parent?.children;
    return siblings?.[siblings.indexOf(node) + 1] ?? null;
  },
  insertStaticContent: () => [{}, {}],
});
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach(dispose => dispose()));

// Vitest 默认提供服务端模板。点击测试另编译客户端模板，直接操作玩家看到的按钮。
function interactive(component: Component, name: string) {
  const filename = 'src/ui/pages/' + name + '.vue';
  const { descriptor } = parse(readFileSync(filename, 'utf8'), { filename });
  const bindings = compileScript(descriptor, { id: name }).bindings;
  return { ...component, render: compile(descriptor.template!.content, { bindingMetadata: bindings, prefixIdentifiers: true }) };
}
function elements(node: VNode): VNode[] {
  if (node.component) return elements(node.component.subTree);
  const children = Array.isArray(node.children) ? node.children.filter(isVNode).flatMap(elements) : [];
  return [node, ...children];
}

function mount<T>(component: Component, props: Record<string, unknown>) {
  const container = {};
  const app = renderer.createApp(component, props);
  app.provide(ssrContextKey, { modules: new Set<string>() });
  let node: VNode;
  const update = (patch: object) => {
    Object.assign(props, patch);
    node = h(component, { ...props });
    node.appContext = app._context;
    renderer.render(node, container);
    return Reflect.get(node.component!, 'setupState') as T;
  };
  cleanups.push(() => renderer.render(null, container));
  return { page: update({}), update, nodes: () => elements(node) };
}

describe('导演工作台', () => {
  it('获取和保存模型只在同一服务地址沿用密钥，切换服务商后允许单独填写', async () => {
    const saved = LlmConfigSchema.parse({ baseUrl: 'https://old.example/v1', apiKey: '旧密钥占位', model: '甲' });
    const fetch = vi.fn(), save = vi.fn();
    const props = { ...director, directorLlm: saved, onFetchModels: fetch, onSaveDirectorLlm: save };
    const { page } = mount<{ llm: typeof saved; fetchModels: () => void; saveModel: () => void }>(DirectorPage, props);
    function check(baseUrl: string, expected: string) {
      page.llm.baseUrl = baseUrl;
      page.fetchModels();
      page.saveModel();
      for (const call of [fetch, save]) {
        expect(call).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ baseUrl, apiKey: expected, model: '乙' }));
        call.mockClear();
      }
    }
    page.llm.model = '乙';
    check(saved.baseUrl, saved.apiKey);
    check('https://OLD.example:443/v2', saved.apiKey);
    for (const address of ['https://new.example', 'http://old.example', 'https://old.example:8443', '地址未填完']) {
      check(address, '');
    }
    check(saved.baseUrl, saved.apiKey);
    page.llm.apiKey = ' 新密钥占位 ';
    check('https://new.example', '新密钥占位');
    const html = await render(DirectorPage, props, state => {
      state.tab = '设置与诊断';
      (state.llm as typeof saved).baseUrl = 'https://new.example';
    });
    expect(html).toContain('接口地址已切换，请填写新服务商密钥；留空将不沿用旧密钥');
    expect(html).not.toContain('沿用已保存的密钥');
    expect(html).not.toContain(saved.apiKey);
  });

  it('换分支或切聊天后，旧的清空确认立即失效', () => {
    const clear = vi.fn();
    const { page, update } = mount<{ tab: string; confirmingClear: boolean; clearLedger: () => void }>(
      DirectorPage, { ...director, onClearLedger: clear },
    );
    for (const change of [{ revId: 'fork' }, { chatId: 'other' }]) {
      page.tab = '设置与诊断';
      page.confirmingClear = true;
      update(change);
      expect(page.confirmingClear).toBe(false);
      page.clearLedger();
      expect(clear).not.toHaveBeenCalled();
    }
    page.tab = '设置与诊断';
    page.confirmingClear = true;
    page.clearLedger();
    expect(clear).toHaveBeenCalledExactlyOnceWith();
    expect(page.confirmingClear).toBe(false);
  });

  it('说明自动开演的时机，创意温度留空交给导演，填零则保留零', async () => {
    const save = vi.fn();
    const props = { ...director, directorLlm: LlmConfigSchema.parse({ model: '甲' }), onSaveDirectorLlm: save };
    const html = await render(DirectorPage, props, state => { state.tab = '设置与诊断'; });
    expect(html).toContain('前 N 轮观察后再自动开演');
    expect(html).toContain('创意温度（留空按场景自动调节）');
    const { page } = mount<{ llm: { temperature?: number | '' }; saveModel: () => void }>(DirectorPage, props);
    page.saveModel();
    page.llm.temperature = 0;
    page.saveModel();
    page.llm.temperature = '';
    page.saveModel();
    expect(save.mock.calls.map(([config]) => config.temperature)).toEqual([undefined, 0, undefined]);
  });

  it('本聊未开启时只留开关与邀请，不渲染任何业务卡片', async () => {
    const html = await render(DirectorPage, { ...director, directorEnabled: false });
    expect(html).toContain('关闭时零请求、零注入，与幕后推演互不影响');
    expect(html).toContain('开启本聊导演');
    for (const text of ['本章契约', '伏笔台账', '设置与诊断', '共创', '立即排一轮', '三步开启', '商议小窗', '独立模型']) {
      expect(html).not.toContain(text);
    }
  });

  it('第一次启用时依次呈现三步，选预设和填写红线不改原设置', async () => {
    const start = { ...director, settings: DirectorSettingsSchema.parse({}) };
    const html = await render(DirectorPage, start);
    expect(html).toContain('完成引导后，导演才会按你的设置在后台自动排戏');
    for (const text of ['第 1 步', '轻度日常', '标准剧集', '严密长篇', '第 2 步', '保护角色', '第 3 步', '后台自动编排', '完成引导并开始']) {
      expect(html).toContain(text);
    }
    const finish = vi.fn();
    const { page } = mount<{ applyPreset: (key: string) => void; redLines: string; saveSettings: () => void }>(
      DirectorPage, { ...start, onFinishOnboarding: finish },
    );
    page.applyPreset('light');
    page.redLines = ' 不伤害动物 \n\n不拆散家人';
    page.saveSettings();
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({
      tier: 1, preset: 'light', interval_rounds: 3, red_lines: ['不伤害动物', '不拆散家人'], onboarded: true,
    }));
    expect(start.settings).toEqual(DirectorSettingsSchema.parse({}));
  });

  it('运行中和自动暂停都有提示，诊断报告排除剧情、错误原文和连接信息', async () => {
    const props = {
      ...director, busy: true, directorLlm: LlmConfigSchema.parse({ apiKey: '仅供测试的空白占位' }),
      runtime: DirectorRuntimeStateSchema.parse({
        circuit_breaker: { failures: 3, auto_paused: true },
        last_trace: { at: 1, rev_id: 'internal-branch', floor: 8, on_stage: '下令', used_lookup: true,
          duration_ms: 350, injected_chars: 47, note: '仅供导演阅读', error: '内部故障详情' },
      }),
    };
    const html = await render(DirectorPage, props, page => { page.tab = '设置与诊断'; });
    for (const text of ['排戏中…', '恢复运行', '复制脱敏报告', '350 毫秒', '47 字', '获取模型']) expect(html).toContain(text);
    for (const text of ['仅供测试的空白占位', '内部故障详情', 'internal-branch', '仅供导演阅读']) expect(html).not.toContain(text);
  });
});

describe('导演账本的剧透边界', () => {
  it('角色弧线、约定和选项只列已知人物，公开人物的倒戈条件仍需单独揭开', async () => {
    const arc = ledger.arcs[0];
    const props = { ...common, ledger: DirectorLedgerStateSchema.parse({
      ...ledger, arcs: [arc, { ...arc, entity_id: covert.entity_id, name: covert.name, flaw: '畏光' },
        { ...arc, entity_id: 'unknown', name: '无名客' }],
      chapter: { ...chapter, contract: { ...chapter.contract, obligations: [
        { ...chapter.contract.obligations[0], dimension: '命运', target_id: covert.entity_id, label: '密探的约定' },
      ] } },
    }) };
    const html = await render(DirectorLedgerView, props, page => { (page.edit as (key: string) => void)('obligation'); });
    for (const text of ['青禾', '急躁', '关系隐情', '命运 · 青禾']) expect(html).toContain(text);
    for (const text of ['暗桩', '畏光', '无名客', '密探的约定', '听到笛声就倒戈。']) expect(html).not.toContain(text);
    for (const override of [{ immersive: false }, { settings: { ...settings, spoiler_hide_secrets: false } }]) {
      const full = await render(DirectorLedgerView, { ...props, ...override });
      for (const text of ['暗桩', '无名客', '密探的约定', '听到笛声就倒戈。']) expect(full).toContain(text);
    }
  });

  it('沉浸视角连折叠区和编辑框里都没有秘密，仍能看见已核依据、公开线索和归档统计', async () => {
    const html = await render(DirectorLedgerView, common, page => { (page.edit as (kind: string) => void)('outline'); });
    for (const secret of [...secrets, evidence.quote]) expect(html).not.toContain(secret);
    for (const text of ['临时查看剧透', '桥已断。', '岸边有一只鞋。', '有人来过河岸。', '已核 1 / 待核 1',
      '已埋设 4', '已引爆 2', '已消亡 1', '回收率 50%', '保存书纲']) expect(html).toContain(text);
  });

  it('已核私密证据也遮住，重复引用同一记忆时逐条揭开，不连带同组、其他阶段或其他记录', async () => {
    const hidden = { ...evidence, status: '已核', is_public: false, summary: '幕后证词', quote: '秘密原话' };
    const [hook] = ledger.foreshadows;
    const props = { ...common, ledger: DirectorLedgerStateSchema.parse({
      ...ledger, foreshadows: [{ ...hook, planting_evidence: [evidence, hidden],
        payoff_evidence: [{ ...hidden, summary: '' }] },
        { ...hook, id: 3, planting_evidence: [evidence, { ...hidden, summary: '另一条伏笔的证词' }] }],
      arcs: [{ ...ledger.arcs[0], stage_evidence: [{ ...hidden, summary: '角色证词' }] }],
    }) };
    const hiddenTexts = [evidence.summary, hidden.summary, hidden.quote, '另一条伏笔的证词', '角色证词'];
    const closed = await render(DirectorLedgerView, props);
    for (const text of hiddenTexts) expect(closed).not.toContain(text);
    const full = await render(DirectorLedgerView, { ...props, immersive: false });
    for (const text of hiddenTexts) expect(full).toContain(text);
    const { nodes } = mount(interactive(DirectorLedgerView, 'DirectorLedgerView'), props);
    const chain = nodes().find(n => n.type === 'details' && elements(n).some(child => child.children === '已核 2 / 待核 1'))!;
    const buttons = elements(chain).filter(n => n.type === 'button' && n.children === '临时查看剧透');
    expect(buttons).toHaveLength(3);
    for (const [index, selected] of [evidence.summary, hidden.summary, hidden.quote].entries()) {
      buttons[index].props!.onClick();
      await nextTick();
      const text = nodes().map(n => typeof n.children === 'string' ? n.children : '').join('');
      expect(text).toContain(selected);
      for (const other of hiddenTexts) if (other !== selected) expect(text).not.toContain(other);
      buttons[index].props!.onClick();
      await nextTick();
    }
  });

  it('上帝视角或主动关闭保护后可读完整内情', async () => {
    for (const override of [{ immersive: false }, { settings: { ...settings, spoiler_hide_secrets: false } }]) {
      const html = await render(DirectorLedgerView, { ...common, ...override });
      for (const secret of secrets) expect(html).toContain(secret);
      expect(html).not.toContain('临时查看剧透');
    }
  });

  it('一次只揭开所选条目，关闭、切换聊天或切换版本都会收起', async () => {
    const html = await render(DirectorLedgerView, common, page => { (page.toggleSpoiler as (key: string) => void)('foreshadow:4'); });
    expect(html).toContain('鞋底缝了密信。');
    expect(html).not.toContain('桥是船主拆的。');
    expect(html).not.toContain(evidence.summary);
    const { page, update } = mount<{
      toggleSpoiler: (id: string) => void; revealed: Set<string>; edit: (kind: string) => void;
      editor: string | null; deathChoice: string | null; successorId: string;
    }>(DirectorLedgerView, { ...common, ledger: { ...ledger, pending_death: true } });
    page.toggleSpoiler('truth:veiled');
    expect(page.revealed.has('truth:veiled')).toBe(true);
    page.toggleSpoiler('truth:veiled');
    expect(page.revealed.size).toBe(0);
    for (const change of [{ chatId: 'other-chat' }, { revId: 'other-revision' }]) {
      page.toggleSpoiler('foreshadow:4');
      expect(page.revealed.size).toBe(1);
      page.edit('outline');
      page.deathChoice = '视角转移';
      page.successorId = friend.entity_id;
      update(change);
      expect(page.revealed.size).toBe(0);
      expect(page.editor).toBeNull();
      expect(page.deathChoice).toBeNull();
      expect(page.successorId).toBe('');
    }
  });

  it('每页最多展示三项约定，已撤下的仍能找回，编辑本幕只上报更改', async () => {
    const props = { ...common, ledger: DirectorLedgerStateSchema.parse({ ...ledger, chapter }) };
    const first = await render(DirectorLedgerView, props);
    expect(first).toContain('约定之3');
    expect(first).not.toContain('约定之4');
    const second = await render(DirectorLedgerView, props, page => { page.obligationPage = 1; });
    expect(second).toContain('约定之4');
    expect(second).toContain('恢复');
    const change = vi.fn();
    const { page } = mount<{
      edit: (key: string) => void; actDraft: { must: string }; saveDirective: () => void;
    }>(DirectorLedgerView, { ...props, onLedgerAction: change });
    page.edit('directive');
    page.actDraft.must = '船在天亮前靠岸。';
    page.saveDirective();
    expect(change).toHaveBeenCalledExactlyOnceWith({
      type: 'edit-directive', patch: { beat: '日常', hard_requirements: ['走到岸边'], avoid_list: ['催促'],
        must_happen: { content: '船在天亮前靠岸。', timing: '将发生', offscreen: false } },
    });
    expect(props.ledger.directive?.must_happen).toBeUndefined();
  });

  it('只改章调不重排约定场次，改动预计场数才提交新场数', () => {
    const change = vi.fn();
    const props = { ...common, ledger: DirectorLedgerStateSchema.parse({ ...ledger, chapter }), onLedgerAction: change };
    const { page } = mount<{
      edit: (kind: string) => void; chapterDraft: { tone: string; planned_scenes: number }; saveChapter: () => void;
    }>(DirectorLedgerView, props);
    page.edit('chapter');
    page.chapterDraft.tone = '沉静';
    page.saveChapter();
    expect(change.mock.calls[0]).toStrictEqual([{ type: 'edit-chapter', patch: { tone: '沉静' } }]);
    page.edit('chapter');
    page.chapterDraft.planned_scenes = 9;
    page.saveChapter();
    expect(change).toHaveBeenLastCalledWith({ type: 'edit-chapter', patch: expect.objectContaining({ planned_scenes: 9 }) });
  });

  it('接过视角的人必须是公开且活跃的角色，上帝视角也不例外', async () => {
    const excluded = [covert, EntityRecordSchema.parse({ ...friend, kind: 'faction', entity_id: 'guild', name: '船帮' }),
      ...['sleeping_auto', 'sleeping_manual', 'archived', 'deceased', 'unintroduced'].map(status =>
        EntityRecordSchema.parse({ ...friend, entity_id: status, status, name: '候选人-' + status }))];
    for (const immersive of [true, false]) {
      const html = await render(DirectorLedgerView, {
        ...common, immersive, ledger: { ...ledger, arcs: [], pending_death: true }, entities: [friend, ...excluded],
      }, page => { page.deathChoice = '视角转移'; });
      expect(html).toContain('由谁接过故事？');
      expect(html).toContain(friend.name);
      for (const e of excluded) expect(html).not.toContain(e.name);
    }
  });

  it('平静模式不能跳幕，生死抉择需二次确认', async () => {
    const props = { ...common, ledger: { ...ledger, pending_death: true }, settings: { ...settings, calm_mode: true } };
    const html = await render(DirectorLedgerView, props);
    for (const text of ['视角转移', '世界观内复活', '剧终结算']) expect(html).toContain(text);
    expect(html).not.toContain('确认选择');
    expect(html.substring(html.lastIndexOf('<button', html.indexOf('跳过本幕')), html.indexOf('跳过本幕'))).toContain('disabled');
    const confirm = await render(DirectorLedgerView, props, page => { page.deathChoice = '剧终结算'; });
    expect(confirm).toContain('确认选择');
  });
});

describe('商议、纸条和本幕建议', () => {
  it('还没开场就能商议和请求灵感，开场后换回剧情邀请', async () => {
    const empty = DirectorRuntimeStateSchema.parse({});
    const props = { ...director, runtime: empty, ledger: null, revId: null };
    const invitation = '还没开场也可以先跟我聊聊这局想玩什么感觉';
    const html = await render(DirectorPage, props);
    expect(html).toContain(invitation);
    expect(html).toContain('aria-label="和导演商议"');
    expect(html).toContain('生成灵感');
    const input = html.indexOf('aria-label="和导演商议"');
    expect(html.substring(html.lastIndexOf('<input', input), html.indexOf('>', input))).not.toContain('disabled');
    const send = vi.fn(), generate = vi.fn();
    const { page, nodes } = mount<{ question: string }>(interactive(DirectorCoCreate, 'DirectorCoCreate'), {
      runtime: empty, revId: null, busy: false, onSendDiscussion: send, onGenerateInspirations: generate,
    });
    const ideas = nodes().find(n => n.type === 'button' && n.children === '生成灵感')!;
    expect(ideas.props!.disabled).toBe(false);
    ideas.props!.onClick();
    expect(generate).toHaveBeenCalledOnce();
    page.question = ' 想玩一场轻松的冒险 ';
    nodes().find(n => n.type === 'form')!.props!.onSubmit(new Event('submit'));
    expect(send).toHaveBeenCalledExactlyOnceWith('想玩一场轻松的冒险');
    expect(page.question).toBe('');
    expect(await render(DirectorPage, { ...props, revId: 'opening' })).not.toContain(invitation);
  });

  it('导演口吻只出现在对话里，待确认区展示中性摘要，灵感展示公开依据', async () => {
    const html = await render(DirectorCoCreate, { runtime, busy: false });
    const [history, proposal] = html.split('<aside');
    expect(history).toContain('今晚能再见面吗？');
    expect(history).toContain('我替你把渡船留一会儿。');
    expect(history).not.toContain('末班船晚一刻开。');
    expect(proposal).toContain('末班船晚一刻开。');
    expect(proposal).not.toContain('我替你把渡船留一会儿。');
    expect(html).not.toContain('不应展示的历史摘要');
    for (const item of runtime.inspiration_candidates) expect(html).toContain('因果依据：' + item.public_reason);
  });

  it('已采纳的建议标明来源，可撤销，暂缓时不继续推荐', async () => {
    const state = DirectorRuntimeStateSchema.parse({
      adopted_oneshot_guide: { id: 'one', source: 'discussion', text: '等一等晚归的人。', adopted_at_rev_id: null },
      player_note: { snooze_rounds: 2 },
    });
    const html = await render(DirectorPage, { ...director, runtime: state });
    for (const text of ['商议构想', '等一等晚归的人。', '撤销', '还剩 2 轮']) expect(html).toContain(text);
    expect(html).not.toContain('暂缓 3 轮');
    expect(html).not.toContain('待确认的构想');
  });

  it('排戏时不发送，空白不发送，保存或清空纸条都保留灵感暂缓轮数', () => {
    const send = vi.fn(), save = vi.fn();
    const { page, update } = mount<{
      question: string; send: () => void; note: string; rounds: number; saveNote: (clear?: boolean) => void;
    }>(DirectorCoCreate, {
      runtime: DirectorRuntimeStateSchema.parse({ player_note: { snooze_rounds: 2 } }),
      busy: true, onSendDiscussion: send, onSaveNote: save,
    });
    page.question = ' 等等我 ';
    page.send();
    expect(send).not.toHaveBeenCalled();
    update({ busy: false });
    page.send();
    page.send();
    expect(send).toHaveBeenCalledExactlyOnceWith('等等我');
    page.note = '先别开船';
    page.rounds = 4;
    page.saveNote();
    page.saveNote(true);
    expect(save.mock.calls).toEqual([
      [{ text: '先别开船', remaining_rounds: 4, snooze_rounds: 2 }],
      [{ text: '', remaining_rounds: 0, snooze_rounds: 2 }],
    ]);
  });

  it('此刻页的导演建议和已采纳内容也遵守当前版本的保密名单', async () => {
    const revision = RevisionSchema.parse({
      chat_id: 'port', rev_id: 'branch', created_at: 1, floor: 1, snapshot: { entities: [friend, covert] },
    });
    for (const content of [
      { directorTopInspiration: { ...inspiration, public_reason: '暗桩就在岸边。' } },
      { directorAdoptedText: '让暗桩先走。' },
    ]) {
      const props = { ...now, directorEnabled: true, revision, ...content };
      expect(await render(NowPage, props)).not.toContain('暗桩');
      expect(await render(NowPage, { ...props, immersive: false })).toContain('暗桩');
    }
  });

  it('没有开启时完全隐藏本幕建议，开启后优先显示已采纳构想', async () => {
    const top = { ...inspiration, private_truth: '水下密道', private_reason: '不为人知的动机', evidence: [evidence] };
    const card = { ...now, directorTopInspiration: top };
    for (const props of [card, { ...card, directorEnabled: false, directorAdoptedText: '沿河走走。' }]) {
      const html = await render(NowPage, props);
      for (const text of ['本幕建议', '等待开场', '进入导演', inspiration.suggestion, '沿河走走。']) expect(html).not.toContain(text);
    }
    const on = { ...card, directorEnabled: true };
    const html = await render(NowPage, on);
    for (const text of ['本幕建议', '等待开场', top.title, top.suggestion, top.public_reason, '采纳', '换一条', '暂缓', '进入导演']) expect(html).toContain(text);
    for (const text of [top.private_truth, top.private_reason, evidence.quote, evidence.summary]) expect(html).not.toContain(text);
    const chosen = await render(NowPage, { ...on, directorAdoptedText: '沿河走走。', directorBusy: true });
    expect(chosen).toContain('沿河走走。');
    expect(chosen).toContain('排戏中…');
    expect(chosen).not.toContain(inspiration.suggestion);
  });
});
