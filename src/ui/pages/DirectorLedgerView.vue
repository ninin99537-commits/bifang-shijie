<script lang="ts">
import type {
  DirectorActDirective, DirectorArc, DirectorBookOutline, DirectorChapter, DirectorConflict,
  DirectorDeterrence, DirectorDilemma, DirectorForeshadow, DirectorObligation,
} from '@/storage/director-schema';

type ChapterEdit = Pick<DirectorChapter, 'tone' | 'planned_scenes'>;
type OutlineEdit = Pick<DirectorBookOutline, 'tone' | 'core_question' | 'desire' | 'b_line' | 'vulnerabilities'>;
type DirectiveEdit = Pick<DirectorActDirective, 'beat' | 'must_happen' | 'hard_requirements' | 'avoid_list'>;
type NewObligation = Pick<DirectorObligation, 'dimension' | 'target_id' | 'label' | 'window'>;
type DeathChoice = '视角转移' | '世界观内复活' | '剧终结算';

export type DirectorLedgerAction =
  | { type: 'resolve-death'; choice: DeathChoice; successorId?: string }
  | { type: 'edit-chapter'; patch: Partial<ChapterEdit> }
  | { type: 'add-obligation'; obligation: NewObligation }
  | { type: 'set-obligation'; id: string; status: '顺延中' | '已撤下' }
  | { type: 'edit-directive'; patch: DirectiveEdit }
  | { type: 'skip-directive' }
  | { type: 'edit-outline'; patch: OutlineEdit }
  | { type: 'set-foreshadow'; id: number; status: DirectorForeshadow['status'] }
  | { type: 'set-conflict'; id: string; stage: DirectorConflict['stage'] }
  | { type: 'set-arc'; entityId: string; stage: DirectorArc['stage'] }
  | { type: 'set-dilemma'; id: string; status: DirectorDilemma['status'] }
  | { type: 'set-deterrence'; id: string; status: DirectorDeterrence['status'] }
  | { type: 'request-finale' | 'end-story' | 'reopen-story' };
</script>

<script setup lang="ts">
import { computed, h, ref, watch, type FunctionalComponent } from 'vue';
import {
  DirectorArcSchema, DirectorBeatSchema, DirectorConflictSchema, DirectorDeterrenceSchema, DirectorDilemmaSchema, DirectorForeshadowSchema,
  type DirectorEvidenceRef, type DirectorLedgerState, type DirectorSettings,
} from '@/storage/director-schema';
import type { EntityRecord } from '@/storage/schema';

const props = defineProps<{
  ledger: DirectorLedgerState | null;
  chatId: string | null;
  revId: string | null;
  immersive: boolean;
  settings: DirectorSettings;
  busy?: boolean;
  entities?: readonly EntityRecord[];
}>();
const emit = defineEmits<{ 'ledger-action': [action: DirectorLedgerAction] }>();
const chapter = computed(() => props.ledger?.chapter);
const directive = computed(() => props.ledger?.directive);
const outline = computed(() => props.ledger?.book_outline);
const veiled = computed(() => props.immersive && props.settings.spoiler_hide_secrets);
const publicEntityIdSet = computed(() => new Set(
  props.entities?.filter(e => e.visibility !== 'secret').map(e => e.entity_id),
));
function canShowArc(id: string | number) {
  return !veiled.value || publicEntityIdSet.value.has(String(id));
}
const arcs = computed(() => props.ledger?.arcs.filter(a => canShowArc(a.entity_id)) ?? []);
const revealed = ref(new Set<string>());

function toggleSpoiler(item: string) {
  if (!revealed.value.delete(item)) revealed.value.add(item);
}

// 只有主动揭开这一项才调用插槽，折叠、标题和表单里也不预先写入秘密。
const Spoiler: FunctionalComponent<{ item: string; label?: string }> = ({ item, label }, { slots }) => {
  const open = !veiled.value || revealed.value.has(item);
  return h('div', { class: 'ew-stack' }, [
    h('div', { class: 'ew-row' }, [
      h('span', { class: 'ew-pill is-warn' }, label || '导演私藏'),
      veiled.value && h('button', {
        type: 'button', class: 'ew-btn ew-btn-sm', 'aria-expanded': open,
        onClick: () => toggleSpoiler(item),
      }, open ? '收起剧透' : '临时查看剧透'),
    ]),
    open && slots.default?.(),
  ]);
};

