# 彼方世界 · 数据库与同步协议规范（DATABASE_SCHEMA）

> 本文档与 [src/storage/schema.ts](../src/storage/schema.ts) 及 [src/storage/repository.ts](../src/storage/repository.ts) 保持同步，定义纯浏览器 IndexedDB **最小 6 表模型**、版本树指针回滚、双时态记忆失效、ST Files 跨端增量同步协议与 `WorldRepository` 契约。系统架构见 [ARCHITECTURE.md](./ARCHITECTURE.md)，工程宪法见 [AGENTS.md](../AGENTS.md)。

---

## 1. 选型与单一事实源（SSOT）

- **纯 IndexedDB 6 表**：零 WASM/CSP 风险、按主键局部异步读写、天然兼容 PC / 手机浏览器与 TauriTavern。
- **整包不可变热快照**：单聊热世界状态全部封装在 `Revision.snapshot` 内，写入一次 `put`，回滚只改一个 `chats.head_rev_id` 指针，无跨表逆操作补丁。
- **冷热物理隔离**：将体积可膨胀的大数据隔离到 3 张独立冷表（`memory_vectors` / `scenes` / `run_traces`），热路径零扫描。
- **Zod 单一事实源**：所有持久化对象、运行配置与备份格式全部在 `src/storage/schema.ts` 以 Zod 4 定义唯一一份 Schema，TS 类型全部通过 `z.infer<>` 推导。

---

## 2. 6 张 IndexedDB ObjectStore 清单

- **库名**：`elsewhere_world_db`（`v1`）

| # | Store 名 | 冷/热 | 主键 `keyPath` | 核心索引 | 职责 |
|---|---|---|---|---|---|
| 1 | `chats` | 热 | `chat_id` | （主键直查） | 聊天元信息、`head_rev_id`、`world_baseline`、`comm_speed`、`entity_avatars`（单聊单份头像）、单聊 `switches`、同步游标 |
| 2 | `revisions` | 热 | `rev_id` | `[chat_id, floor, swipe_id]`, `chat_id` | 楼层 / Swipe 版本树节点 + **整包不可变 `WorldSnapshot`**（版本树遍历统一走 `listRevisionHeaders` 轻量头缓存） |
| 3 | `memories` | 温 | `memory_id` | `chat_id` | 统一记忆库（`chronicle` 正面剧情纪要 / `episodic` / `rumor` / `reflection` / `pinned`） |
| 4 | `memory_vectors` | **冷** | `[memory_id, model]` | `[chat_id, model]` | Embedding 向量分片（`f32b64` Base64 + 维度 + 指纹） |
| 5 | `scenes` | **冷** | `scene_id` | `[chat_id, rev_id]`, `[chat_id, created_at]` | 幕后台账（`round_note`） |
| 6 | `run_traces` | **冷** | `run_id` | `[chat_id, created_at]` | Agent 工具轨迹、`prompt/completion/cached` 统计、降级原因与请求/响应预览（每聊滚动保留最近 30 条） |

---

## 3. 核心数据形状摘要（以 `src/storage/schema.ts` 为准）

### 3.1 `ChatMeta` 与 `ChatSwitches`
- `ChatMeta`：`chat_id`、`title`、`head_rev_id`、`cleared_after_floor`、`world_baseline`（冷启动固定世界观基线）、`comm_speed`（`ancient | early_modern | modern`）、`entity_avatars`（按 `entity_id` 单份存储，不随楼层快照重复拷贝）、`bootstrapped_at`、`switches`、`sync_cursor`（含 `synced_digest` 内容指纹）、`updated_at`。
- `ChatSwitches`：`auto_update`、`lag_one_floor`、`faction_turn`、`physiology`、`skills`（默认 `false`）、`stance`、`romance_auto`、`romance_target_gender`（`opposite | female | male | any`）、`max_turns`（2~12，默认 8）、`min_reply_chars`、`update_every_n`、`strip_tags`、`autonomy`（`calm | living | wild`）。

