import { z } from 'zod';

/**
 * The `email` module's published contract (D-59, issue #114; extended by
 * feature 075's Phase P).
 *
 * `email` owns no route, no entity and no worker: it is two registrations —
 * the platform's outbound transport, and the durable record of what became of
 * each message that left through it.
 *
 * The delivery recorder lives here rather than in the module because a second
 * module reads it: `transactional_emails` decides `suppressed` above the
 * transport and records that decision itself, so the shape is a boundary and
 * not an internal. Feature 075 FR-001 — a type-only reach into another
 * module's `services/` is still a reach.
 *
 * `EmailMailerPort` joins it for the same reason at a larger scale:
 * thirty-two import sites across eight modules named `Mailer` /
 * `MailerSendInput` at `email/services/mailer.ts`, which makes it the single
 * largest contract in the sweep and the one with the smallest surface — two
 * shapes and one method.
 */

/**
 * What became of one outbound message.
 *
 * `logged` is the console driver's answer (issue #186): no mail server is
 * configured, so the message was written to the process log and reached nobody.
 * It is its own value because it is none of the other three — nothing was
 * handed to a mail server, nothing was refused, and nothing broke.
 */
export const emailDeliveryStatusSchema = z.enum(['sent', 'logged', 'suppressed', 'failed']);
export type EmailDeliveryStatus = z.infer<typeof emailDeliveryStatusSchema>;

/**
 * Why a recorded message did not go out; absent for a delivered one.
 *
 * The split down the middle is the load-bearing part: the first two are the
 * platform deliberately not sending, the last three are a message that was
 * meant to go out and did not. An operator reading the record has to be able to
 * tell a configuration from an outage, and since feature 074 shipped per-e-mail
 * deactivation, "not sent" stopped being the same as "broken".
 */
export const emailDeliveryReasonSchema = z.enum([
  /** Suppressed: the operator switched this e-mail off. */
  'deactivated',
  /** Suppressed: the transport had already accepted this message id. */
  'duplicate_message_id',
  /** Failed: the transport raised. */
  'transport_error',
  /** Failed: no transport is wired in this composition. */
  'no_transport',
  /** Failed: no template exists for this code. */
  'no_definition',
]);
export type EmailDeliveryReason = z.infer<typeof emailDeliveryReasonSchema>;

export interface EmailDeliveryRecordInput {
  messageId: string;
  recipient: string;
  kind: string;
  status: EmailDeliveryStatus;
  reason?: EmailDeliveryReason;
  detail?: string;
  subject?: string;
  salesChannelId?: string | null;
  documentType?: string;
  documentId?: string;
  context?: Record<string, unknown>;
}

/**
 * Container name: `emailDeliveryRecorder`. Owner: `email`.
 *
 * **Never throws.** That is the contract, not an implementation detail: every
 * caller reaches this after a message has already been handed to a transport or
 * already been suppressed, so a failure here can only lose the record — it must
 * never be able to lose, or appear to lose, the send. A caller therefore needs
 * no `catch`, which is also what keeps a bare one from growing around a port.
 *
 * Answers the row id, or `null` when the row could not be written.
 *
 * **Owner off:** there is no such state, and that is why the name is an
 * ordinary `ctx.di.register` rather than a `providePort` — `email` declares
 * `activation.nonDeactivatable` (074, C3), so a gate over this registration
 * could never close, and the never-throws promise above would be the first
 * thing it broke. Publication and gating are separate questions;
 * `paymentOrderStatusRegistry` is the other name published over a plain
 * registration for the same kind of reason.
 */
export interface EmailDeliveryRecorder {
  record(input: EmailDeliveryRecordInput): Promise<string | null>;
}

/**
 * The value an anonymised delivery record's `recipient` holds (issue #928).
 * The column is not nullable, and `.invalid` is reserved (RFC 2606), so the
 * marker can never be an address anything is delivered to.
 */
export const ANONYMIZED_EMAIL_RECIPIENT = 'erased@anonymized.invalid';

