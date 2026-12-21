# 彼方世界 · 数据库与同步协议规范（DATABASE_SCHEMA）

> 本文档定义「彼方世界」的纯浏览器 IndexedDB **最小完美 6 表模型**、单一事实源 Schema 原则、不可变快照版本树回滚、SillyTavern Files 增量同步协议及精简 `WorldRepository` 接口。系统机制见 [ARCHITECTURE.md](./ARCHITECTURE.md)，工程纪律见 [AGENTS.md](../AGENTS.md)。

---

## 1. 选型与收敛原则

### 1.1 为什么是「纯 IndexedDB 6 表」，而不是 16 表或 `sql.js`？

- **相对 `sql.js`（SQLite WASM）**：零 `.wasm` 资产与 CSP 风险、不把全库载入内存、按主键局部异步读写，手机浏览器与 TauriTavern 最稳；同时无需为业务字段变化写 `ALTER TABLE`。
- **相对早期 16 表草案**：
  - 单聊的热世界状态（几十个实体 + 刻度 + 活跃推进项 + 关系 + 传闻 + 揭晓边 + 场所痕迹）JSON 体积通常仅 **20–150 KB**。把它硬拆成 8 张表只会制造大量跨表事务、脏标记和局部回滚补丁；改成**随 `Revision` 整包不可变快照**后，读写永远是一次 `get/put`，回滚永远是改一个指针。
  - 单条记忆通常只有几十到几百字（2,000 条不足 1 MB），不是 30 MB 小说原著，拆成 `memories_index` + `memories_body` 只会平白多出一倍连接代码；合并为单张 `memories` 温表更干净。
  - 真正会膨胀到数 MB~数十 MB 的大块数据只有三样：**向量浮点数组（`memory_vectors`）**、**手记与小剧场实录（`scenes`）**、**运行日志（`run_traces`）**——把这三样物理隔离为独立冷表，就同时拿到了 **99% 的防 OOM 收益**和 **极低的维护复杂度**。

### 1.2 单一事实源（SSOT）

- 正式编码时，下面所有数据结构**一律用 Zod 4 Schema 定义唯一一份**，TS 类型全部由 `z.infer<typeof XxxSchema>` 推导；本文档的 TypeScript 结构仅作为设计蓝图参考，编码后以 `src/storage/schema.ts` 为准。

---

## 2. 6 张 IndexedDB ObjectStore 清单

- **库名**：`elsewhere_world_db`（独立命名空间，绝不与老脚本混用）
- **schema 版本**：`v1`

| # | Store 名 | 冷/热 | 主键 `keyPath` | 核心索引 | 职责 |
|---|---|---|---|---|---|
| 1 | `chats` | 热 | `chat_id` | `updated_at` | 聊天元信息、当前活跃 `head_rev_id`、开关配置、同步游标 |
| 2 | `revisions` | 热 | `rev_id` | `[chat_id, floor, swipe_id]`, `chat_id`, `parent_rev_id` | 楼层 / Swipe 版本树节点 + **整包不可变热状态 `snapshot`** |
| 3 | `memories` | 温 | `memory_id` | `[chat_id, kind]`, `[chat_id, reveal_order]`, `[chat_id, created_rev_id]`, `content_hash` | 统一记忆库（亲历 / 流言误会 / 反思信念结晶 / 玩家星标铭刻） |
| 4 | `memory_vectors` | **冷** | `[memory_id, model]` | `[chat_id, model]`, `content_hash` | Embedding 向量分片（`f32b64` Base64 + 维度 + 指纹） |
| 5 | `scenes` | **冷** | `scene_id` | `[chat_id, rev_id]`, `[chat_id, kind]`, `[chat_id, created_at]` | 《幕后暗流手记》与小剧场实录（`detail` 字段按需读取，列表仅投影摘要） |
| 6 | `run_traces` | **冷** | `run_id` | `[chat_id, rev_id]`, `[chat_id, created_at]` | Agent 工具轨迹、`cached_tokens` 统计与降级原因（自动滚动保留最近 30 条） |

