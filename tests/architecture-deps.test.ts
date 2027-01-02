import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import ts from 'typescript';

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

function extractVueScript(content: string): string {
  const blocks: string[] = [];
  const re = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    blocks.push(m[1]);
  }
  return blocks.join('\n');
}

interface ParsedImport {
  targetRel: string;
  isTypeOnly: boolean;
  dynamic: boolean;
}

function resolveInternalPath(filePath: string, spec: string): string | null {
  let rel: string | null = null;
  if (spec.startsWith('@/')) {
    rel = spec.slice(2);
  } else if (spec.startsWith('./') || spec.startsWith('../')) {
    const targetAbs = normalize(resolve(dirname(filePath), spec));
    rel = relative(SRC_ROOT, targetAbs).replace(/\\/g, '/');
  }
  if (!rel) return null;
  // 忽略纯样式文件（如 ./ui/styles.css）
  if (rel.endsWith('.css')) return null;
  return rel;
}

function resolveCanonicalModuleFile(targetRel: string): string {
  const candidates = [
    targetRel,
    `${targetRel}.ts`,
    `${targetRel}.vue`,
    `${targetRel}/index.ts`,
  ];
  for (const c of candidates) {
    if (existsSync(join(SRC_ROOT, c))) return c;
  }
  return targetRel;
}

function parseSourceFile(filePath: string, rawContent: string): {
  imports: ParsedImport[];
  forbiddenHostGlobals: string[];
} {
  const code = filePath.endsWith('.vue') ? extractVueScript(rawContent) : rawContent;
  const sf = ts.createSourceFile(
    filePath.endsWith('.vue') ? `${filePath}.ts` : filePath,
    code,
    ts.ScriptTarget.ES2022,
    true,
    ts.ScriptKind.TS,
  );

  const imports: ParsedImport[] = [];
  const forbiddenHostGlobals: string[] = [];
  const HOST_GLOBALS = new Set([
    'SillyTavern',
    'TavernHelper',
    'localStorage',
    'sessionStorage',
    'document',
    'window',
    'navigator',
    'location',
    'history',
    'HTMLElement',
    'CustomEvent',
    'MutationObserver',
    'indexedDB',
  ]);
  const isIndexedDbAdapter = filePath.replace(/\\/g, '/').endsWith('src/storage/indexeddb.ts');

  const visit = (node: ts.Node) => {
    // 静态 import（含副作用 import 'x' 与 import type）
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const targetRel = resolveInternalPath(filePath, node.moduleSpecifier.text);
      if (targetRel) {
        const clause = node.importClause;
        const isTypeOnly = Boolean(
          clause?.isTypeOnly ||
            (clause?.namedBindings &&
              ts.isNamedImports(clause.namedBindings) &&
              clause.namedBindings.elements.length > 0 &&
              clause.namedBindings.elements.every((el) => el.isTypeOnly) &&
              !clause.name),
        );
        imports.push({ targetRel, isTypeOnly, dynamic: false });
      }
    }

    // 导出转发 export ... from 'x'
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const targetRel = resolveInternalPath(filePath, node.moduleSpecifier.text);
      if (targetRel) {
        const isTypeOnly = Boolean(
          node.isTypeOnly ||
            (node.exportClause &&
              ts.isNamedExports(node.exportClause) &&
              node.exportClause.elements.length > 0 &&
              node.exportClause.elements.every((el) => el.isTypeOnly)),
        );
        imports.push({ targetRel, isTypeOnly, dynamic: false });
      }
    }

    // 动态 import('x')
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const targetRel = resolveInternalPath(filePath, node.arguments[0].text);
      if (targetRel) {
        imports.push({ targetRel, isTypeOnly: false, dynamic: true });
      }
    }

    // 拦截 globalThis['window'] / globalThis['SillyTavern'] 等字符串下标绕过
    if (
      ts.isElementAccessExpression(node) &&
      node.expression.getText(sf) === 'globalThis' &&
      node.argumentExpression &&
      ts.isStringLiteral(node.argumentExpression) &&
      HOST_GLOBALS.has(node.argumentExpression.text) &&
      !(isIndexedDbAdapter && node.argumentExpression.text === 'indexedDB')
    ) {
      const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
      forbiddenHostGlobals.push(`globalThis['${node.argumentExpression.text}']@L${line}`);
    }

    // 宿主/DOM 全局访问检测（忽略类型节点与属性名键，仅拦截真实读取/成员访问）
    if (
      ts.isIdentifier(node) &&
      HOST_GLOBALS.has(node.text) &&
      !(isIndexedDbAdapter && node.text === 'indexedDB')
    ) {
      const parent = node.parent;
      const isPropertyKey =
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isPropertySignature(parent) && parent.name === node) ||
        (ts.isMethodDeclaration(parent) && parent.name === node) ||
        (ts.isParameter(parent) && parent.name === node) ||
        (ts.isVariableDeclaration(parent) && parent.name === node) ||
        (ts.isImportSpecifier(parent) && (parent.name === node || parent.propertyName === node));
      const isNonGlobalPropertyAccess =
        ts.isPropertyAccessExpression(parent) &&
        parent.name === node &&
        parent.expression.getText(sf) !== 'globalThis';
      if (!isPropertyKey && !isNonGlobalPropertyAccess) {
        // 排除纯类型位置
        let cur: ts.Node | undefined = parent;
        let inTypePos = false;
        while (cur) {
          if (
            ts.isTypeNode(cur) ||
            ts.isInterfaceDeclaration(cur) ||
            ts.isTypeAliasDeclaration(cur)
          ) {
            inTypePos = true;
            break;
          }
          cur = cur.parent;
        }
        if (!inTypePos) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          forbiddenHostGlobals.push(`${node.text}@L${line}`);
        }
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sf);
  return { imports, forbiddenHostGlobals };
}

