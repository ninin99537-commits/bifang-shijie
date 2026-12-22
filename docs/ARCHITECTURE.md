# 彼方世界 · 系统架构设计（ARCHITECTURE）

> 本文档是 `彼方世界/`（暂定英文名 `ElsewhereWorld`）的技术与机制蓝图，所有模块边界、工具契约、降级规则与防剧透红线以此为准。工程宪法见 [AGENTS.md](../AGENTS.md)，配套数据库与同步规范见 [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md)。

---

## 1. 设计总纲与硬红线

### 1.1 五条不可违背的铁律

0. **最小「完美」实现（见 [AGENTS.md](../AGENTS.md)）**
   - 修根不打补丁、单一事实源（Zod Schema 唯一定义）、不可变快照替代局部回滚、深模块少文件、零预支零死代码、开关即插槽（关闭 = 零存在感）。
1. **后台演戏像活人，前台注入极克制**
   - 后台允许幕后主脑进行多轮思考、检索旧账、掷阻力签、演化暗线与（可选）隔离小剧场；
   - 最终写入酒馆世界书给主 AI 读取的内容必须保持**低 token、严防全知、按人名与场所 0-token 绿灯按需唤醒**。
2. **AI 演戏与报事实，代码管硬规则**
   - 模型只输出意图、自然语言推演与结构化事实事件（如 `{ 方向: '拉近', 强度: '中', 依据: '...' }`）；
   - **代码统一接管**：剧情时间校验与边界钳制、立场/恋爱/生理数值结算、阻力签掷骰、暗线过期 `[错过]` 扫除、传闻地域可达性过滤、写入白名单、冻结内容保护、防诈尸。
3. **物理隔离防全知（不靠提示词赌自觉）**
   - **现场 vs 幕后隔离**：Stage 1（现场书记员）是唯一能看见本轮正文与玩家输入的环节；Stage 2（幕后世界主脑）在独立会话中运行，**完全拿不到本轮正文与玩家输入**，只看到目标时刻、常驻设定与上一轮/刚落基准的库内状态。
   - **角色 vs 角色隔离（小剧场开启时）**：参与 `run_backstage_scene` 的每名角色各自只携带自己的档案、信念结晶与本人有来源的记忆，互不共享秘密与暗线。
4. **逐级优雅降级，绝不断线**
   - Embedding 向量服务、Gemini Decisions 精排、可选副模型、跨端同步或可选小剧场中任意一环超时/限流/异常，只告警并记录到 `run_traces`，自动回退到更基础的可用层级，**绝不阻断主更新落盘**。

### 1.2 系统全景图

```mermaid
flowchart LR
    ST["SillyTavern 宿主<br/>(聊天事件 / 楼层 / Swipe / ST Files)"]
    HOST["host/<br/>宿主适配器 & TavernHelper 桥接"]
    ENG["engine/<br/>Stage 1 现场书记员<br/>Stage 2 幕后主脑工具循环"]
    MEM["memory/<br/>L1 本地混合粗排<br/>L2 Embedding + RRF<br/>L3 Decisions 精排"]
    RULE["rules/<br/>时间 / 阻力 / 过期扫除<br/>立场 / 恋爱 / 生理 / 校验"]
    STORE["storage/<br/>Repository 抽象层<br/>IndexedDB 6 表 + 同步"]
    PROJ["projection/<br/>蓝灯概览 / 绿灯明细<br/>场所痕迹 / 重逢桥接"]
    DIR["director-bridge/<br/>WorldReadAPI & EventBus"]
    UI["ui/<br/>Vue 3 五页自适应工作台<br/>(沉浸见闻 / 上帝视角)"]

    ST <--> HOST
    HOST --> ENG
    ENG <--> MEM
    ENG <--> RULE
    ENG <--> STORE
    MEM <--> STORE
    RULE <--> STORE
    STORE --> PROJ
    PROJ --> HOST
    STORE --> DIR
    STORE <--> UI
    ENG -.进度与轨迹.-> UI
```

---

## 2. 宿主形态与目录分层规划

