import { describe, expect, it } from 'vitest';
import { recordHistoryChanges } from '@endora-commerce/admin-kit/components';

/**
 * Issue #1989 — a removal's after-state is `null` or carries only notes about
 * the write (`specs/conventions/audit-state.md` §8): a `reason`, a hook's
 * `extensions` — or, on an entry recorded before #2672 moved the caller's code
 * to its own column, a caller's `source`. An after-state with no field outside
 * `silent` is read as no after-state, so a removal draws "the fields it had"
 * whichever of the two it recorded — never every field as "value → none".
 */
describe('recordHistoryChanges — a removal whose after-state is not null (#1989)', () => {
  const removal = { before: { documentKind: 'order', syncStatus: 'linked' }, after: null };

  it('reads an empty after-state as no after-state', () => {
    expect(recordHistoryChanges({ before: removal.before, after: {} })).toEqual(recordHistoryChanges(removal));
  });

  it('reads an after-state holding only silent keys as no after-state', () => {
    const silent = new Set(['source']);
    expect(recordHistoryChanges({ before: removal.before, after: { source: 'erp' } }, silent)).toEqual(
      recordHistoryChanges(removal, silent),
    );
  });

  it('reads a before-state as recorded, so a status change still lists what arrived as "none → value"', () => {
    const silent = new Set(['status']);
    expect(recordHistoryChanges({ before: { status: 'new' }, after: { status: 'won', note: 'n' } }, silent)).toEqual([
      { field: 'note', before: null, after: 'n' },
    ]);
  });

  it('still compares two states that each carry a shown field', () => {
    expect(recordHistoryChanges({ before: { a: 1, source: 'x' }, after: { a: 2 } }, new Set(['source']))).toEqual([
      { field: 'a', before: 1, after: 2 },
    ]);
  });
});
