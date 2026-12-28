import { inspect } from 'node:util';
// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { z } from 'zod';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { GIVES_MARKETING_CONSENT, newsletterConfirmationEmail, newsletterConsentDeps } from '../../helpers/newsletter-consents.js';
import { SalesChannelMembershipService } from '../../../src/kernel/sales-channels/sales-channel-membership.service.js';
import { EventBus } from '@endora-commerce/platform/events';
import { makeDeleteConsentDefinitionCommand } from '../../../../packages/modules/newsletter/dist/backend/commands/consent-definition.commands.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import type { ConfirmationEmailJob, NewsletterConfirmationEmail } from '../../../../packages/modules/newsletter/dist/backend/services/confirmation-email.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterSubscriberService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber.service.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterCustomField, NewsletterSubscriber, NewsletterSubscriberTag, NewsletterTag } from '../../helpers/package-entities.js';

/** Minimal SettingsService stub returning the opt-in mode + TTL for the tests. */
class FakeSettings {
  mode: 'single' | 'double' = 'double';
  async get<T>(code: string, _channelId: string, schema: z.ZodType<T>): Promise<T> {
    if (code === 'newsletter.opt_in_mode') return schema.parse(this.mode);
    if (code === 'newsletter.confirm_ttl_hours') return schema.parse(168);
    return schema.parse('' as unknown);
  }
}