### 2.1 宿主形态：SillyTavern 原生扩展（Extension）

放弃酒馆助手脚本的双层嵌套 iframe 形态，直接作为 **SillyTavern 原生扩展**运行：
- 消除匿名 40×40 iframe 裁切、样式反复复制（`copyStylesTo`）与移动端弹窗受限问题；
- 可直接渲染全屏/抽屉式自适应工作台（PC 宽屏多栏、手机底栏单页），并兼容 TauriTavern；
- 通过 `host/` 适配层统一读写酒馆聊天消息、Swipe 状态、ST Files 文件接口，并在检测到酒馆助手可用时复用 `TavernHelper` 世界书接口，无酒馆助手时走 ST 原生世界书 API。

### 2.2 规划目录结构

```text
彼方世界/
├── README.md
├── manifest.json                   # [Phase 1] ST 原生扩展清单
├── package.json                    # [Phase 1] 独立构建配置（Vue 3 + TS + Vite/Rollup）
├── docs/
│   ├── ARCHITECTURE.md             # 本文档
│   └── DATABASE_SCHEMA.md          # 纯 IndexedDB 分表与同步协议
└── src/
    ├── host/                       # 唯一宿主边界：ST 事件、楼层读写、世界书 API、ST Files 传输
    ├── storage/                    # Repository 接口、IndexedDB 6 表实现、指针回滚、GC、增量同步
    ├── memory/                     # L1 BM25+图谱+稀有度/时间桶/揭晓门禁、L2 向量+RRF、L3 决策精排与降级
    ├── rules/                      # 纯函数规则：时间校验、DiffApplier、过期扫除、传闻演化、立场/恋爱/生理
    ├── engine/                     # Stage 1 书记员、Stage 2 主脑 tools 循环、小剧场调度、LLM 流式与缓存统计
    ├── projection/                 # 世界书蓝/绿灯条目生成、场所 0-token 痕迹聚合、阔别重逢桥接
    ├── director-bridge/            # 对外预留 WorldReadAPI 与 WorldEventBus（供剧情导演订阅）
    └── ui/                         # Vue 3 五页自适应工作台（此刻/人物/世界/关系与记忆/轨迹与设置）
```

**分层纪律**：`memory/`、`rules/`、`engine/`、`storage/repository.ts` 禁止直接依赖 DOM 或 `SillyTavern` 全局对象，确保所有核心逻辑可在 Node/Vitest 下用内存 Fake Repository 独立单元测试。

---

## 3. 单轮推演管线与缓存友好 Agent 设计

每轮新 AI 正文生成完成后（经防抖确认稳定；可选「慢一步」分析 N−1 层），按以下双阶段流水线**随楼层深度演完再同步**：

```mermaid
sequenceDiagram
    participant ST as SillyTavern 正文完成
    participant S1 as Stage 1 现场书记员(1步)
    participant RULE as 代码规则引擎
    participant DB as IndexedDB(新修订版 rev)
    participant S2 as Stage 2 幕后主脑(tools 循环)
    participant TH as 隔离小剧场(开关/最多1场)
    participant WB as 世界书投影

    ST->>S1: 本轮正文 + 玩家输入 + 上轮基准热状态
    S1-->>RULE: 权威时间 / 主角地区 / 在场变动 / 新承诺 / 原始事件 / 世界涟漪
    RULE->>RULE: 数值结算 + sweepWorldLedger + refreshRumors
    RULE->>DB: 写入基准状态（Stage 1 成果先落盘保底）

    Note over S2: 物理隔离：不传本轮正文与玩家输入！
    DB->>S2: Turn 0 固定缓存前缀(法则 + 常驻设定 + 热状态 + 到期推进 + 预筛热记忆)
    loop turn = 1 .. maxTurns (默认 8, 可配 2~12)
        S2->>S2: 思考并决定 tool_calls (或收工)
        opt 检索与勘察
            S2->>DB: query_memory / inspect_entity / roll_resistance
            DB-->>S2: 结果(尾部追加，保持前缀逐字节不变以命中缓存)
        end
        opt 小剧场开关开启且本轮未用过额度(硬限 1 场)
            S2->>TH: run_backstage_scene(2~3 人, 地点, 缘由)
            TH-->>S2: 隔离实演实录 + 各方主观偏见记忆摘要
        end
    end
    S2->>RULE: commit_world_delta (含可选 reflections；撞上限时 toolChoice='none' 强制收官)
    RULE->>RULE: DiffApplier 白名单 + 冻结校验 + 来源校验 + 防诈尸
    RULE->>DB: 原子更新当前 rev + 写入 scenes / run_traces
    DB->>WB: 重新生成蓝/绿灯条目与场所痕迹
```

