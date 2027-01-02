import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { parse as parseVue } from 'vue/compiler-sfc';
import { buildStage1Messages, buildStage2Turn0Messages } from '@/engine/prompts';
import { buildStage2Tools } from '@/engine/stage2-tools';
import { detectAutonomousRelationSignals } from '@/rules/relation-rules';
import { ChatSwitchesSchema, Stage1OutputSchema, WorldDeltaSchema } from '@/storage/schema';
import { makeChatMeta, makeEntity, makeRelation, makeSnapshot } from './helpers/world-fixtures';

const SRC_ROOT = resolve(__dirname, '../src');

/** 保留字符串和分隔符，避免删除注释后把相邻标识符拼成一个字段。 */
function withoutComments(text: string) {
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, false, ts.LanguageVariant.Standard, text);
  let out = '';
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    out += token === ts.SyntaxKind.SingleLineCommentTrivia || token === ts.SyntaxKind.MultiLineCommentTrivia
      ? ' ' : scanner.getTokenText();
  }
  return out;
}

function readSwitchKeys(code: string, used: Set<string>) {
  const file = ts.createSourceFile('runtime.ts', withoutComments(code), ts.ScriptTarget.Latest);
  const switches = (expr: ts.Expression) =>
    (ts.isIdentifier(expr) && expr.text === 'switches') ||
    (ts.isPropertyAccessExpression(expr) && expr.name.text === 'switches');
  function visit(node: ts.Node) {
    if (ts.isTypeNode(node)) return;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      visit(node.right);
      return;
    }
    if (ts.isPropertyAccessExpression(node) && switches(node.expression)) used.add(node.name.text);
    if (ts.isElementAccessExpression(node) && switches(node.expression) && ts.isStringLiteralLike(node.argumentExpression)) {
      used.add(node.argumentExpression.text);
    }
    if (ts.isVariableDeclaration(node) && node.initializer && switches(node.initializer) && ts.isObjectBindingPattern(node.name)) {
      for (const binding of node.name.elements) {
        const key = binding.propertyName ?? binding.name;
        if (!binding.dotDotDotToken && (ts.isIdentifier(key) || ts.isStringLiteral(key))) used.add(key.text);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

function walkSrc(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkSrc(full));
    } else if (full.endsWith('.ts') || full.endsWith('.vue') || full.endsWith('.css')) {
      out.push(full);
    }
  }
  return out;
}

/**
 * 历史大文件行数棘轮上限（只允许重构变瘦，严禁继续往老文件里塞新功能；
 * 新增文件一律强制 <= NEW_FILE_MAX_LINES）
 */
const NEW_FILE_MAX_LINES = 800;
const LEGACY_LINE_RATCHET: Record<string, number> = {
  'rules/world-rules.ts': 3027,
  'ui/App.vue': 2053,
  'storage/schema.ts': 1963,
  'engine/pipeline.ts': 1671,
  'rules/relation-rules.ts': 1370,
  'ui/pages/WorldPage.vue': 1220,
  'ui/pages/TraceSettingsPage.vue': 1181,
  'host/st-host.ts': 1101,
  'ui/pages/GraphMemoryPage.vue': 1034,
  'projection/worldbook.ts': 1032,
  'ui/pages/CharactersPage.vue': 923,
  'ui/styles/pages.css': 864,
};

/** 已明确删除的废弃功能/只写不读死字段，严禁在后续 AI 会话中偷偷复活 */
const BANNED_RESURRECTIONS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'backstage_theater', pattern: /\bbackstage_theater\b/ },
  { label: 'on_demand_theater', pattern: /\bon_demand_theater\b/ },
  { label: '小剧场', pattern: /小剧场/ },
  { label: 'use_host_llm', pattern: /\buse_host_llm\b/ },
  { label: 'canUseHostLlm', pattern: /\bcanUseHostLlm\b/ },
  { label: 'createHostLlmCaller', pattern: /\bcreateHostLlmCaller\b/ },
  { label: 'respect_fear_value', pattern: /\brespect_fear_value\b/ },
  { label: 'core_changed_at_time', pattern: /\bcore_changed_at_time\b/ },
  { label: 'stagnant_rounds (旧死字段)', pattern: /\bstagnant_rounds\b/ },
  { label: 'truth_ref_id', pattern: /\btruth_ref_id\b/ },
  { label: 'resolved_mode', pattern: /\bresolved_mode\b/ },
  { label: 'source_quote', pattern: /\bsource_quote\b/ },
  { label: 'args_preview', pattern: /\bargs_preview\b/ },
];