const Evidence: FunctionalComponent<{ record: string | number; sections: Record<string, DirectorEvidenceRef[]> }> = ({ record, sections }) => {
  const rows = Object.entries(sections).flatMap(([section, refs]) =>
    refs.map((row, index) => ({ row, section, index })));
  const checked = rows.filter(({ row }) => row.status === '已核').length;
  const badge = h('span', { class: 'ew-pill' }, '已核 ' + checked + ' / 待核 ' + (rows.length - checked));
  if (!rows.length) return badge;
  return h('details', [
    h('summary', ['证据链 ', badge]),
    ...rows.map(({ row, section, index }) => {
      const summary = () => h('p', { class: 'ew-prose' }, '第 ' + row.floor + ' 楼 · ' + (row.summary || row.quote));
      if (row.status === '已核' && row.is_public !== false) return summary();
      const item = JSON.stringify(['ev', section, record, index, row.rev_id, row.memory_id]);
      return h(Spoiler, { item, label: row.status === '已核' ? '未公开' : '待核' }, summary);
    }),
  ]);
};

const stats = computed(() => {
  const ids = props.ledger?.foreshadow_stats;
  const planted = ids?.planted_ids.length ?? 0;
  const paid = ids?.paid_off_ids.length ?? 0;
  return { planted, paid, extinct: ids?.extinct_ids.length ?? 0,
    rate: planted ? Number((100 * paid / planted).toFixed(2)) + '%' : '0%' };
});
const foreshadowStatuses = DirectorForeshadowSchema.shape.status.options;
const conflictStages = DirectorConflictSchema.shape.stage.options;
const arcStages = DirectorArcSchema.shape.stage.options;
const deterrenceStatuses = DirectorDeterrenceSchema.shape.status.options;
const dilemmaStatuses = DirectorDilemmaSchema.shape.status.options;
function picked<T extends string>(event: Event, choices: readonly T[]) {
  return choices[(event.target as HTMLSelectElement).selectedIndex];
}

const deathChoices: DeathChoice[] = ['视角转移', '世界观内复活', '剧终结算'];
const deathChoice = ref<DeathChoice | null>(null);
const successorId = ref('');
const successors = computed(() => props.entities?.filter(e =>
  e.kind === 'npc' && e.status === 'active' && e.visibility !== 'secret') ?? []);
const protectedLead = computed(() => props.settings.protected_entity_ids.includes(props.ledger?.successor_entity_id ?? 'PLAYER'));
const editor = ref<'chapter' | 'directive' | 'outline' | 'obligation' | null>(null);
const chapterDraft = ref<ChapterEdit>({ tone: '', planned_scenes: 1 });
const outlineDraft = ref({ tone: '', core_question: '', desire: '', b_line: '', vulnerabilities: '' });
const actDraft = ref({ beat: DirectorBeatSchema.options[0], must: '', hard: '', avoid: '' });
const obligationPage = ref(0);
const target = ref<number | null>(null);
const label = ref('');
const minScene = ref(0);
const maxScene = ref(0);

function reset() {
  editor.value = null;
  obligationPage.value = 0;
  deathChoice.value = null;
  successorId.value = '';
  revealed.value.clear();
}
watch([() => props.chatId, () => props.revId, veiled], reset, { flush: 'sync' });
function act(action: DirectorLedgerAction) {
  if (props.busy) return;
  emit('ledger-action', action);
  editor.value = null;
  deathChoice.value = null;
}

const allObligations = computed(() => chapter.value?.contract.obligations ?? []);
const obligations = computed(() => allObligations.value.filter(o => o.dimension !== '命运' || canShowArc(o.target_id)));
// 隐藏的约定仍占用本章名额。
const full = computed(() => allObligations.value.filter(o => o.status === '顺延中').length >= 3);
const active = computed(() => obligations.value.filter(o => o.status === '顺延中'));
const listed = computed(() => {
  const ordered = [...active.value, ...obligations.value.filter(o => o.status !== '顺延中')];
  return ordered.slice(3 * obligationPage.value, 3 * (obligationPage.value + 1));
});
watch(() => obligations.value.length, () => { obligationPage.value = 0; });
const chapterClosed = computed(() => chapter.value?.progress === '已完结');
const targets = computed(() => {
  const l = props.ledger;
  if (!l) return [];
  const entries: Omit<NewObligation, 'window'>[] = [
    ...l.foreshadows.map(f => ({ dimension: '伏笔' as const, target_id: f.id, label: f.public_hook })),
    ...l.conflicts.map(c => ({ dimension: '冲突' as const, target_id: c.id, label: c.name })),
    ...arcs.value.map(a => ({ dimension: '命运' as const, target_id: a.entity_id, label: a.name })),
    ...l.dilemmas.map(d => ({ dimension: '两难' as const, target_id: d.id, label: d.name })),
  ];
  return entries.filter(t => !obligations.value.some(o => o.dimension === t.dimension && o.target_id === t.target_id));
});
function addObligation() {
  const entry = target.value == null ? null : targets.value[target.value];
  if (!entry || full.value || minScene.value > maxScene.value) return;
  act({ type: 'add-obligation', obligation: { ...entry, label: label.value.trim() || entry.label,
    window: { min_scene: minScene.value, max_scene: maxScene.value } } });
}