### 3.1 Stage 1 · 现场书记员（固定 1 步）

- **唯一能看见本轮正文与玩家输入的调用**，职责纯粹：精准提取现场事实，不做自由发挥。
- **输入**：本轮新增正文（过标签过滤）、玩家输入（独立 system 段）、上一轮权威时间与主角地区、现有实体名录与未了冻结承诺摘要、命中的世界书常驻与关键词条目。
- **输出（严格 JSON）**：
  - `story_time`（权威剧情时间）与 `time_span`（跨度推断）；
  - `player_location`（当前所在地区/场所）；
  - `presence_map`（本轮提及角色分类：`on_scene` 在场 / `mentioned` 仅提及 / `remote` 远端联络）；
  - `new_entities`（新出场重要角色/组织/地区建档）；
  - `on_scene_deltas`（在场角色的状态变化、新立承诺 `threads`[写入即冻结]、远端联络已知内容）；
  - `raw_events`（立场事件、恋爱事件、生理事件——**只报方向/强度/原文依据，不报数字**）；
  - `world_ripples`（正文直接引发的公开/保密宏观事件或传闻种子）；
  - `deceased_reports`（已故报告，附时间与原因）。
- **代码侧立即结算**：
  1. 时间校验与边界钳制（沿用不可解析降级策略）；
  2. 执行已开启模块的纯函数数值结算（立场 / 恋爱 / 生理）；
  3. **过期推进扫除（`sweepWorldLedger`）**：检查 `threads` 中所有到期未完成的暗线，按 `missed_outcome` 自动结算为 `missed` 并记入编年史/记忆；
  4. **传闻状态刷新（`refreshRumors`）**：`latent → ripe`（到达传播时间且满足地理渠道）、超时 `ripe/latent → dead`；
  5. 先建立本轮 `rev` 的基准快照——即使后续 Stage 2 网络中断，现场事实也已安全落盘。

### 3.2 Stage 2 · 幕后世界主脑（单会话缓存工具循环）

借鉴 `lorecodex` 的 `tree_agent.js` 循环设计与 `shujuku` 的「少而精职能位」经验：**不按 NPC 人数线性拆 Agent**，而是让一个物理隔离的世界主脑在同一条 `messages[]` 对话链里自主完成多维度思考与推演。

#### 物理隔离边界
- **严禁传入**：本轮 AI 正文、本轮玩家输入、Stage 1 中标为 `on_scene` 且属于现场未外泄的私密对话。
- **允许传入**：目标 `story_time`、距上轮经过时长、常驻世界观设定、非在场/幕后活跃实体热摘要、活跃组织与地区/局势刻度、临近到期或滞留的 `threads`、已到达 `ripe` 阶段的传闻、以及代码预取的一小批热记忆。
- **不可越权**：主脑不能改写权威 `story_time`、不能复活 `deceased` 角色、不能篡改已冻结的 `threads.content`、不能新建与主角直接互动的现场事件。

#### 前缀缓存铁律（Prompt Caching）
1. **Turn 0 固定底座**：占整轮 token 80%~90% 的 `system` 法则 + 常驻世界观 + 本轮实体/世界快照全部一次性放在 Turn 0；
2. **只追加不改写**：后续 `turn = 2..maxTurns` 绝不修改前面的 `system` 或历史消息，只往数组尾部追加 `assistant(tool_calls)` 与 `tool` 结果；
3. **同模型跑完主循环**：确保相邻请求间隔仅数秒、前缀逐字节一致，最大化命中 DeepSeek / OpenAI / Gemini / Anthropic 的前缀缓存，并在 `run_traces` 记录 `prompt_tokens`、`cached_tokens` 与命中率。

