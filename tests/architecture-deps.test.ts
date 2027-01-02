import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { parse as parseVue } from 'vue/compiler-sfc';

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
  const { script, scriptSetup } = parseVue(content, { sourceMap: false }).descriptor;
  return [script?.content, scriptSetup?.content].join('\n');
}

interface ParsedImport {
  targetRel: string;
  isTypeOnly: boolean;
  dynamic: boolean;
}

function resolveInternalPath(filePath: string, spec: string): string | null {
  const path = spec.split(/[?#]/, 1)[0];
  if (path.endsWith('.css')) return null;
  const target = path.startsWith('@/') ? resolve(SRC_ROOT, path.slice(2))
    : path.startsWith('./') || path.startsWith('../') ? resolve(dirname(filePath), path)
    : path.startsWith('/src/') ? resolve(SRC_ROOT, path.slice(5)) : null;
  return target && relative(SRC_ROOT, target).replace(/\\/g, '/');
}

function resolveCanonicalModuleFile(targetRel: string): string {
  const candidates = [
    targetRel,
    `${targetRel}.ts`,
    `${targetRel}.vue`,
    `${targetRel}/index.ts`,
  ];
  for (const c of candidates) {
    const path = join(SRC_ROOT, c);
    if (existsSync(path) && statSync(path).isFile()) return c;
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

    // 类型位置的 import('x').T 和 typeof import('x') 不会产生运行时调用节点。
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteralLike(node.argument.literal)) {
      const targetRel = resolveInternalPath(filePath, node.argument.literal.text);
      if (targetRel) imports.push({ targetRel, isTypeOnly: true, dynamic: false });
    }

    // 动态 import('x')
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0 &&
      ts.isStringLiteralLike(node.arguments[0])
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

// UI 按入口授权。展示页只能接触数据契约、只读展示函数、标签和其他子页。
type UiImports = { values: string[]; types?: string[]; pages?: boolean };
const UI_IMPORTS: Record<string, UiImports> = {
  'ui-page': {
    values: ['storage/schema.ts', 'storage/director-schema.ts', 'storage/visibility.ts', 'storage/clues.ts', 'ui/labels.ts'],
    types: ['projection/worldbook.ts'], pages: true,
  },
  'ui/labels.ts': { values: ['storage/schema.ts'] },
  'ui/use-bootstrap.ts': {
    values: ['engine/bootstrap.ts', 'host/st-host.ts'],
    types: ['engine/pipeline.ts', 'storage/schema.ts'],
  },
  'ui/director-bridge-ui.ts': {
    values: ['engine/llm-client.ts', 'host/st-host.ts', 'storage/schema.ts'],
    types: ['director/engine.ts'],
  },
  'ui/App.vue': {
    values: [
      'director/prompts.ts', 'engine/floors.ts', 'engine/llm-client.ts', 'host/st-host.ts', 'projection/worldbook.ts',
      'storage/repository.ts', 'storage/schema.ts', 'storage/sync.ts', 'storage/visibility.ts',
      'ui/director-bridge-ui.ts', 'ui/labels.ts', 'ui/use-bootstrap.ts',
    ],
    types: ['director/engine.ts', 'engine/pipeline.ts', 'storage/director-schema.ts', 'storage/events.ts'],
    pages: true,
  },
};

function allowsUiImport(policy: UiImports, target: string, typeOnly: boolean): boolean {
  return policy.values.includes(target) || (typeOnly && !!policy.types?.includes(target)) ||
    (!!policy.pages && getLayer(target) === 'ui-page');
}

/** 严禁触碰任何宿主/DOM 全局对象的纯逻辑层（Layer 0 / 1 / 2） */
const PURE_LAYERS = new Set(['storage', 'rules', 'memory', 'projection', 'engine', 'director']);

describe('架构分层依赖守卫（AGENTS.md 第 7 节 · AST 级强约束）', () => {
  it('类型表达式也受页面边界约束，别名路径折叠后不能绕过白名单', () => {
    const file = join(SRC_ROOT, 'ui/pages/Probe.vue');
    const { imports } = parseSourceFile(file, `
    <!-- <script>import '@/storage/sync'</script> -->
    <script setup lang="ts">
      type Repo = import('@/storage/repository').WorldRepository;
      type Bridge = typeof import('../director-bridge-ui');
      type Entry = import('@/projection/worldbook').WorldbookEntrySpec;
      const load = () => import('@/ui/pages/../use-bootstrap');
    </script>`);
    expect(imports.map(i => [i.targetRel, i.isTypeOnly, i.dynamic])).toEqual([
      ['storage/repository', true, false], ['ui/director-bridge-ui', true, false],
      ['projection/worldbook', true, false], ['ui/use-bootstrap', false, true],
    ]);
    const page = UI_IMPORTS['ui-page'];
    expect(imports.map(i => allowsUiImport(page, resolveCanonicalModuleFile(i.targetRel), i.isTypeOnly)))
      .toEqual([false, false, true, false]);
    for (const name of ['repository', 'auto-sync', 'record-integrity', 'indexeddb', 'sync']) {
      expect(allowsUiImport(page, 'storage/' + name + '.ts', true)).toBe(false);
    }
    expect(allowsUiImport(page, 'projection/worldbook.ts', false)).toBe(false);
  });

  it('所有 src 文件必须严格遵循 5 层单向依赖、零循环依赖、且 Layer 0/1/2 零宿主依赖', () => {
    const files = walkFiles(SRC_ROOT);
    const violations: string[] = [];
    const graph = new Map<string, string[]>();

    for (const file of files) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, '/');
      const srcLayer = getLayer(rel);
      const allowed = ALLOWED_TARGET_LAYERS[srcLayer];
      const ui = UI_IMPORTS[srcLayer === 'ui-page' ? srcLayer : rel];
      if (!allowed && !ui) {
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
        const target = resolveCanonicalModuleFile(imp.targetRel);
        const targetLayer = getLayer(target);
        const permitted = ui ? allowsUiImport(ui, target, imp.isTypeOnly) : allowed.has(targetLayer);
        if (!permitted) {
          violations.push(
            `${rel} [${srcLayer}] -> ${imp.targetRel} [${targetLayer}]${imp.dynamic ? ' (dynamic)' : ''}`,
          );
        }
        // projection 仅允许读取 memory 的类型定义，禁止运行时值耦合
        if (srcLayer === 'projection' && targetLayer === 'memory' && !imp.isTypeOnly) {
          violations.push(`${rel} [projection] 仅允许 import type 自 memory/: ${imp.targetRel}`);
        }
        // 仅对运行时依赖检查模块循环依赖
        if (!imp.isTypeOnly) deps.push(target);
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
