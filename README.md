# 彼方世界 · ElsewhereWorld

> **宏观世界与微观 NPC 幕后生命一体化引擎** — 基于 SillyTavern 原生扩展（Extension），内核与宿主完全解耦，面向 PC / 手机 / TauriTavern 跨端长期角色扮演体验。

---

## 一、定位与边界

**彼方世界**是一次彻底推倒重来的全新设计，目标是让世界与人物在离开玩家镜头后**真正活着**，同时保持前台正文干净、克制、零全知穿帮。

- **独立项目、零历史包袱**：位于当前工作区的独立目录 `彼方世界/` 中，拥有全新的扩展命名、独立 IndexedDB 数据库与独立世界书前缀。**不兼容、不迁移**老版 `src/彼方_NPC幕后生命状态系统` 与 `src/烟火_世界运转` 的旧存档；旧项目保留原位、互不干扰。
- **彼方 + 烟火原生合一**：微观人物与宏观地区/组织/局势共享同一个世界时钟、同一套实体与推进表、同一轮因果管线，不再依赖扫描世界书互传纸条。
- **为「剧情导演」预留接口**：不直接并入元叙事编剧层（伏笔、张力曲线、章契约），而是在架构中预留标准的 `WorldReadAPI` 只读接口与 `WorldEventBus` 事件总线，未来可无缝挂载或并入。
- **核心设计原则**：后台演戏要像活人、前台注入要克制精准；AI 负责演戏与报告事实，代码负责时间边界、数值运算、阻力掷骰、过期结算、防全知与防诈尸；**永远用最小「完美」实现，修根不打补丁**（详见 [AGENTS.md](./AGENTS.md)）。

---

## 二、10 项核心架构拍板总览

| # | 维度 | 最终拍板 |
|---|---|---|
| 1 | **项目与定位** | 新建独立目录 `彼方世界/`，未来可随时独立建仓；不迁移旧版存档，不动现有三套老项目 |
| 2 | **宿主与跨端** | **SillyTavern 原生扩展（Extension）**为主，内核与宿主解耦；摆脱双层 iframe 裁切限制，PC / 手机 / TauriTavern 通吃 |
| 3 | **存储与同步** | **纯浏览器 IndexedDB 最小完美 6 表**（`chats` / `revisions`[整包不可变快照] / `memories` + 3 张冷表 `memory_vectors`、`scenes`、`run_traces`）+ **移动 `head_rev_id` 指针极简回滚** + ST Files 增量同步 |
| 4 | **整合边界** | **彼方（微观 NPC）+ 烟火（宏观世界）原生合一**（共时钟、共库表、双向因果）；为**剧情导演**预留只读查询与事件订阅接口 |
| 5 | **核心数据两柱** | **`memories`（面向过去）**：亲历 / 流言误会 / 反思信念结晶 / 玩家星标铭刻（取代旧版 3 条近期事件与 8 条往事）；**`threads`（面向未来与未了）**：个人承诺（写下冻结防泛化）+ 个人暗线 + 世界暗线（带引信与过期 `[错过]` 结账）+ 日程四合一 |
| 6 | **宏观世界机制** | 保留地区 / 组织 / 公开与保密骨架，吸收 **`pressure` / `growth` 双类局势刻度**、**暗线引信与过期 `[错过]` 自动结账**、**传闻延迟可达与跨地变异**；**「势力博弈回合（组织底线/筹码）」**作为按聊天可开的开关（默认关） |
| 7 | **记忆检索三路满配** | **L1 本地混合粗排**（BM25 + 实体置信池 + 共现图谱 + MMR + 稀有度/时间桶/`reveal_order` 延迟揭晓门禁）+ **L2 Embedding 向量**（RRF 融合）→ **L3 Gemini Decisions 批量精排**；逐级优雅降级（L3→L1+L2→L1），绝不断线 |
| 8 | **Agent 推演管线** | 随楼层深度演完再同步：**Stage 1 现场书记员**（1 步，唯一看正文）→ **Stage 2 幕后世界主脑**（`lorecodex` 同款原生 `tools` 单会话循环，5 把正交工具 / 关小剧场仅 4 把，物理隔离不看正文，默认上限 `maxTurns = 8` 可配 `2~12`，吃满前缀 Prompt Cache） |
| 9 | **隔离双人小剧场** | **开关控制，默认关闭**；开启后每轮自动触发硬限最多 1 场（拉 2~3 人各自独立视角实演 2~3 个来回，实录落 `scenes`、各方沉淀带偏见记忆）；关闭时仍保留玩家在手记里按需手动点「展开这一幕」的入口 |
| 10 | **特色模块与工作台** | **立场轴**、**恋爱双轴**（标记即开）、**生理监测**（默认关）全以零侵入可插拔模块保留；前端为 **5 页自适应全屏工作台**（此刻 / 人物 / 世界 / 关系与记忆 / 轨迹与设置）+ 沉浸见闻 / 上帝视角切换 |

---

## 三、文档导航

