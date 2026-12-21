<script setup lang="ts">
import { computed } from 'vue';
import type { EntityRecord, MemoryRecord, RelationPoint, Revision, RomanceTemperament } from '@/storage/schema';

const props = defineProps<{
  revision: Revision | null;
  memories: MemoryRecord[];
  immersive: boolean;
  physiologyEnabled: boolean;
}>();

const emit = defineEmits<{
  (
    e: 'update-entity',
    entityId: string,
    patch: Partial<Pick<EntityRecord, 'avatar_ref' | 'romance_enabled' | 'romance_temperament' | 'locked_fields' | 'status'>>,
  ): void;
}>();

const npcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e): e is EntityRecord => e.kind === 'npc'),
);

function relFor(npc: EntityRecord) {
  return props.revision?.snapshot.relations.find(
    (r) => r.from_id === npc.entity_id && r.to_id === 'PLAYER',
  );
}

function relationLabel(npc: EntityRecord): string {
  const rel = relFor(npc);
  if (!rel) return '';
  if (npc.romance_enabled && rel.affection_stage) {
    const val = props.immersive ? '' : ` (${rel.affection_value ?? 0})`;
    return `${rel.formal_title ? rel.formal_title + ' · ' : ''}${rel.affection_stage}${val}`;
  }
  if (rel.stance_stage) {
    const val = props.immersive ? '' : ` (${rel.stance_value ?? 50})`;
    return `立场：${rel.stance_stage}${val}`;
  }
  return '';
}

function curvePoints(npc: EntityRecord): RelationPoint[] {
  const rel = relFor(npc);
  if (!rel) return [];
  const axis = npc.romance_enabled ? 'affection' : 'stance';
  return rel.history_points.filter((p) => p.axis === axis).slice(-16);
}

function polylineFor(pts: RelationPoint[]): string {
  if (pts.length === 0) return '';
  if (pts.length === 1) return `120,${60 - (pts[0].value / 100) * 50}`;
  return pts
    .map((p, i) => {
      const x = 10 + (i / (pts.length - 1)) * 220;
      const y = 55 - (p.value / 100) * 46;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
}

function visibleThreads(entityId: string) {
  return (props.revision?.snapshot.threads ?? []).filter((t) => {
    if (t.owner_id !== entityId) return false;
    if (t.status !== 'active' && t.status !== 'incubating' && t.status !== 'converging') return false;
    if (props.immersive && t.visibility === 'secret') return false;
    return true;
  });
}

function reflectionsFor(entityId: string) {
  return props.memories
    .filter((m) => m.kind === 'reflection' && m.owner_ids.includes(entityId))
    .slice(-2);
}

function physioDisplay(npc: EntityRecord): string {
  const p = npc.physiology;
  if (!props.physiologyEnabled || !p?.applicable || !p.phase) return '';
  if (p.conception_day != null && p.awareness !== '已确认' && props.immersive) return '';
  return p.phase + (p.conception_day != null && p.awareness !== '已确认' ? `（本人${p.awareness}）` : '');
}

function toggleLock(npc: EntityRecord, field: string): void {
  const has = npc.locked_fields.includes(field);
  const next = has ? npc.locked_fields.filter((f) => f !== field) : [...npc.locked_fields, field];
  emit('update-entity', npc.entity_id, { locked_fields: next });
}

function onAvatarPick(npc: EntityRecord, ev: Event): void {
  const file = (ev.target as HTMLInputElement).files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      const size = 96;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const min = Math.min(img.width, img.height);
      const sx = (img.width - min) / 2;
      const sy = (img.height - min) / 2;
      ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
      emit('update-entity', npc.entity_id, { avatar_ref: canvas.toDataURL('image/jpeg', 0.78) });
    };
    img.src = String(reader.result);
  };
  reader.readAsDataURL(file);
}
</script>

