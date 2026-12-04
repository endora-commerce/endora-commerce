import { ERROR_CODES, type QuoteRequestPayerChangeable, type QuoteRequestStatus } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { customerUnavailableError } from './operator-quote-sharing.js';
import type { RecipientEligibility } from './recipient-eligibility.js';

/**
 * What `quote_request.change_parties` may write — `specs/199-quote-request-parties/`
 * data-model I-2 – I-6, research R-03 (the payer regimes) and R-06 (the rules,
 * in order). Pure: the Command reads the facts and asks here, so the rules
 * have one home and a test without a database.
 */

/** The parts of a quote request the rules read. */
export interface PartyRow {
  readonly status: QuoteRequestStatus;
  readonly sharedWithCustomer: boolean;
  /** The branch. */
  readonly organizationId: string;
  /** The contact. */
  readonly customerAccountId: string;
  readonly payerOrganizationId: string | null;
  readonly payerFixedAt: Date | null;
}

/** A `change_parties` body (`adminChangeQuoteRequestPartiesSchema`). */
export interface PartyChange {
  readonly organizationId?: string | undefined;
  readonly payerOrganizationId?: string | undefined;
  readonly customerAccountId?: string | undefined;
}

/** What the Command read for the quote as it would be after the change. */
export interface PartyChangeFacts {
  /** The payer candidates of the branch after the change (`payerCandidates`), as ids. */
  readonly candidates: readonly string[];
  /** Whether the branch after the change is assigned to the quote's channel (I-6). */
  readonly branchOnChannel: boolean;
  /** `recipientEligibility` of the contact after the change, against the branch after the change. */
  readonly contactEligibility: RecipientEligibility;
  /** Whether the stored contact is an account of the quote's branch itself (P7 = A). */
  readonly storedContactInBranch: boolean;
  /** Whether the contact after the change is an account of the branch after the change (P7 = A). */
  readonly contactInBranch: boolean;
}

/**
 * The payer regime (research R-03): `to_be_picked` while the payer is empty,
 * whatever else the row says; `fixed` once frozen; `open` before.
 */
export type PayerRegime = 'open' | 'fixed' | 'to_be_picked';

export function payerRegime(row: Pick<PartyRow, 'payerOrganizationId' | 'payerFixedAt'>): PayerRegime {
  if (row.payerOrganizationId === null) return 'to_be_picked';
  return row.payerFixedAt === null ? 'open' : 'fixed';
}

/** The statuses in which a party other than an empty payer may change (R-06 rule 1, hole 3). */
const PARTY_CHANGE_STATUSES: ReadonlySet<QuoteRequestStatus> = new Set(['Pending', 'Created from admin']);

/**
 * What the admin detail says about the payer now (T034, data-model §4, `payerChangeable`):
 * `fill` while it is empty (I-3, any status); `open` while it is not fixed and the status still
 * lets the parties change; else `none`. {@link partyChangeRefusal} judges a concrete change.
 */
export function payerChangeable(
  row: Pick<PartyRow, 'status' | 'payerOrganizationId' | 'payerFixedAt'>,
): QuoteRequestPayerChangeable {
  const regime = payerRegime(row);
  if (regime === 'to_be_picked') return 'fill';
  return regime === 'open' && PARTY_CHANGE_STATUSES.has(row.status) ? 'open' : 'none';
}

interface EffectiveChange {
  readonly branch: boolean;
  readonly payer: boolean;
  readonly contact: boolean;
  /** The write fills an empty payer and changes nothing else (FR-013, data-model §2). */
  readonly fillOnly: boolean;
}

/** The body less what it names that is already stored. */
function effectiveChange(row: PartyRow, change: PartyChange): EffectiveChange {
  const branch = change.organizationId !== undefined && change.organizationId !== row.organizationId;
  const payer = change.payerOrganizationId !== undefined && change.payerOrganizationId !== row.payerOrganizationId;
  const contact = change.customerAccountId !== undefined && change.customerAccountId !== row.customerAccountId;
  return { branch, payer, contact, fillOnly: payer && row.payerOrganizationId === null && !branch && !contact };
}

function notAllowed(token: 'status' | 'shared' | 'payer_fixed' | 'channel', message: string): HttpError {
  return new HttpError(409, ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED, message, { code: token });
}

function notCandidate(
  token: 'not_candidate' | 'different_customer' | 'stored_payer_valid',
  message: string,
): HttpError {
  return new HttpError(422, ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE, message, { code: token });
}

/**
 * Owner decision P7 = A (2026-12-02; contracts/admin-api.md §3): on an `Approved` quote whose
 * contact is a head-office account outside the branch, the contact alone may move to an eligible
 * account of the branch, so the operator can prepare the basket under FR-009b fallback B. Payer
 * and branch stay; every other change after the customer's decision stays refused.
 */
function headOfficeContactHandOver(row: PartyRow, effective: EffectiveChange, facts: PartyChangeFacts): boolean {
  return (
    row.status === 'Approved' &&
    effective.contact &&
    !effective.branch &&
    !effective.payer &&
    !facts.storedContactInBranch &&
    facts.contactInBranch &&
    facts.contactEligibility === 'eligible'
  );
}

