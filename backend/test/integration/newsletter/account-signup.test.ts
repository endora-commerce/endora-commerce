// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { z } from 'zod';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { GIVES_MARKETING_CONSENT, newsletterConsentDeps } from '../../helpers/newsletter-consents.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterSubscriberService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber.service.js';
import { NewsletterSelfService } from '../../../../packages/modules/newsletter/dist/backend/services/self.service.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { CustomerAccount, NewsletterSubscriber, NewsletterSubscriberTag, NewsletterTag, Organization } from '../../helpers/package-entities.js';

/** Minimal SettingsService stub returning the opt-in mode + TTL for the tests. */
class FakeSettings {
  mode: 'single' | 'double' = 'double';
  async get<T>(code: string, _channelId: string, schema: z.ZodType<T>): Promise<T> {
    if (code === 'newsletter.opt_in_mode') return schema.parse(this.mode);
    if (code === 'newsletter.confirm_ttl_hours') return schema.parse(168);
    return schema.parse('' as unknown);
  }
}

/**
 * Who a sign-up entered by a customer account belongs to. A new address, or one
 * still waiting for its first confirmation, is the account's at once. One that
 * is subscribed already is linked only when the account has shown that the
 * address is its own: by its verified e-mail, or by the link in the confirmation.
 */
