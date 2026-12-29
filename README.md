# 彼方世界 · ElsewhereWorld

> **宏观世界与微观 NPC 幕后生命一体化引擎** — SillyTavern 原生浏览器扩展（Extension），内核与宿主解耦，面向 PC / 手机 / TauriTavern 跨端长期角色扮演体验。

---

## 一、安装与更新

在 SillyTavern 顶部进入 **扩展（Extensions）→ 安装扩展程序（Install Extension）**，填入仓库地址：

```text
https://github.com/ninin99537-commits/bifang-shijie
```

- 仓库内置构建产物 `dist/index.js` 与 `dist/style.css`，在酒馆扩展管理页点「更新」即可拉取最新版本。
- 推荐搭配 [酒馆助手（Tavern Helper）](https://github.com/N0VI028/JS-Slash-Runner) 使用以获得聊天世界书 / 角色卡主世界书写入能力；未安装时使用「原生内存注入」亦可完整运行。

### 主角的随身资源怎么记

默认按剧情逐项记录，不需要 MVU。角色卡只记录天气、好感等信息时，保持不勾选即可。可在「此刻 → 主角近况 → 改近况」里添加、修改或移除资源。

如果角色卡会更新银两，在上帝视角展开「关联楼层变量」，只勾选主角知道的银两。银两跟随该楼的数字，干粮等其他资源继续按剧情记录。遇到不同地方的同名资源，请在名称里写明存放处。取消关联后，从最后核对到的数值继续按剧情记。

旧备注原文留在「改近况」里供核对。下一次推演会尝试分出尚未记录的资源。若这一轮没能整理好，会留到后续推演再处理。已经移除的资源不会从旧备注补回来，后来重新获得的仍会记账。

---

## 二、核心能力一览

| 维度 | 当前实现 |
|---|---|
| **双阶段物理隔离推演** | **Stage 1（现场书记员）** 唯一阅读本轮正文与玩家输入，提取现场事实、正面剧情纪要、续接点、主角动态、关键物品、未解线索与关系事件；**Stage 2（幕后世界主脑）** 在物理隔离的独立工具循环中运行（完全不见正文、玩家输入及主角衣着/物品/技能/续接点），吃满 Prompt Caching；支持 Stage 1 与 Stage 2 独立配置不同模型 |
| **世界冷启动与 AI 去噪** | 开局前可预览全部来源世界书（角色主书/附加书/聊天书/全局书），支持一键调用 AI 剔除文风、格式、MVU 脚本等杂音条目，按完整条目分批无截断建档（绝不修改酒馆原世界书） |
| **纯浏览器 6 表快照与指针回滚** | IndexedDB 最小 6 表（`chats` / `revisions`[整包不可变快照] / `memories` + 3 张冷表 `memory_vectors` / `scenes` / `run_traces`），删楼、重 roll、切旧 Swipe、编辑回退均通过移动 `head_rev_id` 指针瞬时回滚；支持单聊 JSON 导出/导入与 ST Files 跨端增量同步 |
| **双轨记忆与三路混合召回** | **轨道 A（宏观时间线）**：正面剧情纪要 `≤250` 条全量单行目录、`>250` 条固定保底近 50 条 + 200 条早年混合精选（零二次压缩）；**轨道 B（原貌回溯）**：L1 本地混合粗排（BM25F + 实体置信池 + 共现图谱 + MMR + 时间桶 + 延迟揭晓门禁）+ L2 Embedding 向量 RRF + L3 Gemini Decisions 精排，逐级优雅降级，并统一召回未入蓝灯的可达公开传闻与公开日程；「轨迹」页实时展示本轮主 AI 召回明细 |
| **活世界与三层 LOD** | 地区父子层级树、组织隶属与博弈、相邻地区与传讯时滞、`pressure`/`growth` 宏观局势刻度、进度时钟（`clock_steps`）与到期自动 `[错过]`、时空碰撞雷达、多方冲突裁决（`resolve_conflict`）、信念拐点与反思结晶；Tier 1 焦点（≤6 人细演）/ Tier 2 外围时钟 / Tier 3 静态挂机 |
| **关系网与自主情感线** | 全实体有向关系边（NPC↔NPC / NPC↔组织 / NPC↔主角）与具名心结/恩情印记、知情传播链（含走样转述 `is_fallible`）、立场单轴与自主情感线（含依恋类型、底线、冷战/缓冲、性别护栏与单人三态控制） |
| **现场活账本与零剧透投影** | 蓝灯常驻概览（时刻/跨日过期天气、待接续、主角动态近况[状态到期自动清扫]、本地异象、本地 3 条底噪传闻、近期公开日程、全公开地区/组织/人物名录、重要物品简目）+ 独立蓝灯「未解线索与信息差」（严格屏蔽 `secret` 幕后线索）+ 绿灯按名/别名唤醒明细（人物/组织/地区/带详情的物品与技能） |
| **全局总开关与模块化插槽** | 顶栏/规则页一键全局开关（关闭后零模型/向量/精排调用、清空内存注入并清理本扩展写入的世界书条目，空聊天世界书自动解绑删除，历史数据 100% 保留）；势力博弈、女性生理监测、主角技能表均为按聊可选开关，关闭即零提示词与世界书开销 |
| **5 页自适应工作台** | 「此刻 / 人物 / 世界 / 关系与记忆 / 轨迹与设置」5 页自适应布局（PC 宽屏多栏 / 手机底栏单页），支持一键切换「沉浸见闻 / 上帝视角」 |

---

## 三、目录结构与文档导航

```text
彼方世界/
├── manifest.json            # SillyTavern 原生扩展清单
├── AGENTS.md                # 工程宪法（最小实现纪律、5 层单向依赖、业务不变量）
├── docs/
│   ├── ARCHITECTURE.md      # 系统架构、推演管线、工具契约、记忆召回与世界书投影
│   ├── DATABASE_SCHEMA.md   # IndexedDB 6 表模型、指针回滚、ST Files 同步协议与 Repository 接口
│   └── DESIGN_ROUNDS.md     # 工作台 UI 多轮设计记录
├── src/
│   ├── storage/             # Layer 0：Zod SSOT、事件总线、IndexedDB 6 表与同步
│   ├── rules/               # Layer 1：纯函数世界结算、关系/恋爱/生理规则与模块插槽
│   ├── memory/              # Layer 1：L1/L2/L3 混合检索、时间桶、揭晓门禁与降级
│   ├── projection/          # Layer 1：零剧透世界书蓝/绿灯与内存注入投影
│   ├── engine/              # Layer 2：LLM 客户端、提示词、冷启动、手动编辑与 WorldEngine
│   ├── host/                # Layer 3：唯一宿主边界（SillyTavern / TavernHelper / localStorage）
│   ├── director-bridge/     # Layer 3：对外只读 WorldReadAPI 与事件总线
│   ├── ui/                  # Layer 4：Vue 3 五页自适应工作台
│   └── index.ts             # Layer 4：扩展唯一组合根
├── tests/                   # Vitest 单元测试与 5 层架构依赖守门测试
├── preview/                 # 本地独立预览与自动化巡检工具
└── dist/                    # 提交入库的扩展构建产物（index.js / style.css）
```

---

## 四、本地开发与验证命令

```bash
pnpm install        # 安装依赖
pnpm typecheck      # TypeScript 严格类型检查
pnpm test           # 运行全部 Vitest 单元测试（含 5 层架构依赖守门）
pnpm build          # 打包生产产物至 dist/index.js 与 dist/style.css
pnpm preview:build  # 构建独立 UI 预览版（输出至 preview-dist/，已 gitignore）
```

---

## 五、致谢与参考思路

- **[AlbusKen/shujuku](https://github.com/AlbusKen/shujuku)**：双轨纪要目录 + 详情召回、冷启动 AI 筛选世界书、未解线索与信息差、双类局势刻度与传闻生命周期。
- **[lena13144/lorecodex](https://github.com/lena13144/lorecodex)**：IndexedDB 冷热拆表、时间桶/稀有度均衡、盲区雷达、延迟揭晓边与原生 `tools` 单会话缓存循环。
- **[subho004/llm-rpg-world-simulator](https://github.com/subho004/llm-rpg-world-simulator)** / **[Peakstone-Labs/hormuz-agent-sandbox](https://github.com/Peakstone-Labs/hormuz-agent-sandbox)**：确定性 `DiffApplier` 护栏与组织底线/筹码驱动的势力博弈。