/**
 * The refusal for a `change_parties` body, or `null` when it may be written.
 * In order (research R-06):
 *
 * 1. **Status** — only `Pending` and `Created from admin`; a write that only
 *    fills an empty payer is allowed in any status (FR-013), and an `Approved`
 *    quote's head-office contact may hand over to a branch member (P7 = A).
 * 2. **Branch** — only while unshared (I-6), onto a branch assigned to the
 *    quote's channel, whose candidates include the stored payer (FR-009).
 * 3. **Payer** — an empty payer takes any current candidate, once (I-3); a
 *    fixed one never changes (I-2); an unshared draft re-picks only once the
 *    stored payer is no longer a candidate (FR-009 a); an open shared request
 *    takes any current candidate (FR-011).
 * 4. **Contact** — the contact after the change, judged against the branch
 *    after it, whenever either changes (R3-R3): on a draft any FR-004 account,
 *    a head office without roll-up too (the share refuses it later, FR-004b);
 *    on a shared quote only an eligible one (FR-009a).
 *
 * A body naming only what is stored refuses nothing; the Command writes
 * nothing for it ({@link partyChangeEvent} answers `null`).
 */
export function partyChangeRefusal(row: PartyRow, change: PartyChange, facts: PartyChangeFacts): HttpError | null {
  const effective = effectiveChange(row, change);
  if (!effective.branch && !effective.payer && !effective.contact) return null;

  if (!effective.fillOnly && !PARTY_CHANGE_STATUSES.has(row.status) && !headOfficeContactHandOver(row, effective, facts)) {
    return notAllowed('status', 'Quote Request parties cannot change in its current state.');
  }

  if (effective.branch) {
    if (row.sharedWithCustomer) {
      return notAllowed('shared', 'Quote Request branch cannot change once the quote is shared.');
    }
    if (!facts.branchOnChannel) {
      return notAllowed('channel', "The new branch is not assigned to the quote request's sales channel.");
    }
    if (row.payerOrganizationId !== null && !facts.candidates.includes(row.payerOrganizationId)) {
      return notCandidate('different_customer', 'A different customer needs a new quote request.');
    }
  }

  if (effective.payer) {
    const payer = change.payerOrganizationId!;
    const regime = payerRegime(row);
    if (regime === 'fixed') {
      return notAllowed('payer_fixed', 'Quote Request payer is fixed and cannot change.');
    }
    if (!facts.candidates.includes(payer)) {
      return notCandidate('not_candidate', 'The payer is not among the current payer candidates.');
    }
    if (regime === 'open' && !row.sharedWithCustomer && facts.candidates.includes(row.payerOrganizationId!)) {
      return notCandidate('stored_payer_valid', 'A different customer needs a new quote request.');
    }
  }

  if (effective.branch || effective.contact) {
    const eligibility = facts.contactEligibility;
    if (eligibility !== 'eligible' && (row.sharedWithCustomer || eligibility !== 'no_rollup')) {
      return customerUnavailableError(eligibility);
    }
  }

  return null;
}

/**
 * The history event a `change_parties` write records (data-model §2):
 * `parties-filled` for a write that only fills an empty payer,
 * `parties-changed` for any other change, `null` for a body that changes
 * nothing.
 */
export function partyChangeEvent(row: PartyRow, change: PartyChange): 'parties-changed' | 'parties-filled' | null {
  const effective = effectiveChange(row, change);
  if (effective.fillOnly) return 'parties-filled';
  return effective.branch || effective.payer || effective.contact ? 'parties-changed' : null;
}

/**
 * The payer a new quote stores (research R-07; FR-001, FR-012, FR-016): the one named, which
 * must be a current candidate, else the preset. With several payer links there is no preset:
 * the operator's route refuses (`RFQ_PAYER_REQUIRED`), while the customer's paths and the
 * command port (`allowEmpty`) store no payer, which somebody picks before the share or the
 * first response.
 */
export function createPayer(
  named: string | undefined,
  resolved: { readonly candidates: readonly { readonly organizationId: string }[]; readonly preset: string | null },
  options: { readonly allowEmpty: boolean },
): { readonly payerOrganizationId: string | null } | { readonly refusal: HttpError } {
  if (named !== undefined) {
    if (!resolved.candidates.some((candidate) => candidate.organizationId === named)) {
      return { refusal: notCandidate('not_candidate', 'The payer is not among the current payer candidates.') };
    }
    return { payerOrganizationId: named };
  }
  if (resolved.preset === null && !options.allowEmpty) return { refusal: payerRequired() };
  return { payerOrganizationId: resolved.preset };
}

function payerRequired(): HttpError {
  return new HttpError(422, ERROR_CODES.RFQ_PAYER_REQUIRED, 'Quote Request has no payer yet: pick one first.');
}

/**
 * The payer check that freezes the payer (research R-03; FR-011, FR-012): at the share, and at
 * the operator's first response to a shared request whose payer is not fixed yet
 * ({@link payerFreezes}). An empty payer → `422 RFQ_PAYER_REQUIRED`; a payer no longer among
 * the branch's candidates → `422 RFQ_PAYER_NOT_CANDIDATE` token `stale`; `null` = the payer may
 * be frozen. A fixed payer is never checked again (R3-R4).
 */
export function payerFreezeRefusal(payerOrganizationId: string | null, candidates: readonly string[]): HttpError | null {
  if (payerOrganizationId === null) return payerRequired();
  if (!candidates.includes(payerOrganizationId)) {
    return new HttpError(
      422,
      ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE,
      "The quote request's payer is no longer among the branch's payer candidates.",
      { code: 'stale' },
    );
  }
  return null;
}

/**
 * Whether an operator's `modify` or `approve` is the first response that checks and freezes the
 * payer (T025, R3-R4): the quote is shared and its payer not fixed yet. An unshared draft is
 * neither checked nor frozen (the share does it); a fixed payer is never checked again.
 */
export function payerFreezes(row: { readonly sharedWithCustomer: boolean; readonly payerFixedAt?: Date | null }): boolean {
  return row.sharedWithCustomer && (row.payerFixedAt ?? null) === null;
}
