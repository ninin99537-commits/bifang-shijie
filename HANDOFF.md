# 彼方世界交接记录

## 1. 当前总目标与验收标准

修复 [项目检查报告](docs/PROJECT_REVIEW_5378b72.md) 中全部 10 组问题，验证存档不会被旧进度覆盖、分支和约定时间准确、保密内容不外露、提示词及时更新，并通过项目三项检查和浏览器流程。本地验收已完成。工作基于 `5378b72`，尚未提交或发布。

## 2. 已完成改动清单

| 文件 | 关键改动 |
| --- | --- |
| `src/storage/sync.ts` | 第 1、2 项。用 `currentBranch` 从同一份快照准备上传，`syncChatPush` 只更新同步标记。`syncChatPull` 和 `checkPart` 在写入前核对进度、版本文件、聊天资料和记忆。`memoryPart` 按完整记录比对记忆，覆盖关联人物、公开时机、重要程度和失真标记。 |
| `src/storage/repository.ts`、`src/storage/indexeddb.ts` | `syncStamp`、`saveSyncCursor`、`commitSyncPull` 在内存和浏览器两种存储中保持一致。浏览器写入在同一事务内比对存档，发现冲突不落盘。 |
| `src/storage/schema.ts`、`src/ui/pages/TraceSettingsPage.vue` | `SyncManifestSchema` 增加聊天资料指纹，冲突提示同时适用于上传和下载。 |
| `src/engine/pipeline.ts` | 第 3 项。推演和 `switchSwipe` 复用上一楼寻址规则，只复用前情一致的回复。主模型两条检索路径都提前排除保密纪要。 |
| `src/engine/manual-ops.ts` | 第 4 项。`applyManualSnapshotUpsert` 对旧条目合并用户提交的字段，保留保密标记、相关人物、物品和技能别名。 |
| `src/ui/App.vue`、`src/ui/pages/CharactersPage.vue` | 第 5 项。人物页按当前聊天的传讯速度应用 `publicKnowledge`，目录和搜索使用同一份公开内容。切换视角关闭编辑框，保存时跳过未改动的状态。 |
| `src/director-bridge/api.ts` | 第 6 项。`getReachableRumors` 支持公开视角，与快照共用 `publicRumor`。 |
| `src/rules/story-time.ts` | 第 7 项。`promiseDeadline` 继承晚间时段，识别跨天的结束日期。 |
| `src/index.ts` | 第 8、9 项。`onWorldCommitted` 不再因其他聊天的查找任务延迟当前刷新。只缓存记忆编号，刷新时重读有效内容，重新计算可见的传闻与日程。 |
| `preview/checks/flows.mjs`、`preview/main.ts` | 第 10 项。浏览器检查按新版地区目录、关系图、记忆库、设置、推演及手机导航操作。翻转开关后恢复原状态，模拟远端按实际文件名制造冲突。 |
| `tests/sync-protocol.test.ts`、`tests/repair-regressions.test.ts`、`tests/player-ux-improvements.test.ts`、`tests/rules.test.ts` | 增加并扩展同步中断和并发修改、提示词刷新、跨分支同文回复、保密编辑、公开查询和约定期限测试。 |
| `dist/index.js` | 正式构建已更新，`dist/style.css` 经构建内容未变。 |
| `docs/PROJECT_REVIEW_5378b72.md`、`docs/DATABASE_SCHEMA.md`、`HANDOFF.md` | 保留修复前复现步骤，补充完整记忆核对规则、升级行为和当前验收结果。 |

## 3. 已运行验证与真实结果

- `pnpm typecheck` 通过。`pnpm test` 共 19 个文件、196 项全部通过，含五层依赖和工程规范检查。修复前有 185 项，上次交接时为 193 项。
- 本轮在 `tests/sync-protocol.test.ts` 增加 3 项。修复前只改关联人物会出现 `expected 'noop' to be 'synced'`，改动公开时机的错配文件也能写入。修复后重跑均通过。用 `5378b72` 生成的临时存档验证了首次拉取、再次拉取，以及本机改过正文或关联人物时的冲突保护。
- `pnpm build` 通过。仍有浏览器兼容数据较旧、依赖注释被忽略、打包脚本超过 500 kB 的提醒，均未阻止构建。`git diff --check` 通过。
- 用 Vite 在内存中构建预览并在本机 Chrome 运行 `preview/checks/audit.mjs`、`contrast.mjs`、`flows.mjs`。结构、键盘、点击区域、对比度、截断、缩放和完整交互流程均通过。此前旧版脚本报错 `Cannot read properties of null (reading 'click')`，已修复。
- 上轮 Chrome 额外实测保密线索编辑、切换视角、人物详情，3 项通过。本轮用两份独立浏览器存档和本机模拟文件服务验证上传期间新增楼层、断网、拒绝混合批次、保留记忆、并发编辑、关联人物变更、公开时机、重传和确认拉取，20 个检查点通过，浏览器错误 0 个。
- 当前没有尚未解决的测试失败。测试使用临时数据和模拟服务，未读写真实聊天、远端存档或调用真实模型。额外浏览器场景不计入 196 项。

## 4. 未完成事项与下一步第一条指令

报告的 10 组修复已完成，本地版本可用。没有待补的业务修改。如需继续到真实环境验收或发布，按以下顺序进行。

1. 先读本文件并运行 `git status --short`，核对上述未提交改动，保留用户后来增加的变更。不要重复实施已完成的修复。
2. 若用户安排真实环境验收，用独立测试聊天和测试设备验证酒馆文件服务上的同步与断网恢复。避免覆盖正式存档。
3. 仅在用户要求提交或发布时按要求处理。当前没有推送。

## 5. 关键约束与已排雷结论

- 遵守 `AGENTS.md`。本次没有 `.codegraph/`。未增加数据库表或常驻开关。改动源码后须重新运行三项检查，同步更新发布文件。
- 同步仍用固定文件名。中断时遇到旧清单与新内容不符会拒绝拉取，需要从原设备成功重传。已有真实存档曾经丢失的内容无法靠本次修复自动找回。
- 以前的同步记录没覆盖记忆的所有内容。升级后第一次拉取会逐条核对，双方已有记忆不同时会要求选择保留哪份。两端一致时自动完成核对。新上传的记忆文件和同步标记用 `full:` 区分完整比对格式。
- 同楼层文字相同也要核对父版本。编辑公开副本时不能把隐藏值当作用户主动清空。预览首页标题是故事时间，测试应恢复全局开关，模拟远端使用平铺文件名。
