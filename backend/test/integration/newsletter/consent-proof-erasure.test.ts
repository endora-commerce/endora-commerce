import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ANONYMIZED_EMAIL_RECIPIENT,
  subscriberDeletionProofSchema,
  type EmailDeliveryRecorder,
  type TemplateEmailPort,
  type TemplateEmailSendInput,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { runErasuresWhileOff } from '../../helpers/erasure-while-off.js';
import { seedCrmOrganization } from '../../helpers/seed-crm.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { makeDeleteSubscriberCommand } from '../../../../packages/modules/newsletter/dist/backend/commands/delete-subscriber.command.js';
import type { SubscriberErasureArchive } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber-consent-proofs.js';

/**
 * Issue #3755 — a deleted subscriber's consents are kept as proof, in `customer_accounts`' archive of e-mail
 * consents, on the deletion's own transaction; the address is told once, and the notice leaves neither its
 * address in this module's queue of notices nor in the delivery log once it has been sent or given up.
 *
 * Both erasures are driven as they run: an operator's delete through the admin route, and an anonymised
 * account's through `newsletterErasureService` (the event body and the daily reconciliation's). The test
 * server composes no queue, so a notice is sent at once, after the Command's commit.
 */
const KEY = 'SETTINGS_SECRET_ENCRYPTION_KEY';
const ADMIN = { b2b_session: 'stub-admin-session' };
const NOTICE = 'newsletter_erasure_notice';
const S = 'S3755';

type Row = Record<string, unknown>;

const latestDeleteAfter = (rows: readonly Row[]): Date =>
  new Date(Math.max(...rows.map((row) => new Date(row['delete_after'] as string).getTime())));
const longDate = (at: Date, language: string): string =>
  new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' }).format(at);

