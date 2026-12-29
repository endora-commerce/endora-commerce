import { describe, expect, it } from 'vitest';
import { orgReachOf } from '../domain/visibility-rule.js';
import { auditedTexts, withinReach, withTaskTitles } from './history-service.js';

/**
 * The pure halves of a Project's history (FR-028, FR-036): which audited keys
 * hold a text whose tokens are resolved, what an Organization out of reach
 * leaves, and the stored task titles. The page, the cursor, the stored values
 * and the custom fields are the platform's `record-history.test.ts` and
 * `history-service.list.test.ts`.
 */
describe('project history helpers', () => {
  it('serves no Organization out of the reader’s reach, nor the record of a link that named one (T144 F4)', async () => {
    const A = '00000000-0000-4000-8000-00000000000a';
    const B = '00000000-0000-4000-8000-00000000000b';
    const R = '00000000-0000-4000-8000-0000000000r1'.replace('r1', 'c1');
    const reachA = await orgReachOf({ kind: 'allowed', organizationIds: [A] });
    expect(withinReach({ title: 'x', organizationIds: [A, B] }, reachA)).toEqual({ title: 'x', organizationIds: [A] });
    expect(withinReach({ organizationId: B }, reachA)).toEqual({ organizationId: null });
    expect(withinReach({ organizationId: A }, reachA)).toEqual({ organizationId: A });
    expect(withinReach({ linkId: R, recordKind: 'order', recordId: R, organizationId: B }, reachA)).toEqual({
      linkId: R,
      recordKind: 'order',
      recordId: null,
      organizationId: null,
    });
    const all = await orgReachOf({ kind: 'all' });
    const state = { organizationIds: [A, B] };
    expect(withinReach(state, all)).toBe(state);
    expect(withinReach(null, reachA)).toBeNull();
  });

  it('reads the description of a state as its text, and nothing else', () => {
    expect(auditedTexts({ description: 'See [[task:00000000-0000-4000-8000-000000000001]]', title: 'x' })).toEqual([
      'See [[task:00000000-0000-4000-8000-000000000001]]',
    ]);
    expect(auditedTexts({ descriptionLength: 3 })).toEqual([]);
    expect(auditedTexts(null)).toEqual([]);
  });

  it('puts the stored task titles back on the tasks, by position, as older entries carried them (#1226)', () => {
    const state = {
      stageId: 's1',
      tasks: [
        { descriptionLength: 0, responsibleRoleId: null, dueOffsetDays: 2, position: 1 },
        { descriptionLength: 3, responsibleRoleId: null, dueOffsetDays: 5, position: 2 },
      ],
      taskTitles: ['Order racking', 'Book crane'],
    };
    expect(withTaskTitles(state)).toEqual({
      stageId: 's1',
      tasks: [
        { title: 'Order racking', descriptionLength: 0, responsibleRoleId: null, dueOffsetDays: 2, position: 1 },
        { title: 'Book crane', descriptionLength: 3, responsibleRoleId: null, dueOffsetDays: 5, position: 2 },
      ],
    });
    // An older entry, and one with no stored titles, are served as they are.
    const older = { stageId: 's1', tasks: [{ title: 'Old', position: 1 }] };
    expect(withTaskTitles(older)).toBe(older);
    const untitled = { stageId: 's1', tasks: [{ position: 1 }] };
    expect(withTaskTitles(untitled)).toBe(untitled);
    expect(withTaskTitles(null)).toBeNull();
  });
});