/**
 * Container name: `emailDeliveryAnonymizationPort`. Owner: `email`.
 *
 * `email`'s step in the customer-account anonymisation sweep (issue #928),
 * which `customers` runs before it writes the account's `anonymizedAt`. Every
 * delivery record addressed to `recipient` (compared case-insensitively) loses
 * what it holds about the person: `recipient` becomes
 * {@link ANONYMIZED_EMAIL_RECIPIENT}, and `subject`, `context` (the sender's
 * `meta` envelope, which can carry a rejection reason) and `detail` (the
 * transport's error text, which commonly quotes the address) become `null`.
 * The message id, the kind, the status and reason, the channel, the document
 * reference and the time stay: they are what "did this leave the building"
 * is answered with.
 *
 * Each record it changed gets one `email_delivery.anonymized` audit entry,
 * with a null actor and no payload. No event is published.
 *
 * Answers how many records it changed. Idempotent: a changed record no longer
 * carries the address, so a repeat call finds nothing, writes nothing and
 * records nothing. Run under the system scope the sweep's tick enters.
 *
 * **Owner off:** there is no such state. `email` declares
 * `activation.nonDeactivatable`, which is why this name is an ordinary
 * `ctx.di.register`, like {@link EmailDeliveryRecorder}'s.
 */
export interface EmailDeliveryAnonymizationPort {
  anonymizeForRecipient(recipient: string): Promise<number>;
}

/**
 * Container name: `emailDeliveryErasurePort`. Owner: `email`.
 *
 * Issue #3915 — what a module's erasure pass asks of `email`: forget an address
 * that an anonymised customer gave the module besides their account's own, for
 * example in a withdrawal statement. Cleared, as
 * {@link EmailDeliveryAnonymizationPort} clears them, are the records of mail to
 * that address that was about one of the caller's records named in `about`, or
 * names the account itself. Other mail to the address stays.
 *
 * `email` checks for itself and refuses an account that is not anonymised, or
 * has no record. An address that another live account has stays: its records are
 * that person's, and the answer is 0. That the address is one this customer gave, and the records in `about`
 * are theirs, is the caller's to say: `email` does not know those records. No e-mail, no job, no event; idempotent.
 * Run it in the system scope.
 */
export interface EmailDeliveryErasurePort {
  anonymizeForAccount(customerAccountId: string, sent: EmailSentAbout): Promise<number>;
}

/** Mail to one address about certain records of its sender. */
export interface EmailSentAbout {
  readonly recipient: string;
  /** `field` is the one of the message's `meta` that held the record's id, as `returnCaseId`. */
  readonly about: { readonly field: string; readonly ids: readonly string[] };
}

/**
 * Container name: `emailDeliveryMessageErasurePort`. Owner: `email`.
 *
 * Issue #3755 — the delivery records of **one message**, by its message id, lose what they hold about the
 * person, as {@link EmailDeliveryAnonymizationPort} does for an address: `recipient` becomes
 * {@link ANONYMIZED_EMAIL_RECIPIENT}, and `subject`, `context` and `detail` become `null`. For a message
 * sent to an address that was erased just before, such as `newsletter`'s notice that a subscriber was
 * deleted: matching the address would reach the records of everything else ever sent to it, which are
 * not the sender's to erase.
 *
 * Each record it changed gets one `email_delivery.anonymized` audit entry, with a null actor and no
 * payload. Answers how many records it changed; idempotent, since a changed record holds no address. The
 * sender calls it once the message has reached its last state — sent, or given up. Called by a module's
 * erasure pass, it takes only message ids that begin with that module's id and a hyphen.
 *
 * **Owner off:** there is no such state. `email` declares `activation.nonDeactivatable`, which is why this
 * name is an ordinary `ctx.di.register`.
 */
export interface EmailDeliveryMessageErasurePort {
  anonymizeForMessage(messageId: string): Promise<number>;
}

// --- ports -------------------------------------------------------------------
//
// Plain TypeScript rather than Zod from here down: these describe in-process
// calls, not an API boundary.

export interface EmailAttachment {
  filename: string;
  content: Uint8Array;
  contentType?: string;
}

/** The body a mail program POSTs to a one-click unsubscribe address (RFC 8058 §3.2). */
export const LIST_UNSUBSCRIBE_ONE_CLICK_BODY = 'List-Unsubscribe=One-Click';