#### 循环控制与防失控
- `maxTurns` 默认 **`8`**（设置页可配 **`2~12`**）；
- `turn < maxTurns` 时 `toolChoice: 'auto'`；一旦模型不再发出 `tool_calls` 或主动调用 `commit_world_delta` 完成收口，**立刻 `break` 提前结束**（平淡轮次通常 1~2 轮即收工）；
- 若到达 `turn === maxTurns` 仍未提交，强制注入收尾指令并切换 `toolChoice: 'none'`（与 `lorecodex` 同款兜底），逼其基于已有思考直接输出最终变更集，绝不烂尾；
- 同轮代码侧对 `run_backstage_scene` 计数硬限 **≤ 1**（开关关闭时该工具直接从 `tools` 列表移除，模型不可见）。

#### 核心正交工具集（5 把；小剧场关闭时仅 4 把）

| 工具名 | 参数 | 职责与代码护栏 |
|---|---|---|
| `query_memory` | `{ query, entity_ids?, kinds?, time_bucket? }` | 调三路记忆引擎检索旧账；返回值末尾附带 **`lorecodex` 风格盲区雷达**（时间区间命中分布、是否有未展示区间、当前实际命中的召回层级 L1/L2/L3） |
| `inspect_entity` | `{ entity_ids[] }` | 按需精读实体冷档案（完整关系边、历史已完成/错过推进项、组织教条/底线/筹码、未公开暗线细节），避免 Turn 0 塞满所有冷资料 |
| `roll_resistance` | `{ actor_id, action, risk_level }` | 对高/中风险暗线或冲突行动由代码掷出阻力签（`顺利 / 磕绊但成 / 受阻 / 反噬暴露`），并附带客观环境摩擦因子，防止主脑一路开挂 |
| `run_backstage_scene` | `{ participant_ids[], location, premise }` | **受「隔离双人小剧场」开关控制（默认关，关闭时不下发此工具）**。开启后每轮硬限最多 1 场：校验参与者均在世/同地或有传信依据，为其分别构造彼此隔离的视角上下文交替演 2~3 个来回；完整对话实录落 `scenes` 表，返回各方主观偏见摘要供主脑落账 |
| `commit_world_delta` | `{ narrative_note, focal_highlights, voice_snippets, entity_updates, thread_ops, metric_ops, rumor_ops, disclosure_ops, place_traces, memory_appends, reflections? }` | 最终结构化提交入口（低频信念结晶沉淀直接并入可选 `reflections` 字段，省去额外工具与往返轮次）。经代码侧 `DiffApplier` 校验后整包不可变落盘至新 `rev`：`narrative_note` 与 `focal_highlights` 形成玩家可读的《幕后暗流手记》与 Story Sifting 焦点头条；`voice_snippets` 为关键角色保留一句第一人称心声 |

#### 势力博弈回合（开关 `faction-turn`，默认关）
当聊天开启 **「势力博弈回合」** 且距上次博弈跨度达到周期阈值（默认 ≥ 3 剧情日，或存在高烈度 `pressure` 刻度突破阈值）时，Turn 0 注入各活跃组织的 **`doctrine`（教条/底线）** 与 **`leverage`（资源/筹码）**，授权主脑在本次工具循环内同步结算组织级博弈（结盟、断供、施压、吞并、暗中反制、触发地区公开/保密事件）。关闭时这部分字段不进 Turn 0、零 token 开销。

### 3.3 隔离双人小剧场执行细节（开关，默认关）