<template>
  <div class="ew-page">
    <div v-if="npcs.length === 0" class="ew-card ew-muted">
      还没有追踪任何人物。先在「此刻」页运行一轮推演，让 AI 自动识别重要角色。
    </div>
    <div v-else class="ew-grid">
      <article v-for="npc in npcs" :key="npc.entity_id" class="ew-card">
        <div class="ew-between" style="margin-bottom: 8px; align-items: flex-start">
          <div class="ew-row">
            <label class="ew-avatar-wrap" title="点击更换头像">
              <img v-if="npc.avatar_ref" :src="npc.avatar_ref" class="ew-avatar" :alt="npc.name" />
              <span v-else class="ew-avatar ew-avatar-fallback">{{ npc.name.slice(0, 1) }}</span>
              <input type="file" accept="image/*" style="display: none" @change="onAvatarPick(npc, $event)" />
            </label>
            <div>
              <strong>{{ npc.name }}</strong>
              <div class="ew-muted">{{ npc.identity_anchor || '暂无身份锚点' }}</div>
            </div>
          </div>
          <span class="ew-pill" :class="npc.status === 'active' ? 'is-ok' : 'is-warn'">
            {{ npc.status }}
          </span>
        </div>

        <div class="ew-row" style="margin-bottom: 6px">
          <span v-if="relationLabel(npc)" class="ew-pill is-accent">{{ relationLabel(npc) }}</span>
          <span v-if="physioDisplay(npc)" class="ew-pill">{{ physioDisplay(npc) }}</span>
        </div>

        <div style="font-size: 12px; display: flex; flex-direction: column; gap: 4px">
          <div><span class="ew-muted">位置：</span>{{ npc.state.location_detail || '未知' }}</div>
          <div><span class="ew-muted">在做：</span>{{ npc.state.doing || '—' }}</div>
          <div><span class="ew-muted">状态：</span>{{ npc.state.mood_state || '—' }}</div>
          <div v-if="npc.state.next_intent">
            <span class="ew-muted">打算：</span>{{ npc.state.next_intent }}
          </div>
        </div>

        <!-- 立场 / 好感拐点走势曲线 -->
        <div v-if="curvePoints(npc).length >= 2" style="margin-top: 8px">
          <svg viewBox="0 0 240 62" style="width: 100%; height: 52px; background: #14161e; border-radius: 8px">
            <polyline
              :points="polylineFor(curvePoints(npc))"
              fill="none"
              :stroke="npc.romance_enabled ? '#e88ba8' : '#e09153'"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            />
          </svg>
        </div>

        <div v-if="npc.state.last_voice_snippet" class="ew-voice">
          “{{ npc.state.last_voice_snippet }}”
        </div>

        <div v-if="visibleThreads(npc.entity_id).length > 0" style="margin-top: 8px">
          <div class="ew-muted" style="margin-bottom: 4px">未了推进项</div>
          <div
            v-for="t in visibleThreads(npc.entity_id)"
            :key="t.thread_id"
            class="ew-muted"
            style="color: var(--ew-text); margin-bottom: 2px"
          >
            [{{ t.kind === 'promise' ? '承诺' : '暗线' }}] {{ t.title }}：{{ t.content }}
          </div>
        </div>

        <div v-if="!immersive && reflectionsFor(npc.entity_id).length > 0" style="margin-top: 8px">
          <div class="ew-muted" style="margin-bottom: 4px">信念结晶</div>
          <div v-for="ref in reflectionsFor(npc.entity_id)" :key="ref.memory_id" class="ew-muted">
            • {{ ref.summary }}
          </div>
        </div>

        <div v-if="!immersive" class="ew-row" style="margin-top: 10px; gap: 6px">
          <button
            class="ew-btn"
            style="padding: 3px 8px"
            @click="emit('update-entity', npc.entity_id, { romance_enabled: !npc.romance_enabled })"
          >
            {{ npc.romance_enabled ? '♥ 恋爱中' : '标记恋爱' }}
          </button>
          <select
            v-if="npc.romance_enabled"
            class="ew-select"
            style="width: 72px; padding: 2px 6px"
            :value="npc.romance_temperament || '常规'"
            @change="emit('update-entity', npc.entity_id, { romance_temperament: ($event.target as HTMLSelectElement).value as RomanceTemperament })"
          >
            <option value="内敛">内敛</option>
            <option value="常规">常规</option>
            <option value="外放">外放</option>
            <option value="慢热">慢热</option>
            <option value="病娇">病娇</option>
          </select>
          <button class="ew-btn" style="padding: 3px 8px" @click="toggleLock(npc, 'doing')">
            {{ npc.locked_fields.includes('doing') ? '🔒 做事' : '锁做事' }}
          </button>
          <button
            class="ew-btn"
            style="padding: 3px 8px"
            @click="emit('update-entity', npc.entity_id, { status: npc.status === 'active' ? 'sleeping_manual' : 'active' })"
          >
            {{ npc.status === 'active' ? '休眠' : '唤醒' }}
          </button>
        </div>
      </article>
    </div>
  </div>
</template>
