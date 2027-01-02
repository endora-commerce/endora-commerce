import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ANONYMIZED_EMAIL_RECIPIENT,
  type CustomerAccountReadPort,
  type EmailDeliveryAnonymizationPort,
  type EmailDeliveryErasurePort,
  type EmailDeliveryMessageErasurePort,
  type EmailSentAbout,
} from '@endora-commerce/contracts';
import { erasureCaller, type AuditPort } from '@endora-commerce/platform/kernel';

interface AnonymizeOnly {
  readonly customerAccountId: string;
  readonly field: string;
  readonly ids: readonly string[];
}

/**
 * `email`'s step in the customer-account anonymisation sweep (issue #928),
 * registered as `emailDeliveryAnonymizationPort`; the contract is
 * {@link EmailDeliveryAnonymizationPort}'s.
 *
 * A delivery record (D-59) is written by the transport seam with the address a
 * message went to, its subject, the sender's `meta` envelope and, for a
 * refused message, the mail server's error text — which commonly quotes the
 * address. All four are about the person, so all four go. What stays is what
 * the record exists for: which message, of what kind, for which document, when,
 * and what became of it.
 *
 * Matched on the whole address, case-insensitively: the account's address is
 * stored case-folded, and a sender may have written it as typed. One statement
 * changes the rows and answers their ids, so a second sweep overlapping on the
 * same account waits on the row locks, then finds the address gone and changes
 * nothing; each record is therefore audited once. One `email_delivery.anonymized`
 * row per record, with a null actor and no payload (the #843 rule: the entry
 * says that data was erased, never what it was), in the same transaction as the
 * scrub. No event is published.
 *
 * Not reached: a record of an account anonymised before this step existed —
 * its address is gone from the account, so nothing names it any more.
 *
 * Issue #3755 — {@link anonymizeForMessage} does the same for the records of
 * one message id (`emailDeliveryMessageErasurePort`): a message sent to an
 * address after it was erased, whose other records are not the sender's.
 */
export class EmailDeliveryAnonymizationService implements EmailDeliveryAnonymizationPort, EmailDeliveryMessageErasurePort {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly auditLog: AuditPort,
    private readonly caller: typeof erasureCaller = erasureCaller,
  ) {}

  /** With `only`, the records of mail about one of those records, or about that account. */
  async anonymizeForRecipient(recipient: string, only?: AnonymizeOnly): Promise<number> {
    const address = recipient.trim().toLowerCase();
    // The marker is every anonymised record's recipient: asking for it would
    // re-scrub and re-audit them all.
    if (address === '' || address === ANONYMIZED_EMAIL_RECIPIENT) return 0;
    if (only === undefined) return this.#scrub(`lower("recipient") = ?`, [address]);
    const ids = ['null', ...only.ids.map(() => '?')].join(', ');
    return this.#scrub(
      `lower("recipient") = ? and ("context" ->> 'customerAccountId' = ? or "context" ->> ? in (${ids}))`,
      [address, only.customerAccountId, only.field, ...only.ids],
    );
  }

  async anonymizeForMessage(messageId: string): Promise<number> {
    if (messageId === '') return 0;
    // An erasure pass reaches the messages of its own module only, by the name their ids begin with (issue #3915).
    const moduleId = this.caller()?.moduleId;
    if (moduleId !== undefined && !messageId.startsWith(`${moduleId}-`)) {
      throw new Error(`[email] '${moduleId}' asked to clear the records of a message that is not its own; they stay.`);
    }
    // A record already scrubbed holds the marker: it is not changed, nor audited, again.
    return this.#scrub(`"message_id" = ? and "recipient" <> ?`, [messageId, ANONYMIZED_EMAIL_RECIPIENT]);
  }

  async #scrub(where: string, params: readonly string[]): Promise<number> {
    return this.emFactory().transactional(async (em) => {
      // command-coverage-ignore: the system-initiated scrub of transport
      // bookkeeping — the retention sweep's, or a sender's after a message to
      // an erased address — audited below with the null actor that fact
      // deserves.
      const changed = (await em.execute(
        `update "email_deliveries"
            set "recipient" = ?, "subject" = null, "context" = null, "detail" = null, "updated_at" = now()
          where ${where}
          returning "id"`,
        [ANONYMIZED_EMAIL_RECIPIENT, ...params],
      )) as Array<{ id: string }>;
      for (const { id } of changed) {
        this.auditLog.recordWithin(em, {
          actorAdminUserId: null,
          action: 'email_delivery.anonymized',
          objectType: 'email_delivery',
          objectId: id,
          stateBefore: null,
          stateAfter: null,
        });
      }
      await em.flush();
      return changed.length;
    });
  }
}

/**
 * Issue #3915 — `emailDeliveryErasurePort`, which the erasure passes of other
 * modules use; the contract is {@link EmailDeliveryErasurePort}'s.
 */
export class EmailDeliveryErasure implements EmailDeliveryErasurePort {
  constructor(
    private readonly accounts: Pick<CustomerAccountReadPort, 'findById' | 'findByEmail'>,
    private readonly deliveries: Pick<EmailDeliveryAnonymizationService, 'anonymizeForRecipient'>,
  ) {}

  async anonymizeForAccount(customerAccountId: string, { recipient, about }: EmailSentAbout): Promise<number> {
    const account = await this.accounts.findById(customerAccountId);
    if (account?.anonymizedAt == null) {
      throw new Error(`[email] the account ${customerAccountId} is not known to be anonymised; its e-mail records stay.`);
    }
    const address = recipient.trim().toLowerCase();
    const holder = await this.accounts.findByEmail(address);
    const another = holder !== null && holder.id !== customerAccountId && holder.deletedAt === null && holder.anonymizedAt === null;
    return another ? 0 : this.deliveries.anonymizeForRecipient(address, { customerAccountId, ...about });
  }
}
