# 彼方世界 · 系统架构设计（ARCHITECTURE）

> 本文档与当前代码保持同步，说明「彼方世界（ElsewhereWorld）」的模块边界、冷启动建档、双阶段 Agent 推演管线、工具契约、三路记忆召回、模块插槽、世界书零剧透投影及对外接口。工程宪法见 [AGENTS.md](../AGENTS.md)，数据模型与同步协议见 [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md)。

---

## 1. 设计总纲与硬红线

1. **最小「完美」实现（见 [AGENTS.md](../AGENTS.md)）**
   - 修根不打补丁、Zod 单一事实源（`src/storage/schema.ts`）、整包不可变快照替代局部回滚、深模块少文件、零死代码、开关即插槽。
2. **后台演戏像活人，前台注入极克制**
   - 后台允许幕后主脑进行多轮思考、检索旧账、掷阻力签、裁决冲突、演化暗线与（可选）隔离小剧场；
   - 前台通过世界书或原生内存注入给主 AI 的内容严格防全知、防剧透，明细按名称/别名绿灯按需唤醒。
3. **AI 演戏与报事实，代码管硬规则**
   - 模型只报客观事实与意图（立场/恋爱/生理均禁止模型输出数字）；
   - 代码统一接管：时间解析与跨日边界、立场/恋爱/生理数值与周期、阻力签与多方冲突掷骰、暗线过期 `[错过]` 扫除、天气与主角临时状态跨日自动清扫、消耗品终态词自动清理、传闻传播时滞、写入白名单、冻结承诺保护与防诈尸。
4. **物理隔离防全知（不靠提示词赌自觉）**
   - **现场 vs 幕后隔离**：Stage 1（现场书记员）是唯一接收本轮正文与玩家输入的环节；Stage 2（幕后世界主脑）完全拿不到正文、玩家输入，也拿不到主角衣着/随身物品/技能/剧情续接点，彻底避免幕后推演围着主角转。
   - **角色 vs 角色隔离（小剧场）**：参与者各自只带自己的档案、信念结晶与本人有来源记忆，绝不共享他人秘密与暗线。
5. **逐级优雅降级，绝不断线**
   - Embedding 向量、Gemini Decisions 精排、独立幕后模型或跨端同步任意一环异常，均告警记入 `run_traces` 并回退到可用层级，绝不阻断主更新落盘。

---

## 2. 五层严格单向依赖架构

仓库通过 `tests/architecture-deps.test.ts` 对 `src/**/*.{ts,vue}` 静态校验依赖方向：

```mermaid
flowchart LR
    ST["SillyTavern / TavernHelper"]
    L3H["Layer 3: host/"]
    L3D["Layer 3: director-bridge/"]
    L4["Layer 4: ui/ & index.ts"]
    L2["Layer 2: engine/"]
    L1R["Layer 1: rules/"]
    L1M["Layer 1: memory/"]
    L1P["Layer 1: projection/"]
    L0["Layer 0: storage/"]

    ST <--> L3H
    L4 --> L3H
    L4 --> L2
    L4 --> L1P
    L4 --> L0
    L2 --> L1R
    L2 --> L1M
    L2 --> L1P
    L2 --> L0
    L1R --> L0
    L1M --> L0
    L1P --> L0
    L3H --> L1P
    L3H --> L0
    L3D --> L1M
    L3D --> L0
```

- `storage/`、`rules/`、`memory/`、`projection/`、`engine/` 零 DOM / 零 SillyTavern 全局依赖，可在 Node + Vitest 下使用 `MemoryWorldRepository` 全量单测。
- `ui/pages/*` 为纯展示子页，仅通过 props/emit 与 `App.vue` 通信。

---

## 3. 世界冷启动与单轮推演管线

### 3.1 世界冷启动（`src/engine/bootstrap.ts`）