### 3.2 `WorldSnapshot`（内嵌于 `Revision.snapshot`）
- `entities: EntityRecord[]`：统一承载 `npc` / `faction` / `region`。含 `aliases`、`merged_from_ids`（改名合并谱系）、`identity_anchor`、`appearance`、`personality`、`background`、`age`、`birth_date`、`speech_habit`、`parent_id`（父子地区/组织树）、`visibility`、`status`（含 `unintroduced` 待登场 / `deceased` 已故）、`sim_tier`（三层 LOD）、组织与地区专有字段（`doctrine` / `leverage` / `faction_goal` / `leader_name` / `controller` / `situation` / `adjacent_region_ids`）、恋爱三态与依恋底线（`gender` / `romance_mode` / `attachment_style` / `core_boundary` / `scars` 长期经历留痕）、可选 `physiology`（含 `conception_unanchored` 与 `lactation_days` 精确累加）与动态 `state`（含 `current_goal` / `inner_burden` / `secret_scheme` / `anomaly_trace` / `resources` / `proactive_reach` / `changed_fields`）。
- `metrics: WorldMetric[]`：`pressure` / `growth` 宏观局势刻度（含 `last_burst_day` 危机爆发冷却）。
- `threads: ThreadRecord[]`：`promise`（写下即 `frozen`）/ `personal_plot` / `world_plot` / `schedule`，支持 `clock_steps` / `clock_progress` 进度时钟、`due_day`、`missed_outcome`、`external_sign`（保密暗线外在征兆）、`ended_day` / `ended_floor`。
  - 约定的 `content` 保留原话，`due_label` 记录当前约定的时间表述。`due_day` 和 `due_minute` 共同表示含备选和明确宽限的最终期限。分钟按当天 0～1439 计，`null` 表示没有确定钟点。未解析的进行中约定在下次结算时按 `last_progress_time` 锚定，既有快照保持原样。
- `relations: RelationEdge[]`：全实体有向关系边，含 `relation_type`、`visibility`（幕后新建秘密边隔离防剧透）、`stance_*`、`trust_value`、`affection_*`、`desire_*`、`formal_title`、`former_title`、`tags`、具名心结/恩情 `modifiers`、忽视度与自主情绪态（`neglect_rounds` / `emotion_state` / `crisis_strikes` / `trust_locked` / `unlocked_milestones`）、独立衰减锚点（`last_stance_decay_day` / `last_desire_decay_day`）及 `history_points`。
- `rumors: RumorRecord[]`：`latent → ripe → adopted | dead`，含 `origin_region_id`、`created_day`、`spread_scope`（`local | regional | global`）、`external_sign`。
- `disclosure_edges: DisclosureEdge[]`：延迟揭晓边（`reveal_order` 门禁，未到达前绝不泄马甲别名或串查记忆）。
- `continuation_points: string[]`：当前场景未回应话茬/待接动作（每轮重算，最多 4 条）。
- `protagonist?: ProtagonistState` 保存身份、衣着和状态，`status_until_day` 到期自动清扫临时状态。
  - `story_resources?` 逐项保存按剧情维护的名称和余量文本，保留单位。只有手动勾选后才有 `resource_fields?`，每项保存楼层变量的完整路径和最近核对的数字。
  - `resources` 保留旧备注原文。现场提取完成整理后写入 `resource_note_reviewed: true`，即使最后一项资源用完也不会重新启用旧备注。整理状态随当前快照保存，不批量改写历史。
  - `resource_note_exclusions?` 仅在整理未完成时暂存不应从旧备注补回的名称。重新获得或关联该项时移除对应名称，整理完成后清除整个列表。
- `items: KeyItemRecord[]`：重要物品活账本（支持 `remove` 与终态词自动清理、绿灯详情按需生成）。
- `clues: ClueRecord[]`：未解线索与信息差活账本（`kind: clue | info_gap | foreshadow`、`visibility: public | secret`、`knowers` / `misinformed` / `confirmed_facts`，结案即移出）。
- `skills: ProtagonistSkill[]`：主角技能列表（受 `switches.skills` 门控）。
- `weather` / `weather_day`（跨日未重提自动失效）、`backstage_clock`（幕后碎片时间与节奏累加时钟，随不可变快照自动回滚）、`last_round_highlights`、`last_faction_turn_day`、`last_major_change_day`。

### 3.3 `MemoryRecord`（双时态演化）
- 核心字段：`kind`（`chronicle | episodic | rumor | reflection | pinned`）、`owner_ids`、`entity_ids`、`focal_entity_ids`、`concepts`、`open_hooks`、`location`、`summary`、`full_text`、`key_dialogue`、`propagation_path`（知情传播跳）、`source_type`、`source_detail`、`visibility`、`is_fallible`、`salience`、`pinned`、`locked`。
- **双时态与分支门禁**：
  - `created_rev_id` + `reveal_order`：仅返回属于当前 `head_rev_id` 祖先链且 `reveal_order <= head.story_order` 的记忆；
  - `invalidated_rev_ids`：被新事实推翻时按分支记录失效锚点数组而不物理删除（支持多分支独立失效，读旧档自动吸收历史单值字段）；**回滚到失效前的楼层时旧记忆自动复活**。知情传播同样生成不可变派生记忆（`created_rev_id`），绝不原地改写历史记忆记录。