describe('newsletter subscribe/confirm (US1)', () => {
  let db: TestDb;
  let settings: FakeSettings;
  let mailer: InMemoryMailer;
  let service: NewsletterSubscriberService;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    settings = new FakeSettings();
    mailer = new InMemoryMailer();
    const tokens = new NewsletterTokenHelper('test-secret');
    const optIn = new NewsletterOptInService(settings as unknown as SettingsService, tokens);
    service = new NewsletterSubscriberService({
      emFactory: () => db.em(),
      optIn,
      // The real read port, over this transaction's own `customer_accounts`: no
      // account has any address of this file, so every subscriber here is nobody's.
      customerAccounts: customerAccountPortsFor(() => db.em()).read,
      confirmationEmail: newsletterConfirmationEmail(() => db.em(), optIn, mailer),
      commandBus: newsletterTestCommandBus(() => db.em()),
      ...newsletterConsentDeps(() => db.em()),
    });
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  /** Follows the link of the sign-up that waits. */
  const followLink = async (email: string): Promise<{ ok: boolean }> => {
    db.em().clear();
    const { id, pendingSignup } = await db.em().findOneOrFail(NewsletterSubscriber, { email });
    return service.confirm(id, pendingSignup?.id ?? null);
  };

  it('double opt-in creates a pending subscriber and sends a confirmation email', async () => {
    settings.mode = 'double';
    const res = await service.subscribe({ email: 'a@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    expect(res.status).toBe('pending');
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toBe('a@example.com');

    const sub = await db.em().findOneOrFail(NewsletterSubscriber, { email: 'a@example.com' });
    expect(sub.status).toBe('pending');

    await followLink('a@example.com');
    db.em().clear();
    const confirmed = await db.em().findOneOrFail(NewsletterSubscriber, { email: 'a@example.com' });
    expect(confirmed.status).toBe('active');
    expect(confirmed.confirmedAt).not.toBeNull();
  });

  describe('a public form under double opt-in', () => {
    const tokens = new NewsletterTokenHelper('test-secret');
    const signUp = (email: string, consents = GIVES_MARKETING_CONSENT) =>
      service.signUp({ email, salesChannelId: null, consents });
    /** The claims of the link in the e-mail sent last. */
    const lastLink = async (count: number) => {
      await vi.waitFor(() => expect(mailer.sent).toHaveLength(count));
      return tokens.verify(new URL(/http\S+/.exec(mailer.sent.at(-1)!.text)![0]).searchParams.get('token')!, 'confirm')!;
    };
    const row = async (email: string) => {
      db.em().clear();
      return db.em().findOneOrFail(NewsletterSubscriber, { email });
    };

    it('answers the same for a new, a subscribed and an unsubscribed address, and follows the newest link only', async () => {
      const email = 'public-again@example.com';
      expect(await signUp(email)).toEqual({ status: 'pending' });
      const first = await lastLink(1);
      expect(await service.confirm(first.id, first.signupId)).toEqual({ ok: true });
      const subscribed = await row(email);

      expect(await signUp(email)).toEqual({ status: 'pending' });
      const second = await lastLink(2);
      expect(await row(email)).toMatchObject({ status: 'active', consentAt: subscribed.consentAt });
      expect(await service.confirm(second.id, second.signupId)).toEqual({ ok: true });
      // The same consent text: nothing to record.
      expect(await row(email)).toMatchObject({ status: 'active', consentAt: subscribed.consentAt });
      expect((await row(email)).pendingSignup ?? null).toBeNull();

      await service.unsubscribe(subscribed.id);
      expect(await signUp(email)).toEqual({ status: 'pending' });
      const third = await lastLink(3);
      expect(await row(email)).toMatchObject({ status: 'pending', confirmedAt: subscribed.confirmedAt });
      for (const old of [first, second]) expect(await service.confirm(old.id, old.signupId)).toEqual({ ok: false });
      expect((await row(email)).status).toBe('pending');
      expect(await service.confirm(third.id, third.signupId)).toEqual({ ok: true });
      expect(await row(email)).toMatchObject({ status: 'active' });
    });

    it('sends nothing to an address that bounced, and answers the same', async () => {
      const email = 'public-bounced@example.com';
      await signUp(email);
      const link = await lastLink(1);
      await service.confirm(link.id, link.signupId);
      await service.suppress(email, 'bounce');
      expect(await signUp(email)).toEqual({ status: 'pending' });
      expect(await row(email)).toMatchObject({ status: 'deactivated' });
      expect(mailer.sent).toHaveLength(1);
    });

    it("sends an operator's entry its e-mail after the address had its five", async () => {
      const email = 'public-five@example.com';
      for (let n = 0; n < 6; n += 1) await service.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
      expect(mailer.sent).toHaveLength(5);
      const { status } = await service.subscribe({ email, salesChannelId: null, entry: 'operator', consents: GIVES_MARKETING_CONSENT });
      expect(status).toBe('pending');
      expect(mailer.sent).toHaveLength(6);
    });

    it('does not wait for the e-mail, nor fail with it', async () => {
      vi.spyOn(mailer, 'send').mockReturnValueOnce(new Promise(() => {}));
      expect(await signUp('slow-mail@example.com')).toEqual({ status: 'pending' });
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(mailer, 'send').mockRejectedValueOnce(new Error('mail server down'));
      expect(await signUp('no-mail@example.com')).toEqual({ status: 'pending' });
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      warn.mockRestore();
    });
  });

  describe('the confirmation e-mail on its queue (issue #3155)', () => {
    let jobs: ConfirmationEmailJob[];
    let email: NewsletterConfirmationEmail;
    let queued: NewsletterSubscriberService;
    let enqueue: (job: ConfirmationEmailJob) => Promise<unknown>;

    beforeEach(() => {
      jobs = [];
      enqueue = async (job) => jobs.push(job);
      const optIn = new NewsletterOptInService(settings as unknown as SettingsService, new NewsletterTokenHelper('test-secret'));
      email = newsletterConfirmationEmail(() => db.em(), optIn, mailer);
      queued = new NewsletterSubscriberService({
        emFactory: () => db.em(),
        optIn,
        customerAccounts: customerAccountPortsFor(() => db.em()).read,
        confirmationEmail: email,
        enqueueConfirmation: (job) => enqueue(job),
        commandBus: newsletterTestCommandBus(() => db.em()),
        ...newsletterConsentDeps(() => db.em()),
      });
    });

    const signUp = async (address: string, tags?: string[]) => {
      const before = jobs.length;
      expect(await queued.signUp({ email: address, salesChannelId: null, consents: GIVES_MARKETING_CONSENT, ...(tags ? { customFields: { note: tags.join() } } : {}) })).toEqual({ status: 'pending' });
      await vi.waitFor(() => expect(jobs).toHaveLength(before + 1));
      db.em().clear();
      return jobs.at(-1)!;
    };

    it('queues ids and no address, sends nothing by itself, and sends the same link at every attempt', async () => {
      const job = await signUp('queue-retry@example.com');
      expect(mailer.sent).toHaveLength(0);
      expect(JSON.stringify(job)).not.toContain('queue-retry');
      expect(Object.keys(job).sort()).toEqual(['expiresAt', 'language', 'salesChannelId', 'signupId', 'subscriberId']);

      const send = vi.spyOn(mailer, 'send').mockRejectedValueOnce(new Error('mail server down'));
      await expect(email.deliver(job)).rejects.toThrow('the confirmation e-mail was not sent: Error');
      const recordSent = vi.fn(async () => undefined);
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60_000 });
      try {
        expect(await email.deliver(job, { alreadySent: false, recordSent })).toEqual({ status: 'sent' });
      } finally {
        vi.useRealTimers();
      }
      const [refused, sent] = send.mock.calls.map(([message]) => message);
      expect(sent).toEqual(refused);
      expect(recordSent).toHaveBeenCalledTimes(1);
      // The one sign-up is one of the address's five, however often it was tried.
      expect((await db.em().findOneOrFail(NewsletterSubscriber, { id: job.subscriberId })).confirmationSends).toHaveLength(1);
      expect(await email.deliver(job, { alreadySent: true, recordSent })).toEqual({ status: 'already_sent' });
      expect(mailer.sent).toHaveLength(1);
    });

    it.each([
      ['confirmed', async (job: ConfirmationEmailJob) => void (await queued.confirm(job.subscriberId, job.signupId))],
      ['ended by an unsubscribe', async (job: ConfirmationEmailJob) => void (await queued.unsubscribe(job.subscriberId))],
      ['of an address that bounced', async (_job: ConfirmationEmailJob, address: string) => queued.suppress(address, 'bounce')],
      ['of a deleted subscriber', async (job: ConfirmationEmailJob) => void (await db.em().nativeDelete(NewsletterSubscriber, { id: job.subscriberId }))],
    ])('sends nothing for a sign-up %s meanwhile', async (_name, meanwhile) => {
      const address = 'queue-over@example.com';
      const job = await signUp(address);
      await meanwhile(job, address);
      db.em().clear();
      expect(await email.deliver(job)).toEqual({ status: 'not_due' });
      expect(mailer.sent).toHaveLength(0);
    });

    it('sends the e-mail of the newer sign-up only, and none whose link has expired', async () => {
      const older = await signUp('queue-newer@example.com');
      const newer = await signUp('queue-newer@example.com', ['another']);
      expect(newer.signupId).not.toBe(older.signupId);
      expect(await email.deliver(older)).toEqual({ status: 'not_due' });
      expect(await email.deliver({ ...newer, expiresAt: Math.floor(Date.now() / 1000) - 1 })).toEqual({ status: 'not_due' });
      expect(await email.deliver(newer)).toEqual({ status: 'sent' });
      expect(mailer.sent).toHaveLength(1);
    });

    it('names a refused e-mail by its code and status, never by its address, to the queue and in the log', async () => {
      const job = await signUp('queue-secret@example.com');
      const refusal = Object.assign(new Error('all recipients were rejected: 550 <queue-secret@example.com>'), { code: 'EENVELOPE', responseCode: 550 });
      vi.spyOn(mailer, 'send').mockRejectedValue(refusal);
      const kept = await email.deliver(job).catch((err: unknown) => err as Error);
      expect(kept).toMatchObject({ message: 'the confirmation e-mail was not sent: Error, code EENVELOPE, SMTP status 550', permanent: true });
      // Its message, stack and cause.
      expect(inspect(kept)).not.toContain('queue-secret');

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        enqueue = async () => { throw new Error('queue refused'); };
        await queued.signUp({ email: 'queue-secret-2@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
        await vi.waitFor(() => expect(inspect(warn.mock.calls)).toContain('SMTP status 550'));
        expect(inspect(warn.mock.calls, { depth: null })).not.toContain('queue-secret');
      } finally {
        warn.mockRestore();
      }
    });

    it('sends the e-mail in place when the queue refuses the job, and waits for no queue', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      enqueue = async () => { throw new Error('queue refused'); };
      await queued.subscribe({ email: 'queue-refused@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
      await vi.waitFor(() => expect(mailer.sent).toHaveLength(1));
      warn.mockRestore();
      enqueue = () => new Promise(() => {});
      expect(await queued.subscribe({ email: 'queue-silent@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT })).toEqual({ status: 'pending' });
    });
  });

  it('single opt-in activates immediately with no confirmation email', async () => {
    settings.mode = 'single';
    const res = await service.subscribe({ email: 'b@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    expect(res.status).toBe('active');
    expect(mailer.sent).toHaveLength(0);
  });

  it('re-subscribing the same email merges tags + custom fields without duplicating', async () => {
    settings.mode = 'single';
    const em = db.em();
    em.create(NewsletterTag, { code: 'promotions', name: 'Promotions' });
    em.create(NewsletterCustomField, { key: 'city', label: 'City', type: 'text' });
    await em.flush();

    await service.subscribe({
      email: 'c@example.com',
      salesChannelId: null,
      tags: ['promotions'],
      consents: GIVES_MARKETING_CONSENT,
    });
    await service.subscribe({
      email: 'c@example.com',
      salesChannelId: null,
      customFields: { city: 'Kraków', unknown: 'ignored' },
      consents: GIVES_MARKETING_CONSENT,
    });

    db.em().clear();
    const subs = await db.em().find(NewsletterSubscriber, { email: 'c@example.com' });
    expect(subs).toHaveLength(1);
    expect(subs[0]?.customFields).toEqual({ city: 'Kraków' });
    const tagLinks = await db.em().find(NewsletterSubscriberTag, { subscriberId: subs[0]!.id });
    expect(tagLinks).toHaveLength(1);
  });

  it('unsubscribe sets status + writes a suppression and is idempotent', async () => {
    settings.mode = 'single';
    await service.subscribe({ email: 'd@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    const sub = await db.em().findOneOrFail(NewsletterSubscriber, { email: 'd@example.com' });

    await service.unsubscribe(sub.id, 'too many emails');
    await service.unsubscribe(sub.id, 'again');

    db.em().clear();
    const after = await db.em().findOneOrFail(NewsletterSubscriber, { email: 'd@example.com' });
    expect(after.status).toBe('unsubscribed');
    expect(after.unsubscribeReason).toBe('too many emails');
  });

  // `specs/196-newsletter-consents/` T075 — the records, `consentAt` and
  // `first_granted_at` (FR-002, FR-010, FR-012, FR-013).
  describe('consent records (feature 196)', () => {
    type RecordRow = { code: string; language: string; source: string; granted_at: Date; withdrawn_at: Date | null; text: unknown };

    async function records(email: string): Promise<RecordRow[]> {
      const rows = (await db.em().execute(
        `select c.code, c.language, c.source, c.granted_at, c.withdrawn_at, c.text
           from newsletter_subscriber_consents c join newsletter_subscribers s on s.id = c.subscriber_id
          where s.email = ? order by c.granted_at, c.code`,
        [email],
      )) as RecordRow[];
      // A raw read answers timestamps as text.
      return rows.map((row) => ({
        ...row,
        granted_at: new Date(row.granted_at),
        withdrawn_at: row.withdrawn_at === null ? null : new Date(row.withdrawn_at),
      }));
    }

    async function subscriberRow(email: string): Promise<NewsletterSubscriber> {
      db.em().clear();
      return db.em().findOneOrFail(NewsletterSubscriber, { email });
    }

    /** Within this test's transaction only: the seeded default stops being required. */
    async function requireNothing(): Promise<void> {
      await db.em().execute(`update newsletter_consent_definitions set required = false where required = true`);
    }

    it('refuses a submission missing the seeded required default and writes no subscriber (FR-008)', async () => {
      await expect(
        service.subscribe({ email: 'r194@example.com', salesChannelId: null, consents: { ...GIVES_MARKETING_CONSENT, codes: [] } }),
      ).rejects.toMatchObject({
        statusCode: 422,
        code: 'NEWSLETTER_CONSENT_REQUIRED',
        details: { missingConsentCodes: ['newsletter_marketing'] },
      });
      expect(await db.em().count(NewsletterSubscriber, { email: 'r194@example.com' })).toBe(0);
      expect(mailer.sent).toHaveLength(0);
    });

    it('accepts and records nothing when no required definition applies (US1-6)', async () => {
      await requireNothing();
      settings.mode = 'single';
      expect(
        await service.subscribe({ email: 'n194@example.com', salesChannelId: null, consents: { ...GIVES_MARKETING_CONSENT, codes: [] } }),
      ).toEqual({ status: 'active' });
      expect(await records('n194@example.com')).toEqual([]);
      expect((await subscriberRow('n194@example.com')).consentAt ?? null).toBeNull();
    });

    it('keeps consentAt at the latest recorded grant, untouched by a submission that records none, and appends records (FR-012)', async () => {
      await requireNothing();
      settings.mode = 'single';
      const email = 'k194@example.com';
      await service.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
      const first = (await records(email))[0]!.granted_at;
      expect((await subscriberRow(email)).consentAt).toEqual(first);

      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.subscribe({ email, salesChannelId: null, consents: { ...GIVES_MARKETING_CONSENT, codes: [] } });
      expect((await subscriberRow(email)).consentAt).toEqual(first);

      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
      const all = await records(email);
      expect(all).toHaveLength(2);
      expect(all[1]!.granted_at.getTime()).toBeGreaterThan(first.getTime());
      expect((await subscriberRow(email)).consentAt).toEqual(all[1]!.granted_at);
    });

    it('writes the records when the link is followed under double opt-in, with the time and the text of the sign-up (FR-013)', async () => {
      settings.mode = 'double';
      const email = 'd194@example.com';
      const before = new Date();
      await service.subscribe({ email, salesChannelId: null, consents: { ...GIVES_MARKETING_CONSENT, language: 'pl-PL', source: 'cms-block' } });
      const signedUp = new Date();
      const pending = await subscriberRow(email);
      expect(pending.status).toBe('pending');
      expect(pending.consentAt ?? null).toBeNull();
      expect(await records(email)).toEqual([]);

      await new Promise((resolve) => setTimeout(resolve, 5));
      expect(await followLink(email)).toEqual({ ok: true });
      const confirmed = await subscriberRow(email);
      const written = await records(email);
      expect(confirmed.status).toBe('active');
      expect(confirmed.confirmedAt!.getTime()).toBeGreaterThan(signedUp.getTime());
      expect(written).toMatchObject([{ code: 'newsletter_marketing', language: 'pl-PL', source: 'cms-block', withdrawn_at: null }]);
      expect(confirmed.consentAt).toEqual(written[0]!.granted_at);
      expect(written[0]!.granted_at.getTime()).toBeGreaterThanOrEqual(before.getTime());
      expect(written[0]!.granted_at.getTime()).toBeLessThanOrEqual(signedUp.getTime());
    });

    it.each(['pending', 'unsubscribed', 'deactivated'] as const)(
      'records a confirmed consent of an address that was %s, also when its text is the one given before',
      async (status) => {
        settings.mode = 'double';
        const email = `again-${status}@example.com`;
        await service.subscribe({ email, salesChannelId: null, entry: 'operator', consents: { ...GIVES_MARKETING_CONSENT, source: 'admin' } });
        const [first] = await records(email);
        // `deactivated` keeps the first record in force, as `pending` does; an unsubscribe withdraws it.
        if (status === 'unsubscribed') await service.unsubscribe((await subscriberRow(email)).id);
        else await db.em().nativeUpdate(NewsletterSubscriber, { email }, { status });
        db.em().clear();

        await new Promise((resolve) => setTimeout(resolve, 5));
        await service.signUp({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
        expect(await records(email)).toHaveLength(1);
        expect(await followLink(email)).toEqual({ ok: true });
        const written = await records(email);
        expect(written.map((record) => record.source)).toEqual(['admin', GIVES_MARKETING_CONSENT.source]);
        expect(written[1]!.granted_at.getTime()).toBeGreaterThan(first!.granted_at.getTime());
        expect((await subscriberRow(email)).consentAt).toEqual(written[1]!.granted_at);
      },
    );

    it('stores the default-language text and language when the requested language has none', async () => {
      settings.mode = 'single';
      // Reviewed, so that its text is shown as stored (issue #3179).
      await db.em().execute(`update newsletter_consent_definitions set reviewed_at = now() where code = 'newsletter_marketing'`);
      const email = 'l194@example.com';
      await service.subscribe({ email, salesChannelId: null, consents: { ...GIVES_MARKETING_CONSENT, language: 'de-DE' } });
      const [row] = await records(email);
      expect(row!.language).toBe('en-US');
      const [definition] = (await db.em().execute(
        `select texts -> 'en-US' as text from newsletter_consent_definitions where code = 'newsletter_marketing'`,
      )) as Array<{ text: unknown }>;
      expect(row!.text).toEqual(definition!.text);
    });

    it("keeps the page's channel and its language, and neither when the channel does not have it (issue #3176)", async () => {
      settings.mode = 'single';
      const channelId = '31760000-0000-4000-8000-000000000001';
      const optIn = new NewsletterOptInService(settings as unknown as SettingsService, new NewsletterTokenHelper('test-secret'));
      const withChannel = new NewsletterSubscriberService({
        emFactory: () => db.em(),
        optIn,
        customerAccounts: customerAccountPortsFor(() => db.em()).read,
        confirmationEmail: newsletterConfirmationEmail(() => db.em(), optIn, mailer),
        commandBus: newsletterTestCommandBus(() => db.em()),
        channelById: async () => ({
          defaultLanguage: 'en-US',
          languages: ['en-US', 'pl-PL'],
          prefixDefaultLanguage: false,
        }),
        ...newsletterConsentDeps(() => db.em()),
      });
      const signUp = async (email: string, language: string, named: string | null = channelId) => {
        await withChannel.subscribe({ email, salesChannelId: null, consents: { ...GIVES_MARKETING_CONSENT, language, channelId: named } });
        const [consent] = (await db.em().execute(
          `select c.sales_channel_id from newsletter_subscriber_consents c join newsletter_subscribers s on s.id = c.subscriber_id where s.email = ?`,
          [email],
        )) as Array<{ sales_channel_id: string | null }>;
        return { language: (await subscriberRow(email)).language ?? null, channel: consent!.sales_channel_id };
      };
      expect(await signUp('c3176-pl@example.com', 'pl')).toEqual({ language: 'pl-PL', channel: channelId });
      expect(await signUp('c3176-de@example.com', 'de-DE')).toEqual({ language: null, channel: channelId });
      // Resolved for the default channel, which nobody named.
      expect(await signUp('c3176-none@example.com', 'en-US', null)).toEqual({ language: 'en-US', channel: null });
    });

    it('stamps first_granted_at once and a granted definition can no longer be deleted (FR-002)', async () => {
      settings.mode = 'single';
      await db.em().execute(`update newsletter_consent_definitions set first_granted_at = null where code = 'newsletter_marketing'`);
      await service.subscribe({ email: 'g194@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
      const [stamped] = (await db.em().execute(
        `select id, first_granted_at from newsletter_consent_definitions where code = 'newsletter_marketing'`,
      )) as Array<{ id: string; first_granted_at: Date | null }>;
      expect(stamped!.first_granted_at).not.toBeNull();

      await new Promise((resolve) => setTimeout(resolve, 5));
      await service.subscribe({ email: 'g194-2@example.com', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
      const [again] = (await db.em().execute(
        `select first_granted_at from newsletter_consent_definitions where code = 'newsletter_marketing'`,
      )) as Array<{ first_granted_at: Date }>;
      expect(again!.first_granted_at).toEqual(stamped!.first_granted_at);

      const membership = new SalesChannelMembershipService(() => db.em(), new EventBus());
      await expect(
        newsletterTestCommandBus(() => db.em()).run(
          makeDeleteConsentDefinitionCommand(
            { id: stamped!.id },
            { membership, defaultLanguage: 'en-US', knownLanguages: ['en-US', 'pl-PL'] },
          ),
        ),
      ).rejects.toMatchObject({ statusCode: 409, code: 'NEWSLETTER_CONSENT_GRANTED' });
    });
  });
});
