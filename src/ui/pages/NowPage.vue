<script setup lang="ts">
import { computed, ref } from 'vue';
import type { EntityRecord, Revision, SceneRecord } from '@/storage/schema';

const props = defineProps<{
  revision: Revision | null;
  scenes: SceneRecord[];
  immersive: boolean;
  busy: boolean;
  theaterEnabled: boolean;
  progressText: string;
}>();

const emit = defineEmits<{
  (e: 'run-update'): void;
  (e: 'abort'): void;
  (e: 'fill-input', text: string): void;
  (e: 'clear-reach', entityId: string): void;
  (e: 'undo-entity', entityId: string): void;
  (e: 'expand-scene', payload: { participantIds: string[]; location: string; premise: string }): void;
}>();

const expandOpen = ref(false);
const selectedCast = ref<string[]>([]);
const sceneLoc = ref('');
const scenePremise = ref('');

const highlights = computed(() => props.revision?.snapshot.last_round_highlights ?? []);
const activeNpcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter((e) => e.kind === 'npc' && e.status === 'active'),
);

const proactiveList = computed(() =>
  activeNpcs.value.filter(
    (e): e is EntityRecord & { state: { proactive_reach: NonNullable<EntityRecord['state']['proactive_reach']> } } =>
      Boolean(e.state.proactive_reach),
  ),
);

const changedNpcs = computed(() =>
  (props.revision?.snapshot.entities ?? []).filter(
    (e) => e.kind === 'npc' && e.state.changed_fields.length > 0,
  ),
);

const visibleScenes = computed(() =>
  props.immersive ? props.scenes.filter((s) => s.visibility === 'public') : props.scenes,
);

function toggleCast(id: string): void {
  if (selectedCast.value.includes(id)) {
    selectedCast.value = selectedCast.value.filter((x) => x !== id);
  } else if (selectedCast.value.length < 3) {
    selectedCast.value = [...selectedCast.value, id];
  }
}

function submitExpand(): void {
  if (selectedCast.value.length < 2) return;
  emit('expand-scene', {
    participantIds: [...selectedCast.value],
    location: sceneLoc.value.trim() || '静处',
    premise: scenePremise.value.trim() || '私下聊起近况',
  });
  expandOpen.value = false;
  selectedCast.value = [];
  sceneLoc.value = '';
  scenePremise.value = '';
}
</script>

