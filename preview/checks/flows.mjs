// 复查脚本：真的点一遍主要流程，确认状态变化与设计一致。
//   node preview/checks/flows.mjs
import { launch, sleep } from '../lib/cdp.mjs';

const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const extraQuery = process.env.PREVIEW_QUERY ? `&${process.env.PREVIEW_QUERY}` : '';
const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
  else console.log('  ✓ ' + msg);
};

const browser = await launch();
try {
  // ── 桌面：开关、导航、视角 ────────────────────────────────
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto(`${base}?tab=now&open=0${extraQuery}`, { settleMs: 400 });
  ok(await page.eval(`!document.querySelector('.ew-shell')`), '初始关闭：没有工作台');
  await page.eval(`document.querySelector('.ew-orb').click()`);
  await sleep(200);
  ok(await page.eval(`!!document.querySelector('.ew-shell')`), '点悬浮球：工作台打开');
  ok(
    await page.eval(`document.activeElement === document.querySelector('.ew-shell')`),
    '打开后焦点落在对话框本身',
  );

  // 点面板内部不关闭，点遮罩关闭
  await page.eval(`(() => { const s = document.querySelector('.ew-shell'); const r = s.getBoundingClientRect(); return [r.left + 40, r.top + 40]; })()`);
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 300, y: 300, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 300, y: 300, button: 'left', clickCount: 1 });
  await sleep(150);
  ok(await page.eval(`!!document.querySelector('.ew-shell')`), '点面板内部：不会误关');
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 6, y: 6, button: 'left', clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 6, y: 6, button: 'left', clickCount: 1 });
  await sleep(200);
  ok(await page.eval(`!document.querySelector('.ew-shell')`), '点遮罩空白处：工作台收起');
  ok(
    await page.eval(`document.activeElement?.classList.contains('ew-orb')`),
    '收起后焦点回到悬浮球',
  );

  // 导航：五页各有一个 h1
  await page.goto(`${base}?tab=now&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  const expectH1 = { now: '此刻', characters: '人物', world: '世界', graph: '关系与记忆', trace: '轨迹与设置' };
  for (const [tab, title] of Object.entries(expectH1)) {
    await page.eval(`[...document.querySelectorAll('.ew-nav-btn')].find((b) => b.getAttribute('aria-label').startsWith('${title}')).click()`);
    await sleep(160);
    const h1 = await page.eval(`document.querySelector('.ew-main h1')?.textContent.trim()`);
    ok(tab === 'now' ? /第\d+天\s+\d+:\d+/.test(h1) : h1 === title, `导航「${title}」→ 主区标题是「${h1}」`);
  }
  const click = async (selector, label = '') => {
    const found = await page.eval(([sel, text]) => {
      const el = [...document.querySelectorAll(sel)].find((n) => n.textContent.trim().startsWith(text));
      if (!el || el.disabled) return false;
      el.click();
      return true;
    }, [selector, label]);
    ok(found, '点击 ' + (label || selector));
    await sleep(200);
  };
  const tab = (text) => click('.ew-main [role=tab]', text);
  const navigate = (name) => page.goto(base + '?tab=' + name + '&open=1&immersive=0' + extraQuery, { settleMs: 500 });

  await navigate('world');
  await tab('地区层级');
  await click('.ew-dir-item:not(.is-active)');
  ok(await page.eval(() => {
    const name = document.querySelector('.ew-dir-item.is-active .ew-dir-name')?.textContent.trim();
    return !!name && document.querySelector('.ew-dir-detail')?.getAttribute('aria-label')?.includes(name);
  }), '地区目录切换后详情与选中项一致');
  await tab('组织势力');
  ok(await page.eval(() => !!document.querySelector('.ew-dir-detail')), '组织显示详情');
  await tab('传闻线索');
  ok(await page.eval(() => {
    const text = document.querySelector('.ew-main').innerText;
    return text.split('渡口货单的缺页').length === 2 && text.includes('少了第三页') && text.includes('夹在药方底册里');
  }), '同名线索合为一个标题，上帝视角分开显示已知事实与秘密');
  await click('.ew-main [aria-label="幕后保密"] button', '编辑');
  ok(await page.eval(() => [...document.querySelectorAll('.ew-edit-box input')].some(el => el.value === '夹在药方底册里')), '保密部分可单独编辑');
  await page.eval(() => __pv.immersive(true));
  ok(await page.eval(() => {
    const text = document.querySelector('.ew-main').innerText;
    return text.includes('少了第三页') && !text.includes('夹在药方底册里') && !document.querySelector('.ew-edit-box');
  }), '切换见闻后没有秘密正文或未关的保密编辑框');
  await page.eval(() => __pv.immersive(false));
  await tab('暗线与约定');
  const editPromise = () => click('.ew-card:last-child .ew-soft-box button', '编辑');
  const setDeadline = async (type, value) => page.eval(([kind, val]) => {
    const field = document.querySelector(`form.ew-edit-box input[type="${kind}"]`);
    field.value = val;
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }, [type, value]);
  const deadlineText = () => page.eval(() => document.querySelector('.ew-card:last-child .ew-soft-box')?.textContent);
  await editPromise();
  await setDeadline('number', '7');
  await setDeadline('time', '16:05');
  await click('form.ew-edit-box button', '保存');
  ok((await deadlineText()).includes('第7天 16:05'), '改期保存到明确的剧情日和分钟');
  await editPromise();
  await click('form.ew-edit-box button', '清除日期和时间');
  ok(await page.eval(() => document.querySelector('form.ew-edit-box input[type=time]').disabled), '清除日期后不能残留单独钟点');
  await click('form.ew-edit-box button', '取消');
  ok((await deadlineText()).includes('第7天 16:05'), '取消清除保留旧期限');
  await editPromise();
  await click('form.ew-edit-box button', '清除日期和时间');
  await click('form.ew-edit-box button', '保存');
  const cleared = await deadlineText();
  ok(!cleared.includes('16:05') && cleared.includes('第5天'), '清除判定日期后仍显示立约原话');
  await page.goto(base + '?tab=world&open=1&immersive=0&calendar=1', { settleMs: 450 });
  await tab('暗线与约定');
  await editPromise();
  await setDeadline('date', '2028-02-29');
  await setDeadline('time', '00:00');
  await click('form.ew-edit-box button', '保存');
  ok((await deadlineText()).includes('2028-02-29 00:00'), '截止日期支持公历闰日和零点');

  await navigate('now');
  await tab('主角近况');
  await click('.ew-main button', '改近况');
  const variables = '.ew-edit-box details';
  ok(await page.eval(sel => !document.querySelector(sel), variables), '没有楼层变量时不显示关联入口');
  const setResource = (index, name, value) => page.eval(([i, key, val]) => {
    for (const [label, text] of [['资源名称', key], ['资源余量', val]]) {
      const el = document.querySelector(`[aria-label="${label} ${i}"]`);
      el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }, [index, name, value]);
  const invalidProfile = () => page.eval(() => document.querySelector('.ew-edit-box button[type=submit]').disabled);
  await click('.ew-main button', '添加资源');
  ok(await invalidProfile(), '资源未填完整时不能误保存');
  await setResource(1, '口粮', '两份');
  await click('.ew-main button', '添加资源');
  await setResource(2, ' 口粮 ', '三份');
  ok(await invalidProfile(), '去掉空格后同名的两项须明确区分');
  await setResource(2, '燃料', '0');
  await click('.ew-main button', '保存主角近况');
  const storyRows = () => page.eval(() => [...document.querySelectorAll('.ew-main .ew-kv-row')]
    .map(el => el.textContent.trim()).join('|'));
  ok((await storyRows()).includes('口粮两份|燃料0'), '无楼层变量也可逐项记资源，零值有效');
  await click('.ew-main button', '改近况');
  await setResource(1, '口粮', '一份');
  await click('[aria-label="移除资源 燃料"]');
  await click('.ew-main button', '取消');
  ok((await storyRows()).includes('口粮两份|燃料0'), '取消修改和移除不动原记录');
  await click('.ew-main button', '改近况');
  await setResource(1, '备用口粮', '一份');
  await click('[aria-label="移除资源 燃料"]');
  await click('.ew-main button', '保存主角近况');
  ok((await storyRows()).includes('备用口粮一份') && !(await storyRows()).includes('燃料'), '逐项改名和移除后可保存');
  await page.goto(base + '?tab=now&open=1&immersive=0&variables=1', { settleMs: 120 });
  await tab('主角近况');
  await click('.ew-main button', '改近况');
  await sleep(350);
  ok(await page.eval(() => !!document.querySelector('.ew-edit-box button[type=submit]')), '启动补读同一回复时保留近况草稿');
  await click('.ew-main button', '取消');
  const toggleField = async () => {
    await click('.ew-main button', '改近况');
    await click(variables + ' summary', '关联楼层变量');
    await click(variables + ' input[type=checkbox]');
  };
  const saveProfile = async () => {
    await click('.ew-main button', '保存主角近况');
    return page.eval(() => document.querySelector('.ew-main')?.textContent ?? '');
  };
  const savedSilver = () => page.eval(() => [...document.querySelectorAll('.ew-main .ew-kv-row')]
    .find(row => row.textContent.includes('行囊 / 银两'))?.querySelector('.ew-kv-v')?.textContent);
  await toggleField();
  ok(await page.eval(() => document.querySelector('.ew-edit-box').textContent.includes('旧记载有银两十两、干粮三份')),
    '编辑时可核对旧备注原文');
  await setResource(2, '干粮', '四份');
  await click('.ew-main .ew-mode-btn', '重要物品');
  ok(await page.eval(() => !document.querySelector('#ew-proto-identity')?.getClientRects().length), '看物品时不显示近况编辑框');
  await click('.ew-main .ew-mode-btn', '近况档案');
  await tab('待接续');
  await tab('主角近况');
  ok(await page.eval(() => document.querySelector('[aria-label="资源余量 2"]')?.value === '四份' &&
    !!document.querySelector('.ew-edit-box details input:checked')), '同一回复内翻看物品和待接续后保留草稿与勾选');
  await click('.ew-main button', '取消');
  await toggleField();
  const linked = await saveProfile();
  ok(await savedSilver() === '0' && !linked.includes('行囊 / 干粮') && !linked.includes('十两'),
    '银两只用已选数字，保留零值，隐藏旧备注');
  ok(linked.includes('干粮') && linked.includes('三份'), '未关联的干粮保留剧情记录');
  await click('.ew-main button', '改近况');
  await setResource(1, '干粮', '两份');
  const edited = await saveProfile();
  ok(await savedSilver() === '0' && edited.includes('两份') && !edited.includes('三份'), '关联期间可单独修改剧情资源');
  await toggleField();
  const released = await saveProfile();
  ok(await savedSilver() === '0' && !released.includes('关联楼层变量') && !released.includes('十两'),
    '解除关联后沿用最新值，交给剧情继续记录');
  const supplies = { 清水: [4], 药包: [0], 盐: [2], 干饼: [1] };
  await page.eval(items => {
    TavernHelper.getVariables = () => ({ stat_data: { 行囊: { 银两: [0], ...items, 干粮: 6 } } });
  }, supplies);
  await click('.ew-main button', '改近况');
  ok(await page.eval(sel => {
    const fields = document.querySelectorAll(sel + ' input[type=checkbox]');
    return fields.length === 6 && [...fields].every(field => !field.checked);
  }, variables), '本楼只有状态数据时可以手选数值，默认不勾选');
  await click('.ew-main button', '取消');
  await toggleField();
  for (const name of Object.keys(supplies)) await click(variables + ' label', '行囊 / ' + name);
  await page.eval(items => {
    TavernHelper.getVariables = () => ({
      display_data: { 行囊: { 银两: ['0->84 '], ...items, 干粮: [50] } },
      stat_data: { 行囊: { 银两: [84] } },
    });
  }, supplies);
  await saveProfile();
  ok(await savedSilver() === '84', '变量晚于编辑框到达时，保存最新值');
  await page.eval(items => {
    TavernHelper.getVariables = () => ({
      display_data: { 行囊: { 银两: ['84->0 (付清船费)'], ...items, 干粮: [50] } },
      stat_data: { 行囊: { 银两: [0], ...items, 干粮: [50], 暗袋: [7] } },
    });
  }, supplies);
  await click('.ew-main button', '改近况');
  await click(variables + ' summary', '关联楼层变量');
  ok(await page.eval(sel => {
    const list = document.querySelector(sel);
    const chosen = [...list.querySelectorAll('input:checked')].map(el => el.closest('label').textContent.trim());
    return chosen.length === 5 && ['银两 · 0', '清水 · 4', '药包 · 0', '盐 · 2', '干饼 · 1']
      .every(item => chosen.includes('行囊 / ' + item)) && !list.textContent.includes('暗袋');
  }, variables), '重开编辑框时五项勾选保留，银两更新为零，其余四项不变，不列出隐藏项');
  await click('.ew-main button', '取消');
  ok(await savedSilver() === '84', '取消编辑后仍显示已保存的数值');
  await click('.ew-main button', '改近况');
  const updated = await saveProfile();
  ok(await savedSilver() === '0' && !updated.includes('行囊 / 干粮'), '保存后只更新已选变量');
  await toggleField();
  await page.eval(() => {
    SillyTavern.getContext().chat[14].swipe_id = 1;
    __pv.emit('message_swiped', 14);
    [...document.querySelectorAll('.ew-main button')].find(b => b.textContent.includes('保存主角近况')).click();
  });
  await sleep(400);
  ok(await page.eval(() => document.querySelector('.ew-status-text')?.textContent.includes('未保存')),
    '切换前一楼回复与保存同时发生，旧表单不能写入分支');

  await navigate('graph');
  ok(await page.eval(() => document.querySelectorAll('.ew-rel-node').length > 1 &&
    !!document.querySelector('.ew-rel-svg line, .ew-rel-svg path')), '关系图有人物和连线');
  await click('.ew-mode-btn', '双向箭头');
  ok(await page.eval(() => document.querySelector('.ew-mode-btn.is-active')?.textContent.trim() === '双向箭头'), '切换关系图模式');
  // 预览档的四人都只写了对主角的态度，不能凭空补四支返向箭头。
  const singleDirection = selector => page.eval(sel => {
    const svg = document.querySelector(sel);
    const labels = [...svg.querySelectorAll('text')].map(n => n.textContent.trim());
    const peers = svg.querySelectorAll('.ew-rel-node').length - 1;
    return peers > 0 && svg.querySelectorAll('line[marker-end]').length === peers &&
      labels.filter(t => t.startsWith('←')).length === peers && !labels.some(t => t.startsWith('→'));
  }, selector);
  ok(await singleDirection('.ew-rel-svg'), '单向记录只画实际存在的箭头');
  await click('.ew-rel-mode-bar button', '⤢ 全屏');
  ok(await singleDirection('.ew-zoom-modal .ew-rel-svg'), '全屏图也不虚构主角的态度');
  await click('.ew-zoom-foot button', '完成');
  await click('.ew-rel-pair-card');
  ok(await page.eval(() => document.querySelectorAll('.ew-edit-box .ew-soft-box').length === 1 &&
    document.querySelector('.ew-edit-box').textContent.includes('另一方向暂无记录')), '关系详情标明缺失方向');
  await click('.ew-edit-box button', '以');
  await click('button', '回「你」');
  await tab('统一记忆库');
  const count = () => page.eval(() => document.querySelectorAll('.ew-mem-card').length);
  const before = await count();
  ok(before > 1, '记忆库有多条记忆');
  const filter = async (selector, value, event) => {
    await page.eval(([sel, val, type]) => {
      const el = document.querySelector(sel);
      el.value = val;
      el.dispatchEvent(new Event(type, { bubbles: true }));
    }, [selector, value, event]);
    await sleep(450);
  };
  await filter('[aria-label="搜索记忆"]', '绝不存在的测试记忆', 'input');
  ok((await count()) === 0, '记忆搜索排除未命中项');
  await click('[aria-label="清空搜索"]');
  await sleep(300);
  ok((await count()) === before, '清空搜索后恢复列表');
  const dialogue = '柳青：要是货对不上呢？\n秦川：退押金。运费我出。';
  const quoteField = '.ew-edit-box textarea[placeholder*="每行一句"]';
  await click('.ew-slide-head button', '+ 补录');
  await filter('.ew-edit-box input[placeholder="一句话概括发生了什么"]', '两人谈妥验货条件', 'input');
  await filter(quoteField, dialogue, 'input');
  await click('.ew-edit-box button', '保存补录');
  await filter('[aria-label="搜索记忆"]', '秦川：退押金', 'input');
  ok(await page.eval(text => {
    const quote = document.querySelector('.ew-mem-card .ew-voice');
    return quote?.textContent === text && getComputedStyle(quote).whiteSpace === 'pre-wrap';
  }, dialogue), '按回答者查找手动补录的多句原话，保留分行');
  await click('.ew-mem-act-btn', '改');
  ok(await page.eval(sel => document.querySelector(sel)?.value, quoteField) === dialogue, '编辑时保留原话和换行');
  const editedDialogue = dialogue + '\n柳青：成交。';
  await filter(quoteField, editedDialogue, 'input');
  await click('.ew-edit-box button', '保存');
  await click('.ew-mem-toggle');
  ok(await page.eval(text => document.querySelector('.ew-soft-box .ew-voice')?.textContent === text, editedDialogue),
    '知情链显示编辑后的完整对话');
  await tab('统一记忆库');
  await click('[aria-label="清空搜索"]');
  await sleep(300);
  const second = '.ew-mem-card:not(.is-active)';
  const wasPinned = await page.eval(() => document.querySelector('.ew-mem-card:not(.is-active) .ew-mem-act-btn')?.classList.contains('is-on'));
  await click(second + ' .ew-mem-act-btn');
  ok(await page.eval((old) => document.querySelector('.ew-mem-card:not(.is-active) .ew-mem-act-btn')?.classList.contains('is-on') === !old, wasPinned), '铭刻只切换标记，不切换到知情链');
  await click(second + ' .ew-mem-toggle');
  ok(await page.eval(() => document.querySelectorAll('.ew-lane-dot').length === 4), '选择记忆后展示四档知情分组');
  await tab('统一记忆库');
  await filter('[aria-label="按类型筛选"]', 'reflection', 'change');
  ok(await page.eval(() => document.querySelector('[aria-label="按类型筛选"]').value === 'reflection'), '上帝视角允许筛选反思');
  await click('button[title*="切回沉浸"]');
  ok(await page.eval(() => document.querySelector('[aria-label="按类型筛选"]').value === 'all' &&
    document.querySelector('option[value="reflection"]').disabled), '沉浸模式重置并禁用反思筛选');
  await tab('知情链');
  ok(await page.eval(() => !document.querySelector('.ew-lane-dot')), '沉浸模式隐藏全员知情分组');

  // ── 设置：分区、开关、二次确认 ───────────────────────────
  await page.goto(`${base}?tab=trace&open=1&immersive=0${extraQuery}`, { settleMs: 400 });

  // 密钥眼睛：框内图标按钮，点了切换明文
  ok(
    await page.eval(`['ew-llm-key', 'ew-emb-key'].every(id => document.getElementById(id)?.closest('.ew-secret')?.querySelector('.ew-infield'))`),
    '密钥：主接口与向量接口各有一个框内眼睛',
  );
  ok(await page.eval(`document.querySelector('#ew-llm-key').type === 'password'`), '密钥：默认遮蔽');
  const eye = await page.eval(`(() => {
    const b = document.querySelector('.ew-secret .ew-infield');
    const r = b.getBoundingClientRect();
    const i = document.querySelector('#ew-llm-key').getBoundingClientRect();
    return {
      inside: r.left >= i.left && r.right <= i.right + 1 && r.top >= i.top - 1 && r.bottom <= i.bottom + 1,
      label: b.getAttribute('aria-label'),
    };
  })()`);
  ok(eye.inside, '密钥眼睛：整个按钮落在输入框内');
  ok(eye.label === '显示密钥', '密钥眼睛：默认提示「显示密钥」');
  await page.eval(`document.querySelector('.ew-secret .ew-infield').click()`);
  await sleep(160);
  ok(await page.eval(`document.querySelector('#ew-llm-key').type === 'text'`), '点眼睛：密钥变成明文');
  ok(
    await page.eval(`document.querySelector('.ew-secret .ew-infield').getAttribute('aria-label') === '隐藏密钥'`),
    '点眼睛：提示变成「隐藏密钥」',
  );
  ok(
    await page.eval(`document.querySelector('.ew-secret .ew-infield').classList.contains('is-revealed')`),
    '点眼睛：图标补上斜线',
  );
  ok(
    await page.eval(`document.querySelector('#ew-emb-key').type === 'password'`),
    '两个眼睛互相独立：向量密钥仍遮蔽',
  );
  await page.eval(`document.querySelector('.ew-secret .ew-infield').click()`);
  await sleep(160);
  ok(await page.eval(`document.querySelector('#ew-llm-key').type === 'password'`), '再点眼睛：密钥重新遮蔽');

  // 状态栏：提示可以关掉
  await page.eval(`[...document.querySelectorAll('.ew-btn')].find((b) => b.textContent.trim() === '保存主接口').click()`);
  await sleep(220);
  ok(
    await page.eval(`document.querySelector('.ew-status-text')?.textContent.includes('已保存')`),
    '保存后：状态栏出现结果提示',
  );
  await page.eval(`document.querySelector('.ew-status-x').click()`);
  await sleep(200);
  ok(await page.eval(`!document.querySelector('.ew-status')`), '点关闭：状态栏消失');

  for (const [idx, head] of [[1, '主接口'], [2, '全局总开关'], [3, '快照'], [4, '运行记录']]) {
    await page.eval(`document.querySelectorAll('.ew-main [role=tab]')[${idx - 1}].click()`);
    await sleep(180);
    const h2 = await page.eval(`document.querySelector('.ew-main h2')?.textContent.trim()`);
    ok(h2.startsWith(head), `设置分区 ${idx} → 首个小节是「${h2}」`);
  }

  await page.eval(`document.querySelectorAll('.ew-main [role=tab]')[1].click()`);
  await sleep(180);
  const sw = await page.eval(`document.querySelector('.ew-set-body .ew-switch').checked`);
  await page.eval(`document.querySelector('.ew-set-body .ew-switch').click()`);
  await sleep(220);
  ok((await page.eval(`document.querySelector('.ew-set-body .ew-switch').checked`)) !== sw, '开关：点击后状态翻转');

  await page.eval(() => document.querySelector('.ew-set-body .ew-switch').click());
  await sleep(300);
  ok((await page.eval(() => document.querySelector('.ew-set-body .ew-switch').checked)) === sw, '恢复原有开关状态');

  await page.eval(`document.querySelectorAll('.ew-main [role=tab]')[2].click()`);
  await sleep(180);
  const dangerLabels = () =>
    page.eval(`[...document.querySelectorAll('.ew-danger button')].map((b) => b.textContent.trim())`);
  const dangerBefore = await dangerLabels();
  await page.eval(`[...document.querySelectorAll('.ew-danger button')].find((b) => b.textContent.trim() === '清理孤儿分支').click()`);
  await sleep(160);
  const gcLabels = await dangerLabels();
  ok(
    gcLabels.includes('确认清理') && gcLabels.includes('取消') && !gcLabels.includes('清理孤儿分支'),
    `清理孤儿分支：第一次点击只出确认与取消（${gcLabels.join(' / ')}）`,
  );
  await page.eval(`[...document.querySelectorAll('.ew-danger button')].find((b) => b.textContent.trim() === '取消').click()`);
  await sleep(160);
  ok((await dangerLabels()).join('|') === dangerBefore.join('|'), '清理孤儿分支：取消后回到原样');
  await page.eval(`[...document.querySelectorAll('.ew-danger button')].find((b) => b.textContent.trim() === '清空本聊').click()`);
  await sleep(160);
  const dangerAfter = await dangerLabels();
  ok(
    dangerAfter.includes('确认清空本聊') &&
      dangerAfter.includes('取消') &&
      !dangerAfter.includes('清空本聊') &&
      dangerAfter.length === dangerBefore.length + 1,
    `危险操作：第一次点击只出确认与取消（${dangerBefore.join(' / ')} → ${dangerAfter.join(' / ')}）`,
  );
  await page.eval(`[...document.querySelectorAll('.ew-danger button')].find((b) => b.textContent.trim() === '取消').click()`);
  await sleep(160);
  ok(
    (await dangerLabels()).join('|') === dangerBefore.join('|'),
    '危险操作：取消后回到原样',
  );

  // 换页从页首开始
  await page.goto(`${base}?tab=graph&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  await page.eval(`(() => { const m = document.querySelector('.ew-main'); m.scrollTop = 600; })()`);
  await sleep(120);
  await page.eval(`[...document.querySelectorAll('.ew-nav-btn')].find((b) => b.getAttribute('aria-label').startsWith('世界')).click()`);
  await sleep(250);
  ok((await page.eval(`document.querySelector('.ew-main').scrollTop`)) === 0, '换页：主区滚动位置归零');

  // 轨迹：展开一条记录，预览按钮切换内容
  await page.goto(`${base}?tab=trace&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  await page.eval(`document.querySelectorAll('.ew-main [role=tab]')[3].click()`);
  await sleep(180);
  await page.eval(`document.querySelector('.ew-trace > summary').click()`);
  await sleep(160);
  ok(await page.eval(`!!document.querySelector('.ew-trace[open] .ew-turn-log')`), '轨迹：展开后出现逐轮记录');
  await page.eval(`[...document.querySelectorAll('.ew-trace-body .ew-btn-sm')].find((b) => b.textContent.trim() === '书记员请求').click()`);
  await sleep(160);
  const pre = await page.eval(`document.querySelector('.ew-trace-body pre')?.textContent ?? ''`);
  ok(pre.length > 20, '轨迹：点预览按钮后出现请求内容');
  // ── 人物：锁定、休眠 ───────────────────────────────────
  const ctl = (label) =>
    page.eval(`(() => { const b = [...document.querySelectorAll('.ew-dir-detail .ew-btn')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
  await page.goto(`${base}?tab=characters&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  await click('.ew-person-title-row button', '管理');
  ok(await ctl('锁定在做'), '人物：点「锁定在做」');
  await sleep(450);
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-kv-list .ew-pill')].some((p) => p.textContent.trim() === '已锁')`),
    '人物：锁定后「在做」一行出现「已锁」',
  );
  ok(await ctl('解除锁定'), '人物：按钮变成「解除锁定」');
  await sleep(450);
  ok(
    await page.eval(`![...document.querySelectorAll('.ew-kv-list .ew-pill')].some((p) => p.textContent.trim() === '已锁')`),
    '人物：解除后标记消失',
  );
  ok(await ctl('休眠'), '人物：点「休眠」');
  await sleep(450);
  ok(
    await page.eval(`document.querySelector('.ew-person-head-main .ew-pill')?.textContent.trim() === '手动休眠'`),
    '人物：状态标签变成「手动休眠」',
  );
  ok(await ctl('唤醒'), '人物：按钮变成「唤醒」');
  await sleep(450);
  ok(
    await page.eval(`document.querySelector('.ew-person-head-main .ew-pill')?.textContent.trim() === '活跃'`),
    '人物：唤醒后回到「活跃」',
  );

  // ── 真的跑一轮推演 ───────────────────────────────────────
  // 假模型每步拖 500ms，「推演中」这个状态才抓得住（离线替身太快，一瞬间就跑完了）
  await page.goto(`${base}?tab=now&open=1&immersive=0&slow=500${extraQuery}`, { settleMs: 400 });
  await page.eval(`[...document.querySelectorAll('.ew-btn')].find((b) => b.textContent.trim() === '推演').click()`);
  await sleep(200);
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-main button')].some(b => b.textContent.trim() === '中断') && [...document.querySelectorAll('.ew-main button')].some(b => b.textContent.includes('推演中'))`),
    '推演中：主按钮变成「推演中…」并出现「中断」',
  );
  let runStatus = '';
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    runStatus = await page.eval(`document.querySelector('.ew-status-text')?.textContent.trim() ?? ''`);
    if (/已完成|失败/.test(runStatus)) break;
  }
  ok(/已完成/.test(runStatus), `推演跑完：状态栏显示「${runStatus}」`);
  ok(await page.eval(`!!document.querySelector('.ew-focus .ew-lead')`), '推演跑完：此刻页有焦点句');
  await page.close();

  // ── 手机：列表与详情二选一 ───────────────────────────────
  const m = await browser.newPage({ width: 390, height: 844, mobile: true });
  await m.goto(`${base}?tab=characters&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  ok(
    await m.eval(`getComputedStyle(document.querySelector('.ew-dir-detail')).display === 'none'`),
    '手机：默认只显示人物列表',
  );
  await m.eval(`document.querySelectorAll('.ew-dir-item')[1].click()`);
  await sleep(200);
  ok(
    await m.eval(`getComputedStyle(document.querySelector('.ew-dir-side')).display === 'none' &&
      getComputedStyle(document.querySelector('.ew-dir-detail')).display !== 'none'`),
    '手机：选中后列表隐藏、详情显示',
  );
  await m.eval(`document.querySelector('.ew-dir-mobile-bar button').click()`);
  await sleep(200);
  ok(
    await m.eval(`getComputedStyle(document.querySelector('.ew-dir-side')).display !== 'none'`),
    '手机：点「返回列表」回到列表',
  );
  await m.close();

  // ── 跨端同步：冲突时不允许静默覆盖 ───────────────────────
  const s = await browser.newPage({ width: 1440, height: 900 });
  await s.goto(`${base}?tab=trace&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  const clickBtn = (text) =>
    s.eval(`(() => { const b = [...document.querySelectorAll('.ew-btn')].find((x) => x.textContent.trim() === ${JSON.stringify(text)}); if (!b) return false; b.click(); return true; })()`);
  const pageText = () => s.eval(`document.querySelector('.ew-main').textContent.replace(/\\s+/g, ' ')`);
  const syncButtons = () =>
    s.eval(`[...document.querySelectorAll('.ew-set-body .ew-btn')].map((b) => b.textContent.trim())`);

  await clickBtn('推送到远端');
  await sleep(700);
  ok((await pageText()).includes('已推送'), '同步：第一次推送成功');
  ok(await s.eval(`__pv.remote.diverge()`), '同步：远端被另一台设备改写（造出分叉）');

  await clickBtn('推送到远端');
  await sleep(700);
  const conflictText = await pageText();
  ok(conflictText.includes('为防静默覆盖'), '同步：检测到分叉，停止推送并说明原因');
  ok(
    (await syncButtons()).includes('强制覆盖远端') && (await syncButtons()).includes('以远端为准'),
    '同步：给出「以远端为准」与「强制覆盖远端」两条路',
  );

  await clickBtn('强制覆盖远端');
  await sleep(200);
  const afterAsk = await syncButtons();
  ok(
    afterAsk.includes('确认覆盖远端') && afterAsk.includes('取消') && !afterAsk.includes('强制覆盖远端'),
    '同步：强制覆盖需要再确认一次',
  );
  await clickBtn('取消');
  await sleep(200);
  ok((await syncButtons()).includes('强制覆盖远端'), '同步：取消后回到未确认状态');

  await clickBtn('强制覆盖远端');
  await sleep(200);
  await clickBtn('确认覆盖远端');
  await sleep(800);
  const afterForce = await pageText();
  ok(afterForce.includes('已推送') && !afterForce.includes('为防静默覆盖'), '同步：确认后覆盖成功，冲突提示消失');
  await s.close();
} finally {
  await browser.close();
}

console.log(fails.length ? `\n!! ${fails.length} 项不符：\n  ` + fails.join('\n  ') : '\n交互流程：全部符合');
if (fails.length) process.exitCode = 1;