- **关闭状态（默认）**：`run_backstage_scene` 不出现在主脑 `tools` 列表；但在 UI 的《幕后暗流手记》每条冲突/互动条目旁，保留一个**「展开这一幕」**按钮，玩家心痒时可按需手动触发一次同等隔离的纯观赏对手戏（结果写入 `scenes` 并标记为 `on_demand`，不反向篡改已锁定的状态）。
- **开启状态（自动）**：每轮最多自动 1 场，参与人数 2~3 人，每人独立视角交替生成 2~3 轮短对话（每轮 80~180 字，带各自 `speech_habit` 言行习惯）。
- **独立视野拼装规则**：参与者 A 的 Prompt **只包含**：A 自己的身份/言行习惯/信念结晶 + A 的有来源记忆（不含他人秘密，即使 A 的传闻是错的也照传闻演）+ 场地公开环境 + 本场对方刚说出口的台词。**A 永远看不见 B 的内心与暗线**。
- **散场沉淀**：对话结束后，由一次极轻量的主观总结（可并回主脑下一轮工具返回，或每人 1 次短调用）让参与者分别落一条带自身偏见的记忆，真正涌现误会、猜忌与信息差。

---

## 4. 三路满配记忆引擎与逐级降级

为解决长篇数百楼后“既怕遗漏早期小伏笔，又怕接口挂掉全盘瘫痪”的矛盾，记忆检索采用 **L1 + L2 + L3 三路满配 + 逐级优雅降级**：

```mermaid
flowchart TD
    Q["检索请求 (Query + 实体 + 场景上下文 + max_order)"]
    M["硬门禁过滤<br/>1. 未达 reveal_order 的揭晓边/记忆屏蔽<br/>2. 已达 reveal_order 的马甲自动双向打通<br/>3. 主角/角色视角防全知隔离"]
    L1["L1 本地混合粗排<br/>(BM25 + 实体置信池 + 共现图谱 + MMR<br/>+ 稀有度 rarity + 时间桶均衡)"]
    L2["L2 Embedding 向量检索<br/>(memory_vectors f32b64 余弦相似度)"]
    FUSE["RRF 倒数排名融合<br/>(保留 Top-K 候选，附盲区雷达统计)"]
    L3["L3 Gemini Decisions 精排<br/>(多 Key 轮询，并行 0~3 分相关性打分)"]
    OUT["最终记忆切片 + 来源标签 + 降级状态标记"]

    Q --> M
    M --> L1
    M -.已配置且可用.-> L2
    L1 --> FUSE
    L2 -.合并.-> FUSE
    FUSE -.已配置且可用.-> L3
    L3 --> OUT
    FUSE -.L3 冷却/超时/未配.-> OUT
```

### 4.1 各层算法要点

- **L1 · 纯本地混合粗排（永远可用，兜底基石）**
  - 复用 `src/剧情导演/混合召回.ts` 已验证的纯函数思想：**BM25 + 实体置信池（verified/trusted/candidate）+ 实体/概念共现图谱（PMI）+ MMR 去重**；
  - 叠加 **`lorecodex` 三大强化**：
    1. **时间桶均衡（Order-Bucket Diversity）**：长篇自动切成 5~8 个剧情时间桶，防止后期高频事件淹没早期关键记忆；
    2. **稀有度排序（`rarity`）**：可按逆频次优先捞出只出现 1~2 次的暗线物证与旧约；
    3. **延迟揭晓边（`disclosure_edges`）**：如 `{ s: '黑衣人', r: '实为', o: '林渊', reveal_order: 50 }`。在进度 `< 50` 时严格隔离不串查；`>= 50` 时自动双向合并召回前后线索。
  - 另附**盲区雷达**：在工具返回末尾强制打印命中区间分布与未展示页提示。
- **L2 · Embedding 向量检索（可选/默认满配时启用）**
  - 向量按 `memory_id` + `embedding_model` + `content_hash` 存在冷表 `memory_vectors` 中，以 `f32b64` Base64 字符串存储 `Float32Array`；
  - **行指纹增量索引**：文本指纹未变绝不重算向量；删楼/GC 时同步清理对应向量分片；
  - 与 L1 候选集通过 **RRF（Reciprocal Rank Fusion）** 融合，兼顾“专有名词精确命中”与“语义近义召回”。