/** The unsubscribe address of one message: one address, and no header of the sender's own. */
export interface EmailListUnsubscribe {
  /** Absolute `https` address; it carries what it ends, so it needs no sign-in. */
  url: string;
}

export interface EmailMailerSendInput {
  /** Stable id, idempotency key for retries. Every send is idempotent on it. */
  messageId: string;
  to: string;
  subject: string;
  /** Plain-text body (always present; the readable alternative for HTML mail). */
  text: string;
  /** Optional HTML body (feature 047). When present, sent as multipart alternative. */
  html?: string;
  /** Optional binary attachments (feature 047 invoices — PDF delivery). */
  attachments?: EmailAttachment[];
  /**
   * Feature 169 — the Reply-To address (the contact form's submitter); absent: none. Not
   * written to the delivery record, which keeps the recipient, the kind and the subject only.
   */
  replyTo?: string;
  /**
   * Issue #3029 — where a mail program's own unsubscribe button leads: sent as `List-Unsubscribe`,
   * and over `https` with `List-Unsubscribe-Post` beside it (RFC 8058), so the button ends the
   * subscription with one POST of {@link LIST_UNSUBSCRIBE_ONE_CLICK_BODY}. The address takes no other
   * POST, and a GET of it changes nothing. Absent, or not an `http(s)` address: neither header.
   */
  listUnsubscribe?: EmailListUnsubscribe;
  /**
   * What this message is — the transactional-email code, or a legacy in-code
   * builder's own name for it (D-59). Absent, the delivery record falls back to
   * `meta.kind`, which every in-code builder in the tree already carries.
   */
  kind?: string;
  /**
   * The business document this message delivers, when it delivers one (D-59).
   * An invoice e-mail is the case the ruling was written for: the record has to
   * be findable by the document an operator is asked about, not only by a
   * recipient and a message id.
   */
  document?: { type: string; id: string };
  /** The channel the message was rendered for, or `null` for the platform-wide one. */
  salesChannelId?: string | null;
  /** Optional structured payload retained alongside the email for audit. */
  meta?: Record<string, unknown>;
}

/**
 * Why a transport did not send a message it was handed, without failing (D-59).
 *
 * Today there is one: a driver that deduplicates on `messageId` and has already
 * accepted this one. The union exists so a second reason arrives as a value the
 * delivery record already knows how to hold, rather than as a boolean nobody
 * can interpret.
 */
export type EmailMailerSuppressionReason = 'duplicate_message_id';

/**
 * What one transport call did with one message (D-59, issue #114).
 *
 * `send` answered `void`, so the layer that actually hands a message to SMTP
 * was the one layer in the send path with nothing to say — while
 * `TransactionalSendOutcome` and `OrderEmailResult`, computed above it, both
 * distinguish a delivered message from a suppressed one. That is the gap this
 * type closes, and the delivery record is what makes the answer outlive a log
 * rotation.
 *
 * **A transport failure still throws.** Unchanged deliberately: every caller
 * already contains its own send failure after a committed write, and turning
 * the throw into a value would silently retire those tolerances. So this union
 * enumerates the ways a message can fail to go out *without* an error, exactly
 * as `TransactionalSendOutcome` does one layer up.
 */
export type EmailMailerSendOutcome =
  /** Handed to a mail server. */
  | { status: 'sent' }
  /**
   * Written to the process log and nowhere else (issue #186) — the console
   * driver of an instance with no SMTP transport. Not a failure and nothing to
   * retry: the same call would log it again. A caller that records or reports
   * how a message was delivered must not count it as an e-mail.
   */
  | { status: 'logged' }
  /** The transport deliberately did not send it. */
  | { status: 'suppressed'; reason: EmailMailerSuppressionReason };

/**
 * Container name: `emailMailer`. Owner: `email`.
 *
 * **Registered with `ctx.di.register`, not `providePort`, and that is
 * deliberate.** `email`'s manifest declares it non-deactivatable — it is the
 * transport every message leaves through, and a business configures a driver
 * rather than switching the transport off — so a gate on its effective state
 * could never close. Feature 075 does not change that registration; a port
 * whose gate is unreachable would advertise a failure mode the platform cannot
 * produce. (`auth` is also non-deactivatable and does use `providePort`; the
 * two differ because `auth` had already made that call for `requireAdmin`, and
 * one answer per module beats one answer per repository.)
 *
 * The driver decision — SMTP when the environment configures one, console
 * otherwise — belongs to the module and is not part of this contract, and
 * neither does the delivery record: `EmailDeliveryRecorder` above is a
 * separate registration because `transactional_emails` writes to it without
 * going through the transport at all.
 */
