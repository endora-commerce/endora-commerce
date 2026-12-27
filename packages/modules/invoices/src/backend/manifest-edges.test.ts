import { describe, expect, it } from 'vitest';
import { manifest } from '../manifest.js';

/**
 * Feature 134, T065 (`research.md` D12) — `invoices` declares no edge onto a
 * connector.
 *
 * The attachment download used to resolve a port a connector owned, so this
 * manifest carried a `refuses-without` row naming that connector. The seam is
 * `invoices`' own now: a connector registers its fetch provider into it, and
 * the connector's manifest carries the edge. An edge from here to a connector
 * would put the dependency back the wrong way round.
 */
describe('invoices manifest', () => {
  it('names the invoice ledger, payments and returns among its non-binding edges', () => {
    // `payments` (issue #417): an invoice records as paid what was captured.
    // `returns` (issue #428): and deducts what a settled return refunded outside it;
    // (issue #2754) and issues the corrections a complaint waits for after a VAT invoice;
    // (issue #2903) and a VAT invoice waits for a return being settled.
    expect((manifest.nonBindingDependencies ?? []).map((edge) => edge.moduleId)).toEqual([
      'invoice_ledger',
      'payments',
      'returns',
      'returns',
      'returns',
      // Issue #3387 — and sends its e-mail also to the payer's people.
      'related_payers',
    ]);
    expect(
      (manifest.nonBindingDependencies ?? []).filter((edge) => edge.moduleId === 'returns').map((edge) => [edge.name, edge.kind]),
    ).toEqual([
      ['returnRefundReadPort', 'degrades-without'],
      ['returnCaseCommandPort', 'degrades-without'],
      ['unfinishedSettlementReadPort', 'degrades-without'],
    ]);
  });
});
