# 彼方世界 · 工程宪法（最小「完美」实现）

> 本项目不追求堆砌抽象与防御性补丁，只追求**根因干净、结构极简、接口少而深、每行代码都有存在理由**。任何新会话进入本项目，编码与评审前必须先核对本文件。

## 0. AI 接手开工硬指令（每次新会话必守）

- **第一性原理先于修补（铁律）**：每次修复问题都**先别急着打补丁**，必须从第一性原理出发重新分析问题——先问自己：**「假设没有现在这套实现，你会怎么设计？」**再对比当前实现，找到问题**最早出现的地方**（源头数据结构、不变量、职责归属或接口契约），确认之后再决定怎么改。
- **动工前再答两问**：①是否直修根因（而非在外层叠特殊分支）、②若将来关闭或删除该功能，是否零残留零死字段。
- **交差前必跑三门禁**：`pnpm typecheck`（含全部 `.vue` 严格检查）+ `pnpm test`（含 `tests/architecture-deps.test.ts` 五层依赖守门与 `tests/engineering-guardrails.test.ts` 防膨胀/防死字段/防契约漂移看门狗）+ `pnpm build`（改动 `src/` 后同步更新 `dist/`），全绿方可交付。
- **向用户汇报用大白话**：用户非程序员，对外说明禁止堆砌代码术语与专业缩写。

---

## 1. 第一性原理与修根不打补丁

- 遇到 Bug、状态错位、耦合摩擦或性能/体积压力时，**禁止顺手在症状处贴补丁**；先按第一性原理推演「如果没有现有实现，最干净的模型/边界应该长什么样」，再回溯定位当前实现里**问题最早出现的位置**，回到源头数据结构、不变量或核心抽象修复。
- 严禁在调用链外层套 `if (fallback / compat / specialCase)` 补丁，严禁叠“兜底二号 / 三号”。
- 当一个修复需要改 3 处以上分散的 `if` 时，说明模型或职责边界建错了——停下来重构数据形状或深模块边界，而不是继续打补丁。

## 2. 单一事实源（SSOT）

- 每个领域对象与运行配置（含 `LlmConfig`、`MemoryRuntimeConfig`、`GlobalSettings`）只用**一份 Zod Schema** 定义在 `src/storage/schema.ts`，并通过 `z.infer<>` 推导 TypeScript 类型。
- 严禁手写与 Schema 重复的 `interface`，严禁把字段名、枚举值、表头散落复制到多个文件。
- 提示词里的字段说明与解析校验尽量同源生成，杜绝“提示词改了、解析器忘了”。

## 3. 不可变快照替代局部回滚

- 单聊热世界状态整包（`WorldSnapshot`）随 `Revision` **不可变落盘**。
- 删楼、重 roll、切回旧 Swipe、编辑回退的本质都是**移动 `chats.head_rev_id` 指针**。
- 记忆演化使用 `invalidated_rev_ids` 双时态失效锚点而非物理删除，回滚楼层时旧事实自动复活；长期孤儿数据统一交给异步 GC。

## 4. 深模块、少文件

- 把复杂度收进**少量接口极简、内部不变量严格**的纯函数模块（如 `world-rules`、`retrieval`、`hybrid-retriever`、`worldbook`）。
- 禁止为了“看起来分层”把 20 行逻辑拆成互相透传参数的薄壳文件，禁止无意义的一层包一层 adapter。
- 一个文件如果只有一个调用方且只是透传，直接内联回去。

## 5. 零预支、零死代码、零旧兼容

- 当前 Phase 不提前编写下一 Phase 的半成品、占位分支或“将来可能会用到”的配置项。
- 废弃的字段、分支、开关、文件**立刻彻底删除**，不留注释掉的尸体代码，也不留兼容性别名。
- 本项目完全独立，永远不为老版彼方 / 老版烟火写迁就代码。

## 6. 开关即插槽，关闭 = 零存在感

- 所有可选模块（势力博弈 `faction_turn`、生理监测 `physiology`、主角技能表 `skills`、自主恋爱线 `romance_auto`、L2 向量、L3 决策）统一经**模块插槽 / 策略表**接入。
- 关闭状态意味着：**工具不下发、提示词段不拼装、世界书列不出现、主循环里不散落零碎的 `if (xxxEnabled)` 补丁**。

---

## 7. 五层严格单向依赖架构（测试强制守门）

本仓库通过 `tests/architecture-deps.test.ts` 对 `src/**/*.{ts,vue}` 做静态依赖断言。**严禁跨层反向引入或循环依赖**，违反即 `pnpm test` 失败：