<template>
  <div class="ew-page">
    <div class="ew-card ew-between">
      <div>
        <div class="ew-muted">
          {{ revision?.story_time || '尚未运行幕后推演' }}
          <span v-if="revision"> · 第 {{ revision.floor }} 楼 (swipe {{ revision.swipe_id }})</span>
        </div>
        <div v-if="progressText" class="ew-progress" style="margin-top: 6px">{{ progressText }}</div>
      </div>
      <div class="ew-row">
        <button
          v-if="theaterEnabled && activeNpcs.length >= 2"
          class="ew-btn"
          :disabled="busy"
          @click="expandOpen = !expandOpen"
        >
          展开这一幕
        </button>
        <button v-if="busy" class="ew-btn ew-btn-danger" @click="emit('abort')">中断</button>
        <button class="ew-btn ew-btn-primary" :disabled="busy" @click="emit('run-update')">
          {{ busy ? '推演中…' : '立即推演本楼' }}
        </button>
      </div>
    </div>

    <div v-if="theaterEnabled && expandOpen" class="ew-card">
      <h3>按需触发 · 隔离幕间小剧场（选 2~3 人）</h3>
      <div class="ew-row" style="margin-bottom: 8px">
        <button
          v-for="npc in activeNpcs"
          :key="npc.entity_id"
          class="ew-btn"
          :class="{ 'ew-btn-primary': selectedCast.includes(npc.entity_id) }"
          @click="toggleCast(npc.entity_id)"
        >
          {{ npc.name }}
        </button>
      </div>
      <div class="ew-grid" style="margin-bottom: 8px">
        <input v-model="sceneLoc" class="ew-input" placeholder="地点（如：医馆后院）" />
        <input v-model="scenePremise" class="ew-input" placeholder="缘由（如：对质旧账）" />
      </div>
      <div class="ew-row">
        <button
          class="ew-btn ew-btn-primary"
          :disabled="busy || selectedCast.length < 2"
          @click="submitExpand"
        >
          开始实演
        </button>
        <button class="ew-btn" @click="expandOpen = false">取消</button>
      </div>
    </div>

    <div v-if="highlights.length > 0" class="ew-card">
      <h3>此刻焦点</h3>
      <ul style="margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 6px">
        <li v-for="(h, i) in highlights" :key="i">{{ h }}</li>
      </ul>
    </div>

    <div v-if="proactiveList.length > 0" class="ew-card">
      <h3>彼方来信</h3>
      <div style="display: flex; flex-direction: column; gap: 10px">
        <div v-for="npc in proactiveList" :key="npc.entity_id" class="ew-letter">
          <div class="ew-between" style="margin-bottom: 4px">
            <span>
              <strong>{{ npc.name }}</strong>
              <span class="ew-pill is-accent" style="margin-left: 6px">
                {{ npc.state.proactive_reach.medium }}
              </span>
              <span v-if="npc.state.proactive_reach.stage === 'escalated'" class="ew-pill is-warn" style="margin-left: 4px">
                催促
              </span>
            </span>
            <div class="ew-row">
              <button class="ew-btn" @click="emit('fill-input', npc.state.proactive_reach.message)">
                回复写进输入框
              </button>
              <button class="ew-btn" @click="emit('clear-reach', npc.entity_id)">清除</button>
            </div>
          </div>
          <div class="ew-letter-body">“{{ npc.state.proactive_reach.message }}”</div>
        </div>
      </div>
    </div>

    <div v-if="!immersive && changedNpcs.length > 0" class="ew-card">
      <h3>本轮人物变动（上帝视角）</h3>
      <div style="display: flex; flex-direction: column; gap: 8px">
        <div v-for="npc in changedNpcs" :key="npc.entity_id" class="ew-between">
          <div>
            <strong>{{ npc.name }}</strong>
            <span class="ew-muted" style="margin-left: 8px">{{ npc.state.changed_fields.join('、') }}</span>
          </div>
          <button class="ew-btn" :disabled="busy" @click="emit('undo-entity', npc.entity_id)">撤销此人</button>
        </div>
      </div>
    </div>

    <div class="ew-card">
      <h3>{{ theaterEnabled ? '幕后纪要与小剧场' : '幕后纪要' }}</h3>
      <p v-if="visibleScenes.length === 0" class="ew-muted" style="margin: 0">
        {{ theaterEnabled ? '暂无幕后纪要。完成一轮推演或点击「展开这一幕」后，这里会记录镜头之外发生了什么。' : '暂无幕后纪要。完成一轮推演后，这里会简明记录镜头之外发生了什么。' }}
      </p>
      <div v-else style="display: flex; flex-direction: column; gap: 10px">
        <article v-for="sc in visibleScenes" :key="sc.scene_id" class="ew-card" style="background: var(--ew-panel)">
          <div class="ew-between" style="margin-bottom: 8px">
            <strong>{{ sc.title }}</strong>
            <span class="ew-pill" :class="sc.kind !== 'round_note' ? 'is-accent' : ''">
              {{ sc.kind === 'round_note' ? '纪要' : sc.kind === 'backstage_theater' ? '自动小剧场' : '按需小剧场' }}
            </span>
          </div>
          <div v-if="sc.turns && sc.turns.length > 0" class="ew-theater-turns">
            <div v-for="(turn, idx) in sc.turns" :key="idx" class="ew-turn-bubble">
              <div class="ew-turn-name">{{ turn.speaker_name }}</div>
              <div style="line-height: 1.55">{{ turn.text }}</div>
              <div v-if="!immersive && turn.private_reflection" class="ew-voice" style="margin-top: 6px">
                内心：{{ turn.private_reflection }}
              </div>
            </div>
          </div>
          <p v-else style="margin: 0; white-space: pre-wrap; line-height: 1.55">{{ sc.narrative_markdown }}</p>
        </article>
      </div>
    </div>
  </div>
</template>
