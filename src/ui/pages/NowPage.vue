<script setup lang="ts">
import { computed, ref } from 'vue';
import type { EntityRecord, Revision, SceneRecord } from '@/storage/schema';
import {
  REACH_ESCALATED,
  REACH_STAGE_LABEL,
  SCENE_KIND_LABEL,
  stateFieldLabel,
} from '../labels';

const props = defineProps<{
  revision: Revision | null;
  scenes: SceneRecord[];
  immersive: boolean;
  busy: boolean;
  theaterEnabled: boolean;
}>();

const emit = defineEmits<{
  (e: 'run-update'): void;
  (e: 'run-bootstrap'): void;
  (e: 'abort'): void;
  (e: 'fill-input', text: string): void;
  (e: 'clear-reach', entityId: string): void;
  (e: 'undo-entity', entityId: string): void;
  (e: 'expand-scene', payload: { participantIds: string[]; location: string; premise: string }): void;
  (e: 'go-settings'): void;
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

const storyLine = computed(() => {
  const rev = props.revision;
  if (!rev) return '尚未运行幕后推演';
  const time = rev.story_time || '时刻未记';
  const swipe = rev.swipe_id > 0 ? ` · 重 roll ${rev.swipe_id}` : '';
  return `${time}　第 ${rev.floor} 楼${swipe}`;
});

function changedText(fields: string[]): string {
  return fields.map(stateFieldLabel).join('、');
}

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
    <header class="ew-head">
      <div>
        <h1>此刻</h1>
        <p class="ew-sub">{{ storyLine }}</p>
      </div>
      <div class="ew-row">
        <button
          v-if="theaterEnabled && activeNpcs.length >= 2"
          type="button"
          class="ew-btn ew-btn-ghost"
          :aria-expanded="expandOpen"
          :disabled="busy"
          @click="expandOpen = !expandOpen"
        >
          展开这一幕
        </button>
        <button v-if="busy" type="button" class="ew-btn ew-btn-danger" @click="emit('abort')">
          中断
        </button>
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy" @click="emit('run-update')">
          {{ busy ? '推演中…' : '立即推演本楼' }}
        </button>
      </div>
    </header>

    <section v-if="!revision" class="ew-card ew-firstrun">
      <h2 class="ew-h">这个世界还没有被推演过</h2>
      <p class="ew-note">
        每收到一条 AI 回复，彼方世界会在幕后做两件事：先由现场书记员从正文里提取事实，再由幕后主脑推演镜头之外的人与世界。推演结果会出现在这里。
      </p>
      <ol class="ew-steps">
        <li>在「轨迹与设置」里填好主接口地址与模型名。</li>
        <li>回到「此刻」，点「立即推演本楼」，或等下一条回复自动触发。</li>
      </ol>
      <div class="ew-row">
        <button type="button" class="ew-btn ew-btn-primary" :disabled="busy" @click="emit('run-bootstrap')">
          {{ busy ? '初始化中…' : '读取世界书初始化世界' }}
        </button>
        <button type="button" class="ew-btn" @click="emit('go-settings')">去配置接口</button>
      </div>
    </section>

    <section v-if="theaterEnabled && expandOpen" class="ew-card" aria-label="按需触发隔离幕间小剧场">
      <h2 class="ew-h">按需触发 · 隔离幕间小剧场</h2>
      <p class="ew-note">选 2 到 3 位在场人物，指定地点与缘由，实演一场镜头之外的对手戏。</p>
      <div class="ew-row ew-cast" role="group" aria-label="出场人物">
        <button
          v-for="npc in activeNpcs"
          :key="npc.entity_id"
          type="button"
          class="ew-btn ew-chip"
          :aria-pressed="selectedCast.includes(npc.entity_id)"
          @click="toggleCast(npc.entity_id)"
        >
          {{ npc.name }}
        </button>
      </div>
      <div class="ew-fields ew-form-block">
        <div class="ew-field">
          <label for="ew-scene-loc">地点</label>
          <input
            id="ew-scene-loc"
            v-model="sceneLoc"
            class="ew-input"
            name="scene-location"
            autocomplete="off"
            placeholder="医馆后院"
          />
        </div>
        <div class="ew-field">
          <label for="ew-scene-premise">缘由</label>
          <input
            id="ew-scene-premise"
            v-model="scenePremise"
            class="ew-input"
            name="scene-premise"
            autocomplete="off"
            placeholder="对质旧账"
          />
        </div>
      </div>
      <div class="ew-row">
        <button
          type="button"
          class="ew-btn ew-btn-primary"
          :disabled="busy || selectedCast.length < 2"
          @click="submitExpand"
        >
          开始实演
        </button>
        <button type="button" class="ew-btn ew-btn-ghost" @click="expandOpen = false">取消</button>
      </div>
    </section>

    <section v-if="highlights.length > 0" class="ew-focus">
      <p class="ew-lead">{{ highlights[0] }}</p>
      <ul v-if="highlights.length > 1" class="ew-list">
        <li v-for="(h, i) in highlights.slice(1)" :key="i">{{ h }}</li>
      </ul>
    </section>

    <section v-if="proactiveList.length > 0" class="ew-card">
      <h2 class="ew-h">彼方来信<span class="ew-count">{{ proactiveList.length }}</span></h2>
      <div class="ew-stack">
        <article v-for="npc in proactiveList" :key="npc.entity_id" class="ew-letter">
          <div class="ew-letter-head">
            <strong>{{ npc.name }}</strong>
            <span class="ew-pill">{{ npc.state.proactive_reach.medium }}</span>
            <span
              v-if="npc.state.proactive_reach.stage === REACH_ESCALATED"
              class="ew-pill is-warn"
            >
              {{ REACH_STAGE_LABEL[npc.state.proactive_reach.stage] }}
            </span>
            <span class="ew-spacer"></span>
            <button
              type="button"
              class="ew-btn ew-btn-sm"
              @click="emit('fill-input', npc.state.proactive_reach.message)"
            >
              回复写进输入框
            </button>
            <button
              type="button"
              class="ew-btn ew-btn-sm ew-btn-ghost"
              @click="emit('clear-reach', npc.entity_id)"
            >
              清除
            </button>
          </div>
          <p class="ew-letter-body">“{{ npc.state.proactive_reach.message }}”</p>
        </article>
      </div>
    </section>

    <section v-if="!immersive && changedNpcs.length > 0" class="ew-card">
      <h2 class="ew-h">本轮人物变动</h2>
      <div v-for="npc in changedNpcs" :key="npc.entity_id" class="ew-change">
        <div>
          <strong>{{ npc.name }}</strong>
          <span class="ew-muted">　{{ changedText(npc.state.changed_fields) }}</span>
        </div>
        <button
          type="button"
          class="ew-btn ew-btn-sm"
          :disabled="busy"
          @click="emit('undo-entity', npc.entity_id)"
        >
          撤销此人
        </button>
      </div>
    </section>

    <section class="ew-card">
      <h2 class="ew-h">{{ theaterEnabled ? '幕后纪要与小剧场' : '幕后纪要' }}</h2>
      <p v-if="visibleScenes.length === 0" class="ew-empty">
        {{
          theaterEnabled
            ? '暂无幕后纪要。完成一轮推演或点「展开这一幕」后，这里会记录镜头之外发生了什么。'
            : '暂无幕后纪要。完成一轮推演后，这里会简明记录镜头之外发生了什么。'
        }}
      </p>
      <div v-else class="ew-stack">
        <article v-for="sc in visibleScenes" :key="sc.scene_id" class="ew-scene">
          <div class="ew-scene-head">
            <h3>{{ sc.title }}</h3>
            <span class="ew-pill" :class="sc.kind !== 'round_note' ? 'is-accent' : ''">
              {{ SCENE_KIND_LABEL[sc.kind] }}
            </span>
          </div>
          <div v-if="sc.turns && sc.turns.length > 0" class="ew-turns">
            <div v-for="(turn, idx) in sc.turns" :key="idx" class="ew-turn">
              <div class="ew-turn-name">{{ turn.speaker_name }}</div>
              <p>{{ turn.text }}</p>
              <p v-if="!immersive && turn.private_reflection" class="ew-voice">
                内心：{{ turn.private_reflection }}
              </p>
            </div>
          </div>
          <p v-else class="ew-prose">{{ sc.narrative_markdown }}</p>
        </article>
      </div>
    </section>
  </div>
</template>
