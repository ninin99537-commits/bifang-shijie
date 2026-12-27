import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import {
  ChatSwitchesSchema,
  Stage1OutputSchema,
  WorldDeltaSchema,
} from '@/storage/schema';

const SRC_ROOT = resolve(__dirname, '../src');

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
  'rules/world-rules.ts': 3946,
  'engine/pipeline.ts': 2599,
  'storage/schema.ts': 2324,
  'ui/App.vue': 2322,
  'ui/pages/TraceSettingsPage.vue': 1687,
  'rules/relation-rules.ts': 1487,
  'ui/pages/WorldPage.vue': 1346,
  'ui/pages/GraphMemoryPage.vue': 1334,
  'host/st-host.ts': 1254,
  'engine/bootstrap.ts': 1238,
  'ui/styles/pages.css': 1225,
  'projection/worldbook.ts': 1222,
  'memory/hybrid-retriever.ts': 1213,
  'ui/pages/CharactersPage.vue': 1088,
  'engine/prompts.ts': 1060,
  'ui/pages/NowPage.vue': 976,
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

  it('单一事实源与提示词对齐：Stage 1 / Stage 2 契约顶层字段均在提示词中声明', () => {
    const promptsSrc = fileContents.get('engine/prompts.ts') ?? '';
    const pluginSrc = fileContents.get('rules/plugins.ts') ?? '';
    const combinedPromptSrc = `${promptsSrc}\n${pluginSrc}`;

    const missing: string[] = [];
    for (const key of Object.keys(Stage1OutputSchema.shape)) {
      if (!new RegExp(`\\b${key}\\b`).test(combinedPromptSrc)) {
        missing.push(`Stage1OutputSchema.${key} 未在提示词中声明`);
      }
    }
    for (const key of Object.keys(WorldDeltaSchema.shape)) {
      if (!new RegExp(`\\b${key}\\b`).test(combinedPromptSrc)) {
        missing.push(`WorldDeltaSchema.${key} 未在提示词中声明`);
      }
    }
    for (const nestedKey of ['visibility', 'reveal_note']) {
      if (!new RegExp(`\\b${nestedKey}\\b`).test(combinedPromptSrc)) {
        missing.push(`关键字段 ${nestedKey} 未在提示词中声明`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('开关活度守卫：ChatSwitchesSchema 中的每个配置项必须在运行时逻辑中被实际读取', () => {
    const runtimeFiles = [...fileContents.entries()].filter(
      ([rel]) => !rel.startsWith('storage/schema') && !rel.startsWith('ui/pages/'),
    );
    const deadSwitches: string[] = [];
    for (const key of Object.keys(ChatSwitchesSchema.shape)) {
      const re = new RegExp(`\\b${key}\\b`);
      const used = runtimeFiles.some(([, content]) => re.test(content));
      if (!used) deadSwitches.push(`ChatSwitchesSchema.${key} 在运行时逻辑中未被使用`);
    }
    expect(deadSwitches).toEqual([]);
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
