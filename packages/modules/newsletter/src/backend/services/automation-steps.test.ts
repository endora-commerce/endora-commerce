import { describe, expect, it } from 'vitest';
import { positionAfterEdit, stepIdOf, withStepIds } from './automation-steps.js';

/** Issue #3169 — automation steps are told apart by id, so a waiting subscriber keeps their step after an edit. */

const steps = (ids: string): Array<Record<string, unknown>> => [...ids].map((id) => ({ id, type: 'wait', days: 1 }));

describe('positionAfterEdit', () => {
  it.each([
    ['the list is as it was', 'abc', 'abc', 2, 2],
    ['a step is added before the one waited for', 'abc', 'xabc', 2, 3],
    ['a step before it is removed', 'abc', 'bc', 2, 1],
    ['it is moved', 'abc', 'cab', 2, 0],
    ['the step waited for is removed, and the next took its place', 'abcd', 'abd', 2, 2],
    ['it is replaced by another', 'abcd', 'abxd', 2, 2],
    ['it and a step before it are removed', 'abcd', 'ad', 2, 1],
    ['it is removed and one is added in front', 'abcd', 'xabd', 2, 3],
    ['everything up to it is removed', 'abcd', 'xd', 2, 1],
    ['it was the last and is removed: the end of the list', 'abc', 'ab', 2, 2],
    ['a step is added for a run at the end of the list', 'ab', 'abx', 2, 2],
    ['a run that has not begun, its step replaced', 'ab', 'xb', 0, 0],
    ['a run that has not begun, a step added in front', 'ab', 'xab', 0, 1],
    ['the list is replaced as a whole', 'abc', 'xyz', 1, 1],
  ])('%s', (_what, before, after, position, expected) => {
    expect(positionAfterEdit(steps(before), steps(after), position)).toBe(expected);
  });
});

describe('withStepIds', () => {
  const stored = [
    { id: 'a', type: 'send', subject: 'A', content: { x: 1, y: 2 } },
    { id: 'b', type: 'wait', days: 3 },
    { id: 'c', type: 'send', subject: 'C', content: {} },
  ];
  const withoutIds = stored.map(({ id: _id, ...step }) => step);
  const ids = (submitted: Array<Record<string, unknown>>) => withStepIds(submitted, stored).map((step) => step['id']);
  const NEW = expect.stringMatching(/^[0-9a-f-]{36}$/);

  it('keeps the ids it is given, and gives a step without one a new one', () => {
    expect(ids([stored[2]!, { type: 'wait', days: 1 }, stored[0]!])).toEqual(['c', NEW, 'a']);
    expect(new Set(withStepIds(withoutIds).map((step) => step['id'])).size).toBe(3);
  });

  it.each([
    ['the same list, its keys in another order', [{ ...withoutIds[0], content: { y: 2, x: 1 } }, withoutIds[1], withoutIds[2]], ['a', 'b', 'c']],
    ['a step edited in place', [withoutIds[0], { type: 'wait', days: 5 }, withoutIds[2]], ['a', 'b', 'c']],
    ['a step added in front', [{ type: 'wait', days: 1 }, ...withoutIds], [NEW, 'a', 'b', 'c']],
    ['a step added at the end', [...withoutIds, { type: 'wait', days: 1 }], ['a', 'b', 'c', NEW]],
    ['the first step removed', withoutIds.slice(1), ['b', 'c']],
    ['a step in the middle removed', [withoutIds[0], withoutIds[2]], ['a', 'c']],
    ['the steps in another order (issue #3185)', [withoutIds[2], withoutIds[0], withoutIds[1]], ['c', 'a', 'b']],
    ['another order, and one of them edited', [withoutIds[2], { ...withoutIds[0], subject: 'A2' }, withoutIds[1]], ['c', 'a', 'b']],
    ['another order, and one added', [withoutIds[2], { type: 'wait', days: 1 }, withoutIds[1], withoutIds[0]], ['c', NEW, 'b', 'a']],
  ])('a client that sends no ids: %s', (_what, submitted, expected) => {
    expect(ids(submitted as Array<Record<string, unknown>>)).toEqual(expected);
  });
});

describe('stepIdOf (issue #3185)', () => {
  it('is the id of the step, and for a step stored without one always the same', () => {
    const step = { type: 'send' };
    expect(stepIdOf('x', { id: 'a', ...step }, 0)).toBe('a');
    const given = stepIdOf('x', step, 0);
    expect(given).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(stepIdOf('x', step, 0)).toBe(given);
    expect(new Set([given, stepIdOf('x', step, 1), stepIdOf('y', step, 0)]).size).toBe(3);
  });
});