- 首次初始化前读取角色卡设定、场景、开场白、主角 Persona 以及全部来源世界书（角色主书 / 附加书 / 聊天书 / 全局书），仅跳过插件自生成条目。
- 支持一键调用 AI 智能筛选（仅发条目名、关键词与 ≤80 字去脚本线索）剔除文风、排版、MVU 变量更新脚本等杂音，按角色卡记忆勾选状态，**绝不修改酒馆原世界书**。
- 建档时按**完整条目分批**送入模型（单批默认 10,000 字预算，单条超预算也整条送入，严禁拦腰截断），建立地区父子层级树、组织隶属树、人物驱动内核、初始关系边、初始暗线/日程/刻度/传闻，以及可选的主角动态/初始关键物品/初始未解线索/（开启时的）初始技能。
- 未在开场白出场的人物标记 `status: 'unintroduced'`（待登场），不混入活跃人物也不参与幕后乱演，待正文出场或提及自动激活。

### 3.2 单轮双阶段管线（`src/engine/pipeline.ts`）

```mermaid
sequenceDiagram
    participant ST as SillyTavern 正文完成
    participant S1 as Stage 1 现场书记员(1步)
    participant RULE as 代码规则引擎
    participant DB as IndexedDB(新 rev)
    participant S2 as Stage 2 幕后主脑(tools循环)
    participant TH as 隔离小剧场(可选)
    participant WB as 世界书/内存注入

    ST->>S1: 去标签正文 + 玩家输入 + 前情摘要 + 上轮基准状态
    S1-->>RULE: 时间/天气/所在/在场变动/纪要/续接点/主角动态/物品/线索/关系事件
    RULE->>RULE: 规则结算 + 过期清扫 + 去重演化 + 知情传播
    RULE->>DB: 写入基准快照与记忆（Stage 1 成果先落盘保底）

    Note over S2: 物理隔离：不传正文、玩家输入、主角衣着/物品/技能/续接点
    DB->>S2: Turn 0 固定缓存前缀 + LOD 焦点/外围 + 碰撞/拐点/危机雷达
    loop turn = 1 .. maxTurns (默认 8, 可配 2~12)
        S2->>DB: query_memory / inspect_entity / roll_resistance / resolve_conflict
        opt 小剧场开关开启且本轮未用过额度(硬限 1 场)
            S2->>TH: run_backstage_scene(2~3 人)
        end
    end
    S2->>RULE: commit_world_delta (撞上限 toolChoice='none' 强制收官)
    RULE->>DB: 原子更新 rev + 写入 scenes / run_traces
    DB->>WB: 双轨记忆召回 + 增量 Diff 投影至世界书或原生内存
```

#### Stage 1 · 现场书记员（固定 1 步）
- 唯一看见本轮正文与玩家输入；支持过滤 `<think>`、`<thought>`、`<aftertalk>` 及内置元标签（保留 `<time_start>/<time_end>` 供时间定位）。
- 提取并确定性落地：
  - 权威时间、流逝时长、天气（带 `weather_day` 跨日自动过期）、玩家所在地区；
  - 实体建档/暂代名合并改名（`entity_renames`）/在场增量更新/已故报告；
  - 正面剧情纪要（`kind: 'chronicle'`，含 `key_dialogue` 原话，严禁权力滤镜与结尾抒情升华废话）；
  - 冻结承诺（`new_promises` / `resolved_promise_ids`）、立场/自主恋爱/生理/社交关系与知情传播；
  - 现场活账本：`continuation_points`（每轮重算）、`protagonist_update`（状态带恢复日自动清扫）、`item_ops`（支持 `remove` 与终态词自动清理）、`clue_ops`（结案即移出）、及开启技能开关时的 `skill_ops`。

#### Stage 2 · 幕后世界主脑（单会话缓存工具循环）
- 支持在设置页单独配置独立幕后模型（`backstage_llm`），未配置时与 Stage 1 共用主接口。
- **三层 LOD 调度**：Tier 1 焦点（≤6 名活跃幕后人物细演）、Tier 2 外围人物与活跃组织（走进度时钟低频推进）、Tier 3 待登场/休眠/已故（0 token 挂机）。
- **纯代码零 token 雷达**：时空与利益碰撞雷达（`detectCoLocationCollisions`）、高压刻度临界引爆令（`detectMetricCrises`）、信念拐点检测（`detectBeliefInflections`）、忽视度与自主关系动态雷达（`detectAutonomousRelationSignals`）。
- **前缀缓存设计**：常驻世界观基线置顶并传 `cache_prefix_len`；循环内仅在消息数组尾部追加 `assistant(tool_calls)` 与 `tool` 响应，最大化命中 Anthropic / OpenAI / DeepSeek / Gemini 前缀缓存。