describe('a newsletter sign-up of a customer account', () => {
  const tokens = new NewsletterTokenHelper('test-secret');
  let db: TestDb;
  let settings: FakeSettings;
  let mailer: InMemoryMailer;
  let service: NewsletterSubscriberService;
  let self: NewsletterSelfService;
  let channelId: string;
  let seq = 0;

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
    const consents = newsletterConsentDeps(() => db.em());
    service = new NewsletterSubscriberService({
      emFactory: () => db.em(),
      optIn: new NewsletterOptInService(settings as unknown as SettingsService, tokens),
      customerAccounts: customerAccountPortsFor(() => db.em()).read,
      links: {
        confirm: (t) => `http://x/confirm?token=${t}`,
        unsubscribe: (t) => `http://x/unsubscribe?token=${t}`,
      },
      mailer,
      commandBus: newsletterTestCommandBus(() => db.em()),
      ...consents,
    });
    self = new NewsletterSelfService(() => db.em(), service);
    channelId = (await consents.resolveDefaultChannelId())!;
    db.em().create(NewsletterTag, { code: 'signup-offers', name: 'Offers' });
    await db.em().flush();
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  async function account(verified = false): Promise<{ id: string; organizationId: string; email: string }> {
    const em = db.em();
    seq += 1;
    const organization = em.create(Organization, {
      name: 'Newsletter sign-up org',
      taxId: `PLNLSGN${seq}${String(Date.now()).slice(-7)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Zapisu 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
    });
    await em.persist(organization).flush();
    const email = `signup-${seq}-${Date.now()}@example.com`;
    const row = em.create(CustomerAccount, {
      organizationId: organization.id,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Sign',
      lastName: 'Up',
      emailVerifiedAt: verified ? new Date() : null,
    });
    await em.persist(row).flush();
    return { id: row.id, organizationId: organization.id, email };
  }

  const register = (of: { id: string; email: string }) =>
    self.subscribe(of.email, of.id, {
      consents: ['newsletter_marketing'],
      tags: ['signup-offers'],
      channelId,
      source: 'registration',
    });

  /** Somebody signed the address up through a public form and, unless told otherwise, followed the link. */
  async function subscribedBefore(email: string, confirmed = true): Promise<void> {
    await service.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    if (confirmed && settings.mode === 'double') await service.confirm((await row(email)).id);
  }

  async function row(email: string): Promise<NewsletterSubscriber> {
    db.em().clear();
    const found = await db.em().findOneOrFail(NewsletterSubscriber, { email });
    // The ORM answers `undefined` for an empty column.
    found.customerAccountId ??= null;
    found.organizationId ??= null;
    found.pendingSignup ??= null;
    return found;
  }

  async function follow(count: number): Promise<{ ok: boolean }> {
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(count));
    const url = new URL(/http\S+/.exec(mailer.sent.at(-1)!.text)![0]);
    const claims = tokens.verify(url.searchParams.get('token')!, 'confirm')!;
    return service.confirm(claims.id, claims.signupId ?? null);
  }

  const sources = async (subscriberId: string): Promise<string[]> =>
    (
      (await db
        .em()
        .execute(`select source from newsletter_subscriber_consents where subscriber_id = ? order by created_at, source`, [
          subscriberId,
        ])) as Array<{ source: string }>
    ).map((record) => record.source);

  const tagsOf = (subscriberId: string): Promise<number> => db.em().count(NewsletterSubscriberTag, { subscriberId });

  it.each(['single', 'double'] as const)('links a new address at once (%s opt-in)', async (mode) => {
    settings.mode = mode;
    const buyer = await account();
    await register(buyer);
    const subscriber = await row(buyer.email);
    expect(subscriber).toMatchObject({
      status: mode === 'single' ? 'active' : 'pending',
      customerAccountId: buyer.id,
      organizationId: buyer.organizationId,
      source: 'registration',
      salesChannelId: channelId,
    });
    expect(await sources(subscriber.id)).toEqual(['registration']);
  });

  it('links an address that still waits for its first confirmation', async () => {
    const buyer = await account();
    await subscribedBefore(buyer.email, false);
    await register(buyer);
    expect(await row(buyer.email)).toMatchObject({ status: 'pending', customerAccountId: buyer.id });
  });

  it('double opt-in: a subscribed address stays as it is, and the link in the e-mail brings the account, consents and tags', async () => {
    const buyer = await account();
    await subscribedBefore(buyer.email);
    await db
      .em()
      .execute(`update newsletter_subscriber_consents set text = '{"type":"doc","content":[]}'::jsonb where subscriber_id = ?`, [
        (await row(buyer.email)).id,
      ]);
    await register(buyer);

    const waiting = await row(buyer.email);
    expect(waiting).toMatchObject({ status: 'active', customerAccountId: null, organizationId: null });
    expect(await tagsOf(waiting.id)).toBe(0);
    expect(await sources(waiting.id)).toEqual(['storefront']);

    expect(await follow(2)).toEqual({ ok: true });
    expect(await row(buyer.email)).toMatchObject({
      status: 'active',
      customerAccountId: buyer.id,
      organizationId: buyer.organizationId,
      pendingSignup: null,
    });
    expect(await tagsOf(waiting.id)).toBe(1);
    expect(await sources(waiting.id)).toEqual(['storefront', 'registration']);
  });

  it('double opt-in: an unsubscribed address is linked by the link too', async () => {
    const buyer = await account();
    await subscribedBefore(buyer.email);
    await service.unsubscribe((await row(buyer.email)).id);
    await register(buyer);
    expect(await row(buyer.email)).toMatchObject({ status: 'pending', customerAccountId: null });
    await follow(2);
    expect(await row(buyer.email)).toMatchObject({ status: 'active', customerAccountId: buyer.id });
  });

  it('a link sent for somebody else’s sign-up links no account', async () => {
    const buyer = await account();
    await subscribedBefore(buyer.email);
    await register(buyer);
    await vi.waitFor(() => expect(mailer.sent).toHaveLength(2));
    await service.signUp({ email: buyer.email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    expect(await follow(3)).toEqual({ ok: true });
    expect((await row(buyer.email)).customerAccountId).toBeNull();
  });

  it('single opt-in: an unverified account changes nothing in a subscribed address', async () => {
    settings.mode = 'single';
    const buyer = await account();
    await subscribedBefore(buyer.email);
    const { pendingSignup: _before, updatedAt: _then, ...before } = { ...(await row(buyer.email)) };
    await register(buyer);
    const { pendingSignup, updatedAt: _now, ...after } = { ...(await row(buyer.email)) };
    expect(after).toEqual(before);
    expect(pendingSignup).toMatchObject({ account: { id: buyer.id, byLink: false } });
    expect(await sources(before.id)).toEqual(['storefront']);
    expect(await tagsOf(before.id)).toBe(0);
    expect(mailer.sent).toHaveLength(0);
  });

  it.each(['single', 'double'] as const)('links a subscribed address at once to an account with that verified e-mail (%s opt-in)', async (mode) => {
    settings.mode = mode;
    const buyer = await account(true);
    await subscribedBefore(buyer.email);
    await register(buyer);
    const subscriber = await row(buyer.email);
    expect(subscriber).toMatchObject({ status: 'active', customerAccountId: buyer.id });
    expect(await tagsOf(subscriber.id)).toBe(1);
  });

  it.each(['single', 'double'] as const)('never moves the subscriber of another account (%s opt-in)', async (mode) => {
    settings.mode = mode;
    const buyer = await account();
    const owner = await account();
    await subscribedBefore(buyer.email);
    await db.em().execute(`update newsletter_subscribers set customer_account_id = ?, organization_id = ? where email = ?`, [
      owner.id,
      owner.organizationId,
      buyer.email,
    ]);
    db.em().clear();
    await register(buyer);
    if (mode === 'double') expect(await follow(2)).toEqual({ ok: true });
    expect(await row(buyer.email)).toMatchObject({ customerAccountId: owner.id, organizationId: owner.organizationId });
  });

  it.each(['single', 'double'] as const)('answers the same whatever the address is, on the account page too (%s opt-in)', async (mode) => {
    settings.mode = mode;
    const answers: unknown[] = [];
    const states: Array<(email: string) => Promise<unknown>> = [
      async () => undefined,
      (email) => subscribedBefore(email, false),
      (email) => subscribedBefore(email),
      async (email) => {
        await subscribedBefore(email);
        await service.unsubscribe((await row(email)).id);
      },
      async (email) => {
        await subscribedBefore(email);
        await service.suppress(email, 'bounce');
      },
    ];
    for (const prepare of states) {
      const buyer = await account();
      await prepare(buyer.email);
      const before = await self.getStatus(buyer.email, buyer.id);
      const answer = await register(buyer);
      const { tags: _own, ...after } = await self.getStatus(buyer.email, buyer.id);
      await self.unsubscribe(buyer.email, buyer.id);
      const { tags: _left, ...ended } = await self.getStatus(buyer.email, buyer.id);
      answers.push({ before, answer, after, ended });
    }
    const status = mode === 'single' ? 'active' : 'pending';
    const same = {
      before: { subscribed: false, status: null, tags: [], canManage: true },
      answer: { status },
      after: { subscribed: mode === 'single', status, canManage: true },
      ended: { subscribed: false, status: 'unsubscribed', canManage: true },
    };
    expect(answers).toEqual(states.map(() => same));
  });

  it('an unsubscribe on the account page ends the account’s sign-up, not somebody else’s subscription', async () => {
    const buyer = await account();
    await subscribedBefore(buyer.email);
    await register(buyer);
    await self.unsubscribe(buyer.email, buyer.id);
    expect(await row(buyer.email)).toMatchObject({ status: 'active', customerAccountId: null });
    await follow(2);
    expect((await row(buyer.email)).customerAccountId).toBeNull();
  });
});