/**
 * 五层严格单向依赖矩阵（详见 AGENTS.md 第 7 节）
 */
const ALLOWED_TARGET_LAYERS: Record<string, ReadonlySet<string>> = {
  storage: new Set(['storage']),
  rules: new Set(['storage', 'rules']),
  memory: new Set(['storage', 'memory']),
  projection: new Set(['storage', 'projection', 'memory']),
  engine: new Set(['storage', 'rules', 'memory', 'projection', 'engine']),
  host: new Set(['storage', 'projection', 'host']),
  'director-bridge': new Set(['storage', 'memory', 'director-bridge']),
  director: new Set(['storage', 'rules', 'director-bridge', 'director']),
  'ui-page': new Set(['storage', 'projection', 'ui', 'ui-page']),
  ui: new Set(['storage', 'projection', 'engine', 'director', 'host', 'ui', 'ui-page']),
  root: new Set([
    'storage',
    'rules',
    'memory',
    'projection',
    'engine',
    'host',
    'director-bridge',
    'director',
    'ui',
    'ui-page',
    'root',
  ]),
};

/** 严禁触碰任何宿主/DOM 全局对象的纯逻辑层（Layer 0 / 1 / 2） */
const PURE_LAYERS = new Set(['storage', 'rules', 'memory', 'projection', 'engine', 'director']);

describe('架构分层依赖守卫（AGENTS.md 第 7 节 · AST 级强约束）', () => {
  it('所有 src 文件必须严格遵循 5 层单向依赖、零循环依赖、且 Layer 0/1/2 零宿主依赖', () => {
    const files = walkFiles(SRC_ROOT);
    const violations: string[] = [];
    const graph = new Map<string, string[]>();

    for (const file of files) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, '/');
      const srcLayer = getLayer(rel);
      const allowed = ALLOWED_TARGET_LAYERS[srcLayer];
      if (!allowed) {
        violations.push(`未登记的架构目录/层级: ${rel} [${srcLayer}]`);
        continue;
      }

      const content = readFileSync(file, 'utf8');
      const { imports, forbiddenHostGlobals } = parseSourceFile(file, content);

      if (PURE_LAYERS.has(srcLayer) && forbiddenHostGlobals.length > 0) {
        violations.push(
          `${rel} [${srcLayer}] 禁止直接访问宿主/DOM 全局对象: ${forbiddenHostGlobals.join(', ')}`,
        );
      }

      const deps: string[] = [];
      for (const imp of imports) {
        const targetLayer = getLayer(imp.targetRel);
        if (!allowed.has(targetLayer)) {
          violations.push(
            `${rel} [${srcLayer}] -> ${imp.targetRel} [${targetLayer}]${imp.dynamic ? ' (dynamic)' : ''}`,
          );
        }
        // projection 仅允许读取 memory 的类型定义，禁止运行时值耦合
        if (srcLayer === 'projection' && targetLayer === 'memory' && !imp.isTypeOnly) {
          violations.push(`${rel} [projection] 仅允许 import type 自 memory/: ${imp.targetRel}`);
        }
        // ui/pages/* 严禁直连持久化实现与同步协议
        if (
          srcLayer === 'ui-page' &&
          (imp.targetRel.includes('storage/indexeddb') || imp.targetRel.includes('storage/sync'))
        ) {
          violations.push(`${rel} [ui-page] 禁止直接导入 ${imp.targetRel}`);
        }
        // 仅对运行时依赖检查模块循环依赖
        if (!imp.isTypeOnly) {
          deps.push(resolveCanonicalModuleFile(imp.targetRel));
        }
      }
      graph.set(rel, deps);
    }

    // DFS 环检测（禁止运行时循环依赖）
    const state = new Map<string, 0 | 1 | 2>();
    const stack: string[] = [];
    const dfs = (u: string) => {
      state.set(u, 1);
      stack.push(u);
      for (const v of graph.get(u) ?? []) {
        if (!graph.has(v)) continue;
        const st = state.get(v) ?? 0;
        if (st === 1) {
          const idx = stack.indexOf(v);
          violations.push(`检测到循环依赖: ${[...stack.slice(idx), v].join(' -> ')}`);
        } else if (st === 0) {
          dfs(v);
        }
      }
      stack.pop();
      state.set(u, 2);
    };
    for (const node of graph.keys()) {
      if ((state.get(node) ?? 0) === 0) dfs(node);
    }

    expect(violations).toEqual([]);
  });
});