- **L3 · Gemini Decisions 精排（可选/默认满配时启用）**
  - 复用 `src/共用/决策接口.ts` 的多 Key 轮询、429/401 冷却与故障切换思路；
  - 将融合后的 Top 候选（按 ≤15 题分批）并行提问：`这条记忆对当前角色/场景的决策有多相关？（0~3 分）`，按得分与置信度重排并过滤掉纯噪音；
  - 同时可复用于前置路由（如隐式时间跳跃检测、低价值轮生理副接口门控）与高冲击事件复核。

### 4.2 逐级降级矩阵

| L2 Embedding | L3 Decisions | 实际运行模式 | 行为与观测 |
|---|---|---|---|
| ✅ 正常 | ✅ 正常 | **Full（L1+L2+L3）** | 最佳语义精度与相关性筛选 |
| ✅ 正常 | ❌ 未配/冷却/超时/报错 | **Degraded-NoL3（L1+L2 RRF）** | `console.warn` + `run_traces` 标明原因，静默完成召回，绝不阻断 |
| ❌ 未配/超时/报错 | ✅ 正常 | **Degraded-NoL2（L1+L3）** | 用本地粗排候选喂决策精排，静默完成 |
| ❌ 未配/超时/报错 | ❌ 未配/冷却/超时/报错 | **Fallback-Local（纯 L1）** | 纯本地混合算法保底，零外部依赖照常推进 |

---

## 5. 零侵入可插拔子系统契约

所有特色模块遵循同一条红线：**关闭 = 提示词零注入、世界书零 token、主流程零分支污染**。

| 模块 ID | 默认状态 | 开启条件 | 职责边界 |
|---|---|---|---|
| `stance`（立场单轴） | 开 | 全局开关 | 非恋爱 NPC 对主角的距离轴（对立/提防/路人/相熟/交好/亲近）；代码算值与防抖，长期不互动微退至路人，注入只给档名 |
| `romance`（恋爱双轴） | 惰性就绪 | 人物详情点「标记恋爱对象」 | 标记即开，与 `stance` 互斥；好感/情欲双轴、情感倾向系数、情欲地板、±2 滞回、名分原话依据闸、开局基线闸全由纯函数计算 |
| `physiology`（生理监测） | **关** | 全局开关 | 周期/孕周/哺乳期代码本地推进、锁死周期长度、代码掷骰受孕判定、怀孕本人知晓防全知；可选独立副接口极窄抽取 |
| `faction-turn`（势力博弈） | **关** | 按聊天开关 | 为组织激活 `doctrine`（底线）与 `leverage`（筹码），周期性触发势力间结盟/断供/吞并/施压回合 |
| `backstage-theater`（隔离小剧场） | **关** | 全局或按聊天开关 | 允许幕后主脑每轮自动触发最多 1 场 2~3 人隔离对手戏；关闭时仍保留玩家手动「展开这一幕」 |

---

## 6. 世界书投影与防剧透红线

世界书是主 AI 唯一能看到的“客观世界窗口”，严格维持低 token 与防剧透分层：

| 条目 | 灯光 | 内容与触发规则 |
|---|---|---|
| `【彼方世界】世界与众人概览` | 蓝灯常驻 | **极简两段**：① 主角所在地区 + 近期日程 + 已达 `ripe` 且地域可达的公开传闻/数据变化；② 活跃在世 NPC 一行四项概览（名字 / 位置 / 当前在做 / 接下来想做）+ 显著变化后的短签「近况余波」 |
| `【彼方世界】人物明细·<名字>` | 绿灯（名字/已解锁曾用名） | 该角色的可公开档案、言行习惯、立场/恋爱档名、进行中的承诺、`resource` 外显筹码、本人可观察身体状况（含未确认孕期的严格遮罩） |
| `【彼方世界】场所痕迹·<场所>` | 绿灯（场所名） | 聚合 `place_traces`；平时 0 token，玩家当轮提到该场所才激活，且**绝不唤醒不在场 NPC 整卡** |
| `【彼方世界】阔别重逢·<名字>` | 临时绿灯/按需注入 | 当阔别 ≥ 设定天数/楼层的 NPC 重新出场时，生成极短桥接提示（期间最大变化 + 一个未说出口的念头 + 未了旧承诺），首轮互动后自动淡出 |
| `【彼方世界】冷档/已故·<名字>` | 绿灯（名字） | 休眠冷档案或已故四项（姓名/死亡时间/原因/生前身份），防遗忘、防诈尸 |

