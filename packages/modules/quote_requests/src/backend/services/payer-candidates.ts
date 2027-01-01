import type { LinkedPayer, QuoteRequestPayerKind, RelatedPayerAddressScopeKind } from '@endora-commerce/contracts';

/**
 * Who may pay for a quote — `specs/199-quote-request-parties/` research R-02,
 * contracts/payer-candidates.md §2. **The one place that decides it**, for the
 * candidates endpoint, every create path, the share, the first response,
 * `change_parties` and the one-time fill.
 */

/** One Organization that may pay for a quote, and why. */
export interface PayerCandidate {
  readonly organizationId: string;
  readonly kind: QuoteRequestPayerKind;
  /** A linked payer's billing addresses the link allows (contracts/payer-candidates.md §2). */
  readonly billingAddressIds?: readonly string[];
  /** A linked payer's address scope: `one` with one id names the address printed on the quote (FR-006). */
  readonly addressScope?: RelatedPayerAddressScopeKind;
}

export interface PayerCandidatesInput {
  /** The quote's branch: the Organization that buys. */
  readonly branchId: string;
  /** The branch's usable payer links, oldest first; `[]` when `related_payers` is absent (FR-014). */
  readonly linked: readonly LinkedPayer[];
}

export interface PayerCandidates {
  readonly candidates: PayerCandidate[];
  /** The payer a new quote takes; `null` with several links — somebody picks (R3-R1, R3-2). */
  readonly preset: string | null;
}

/**
 * The candidates in order — each linked payer, then the branch itself — each
 * Organization once, with the first kind it got. A head office pays for a
 * branch only through a payer link, as on any order (issue #3309); until then
 * the root of the tree was a candidate without one.
 *
 * Preset: one linked payer → that payer; several → `null`; none → the branch.
 * Payers are counted, not links: two links to one payer are one.
 */
export function payerCandidates(input: PayerCandidatesInput): PayerCandidates {
  const candidates: PayerCandidate[] = [];
  const seen = new Set<string>();
  const add = (candidate: PayerCandidate): void => {
    if (seen.has(candidate.organizationId)) return;
    seen.add(candidate.organizationId);
    candidates.push(candidate);
  };
  for (const link of input.linked) {
    add({
      organizationId: link.payerOrganizationId,
      kind: 'linked',
      billingAddressIds: link.billingAddressIds,
      addressScope: link.addressScope,
    });
  }
  add({ organizationId: input.branchId, kind: 'self' });

  // Counted once deduplicated: two links to one payer are one payer (follow-up to #2291).
  const linkedPayers = [...new Set(input.linked.map((link) => link.payerOrganizationId))];
  const preset = linkedPayers.length === 1 ? linkedPayers[0]! : linkedPayers.length > 1 ? null : input.branchId;
  return { candidates, preset };
}
