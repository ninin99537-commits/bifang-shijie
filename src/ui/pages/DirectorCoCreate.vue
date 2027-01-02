<script lang="ts">
import type { DirectorRuntimeState } from '@/storage/director-schema';

export type CoCreateEvents = {
  'send-discussion': [text: string];
  'confirm-proposal': [messageId: string];
  'discard-proposal': [messageId: string];
  'revoke-guide': [id: string];
  'generate-inspirations': [];
  'adopt-inspiration': [id: string];
  'swap-inspiration': [id: string];
  'snooze-inspiration': [rounds: number];
  'save-note': [note: Omit<DirectorRuntimeState['player_note'], 'version'>];
};
</script>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';

const props = defineProps<{ runtime: DirectorRuntimeState; busy: boolean; revId?: string | null }>();
const emit = defineEmits<CoCreateEvents>();
const proposal = computed(() => props.runtime.pending_proposal);
const adopted = computed(() => props.runtime.adopted_oneshot_guide);
const candidates = computed(() => props.runtime.inspiration_candidates.slice(0, 3));
const question = ref('');
const note = ref('');
const rounds = ref(1);

watch([() => props.runtime.player_note.text, () => props.runtime.player_note.remaining_rounds], ([text, remaining]) => {
  note.value = text;
  rounds.value = remaining || 1;
}, { immediate: true });

function send() {
  const text = question.value.trim();
  if (!text || props.busy) return;
  emit('send-discussion', text);
  question.value = '';
}

function saveNote(clear = false) {
  if (props.busy) return;
  if (clear) {
    note.value = '';
    rounds.value = 1;
  } else if (!note.value.trim() || !Number.isInteger(rounds.value) || rounds.value < 1) return;
  emit('save-note', {
    text: note.value.trim(), remaining_rounds: clear ? 0 : rounds.value,
    snooze_rounds: props.runtime.player_note.snooze_rounds,
  });
}
</script>

<template>
  <div class="ew-stack">
    <section v-if="adopted" class="ew-card ew-stack" aria-label="已采纳的单轮构想">
      <div class="ew-row">
        <span class="ew-pill is-ok">{{ adopted.source === 'discussion' ? '商议构想' : '因果灵感' }}</span>
        <b>已采纳，仅本轮生效</b>
        <span class="ew-spacer"></span>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="emit('revoke-guide', adopted.id)">撤销</button>
      </div>
      <p class="ew-prose">{{ adopted.text }}</p>
    </section>

    <section class="ew-card ew-stack" aria-label="导演商议小窗">
      <h2 class="ew-slide-title">导演商议小窗</h2>
      <div v-if="runtime.history.length" class="discussion" role="log" aria-label="商议记录" tabindex="0">
        <div class="ew-stack">
          <article v-for="message in runtime.history" :key="message.id"
            class="ew-soft-box bubble" :class="{ mine: message.role === 'user' }">
            <b class="ew-muted">{{ message.role === 'user' ? '你' : '导演' }}</b>
            <p class="ew-prose">{{ message.reply }}</p>
          </article>
        </div>
      </div>
      <p v-else-if="revId === null" class="ew-muted">还没开场也可以先跟我聊聊这局想玩什么感觉。</p>
      <p v-else class="ew-muted">想让谁再见一面，或是想把节奏放慢些？和导演聊聊你期待的走向吧。</p>
      <aside v-if="proposal" class="ew-notice ew-stack" aria-label="待确认的构想">
        <b>待确认的构想</b>
        <p class="ew-prose">{{ proposal.summary }}</p>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-primary" :disabled="busy"
            @click="emit('confirm-proposal', proposal.message_id)">确认构想（本轮生效）</button>
          <button type="button" class="ew-btn" :disabled="busy" @click="emit('discard-proposal', proposal.message_id)">丢弃</button>
        </div>
      </aside>
      <form class="ew-inline" @submit.prevent="send">
        <input v-model="question" type="text" class="ew-input" aria-label="和导演商议" placeholder="接下来，我希望…" :disabled="busy">
        <button class="ew-btn ew-btn-primary" type="submit" :disabled="busy || !question.trim()">发送</button>
      </form>
      <p class="ew-note">新提问会自动替换未确认构想。</p>
    </section>

    <section class="ew-card ew-stack" aria-label="因果灵感">
      <div class="ew-row">
        <h2 class="ew-slide-title">因果灵感</h2>
        <span class="ew-spacer"></span>
        <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || runtime.player_note.snooze_rounds > 0" @click="emit('generate-inspirations')">
          {{ candidates.length ? '换一批' : '生成灵感' }}
        </button>
        <span v-if="runtime.player_note.snooze_rounds" class="ew-pill">暂缓中 · 还剩 {{ runtime.player_note.snooze_rounds }} 轮</span>
        <button v-else type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="emit('snooze-inspiration', 3)">暂缓 3 轮</button>
      </div>
      <p v-if="runtime.player_note.snooze_rounds" class="ew-note">这几轮先按自己的节奏走吧。</p>
      <p v-else-if="!candidates.length" class="ew-note">
        {{ revId === null ? '还没想好怎么开场？让导演帮你出几个点子吧。' : '让导演从已经发生的事里，找几个可以接着走的方向。' }}
      </p>
      <div v-else class="ideas">
        <article v-for="c in candidates" :key="c.id" class="ew-soft-box ew-stack">
          <div class="ew-row"><span class="ew-pill is-sky">{{ c.category }}</span><b>{{ c.title }}</b></div>
          <p class="ew-prose">{{ c.suggestion }}</p>
          <p class="ew-muted">因果依据：{{ c.public_reason }}</p>
          <div class="ew-row" style="margin-top: auto">
            <button type="button" class="ew-btn ew-btn-sm ew-btn-primary" :disabled="busy || adopted?.id === c.id"
              @click="emit('adopt-inspiration', c.id)">{{ adopted?.id === c.id ? '已采纳' : '采纳' }}</button>
            <button type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="emit('swap-inspiration', c.id)">换一条</button>
          </div>
        </article>
      </div>
    </section>

    <form class="ew-card ew-stack" @submit.prevent="saveNote()">
      <h2 class="ew-slide-title">导演纸条</h2>
      <div class="ew-row">
        <input v-model="note" class="ew-input" style="flex: 1 1 14em" type="text" aria-label="纸条内容"
          placeholder="给导演留一句提醒" :disabled="busy">
        <label class="ew-inline">还剩
          <input v-model.number="rounds" class="ew-input" style="width: 5em" type="number" min="1" required :disabled="busy"> 轮
        </label>
        <button type="submit" class="ew-btn" :disabled="busy || !note.trim()">保存</button>
        <button type="button" class="ew-btn ew-btn-ghost" :disabled="busy || !(note || runtime.player_note.text)"
          @click="saveNote(true)">清空</button>
      </div>
    </form>
  </div>
</template>

<style scoped>
.discussion { display: flex; flex-direction: column-reverse; max-height: 19rem; overflow-y: auto; overscroll-behavior: contain; }
.discussion > div { flex: none; }
#elsewhere-world-root .bubble { align-self: flex-start; max-width: 90%; margin: 0; }
#elsewhere-world-root .bubble.mine { align-self: flex-end; background: var(--ew-accent-soft); }
.ideas { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 15rem), 1fr)); gap: 10px; }
#elsewhere-world-root .ideas > article { margin: 0; min-width: 0; }
#elsewhere-world-root .ideas .ew-pill { max-width: 100%; white-space: normal; }
</style>