describe('newsletter — the proof of a deleted subscriber’s consents (#3755)', () => {
  let h: BackendServerHandle;
  let organizationId: string;
  let channelId: string;
  const RUN = randomUUID().slice(0, 8);
  const emails: string[] = [];
  const accounts: string[] = [];
  /** Every notice the module handed the transactional sender, by address. */
  let sent: TemplateEmailSendInput[] = [];

  const sql = async <T = Row[]>(query: string, params: unknown[] = []): Promise<T> =>
    (await h.em().fork().getConnection().execute(query, params)) as T;
  const inScope = <T>(work: () => Promise<T>): Promise<T> => withSystemScope('newsletter consent proof erasure test', work);
  const address = (label: string): string => {
    const email = `${label}-${RUN}@proof-erasure.test`;
    emails.push(email);
    return email;
  };

  interface SubscriberInput {
    readonly email: string;
    readonly owner?: string | null;
    readonly status?: 'pending' | 'active' | 'unsubscribed' | 'deactivated';
    readonly confirmedAt?: Date | null;
    readonly language?: string | null;
    /** One consent each, of the one seeded definition; `withdrawnAt` set ends it as an unsubscribe. */
    readonly consents?: ReadonlyArray<{ readonly withdrawnAt?: Date | null }>;
  }

  /** A subscriber with its consent records; answers its id and its consents' ids. */
  async function subscriber(input: SubscriberInput): Promise<{ id: string; consents: string[] }> {
    const owner = input.owner ?? null;
    const [row] = await sql<Array<{ id: string }>>(
      `insert into newsletter_subscribers
         (id, email, status, sales_channel_id, language, customer_account_id, organization_id, consent_at, confirmed_at, created_at, updated_at)
       values (gen_random_uuid(), ?, ?, ?, ?, ?, ?, now(), ?, now(), now()) returning id`,
      [
        input.email,
        input.status ?? 'active',
        channelId,
        input.language === undefined ? 'pl-PL' : input.language,
        owner,
        owner === null ? null : organizationId,
        input.confirmedAt === undefined ? new Date('2026-03-01T10:05:00Z') : input.confirmedAt,
      ],
    );
    const consents: string[] = [];
    for (const consent of input.consents ?? [{}]) {
      const [record] = await sql<Array<{ id: string }>>(
        `insert into newsletter_subscriber_consents
           (id, subscriber_id, code, type, text, language, sales_channel_id, granted_at, source, withdrawn_at, created_at)
         values (gen_random_uuid(), ?, ?, 'marketing', ?::jsonb, 'pl-PL', ?, ?, 'cms-block', ?, now()) returning id`,
        [
          row!.id,
          'newsletter_marketing',
          JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: `${S} Wysyłajcie mi newsletter.` }] }] }),
          channelId,
          new Date('2026-03-01T10:00:00Z'),
          consent.withdrawnAt ?? null,
        ],
      );
      consents.push(record!.id);
    }
    return { id: row!.id, consents };
  }

  async function sendRecord(subscriberId: string, status: string, sentAt: Date | null): Promise<void> {
    await sql(
      `insert into newsletter_send_records (id, subscriber_id, status, sent_at, click_count, created_at)
       values (gen_random_uuid(), ?, ?, ?, 0, now())`,
      [subscriberId, status, sentAt],
    );
  }

  const proofs = (ids: readonly string[]): Promise<Row[]> =>
    sql(`select * from customer_communication_consent_proofs where id = any(?::uuid[]) order by id`, [`{${ids.join(',')}}`]);
  const exists = async (subscriberId: string): Promise<boolean> =>
    (await sql<Row[]>(`select 1 from newsletter_subscribers where id = ?`, [subscriberId])).length === 1;
  const queued = (email: string): Promise<Row[]> => sql(`select * from newsletter_erasure_notices where email = ?`, [email]);
  const noticesTo = (email: string): TemplateEmailSendInput[] => sent.filter((input) => input.code === NOTICE && input.to === email);
  const deliveriesOf = (messageIds: readonly string[]): Promise<Row[]> =>
    sql(`select * from email_deliveries where message_id = any(?::text[]) order by created_at`, [`{${messageIds.join(',')}}`]);
  const deliveriesTo = (email: string): Promise<Row[]> =>
    sql(`select * from email_deliveries where lower(recipient) = lower(?) and kind = ?`, [email, NOTICE]);
  const auditOf = (action: string, objectId: string): Promise<Array<{ state_after: Record<string, unknown> | null }>> =>
    sql(`select state_after from audit_log_entries where action = ? and object_id = ? order by acted_at`, [action, objectId]);

  const operatorDelete = (subscriberId: string) =>
    h.app.inject({ method: 'DELETE', url: `/api/v1/admin/newsletter/subscribers/${subscriberId}`, cookies: ADMIN });
  const eraseForAccount = (accountId: string): Promise<number> =>
    (h.container.resolve('newsletterErasureService') as { eraseForAccount(id: string): Promise<number> }).eraseForAccount(accountId);

  /** Address gone from the queue of notices and from every delivery record of the notices sent to it. */
  async function expectAddressGone(email: string, messageIds: readonly string[]): Promise<void> {
    expect(await queued(email)).toEqual([]);
    expect(await deliveriesTo(email)).toEqual([]);
    const records = await deliveriesOf(messageIds);
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record).toMatchObject({ recipient: ANONYMIZED_EMAIL_RECIPIENT, subject: null, detail: null, context: null, kind: NOTICE });
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    organizationId = await seedCrmOrganization(h.em(), `newsletter-proof-erasure-${RUN}`);
    const [channel] = await sql<Array<{ id: string }>>(`select id from sales_channels order by created_at limit 1`);
    channelId = channel!.id;
  }, 120_000);

  beforeEach(() => {
    vi.stubEnv(KEY, randomBytes(32).toString('base64'));
    sent = [];
    const templateEmail = h.container.resolve<TemplateEmailPort>('templateEmailPort');
    const send = templateEmail.trySend.bind(templateEmail);
    vi.spyOn(templateEmail, 'trySend').mockImplementation(async (input) => {
      sent.push(input);
      return send(input);
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from customer_communication_consent_proofs where text like ?`, [`${S}%`]);
      if (emails.length > 0) {
        const list = `{${emails.join(',')}}`;
        await sql(`delete from newsletter_subscribers where email = any(?::text[])`, [list]);
        await sql(`delete from newsletter_suppressions where email = any(?::text[])`, [list]);
        await sql(`delete from newsletter_erasure_notices where email = any(?::text[])`, [list]);
        await sql(`delete from email_deliveries where recipient = any(?::text[])`, [list]);
      }
      if (accounts.length > 0) {
        await sql(`delete from customer_communication_consents where customer_account_id = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
        await sql(`delete from customer_accounts where id = any(?::uuid[])`, [`{${accounts.join(',')}}`]);
      }
    }
    await teardownBackendServer(h);
  });

  it('an operator’s delete keeps one proof per consent, with how it ended, the last e-mail and the confirmation', async () => {
    const email = address('operator');
    const withdrawnAt = new Date('2026-06-01T00:00:00Z');
    const { id, consents } = await subscriber({ email, consents: [{}, { withdrawnAt }] });
    await sendRecord(id, 'sent', new Date('2026-11-02T08:00:00Z'));
    await sendRecord(id, 'sent', new Date('2026-11-20T08:00:00Z'));
    await sendRecord(id, 'failed', new Date('2026-12-01T08:00:00Z'));
    await sendRecord(id, 'queued', null);

    const res = await operatorDelete(id);
    expect(res.statusCode, res.body).toBe(204);

    expect(await exists(id)).toBe(false);
    const kept = await proofs(consents);
    expect(kept).toHaveLength(2);
    const running = kept.find((proof) => proof['id'] === consents[0])!;
    const withdrawn = kept.find((proof) => proof['id'] === consents[1])!;
    expect(running).toMatchObject({ kind: 'newsletter', purpose_code: 'newsletter_marketing', ending: 'subscriber_deleted', consent_type: 'marketing', source: 'cms-block', language: 'pl-PL' });
    expect(withdrawn).toMatchObject({ purpose_code: 'newsletter_marketing', ending: 'unsubscribed' });
    expect(new Date(withdrawn['ended_at'] as string)).toEqual(withdrawnAt);
    for (const proof of kept) {
      expect(new Date(proof['last_email_at'] as string)).toEqual(new Date('2026-11-20T08:00:00Z'));
      expect(new Date(proof['confirmed_at'] as string)).toEqual(new Date('2026-03-01T10:05:00Z'));
      expect(proof['address_envelope']).not.toBeNull();
      expect(JSON.stringify(proof)).not.toContain(email);
      expect(proof['text']).toBe(`${S} Wysyłajcie mi newsletter.`);
    }

    const [entry] = await auditOf('newsletter_subscriber.delete', id);
    expect(entry!.state_after).toEqual({ archived: 2, alreadyArchived: 0, notArchived: 0, reason: null, notices: 1 });
    expect(JSON.stringify(entry)).not.toContain(email);

    const notices = noticesTo(email);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ salesChannelId: channelId, language: 'pl-PL' });
    // The date is the stored one, in the subscriber's language.
    expect(notices[0]!.variables).toEqual({ keptUntil: longDate(latestDeleteAfter(kept), 'pl-PL') });
    await expectAddressGone(email, notices.map((notice) => notice.messageId));
  });

  it('an anonymised account’s erasure keeps the proofs as anonymised, and each of its addresses is told once', async () => {
    const account = randomUUID();
    const first = address('account-first');
    const second = address('account-second');
    const a = await subscriber({ email: first, owner: account });
    const b = await subscriber({ email: second, owner: account, language: 'en-US', consents: [{}, {}] });

    expect(await eraseForAccount(account)).toBe(2);

    const kept = await proofs([...a.consents, ...b.consents]);
    expect(kept.map((proof) => proof['ending'])).toEqual(['anonymized', 'anonymized', 'anonymized']);
    const [entry] = await auditOf('newsletter_subscriber.erase_for_account', account);
    expect(entry!.state_after).toEqual({
      deletedSubscribers: 2,
      deletedConsentRecords: 3,
      archived: 3,
      alreadyArchived: 0,
      notArchived: 0,
      reason: null,
      notices: 2,
    });
    expect(noticesTo(first)).toHaveLength(1);
    expect(noticesTo(second)).toHaveLength(1);
    expect(noticesTo(second)[0]!.variables).toEqual({
      keptUntil: longDate(latestDeleteAfter(kept.filter((proof) => b.consents.includes(proof['id'] as string))), 'en-US'),
    });
    await expectAddressGone(first, noticesTo(first).map((notice) => notice.messageId));
    await expectAddressGone(second, noticesTo(second).map((notice) => notice.messageId));
  });

  it('a delete that rolls back leaves no proof, no notice and the subscriber', async () => {
    const email = address('rollback');
    const { id, consents } = await subscriber({ email });
    const bus = h.container.resolve<CommandBus>('commandBus');
    const archive = h.container.resolve<SubscriberErasureArchive>('newsletterSubscriberErasureArchive');
    const command = makeDeleteSubscriberCommand({ subscriberId: id, archive });

    await expect(
      inScope(() =>
        bus.run({
          ...command,
          run: async (context) => {
            await command.run(context);
            throw new Error(`${S} the transaction rolls back`);
          },
        }),
      ),
    ).rejects.toThrow(`${S} the transaction rolls back`);

    expect(await exists(id)).toBe(true);
    expect(await proofs(consents)).toEqual([]);
    expect(await queued(email)).toEqual([]);
    expect(noticesTo(email)).toEqual([]);
    expect(await auditOf('newsletter_subscriber.delete', id)).toEqual([]);
  });

  it('a repeated delete, and a delete beside the reconciliation, keep one proof and send one notice', async () => {
    const account = randomUUID();
    const email = address('twice');
    const { id, consents } = await subscriber({ email, owner: account });

    const [byOperator, byReconcile] = await Promise.allSettled([operatorDelete(id), eraseForAccount(account)]);
    expect(byOperator.status).toBe('fulfilled');
    expect(byReconcile.status).toBe('fulfilled');
    const again = await operatorDelete(id);
    expect(again.statusCode).toBe(404);
    expect(await eraseForAccount(account)).toBe(0);

    expect(await exists(id)).toBe(false);
    expect(await proofs(consents)).toHaveLength(1);
    expect(noticesTo(email)).toHaveLength(1);
    await expectAddressGone(email, noticesTo(email).map((notice) => notice.messageId));
  });

  it('while the newsletter is off the daily run keeps the proof and deletes together, logs a failure and tries again', async () => {
    const account = randomUUID();
    const email = address('off-run');
    const { id, consents } = await subscriber({ email, owner: account });
    const warn = vi.spyOn(h.app.log, 'warn');
    await withModuleOff('newsletter', 'deactivated', async () => {
      // The archive is written first; then the delete of this one subscriber fails.
      await sql(`create function s3755_refuse() returns trigger language plpgsql as $$ begin raise exception 'S3755 the delete fails'; end $$`);
      await sql(`create trigger s3755_refuse before delete on newsletter_subscribers for each row when (old.id = '${id}') execute function s3755_refuse()`);
      try {
        await runErasuresWhileOff(h);
      } finally {
        await sql(`drop function s3755_refuse() cascade`);
      }
      expect(await exists(id)).toBe(true);
      expect(await proofs(consents)).toEqual([]);
      expect(await queued(email)).toEqual([]);
      expect(await auditOf('newsletter_subscriber.erase_for_account', account)).toEqual([]);
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ pass: 'subscribers', customerAccountId: account }),
        expect.stringContaining('erasure: an account failed; the run goes on and the next one retries it'),
      );
      expect(JSON.stringify(warn.mock.calls)).not.toContain(email);

      await runErasuresWhileOff(h);
      expect(await exists(id)).toBe(false);
      expect(await proofs(consents)).toMatchObject([{ id: consents[0], kind: 'newsletter', ending: 'anonymized' }]);

      // The next day's run finds nothing of this account, and keeps nothing twice.
      const [kept] = await proofs(consents);
      await runErasuresWhileOff(h);
      expect(await proofs(consents)).toEqual([kept]);
      expect(await auditOf('newsletter_subscriber.erase_for_account', account)).toHaveLength(1);
      // Nothing is sent by a module that is off, and no notice keeps the address until it is on.
      expect(await queued(email)).toEqual([]);
      expect(noticesTo(email)).toEqual([]);
    });
  });

  it('without a usable key the subscriber is deleted, nothing is archived, the entry says why, and no notice goes out', async () => {
    for (const [label, key, reason] of [
      ['no-key', '', 'no_encryption_key'],
      ['bad-key', 'not-a-key', 'encryption_key_unusable'],
    ] as const) {
      vi.stubEnv(KEY, key);
      const email = address(label);
      const { id, consents } = await subscriber({ email, consents: [{}, {}] });

      const res = await operatorDelete(id);
      expect(res.statusCode, res.body).toBe(204);

      expect(await exists(id)).toBe(false);
      expect(await proofs(consents)).toEqual([]);
      const [entry] = await auditOf('newsletter_subscriber.delete', id);
      expect(entry!.state_after).toEqual({ archived: 0, alreadyArchived: 0, notArchived: 2, reason, notices: 0 });
      expect(noticesTo(email)).toEqual([]);
      expect(await queued(email)).toEqual([]);
      expect(await deliveriesTo(email)).toEqual([]);
    }
  });

  it('a sign-up nobody confirmed is archived and gets no notice', async () => {
    const email = address('pending');
    const { id, consents } = await subscriber({ email, status: 'pending', confirmedAt: null });
    expect((await operatorDelete(id)).statusCode).toBe(204);

    const [proof] = await proofs(consents);
    expect(proof).toMatchObject({ confirmed_at: null, ending: 'subscriber_deleted' });
    expect(noticesTo(email)).toEqual([]);
    expect(await queued(email)).toEqual([]);
  });

  it('a hard-bounced address gets no notice; one suppressed for marketing gets it', async () => {
    const bounced = address('bounced');
    const unsubscribed = address('suppressed');
    const a = await subscriber({ email: bounced, status: 'deactivated' });
    const b = await subscriber({ email: unsubscribed, status: 'unsubscribed', consents: [{ withdrawnAt: new Date('2026-10-01T00:00:00Z') }] });
    await sql(`insert into newsletter_suppressions (id, email, reason, created_at) values (gen_random_uuid(), ?, 'bounce', now())`, [bounced]);
    await sql(`insert into newsletter_suppressions (id, email, reason, created_at) values (gen_random_uuid(), ?, 'unsubscribe', now())`, [unsubscribed]);

    expect((await operatorDelete(a.id)).statusCode).toBe(204);
    expect((await operatorDelete(b.id)).statusCode).toBe(204);

    expect(await proofs(a.consents)).toHaveLength(1);
    expect(noticesTo(bounced)).toEqual([]);
    expect(await queued(bounced)).toEqual([]);
    expect(noticesTo(unsubscribed)).toHaveLength(1);
    await expectAddressGone(unsubscribed, noticesTo(unsubscribed).map((notice) => notice.messageId));
  });

  it('an operator’s delete leaves the consents of the account that still owns the address alone', async () => {
    const email = address('live-account');
    const em = h.em().fork();
    const account = em.create(CustomerAccount, {
      organizationId,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Proof',
      lastName: 'Holder',
      emailVerifiedAt: new Date(),
    } as never) as { id: string };
    await em.persist(account).flush();
    accounts.push(account.id);
    const [own] = await sql<Array<{ id: string }>>(
      `insert into customer_communication_consents
         (id, customer_account_id, purpose_code, granted_at, source, sales_channel_id, language, text, sender_name, notice, privacy_policy_url, text_hash, created_at)
       values (gen_random_uuid(), ?, 'product_reviews.review_requests', now(), 'account', ?, 'en-US', ?, 'Acme', 'Notice', 'https://acme.test/p', ?, now())
       returning id`,
      [account!.id, channelId, `${S} Ask me for a review.`, 'a'.repeat(64)],
    );
    const { id, consents } = await subscriber({ email, owner: account!.id });

    expect((await operatorDelete(id)).statusCode).toBe(204);

    expect(await proofs(consents)).toHaveLength(1);
    expect(await sql(`select id from customer_communication_consents where id = ?`, [own!.id])).toHaveLength(1);
    expect(await proofs([own!.id])).toEqual([]);
  });

  it('a notice that finally fails leaves the address in neither the queue of notices nor the delivery log', async () => {
    const email = address('refused');
    const { id } = await subscriber({ email });
    const recorder = h.container.resolve<EmailDeliveryRecorder>('emailDeliveryRecorder');
    const templateEmail = h.container.resolve<TemplateEmailPort>('templateEmailPort');
    vi.mocked(templateEmail.trySend).mockImplementation(async (input) => {
      sent.push(input);
      // As the recording mailer writes a refused message: the address, and the server's text quoting it.
      await recorder.record({
        messageId: input.messageId,
        recipient: input.to,
        kind: input.code,
        status: 'failed',
        reason: 'transport_error',
        detail: `550 <${input.to}> no such user`,
        subject: 'S3755 subject',
      });
      throw Object.assign(new Error(`550 <${input.to}> no such user`), { code: 'EENVELOPE', responseCode: 550 });
    });

    const res = await operatorDelete(id);
    expect(res.statusCode, res.body).toBe(204);

    expect(await exists(id)).toBe(false);
    expect(noticesTo(email)).toHaveLength(1);
    await expectAddressGone(email, noticesTo(email).map((notice) => notice.messageId));
    const [record] = await deliveriesOf(noticesTo(email).map((notice) => notice.messageId));
    expect(record).toMatchObject({ status: 'failed', reason: 'transport_error' });
  });

  it('the delete dialog is told beforehand, for the subscriber, what is kept and whether an e-mail goes out', async () => {
    const ask = async (subscriberId: string) => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/newsletter/subscribers/${subscriberId}/deletion-proof`, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      return subscriberDeletionProofSchema.parse(res.json().data).proof;
    };
    const none = await subscriber({ email: address('dialog-none'), consents: [] });
    const kept = await subscriber({ email: address('dialog-kept') });
    const pending = await subscriber({ email: address('dialog-pending'), status: 'pending', confirmedAt: null });
    const bouncedEmail = address('dialog-bounced');
    const bounced = await subscriber({ email: bouncedEmail, status: 'deactivated' });
    await sql(`insert into newsletter_suppressions (id, email, reason, created_at) values (gen_random_uuid(), ?, 'bounce', now())`, [bouncedEmail]);

    expect(await ask(none.id)).toBe('none');
    expect(await ask(kept.id)).toBe('kept');
    expect(await ask(pending.id)).toBe('kept_without_email');
    expect(await ask(bounced.id)).toBe('kept_without_email');
    for (const key of ['', 'not-a-key']) {
      vi.stubEnv(KEY, key);
      expect(await ask(kept.id)).toBe('not_kept');
      expect(await ask(pending.id)).toBe('not_kept');
      expect(await ask(none.id)).toBe('none');
    }

    const unknown = await h.app.inject({ method: 'GET', url: `/api/v1/admin/newsletter/subscribers/${randomUUID()}/deletion-proof`, cookies: ADMIN });
    expect(unknown.statusCode).toBe(404);
    const anonymous = await h.app.inject({ method: 'GET', url: `/api/v1/admin/newsletter/subscribers/${kept.id}/deletion-proof` });
    expect([401, 403]).toContain(anonymous.statusCode);
  });

  describe('the queue of notices', () => {
    interface NoticeRows {
      readonly id: string;
      readonly email: string;
    }
    const notices = () =>
      h.container.resolve('newsletterErasureNotices') as {
        reconcile(): Promise<{ handled: number; failed: number }>;
        deliver(noticeId: string): Promise<string>;
      };
    const deliveryErasure = () =>
      h.container.resolve('emailDeliveryMessageErasurePort') as { anonymizeForMessage(messageId: string): Promise<number> };
    const messageOf = (noticeId: string): string => `newsletter-erasure-notice-${noticeId}`;
    const HOURS_AGO = (hours: number): Date => new Date(Date.now() - hours * 60 * 60_000);

    /** A notice as an earlier erasure left it. */
    async function waiting(
      label: string,
      at: { createdAt?: Date; claimedAt?: Date | null; finishedAt?: Date | null; keptUntil?: Date } = {},
    ): Promise<NoticeRows> {
      const email = address(label);
      const [row] = await sql<Array<{ id: string }>>(
        `insert into newsletter_erasure_notices (id, email, sales_channel_id, language, kept_until, claimed_at, finished_at, created_at)
         values (gen_random_uuid(), ?, ?, 'pl-PL', ?, ?, ?, ?) returning id`,
        [email, channelId, at.keptUntil ?? new Date('2033-01-01T00:00:00Z'), at.claimedAt ?? null, at.finishedAt ?? null, at.createdAt ?? new Date()],
      );
      return { id: row!.id, email };
    }
    const recorder = () => h.container.resolve<EmailDeliveryRecorder>('emailDeliveryRecorder');
    const recordSent = (messageId: string, email: string, kind = NOTICE) =>
      recorder().record({ messageId, recipient: email, kind, status: 'sent', subject: `${S} subject` });

    it('finishes a claimed or finished notice without sending it, sends one whose job was lost, and leaves one being sent alone', async () => {
      const finished = await waiting('pass-finished', { createdAt: HOURS_AGO(3), finishedAt: HOURS_AGO(2) });
      const claimed = await waiting('pass-claimed', { createdAt: HOURS_AGO(3), claimedAt: HOURS_AGO(2) });
      const lost = await waiting('pass-lost', { createdAt: HOURS_AGO(3) });
      const sending = await waiting('pass-sending', { createdAt: HOURS_AGO(3), claimedAt: new Date() });
      const fresh = await waiting('pass-fresh');
      // The claimed one went out before its attempt stopped: its record still names the address.
      await recordSent(messageOf(claimed.id), claimed.email);

      await expect(notices().reconcile()).resolves.toEqual({ handled: 3, failed: 0 });

      expect(noticesTo(finished.email)).toEqual([]);
      expect(noticesTo(claimed.email)).toEqual([]);
      expect(noticesTo(lost.email)).toHaveLength(1);
      expect(noticesTo(sending.email)).toEqual([]);
      expect(noticesTo(fresh.email)).toEqual([]);
      for (const done of [finished, claimed, lost]) expect(await queued(done.email)).toEqual([]);
      await expectAddressGone(claimed.email, [messageOf(claimed.id)]);
      await expectAddressGone(lost.email, [messageOf(lost.id)]);
      expect(await queued(sending.email)).toHaveLength(1);
      expect(await queued(fresh.email)).toHaveLength(1);

      // Its own job taken again does not send a claimed notice either.
      await expect(notices().deliver(sending.id)).resolves.toBe('gone');
      expect(noticesTo(sending.email)).toEqual([]);
      expect(await queued(sending.email)).toHaveLength(1);
    });

    it('while the newsletter is off the daily run leaves no address in the queue or the delivery log, and sends nothing (#3915)', async () => {
      const fresh = await waiting('off-fresh');
      const finished = await waiting('off-finished', { finishedAt: new Date() });
      const claimed = await waiting('off-claimed', { createdAt: HOURS_AGO(3), claimedAt: HOURS_AGO(2) });
      const sending = await waiting('off-sending', { claimedAt: new Date() });
      for (const gone of [finished, claimed]) await recordSent(messageOf(gone.id), gone.email);
      const warn = vi.spyOn(h.app.log, 'warn');

      await withModuleOff('newsletter', 'deactivated', () => runErasuresWhileOff(h));

      expect(warn).not.toHaveBeenCalled();
      for (const gone of [fresh, finished, claimed]) {
        expect(await queued(gone.email)).toEqual([]);
        expect(noticesTo(gone.email)).toEqual([]);
      }
      for (const gone of [finished, claimed]) await expectAddressGone(gone.email, [messageOf(gone.id)]);
      // An attempt took this one a moment ago and finishes it itself.
      expect(await queued(sending.email)).toHaveLength(1);

      await sql(`update newsletter_erasure_notices set claimed_at = ? where id = ?`, [HOURS_AGO(2), sending.id]);
      await withModuleOff('newsletter', 'deactivated', () => runErasuresWhileOff(h));
      expect(await queued(sending.email)).toEqual([]);
    });

    it('goes on past a notice whose clean-up fails, and finishes it on the next pass', async () => {
      const failing = await waiting('pass-failing', { createdAt: HOURS_AGO(3), finishedAt: HOURS_AGO(2) });
      const next = await waiting('pass-next', { createdAt: HOURS_AGO(3) });
      const port = deliveryErasure();
      const scrub = port.anonymizeForMessage.bind(port);
      const spy = vi.spyOn(port, 'anonymizeForMessage').mockImplementation(async (messageId) => {
        if (messageId === messageOf(failing.id)) throw Object.assign(new Error('connection terminated'), { code: '57P01' });
        return scrub(messageId);
      });

      await expect(notices().reconcile()).resolves.toEqual({ handled: 2, failed: 1 });
      expect(noticesTo(next.email)).toHaveLength(1);
      expect(await queued(next.email)).toEqual([]);
      expect(await queued(failing.email)).toHaveLength(1);

      spy.mockRestore();
      await notices().reconcile();
      expect(await queued(failing.email)).toEqual([]);
      expect(noticesTo(failing.email)).toEqual([]);
    });

    it('a clean-up that fails after the send does not fail the delete, and the notice is not sent again', async () => {
      const email = address('dispatch-fails');
      const { id } = await subscriber({ email });
      const port = deliveryErasure();
      const spy = vi.spyOn(port, 'anonymizeForMessage').mockRejectedValue(Object.assign(new Error('connection terminated'), { code: '57P01' }));

      const res = await operatorDelete(id);
      expect(res.statusCode, res.body).toBe(204);
      expect(await exists(id)).toBe(false);
      expect(noticesTo(email)).toHaveLength(1);
      const [row] = await queued(email);
      expect(row).toMatchObject({ email });
      expect(row!['claimed_at'] ?? row!['finished_at']).not.toBeNull();

      spy.mockRestore();
      // Overdue now: as the next day's pass finds it.
      await sql(`update newsletter_erasure_notices set created_at = ?, claimed_at = coalesce(claimed_at, ?) where email = ?`, [HOURS_AGO(3), HOURS_AGO(2), email]);
      await notices().reconcile();
      expect(noticesTo(email)).toHaveLength(1);
      await expectAddressGone(email, noticesTo(email).map((notice) => notice.messageId));
    });

    it('takes the address out of its own message’s delivery records only', async () => {
      const email = address('other-message');
      const other = `${S}-other-message-${RUN}`;
      await recordSent(other, email, 'order_confirmation');
      const { id } = await subscriber({ email });

      expect((await operatorDelete(id)).statusCode).toBe(204);

      await expectAddressGone(email, noticesTo(email).map((notice) => notice.messageId));
      const [kept] = await deliveriesOf([other]);
      expect(kept).toMatchObject({ recipient: email, subject: `${S} subject`, kind: 'order_confirmation' });
    });

    it('a notice already waiting for the address keeps the later of the two dates, and no second one is queued', async () => {
      const earlier = await waiting('kept-until-earlier', { keptUntil: new Date('2027-01-01T00:00:00Z') });
      const a = await subscriber({ email: earlier.email });
      expect((await operatorDelete(a.id)).statusCode).toBe(204);
      const stored = latestDeleteAfter(await proofs(a.consents));
      expect(stored.getTime()).toBeGreaterThan(new Date('2027-01-01T00:00:00Z').getTime());
      const [row] = await queued(earlier.email);
      expect(row).toMatchObject({ id: earlier.id });
      expect(new Date(row!['kept_until'] as string).getTime()).toBe(stored.getTime());
      const [entry] = await auditOf('newsletter_subscriber.delete', a.id);
      expect(entry!.state_after).toMatchObject({ archived: 1, notices: 0 });
      expect(noticesTo(earlier.email)).toEqual([]);

      const later = await waiting('kept-until-later', { keptUntil: new Date('2099-01-01T00:00:00Z') });
      const b = await subscriber({ email: later.email });
      expect((await operatorDelete(b.id)).statusCode).toBe(204);
      const [kept] = await queued(later.email);
      expect(new Date(kept!['kept_until'] as string).toISOString()).toBe('2099-01-01T00:00:00.000Z');
    });
  });
});
