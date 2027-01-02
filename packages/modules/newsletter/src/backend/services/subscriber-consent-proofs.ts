import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  inlineRichTextToPlain,
  type CommunicationConsentProofArchiveOutcome,
  type CommunicationConsentProofNotArchivedReason,
  type CommunicationConsentProofRecord,
} from '@endora-commerce/contracts';
import type { ConsentProofArchivePort } from '@endora-commerce/mod-customer-accounts/ports';
import { NewsletterSubscriberConsent } from '../entities/newsletter-subscriber-consent.entity.js';
import type { NewsletterSubscriber } from '../entities/newsletter-subscriber.entity.js';
import { NewsletterSuppression } from '../entities/newsletter-suppression.entity.js';

/**
 * Issue #3755 — a deleted subscriber's consents are kept as proof in `customer_accounts`' archive of e-mail
 * consents (`consentProofArchivePort`), and the address is told once. Both erasures run this, on their own
 * transaction and before the delete, so that either the subscriber is gone and the proof is kept, or neither:
 *
 * - `newsletter_subscriber.delete` — an operator deletes one subscriber (`subscriber_deleted`);
 * - `newsletter_subscriber.erase_for_account` — the account the subscriber belonged to was anonymised
 *   (`anonymized`).
 *
 * A consent somebody withdrew ended then, as an unsubscribe, whatever erased the subscriber.
 *
 * The archive decides what is kept and for how long; nothing here computes a period. Without a usable key it
 * keeps no newsletter consent and says how many and why, and the deletion goes ahead (ruling 2).
 */
export type NewsletterErasureEnding = 'subscriber_deleted' | 'anonymized';

type ConsentRow = Pick<
  NewsletterSubscriberConsent,
  'id' | 'code' | 'type' | 'text' | 'language' | 'salesChannelId' | 'grantedAt' | 'source' | 'withdrawnAt'
>;

/** The proof records of one subscriber's consents, as the archive takes them. */
export function toConsentProofRecords(input: {
  readonly subscriber: Pick<NewsletterSubscriber, 'email' | 'confirmedAt' | 'salesChannelId'>;
  readonly consents: readonly ConsentRow[];
  readonly ending: NewsletterErasureEnding;
  readonly erasedAt: Date;
  /** When the last newsletter e-mail went out to the subscriber; `null` while none had. */
  readonly lastEmailAt: Date | null;
}): CommunicationConsentProofRecord[] {
  return input.consents.map((consent) => {
    const withdrawnAt = consent.withdrawnAt ?? null;
    return {
      kind: 'newsletter',
      proofId: consent.id,
      consentCode: consent.code,
      consentType: consent.type,
      text: inlineRichTextToPlain(consent.text),
      textRich: consent.text,
      grantedAt: consent.grantedAt,
      confirmedAt: input.subscriber.confirmedAt ?? null,
      source: consent.source,
      language: consent.language,
      // The channel the consent was asked on; for a record older than that column, the subscriber's.
      salesChannelId: consent.salesChannelId ?? input.subscriber.salesChannelId ?? null,
      // Ruling 3: a newsletter consent recorded none of the three.
      senderName: null,
      notice: null,
      privacyPolicyUrl: null,
      endedAt: withdrawnAt ?? input.erasedAt,
      ending: withdrawnAt ? 'unsubscribed' : input.ending,
      lastEmailAt: input.lastEmailAt,
      address: input.subscriber.email,
      // A subscriber's consent was given with nothing the archive can name.
      reference: null,
    };
  });
}

/**
 * Whether the address is told about its erasure (ruling 4): only when this erasure kept a proof of at least
 * one of its consents, so a second erasure beside the first tells nobody; never a sign-up nobody confirmed,
 * whose address may not be the person's; never an address that hard-bounced. One suppressed for marketing —
 * an unsubscribe or a complaint — is told, since the notice is no marketing.
 */
export function erasureNoticeDue(input: {
  readonly status: NewsletterSubscriber['status'];
  readonly bounced: boolean;
  readonly outcome: Pick<CommunicationConsentProofArchiveOutcome, 'archived' | 'alreadyArchived' | 'notArchived' | 'latestDeleteAfter'>;
}): boolean {
  return input.outcome.archived > 0 && input.outcome.latestDeleteAfter !== null && erasureNoticeReaches(input);
}

/** Whether an erasure that kept a proof would tell the address: not a sign-up nobody confirmed, not a bounce. */
export function erasureNoticeReaches(input: { readonly status: NewsletterSubscriber['status']; readonly bounced: boolean }): boolean {
  return input.status !== 'pending' && !input.bounced;
}

/** What one erasure's subscribers' consents came to, for its audit entry and its notices. */
export interface SubscriberErasureOutcome {
  readonly archived: number;
  readonly alreadyArchived: number;
  readonly notArchived: number;
  /** Why consents were not kept; `null` when none was left out. */
  readonly reason: CommunicationConsentProofNotArchivedReason | null;
  /** The notices this erasure queued, by id: sent once its transaction has committed. */
  readonly noticeIds: readonly string[];
}