#### Stage 2 正交工具集（核心 5 把；开小剧场时 6 把）

| 工具名 | 职责与代码护栏 |
|---|---|
| `query_memory` | 调三路记忆检索旧账，返回结果附带时间区间盲区雷达与降级状态 |
| `inspect_entity` | 按需精读实体完整档案、关系、未了推进项与暗线，避免 Turn 0 过胖 |
| `roll_resistance` | 代码随机掷阻力签（`顺利 / 磕绊但成 / 受阻 / 反噬暴露`），防幕后开挂 |
| `resolve_conflict` | 多方冲突裁决（结合组织体量与筹码修正 + 随机骰），强制落实双方实质得失 |
| `run_backstage_scene` | **仅 `backstage_theater` 开启时下发**，每轮硬限最多 1 场 2~3 人隔离视角实演，实录落 `scenes` |
| `commit_world_delta` | 提交本轮幕后台账（`narrative_note`）、焦点头条、心声、实体/暗线/刻度/传闻/揭晓边/线索/记忆/反思/关系变更；撞 `maxTurns` 时强制收官 |

---

## 4. 双轨主 AI 记忆与三路混合检索

每次提交世界状态或主 AI 生成前，`WorldEngine.prepareMainAiContext` 装配双轨记忆（严格受当前分支祖先链、`reveal_order`、`invalidated_rev_id` 与 `visibility !== 'secret'` 保护）：

1. **轨道 A · 宏观时间线目录（`chronicle_index`）**：正面剧情纪要 `≤250` 条全量按序单行注入；`>250` 条时固定保底最近 50 条，其余 200 席从早年纪要走混合召回精选并按序排好，**绝不做二次压缩**。
2. **轨道 B · 原貌与原话回溯（`recalled_memories`）**：跳过最新 1 条（已在聊天末尾），固定保底倒数第 2~3 条正面纪要，其余名额从历史记忆 + **未入蓝灯的可达公开传闻与公开日程/事态**统一走三路混合召回：
   - **L1 本地混合粗排**：BM25F + 实体置信池 + 共现图谱（PMI）+ MMR 去重 + 稀有度与时间桶均衡 + 延迟揭晓边双向打通；
   - **L2 Embedding 向量（可选）**：冷表 `memory_vectors` 按 `content_hash` 增量索引，与 L1 做 RRF 融合；
   - **L3 Gemini Decisions 精排（可选）**：多 Key 轮询 + 受控并发（4~6 路）两阶段零截断 0~3 分级评判（`≤40` 条全量并发原文细评、`41~240` 条全量并发概要粗筛并剪枝 `<0.5` 无关项后取 Top-40 全文细评、`>240` 条保留 L1/L2 命中并优先补齐铭刻/里程碑/近期至 240 条上限）；以“不知情是否会误解眼前情境或写出 OOC 反应”为分界，配纯寒暄 0 分短路与 `minScore` 门控；另可选开启「绿灯档案语义补亮（`semanticGreenlight`，默认关闭）」与记忆召回并行扫描未命中关键词的活跃人物/重逢/重要物品绿灯（高门槛 ≥2.4、每轮硬限 2 条）；任意外部层不可用自动静默降级至下一层。详细研究依据与取舍见 [RETRIEVAL_DESIGN.md](./RETRIEVAL_DESIGN.md)。
3. **可观测性**：每次召回发出 `recall:updated` 事件，在「轨迹与设置 → 轨迹」页展示本轮命中条目（标注 `近期保底` / `混合召回`、模式、降级原因与手动刷新按钮）。

---

## 5. 可插拔模块与全局总开关

