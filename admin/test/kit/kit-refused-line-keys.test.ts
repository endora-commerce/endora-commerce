import { describe, expect, it } from 'vitest';
import { refusedLineKeys } from '@endora-commerce/admin-kit/lib';

/**
 * `specs/202-product-visibility-rules/` (FR-037, FR-041) — `refusedLineKeys` maps the `items.<i>`
 * indexes of a line refusal back to the keys of the lines the screen sent, in the order it sent them.
 */
describe('refusedLineKeys', () => {
  const sent = ['a', 'b', 'c'];
  it('maps indexes through the sent keys, in no particular order', () => {
    expect([...refusedLineKeys({ message: 'm', lineIndexes: [2, 0] }, sent)].sort()).toEqual(['a', 'c']);
  });
  it('an index past the end names nothing', () => {
    expect(refusedLineKeys({ message: 'm', lineIndexes: [3, 99] }, sent).size).toBe(0);
    expect(refusedLineKeys({ message: 'm', lineIndexes: [1, 3] }, sent)).toEqual(new Set(['b']));
  });
  it('duplicate lines have distinct keys, so only the named one is marked', () => {
    expect(refusedLineKeys({ message: 'm', lineIndexes: [1] }, ['dup-1', 'dup-2'])).toEqual(new Set(['dup-2']));
  });
  it('no sent lines names nothing', () => {
    expect(refusedLineKeys({ message: 'm', lineIndexes: [0] }, []).size).toBe(0);
  });
});
