import { describe, expect, it } from 'vitest';
import { recordHistoryChanges } from '@endora-commerce/admin-kit/components';
import { SILENT_HISTORY_FIELDS, withoutCallerSource } from './history-fields.js';

/**
 * `specs/186-aggregate-ports/` R-21.7 — an `opportunityCommandPort` caller's
 * `source` code is recorded on every entry it writes; the Change history tab
 * shows it as nothing, except on the creation, where `source` is the
 * Opportunity's origin.
 */
describe('withoutCallerSource', () => {
  it('drops a caller’s source from an edit, leaving the rest', () => {
    expect(
      withoutCallerSource({
        action: 'crm.opportunity.update',
        before: { valueChangeId: 'a' },
        after: { valueChangeId: 'b', source: 'erp.sync' },
      }),
    ).toEqual({ action: 'crm.opportunity.update', before: { valueChangeId: 'a' }, after: { valueChangeId: 'b' } });
  });

  it('keeps the creation’s source, which is the origin', () => {
    const entry = { action: 'crm.opportunity.create', before: null, after: { number: 'OPP-1', source: 'manual' } };
    expect(withoutCallerSource(entry)).toBe(entry);
  });

  it('leaves a state without one, and a missing state, untouched', () => {
    expect(withoutCallerSource({ action: 'crm.opportunity.delete', before: { number: 'OPP-1' }, after: null })).toEqual({
      action: 'crm.opportunity.delete',
      before: { number: 'OPP-1' },
      after: null,
    });
  });

  // Issue #1989: `opportunityCommandPort.unlink(…, { source })` records `after: { source }`,
  // which this tab strips to `{}`; the admin route records `after: null`. One removal, one drawing.
  it('draws a link removed through the port as the same removal through the route', () => {
    const before = { linkId: 'l-1', documentKind: 'order', documentId: 'o-1', syncStatus: 'linked' };
    const changes = (after: unknown) =>
      recordHistoryChanges(
        withoutCallerSource({ action: 'crm.opportunity.link_remove', before, after }),
        SILENT_HISTORY_FIELDS,
      );
    expect(changes({ source: 'erp' })).toEqual(changes(null));
    expect(changes(null).every((change) => !('before' in change))).toBe(true);
  });
});