export interface EmailMailerPort {
  send(input: EmailMailerSendInput): Promise<EmailMailerSendOutcome>;
}

/** What {@link describeEmailFailure} keeps of an error. */
export interface EmailFailure {
  /** The error's name, code and SMTP status, such as `Error, code EENVELOPE, SMTP status 550`. */
  readonly text: string;
  /**
   * The mail server refused the message for good (SMTP status 5xx), so the same
   * message is refused again. A refused login is not: an operator corrects it.
   */
  readonly permanent: boolean;
}

/**
 * What a queue or a log may keep of an error met while an e-mail was sent
 * (issue #3155). The message of such an error often quotes the recipient's
 * address, so none of it is here, and the error is not to be kept as a `cause`.
 */
export function describeEmailFailure(error: unknown): EmailFailure {
  const { name, code, responseCode } = (typeof error === 'object' && error !== null ? error : {}) as Record<string, unknown>;
  const word = (value: unknown): value is string => typeof value === 'string' && /^\w{1,64}$/.test(value);
  const status = typeof responseCode === 'number' && responseCode >= 400 && responseCode <= 599 ? responseCode : null;
  return {
    text: [word(name) ? name : 'Error', ...(word(code) ? [`code ${code}`] : []), ...(status ? [`SMTP status ${status}`] : [])].join(', '),
    permanent: status !== null && status >= 500 && code !== 'EAUTH',
  };
}

// ---------------------------------------------------------------------------
// Contributed e-mail block renderers (feature 141)
// ---------------------------------------------------------------------------

/** What `EmailBlockRendererRegistryPort.register` did with each offered name. */
export interface EmailBlockRendererRegistrationResult {
  readonly registered: readonly string[];
  readonly refused: ReadonlyArray<{ readonly name: string; readonly reason: string }>;
}

/**
 * Container name: `emailBlockRendererRegistry`. Owner: `email`.
 *
 * The table of e-mail block renderers the composed modules contribute
 * (`specs/141-module-block-renderers/contracts/block-renderers.md` §5.3). A
 * module imports its own `./email` layer and, from `ctx.onBoot`, registers it
 * under its own id; `transactional_emails` and `newsletter` hand
 * `renderers()` to the e-mail renderer on every send.
 *
 * **An ungated contribution registry** — `ctx.di.register`, never
 * `providePort` — and `email` is non-deactivatable besides, so the edge cannot
 * fail closed under a contributor. Its policy for an absent contributor is
 * **skip**: `renderers()` leaves out every block whose owner an operator
 * switched off, read on each call, so a block of a module that is off
 * contributes nothing to an e-mail and comes back with no restart. An owner no
 * manifest declares — an overlay module's id — is honoured.
 *
 * **`R` is the renderer shape, and this package does not name it.** The shape
 * is `EmailBlockRenderer` from `@endora-commerce/email-components`, which is
 * where the function that calls it lives; `contracts` is compiled by every
 * process and acquires no dependency on it. A consumer writes
 * `EmailBlockRendererRegistryPort<EmailBlockRenderer>`.
 */
export interface EmailBlockRendererRegistryPort<R = unknown> {
  /**
   * Offer `renderers`, keyed by block name, as `ownerModuleId`'s. A name whose
   * owner segment is not `ownerModuleId` is refused — reported and logged,
   * never thrown, because this is called from a boot hook and one wrong name
   * must not stop the platform.
   */
  register(
    ownerModuleId: string,
    renderers: Readonly<Record<string, R>>,
  ): EmailBlockRendererRegistrationResult;
  /** The renderers whose owner is present, keyed by block name. */
  renderers(): Readonly<Record<string, R>>;
  /** Every registered name with its owner, whatever the owner's state. */
  listAll(): ReadonlyArray<{ readonly name: string; readonly ownerModuleId: string }>;
}
