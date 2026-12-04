import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';
import type {
  AdminQuoteRequestListQuery,
  QuoteRequestContactEligibility,
  QuoteRequestContactRole,
  QuoteRequestContactStatus,
  QuoteRequestHistoryPartyChange,
  QuoteRequestPartyPayerKind,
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
 * `specs/196-quote-request-parties/` — the *Change quote parties* dialog's note when the quote's stored
 * contact is not among the accounts it offers, by the contact's standing (FR-010): one who left
 * the tree, an inactive or blocked account, or an active one the scope does not offer (P7 = A).
 * Each sentence takes `{name}`: read with `label((key) => t(key, { name }), status)` on the
 * `quote_requests` bundle.
 */
export const currentContactNoteLabels = defineEnumLabels<QuoteRequestContactStatus>({
  left: 'parties.dialog.currentContact.left',
  inactive: 'parties.dialog.currentContact.inactive',
  blocked: 'parties.dialog.currentContact.blocked',
  active: 'parties.dialog.currentContact.notOffered',
});

/**
 * The same dialog's note on open, before the operator has touched the contact select (owner manual
 * test 2026-12-04, item 4): it names the current contact and its standing in sentences of their own,
 * neutral; {@link currentContactNoteLabels} says what to do once the select is left blank. Each
 * takes `{name}`.
 */
export const currentContactNeutralLabels = defineEnumLabels<QuoteRequestContactStatus>({
  left: 'parties.dialog.currentContactNeutral.left',
  inactive: 'parties.dialog.currentContactNeutral.inactive',
  blocked: 'parties.dialog.currentContactNeutral.blocked',
  active: 'parties.dialog.currentContactNeutral.active',
});

/**
 * `specs/196-quote-request-parties/` (checkpoint B CR-4) — the parties vocabularies, typed over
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
