import { ApiError } from '@endora-commerce/admin-kit/lib';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type {
  AddressSnapshot,
  AdminQuoteRequestPartyCandidatesResponse,
  QuoteRequestContactEligibility,
  QuoteRequestParties,
  QuoteRequestPayerChangeable,
  RfqStatus,
} from '@endora-commerce/contracts';

/**
 * `specs/199-quote-request-parties/` — the admin screens' reading of the quote's three customer
 * roles: payer, branch and contact. Pure, so the rules the dialogs offer are testable without a
 * screen. **The server stays the judge**: what is offered here only spares the operator a choice
 * the route would refuse; every refusal it still answers is shown in its own words.
 */

export type PartyCandidates = AdminQuoteRequestPartyCandidatesResponse;
export type PartyContactOption = PartyCandidates['contacts'][number];
export type PartyPayerOption = PartyCandidates['candidates'][number];

/** One line of an address, as the screens print it: street, postcode and city, country. */
export function addressLine(address: AddressSnapshot | null | undefined): string | null {
  if (!address) return null;
  const city = [address.postalCode, address.city].filter((part) => part.trim() !== '').join(' ');
  const parts = [address.street, city, address.country].filter((part) => part.trim() !== '');
  return parts.length > 0 ? parts.join(', ') : null;
}

/** A contact's display name: the name, else the e-mail. */
export function contactName(contact: { name: string | null; email: string }): string {
  return contact.name !== null && contact.name.trim() !== '' ? contact.name : contact.email;
}

/**
 * Whether a listed contact may be chosen (contracts/admin-api.md §2): on a draft an `eligible` or a
 * `no_rollup` account (the share refuses the latter later, FR-004b); on a quote the customer already
 * sees only an `eligible` one. `inactive` and `blocked` are listed, disabled, so the operator sees
 * why a known person cannot be picked.
 */
export function contactChoosable(eligibility: QuoteRequestContactEligibility, shared: boolean): boolean {
  if (eligibility === 'eligible') return true;
  return eligibility === 'no_rollup' && !shared;
}

/**
 * Whether the stored contact is a live account of the branch itself (P7 = A, widened by D2): not a
 * head-office account, not one that left the tree, not a deleted or anonymised one.
 */
export function contactIsBranchMember(contact: Pick<QuoteRequestParties['contact'], 'role' | 'status'>): boolean {
  return contact.role === 'branch' && contact.status !== 'inactive' && contact.status !== 'left';
}

/** The statuses in which the parties may still change (contracts §3, R-06 rule 1). */
const OPEN_STATUSES: ReadonlySet<RfqStatus> = new Set<RfqStatus>(['Pending', 'Created from admin']);

/**
 * What the *Change parties* dialog offers for a quote — the contract §3 rules, read from the
 * detail reply:
 *
 * - `contact`: whether the contact may change; `branchOnly` — only to an eligible account of the
 *   branch (P7 = A: an `Approved` quote whose contact is not a branch member);
 * - `branch`: only on a draft the customer does not see yet;
 * - `payer`: `pick` — among the current candidates (an empty payer to fill, an open customer
 *   request before its first response, or a draft whose stored payer is no longer a candidate,
 *   FR-009 a, which the dialog learns from the candidates' `storedPayerIsCandidate`); `fixed` —
 *   shown, not changeable.
 *
 * `null` when nothing may change: the screen offers no *Change* at all (Hick).
 */
export interface PartiesChangeScope {
  contact: 'any' | 'branchOnly' | 'none';
  branch: boolean;
  payer: 'pick' | 'draftRepick' | 'fixed';
}

export function partiesChangeScope(input: {
  status: RfqStatus;
  sharedWithCustomer: boolean | undefined;
  parties: Pick<QuoteRequestParties, 'contact' | 'payerChangeable'>;
}): PartiesChangeScope | null {
  const { status, parties } = input;
  const unshared = input.sharedWithCustomer === false;
  const payerChangeable: QuoteRequestPayerChangeable = parties.payerChangeable ?? 'none';
  const open = OPEN_STATUSES.has(status);
  const payer: PartiesChangeScope['payer'] =
    payerChangeable === 'fill'
      ? 'pick'
      : payerChangeable === 'open'
        ? unshared
          ? 'draftRepick'
          : 'pick'
        : 'fixed';
  if (open) return { contact: 'any', branch: unshared, payer };
  if (status === 'Approved' && !contactIsBranchMember(parties.contact)) {
    return { contact: 'branchOnly', branch: false, payer: payer === 'pick' ? 'pick' : 'fixed' };
  }
  if (payer === 'pick') return { contact: 'none', branch: false, payer };
  return null;
}

/**
 * The contacts the dialog lists for a scope, branch accounts first, then the head office's
 * (contracts §2): in P7 mode only the branch's eligible accounts.
 */
export function contactOptionsFor(
  contacts: readonly PartyContactOption[],
  mode: PartiesChangeScope['contact'] | 'create',
): PartyContactOption[] {
  const ordered = [
    ...contacts.filter((c) => c.role === 'branch'),
    ...contacts.filter((c) => c.role === 'head_office'),
  ];
  if (mode === 'branchOnly') return ordered.filter((c) => c.role === 'branch' && c.eligibility === 'eligible');
  return ordered;
}

/** A refusal an `ApiError` carries, in the server's own words (already in the operator's language). */
export interface PartiesRefusal {
  /** The HTTP status the refusal came with. */
  status: number;
  code: string;
  /** The `details.code` token, when the route answered one (contracts §3). */
  token: string | null;
  message: string;
}

export function partiesRefusalOf(err: unknown): PartiesRefusal | null {
  if (!(err instanceof ApiError)) return null;
  const { code, message, details } = err.envelope.error as { code: string; message: string; details?: unknown };
  const token =
    typeof details === 'object' && details !== null && typeof (details as { code?: unknown }).code === 'string'
      ? (details as { code: string }).code
      : null;
  return { status: err.status, code, token, message };
}

/**
 * The refusals `PATCH /api/v1/admin/quote-requests/:id/parties` answers by contract
 * (contracts/admin-api.md §3), plus `NOT_FOUND`: their sentences are written for the operator and
 * may be shown as the server words them. Anything else — another code, or any 5xx — may carry
 * internal detail and is shown as the dialog's generic sentence, its detail logged (checkpoint B
 * S-should-2).
 */
const PARTIES_REFUSAL_CODES: ReadonlySet<string> = new Set<string>([
  ERROR_CODES.VERSION_CONFLICT,
  ERROR_CODES.RFQ_PARTY_CHANGE_NOT_ALLOWED,
  ERROR_CODES.RFQ_PAYER_NOT_CANDIDATE,
  ERROR_CODES.RFQ_SHARE_CUSTOMER_UNAVAILABLE,
  ERROR_CODES.RFQ_ASSIGNEE_NOT_ELIGIBLE,
  ERROR_CODES.NOT_FOUND,
]);

/** Whether a refusal of the *Change quote parties* route may be shown in the server's words. */
export function partiesRefusalShownVerbatim(refusal: PartiesRefusal): boolean {
  return refusal.status < 500 && PARTIES_REFUSAL_CODES.has(refusal.code);
}
