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
    /** One consent each; `withdrawnAt` set ends it as an unsubscribe. */
    readonly consents?: ReadonlyArray<{ readonly withdrawnAt?: Date | null; readonly code?: string }>;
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
          consent.code ?? 'newsletter_marketing',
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
    sql(`select state_after from audit_log_entries where action = ? and object_id = ? order by created_at`, [action, objectId]);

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
    const { id, consents } = await subscriber({ email, consents: [{}, { code: 'b_terms', withdrawnAt }] });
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
    expect(withdrawn).toMatchObject({ purpose_code: 'b_terms', ending: 'unsubscribed' });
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
    const b = await subscriber({ email: second, owner: account, language: 'en-US', consents: [{}, { code: 'b_terms' }] });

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

  it('without a usable key the subscriber is deleted, nothing is archived, the entry says why, and no notice goes out', async () => {
    for (const [label, key, reason] of [
      ['no-key', '', 'no_encryption_key'],
      ['bad-key', 'not-a-key', 'encryption_key_unusable'],
    ] as const) {
      vi.stubEnv(KEY, key);
      const email = address(label);
      const { id, consents } = await subscriber({ email, consents: [{}, { code: 'b_terms' }] });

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

  it('the delete dialog is told beforehand whether a proof will be kept', async () => {
    const ask = async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/subscribers/deletion-proof', cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      return subscriberDeletionProofSchema.parse(res.json().data);
    };
    expect(await ask()).toEqual({ proofKept: true });
    vi.stubEnv(KEY, '');
    expect(await ask()).toEqual({ proofKept: false });
    vi.stubEnv(KEY, 'not-a-key');
    expect(await ask()).toEqual({ proofKept: false });

    const anonymous = await h.app.inject({ method: 'GET', url: '/api/v1/admin/newsletter/subscribers/deletion-proof' });
    expect([401, 403]).toContain(anonymous.statusCode);
  });
});