> 另注：若后续 `scenes` 单条台词过多导致列表页扫描变慢，只需用 IndexedDB 游标或在 `Revision.snapshot` 中冗余保留最近 1 条 `round_note_summary` 即可，无需再拆出 `scenes_index`。

### 2.1 核心数据结构蓝图

```ts
// ── 枚举 ───────────────────────────────────────────────────
export type EntityKind = 'npc' | 'faction' | 'region';
export type EntityStatus = 'active' | 'sleeping_auto' | 'sleeping_manual' | 'deceased' | 'archived';
export type MemoryKind = 'episodic' | 'rumor' | 'reflection' | 'pinned';
export type MemorySourceType = 'witnessed' | 'told' | 'inferred' | 'rumor' | 'system';
export type ThreadKind = 'promise' | 'personal_plot' | 'world_plot' | 'schedule';
export type ThreadStatus = 'active' | 'incubating' | 'converging' | 'completed' | 'missed' | 'cancelled';
export type Visibility = 'public' | 'secret';
export type RumorStatus = 'latent' | 'ripe' | 'adopted' | 'dead';

// ── 1. chats ───────────────────────────────────────────────
export interface ChatSwitches {
  auto_update: boolean;
  lag_one_floor: boolean;          // 慢一步：只分析到 N-1 层
  faction_turn: boolean;           // 势力博弈回合开关（默认 false）
  backstage_theater: boolean;      // 隔离双人小剧场自动触发（默认 false）
  physiology: boolean;             // 女性生理监测（默认 false）
  stance: boolean;                 // 立场单轴（默认 true）
  max_turns: number;               // Stage 2 工具循环上限（默认 8，范围 2~12）
  autonomy: 'calm' | 'living' | 'wild';
}

export interface ChatMeta {
  chat_id: string;
  title: string;
  head_rev_id: string | null;
  cleared_after_floor: number | null; // 清空锚点：仅分析该楼层之后的新消息
  switches: ChatSwitches;
  sync_cursor: {
    remote_manifest_etag?: string;
    last_synced_at?: number;
  };
  updated_at: number;
}

// ── 2. revisions（版本树节点 + 整包不可变热快照） ─────────────
export interface EntityRecord {
  entity_id: string;
  kind: EntityKind;
  name: string;
  aliases: string[];               // 仅含当前无剧透风险的别名；马甲走 disclosure_edges
  avatar_ref?: string;
  identity_anchor: string;
  speech_habit?: string;
  birth_date?: string;             // YYYY-MM-DD 或 MM-DD
  locked_fields: string[];
  status: EntityStatus;
  deceased_at?: string;
  deceased_reason?: string;
  // 组织专属（仅 faction_turn 开启时参与推演）
  doctrine?: string;               // 教条/底线
  leverage?: string;               // 可调动资源/筹码
  // 地区专属
  ruler_faction_id?: string | null;
  // 可插拔模块字段
  romance_enabled?: boolean;       // 标记即开
  romance_temperament?: '内敛' | '常规' | '外放' | '慢热' | '病娇';
  physiology_meta?: {
    applicable: boolean;
    cycle_length_days?: number;
    conception_date?: string;
    awareness?: '未知' | '疑似' | '已确认';
  };
  last_mentioned_floor: number;
  last_mentioned_day: number | null;
  // 此刻动态切片（直接内嵌在实体上，省掉 entity_states 连接）
  state: {
    location_region_id: string | null;
    location_detail: string;
    doing: string;
    mood_state: string;
    next_intent: string;
    attire_items?: string;
    injury_stamina?: string;
    afterglow_note?: string;       // ≤28字近况余波，重逢首轮感知后淡出
    proactive_reach?: {
      medium: string;
      message: string;
      stage: 'delivered' | 'escalated';
      unanswered_rounds: number;
    } | null;
    last_voice_snippet?: string;   // 最近一句第一人称心声
    core_changed_at_time: string;
    core_stagnant_rounds: number;
    changed_fields: string[];      // 本轮 Diff 字段清单（供 UI 展示与单人撤销）
  };
}

export interface WorldMetric {
  metric_id: string;
  name: string;
  kind: 'pressure' | 'growth';     // pressure 可骤升骤降；growth 只能慢积累
  value: number;                   // 0..100
  trend: 'rising' | 'stable' | 'falling';
  region_id: string | null;
  faction_id: string | null;
  visibility: Visibility;
  rationale: string;
}

export interface ThreadRecord {
  thread_id: string;               // T1, T2... 代码分配
  kind: ThreadKind;                // promise | personal_plot | world_plot | schedule
  owner_id: string | null;
  counterparty_ids: string[];
  location_region_id: string | null;
  title: string;
  content: string;                 // promise 类写下即冻结，不得泛化改写
  frozen: boolean;
  source_quote?: string;
  visibility: Visibility;
  status: ThreadStatus;
  catalyst?: string;               // 暗线引信
  due_day: number | null;
  due_label?: string;
  missed_outcome?: string;         // 无人干预过期后的预设结果
  risk_level?: 'low' | 'mid' | 'high';
  result?: string;
  resolved_mode?: 'on_scene' | 'offscreen' | 'auto_missed' | 'manual';
  last_progress_time: string;
  stagnant_rounds: number;
}

export interface RelationPoint {
  rev_id: string;
  floor: number;
  story_time: string;
  axis: 'stance' | 'affection' | 'desire' | 'diplomacy';
  value: number;
  stage_label: string;
  reason: string;
}

export interface RelationEdge {
  from_id: string;
  to_id: string;                   // 实体 ID 或 'PLAYER'
  summary: string;
  stance_value?: number;
  stance_stage?: string;
  affection_value?: number;
  affection_stage?: string;
  desire_value?: number;
  desire_stage?: string;
  formal_title?: string;
  tags?: string[];
  last_interaction_day?: number | null;
  history_points: RelationPoint[];
}

export interface RumorRecord {
  rumor_id: string;
  source_event_id?: string;
  status: RumorStatus;             // latent | ripe | adopted | dead
  core_fact: string;               // 原始真相内核（仅上帝视角可见）
  mutated_text: string;            // 流传入耳的走样版本
  channels: string[];              // 可触达 region_id 列表
  earliest_reveal_day: number;
  ttl_days: number;
  visibility: Visibility;
}

export interface DisclosureEdge {
  edge_id: string;
  subject_id: string;              // 马甲/代号实体 ID
  relation: '实为' | '曝光为' | '隶属真相';
  object_id: string;               // 真身/真相实体 ID
  reveal_order: number;            // < 此序绝不剧透；>= 此序双向打通
  evidence_memory_id?: string;
  locked: boolean;
}

export interface PlaceTrace {
  trace_id: string;
  place_key: string;               // 场所关键词，作 0-token 绿灯 worldbook keys
  source_entity_id: string | null;
  description: string;
  expires_day: number | null;
}

export interface WorldSnapshot {
  entities: EntityRecord[];
  metrics: WorldMetric[];
  threads: ThreadRecord[];
  relations: RelationEdge[];
  rumors: RumorRecord[];
  disclosure_edges: DisclosureEdge[];
  place_traces: PlaceTrace[];
  last_round_highlights: string[]; // 本轮焦点头条（供列表首页直接展示，免扫冷表）
}

export interface Revision {
  rev_id: string;
  chat_id: string;
  floor: number;
  swipe_id: number;
  parent_rev_id: string | null;
  story_time: string;
  story_day: number | null;
  story_order: number;             // 单调递增剧情序（对齐 reveal_order）
  floor_content_hash: string;      // 锚点楼层文本哈希（检测楼层编辑）
  player_region_id: string | null;
  stage1_ok: boolean;
  stage2_status: 'ok' | 'skipped' | 'degraded' | 'failed';
  created_at: number;
  snapshot: WorldSnapshot;         // 整包不可变热状态
}

// ── 3. memories（统一记忆库：合并原 index + body） ───────────
export interface MemoryRecord {
  memory_id: string;
  chat_id: string;
  kind: MemoryKind;                // episodic | rumor | reflection | pinned
  owner_ids: string[];             // [] 表示世界公共编年
  entity_ids: string[];
  concepts: string[];
  summary: string;                 // ≤120字检索与列表摘要
  full_text?: string;              // 详细原文（无额外细节时可省，省空间）
  source_type: MemorySourceType;
  source_detail: string;
  is_fallible?: boolean;           // 是否为带偏见误解/走样流言
  truth_ref_id?: string;           // 可选：客观真相记忆 ID（上帝视角对比）
  salience: 'milestone' | 'high' | 'normal' | 'low';
  pinned: boolean;                 // 玩家星标铭刻：永不淘汰
  locked: boolean;                 // 人工修正锁定
  reveal_order: number;            // 单维硬时间门禁
  created_rev_id: string;          // 归属修订版（随祖先链自动判定可见性）
  content_hash: string;            // 增量向量索引指纹
  story_time: string;
  story_day: number | null;
  created_at: number;
}

// ── 4. memory_vectors（冷表：大体积向量物理隔离） ────────────
export interface MemoryVector {
  memory_id: string;
  model: string;
  chat_id: string;
  dimension: number;
  content_hash: string;
  vec_f32b64: string;
  updated_at: number;
}

// ── 5. scenes（冷表：手记与隔离小剧场实录） ─────────────────
export interface SceneRecord {
  scene_id: string;
  chat_id: string;
  rev_id: string;
  kind: 'round_note' | 'backstage_theater' | 'on_demand_theater';
  title: string;
  summary: string;
  focal_highlights: string[];
  participant_ids: string[];
  location_region_id: string | null;
  visibility: Visibility;
  narrative_markdown: string;
  turns?: Array<{
    speaker_id: string;
    speaker_name: string;
    text: string;
    private_reflection?: string;
  }>;
  created_at: number;
}

// ── 6. run_traces（冷表：滚动保留最近 30 条） ────────────────
export interface RunTrace {
  run_id: string;
  chat_id: string;
  rev_id: string | null;
  floor: number;
  created_at: number;
  duration_ms: number;
  stage1_usage: { prompt: number; completion: number; cached: number };
  stage2_turns: Array<{
    turn: number;
    kind: 'tools' | 'final' | 'final_forced';
    llm_ms: number;
    tool_ms: number;
    usage: { prompt: number; completion: number; cached: number };
    calls: Array<{ name: string; args_preview: string; summary: string; ms: number }>;
  }>;
  memory_mode: 'full' | 'degraded_no_l3' | 'degraded_no_l2' | 'fallback_local';
  degrade_reasons: string[];
  error?: string;
}
```

