import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import type {
  AdminQuoteRequestListQuery,
  QuoteRequestContactEligibility,
  QuoteRequestContactRole,
  QuoteRequestContactStatus,
  QuoteRequestHistoryPartyChange,
  QuoteRequestPartyPayerKind,
  QuoteRequestSource,
  RfqStatus,
} from '@endora-commerce/contracts';

/**
 * A quote request status's name in the admin's language (issues #1434, #1476).
 *
 * The values are the persisted spellings — `Created from admin`, `Pending` —
 * which read as English words and were rendered as such in every language. The
 * keys are `core`'s, the bundle the list and the detail already read. Read with
 * `useTranslation('core')`.
 */
export const rfqStatusLabels = defineEnumLabels<RfqStatus>({
  'Created from admin': 'rfq.status.createdFromAdmin',
  Pending: 'rfq.status.pending',
  Canceled: 'rfq.status.canceled',
  Approved: 'rfq.status.approved',
  Completed: 'rfq.status.completed',
  Expired: 'rfq.status.expired',
  Superseded: 'rfq.status.superseded',
});

/**
 * `specs/192-quote-request-draft-share/` (FR-009) — the list's sharing filter,
 * the values `adminQuoteRequestListQuerySchema.sharing` takes. The keys are this
 * module's own bundle: read with `useTranslation('quote_requests')`.
 */
export const rfqSharingLabels = defineEnumLabels<NonNullable<AdminQuoteRequestListQuery['sharing']>>({
  unshared: 'list.sharing.unshared',
  shared: 'list.sharing.shared',
});

/**
 * Who made a quote request — the list's Origin column and filter, the values
 * `adminQuoteRequestListQuerySchema.source` takes. The keys are this module's own bundle: read
 * with `useTranslation('quote_requests')`.
 */
export const rfqSourceLabels = defineEnumLabels<QuoteRequestSource>({
  admin: 'list.source.admin',
  customer: 'list.source.customer',
});

/**
 * `specs/199-quote-request-parties/` — the *Change quote parties* dialog's note when the quote's
 * stored contact is not among the accounts it offers (FR-010, P7 = A): it names the current contact
 * and, in a sentence of its own, why it cannot stay (owner manual test 2026-12-04, item 4). Neutral,
 * and kept when the select is left blank; the error then only says a contact is required. Each
 * takes `{name}`: read with `label((key) => t(key, { name }), status)` on the `quote_requests` bundle.
 */
export const currentContactNeutralLabels = defineEnumLabels<QuoteRequestContactStatus>({
  left: 'parties.dialog.currentContactNeutral.left',
  inactive: 'parties.dialog.currentContactNeutral.inactive',
  blocked: 'parties.dialog.currentContactNeutral.blocked',
  active: 'parties.dialog.currentContactNeutral.active',
});

/**
 * `specs/199-quote-request-parties/` (checkpoint B CR-4) — the parties vocabularies, typed over
 * the contract unions. Keys are this module's bundle: read with `useTranslation('quote_requests')`.
 */

/** Why a listed contact may or may not receive the quote (contracts/admin-api.md §2). */
export const contactEligibilityLabels = defineEnumLabels<QuoteRequestContactEligibility>({
  eligible: 'parties.contact.eligibility.eligible',
  no_rollup: 'parties.contact.eligibility.no_rollup',
  inactive: 'parties.contact.eligibility.inactive',
  blocked: 'parties.contact.eligibility.blocked',
});

/**
 * Whose account a contact is: the branch's or its head office's. The detail card's badge and the
 * contact selects' option note (owner manual test 2026-12-04, item 1) say it in the same words.
 */
export const contactRoleLabels = defineEnumLabels<QuoteRequestContactRole>({
  branch: 'parties.contact.role.branch',
  head_office: 'parties.contact.role.head_office',
});

/** The quote contact's standing (FR-010). */
export const contactStatusLabels = defineEnumLabels<QuoteRequestContactStatus>({
  active: 'parties.contact.status.active',
  inactive: 'parties.contact.status.inactive',
  blocked: 'parties.contact.status.blocked',
  left: 'parties.contact.status.left',
});

/** The payer's kind: a linked payer, the head office, the branch itself, or a stored one no longer a candidate. */
export const payerKindLabels = defineEnumLabels<QuoteRequestPartyPayerKind>({
  linked: 'parties.payer.kind.linked',
  root: 'parties.payer.kind.root',
  self: 'parties.payer.kind.self',
  stored: 'parties.payer.kind.stored',
});

/** The party a History entry changed (T047). */
export const historyPartyLabels = defineEnumLabels<QuoteRequestHistoryPartyChange['party']>({
  contact: 'history.party.contact',
  branch: 'history.party.branch',
  payer: 'history.party.payer',
});
