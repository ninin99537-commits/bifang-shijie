import { describe, expect, it } from 'vitest';
import { isTaggedWorldbookEntry, planWorldbookDiff } from '@/host/worldbook-diff';
import type { WorldbookEntrySpec } from '@/projection/worldbook';

const spec: WorldbookEntrySpec = {
  id: 'detail:boat', role: 'detail', comment: '船夫', content: '渡船已靠岸', constant: false, keys: ['船夫'],
};

describe('世界书差异计划', () => {
  it('同名手写条目不归扩展所有，宿主丢失 extra 后仍可识别标题标记与清理重复项', () => {
    const manual = Object.freeze({ name: spec.comment, content: spec.content });
    const created = planWorldbookDiff([manual], [spec]);
    expect(created).toMatchObject({ created: 1, changed: true, updated: 0, deleted: 0 });
    const managed = { ...created.nextEntries[1], extra: undefined };
    expect(isTaggedWorldbookEntry(manual)).toBe(false);
    expect(isTaggedWorldbookEntry(managed)).toBe(true);
    const plan = planWorldbookDiff([manual, managed, managed], [spec]);
    expect(plan).toMatchObject({ created: 0, updated: 0, deleted: 1, unchanged: 1 });
    expect(plan.nextEntries).toEqual([manual, managed]);
    expect(planWorldbookDiff(plan.nextEntries, []).nextEntries).toEqual([manual]);
  });

  it('按编号更新改名条目，保留宿主字段和原件，重复执行无变更', () => {
    const [original] = planWorldbookDiff([], [spec]).nextEntries;
    const saved = { ...original, uid: 41, extra: { ...original.extra as object, note: '保留' } };
    const before = structuredClone(saved);
    const changed = { ...spec, comment: '摆渡人', constant: true, content: '已启航' };
    const placement = { position: 'in_chat', role: 'assistant', depth: 3 } as const;
    const plan = planWorldbookDiff([saved], [changed], placement);
    expect(plan).toMatchObject({ updated: 1, created: 0, deleted: 0, nextEntries: [{
      uid: 41, content: changed.content, extra: { note: '保留', specId: spec.id },
      position: { type: 'at_depth', role: 'assistant', depth: 3, order: 900 },
      strategy: { type: 'constant', keys: [] },
      recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: null },
    }] });
    expect(saved).toEqual(before);
    expect(planWorldbookDiff(plan.nextEntries, [changed], placement)).toMatchObject({ changed: false, unchanged: 1 });
    expect(planWorldbookDiff(plan.nextEntries, [changed], { ...placement, position: 'before_char' })
      .nextEntries[0].position).toEqual({ type: 'before_character_definition', order: 900 });
  });
});
