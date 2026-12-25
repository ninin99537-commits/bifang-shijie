// 找出 styles.css 里没被任何 .vue / .ts 用到的类与令牌（只在本地检查用，不进产物）。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const css = walk('src/ui')
  .filter((f) => f.endsWith('.css'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const src = walk('src/ui')
  .filter((f) => !f.endsWith('.css'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');

const classes = [...new Set([...css.matchAll(/\.(ew-[a-z0-9-]+)/g)].map((m) => m[1]))];
const unusedClasses = classes.filter((c) => !new RegExp(`["'\\s.]${c}["'\\s]`).test(src));

const vars = [...new Set([...css.matchAll(/(--ew-[a-z0-9-]+)\s*:/g)].map((m) => m[1]))];
const unusedVars = vars.filter((v) => !new RegExp(`var\\(${v}[,)]`).test(css));

console.log('classes:', classes.length, '| unused:', unusedClasses.join(', ') || '(none)');
console.log('vars:', vars.length, '| unused:', unusedVars.join(', ') || '(none)');

// 模板里出现的 ew-* 记号：类是 class / :class 里的，id 是 id= / for= 里的（id 不需要样式）
const ids = new Set([...src.matchAll(/\b(?:id|for)="(ew-[a-z0-9-]+)"/g)].map((m) => m[1]));
const used = [...new Set([...src.matchAll(/["'\s](ew-[a-z0-9-]+)["'\s]/g)].map((m) => m[1]))].filter(
  (c) => !ids.has(c),
);
const missing = used.filter((c) => !css.includes(`.${c}`));
console.log(
  'used as class in templates:',
  used.length,
  '| missing from css:',
  missing.join(', ') || '(none)',
  '| element ids skipped:',
  ids.size,
);