function edit(kind: NonNullable<typeof editor.value>) {
  editor.value = kind;
  const c = chapter.value, book = outline.value, d = directive.value;
  if (kind === 'chapter' && c) chapterDraft.value = { tone: c.tone, planned_scenes: c.planned_scenes };
  if (kind === 'obligation' && c && props.ledger) {
    label.value = '';
    target.value = null;
    minScene.value = props.ledger.scene_count + 1;
    maxScene.value = Math.max(minScene.value, c.start_scene + c.planned_scenes);
  }
  if (kind === 'outline' && book) {
    outlineDraft.value = { tone: book.tone, core_question: book.core_question, desire: book.desire,
      b_line: book.b_line, vulnerabilities: book.vulnerabilities.join('\n') };
  }
  if (kind === 'directive' && d) {
    actDraft.value = { beat: d.beat, must: d.must_happen?.content ?? '',
      hard: d.hard_requirements.join('\n'), avoid: d.avoid_list.join('\n') };
  }
}
function saveChapter() {
  const current = chapter.value;
  if (!current || editor.value !== 'chapter') return;
  const { tone, planned_scenes } = chapterDraft.value;
  const patch: Partial<ChapterEdit> = {};
  if (tone !== current.tone) patch.tone = tone;
  // 提交预计场数会重排约定的场次范围。
  if (planned_scenes !== current.planned_scenes) patch.planned_scenes = planned_scenes;
  if (Object.keys(patch).length) act({ type: 'edit-chapter', patch });
  else editor.value = null;
}
function lines(text: string) {
  return text.split('\n').map(line => line.trim()).filter(Boolean);
}
function saveDirective() {
  const { beat, must, hard, avoid } = actDraft.value;
  const previous = directive.value?.must_happen;
  act({ type: 'edit-directive', patch: {
    beat, hard_requirements: lines(hard), avoid_list: lines(avoid),
    must_happen: must.trim() ? { ...(previous ?? { timing: '将发生', offscreen: false }), content: must.trim() } : null,
  } });
}
const bookFields = { tone: '基调', core_question: '核心问题', desire: '主角心愿', b_line: '副线' };
const vulnerabilities = computed(() => lines(outlineDraft.value.vulnerabilities));
</script>