- **[AGENTS.md](./AGENTS.md)**：工程宪法（最小「完美」实现 6 条刚性纪律与提交前自检三问）。
- **[docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md)**：系统总纲、目录分层、双阶段 Agent 推演管线、5 把正交工具契约、三路记忆与降级矩阵、零侵入模块规范、世界书防剧透投影、导演预留接口、前端 5 页工作台与三期里程碑。
- **[docs/DATABASE_SCHEMA.md](./docs/DATABASE_SCHEMA.md)**：纯 IndexedDB 最小完美 6 表模型（不可变热快照 + 3 张冷表）、单一事实源原则、指针回滚与异步 GC、ST Files 跨端增量同步协议、精简 `WorldRepository` 接口。
- **[docs/DESIGN_ROUNDS.md](./docs/DESIGN_ROUNDS.md)**：工作台界面的多轮设计记录（每轮一个设计 skill、逐轮截图、最终融合取舍与验证结果）。

> 当前阶段仅落盘架构与库表设计文档，待审阅确认后再进入 Phase 1 工程骨架与核心代码编写。

---

## 四、三期路线图概览

| 阶段 | 核心目标 | 关键交付 |
|---|---|---|
| **Phase 1 · 底座与闭环** | 跑通「6 表快照 + 多轮缓存推演 + 指针回滚 + 克制注入」最小闭环 | IndexedDB 6 表与 `Repository` 层、指针回滚与 GC、Stage 1 现场抽取 + Stage 2 主脑 `tools` 循环（`cached_tokens` 统计）、L1 本地混合召回、世界书投影、工作台 4 页骨架（此刻 / 人物 / 世界 / 轨迹与设置） |
| **Phase 2 · 活世界与三路记忆** | 让记忆真正精准召回、让角色与势力真正产生戏剧张力 | L2 Embedding 向量分片 + RRF + 增量指纹、L3 Gemini Decisions 精排与降级、条件反思沉淀（信念结晶）、延迟揭晓边 `disclosure_edges`、势力博弈回合开关、隔离双人小剧场开关与按需「展开这一幕」、ST Files 跨端同步 |
| **Phase 3 · 专属观测台** | 把体验打磨成值得追番的长篇世界伴侣 | 关系与记忆第 5 页完整版（可视化关系与知情/误会传播网、立场/好感拐点走势曲线）、媒介化彼方来信、自定义头像、星标铭刻管理、导演接口实装对接 |

---

## 五、参考项目与取经来源

- **[AlbusKen/shujuku](https://github.com/AlbusKen/shujuku)**：楼层回放帧、行指纹增量索引与删楼 GC、`Access Profile` 权限契约、`pressure` / `growth` 双类刻度、暗线引信与 `sweepWorldLedger` 过期 `[错过]` 结账、传闻 `latent → ripe → adopted | dead` 生命周期。
- **[lena13144/lorecodex](https://github.com/lena13144/lorecodex)**：纯前端 IndexedDB 索引与正文物理拆表（防手机 OOM）、稀有度/时间桶均衡与盲区雷达回显、带 `reveal_order` 门禁的延迟揭晓边、原生 `tools` 单会话循环与 `maxTurns` 强制收官。
- **[subho004/llm-rpg-world-simulator](https://github.com/subho004/llm-rpg-world-simulator)**：确定性 `DiffApplier` 白名单与边界钳制、跨地传闻变异。
- **[Peakstone-Labs/hormuz-agent-sandbox](https://github.com/Peakstone-Labs/hormuz-agent-sandbox)**：组织底线/教条与资源约束驱动的势力回合。
- **[ghostd93/BetterSimTracker](https://github.com/ghostd93/BetterSimTracker)** / **[aikohanasaki/SillyTavern-MemoryBooks](https://github.com/aikohanasaki/SillyTavern-MemoryBooks)** / **[bal-spec/sillytavern-phone-ui](https://github.com/bal-spec/sillytavern-phone-ui)**：感情拐点走势图、玩家手动铭刻永久记忆、媒介化消息来信体验。
- **本仓库既有沉淀**（仅参考算法与接口思路，不耦合代码）：`src/剧情导演/混合召回.ts`、`src/共用/决策接口.ts`、老彼方纯函数数值规则（立场 / 恋爱 / 生理）。

---

## 六、日后将本目录独立成 Git 仓库

当前阶段 `彼方世界/` 作为独立子目录存放在工作区根下，不改动外层仓库的 `package.json`、`tsconfig.json` 或 `src/`。日后需要拆分为独立 Git 仓库时，直接执行：

```bash
# 方式一：直接把本目录初始化为独立仓库（先在外层仓库将其移出或加入忽略）
cd 彼方世界
git init
git add .
git commit -m "init: 彼方世界架构与数据库设计文档"
git remote add origin <你的新仓库地址>
git push -u origin main
```

也可以在迁移时直接使用 `git subtree split --prefix=彼方世界 -b elsewhere-world` 保留提交历史。