### 3.4 全局设置与单聊备份（`localStorage` / JSON）
- `GlobalSettingsSchema`（存 `localStorage`）：`enabled`（全局总开关）、`llm`（主接口）、`backstage_llm`（可选独立幕后接口）、`presets`、`worldbook_target`（`memory | chat | char_primary | off`）、`memory`（Embedding / Decisions 配置）、`bootstrap_lore_selection`（按角色卡记忆的世界书勾选键）。
- `ChatBackupSchema`：单聊完整导出/导入格式（`version: 1` + `chat` + `revisions` + `memories` + `scenes`）。

---

## 4. 楼层 / Swipe 版本控制：极简指针回滚

```text
rev_a (floor 10, swipe 0)
  └── rev_b (floor 12, swipe 0)
        ├── rev_c1 (floor 14, swipe 0)   ← 旧分支保留
        └── rev_c2 (floor 14, swipe 1)   ← 当前 head_rev_id
```

| 酒馆操作 | 精确动作 |
|---|---|
| **删除楼层**（末层降至 `maxFloor`） | 沿 `head_rev_id` 祖先链退回 `floor <= maxFloor` 的最近有效节点并重投世界书 |
| **重 roll / 新 Swipe** | 挂回上一楼祖先创建平行新节点，绝不覆写旧 Swipe |
| **切回旧 Swipe** | 按 `[chat_id, floor, swipe_id]` 命中旧节点，瞬时切指针并重投世界书（0 API） |
| **编辑楼层文本** | 若该楼层有节点且 `floor_content_hash` 变化，回退至其父节点；若编辑的是无自有节点的中间/玩家楼层但后续已有更新节点，回退至该楼层之前的最近有效节点并提示用户重新推演 |
| **异步孤儿 GC** | 清理不在当前 `head_rev_id` 祖先链内的 `revisions` / `memories` / `memory_vectors` / `scenes`，同时清理指向已删除分支的 `invalidated_rev_id` / `invalidated_rev_ids` |

---

## 5. ST Files 跨端增量同步协议（`src/storage/sync.ts` + `src/host/st-host.ts`）

远端文件采用平铺命名存储在酒馆 `user/files/` 下：`elsewhere_world__<chat_slug>_<hash>__<file>`（固定名覆盖 `chat-meta.json` / `memories.json` / `manifest.json`，单修订版增量分片 `revs/<rev_id>.json`，按 `scene_id` 去重 `scene_<id>.json`——彻底零历史垃圾文件堆积）。ST Files 传输适配器（`createStFilesTransport`）位于 Layer 3 `src/host/st-host.ts`，保持 Layer 0 零宿主依赖。

1. **拉取**先读取本地存档，再校验 `manifest.json`。有未上传的修改或分支分叉时返回 `conflict`。下载时复用内容一致的版本文件和已有的幕后纪要，核对聊天资料、版本和记忆与清单是否相符。`commitSyncPull` 在同一事务内再次比对本地存档、检查跨聊主键冲突并写入。即使指定 `force`，也不能绕过文件校验或覆盖下载期间产生的修改。
2. **推送**从同一次读取中取出当前分支的完整数据。远端有未拉取的变化时，普通推送返回 `conflict`。双方均未变化时跳过写入。推送只传新增或改动的版本、记忆文件与新纪要，另写入聊天资料，最后更新清单。`saveSyncCursor` 只更新本机的同步标记。中断后若文件与清单不符，需在原设备重新推送成功再拉取。
3. **记忆比对**以 `MemoryRecordSchema` 统一字段顺序，按记忆编号排序后计算整批内容指纹。新写入的 `memories_hash`、`etag` 和 `synced_digest` 带有 `full:` 前缀。此前没有前缀的标记只覆盖部分字段。首次普通拉取还会逐条核对本机已有记忆，发现差异就保留本机数据并提示冲突。

---

## 6. `WorldRepository` 抽象接口（`src/storage/repository.ts`）

`IndexedDbWorldRepository`（生产）与 `MemoryWorldRepository`（单测）共同实现同一份接口：

- **会话与版本树**：`getChat` / `saveChat` / `getRevision` / `findRevisionByFloorSwipe` / `listRevisions` / `listRevisionHeaders` / `saveRevision` / `commitRound`（单事务原子写 `revision + chat.head_rev_id + memories + scene`）
- **记忆与向量**：`getMemory` / `listMemories` / `upsertMemories` / `deleteMemory` / `getVectorsByModel` / `upsertVectors`
- **冷表与维护**包含 `saveScene` / `listScenes` / `saveRunTrace` / `listRunTraces` / `clearRunTraces` / `gcOrphans` / `resetChatData` / `exportChatBundle` / `importChatBundle` / `saveSyncCursor`（只更新同步标记）/ `commitSyncPull`（单事务提交跨端拉取与删除对账）
