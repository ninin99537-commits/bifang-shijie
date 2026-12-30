<script setup lang="ts">
import { computed, ref } from 'vue';
import {
  linkedResourceNames, resourceFieldKey, resourceFieldName,
  type EntityGender, type ProtagonistState, type ResourceField, type StoryResource,
} from '@/storage/schema';
import { GENDER_LABEL, GENDER_OPTIONS } from '../labels';

const props = defineProps<{
  protagonist: ProtagonistState | null;
  immersive: boolean;
  resourceOptions?: () => ResourceField[];
  busy: boolean;
}>();
const emit = defineEmits<{ save: [patch: Partial<ProtagonistState>] }>();

const p = props.protagonist;
const gender = ref<EntityGender | ''>(p?.gender ?? '');
const identity = ref(p?.identity ?? '');
const outfit = ref(p?.outfit ?? '');
const status = ref(p?.status ?? '');
const rows = ref<StoryResource[]>(p?.story_resources?.map(r => ({ ...r })) ?? []);
const linked = p?.resource_fields ?? [];
const fields = new Map(linked.map(f => [resourceFieldKey(f), f]));
if (!props.immersive) for (const f of props.resourceOptions?.() ?? []) fields.set(resourceFieldKey(f), f);
const selected = ref(linked.map(resourceFieldKey));
const chosen = computed(() => selected.value.map(key => fields.get(key)!));
const reserved = computed(() => linkedResourceNames(chosen.value));
const error = computed(() => {
  const names = new Set<string>();
  for (const row of rows.value) {
    const name = row.name.trim();
    if (!name || !row.value.trim()) return '请填好资源名称和余量，或移除空行。';
    if (names.has(name)) return '同名资源请在名称里写明存放处。';
    names.add(name);
  }
  return '';
});

function save() {
  if (props.busy || error.value) return;
  emit('save', {
    gender: gender.value || undefined, identity: identity.value, outfit: outfit.value, status: status.value,
    story_resources: rows.value.map(r => ({ name: r.name.trim(), value: r.value.trim() })),
    ...(!props.immersive && { resource_fields: chosen.value.length ? chosen.value : undefined }),
  });
}
</script>

<template>
  <form class="ew-edit-box" @submit.prevent="save">
    <div class="ew-fields">
      <div class="ew-field">
        <label for="ew-proto-gender">性别（用于异性恋爱识别）</label>
        <select id="ew-proto-gender" v-model="gender" class="ew-select">
          <option value="">未设（自动从正文识别）</option>
          <option v-for="g in GENDER_OPTIONS" :key="g" :value="g">{{ GENDER_LABEL[g] }}</option>
        </select>
      </div>
      <div class="ew-field">
        <label for="ew-proto-identity">当前身份</label>
        <input id="ew-proto-identity" v-model="identity" class="ew-input" placeholder="如：当前身份或职业" />
      </div>
      <div class="ew-field">
        <label for="ew-proto-outfit">衣着</label>
        <input id="ew-proto-outfit" v-model="outfit" class="ew-input" placeholder="如：当前穿着" />
      </div>
      <div class="ew-field">
        <label for="ew-proto-status">身体/状态</label>
        <input id="ew-proto-status" v-model="status" class="ew-input" placeholder="留空表示正常" />
      </div>
    </div>
    <div class="ew-row">
      <strong>随身资源</strong><span class="ew-note">按剧情逐项更新</span>
      <span class="ew-spacer"></span>
      <button type="button" class="ew-btn ew-btn-sm" @click="rows.push({ name: '', value: '' })">添加资源</button>
    </div>
    <div v-for="(row, i) in rows" :key="i" class="ew-field">
      <div class="ew-inline">
        <input v-model="row.name" class="ew-input" :aria-label="`资源名称 ${i + 1}`" placeholder="名称，如现金/补给" />
        <input v-model="row.value" class="ew-input" :aria-label="`资源余量 ${i + 1}`" placeholder="余量，如 500元 / 3份" />
        <button type="button" class="ew-btn ew-btn-sm" :aria-label="`移除资源 ${row.name || i + 1}`" @click="rows.splice(i, 1)">移除</button>
      </div>
      <p v-if="reserved.has(row.name.trim())" class="ew-note">保存后这项只用关联数值。若是别处的同名资源，请写明存放处。</p>
    </div>
    <details v-if="!immersive && fields.size" class="ew-soft-box">
      <summary>关联楼层变量（已选 {{ selected.length }} 项）</summary>
      <p class="ew-note">只勾选主角知道的资源。勾选项跟随楼层数字，缺值沿用上次记录。取消勾选后从最新值继续按剧情记录。</p>
      <label v-for="[key, field] in fields" :key="key" class="ew-row">
        <input v-model="selected" type="checkbox" :value="key" />
        {{ resourceFieldName(field) }} · {{ field.value }}
      </label>
    </details>
    <div v-if="p?.resources" class="ew-soft-box">
      <strong>原资源备注</strong>
      <p class="ew-prose">{{ p.resources }}</p>
      <p class="ew-note">{{ p.resource_note_reviewed ? '已整理，原文仅供核对。' : '下次推演会从原文中分出尚未记录的资源。' }}</p>
    </div>
    <p v-if="error" role="status" class="ew-note">{{ error }}</p>
    <div class="ew-row">
      <button type="submit" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || !!error">保存主角近况</button>
    </div>
  </form>
</template>