<template>
  <section v-if="!ledger" class="ew-card">
    <p class="ew-empty">这段故事还没有账本。排一轮戏后，再来看看吧。</p>
  </section>
  <div v-else class="ew-stack ledger">
    <section v-if="ledger.pending_death" class="ew-card ew-notice-card ew-stack">
      <h2 class="ew-slide-title">主角已离世，接下来呢？</h2>
      <p v-if="protectedLead" class="ew-note">主角受到保护，请按这个世界的规则寻找归来的机会。</p>
      <p v-else class="ew-note">可以把故事交给另一位角色，也可以按这个世界的规则寻找归来的机会。</p>
      <div class="ew-row">
        <button v-for="choice in deathChoices" :key="choice" type="button" class="ew-chip" :disabled="busy || (protectedLead && choice !== '世界观内复活')"
          :aria-pressed="deathChoice === choice" @click="deathChoice = choice">{{ choice }}</button>
      </div>
      <div v-if="deathChoice" class="ew-edit-box">
        <label v-if="deathChoice === '视角转移' && successors.length" class="ew-field">
          <span>由谁接过故事？</span>
          <select v-model="successorId" class="ew-select">
            <option value="">请选择接过视角的人</option>
            <option v-for="e in successors" :key="e.entity_id" :value="e.entity_id">{{ e.name }}</option>
          </select>
        </label>
        <p v-else-if="deathChoice === '视角转移'" class="ew-note">目前还没有可接过视角的角色。</p>
        <p class="ew-note">确定选择「{{ deathChoice }}」吗？{{ deathChoice === '剧终结算' ? '这会结束当前故事。' : '' }}</p>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-primary" :disabled="busy || (deathChoice === '视角转移' && !successorId)"
            @click="act({ type: 'resolve-death', choice: deathChoice, successorId: deathChoice === '视角转移' ? successorId : undefined })">
            确认选择
          </button>
          <button type="button" class="ew-btn" @click="deathChoice = null">再想想</button>
        </div>
      </div>
    </section>

    <section class="ew-card ew-stack">
      <div class="ew-row">
        <h2 class="ew-slide-title">本章契约</h2>
        <template v-if="chapter">
          <span class="ew-pill is-accent">第 {{ chapter.number }} 章 · {{ chapter.contract.wave }}</span>
          <span class="ew-spacer"></span>
          <button v-if="editor !== 'chapter'" type="button" class="ew-btn ew-btn-sm" :disabled="busy || chapterClosed" @click="edit('chapter')">调整本章</button>
        </template>
      </div>
      <p v-if="!chapter" class="ew-muted">还没开章。</p>
      <template v-else>
        <p class="ew-lead">{{ chapter.theme }}</p>
        <div class="ew-row">
          <span class="ew-pill">{{ chapter.weight }}</span><span class="ew-pill is-sky">{{ chapter.progress }}</span>
          <span class="ew-note">{{ chapter.tone }} · 预计 {{ chapter.planned_scenes }} 场</span>
          <span class="ew-note">中点{{ chapter.midpoint.passed ? '已过' : '未到' }}</span>
        </div>
        <form v-if="editor === 'chapter'" class="ew-edit-box" @submit.prevent="saveChapter">
          <div class="ew-fields">
            <label class="ew-field"><span>章调</span><input v-model.trim="chapterDraft.tone" class="ew-input" required></label>
            <label class="ew-field"><span>预计场数</span><input v-model.number="chapterDraft.planned_scenes" class="ew-input" type="number" min="1" required></label>
          </div>
          <div class="ew-row">
            <button type="submit" class="ew-btn ew-btn-primary" :disabled="busy">保存本章</button>
            <button type="button" class="ew-btn" @click="editor = null">取消</button>
          </div>
        </form>
        <div v-for="o in listed" :key="o.id" class="ew-row">
          <span class="ew-pill">{{ o.status }}</span>
          <span>{{ o.dimension }} · {{ o.label }}</span>
          <span class="ew-muted">第 {{ o.window.min_scene }}–{{ o.window.max_scene }} 场</span>
          <button v-if="o.status !== '已达成'" type="button" class="ew-btn ew-btn-sm"
            :disabled="busy || chapterClosed || (o.status === '已撤下' && full)"
            @click="act({ type: 'set-obligation', id: o.id, status: o.status === '已撤下' ? '顺延中' : '已撤下' })">
            {{ o.status === '已撤下' ? '恢复' : '撤下' }}
          </button>
        </div>
        <div v-if="obligations.length > 3" class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm" :disabled="!obligationPage" @click="obligationPage--">上一页</button>
          <span class="ew-muted">约定 {{ obligationPage + 1 }} / {{ Math.ceil(obligations.length / 3) }}</span>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="(obligationPage + 1) * 3 >= obligations.length" @click="obligationPage++">下一页</button>
        </div>
        <form v-if="editor === 'obligation'" class="ew-edit-box" @submit.prevent="addObligation">
          <label class="ew-field"><span>关联的故事线</span>
            <select v-model="target" class="ew-select" required>
              <option :value="null" disabled>请选择</option>
              <option v-for="(t, i) in targets" :key="i" :value="i">{{ t.dimension }} · {{ t.label }}</option>
            </select>
          </label>
          <label class="ew-field"><span>本章约定</span><input v-model="label" class="ew-input" placeholder="留空沿用故事线名称"></label>
          <div class="ew-fields">
            <label class="ew-field"><span>最早场次</span><input v-model.number="minScene" class="ew-input" type="number" min="0" required></label>
            <label class="ew-field"><span>最晚场次</span><input v-model.number="maxScene" class="ew-input" type="number" :min="minScene" required></label>
          </div>
          <div class="ew-row">
            <button type="submit" class="ew-btn ew-btn-primary" :disabled="busy || target == null">保存约定</button>
            <button type="button" class="ew-btn" @click="editor = null">取消</button>
          </div>
        </form>
        <div v-else class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || chapterClosed || full || !targets.length"
            @click="edit('obligation')">添加约定</button>
          <span class="ew-muted">{{ active.length }} / 3 {{ !targets.length && !full ? '· 暂无可选故事线' : '' }}</span>
        </div>
      </template>
    </section>

    <section class="ew-card ew-stack">
      <div class="ew-row">
        <h2 class="ew-slide-title">本幕指令</h2>
        <span v-if="directive" class="ew-pill is-accent">{{ directive.beat }}</span>
        <span v-if="settings.calm_mode" class="ew-pill">平静模式</span>
      </div>
      <p v-if="!directive" class="ew-muted">这一幕还没有指令。</p>
      <form v-else-if="editor === 'directive'" class="ew-edit-box" @submit.prevent="saveDirective">
        <label class="ew-field"><span>节拍</span>
          <select v-model="actDraft.beat" class="ew-select">
            <option v-for="beat in DirectorBeatSchema.options" :key="beat">{{ beat }}</option>
          </select>
        </label>
        <label class="ew-field"><span>本幕要发生的事</span><textarea v-model="actDraft.must" class="ew-textarea"></textarea></label>
        <label class="ew-field"><span>必须做到（每行一条）</span><textarea v-model="actDraft.hard" class="ew-textarea"></textarea></label>
        <label class="ew-field"><span>请避开（每行一条）</span><textarea v-model="actDraft.avoid" class="ew-textarea"></textarea></label>
        <div class="ew-row">
          <button type="submit" class="ew-btn ew-btn-primary" :disabled="busy || settings.calm_mode">保存本幕</button>
          <button type="button" class="ew-btn" @click="editor = null">取消</button>
        </div>
      </form>
      <template v-else>
        <p v-if="directive.must_happen" class="ew-prose">{{ directive.must_happen.timing }} · {{ directive.must_happen.content }}</p>
        <p v-if="directive.hard_requirements.length" class="ew-note">必须做到：{{ directive.hard_requirements.join('；') }}</p>
        <p v-if="directive.avoid_list.length" class="ew-note">请避开：{{ directive.avoid_list.join('；') }}</p>
        <div class="ew-row">
          <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || settings.calm_mode" @click="edit('directive')">编辑本幕</button>
          <button type="button" class="ew-btn ew-btn-sm" :disabled="busy || settings.calm_mode || directive.skipped"
            @click="act({ type: 'skip-directive' })">{{ directive.skipped ? '已跳过' : '跳过本幕' }}</button>
        </div>
      </template>
    </section>

    <section class="ew-card ew-stack">
      <div class="ew-row">
        <h2 class="ew-slide-title">书纲</h2>
        <span class="ew-spacer"></span>
        <button v-if="outline && editor !== 'outline'" type="button" class="ew-btn ew-btn-sm" :disabled="busy" @click="edit('outline')">编辑书纲</button>
      </div>
      <p v-if="!outline" class="ew-muted">故事的轮廓还在酝酿。</p>
      <template v-else>
        <form v-if="editor === 'outline'" class="ew-edit-box"
          @submit.prevent="act({ type: 'edit-outline', patch: { ...outlineDraft, vulnerabilities } })">
          <label v-for="(name, key) in bookFields" :key="key" class="ew-field">
            <span>{{ name }}</span><input v-model="outlineDraft[key]" class="ew-input">
          </label>
          <label class="ew-field"><span>软肋（每行一条，最多六条）</span><textarea v-model="outlineDraft.vulnerabilities" class="ew-textarea"></textarea></label>
          <div class="ew-row">
            <button type="submit" class="ew-btn ew-btn-primary" :disabled="busy || vulnerabilities.length > 6">保存书纲</button>
            <button type="button" class="ew-btn" @click="editor = null">取消</button>
          </div>
        </form>
        <div v-else class="ew-kv-list">
          <div v-for="(name, key) in bookFields" :key="key" class="ew-kv-row">
            <span class="ew-kv-k">{{ name }}</span><span class="ew-kv-v">{{ outline[key] || '未定' }}</span>
          </div>
          <div class="ew-kv-row"><span class="ew-kv-k">软肋</span><span class="ew-kv-v">{{ outline.vulnerabilities.join('、') || '未定' }}</span></div>
        </div>
        <div v-for="truth in outline.truths" :key="truth.id" class="ew-soft-box">
          <template v-if="truth.revealed">
            <span class="ew-pill is-ok">已揭晓</span>
            <p class="ew-prose">{{ truth.content }}</p>
            <Evidence v-if="truth.evidence.length" :record="truth.id" :sections="{ truth: truth.evidence }" />
          </template>
          <Spoiler v-else :item="'truth:' + truth.id" label="未揭晓的真相">
            <p class="ew-prose">{{ truth.content }}</p>
            <Evidence v-if="truth.evidence.length" :record="truth.id" :sections="{ truth: truth.evidence }" />
          </Spoiler>
        </div>
      </template>
    </section>

    <section class="ew-card ew-stack">
      <h2 class="ew-slide-title">伏笔台账</h2>
      <div class="ew-row">
        <span>已埋设 {{ stats.planted }}</span><span>已引爆 {{ stats.paid }}</span><span>已消亡 {{ stats.extinct }}</span>
        <span class="ew-pill is-ok">回收率 {{ stats.rate }}</span>
      </div>
      <article v-for="f in ledger.foreshadows" :key="f.id" class="ew-soft-box ew-stack">
        <div class="ew-row">
          <span class="ew-pill">{{ f.span }}线 · 第 {{ f.planted_chapter }} 章埋下</span>
          <span v-if="f.target_window" class="ew-pill">第 {{ f.target_window.min_chapter }}–{{ f.target_window.max_chapter }} 章兑现</span>
          <span v-else class="ew-pill">兑现时间未定</span>
          <span class="ew-spacer"></span>
          <select class="ew-select" aria-label="伏笔状态" :value="f.status" :disabled="busy"
            @change="act({ type: 'set-foreshadow', id: f.id, status: picked($event, foreshadowStatuses) })">
            <option v-for="status in foreshadowStatuses" :key="status">{{ status }}</option>
          </select>
        </div>
        <b>{{ f.public_hook }}</b>
        <Evidence :record="f.id" :sections="{ planting: f.planting_evidence, echo: f.echo_evidence, payoff: f.payoff_evidence }" />
        <Spoiler :item="'foreshadow:' + f.id" label="伏笔内情">
          <p class="ew-prose">{{ f.private_truth }}</p>
          <p v-if="f.payoff_conditions.length" class="ew-note">兑现条件：{{ f.payoff_conditions.join('；') }}</p>
          <p v-if="f.candidate_payoffs.length" class="ew-note">可能的落点：{{ f.candidate_payoffs.join('；') }}</p>
          <p v-if="f.misdirection" class="ew-note">障眼法：{{ f.misdirection }}</p>
        </Spoiler>
      </article>
    </section>

    <details class="ew-card">
      <summary>冲突 <span class="ew-pill">{{ ledger.conflicts.length }}</span></summary>
      <article v-for="c in ledger.conflicts" :key="c.id" class="ew-soft-box ew-stack">
        <div class="ew-row">
          <b>{{ c.name }}</b><span class="ew-pill">强度 {{ c.intensity }} / 10</span>
          <span class="ew-spacer"></span>
          <select class="ew-select" :value="c.stage" aria-label="冲突阶段" :disabled="busy"
            @change="act({ type: 'set-conflict', id: c.id, stage: picked($event, conflictStages) })">
            <option v-for="stage in conflictStages" :key="stage">{{ stage }}</option>
          </select>
        </div>
        <p class="ew-note">{{ c.opponent }} · {{ c.stakes }}</p>
        <Evidence v-if="c.stage_evidence.length" :record="c.id" :sections="{ conflict: c.stage_evidence }" />
        <Spoiler v-if="c.next_move" :item="'conflict:' + c.id" label="对手的下一步">{{ c.next_move }}</Spoiler>
      </article>
    </details>

    <details class="ew-card">
      <summary>角色弧线 <span class="ew-pill">{{ arcs.length }}</span></summary>
      <article v-for="a in arcs" :key="a.entity_id" class="ew-soft-box ew-stack">
        <div class="ew-row">
          <b>{{ a.name }}</b><span class="ew-spacer"></span>
          <select class="ew-select" :value="a.stage" aria-label="角色阶段" :disabled="busy"
            @change="act({ type: 'set-arc', entityId: a.entity_id, stage: picked($event, arcStages) })">
            <option v-for="stage in arcStages" :key="stage">{{ stage }}</option>
          </select>
        </div>
        <p class="ew-note">{{ a.flaw }}</p>
        <Evidence v-if="a.stage_evidence.length" :record="a.entity_id" :sections="{ arc: a.stage_evidence }" />
        <Spoiler v-if="a.next_catalyst" :item="'arc:' + a.entity_id" label="转变契机">{{ a.next_catalyst }}</Spoiler>
        <Spoiler v-if="a.betrayal_crack" :item="'betrayal:' + a.entity_id" label="关系隐情">
          <p class="ew-note">{{ a.betrayal_crack.stage }} · {{ a.betrayal_crack.trigger }}</p>
          <Evidence v-if="a.betrayal_crack.evidence.length" :record="a.entity_id" :sections="{ betrayal: a.betrayal_crack.evidence }" />
        </Spoiler>
      </article>
    </details>

    <details class="ew-card">
      <summary>两难困境 <span class="ew-pill">{{ ledger.dilemmas.length }}</span></summary>
      <article v-for="d in ledger.dilemmas" :key="d.id" class="ew-soft-box ew-stack">
        <div class="ew-row">
          <b>{{ d.name }}</b><span class="ew-spacer"></span>
          <select class="ew-select" :value="d.status" aria-label="困境状态" :disabled="busy"
            @change="act({ type: 'set-dilemma', id: d.id, status: picked($event, dilemmaStatuses) })">
            <option v-for="status in dilemmaStatuses" :key="status">{{ status }}</option>
          </select>
        </div>
        <p class="ew-note">{{ d.pressure_source }}</p>
        <p class="ew-prose">{{ d.option_a }}　或　{{ d.option_b }}</p>
        <p v-if="d.outcome" class="ew-note">结果：{{ d.outcome }}</p>
      </article>
    </details>

    <details v-if="ledger.deterrences.length" class="ew-card">
      <summary>威慑 <span class="ew-pill">{{ ledger.deterrences.length }}</span></summary>
      <article v-for="d in ledger.deterrences" :key="d.id" class="ew-soft-box ew-stack">
        <div class="ew-row">
          <b>{{ d.name }}</b><span class="ew-spacer"></span>
          <select class="ew-select" :value="d.status" aria-label="威慑状态" :disabled="busy"
            @change="act({ type: 'set-deterrence', id: d.id, status: picked($event, deterrenceStatuses) })">
            <option v-for="status in deterrenceStatuses" :key="status">{{ status }}</option>
          </select>
        </div>
        <p class="ew-note">{{ d.low_tier_scope }}</p>
        <Spoiler v-if="d.high_tier_exposure" :item="'deterrence:' + d.id" label="潜在风险">{{ d.high_tier_exposure }}</Spoiler>
      </article>
    </details>

    <section class="ew-card ew-stack">
      <div class="ew-row">
        <h2 class="ew-slide-title">终局 · 五步收官</h2>
        <span class="ew-pill">{{ ledger.finale_step }} / 5</span>
        <span v-if="ledger.ended" class="ew-pill is-ok">已剧终</span>
      </div>
      <div class="ew-bar"><i :style="{ width: ledger.finale_step * 20 + '%' }"></i></div>
      <div v-if="!ledger.pending_death" class="ew-row">
        <button v-if="ledger.finale_requested && !ledger.ended" type="button" class="ew-btn ew-btn-primary" :disabled="busy"
          @click="act({ type: 'end-story' })">确认剧终</button>
        <button v-if="ledger.ended || ledger.finale_requested || ledger.finale_step" type="button" class="ew-btn"
          :disabled="busy || ledger.death_choice === '剧终结算'" @click="act({ type: 'reopen-story' })">解除剧终</button>
        <button v-else type="button" class="ew-btn" :disabled="busy" @click="act({ type: 'request-finale' })">进入五步收官</button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.ledger { font-variant-numeric: tabular-nums; }
.ledger :deep(summary) { cursor: pointer; font-weight: 600; }
.ledger details[open] > summary { margin-bottom: 10px; }
#elsewhere-world-root .ledger article .ew-select { width: auto; }
#elsewhere-world-root .ledger .ew-stack > .ew-soft-box { margin-top: 0; }
</style>