**绝对禁止进入世界书的内容**：
- 保密级世界事件（`visibility === 'secret'`）、个人/世界暗线详情；
- `memories` 中的 `reflection` 深层心理独白与 `scenes` 幕后小剧场台词；
- `rumors` 中处于 `latent`（在途）或不在主角当前地域渠道的传闻；
- 未达到当前 `story_order` 的 `disclosure_edges`（马甲/真相揭晓前，连绿灯 `keys` 都不得合并关联名）。

---

## 7. 剧情导演预留接口契约

虽然 Phase 1~2 不并入「剧情导演」，但 `src/director-bridge/` 从第一天起冻结以下只读与事件契约：

```ts
export interface WorldReadAPI {
  getCurrentRevision(chatId: string): Promise<RevisionMeta | null>;
  getActiveEntities(chatId: string, kind?: EntityKind): Promise<EntitySummary[]>;
  getEntityState(chatId: string, entityId: string, revId?: string): Promise<EntityState | null>;
  getActiveThreads(chatId: string, filter?: ThreadFilter): Promise<Thread[]>;
  getReachableRumors(chatId: string, region?: string): Promise<Rumor[]>;
  searchMemories(chatId: string, req: MemoryQueryRequest): Promise<MemoryQueryResult>;
  getRelations(chatId: string, entityId?: string): Promise<Relation[]>;
  getRecentScenes(chatId: string, limit?: number): Promise<SceneRecord[]>;
}

export type WorldEventMap = {
  'round:committed': { chatId: string; revId: string; floor: number; storyTime: string; highlights: string[] };
  'thread:missed': { chatId: string; revId: string; threadId: string; outcome: string };
  'secret:revealed': { chatId: string; revId: string; edgeId: string; subject: string; object: string };
  'relation:shifted': { chatId: string; revId: string; fromId: string; toId: string; axis: string; delta: number };
};
```

导演未来只需订阅事件 + 调用只读 API，就能在零耦合的前提下做伏笔挂载、张力曲线判断与章契约核验。

---

## 8. 前端 5 页自适应工作台与视角切换

- **入口**：酒馆顶栏/悬浮球轻入口（有新「彼方来信」时亮未读星点），点开为自适应工作台——**PC 宽屏左侧导航 + 主区多栏，手机窄屏顶部精简抬头 + 底部 Tab 栏单页**。
- **视觉规范**：深色单外观、层级只靠明度分层、琥珀只标数据、主操作反白、「世界里的话」用宋体；逐轮设计与取舍见 [DESIGN_ROUNDS.md](./DESIGN_ROUNDS.md)。
- **全局双视角**：右上角一键切换 **「沉浸见闻模式」/「上帝视角」**：
  - **沉浸见闻模式自动隐藏**：保密世界事件、所有暗线类 `threads`、在途/异地不可达传闻、未确认孕期、`知情` 中的他方秘密、立场/好感机械小数、未解锁揭晓边、锁定按钮与引擎调试小标；
  - 保留有温度的叙事呈现：《幕后暗流手记》公开可见切片、媒介化「彼方来信」、角色公开状态、可展开的公开小剧场与感情趋势弧线（隐藏数值）。

