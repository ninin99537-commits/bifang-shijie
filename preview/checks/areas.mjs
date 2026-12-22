// 一次性自查：点开设置页其余三个分区、展开一条轨迹、选中一条记忆，各拍一张。
//   node preview/checks/areas.mjs [tag]
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { launch, sleep } from '../lib/cdp.mjs';

const tag = process.argv[2] ?? 'final';
const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const out = resolve('.taste-skill', 'shots', tag);
mkdirSync(out, { recursive: true });

const STEPS = [
  { name: 'trace-rules', q: 'tab=trace&open=1&immersive=0', click: '.ew-areas button:nth-child(2)' },
  { name: 'trace-snapshots', q: 'tab=trace&open=1&immersive=0', click: '.ew-areas button:nth-child(3)' },
  { name: 'trace-logs', q: 'tab=trace&open=1&immersive=0', click: '.ew-areas button:nth-child(4)' },
  { name: 'trace-logs-open', q: 'tab=trace&open=1&immersive=0', click: '.ew-areas button:nth-child(4)', then: '.ew-trace > summary' },
  { name: 'trace-preview-open', q: 'tab=trace&open=1&immersive=0', click: '.ew-areas button:nth-child(4)', then: '.ew-preview > summary' },
  { name: 'graph-person', q: 'tab=graph&open=1&immersive=0', click: '.ew-net-node:not(.is-me)' },
  { name: 'graph-memory', q: 'tab=graph&open=1&immersive=0', click: '.ew-mem-toggle', scroll: '.ew-lanes' },
  { name: 'characters-detail', q: 'tab=characters&open=1&immersive=0', click: '.ew-person:nth-child(2)' },
  { name: 'now-expand', q: 'tab=now&open=1&immersive=0', click: '.ew-head .ew-btn-ghost' },
];

const hit = (page, sel) => page.eval(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);

const browser = await launch();
const errors = [];
try {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ width: w, height: h });
    for (const step of STEPS) {
      await page.goto(`${base}?${step.q}`, { settleMs: 350 });
      let ok = (await hit(page, step.click)) ? 'ok' : 'miss:' + step.click;
      if (ok === 'ok' && step.then) {
        // 分区切换后要等 Vue 重新渲染，第二步才点得到
        await sleep(160);
        ok = (await hit(page, step.then)) ? 'ok' : 'miss:' + step.then;
      }
      await sleep(220);
      if (step.scroll) await page.eval(`document.querySelector(${JSON.stringify(step.scroll)})?.scrollIntoView({ block: 'start' })`);
      else await page.eval(`document.querySelector('.ew-main')?.scrollTo(0, 0)`);
      await sleep(120);
      await page.screenshot({ path: resolve(out, `${step.name}-${w}.jpg`), quality: 82 });
      if (ok !== 'ok') errors.push(`${step.name}@${w}: ${ok}`);
      const errs = page.consoleErrors.splice(0);
      if (errs.length) errors.push(`${step.name}@${w}: ${errs.join(' | ')}`);
      console.log(`saved ${step.name}-${w}.jpg ${ok}`);
    }
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(errors.length ? '\nPROBLEMS\n  ' + errors.join('\n  ') : '\nno console errors, all steps rendered');
if (errors.length) process.exitCode = 1;
