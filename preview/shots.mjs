#!/usr/bin/env node
// 预览台截图：零依赖 CDP 驱动本机 Chrome，对每个视图 × 每个宽度逐一拍照。
//   node preview/shots.mjs <tag> [--widths 1440,768,390] [--only now,trace] [--bare] [--root-font 32]
// 产物落在 .taste-skill/shots/<tag>/。
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep } from './lib/cdp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const argv = process.argv.slice(2);
const tag = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'shot';
const opt = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 ? argv[i + 1] : def;
};
const has = (name) => argv.includes('--' + name);
const widths = String(opt('widths', '1440,768,390')).split(',').map(Number).filter(Boolean);
const only = String(opt('only', '')).split(',').filter(Boolean);
const rootFont = Number(opt('root-font', '0'));
const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const extraQuery = process.env.PREVIEW_QUERY ? `&${process.env.PREVIEW_QUERY}` : '';
const outDir = resolve(root, '.taste-skill', 'shots', tag);
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir)) if (/\.(jpg|png)$/.test(f)) unlinkSync(join(outDir, f));

const HEIGHT = { 1440: 900, 1280: 800, 1024: 768, 768: 1024, 390: 844, 375: 812 };

// 视图：名字 → 查询串 + 等待出现的选择器
const VIEWS = [
  { name: 'now', q: 'tab=now&open=1&immersive=0', wait: '.ew-shell' },
  { name: 'characters', q: 'tab=characters&open=1&immersive=0', wait: '.ew-shell' },
  { name: 'world', q: 'tab=world&open=1&immersive=0', wait: '.ew-shell' },
  { name: 'graph', q: 'tab=graph&open=1&immersive=0', wait: '.ew-shell' },
  { name: 'trace', q: 'tab=trace&open=1&immersive=0', wait: '.ew-shell' },
  { name: 'now-immersive', q: 'tab=now&open=1&immersive=1', wait: '.ew-shell' },
  { name: 'characters-immersive', q: 'tab=characters&open=1&immersive=1', wait: '.ew-shell' },
  { name: 'orb', q: 'open=0', wait: '.ew-orb' },
  { name: 'empty-now', q: 'tab=now&open=1&empty=1', wait: '.ew-shell' },
  { name: 'empty-characters', q: 'tab=characters&open=1&empty=1', wait: '.ew-shell' },
];
if (has('bare')) {
  for (const tab of ['now', 'characters', 'world', 'graph', 'trace']) {
    VIEWS.push({ name: `${tab}-bare`, q: `tab=${tab}&open=1&immersive=0&bare=1`, wait: '.ew-shell' });
  }
}
const views = only.length ? VIEWS.filter((v) => only.some((o) => v.name === o || v.name.startsWith(`${o}-`))) : VIEWS;

async function waitFor(page, selector, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await page.eval(`!!document.querySelector(${JSON.stringify(selector)})`)) return true;
    if (Date.now() > deadline) return false;
    await sleep(80);
  }
}

const browser = await launch();
const errors = [];
try {
  for (const w of widths) {
    const h = HEIGHT[w] ?? Math.round(w * 0.625);
    const page = await browser.newPage({ width: w, height: h });
    for (const view of views) {
      await page.goto(`${base}?${view.q}${extraQuery}`, { settleMs: 350 });
      const ok = await waitFor(page, view.wait);
      if (rootFont) {
        await page.eval(`document.documentElement.style.fontSize = ${JSON.stringify(rootFont + 'px')}`);
        await sleep(120);
      }
      await page.eval(`window.scrollTo(0, 0); document.querySelector('.ew-main')?.scrollTo(0, 0)`);
      await sleep(160);
      const file = join(outDir, `${view.name}-${w}.jpg`);
      await page.screenshot({ path: file, quality: 82 });
      if (!ok) errors.push(`${view.name}@${w}: 等待 ${view.wait} 超时`);
      const errs = page.consoleErrors.splice(0);
      if (errs.length) errors.push(`${view.name}@${w}: ${errs.join(' | ')}`);
      console.log(`saved ${view.name}-${w}.jpg`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
if (errors.length) {
  console.log('\nPROBLEMS');
  for (const e of errors) console.log('  ' + e);
  process.exitCode = 1;
} else {
  console.log('\nno console errors, all views rendered');
}
