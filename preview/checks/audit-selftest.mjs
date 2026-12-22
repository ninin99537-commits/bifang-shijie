// 审计脚本自检：往页面里注入已知违规，确认 audit 的每一类检查都会报出来。
//   node preview/checks/audit-selftest.mjs
import { readFileSync } from 'node:fs';
import { launch, sleep } from '../lib/cdp.mjs';

const base = process.env.PREVIEW_URL ?? 'http://127.0.0.1:5199/';
const src = readFileSync(new URL('./audit.mjs', import.meta.url), 'utf8');
const DOM_CHECK = src.match(/const DOM_CHECK = `([\s\S]*?)`;\n/)[1];

const INJECT = `(() => {
  const shell = document.querySelector('.ew-shell');
  const main = shell.querySelector('.ew-main');
  const add = (html) => { const d = document.createElement('div'); d.innerHTML = html; const el = d.firstElementChild; main.appendChild(el); return el; };
  add('<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" class="ew-avatar">');
  add('<button type="button" class="ew-btn"></button>');
  add('<span id="ew-dup-probe">甲</span>');
  add('<span id="ew-dup-probe">乙</span>');
  const stage = add('<div style="position:relative;height:60px"></div>');
  const put = (html) => { const d = document.createElement('div'); d.innerHTML = html; stage.appendChild(d.firstElementChild); };
  put('<button type="button" class="ew-btn" style="position:absolute;left:0;top:0;width:80px;height:40px">甲</button>');
  put('<button type="button" class="ew-btn" style="position:absolute;left:40px;top:20px;width:80px;height:40px">乙</button>');
  add('<label for="ew-not-here">悬空标签</label>');
})()`;

const browser = await launch();
try {
  const page = await browser.newPage({ width: 1440, height: 900 });
  await page.goto(`${base}?tab=now&open=1&immersive=0`, { settleMs: 400 });
  const clean = await page.eval(DOM_CHECK);
  console.log('注入前:', clean.length ? clean.join(' | ') : '无问题');
  await page.eval(INJECT);
  await page.eval(`document.querySelector('.ew-main').lastElementChild.scrollIntoView({ block: 'center' })`);
  await sleep(120);
  const dirty = await page.eval(DOM_CHECK);
  console.log('注入后:');
  for (const d of dirty) console.log('  ' + d);

  const expect = ['img 缺 alt', 'img 缺尺寸', '无名字的控件', '重复 id', '命中区重叠', 'label[for] 悬空'];
  const missing = expect.filter((e) => !dirty.some((d) => d.includes(e)));

  // 键盘检测器：把焦点放到宿主页面的输入框上，describe() 必须报出「焦点在工作台外」
  const outside = await page.eval(`(() => {
    const host = document.getElementById('send_textarea');
    host.focus();
    const a = document.activeElement;
    const shell = document.querySelector('.ew-shell');
    return (shell && shell.contains(a)) ? 'inside' : '!!OUTSIDE!! ' + a.tagName.toLowerCase();
  })()`);
  if (!outside.startsWith('!!OUTSIDE!!')) missing.push('焦点在外的检测');

  console.log(missing.length ? '\n!! 漏检: ' + missing.join(', ') : '\n自检通过：每一类检查都能报出注入的违规');
  if (missing.length) process.exitCode = 1;
  await page.close();
} finally {
  await browser.close();
}