---

## 3. 楼层 / Swipe 版本控制：极简指针回滚

因为所有热状态都不可变地封存在 `Revision.snapshot` 中，**没有跨表逆操作、也没有局部回滚补丁**。

```text
rev_a (floor 10, swipe 0)
  └── rev_b (floor 12, swipe 0)
        ├── rev_c1 (floor 14, swipe 0)   ← 旧分支保留
        └── rev_c2 (floor 14, swipe 1)   ← 当前 head_rev_id
```

- **记忆可见性不变量**：查询记忆时只需传入当前分支的祖先集合 `ancestorRevIds: Set<string>`，只返回 `ancestorRevIds.has(m.created_rev_id) && m.reveal_order <= current.story_order` 的条目。**切分支 / 删楼时记忆自动精确切换，零写入成本**。

| 酒馆操作 | 精确动作 |
|---|---|
| **1. 删除楼层**（末层降至 `maxFloor`） | 把 `chats.head_rev_id` 移回 `floor <= maxFloor` 的最近有效祖先并重投世界书；超出楼层的 `revisions` 交给异步 GC 清理 |
| **2. 重 roll / 新 Swipe** | 基于上一楼 `rev_b` 创建平行新节点 `rev_c2`（绝不覆写 `rev_c1`），`head_rev_id` 指向 `rev_c2` |
| **3. 切回旧 Swipe** | 按 `[chat_id, floor, swipe_id]` 查到 `rev_c1`，直接把 `head_rev_id` 切回并重投世界书（瞬时、零 API） |
| **4. 编辑已有楼层文本** | `floor_content_hash` 变化 → 把 `head_rev_id` 退回该楼层最近未受影响的祖先并提示可重新更新 |