- **全局总开关（`GlobalSettings.enabled`，默认 `true`）**：关闭后中断在途任务、门控全部宿主事件与手动入口（0 API 调用）、清空内存注入并清扫本扩展写入的世界书条目；若当前聊天世界书清理后变空且未被角色卡/全局绑定，则安全解绑并删除空书。重新开启后直接从本地 IndexedDB 完整恢复。
- **按聊模块开关（`ChatSwitches`）**：
  - `stance`（默认开）：非恋爱 NPC 立场单轴；
  - `romance_auto`（默认开）+ `romance_target_gender`（默认 `opposite`）：自然私聊/暧昧信号自主激活恋爱线，带依恋类型、底线、冷战/吃醋/独处缓冲、T+2 裂痕预警、主动破局离开与单人三态（`auto / on / blocked`）；
  - `faction_turn`（默认关）：每 3 剧情日或高压刻度 ≥75 触发组织级博弈回合；
  - `backstage_theater`（默认关）：每轮最多自动实演 1 场隔离对手戏（关闭时工具不下发，且「此刻」页的手动展开入口一并隐藏，保持零存在感）；
  - `physiology`（默认关）：女性生理周期与孕期防全知追踪；
  - `skills`（默认关）：主角技能表（蓝灯简目 + 绿灯详情，关闭时零提示词与世界书开销）。

---

## 6. 世界书 / 内存零剧透投影（`src/projection/worldbook.ts`）

所有条目统一由 `projectWorldbookEntries` 生成，再按 `worldbook_target`（`memory` / `chat` / `char_primary` / `off`）增量 Diff 同步（零变更 0 写盘）；其中 `role === 'memory'` 的动态召回回溯**始终走 `setExtensionPrompt` 内存注入**，避免每楼写盘抖动。

| 条目 | 灯光 | 内容与防剧透边界 |
|---|---|---|
| `【彼方世界】世界与众人概览` | 蓝灯常驻 | 时刻与未过期天时、待接续、主角动态近况、所在地区局势、本地异象（仅表象）、本地最多 3 条底噪传闻、最紧迫 3 条公开日程/事态、全部公开地区与组织名录、活跃众人近况、未照面/久未露面极简点名、已故防诈尸名单、重要物品简目、（开启时）主角技能简目 |
| `【彼方世界】未解线索与信息差` | 蓝灯常驻（非空生成） | 仅输出 `visibility !== 'secret'` 的未结案线索，明确标注知情者与未知/误解者，防主 AI 代角色全知 |
| `【彼方世界】人物明细·<名>` | 绿灯（名 + 模型生成自然别名 + 已揭晓马甲） | 公开档案、外貌/性格/来历/口癖、当前状态、目标/心事/异常痕迹/筹码、关系与心结、未了公开约定、受控生理提示（绝不透出 `secret_scheme` 与未确认孕期） |
| `【彼方世界】组织动态·<名>` / `地区动态·<名>` | 绿灯 | 全部公开组织（含具名负责人为关键词）与公开地区详档；保密组织/隐秘地区严禁生成 |
| `【彼方世界】阔别重逢·<名>` | 绿灯（按需） | 阔别达阈值且有余波或旧约时生成重逢桥接提示（无楼层号等出戏词） |
| `【彼方世界】未照面档案 / 冷档案 / 已故档案` | 绿灯 | 未照面初档、久未出场备忘、已故档案防诈尸 |
| `【彼方世界】重要物品·<名>` / `主角技能·<名>` | 绿灯（有详情/效果才生成） | 仅当物品填有 `detail` 或技能（开启时）填有 `effect` 时生成，按名称与别名唤醒 |
| `【彼方世界】剧情纪要目录` | 蓝灯常驻 | ≤250 条正面剧情时间线目录（带「过往既成事实、切勿重演」引导头） |
| `【彼方世界】相关历史记忆回溯` | 内存动态注入 | 本轮混合召回的相关记忆完整详情与 `key_dialogue` 原话 |

---

## 7. 剧情导演预留接口（`src/director-bridge/api.ts`）

通过 `globalThis.ElsewhereWorld = { api, events }` 暴露只读边界（不向全局脚本暴露内部 `engine`）：

- **`WorldReadAPI`**：`getCurrentRevision`、`getActiveEntities`、`getActiveThreads`、`getReachableRumors`、`getRelations`、`searchMemories`、`getRecentScenes`。
- **`WorldEventBus` 只读订阅事件（通过 `readonlyView()` 暴露，禁止外部伪造 `emit`）**：`stage1:committed`、`round:committed`、`recall:updated`、`world:bootstrapped`、`thread:missed`、`secret:revealed`。