| 页签 | 核心内容 | Phase |
|---|---|---|
| **1. 此刻**（追番首页） | Story Sifting 焦点头条、媒介化「彼方来信」（一键填输入框）、本轮《幕后暗流手记》、手动「展开这一幕」与小剧场播放器、实时 Agent 思考阶段进度条、单人一键撤销 Diff | Phase 1 骨架 → Phase 3 富媒体 |
| **2. 人物** | 自定义头像、现状与一句第一人称心声、信念结晶（`reflection`）、推进项（冻结承诺/暗线）、星标铭刻记忆、立场/好感拐点走势曲线、恋爱/生理可插拔块、休眠/已故/锁定 | Phase 1 骨架 → Phase 3 曲线与头像 |
| **3. 世界** | 地区与组织卡片（含势力博弈开关激活后的底线/筹码）、`pressure` / `growth` 双类刻度、传闻生命周期与地域可达态、编年史与 `[错过]` 归档 | Phase 1 骨架 → Phase 2 博弈视图 |
| **4. 关系与记忆** | 统一记忆库搜索/筛选/手动星标铭刻与锁定、延迟揭晓边管理、**可视化关系与知情/误会传播网**（点一条秘密高亮谁亲历/听说/猜错/蒙在鼓里） | Phase 2 列表 → Phase 3 图谱 |
| **5. 轨迹与设置** | **`lorecodex` 同款每轮 Agent 工具调用轨迹**、`prompt_tokens / cached_tokens` 命中率与耗时明细、记忆检索降级状态、API 预设（主接口 / Decisions Key 池 / Embedding）、五大开关模块与 ST Files 同步状态 | Phase 1 完整核心 |

---

## 9. 三期开发里程碑与验收标准

### Phase 1 · 底座与双阶段 Agent 闭环
- **交付**：ST 原生扩展工程骨架、`Repository` + IndexedDB 6 表（不可变快照）与指针回滚/GC、Stage 1 现场书记员、Stage 2 幕后主脑 `tools` 循环（默认 `maxTurns=8`，前缀缓存命中统计）、L1 本地混合检索 + 盲区雷达、核心确定性规则（时间 / `DiffApplier` / `sweepWorldLedger` / 传闻 / 立场 / 恋爱）、世界书蓝/绿灯投影、工作台 4 页骨架（此刻 / 人物 / 世界 / 轨迹与设置）。
- **验收**：
  1. 连续跑 10 轮更新，重 roll / 删楼 / 切回旧 swipe 后状态、推进项与记忆精确回退无残留；
  2. 同一轮幕后主脑多轮 `tool_calls` 在支持缓存的接口上稳定返回 `cached_tokens > 0`；
  3. 物理隔离校验：Stage 2 请求载荷中严格不含本轮正文与玩家输入；
  4. PC 与手机视口下工作台均无裁切、可流畅操作。

### Phase 2 · 三路满配记忆、活世界与跨端同步
- **交付**：L2 Embedding 向量分片（`f32b64` + 指纹增量 + 删楼 GC）+ RRF、L3 Gemini Decisions 精排与完整降级矩阵、条件反思沉淀（信念结晶）、延迟揭晓边 `disclosure_edges`、势力博弈回合开关、隔离双人小剧场开关与按需「展开这一幕」、生理监测可插拔模块、ST Files PC/手机增量同步。
- **验收**：
  1. 模拟 L3 429 与 L2 断网，主更新均 100% 降级成功并在 `run_traces` 显式标出降级层；
  2. 未达 `reveal_order` 时查询真名绝不串查马甲线索，越过阈值后自动打通；
  3. 小剧场开启后，参与角色 Prompt 经核验互不含对方秘密与暗线；
  4. PC 与手机通过 ST Files 同步同一个聊天无数据丢失、离线冲突可安全提示。

### Phase 3 · 专属追番观测台与导演对接
- **交付**：关系与记忆第 5 页可视化关系/知情/误会传播图谱、立场与好感拐点走势曲线（沉浸模式无小数）、媒介化彼方来信（现代消息/古风书信等题材皮肤）、自定义人物头像、玩家星标铭刻管理、实装 `director-bridge` 对接剧情导演。
- **验收**：
  1. 15 名 NPC 规模下关系与知情图谱手机端可流畅缩放筛选；
  2. 外部测试消费者可仅凭 `WorldReadAPI` + `WorldEventBus` 完成状态读取与事件订阅，无需穿透内部表。