**异步 GC**：当用户手动点清理或孤儿 revision 超阈值时，扫除不被任何活跃 `head_rev_id` 祖先链引用的 `revisions` / `memories` / `memory_vectors` / `scenes`；`run_traces` 每次写入顺手裁剪，只留最近 30 条。

---

## 4. ST Files 跨端增量同步协议

远端目录（遵循 ST Files 约定，仅读写本扩展专属路径）：

```text
user/files/elsewhere_world/<chat_id_safe>/
├── manifest.json            # head_rev_id、schema_ver、各文件 checksum、updated_at
├── head-snapshot.json       # 当前 head Revision（含整包 WorldSnapshot）
├── memories.json            # 本聊天的 memories 增量包
├── scenes/<scene_id>.json   # 手记与小剧场（不可变，按需新增上传）
└── vectors/<model>.json     # 可选同步（默认关，省手机流量；另一端按 content_hash 本地补算）
```

1. **打开聊天拉齐**：仅拉 `manifest.json` 比对 `etag`；有变化再拉取差异文件。
2. **提交后防抖上传**：先写数据文件、**最后写 `manifest.json` 作为提交点**，防止半写损坏。
3. **冲突保护**：上传前若发现远端 `manifest.json` 已变动且 `head_rev_id` 非祖先关系，立即停止覆盖并交由用户选择「保留远端 / 保留本地 / 备份后覆盖」。

