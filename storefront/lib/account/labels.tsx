import type { ReactNode } from 'react';
import { MESSAGES, type MessageKey } from '../i18n/messages';
import { renderRich } from '../i18n/rich';

/**
 * Small catalogue helpers for the account area (issue #85): labels for API codes, and sentences whose placeholder is markup. Pure — safe
 * in a server and a client component alike.
 */

type Translate = (key: MessageKey) => string;

/**
 * The label of an API code (`account.paymentStatus.paid`), or the code itself
 * when the catalogue has no label for it — a value the API added later reads as
 * its code, never as a catalogue key.
 */
export function codeLabel(t: Translate, prefix: string, code: string): string {
  const key = `${prefix}.${code}`;
  return Object.prototype.hasOwnProperty.call(MESSAGES['en-US'], key) ? t(key as MessageKey) : code;
}

/**
 * A catalogue sentence whose `{name}` placeholders are markup — a bold order
 * number, a link — rather than strings (`format` covers those). The sentence
 * stays whole in the catalogue, so each language places the markup where its
 * own word order puts it. A placeholder with no value is left as written.
 *
 * Since spec 206 this is the value half of `renderRich` (`lib/i18n/rich.tsx`),
 * which also renders a message's own `<b>`, `<i>` and `<link>` tags as
 * elements; a sentence with none renders exactly as it did. For a key whose
 * text an operator may format, prefer `t.rich(key, { values, links })`.
 */
export function richText(template: string, values: Readonly<Record<string, ReactNode>>): ReactNode {
  return renderRich(template, { values });
}

/** The catalogue key of a quote request's status badge (`RfqStatus` is the API's own wording). */
const QUOTE_REQUEST_STATUS_KEYS: Readonly<Record<string, MessageKey>> = {
  Pending: 'account.quoteRequestStatus.pending',
  'Created from admin': 'account.quoteRequestStatus.createdFromAdmin',
  Approved: 'account.quoteRequestStatus.approved',
  Completed: 'account.quoteRequestStatus.completed',
  Canceled: 'account.quoteRequestStatus.canceled',
  Expired: 'account.quoteRequestStatus.expired',
  // `specs/219-quote-base-document/` (FR-050) — replaced by a newer quote.
  Superseded: 'account.quoteRequestStatus.superseded',
};

/** A quote request status in the page's language, or the status itself for one this catalogue does not know. */
export function quoteRequestStatusLabel(t: Translate, status: string): string {
  const key = QUOTE_REQUEST_STATUS_KEYS[status];
  return key ? t(key) : status;
}

/** The catalogue key of a quote-request history event (`eventType` as the API writes it). */
const QUOTE_REQUEST_EVENT_KEYS: Readonly<Record<string, MessageKey>> = {
  created: 'account.quoteRequest.event.created',
  submitted: 'account.quoteRequest.event.submitted',
  modified: 'account.quoteRequest.event.modified',
  approved: 'account.quoteRequest.event.approved',
  canceled: 'account.quoteRequest.event.canceled',
  expired: 'account.quoteRequest.event.expired',
  completed: 'account.quoteRequest.event.completed',
  'customer-accepted-revision': 'account.quoteRequest.event.customerAcceptedRevision',
  'customer-rejected-revision': 'account.quoteRequest.event.customerRejectedRevision',
  're-submitted': 'account.quoteRequest.event.resubmitted',
  'note-added': 'account.quoteRequest.event.noteAdded',
  // `specs/192-quote-request-draft-share/` (FR-012) — where a quote an operator
  // prepared starts on the customer's side.
  shared: 'account.quoteRequest.event.shared',
  // `specs/199-quote-request-parties/` (hole 5) — the customer sees only a contact change,
  // without names; a payer fill never reaches them.
  'parties-changed': 'account.quoteRequest.event.partiesChanged',
  // `specs/219-quote-base-document/` (customer-api.md §2) — a newer quote was made from this one
  // (projected at read time), and this one was closed by its share.
  'derived-quote-created': 'account.quoteRequest.event.derivedQuoteCreated',
  superseded: 'account.quoteRequest.event.superseded',
  // Issue #3558 — the seller set the variant of a line that had none.
  'variant-completed': 'account.quoteRequest.event.variantCompleted',
};

/** A quote-request history event in the page's language, or its type for one this catalogue does not know. */
export function quoteRequestEventLabel(t: Translate, eventType: string): string {
  const key = QUOTE_REQUEST_EVENT_KEYS[eventType];
  return key ? t(key) : eventType;
}

/**
 * The catalogue key of a quote-request history actor's role — issue #2000. The
 * API carries the role the platform **recorded** with the event, in English
 * (`actorRoleLabel`); these are the ones the platform itself writes, and the
 * admin's history labels the same set. Any other value is the name an operator
 * gave a role, which is their own wording.
 */
const QUOTE_REQUEST_ACTOR_ROLE_KEYS: Readonly<Record<string, MessageKey>> = {
  'Platform administrator': 'account.quoteRequest.role.platformAdministrator',
  'Sales representative': 'account.quoteRequest.role.salesRepresentative',
  Customer: 'account.quoteRequest.role.customer',
  System: 'account.quoteRequest.role.system',
  Administrator: 'account.quoteRequest.role.administrator',
};

/** A quote-request history actor's recorded role in the page's language, or the role as recorded for an operator-named one. */
export function quoteRequestActorRoleLabel(t: Translate, recorded: string): string {
  const key = QUOTE_REQUEST_ACTOR_ROLE_KEYS[recorded];
  return key ? t(key) : recorded;
}
