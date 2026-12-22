// 复查脚本：实际渲染出来的文字对比度、被悄悄截断的文字、放大后的布局。
//   node preview/checks/contrast.mjs
import { launch, sleep } from '../lib/cdp.mjs';

const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const extraQuery = process.env.PREVIEW_QUERY ? `&${process.env.PREVIEW_QUERY}` : '';
const TABS = ['now', 'characters', 'world', 'graph', 'trace'];

// 逐个文字节点算对比度：背景取第一个不透明的祖先色
const CONTRAST = `(() => {
  const out = [];
  const root = document.querySelector('#elsewhere-world-root');
  const shell = document.querySelector('.ew-shell');
  if (!shell) return ['!! 工作台没渲染'];
  const parse = (c) => {
    const m = c.match(/rgba?\\(([^)]+)\\)/);
    if (!m) return null;
    const p = m[1].split(',').map((x) => parseFloat(x));
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = (c) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
  };
  const over = (fg, bg) => ({
    r: fg.r * fg.a + bg.r * (1 - fg.a),
    g: fg.g * fg.a + bg.g * (1 - fg.a),
    b: fg.b * fg.a + bg.b * (1 - fg.a),
    a: 1,
  });
  const bgOf = (el) => {
    let acc = null;
    for (let p = el; p && p !== document.documentElement; p = p.parentElement) {
      const c = parse(getComputedStyle(p).backgroundColor);
      if (!c || c.a === 0) continue;
      acc = acc ? over(acc, c) : c;
      if (c.a >= 1) return acc;
    }
    return acc ?? { r: 0, g: 0, b: 0, a: 1 };
  };
  const ratio = (a, b) => {
    const x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  };
  const walker = document.createTreeWalker(shell, NodeFilter.SHOW_TEXT);
  const seen = new Set();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue.replace(/\\s+/g, ' ').trim();
    if (!text) continue;
    const el = n.parentElement;
    if (!el || el.getClientRects().length === 0) continue;
    if (el.closest('[aria-hidden="true"]') && !el.closest('.ew-sr-only')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
    const fg = parse(cs.color);
    if (!fg) continue;
    const bg = bgOf(el);
    const r = ratio(over(fg, bg), bg);
    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const large = size >= 24 || (size >= 18.66 && weight >= 700);
    const need = large ? 3 : 4.5;
    const key = el.className + '|' + cs.color + '|' + Math.round(size);
    if (r < need && !seen.has(key)) {
      seen.add(key);
      out.push('对比度不足 ' + r.toFixed(2) + ':1（需 ' + need + '）' +
        ' ' + el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] +
        ' ' + Math.round(size) + 'px "' + text.slice(0, 14) + '"');
    }
  }

  // 被悄悄截断的文字：有 overflow:hidden 但没有省略号
  for (const el of shell.querySelectorAll('*')) {
    if (el.getClientRects().length === 0) continue;
    if (el.classList.contains('ew-sr-only') || el.closest('.ew-sr-only')) continue; // 只给读屏看的文字，本来就裁到 1px
    const cs = getComputedStyle(el);
    if (cs.overflow !== 'hidden' && cs.overflowX !== 'hidden') continue;
    if (cs.textOverflow === 'ellipsis') continue;
    if (el.scrollWidth > el.clientWidth + 1) {
      out.push('文字被截断且无省略号: ' + el.tagName.toLowerCase() + '.' + String(el.className).split(' ')[0] +
        ' 内容宽 ' + el.scrollWidth + ' > 容器 ' + el.clientWidth);
    }
  }
  return out;
})()`;

const CASES = [
  { label: '1440', w: 1440, h: 900, rootFont: 0 },
  { label: '768', w: 768, h: 1024, rootFont: 0 },
  { label: '390', w: 390, h: 844, rootFont: 0 },
  { label: '720×450（1440 窗口放大 200%）', w: 720, h: 450, rootFont: 0 },
  { label: '390 + 根字号 32px（大字号设置）', w: 390, h: 844, rootFont: 32 },
  { label: '1440 + 根字号 32px', w: 1440, h: 900, rootFont: 32 },
];

const problems = [];
const browser = await launch();
try {
  for (const c of CASES) {
    const page = await browser.newPage({ width: c.w, height: c.h });
    for (const tab of TABS) {
      await page.goto(`${base}?tab=${tab}&open=1&immersive=0${extraQuery}`, { settleMs: 380 });
      if (c.rootFont) {
        await page.eval(`document.documentElement.style.fontSize = '${c.rootFont}px'`);
        await sleep(150);
      }
      const screens = await page.eval(`(() => {
        const m = document.querySelector('.ew-main');
        return { steps: Math.max(1, Math.ceil(m.scrollHeight / Math.max(1, m.clientHeight * 0.8))), h: m.clientHeight };
      })()`);
      for (let s = 0; s < screens.steps; s++) {
        await page.eval(`document.querySelector('.ew-main').scrollTop = ${Math.round(s * screens.h * 0.8)}`);
        await sleep(80);
        for (const f of await page.eval(CONTRAST)) problems.push(`[${tab} · ${c.label} · 第${s + 1}屏] ${f}`);
      }
      // 放大后横向溢出也要看
      const overflow = await page.eval(`(() => {
        const m = document.querySelector('.ew-main');
        const shell = document.querySelector('.ew-shell');
        const out = [];
        if (m.scrollWidth > m.clientWidth + 1) out.push('主区出现横向滚动: 内容 ' + m.scrollWidth + ' > 容器 ' + m.clientWidth);
        if (shell.scrollWidth > shell.clientWidth + 1) out.push('外壳出现横向滚动: ' + shell.scrollWidth + ' > ' + shell.clientWidth);
        return out;
      })()`);
      for (const f of overflow) problems.push(`[${tab} · ${c.label}] ${f}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}

const unique = [...new Set(problems)];
console.log(unique.length ? `发现 ${unique.length} 类问题：\n  ` + unique.join('\n  ') : '对比度 / 截断 / 放大：全部通过');
if (unique.length) process.exitCode = 1;