---

## 5. 精简 `WorldRepository` 抽象接口

仅 12 个高内聚方法，覆盖全部业务读写（测试时直接用内存 `Map` 实现，零依赖）：

```ts
export interface WorldRepository {
  // 会话与版本指针
  getChat(chatId: string): Promise<ChatMeta | null>;
  saveChat(meta: ChatMeta): Promise<void>;
  getRevision(revId: string): Promise<Revision | null>;
  findRevisionByFloorSwipe(chatId: string, floor: number, swipeId: number): Promise<Revision | null>;
  listRevisions(chatId: string): Promise<Revision[]>;
  saveRevision(rev: Revision, advanceHead?: boolean): Promise<void>;

  // 记忆与向量
  listMemories(chatId: string, filter?: { revIds?: Set<string>; maxRevealOrder?: number }): Promise<MemoryRecord[]>;
  upsertMemories(records: MemoryRecord[]): Promise<void>;
  getVectorsByModel(chatId: string, model: string): Promise<MemoryVector[]>;
  upsertVectors(vectors: MemoryVector[]): Promise<void>;

  // 冷数据（手记/小剧场、轨迹）与 GC
  saveScene(scene: SceneRecord): Promise<void>;
  listScenes(chatId: string, revId?: string, limit?: number): Promise<SceneRecord[]>;
  saveRunTrace(trace: RunTrace): Promise<void>;
  listRunTraces(chatId: string, limit?: number): Promise<RunTrace[]>;
  gcOrphans(chatId: string, keepRevIds: Set<string>): Promise<void>;
}
```
