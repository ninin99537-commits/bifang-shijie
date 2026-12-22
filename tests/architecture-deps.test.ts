import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';

const SRC_ROOT = resolve(__dirname, '../src');

function walkFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkFiles(full));
    } else if (full.endsWith('.ts') || full.endsWith('.vue')) {
      out.push(full);
    }
  }
  return out;
}

function getLayer(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/');
  if (clean === 'index.ts' || clean === 'env.d.ts') return 'root';
  if (clean.startsWith('ui/pages/')) return 'ui-page';
  return clean.split('/')[0];
}

function extractInternalImports(filePath: string, content: string): string[] {
  const results: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?[\s\S]*?\s+from\s+['"]([^'"]+)['"]/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(content)) !== null) {
    const spec = m[1];
    if (spec.startsWith('@/')) {
      results.push(spec.slice(2));
    } else if (spec.startsWith('./') || spec.startsWith('../')) {
      const targetAbs = normalize(resolve(dirname(filePath), spec));
      const rel = relative(SRC_ROOT, targetAbs).replace(/\\/g, '/');
      results.push(rel);
    }
  }
  return results;
}

/**
 * 五层严格单向依赖矩阵（详见 AGENTS.md 第 7 节）
 * 任何跨层反向导入都会让测试立即失败，防止后续迭代把项目结构改乱。
 */
const ALLOWED_TARGET_LAYERS: Record<string, ReadonlySet<string>> = {
  storage: new Set(['storage']),
  rules: new Set(['storage', 'rules']),
  memory: new Set(['storage', 'memory']),
  projection: new Set(['storage', 'projection', 'memory']),
  engine: new Set(['storage', 'rules', 'memory', 'projection', 'engine']),
  host: new Set(['storage', 'projection', 'host']),
  'director-bridge': new Set(['storage', 'memory', 'director-bridge']),
  'ui-page': new Set(['storage', 'projection', 'ui', 'ui-page']),
  ui: new Set(['storage', 'projection', 'engine', 'host', 'ui', 'ui-page']),
  root: new Set(['storage', 'rules', 'memory', 'projection', 'engine', 'host', 'director-bridge', 'ui', 'ui-page', 'root']),
};

describe('架构分层依赖守卫（AGENTS.md 第 7 节）', () => {
  it('所有 src 文件必须严格遵循 5 层单向依赖矩阵，禁止反向或跨层导入', () => {
    const files = walkFiles(SRC_ROOT);
    const violations: string[] = [];

    for (const file of files) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, '/');
      const srcLayer = getLayer(rel);
      const allowed = ALLOWED_TARGET_LAYERS[srcLayer];
      if (!allowed) continue;

      const content = readFileSync(file, 'utf8');
      const imports = extractInternalImports(file, content);

      for (const imp of imports) {
        const targetLayer = getLayer(imp);
        if (!allowed.has(targetLayer)) {
          violations.push(`${rel} [${srcLayer}] -> ${imp} [${targetLayer}]`);
        }
        // ui/pages/* 严禁直连持久化实现与同步协议
        if (srcLayer === 'ui-page' && (imp.includes('storage/indexeddb') || imp.includes('storage/sync'))) {
          violations.push(`${rel} [ui-page] 禁止直接导入 ${imp}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