| 层级 | 目录 | 职责边界 | 允许依赖的内部层 |
|---|---|---|---|
| **Layer 0** | `src/storage/` | 契约 SSOT（`schema.ts`）、事件总线（`events.ts`）、仓储接口与实现（`repository.ts`/`indexeddb.ts`/`sync.ts`） | 仅限 `storage/` 内部 |
| **Layer 1** | `src/rules/`<br>`src/memory/`<br>`src/projection/` | 纯领域逻辑（零 DOM、零宿主）：世界结算规则 / 混合召回与去重演化 / 世界书与主 AI 记忆投影 | `storage/`；`projection/` 仅可读取 `memory/` 的检索类型，三者之间严禁循环依赖 |
| **Layer 2** | `src/engine/`<br>`src/director/` | 推演编排与内置可选剧情导演：`engine/` 负责 LLM 客户端、提示词、冷启动、手动编辑与 `WorldEngine`；`director/` 负责书纲、章契约、伏笔证据链、共创商议/灵感槽与 `DirectorEngine`（两者互不直接 import，均零宿主/DOM 依赖） | `engine/` → `storage/`、`rules/`、`memory/`、`projection/`<br>`director/` → `storage/`、`rules/`、`director-bridge/`（仅类型/只读接口）<br>均严禁碰 `host/`、`ui/` |
| **Layer 3** | `src/host/`<br>`src/director-bridge/` | 外部适配器边界：`host/` 是唯一允许碰 `SillyTavern`/`TavernHelper`/`localStorage`/DOM 注入的模块；`director-bridge/` 提供只读查询与事件订阅（服务外部脚本与内置导演） | `host/` → `storage/`、`projection/`<br>`director-bridge/` → `storage/`、`memory/`<br>两者互不依赖，且均严禁依赖 `engine/`、`director/` 或 `ui/` |
| **Layer 4** | `src/ui/`<br>`src/index.ts` | Vue 工作台与唯一组合根：`ui/pages/*` 为纯展示子页（仅收 props / 发 emit，严禁直接 import `host/`、`engine/`、`director/`、`memory/`、`storage/indexeddb`、`storage/sync`、`storage/repository`）；`index.ts` 与 `App.vue` 负责总装配与协调 | `index.ts` 与 `App.vue` 协调各层 |

> 扩展新能力（例如未来接入「剧情导演」或替换检索模型）时，只能沿上述单向边界接插槽，不得破坏下层纯粹性。

---

## 8. 核心业务不变量

1. **绝不拦腰截断自然语言**：落盘记忆、心声、反思以及冷启动读取原世界书条目时，禁止用 `.slice(0, N)` 硬切半句话改变原意；超预算时只允许按**完整条目/完整批次**切分或取舍。
2. **实体建档准入与零幽灵实体**：
   - Stage 1 严禁给一次性功能路人（群演、司机、店员、无戏份背景板）建档；重要但尚未报真名的角色允许以稳定特征暂代建档（`name_provisional: true`），后续揭名通过 `entity_renames` 合并改名、原代称转入 `aliases`，绝不分裂双档。
   - Stage 2 严禁私造实体表之外的幽灵角色；`threads` / `memories` / `disclosure_edges` 引用的实体必须真实存在（代码级校验），绝不把主角本人建档为 NPC。
3. **冷启动预载与活跃分离**：从角色卡与原世界书预载但尚未在正文出场的人物默认标记 `status: 'unintroduced'`（待登场），不混入「活跃众人近况」、也不在 Stage 2 幕后乱演；仅在蓝灯末尾以极简「未照面/久未露面人物」作存在备忘并生成按需绿灯初档，待正文提及或出现时自动激活。
4. **幕后节制与纪要定位**：Stage 2 必须感知本轮 `time_span_hours`，仅有地区节点或无实质幕后对象/时间推进时直接跳过不硬演；`narrative_note`（幕后纪要）定位为冷峻客观的**幕后状态变动台账**，严禁写成散文/小说式正文。
5. **双轨记忆闭环（零二次压缩）**：正面剧情记录为 `kind: 'chronicle'` 剧情纪要（含重要原话台词 `key_dialogue`），与 Stage 2 幕后台账彻底分家；主 AI 生成前按「≤250 条全量 / >250 条混合精选 250 条单行目录索引」+「Top-K 原貌与原话详情」双轨回流注入（受分支祖先链、`reveal_order` 与 `invalidated_rev_ids` 门禁保护）。
6. **真·非对称关系网、知情传播与三层 LOD**：支持全实体有向边（NPC↔NPC / NPC↔组织 / NPC↔玩家）与具名心结印记；信息沿关系边传播（如实转述或派生 `is_fallible` 走样记忆）；Stage 2 按三层 LOD（Tier 1 焦点≤6 人细演 / Tier 2 外围与组织走进度时钟 / Tier 3 静默背景）调度。

---

## 变更自检三问（每次提交前必问）

1. 这个改动是在**修根**，还是在给旧假设**贴补丁**？
2. 能不能用**更少的表、更少的工具、更少的参数、更少的文件**表达出完全相同的能力？
3. 是否遵守 5 层单向依赖与上述 6 条业务不变量？
