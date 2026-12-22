// 一次性自查：在触屏模拟下量各小控件的视觉高度与命中区高度，确认没有互相重叠。
//   node preview/checks/hit.mjs
import { launch } from '../lib/cdp.mjs';

const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const browser = await launch();
try {
  for (const [label, q] of [
    ['now', 'tab=now&open=1&immersive=0'],
    ['graph', 'tab=graph&open=1&immersive=0'],
    ['trace', 'tab=trace&open=1&immersive=0'],
  ]) {
    const page = await browser.newPage({ width: 390, height: 844, mobile: true });
    await page.goto(`${base}?${q}`, { settleMs: 500 });
    const rows = await page.eval(`(() => {
      const rows = [];
      for (const sel of ['.ew-btn-sm', '.ew-chip', '.ew-seg-btn', '.ew-icon-btn', '.ew-nav-btn', '.ew-clear']) {
        for (const el of document.querySelectorAll(sel)) {
          const b = el.getBoundingClientRect();
          if (b.width === 0) continue;
          const a = getComputedStyle(el, '::after');
          const hit = a.position === 'absolute' ? b.height - parseFloat(a.top) - parseFloat(a.bottom) : b.height;
          rows.push(sel + '  视觉 ' + Math.round(b.width) + '×' + Math.round(b.height) + '  命中高 ' + Math.round(hit));
        }
      }
      return rows;
    })()`);
    console.log(`\n[${label}] ${rows.length} 个小控件`);
    for (const r of [...new Set(rows)].slice(0, 12)) console.log('  ' + r);
    await page.close();
  }
} finally {
  await browser.close();
}
