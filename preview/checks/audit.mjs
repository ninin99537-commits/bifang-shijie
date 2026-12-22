// 复查脚本：在真实浏览器里跑一遍界面，查结构、键盘、命中区三类问题。
//   node preview/checks/audit.mjs
import { launch, sleep } from '../lib/cdp.mjs';

const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const extraQuery = process.env.PREVIEW_QUERY ? `&${process.env.PREVIEW_QUERY}` : '';
const TABS = ['now', 'characters', 'world', 'graph', 'trace'];
const SIZES = [
  [1440, 900],
  [768, 1024],
  [390, 844],
];

const DOM_CHECK = `(() => {
  const out = [];
  const root = document.querySelector('#elsewhere-world-root');
  const shell = document.querySelector('.ew-shell');
  if (!shell) return ['!! 工作台没渲染'];

  // 1. 重复 id
  const seen = new Map();
  for (const el of root.querySelectorAll('[id]')) {
    seen.set(el.id, (seen.get(el.id) ?? 0) + 1);
  }
  for (const [id, n] of seen) if (n > 1) out.push('重复 id: ' + id + ' ×' + n);

  // 2. label[for] 指向不存在的控件
  for (const l of root.querySelectorAll('label[for]')) {
    if (!document.getElementById(l.htmlFor)) out.push('label[for] 悬空: ' + l.htmlFor);
  }

  // 3. 可交互元素没有可访问名字
  const name = (el) => {
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    const lb = el.getAttribute('aria-labelledby');
    if (lb) {
      const t = lb.split(/\\s+/).map((id) => document.getElementById(id)?.textContent ?? '').join(' ').trim();
      if (t) return t;
    }
    if (/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) {
      if (el.id) {
        const l = document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
        if (l && l.textContent.trim()) return l.textContent.trim();
      }
      const wrap = el.closest('label');
      if (wrap && wrap.textContent.trim()) return wrap.textContent.trim();
      return el.getAttribute('title') ?? '';
    }
    const clone = el.cloneNode(true);
    clone.querySelectorAll('[aria-hidden="true"]').forEach((n) => n.remove());
    const t = clone.textContent.replace(/\\s+/g, ' ').trim();
    return t || el.getAttribute('title') || '';
  };
  for (const el of root.querySelectorAll('button, input, select, textarea, summary, a[href]')) {
    if (el.getClientRects().length === 0) continue;
    if (el.type === 'hidden') continue;
    if (!name(el)) out.push('无名字的控件: <' + el.tagName.toLowerCase() + ' class="' + el.className + '">');
  }

  // 4. 图片
  for (const img of root.querySelectorAll('img')) {
    if (img.getAttribute('alt') === null) out.push('img 缺 alt: ' + (img.className || img.src.slice(0, 30)));
    if (!img.getAttribute('width') || !img.getAttribute('height')) out.push('img 缺尺寸: ' + (img.className || img.src.slice(0, 30)));
  }

  // 5. 横向溢出（只看工作台内部；宿主页面的横向滚动不算）
  const shellRect = shell.getBoundingClientRect();
  const inScroller = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (/auto|scroll/.test(getComputedStyle(p).overflowX)) return true;
    }
    return false;
  };
  for (const el of shell.querySelectorAll('*')) {
    if (el.getClientRects().length === 0) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0) continue;
    if (inScroller(el)) continue; // 放在可横向滚动的容器里，本来就允许超宽
    if (r.right > shellRect.right + 1 || r.left < shellRect.left - 1) {
      const cs = getComputedStyle(el);
      if (cs.position === 'fixed' || cs.overflow === 'hidden' || cs.overflowX === 'hidden') continue;
      out.push('横向溢出: ' + el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 40) +
        ' [' + Math.round(r.left) + '→' + Math.round(r.right) + '] 外壳 [' + Math.round(shellRect.left) + '→' + Math.round(shellRect.right) + ']');
    }
  }

  // 6. 命中区重叠（含 ::after 撑开的部分，且按滚动容器裁剪后计算）
  const clipOf = (el) => {
    let box = { top: -Infinity, bottom: Infinity, left: -Infinity, right: Infinity };
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (!/auto|scroll|hidden|clip/.test(cs.overflowY + cs.overflowX)) continue;
      const r = p.getBoundingClientRect();
      box = {
        top: Math.max(box.top, r.top),
        bottom: Math.min(box.bottom, r.bottom),
        left: Math.max(box.left, r.left),
        right: Math.min(box.right, r.right),
      };
    }
    return box;
  };
  const boxes = [];
  for (const el of shell.querySelectorAll('button, input, select, textarea, summary, label.ew-avatar-wrap')) {
    if (el.getClientRects().length === 0) continue;
    if (el.type === 'hidden' || el.type === 'file') continue;
    const r = el.getBoundingClientRect();
    const a = getComputedStyle(el, '::after');
    let top = r.top, bottom = r.bottom, left = r.left, right = r.right;
    if (a.position === 'absolute' && a.content !== 'none') {
      const p = (v, fallback) => (v === 'auto' || v === '' ? fallback : parseFloat(v));
      top -= p(a.top, 0); bottom += p(a.bottom, 0); left -= p(a.left, 0); right += p(a.right, 0);
    }
    const c = clipOf(el);
    top = Math.max(top, c.top); bottom = Math.min(bottom, c.bottom);
    left = Math.max(left, c.left); right = Math.min(right, c.right);
    if (bottom - top < 1 || right - left < 1) continue; // 已被滚动容器完全裁掉，点不到
    boxes.push({ el, top, bottom, left, right });
  }
  // 框内图标按钮（搜索清除、密钥眼睛）本来就压在输入框右侧留白上，属于设计内的叠放
  const intended = (a, b) =>
    (a.classList.contains('ew-infield') || b.classList.contains('ew-infield')) &&
    a.parentElement === b.parentElement;
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i], B = boxes[j];
      if (A.el.contains(B.el) || B.el.contains(A.el)) continue;
      if (intended(A.el, B.el)) continue;
      const ox = Math.min(A.right, B.right) - Math.max(A.left, B.left);
      const oy = Math.min(A.bottom, B.bottom) - Math.max(A.top, B.top);
      if (ox > 1 && oy > 1) {
        out.push('命中区重叠: ' + tag(A.el) + ' × ' + tag(B.el) + ' 交叠 ' + Math.round(ox) + '×' + Math.round(oy));
      }
    }
  }
  function tag(el) {
    return el.tagName.toLowerCase() + (el.className ? '.' + String(el.className).split(' ')[0] : '') +
      '("' + (name(el) || '').replace(/\\s+/g, ' ').trim().slice(0, 12) + '")';
  }

  // 7. 底栏 / 顶栏是否被刘海安全区挤掉（只报告实际数值）
  const top = shell.querySelector('.ew-top');
  if (top) {
    const cs = getComputedStyle(top);
    if (parseFloat(cs.paddingLeft) < 8 || parseFloat(cs.paddingRight) < 8) out.push('顶栏左右内边距过小: ' + cs.paddingLeft + ' / ' + cs.paddingRight);
  }
  return out;
})()`;