/** The audit state of {@link SubscriberErasureOutcome}: counts and a code only (`audit-state.md` list 1). */
export function erasureAuditState(outcome: SubscriberErasureOutcome): {
  archived: number;
  alreadyArchived: number;
  notArchived: number;
  reason: CommunicationConsentProofNotArchivedReason | null;
  notices: number;
} {
  return {
    archived: outcome.archived,
    alreadyArchived: outcome.alreadyArchived,
    notArchived: outcome.notArchived,
    reason: outcome.reason,
    notices: outcome.noticeIds.length,
  };
}

/** The step both erasure Commands take before they delete. */
export interface SubscriberErasureArchive {
  /**
   * Archives every consent of each subscriber on the Command's `em`, and queues the notice of each address
   * that is due one. Writes no audit entry: the Command records what this answered.
   */
  archiveBeforeDelete(
    em: EntityManager,
    subscribers: readonly NewsletterSubscriber[],
    ending: NewsletterErasureEnding,
    erasedAt: Date,
  ): Promise<SubscriberErasureOutcome>;
}

/**
 * Container name: `newsletterSubscriberErasureArchive` (this module's own). `proofs` is the archive's port,
 * resolved per call (`lazyPort`): the owner, `customer_accounts`, is never off. Without `notifies` no notice
 * is queued: a newsletter that is off sends none, and the row would keep the address until it is on.
 */
export function createSubscriberErasureArchive(
  proofs: ConsentProofArchivePort,
  { notifies = true }: { readonly notifies?: boolean } = {},
): SubscriberErasureArchive {
  return {
    async archiveBeforeDelete(em, subscribers, ending, erasedAt) {
      // command-coverage-ignore: runs inside the two erasure Commands, on their transaction, whose audit
      // entry records what it answered; it has no other caller.
      let archived = 0;
      let alreadyArchived = 0;
      let notArchived = 0;
      let reason: CommunicationConsentProofNotArchivedReason | null = null;
      const noticeIds: string[] = [];
      if (subscribers.length === 0) return { archived, alreadyArchived, notArchived, reason, noticeIds };
      const ids = subscribers.map((subscriber) => subscriber.id);
      const consents = await em.find(NewsletterSubscriberConsent, { subscriberId: { $in: ids } }, { orderBy: { id: 'asc' } });
      const lastEmails = await lastEmailAtOf(em, ids);
      // One call per subscriber, so that each address learns whether its own proofs were kept, and until when.
      for (const subscriber of subscribers) {
        const records = toConsentProofRecords({
          subscriber,
          consents: consents.filter((consent) => consent.subscriberId === subscriber.id),
          ending,
          erasedAt,
          lastEmailAt: lastEmails.get(subscriber.id) ?? null,
        });
        if (records.length === 0) continue;
        const outcome = await proofs.archive(em, records);
        archived += outcome.archived;
        alreadyArchived += outcome.alreadyArchived;
        notArchived += outcome.notArchived;
        reason ??= outcome.reason;
        if (!notifies) continue;
        const bounced = (await em.count(NewsletterSuppression, { email: subscriber.email, reason: 'bounce' })) > 0;
        if (!erasureNoticeDue({ status: subscriber.status, bounced, outcome })) continue;
        const noticeId = await queueNotice(em, subscriber, outcome.latestDeleteAfter!);
        if (noticeId) noticeIds.push(noticeId);
      }
      return { archived, alreadyArchived, notArchived, reason, noticeIds };
    },
  };
}

/**
 * When the last newsletter e-mail went out to each subscriber: the latest `sent_at` of its sent records. Read
 * here, before the delete, since the records go with the subscriber.
 */
async function lastEmailAtOf(em: EntityManager, subscriberIds: readonly string[]): Promise<Map<string, Date>> {
  const rows = (await em.execute(
    `select "subscriber_id", max("sent_at") as "last_email_at"
       from "newsletter_send_records"
      where "subscriber_id" = any(?::uuid[]) and "status" = 'sent' and "sent_at" is not null
      group by "subscriber_id"`,
    [`{${subscriberIds.join(',')}}`],
  )) as Array<{ subscriber_id: string; last_email_at: Date | string }>;
  return new Map(rows.map((row) => [row.subscriber_id, new Date(row.last_email_at)]));
}

/**
 * One notice for the address, queued in `newsletter_erasure_notices` on the erasure's transaction, so that a
 * rollback queues none. At most one waits per address: a second erasure of it meanwhile adds none, and the
 * waiting one then says the later of the two dates, so the person is never told a shorter period than the
 * real one. One already claimed or finished is on its way, and is left as it is. Answers the id of a notice
 * this call queued, or `null` when one was already waiting.
 */
async function queueNotice(em: EntityManager, subscriber: NewsletterSubscriber, keptUntil: Date): Promise<string | null> {
  const id = randomUUID();
  const rows = (await em.execute(
    `insert into "newsletter_erasure_notices" as "n" ("id", "email", "sales_channel_id", "language", "kept_until", "created_at")
     values (?, ?, ?, ?, ?, now())
     on conflict ("email") do update set "kept_until" = greatest("n"."kept_until", excluded."kept_until")
       where "n"."claimed_at" is null and "n"."finished_at" is null
     returning "id"`,
    [id, subscriber.email, subscriber.salesChannelId ?? null, subscriber.language ?? null, keptUntil],
  )) as Array<{ id: string }>;
  return rows[0]?.id === id ? id : null;
}
