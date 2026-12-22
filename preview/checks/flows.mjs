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
    ok(h1 === title, `导航「${title}」→ 主区标题是「${h1}」`);
  }
  // 世界树：点开、收起，状态要跟着变
  await page.goto(`${base}?tab=world&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  await page.eval(`document.querySelector('.ew-tree-head').click()`);
  await sleep(150);
  ok(
    await page.eval(`document.querySelector('.ew-tree-head')?.getAttribute('aria-expanded') === 'true'`),
    '世界：地区/组织节点点开能展开',
  );
  await page.eval(`document.querySelector('.ew-tree-head').click()`);
  await sleep(150);
  ok(
    await page.eval(`document.querySelector('.ew-tree-head')?.getAttribute('aria-expanded') === 'false'`),
    '世界：再点一下能收起',
  );

  // ── 关系与记忆：关系网、知情泳道、选中、筛选、清除 ──────────
  await page.goto(`${base}?tab=graph&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  const before = await page.eval(`document.querySelectorAll('.ew-mem').length`);

  ok(
    await page.eval(`document.querySelector('.ew-net-node.is-center .ew-net-name')?.textContent.trim() === '你'`),
    '关系网：正中是你',
  );
  const net = await page.eval(`(() => ({
    nodes: document.querySelectorAll('button.ew-net-node').length,
    edges: document.querySelectorAll('.ew-net-edge').length,
    hot: document.querySelectorAll('.ew-net-edge.is-hot').length,
    lanes: document.querySelectorAll('.ew-lane').length,
    active: document.querySelector('.ew-mem-toggle[aria-current="true"]')?.textContent.trim() ?? '',
    canvas: Math.round(document.querySelector('.ew-net-canvas').getBoundingClientRect().width),
    panel: Math.round(document.querySelector('.ew-net-panel').getBoundingClientRect().width),
  }))()`);
  ok(net.nodes >= 1 && net.nodes <= 14, `关系网：一圈最多 14 个（当前 ${net.nodes}）`);
  ok(net.edges >= 1 && net.hot >= 1, `关系网：有连线，牵着中心的被点亮（共 ${net.edges} 条，点亮 ${net.hot} 条）`);
  ok(net.canvas <= 620, `关系网：画布有上限，不会撑爆（${net.canvas}px）`);
  ok(net.panel >= 240, `关系网：右侧面板不会被挤扁（${net.panel}px）`);
  ok(net.lanes === 4, '知情：四条泳道');
  ok(net.active.length > 0, '知情：一进来就选中最新一条记忆');

  // 点一个人：换成以他为中心，面板给出他的关系与知情
  await page.eval(`document.querySelectorAll('button.ew-net-node')[1].click()`);
  await sleep(220);
  ok(
    await page.eval(`!!document.querySelector('.ew-net-panel .ew-kv')`),
    '点一个人：换成以他为中心，面板出现「与你」的关系',
  );
  ok(
    await page.eval(`document.querySelector('.ew-net-node.is-center .ew-net-name')?.textContent.trim() !== '你'`),
    '点一个人：中心已经换成他',
  );
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-btn')].some((b) => b.textContent.trim() === '回到你')`),
    '点一个人：出现「回到你」',
  );
  await page.eval(`[...document.querySelectorAll('.ew-btn')].find((b) => b.textContent.trim() === '回到你').click()`);
  await sleep(220);
  ok(
    await page.eval(`document.querySelector('.ew-net-node.is-center .ew-net-name')?.textContent.trim() === '你'`),
    '点「回到你」：中心回到你',
  );

  // 点另一条记忆：当前记忆与知情分组跟着换
  const laneText = () =>
    page.eval(`[...document.querySelectorAll('.ew-lane')].map((l) => l.querySelector('.ew-lane-body').textContent.replace(/\\s+/g, '')).join('|')`);
  const firstActive = await page.eval(`document.querySelector('.ew-mem-toggle[aria-current="true"]')?.textContent.trim()`);
  const laneBefore = await laneText();
  await page.eval(`document.querySelectorAll('.ew-mem-toggle')[2].click()`);
  await sleep(220);
  const secondActive = await page.eval(`document.querySelector('.ew-mem-toggle[aria-current="true"]')?.textContent.trim()`);
  ok(secondActive !== firstActive, '点另一条记忆：当前记忆切换');
  ok((await laneText()) !== laneBefore, '点另一条记忆：知情分组跟着变');

  const typeSearch = (word) =>
    page.eval(`(() => { const i = document.querySelector('.ew-search .ew-input'); i.value = ${JSON.stringify(word)}; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await typeSearch('残账');
  await sleep(180);
  const filtered = await page.eval(`document.querySelectorAll('.ew-mem').length`);
  ok(filtered >= 1 && filtered < before, `搜索「残账」：${before} 条 → ${filtered} 条（命中且收窄）`);
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-mem .ew-mem-toggle')].every((b) => b.textContent.includes('残账'))`),
    '搜索结果：每一条都真的含有「残账」',
  );
  await typeSearch('这世上没有这个词');
  await sleep(180);
  ok((await page.eval(`document.querySelectorAll('.ew-mem').length`)) === 0, '搜索不存在的词：0 条');
  ok(
    await page.eval(`document.querySelector('.ew-main').textContent.includes('暂无匹配记忆')`),
    '搜索无结果：给出空状态而不是空白',
  );
  ok(
    await page.eval(`document.querySelector('.ew-main').textContent.includes('当前筛选下没有可看的记忆')`),
    '搜索无结果：知情卡片说的是「筛选下没有」而不是「还没有记忆」',
  );
  await typeSearch('残账');
  await sleep(180);
  ok(
    await page.eval(`document.querySelector('.ew-clear').classList.contains('is-on')`),
    '有输入时：清除按钮进入可点状态',
  );
  await page.eval(`document.querySelector('.ew-clear').click()`);
  await sleep(180);
  ok(
    (await page.eval(`document.querySelectorAll('.ew-mem').length`)) === before,
    '点清除：列表恢复',
  );
  ok(
    await page.eval(`!document.querySelector('.ew-clear').classList.contains('is-on')`),
    '清空后：清除按钮退回不可点状态',
  );

  // 沉浸见闻：隐藏信念结晶，且筛选不能停在「信念结晶」
  await page.eval(`(() => { const s = document.querySelector('.ew-toolbar .ew-select'); s.value = 'reflection'; s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await sleep(180);
  ok(
    (await page.eval(`document.querySelectorAll('.ew-mem').length`)) > 0,
    '上帝视角筛「信念结晶」：有条目',
  );
  await page.eval(`[...document.querySelectorAll('.ew-seg-btn')].find((b) => b.textContent.trim() === '沉浸见闻').click()`);
  await sleep(220);
  ok(
    (await page.eval(`document.querySelector('.ew-toolbar .ew-select').value`)) === 'all',
    '切到沉浸见闻：筛选自动退回「全部类型」',
  );
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-mem .ew-pill')].every((p) => p.textContent.trim() !== '信念结晶')`),
    '沉浸见闻下：列表里没有信念结晶',
  );

  // ── 人物：列表 → 详情 ───────────────────────────────────
  // ── 记忆卡片上的操作按钮：只改标记，不该顺带切换当前记忆 ──────
  await page.goto(`${base}?tab=graph&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  await page.eval(`document.querySelectorAll('.ew-mem-toggle')[2].click()`);
  await sleep(160);
  const activeBefore = await page.eval(`document.querySelector('.ew-mem-toggle[aria-current="true"]')?.textContent.trim()`);
  const pinnedBefore = await page.eval(`[...document.querySelectorAll('.ew-mem-actions .ew-btn')].filter((b) => b.textContent.trim() === '已铭刻').length`);
  await page.eval(`document.querySelectorAll('.ew-mem')[0].querySelector('.ew-mem-actions .ew-btn').click()`);
  await sleep(400);
  ok(
    (await page.eval(`document.querySelector('.ew-mem-toggle[aria-current="true"]')?.textContent.trim()`)) === activeBefore,
    '点记忆上的「铭刻」：不会顺带切换当前记忆',
  );
  const pinnedAfter = await page.eval(`[...document.querySelectorAll('.ew-mem-actions .ew-btn')].filter((b) => b.textContent.trim() === '已铭刻').length`);
  ok(
    pinnedAfter !== pinnedBefore,
    `点「铭刻」：铭刻数量变化（${pinnedBefore} → ${pinnedAfter}）`,
  );

  await page.goto(`${base}?tab=characters&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  await page.eval(`document.querySelectorAll('.ew-person')[1].click()`);
  await sleep(160);
  ok(
    await page.eval(`document.querySelector('.ew-person-detail h2')?.textContent.trim() === '林薇'`),
    '点第二个人物：详情切到林薇',
  );
  ok(
    await page.eval(`document.querySelectorAll('.ew-person')[1].getAttribute('aria-current') === 'true'`),
    '列表里当前人物带 aria-current',
  );

  // ── 设置：分区、开关、二次确认 ───────────────────────────
  await page.goto(`${base}?tab=trace&open=1&immersive=0${extraQuery}`, { settleMs: 400 });

  // 密钥眼睛：框内图标按钮，点了切换明文
  ok(
    await page.eval(`document.querySelectorAll('.ew-secret').length === 2`),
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

  for (const [idx, head] of [[1, '主接口'], [2, '更新规则'], [3, '快照'], [4, '运行记录']]) {
    await page.eval(`document.querySelectorAll('.ew-areas button')[${idx - 1}].click()`);
    await sleep(180);
    const h2 = await page.eval(`document.querySelector('.ew-main h2')?.textContent.trim()`);
    ok(h2.startsWith(head), `设置分区 ${idx} → 首个小节是「${h2}」`);
  }

  await page.eval(`document.querySelectorAll('.ew-areas button')[1].click()`);
  await sleep(180);
  const sw = await page.eval(`document.querySelector('.ew-switch').checked`);
  await page.eval(`document.querySelector('.ew-switch').click()`);
  await sleep(220);
  ok((await page.eval(`document.querySelector('.ew-switch').checked`)) !== sw, '开关：点击后状态翻转');

  await page.eval(`document.querySelectorAll('.ew-areas button')[2].click()`);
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
  await page.eval(`document.querySelectorAll('.ew-areas button')[3].click()`);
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
    page.eval(`(() => { const b = [...document.querySelectorAll('.ew-controls .ew-btn')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; b.click(); return true; })()`);
  await page.goto(`${base}?tab=characters&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
  ok(await ctl('锁定在做'), '人物：点「锁定在做」');
  await sleep(450);
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-kv .ew-pill')].some((p) => p.textContent.trim() === '已锁定')`),
    '人物：锁定后「在做」一行出现「已锁定」',
  );
  ok(await ctl('解除锁定'), '人物：按钮变成「解除锁定」');
  await sleep(450);
  ok(
    await page.eval(`![...document.querySelectorAll('.ew-kv .ew-pill')].some((p) => p.textContent.trim() === '已锁定')`),
    '人物：解除后标记消失',
  );
  ok(await ctl('休眠'), '人物：点「休眠」');
  await sleep(450);
  ok(
    await page.eval(`document.querySelector('.ew-person-head .ew-pill')?.textContent.trim() === '手动休眠'`),
    '人物：状态标签变成「手动休眠」',
  );
  ok(await ctl('唤醒'), '人物：按钮变成「唤醒」');
  await sleep(450);
  ok(
    await page.eval(`document.querySelector('.ew-person-head .ew-pill')?.textContent.trim() === '活跃'`),
    '人物：唤醒后回到「活跃」',
  );

  // ── 真的跑一轮推演 ───────────────────────────────────────
  // 假模型每步拖 500ms，「推演中」这个状态才抓得住（离线替身太快，一瞬间就跑完了）
  await page.goto(`${base}?tab=now&open=1&immersive=0&slow=500${extraQuery}`, { settleMs: 400 });
  await page.eval(`[...document.querySelectorAll('.ew-btn')].find((b) => b.textContent.trim() === '立即推演本楼').click()`);
  await sleep(200);
  ok(
    await page.eval(`!!document.querySelector('.ew-head .ew-btn-danger') && document.querySelector('.ew-head .ew-btn-primary').textContent.includes('推演中')`),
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
    await m.eval(`getComputedStyle(document.querySelector('.ew-person-detail')).display === 'none'`),
    '手机：默认只显示人物列表',
  );
  await m.eval(`document.querySelectorAll('.ew-person')[1].click()`);
  await sleep(200);
  ok(
    await m.eval(`getComputedStyle(document.querySelector('.ew-people-list')).display === 'none' &&
      getComputedStyle(document.querySelector('.ew-person-detail')).display !== 'none'`),
    '手机：选中后列表隐藏、详情显示',
  );
  await m.eval(`document.querySelector('.ew-back').click()`);
  await sleep(200);
  ok(
    await m.eval(`getComputedStyle(document.querySelector('.ew-people-list')).display !== 'none'`),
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