const TAB = { key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 };
const ESC = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 };

async function press(page, key, shift = false) {
  const modifiers = shift ? 8 : 0;
  await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', modifiers, ...key });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', modifiers, ...key });
  await sleep(30);
}

const describe = `(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return 'body';
  const shell = document.querySelector('.ew-shell');
  const inside = shell ? shell.contains(a) : false;
  const label = (a.getAttribute('aria-label') || a.textContent || a.tagName).replace(/\\s+/g, ' ').trim().slice(0, 18);
  return (inside ? '' : '!!OUTSIDE!! ') + a.tagName.toLowerCase() + '[' + label + ']';
})()`;

const problems = [];
const browser = await launch();
try {
  for (const [w, h] of SIZES) {
    const page = await browser.newPage({ width: w, height: h });
    for (const tab of TABS) {
      await page.goto(`${base}?tab=${tab}&open=1&immersive=0${extraQuery}`, { settleMs: 400 });
      // 长页面要逐屏滚过去查，否则首屏以下的内容永远扫不到
      const screens = await page.eval(`(() => {
        const m = document.querySelector('.ew-main');
        return { steps: Math.max(1, Math.ceil(m.scrollHeight / Math.max(1, m.clientHeight * 0.8))), h: m.clientHeight };
      })()`);
      for (let s = 0; s < screens.steps; s++) {
        await page.eval(`document.querySelector('.ew-main').scrollTop = ${Math.round(s * screens.h * 0.8)}`);
        await sleep(90);
        const found = await page.eval(DOM_CHECK);
        for (const f of found) problems.push(`[${tab}@${w} 第${s + 1}屏] ${f}`);
      }
      await page.eval(`document.querySelector('.ew-main').scrollTop = 0`);
      await sleep(90);

      // 键盘：打开后焦点应在对话框上；连按 Tab 不能跑出工作台；Shift+Tab 从第一个绕到最后一个
      const first = await page.eval(describe);
      if (!first.includes('section')) problems.push(`[${tab}@${w}] 打开后焦点不在对话框上: ${first}`);
      const path = [];
      for (let i = 0; i < 60; i++) {
        await press(page, TAB);
        const d = await page.eval(describe);
        path.push(d);
        if (d.startsWith('!!OUTSIDE!!')) {
          problems.push(`[${tab}@${w}] 第 ${i + 1} 次 Tab 焦点跑出工作台: ${d}`);
          break;
        }
        if (i > 3 && d === path[0]) break; // 绕回第一个，说明循环成立
      }
      if (!path.some((p) => p === path[0] && path.length > 4)) {
        problems.push(`[${tab}@${w}] Tab 没有绕回起点（可能漏了可聚焦元素）: 起点 ${path[0]}，末 ${path[path.length - 1]}，共 ${path.length} 步`);
      }
      await press(page, TAB, true);
      const back = await page.eval(describe);
      if (back.startsWith('!!OUTSIDE!!')) problems.push(`[${tab}@${w}] Shift+Tab 焦点跑出工作台: ${back}`);

      // Esc 收起，焦点回到悬浮球
      await press(page, ESC);
      await sleep(120);
      const afterEsc = await page.eval(`(() => {
        const a = document.activeElement;
        const shell = document.querySelector('.ew-shell');
        return { open: !!shell, focus: a ? a.tagName.toLowerCase() + '.' + a.className : 'none' };
      })()`);
      if (afterEsc.open) problems.push(`[${tab}@${w}] Esc 没有收起工作台`);
      if (!afterEsc.focus.includes('ew-orb')) problems.push(`[${tab}@${w}] Esc 后焦点没回到悬浮球: ${afterEsc.focus}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}

const unique = [...new Set(problems)];
console.log(unique.length ? `发现 ${unique.length} 类问题：\n  ` + unique.join('\n  ') : '结构 / 键盘 / 命中区：全部通过');
if (unique.length) process.exitCode = 1;
