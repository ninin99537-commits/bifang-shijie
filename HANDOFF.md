# 彼方世界交接记录

## 1. 当前总目标与验收标准

跨不同角色卡和世界观，保证剧情记忆按知情范围回流、约定与目标按依据推进、组织行动有明确授权、可选资源数值随当前回复正确显示。验收要求为本地三项工程检查、浏览器预览、GitHub 主分支核对，以及用户自行更新后的真实环境只读核对。

本轮用户明确要求上传 GitHub、写交接，由用户自己在酒馆更新。程序提交为 `923b14fd40`，基于 `4a1bee2`，含正式产物与前三批修改。本文件随后的文档提交只更新交接。不要把仓库更新当成用户已完成安装。用户明确要求不让代码根据词句猜测剧情，不对单张卡或题材定制，也不要求所有卡使用 MVU。

## 2. 已完成改动清单

- `src/storage/schema.ts` 统一单项知情、转述来源、更正编号、约定进展和截止时间、个人目标、组织代表与可选资源。`resourceFieldKey` 按完整路径区分同名项，`formatResources` 只展示已选数值或原备注中的一种。
- `src/rules/world-rules.ts` 的 `applyStage1Output`、`applyWorldDelta`、`reconcileIncomingMemories`、`applyKnowledgePropagations` 区分整楼纪要和单项认知，按知情人与来源编号传播、更正，未收到更正的人保留旧认知。`settleGoalProgress`、`settleContinuations`、`moveEntity` 分别处理有依据的目标变化、接续项编号和位置迁移。`selectResourceFields` 按路径逐项取数，零值有效，已选项缺失时沿用原值。
- `src/rules/story-time.ts`、`src/engine/manual-ops.ts`、`src/engine/bootstrap.ts` 处理明确的日期、时间、通信条件和刻度归属。约定可只报部分交付，保留原约、期限和进展。未兑现的约定不计入资源。
- `src/rules/relation-rules.ts`、`src/rules/social-contact.ts`、`src/rules/plugins.ts` 与 `src/engine/prompts.ts` 只允许现场授予或撤销委托。`factionRepresentatives` 为提示和结算提供同一份离场代表名单。委托原话随组织提供，普通关系超过 16 条也不会挤掉授权范围。组织回合关闭或冷却时不下发决策字段。
- `src/memory/retrieval.ts`、`src/memory/hybrid-retriever.ts`、`src/projection/worldbook.ts` 与 `src/engine/pipeline.ts` 中的 `buildRecallQueriesFromMessages`、`buildSnapshotRecallCandidates` 让最新完整消息与近期上下文分工，保留约定与原话候选，区分未证实消息。超限且无匹配时仅保留近期保底。
- `src/host/st-host.ts` 的 `readMessageResources` 核对聊天、楼层、当前回复和原文指纹。`src/index.ts` 接入读取函数。`src/engine/pipeline.ts` 的 `runRoundImpl` 在现场提取后读目标楼，合批只读末楼。`syncWorldbookForChat` 在生成前补读迟到的变量，更新本次发送的副本，不回写历史。`updateProtagonist` 在保存时重核快照与变量，拒绝失效的新选项。
- `src/ui/App.vue`、`src/ui/pages/NowPage.vue` 只在上帝视角编辑近况时提供关联选择，切换回复期间阻止旧表单保存。`src/ui/pages/WorldPage.vue` 支持公历或剧情日截止时间，清除日期后保留原话。`src/ui/pages/CharactersPage.vue`、`src/ui/pages/GraphMemoryPage.vue` 同步约定进展、知情范围和未证实标记。
- `preview/main.ts`、`preview/checks/flows.mjs` 提供本地虚构数据和真实点击验证。`tests/message-resources.test.ts`、`tests/explicit-outcomes.test.ts` 已加入版本管理。其余回归用例见 `tests/repair-regressions.test.ts` 等。`docs/ARCHITECTURE.md`、`dist/index.js` 已同步，样式构建结果无内容变化。可运行 `git diff --name-only 4a1bee2 923b14fd40` 查看完整 38 个文件。

## 3. 已运行验证与真实结果

- 修复前 `pnpm exec vitest run tests/message-resources.test.ts tests/explicit-outcomes.test.ts` 复现 2 项失败。虚构背包余额已由 4 变为 0，生成前仍收到 4。关系较多时缺少受托人的原话。另用本地浏览器复现编辑框沿用打开时的数值、切换回复后提示已保存。上述场景修复后均通过。
- `pnpm typecheck` 通过。`pnpm test` 21 个文件 220 项全部通过，包括分层和工程约束。`pnpm build` 138 个模块通过。`pnpm preview:build` 140 个模块通过。构建有依赖注释、浏览器数据版本、脚本体积提示，没有降低限制。
- 本地预览使用独立浏览器和虚构数据，运行 `node preview/checks/audit.mjs`、`node preview/checks/contrast.mjs` 和 `node preview/checks/flows.mjs`，均退出 0，交互流程包含 124 个检查点。另核对了数值迟到、同楼切换回复、正文变更和切换前一楼时立即保存。`git diff --cached --check` 通过。
- 上传前只读核对了用户已打开的工作台，约定编辑仍显示旧版字段。已取消、返回设置页并收起工作台。酒馆助手公开实现按指定楼层和该楼当前回复取变量。未安装、刷新酒馆、发送消息、重推、改档、代选变量或调用付费模型。真实环境的变量到达顺序、原有账目差异原因、真实模型表现仍未验证。

## 4. 未完成事项与下一步第一条指令

1. 用户新会话发送「阅读 HANDOFF.md 继续执行」后，先读 `AGENTS.md` 和本文件，运行 `git status --short --branch`、`git log -2 --oneline`，确认程序提交及工作区状态。已完成的修改无需重新开发或重复发布。
2. 等用户自行更新后，在已授权且仍打开的目标聊天只读核对版本。可通过「世界 → 暗线与约定 → 编辑」查看「期限原话」「进展或结果（选填）」，随后取消。再到「上帝视角 → 此刻 → 主角近况 → 改近况」查看是否有「关联楼层变量」。只有匹配该快照的回复存在可用数值时才显示，不要擅自勾选或保存，结束时恢复视角并收起。
3. 若用户已自行关联且自然产生新回复，核对该回复对应的数值、下一次生成前的注入与分支隔离。只有用户提供适合的组织回合时再查模型是否按委托范围报告行动。缺少新版、新楼层或明确授权时如实说明未验证项，不自行制造聊天事件。

## 5. 关键约束与已排雷结论

- 事件含义、消息真伪、知情范围、动机、进展、履约、相对时间和具体授权范围由模型结合原文判断。代码核验编号、权限、结构、数值、状态和分支。缺依据保持原状态。禁止用自然语言关键词、正则或相似阈值代替语义判断。
- 可选资源只读消息 `display_data` 的数值或数组首位数值，不运行正文命令，不自动选字段。不关联的卡照常使用原资源备注。迟到数值的生成前补读不会改写已保存的历史值。旧回复、同名路径和其他聊天的数据不能混用。
- 严守分层、原话完整性、分支回滚、可选功能关闭时隔离和文件行数限制。仓库没有 `.codegraph/` 时不建索引。改动代码后重跑三项检查并更新 `dist/`。
- 公开仓库、测试、日志和交接文件禁止记录私人对话、真实变量表、凭据和个人信息。现有上传授权仅限本次已验证内容。后续不要自行安装、发言、触发模型、重算或改动用户存档。
