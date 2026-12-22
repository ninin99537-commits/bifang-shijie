// 复查脚本：真的点一遍主要流程，确认状态变化与设计一致。
//   node preview/checks/flows.mjs
import { launch, sleep } from '../lib/cdp.mjs';

const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
  else console.log('  ✓ ' + msg);
};

const browser = await launch();
try {
  // ── 桌面：开关、导航、视角 ────────────────────────────────
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto(`${base}?tab=now&open=0`, { settleMs: 400 });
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
  await page.goto(`${base}?tab=now&open=1&immersive=0`, { settleMs: 400 });
  const expectH1 = { now: '此刻', characters: '人物', world: '世界', graph: '关系与记忆', trace: '轨迹与设置' };
  for (const [tab, title] of Object.entries(expectH1)) {
    await page.eval(`[...document.querySelectorAll('.ew-nav-btn')].find((b) => b.getAttribute('aria-label').startsWith('${title}')).click()`);
    await sleep(160);
    const h1 = await page.eval(`document.querySelector('.ew-main h1')?.textContent.trim()`);
    ok(h1 === title, `导航「${title}」→ 主区标题是「${h1}」`);
  }

  // ── 关系与记忆：选中、筛选、清除 ──────────────────────────
  await page.goto(`${base}?tab=graph&open=1&immersive=0`, { settleMs: 400 });
  const before = await page.eval(`document.querySelectorAll('.ew-mem').length`);
  await page.eval(`document.querySelector('.ew-mem-toggle').click()`);
  await sleep(150);
  ok(
    await page.eval(`!!document.querySelector('.ew-graph-side .ew-kv')`),
    '点一条记忆：右侧出现知情名单',
  );
  ok(
    await page.eval(`document.querySelectorAll('.ew-node.is-owner, .ew-node.is-fallible, .ew-node.is-mentioned').length > 0`),
    '点一条记忆：关系网有节点被高亮',
  );
  await page.eval(`document.querySelector('.ew-mem-toggle').click()`);
  await sleep(120);
  ok(
    await page.eval(`!document.querySelector('.ew-graph-side .ew-kv')`),
    '再点同一条：取消选中',
  );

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
    await page.eval(`document.querySelector('.ew-main .ew-empty')?.textContent.includes('暂无匹配记忆')`),
    '搜索无结果：给出空状态而不是空白',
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
  // ── 记忆卡片上的操作按钮：只改标记，不该顺带选中这条记忆 ──────
  await page.goto(`${base}?tab=graph&open=1&immersive=0`, { settleMs: 400 });
  await page.eval(`[...document.querySelectorAll('.ew-mem-actions .ew-btn')].find((b) => b.textContent.trim() === '铭刻').click()`);
  await sleep(400);
  ok(
    await page.eval(`!document.querySelector('.ew-graph-side .ew-kv')`),
    '点「铭刻」：不会顺带选中这条记忆',
  );
  ok(
    await page.eval(`[...document.querySelectorAll('.ew-mem-actions .ew-btn')].some((b) => b.textContent.trim() === '已铭刻')`),
    '点「铭刻」：按钮变成「已铭刻」',
  );

  await page.goto(`${base}?tab=characters&open=1&immersive=0`, { settleMs: 400 });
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
  await page.goto(`${base}?tab=trace&open=1&immersive=0`, { settleMs: 400 });
  for (const [idx, head] of [[1, '主接口'], [2, '更新规则'], [3, '快照'], [4, '运行记录']]) {
    await page.eval(`document.querySelectorAll('.ew-areas button')[${idx - 1}].click()`);
    await sleep(180);
    const h2 = await page.eval(`document.querySelector('.ew-main h2')?.textContent.trim()`);
    ok(h2 === head, `设置分区 ${idx} → 首个小节是「${h2}」`);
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

  // 轨迹：展开一条记录，预览按钮切换内容
  await page.eval(`document.querySelectorAll('.ew-areas button')[3].click()`);
  await sleep(180);
  await page.eval(`document.querySelector('.ew-trace > summary').click()`);
  await sleep(160);
  ok(await page.eval(`!!document.querySelector('.ew-trace[open] .ew-turn-log')`), '轨迹：展开后出现逐轮记录');
  await page.eval(`[...document.querySelectorAll('.ew-trace-body .ew-btn-sm')].find((b) => b.textContent.trim() === '书记员请求').click()`);
  await sleep(160);
  const pre = await page.eval(`document.querySelector('.ew-trace-body pre')?.textContent ?? ''`);
  ok(pre.length > 20, '轨迹：点预览按钮后出现请求内容');
  await page.close();

  // ── 手机：列表与详情二选一 ───────────────────────────────
  const m = await browser.newPage({ width: 390, height: 844, mobile: true });
  await m.goto(`${base}?tab=characters&open=1&immersive=0`, { settleMs: 400 });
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
  await s.goto(`${base}?tab=trace&open=1&immersive=0`, { settleMs: 400 });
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