describe('工程宪法自动看门狗（防膨胀 / 防死代码复活 / 防契约漂移）', () => {
  const allFiles = walkSrc(SRC_ROOT);
  const fileContents = new Map<string, string>(
    allFiles.map((abs) => [relative(SRC_ROOT, abs).replace(/\\/g, '/'), readFileSync(abs, 'utf8')]),
  );

  it('文件体积棘轮：新增文件不超过 800 行，历史大文件只准瘦身不准继续膨胀', () => {
    const violations: string[] = [];
    for (const [rel, content] of fileContents) {
      const lines = content.replace(/\r?\n$/, '').split(/\r?\n/).length;
      const maxAllowed = LEGACY_LINE_RATCHET[rel] ?? NEW_FILE_MAX_LINES;
      if (lines > maxAllowed) {
        violations.push(`${rel}: 当前 ${lines} 行，超过上限 ${maxAllowed} 行（请拆分深模块而非继续堆砌）`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('零死代码复活：已删除的废弃功能与只写不读死字段不得再次混入 src/', () => {
    const hits: string[] = [];
    for (const [rel, content] of fileContents) {
      for (const ban of BANNED_RESURRECTIONS) {
        if (ban.pattern.test(content)) {
          hits.push(`${rel} 出现已废弃标识 ${ban.label}`);
        }
      }
    }
    expect(hits).toEqual([]);
  });

  it('Stage 1 实际下发的 JSON 示例与解析契约逐键一致', () => {
    const chat = makeChatMeta({ switches: {
      skills: true, physiology: true, stance: true, romance_auto: true, romance_target_gender: 'opposite',
    } });
    const messages = buildStage1Messages({
      chat, baseSnapshot: makeSnapshot(), previousStoryTime: '', previousStoryDay: 1, latestReply: '', userInput: '',
    });
    const user = messages.find(m => m.role === 'user')!;
    const prefix = user.content!.slice(0, user.cache_prefix_len);
    const example = JSON.parse(withoutComments(prefix.slice(prefix.indexOf('{'), prefix.lastIndexOf('}') + 1)));
    expect(Object.keys(example).sort()).toEqual(Object.keys(Stage1OutputSchema.shape).sort());
    for (const key of ['visibility', 'reveal_note']) expect(example.on_scene_updates[0]).toHaveProperty(key);
  });

  it('Stage 2 幕后提示和提交工具分别覆盖全部变更字段，含组织与关系插槽', () => {
    const chat = makeChatMeta({ switches: { faction_turn: true, romance_auto: true } });
    const npc = makeEntity({ romance_mode: 'on' });
    const snapshot = makeSnapshot({
      entities: [npc, makeEntity({ entity_id: 'guild', kind: 'faction', name: '船行' })],
      relations: [makeRelation({ from_id: npc.entity_id, neglect_rounds: 3 })],
    });
    const focusNpcIds = [npc.entity_id];
    const messages = buildStage2Turn0Messages({
      chat, snapshot, focusNpcIds, hotMemories: [], storyTime: '', storyDay: 1, storyOrder: 1, timeSpanHours: 2,
      autonomousRelationSignals: detectAutonomousRelationSignals(snapshot, focusNpcIds),
    });
    const prompt = messages.map(m => withoutComments(m.content ?? '')).join('\n');
    const keys = Object.keys(WorldDeltaSchema.shape).sort();
    const words = new Set(prompt.match(/\b[a-zA-Z_]\w*\b/g));
    expect(keys.filter(key => !words.has(key))).toEqual([]);
    const tools = buildStage2Tools({ factionTurnEnabled: true, romanceEnabled: true });
    const commit = tools.find(t => t.function.name === 'commit_world_delta')!;
    const fields = commit.function.parameters.properties as Record<string, unknown>;
    expect(Object.keys(fields).sort()).toEqual(keys);
    for (const key of ['visibility', 'reveal_note']) {
      expect(fields.entity_updates).toHaveProperty(['items', 'properties', key]);
    }
  });

  it('开关活度守卫：ChatSwitchesSchema 中的每个配置项必须在运行时逻辑中被实际读取', () => {
    const used = new Set<string>();
    for (const [rel, content] of fileContents) {
      if (rel === 'storage/schema.ts' || rel.startsWith('ui/pages/') || rel.endsWith('.d.ts')) continue;
      if (!content.includes('switches')) continue;
      if (rel.endsWith('.ts')) readSwitchKeys(content, used);
      if (rel.endsWith('.vue')) {
        const { script, scriptSetup } = parseVue(content, { sourceMap: false }).descriptor;
        for (const block of [script, scriptSetup]) if (block) readSwitchKeys(block.content, used);
      }
    }
    expect(Object.keys(ChatSwitchesSchema.shape).filter(key => !used.has(key))).toEqual([]);
  });

  it('注释、示例字符串、类型和单纯写入均不计为读取', () => {
    const used = new Set<string>();
    readSwitchKeys([
      '// chat.switches.dead', '/* switches.fake */', 'const doc = "chat.switches.text";',
      'type Flag = typeof chat.switches.typeOnly;', 'chat.switches.writeOnly = false;',
      'const { enabled: active } = chat.switches;', 'if (chat?.switches /* 注释 */ .live) run(switches["key"]);',
    ].join('\n'), used);
    expect(used).toEqual(new Set(['enabled', 'live', 'key']));
    expect(withoutComments('real /* hidden */ // hidden')).not.toContain('hidden');
  });

  it('零调试残留：src/ 中禁止遗留 console.log', () => {
    const hits: string[] = [];
    for (const [rel, content] of fileContents) {
      if (/\bconsole\.log\s*\(/.test(content)) {
        hits.push(`${rel} 含调试 console.log`);
      }
    }
    expect(hits).toEqual([]);
  });
});
