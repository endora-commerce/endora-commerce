// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import type { z } from 'zod';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { GIVES_MARKETING_CONSENT, newsletterConfirmationEmail, newsletterConsentDeps } from '../../helpers/newsletter-consents.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterSubscriberService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber.service.js';
import { NewsletterAccountLinkService } from '../../../../packages/modules/newsletter/dist/backend/services/account-link.service.js';
import { NewsletterSelfService } from '../../../../packages/modules/newsletter/dist/backend/services/self.service.js';
import { NewsletterSubscriberConsent } from '../../../../packages/modules/newsletter/dist/backend/entities/newsletter-subscriber-consent.entity.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import {
  CustomerAccount,
  NewsletterSubscriber,
  NewsletterTag,
  Organization,
} from '../../helpers/package-entities.js';

class FakeSettings {
  mode: 'single' | 'double' = 'single';
  async get<T>(code: string, _ch: string, schema: z.ZodType<T>): Promise<T> {
    if (code === 'newsletter.opt_in_mode') return schema.parse(this.mode);
    if (code === 'newsletter.confirm_ttl_hours') return schema.parse(168);
    return schema.parse('' as unknown);
  }
}

describe('newsletter self-service (US9)', () => {
  let db: TestDb;
  let self: NewsletterSelfService;
  /** The signed-in customer this file subscribes, and the organisation behind it. */
  let accountId: string;
  let organizationId: string;
  let address: string;
  let settings: FakeSettings;
  let subscribers: NewsletterSubscriberService;
  let links: NewsletterAccountLinkService;

  const consents = async () => ({
    consents: ['newsletter_marketing'],
    channelId: await newsletterConsentDeps(() => db.em()).resolveDefaultChannelId(),
  });
  const row = async (email = address): Promise<NewsletterSubscriber> => {
    db.em().clear();
    return db.em().findOneOrFail(NewsletterSubscriber, { email });
  };
  const account = async (patch: Record<string, unknown>, id = accountId): Promise<void> => {
    await db.em().nativeUpdate(CustomerAccount, { id }, patch);
    db.em().clear();
  };
  const secondAccount = async (email: string, verified: boolean): Promise<string> => {
    const other = db.em().create(CustomerAccount, {
      organizationId,
      email,
      passwordHash: 'x'.repeat(60),
      firstName: 'Second',
      lastName: 'Account',
      ...(verified ? { emailVerifiedAt: new Date() } : {}),
    });
    await db.em().persist(other).flush();
    return other.id;
  };
  /** Somebody signs the address up in the footer; under single opt-in it is subscribed at once. */
  const footer = (email = address) => subscribers.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    const em = await db.beginTx();

    // Feature 087 Group B / D-187 — a **real** account and organisation, not a
    // fabricated uuid. `newsletter_subscribers_organization_attribution_chk`
    // refuses an owned row with no organisation, and the organisation is
    // derived from the account through `customerAccountReadPort`, so an id
    // naming no row is now a refusal at the write rather than a column nobody
    // reads. Both rows live in this test's transaction and go with its
    // rollback.
    const stamp = Date.now();
    const organization = em.create(Organization, {
      name: 'Newsletter self-service org',
      taxId: `PLNLSELF${String(stamp).slice(-7)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: {
        street: 'ul. Subskrypcji 1',
        city: 'Warszawa',
        postalCode: '00-100',
        country: 'PL',
      },
    });
    await em.persist(organization).flush();
    organizationId = organization.id;

    address = `newsletter-self-${stamp}@x.test`;
    const holder = em.create(CustomerAccount, {
      organizationId,
      email: address,
      emailVerifiedAt: new Date(),
      passwordHash: 'x'.repeat(60),
      firstName: 'Self',
      lastName: 'Service',
    });
    await em.persist(holder).flush();
    accountId = holder.id;

    settings = new FakeSettings();
    const customerAccounts = customerAccountPortsFor(() => db.em()).read;
    const commandBus = newsletterTestCommandBus(() => db.em());
    const optIn = new NewsletterOptInService(settings as unknown as SettingsService, new NewsletterTokenHelper('s'));
    subscribers = new NewsletterSubscriberService({
      emFactory: () => db.em(),
      optIn,
      ...newsletterConsentDeps(() => db.em()),
      // The real read port over this transaction's own rows, so the
      // organisation the subscriber carries is the one the account really has
      // rather than one a stub asserted.
      customerAccounts,
      confirmationEmail: newsletterConfirmationEmail(() => db.em(), optIn),
      commandBus,
    });
    links = new NewsletterAccountLinkService({ emFactory: () => db.em(), commandBus, customerAccounts });
    self = new NewsletterSelfService(() => db.em(), subscribers, links, customerAccounts);
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  it('reports not-subscribed, then subscribes, shows status + tags, then unsubscribes', async () => {
    db.em().create(NewsletterTag, { code: 'promo', name: 'Promo' });
    await db.em().flush();
    expect(await self.getStatus(accountId)).toEqual({ subscribed: false, status: null, tags: [], canManage: true, earlierAddress: false, unverifiedAddress: false });

    expect(await self.subscribe(accountId, { tags: ['promo'], ...(await consents()) })).toEqual({ status: 'active' });
    // D-187 — the organisation arrives with the account, derived from the
    // account's own row and never from an ambient context.
    expect(await row()).toMatchObject({ customerAccountId: accountId, organizationId });
    expect(await self.getStatus(accountId)).toMatchObject({ subscribed: true, status: 'active', tags: [{ code: 'promo' }] });

    await self.unsubscribe(accountId, { reason: 'no longer interested' });
    expect(await self.getStatus(accountId)).toMatchObject({ subscribed: false, status: 'unsubscribed' });
  });

  it('takes over the subscriber of the verified address that nobody owned', async () => {
    await account({ emailVerifiedAt: null });
    await footer();
    expect((await row()).customerAccountId ?? null).toBeNull();
    await account({ emailVerifiedAt: new Date() });
    // Shown before it is linked, and linked by the first thing the customer does.
    expect(await self.getStatus(accountId)).toMatchObject({ subscribed: true, canManage: true });
    await self.unsubscribe(accountId);
    expect(await row()).toMatchObject({ customerAccountId: accountId, organizationId, status: 'unsubscribed' });
  });

  describe('an account that has not verified its address', () => {
    beforeEach(() => account({ emailVerifiedAt: null }));

    it.each(['single', 'double'] as const)('is told the same whether or not the address is subscribed (%s opt-in)', async (mode) => {
      settings.mode = mode;
      const nothing = { subscribed: false, status: null, tags: [], canManage: false, earlierAddress: false, unverifiedAddress: false };
      const signedUp = { status: mode === 'single' ? 'active' : 'pending' };
      expect(await self.getStatus(accountId)).toEqual(nothing);
      expect(await self.unsubscribe(accountId)).toEqual({ ok: true });
      expect(await self.subscribe(accountId, await consents())).toEqual(signedUp);

      await db.em().nativeUpdate(NewsletterSubscriber, { email: address }, { status: 'active', pendingSignup: null });
      expect(await self.getStatus(accountId)).toEqual(nothing);
      expect(await self.subscribe(accountId, await consents())).toEqual(signedUp);
      expect(await self.unsubscribe(accountId)).toEqual({ ok: true });
      expect(await row()).toMatchObject({ status: 'active' });
      expect((await row()).customerAccountId ?? null).toBeNull();
    });
  });

  it('a subscription of its own at the address it has to verify is told apart from an earlier one', async () => {
    await footer();
    await account({ emailVerifiedAt: null });
    expect(await self.getStatus(accountId)).toEqual({
      subscribed: false, status: null, tags: [], canManage: false, earlierAddress: false, unverifiedAddress: true,
    });
    await self.unsubscribe(accountId, { earlierAddress: true });
    expect(await row()).toMatchObject({ status: 'active' });
    await self.unsubscribe(accountId);
    expect(await row()).toMatchObject({ status: 'unsubscribed' });
    expect(await self.getStatus(accountId)).toMatchObject({ earlierAddress: false, unverifiedAddress: false });
  });

  describe('an address the account used before', () => {
    const earlier = 'earlier-address@x.test';
    beforeEach(async () => {
      await footer();
      await db.em().nativeUpdate(NewsletterSubscriber, { email: address }, { email: earlier });
      db.em().clear();
    });

    it.each([true, false])('is said to get the newsletter still, without its name, and can be ended (verified: %s)', async (verified) => {
      if (!verified) await account({ emailVerifiedAt: null });
      const status = await self.getStatus(accountId);
      expect(status).toMatchObject({ subscribed: false, status: null, canManage: verified, earlierAddress: true });
      expect(JSON.stringify(status)).not.toContain('earlier-address');

      expect(await self.unsubscribe(accountId)).toEqual({ ok: true });
      expect(await row(earlier)).toMatchObject({ status: 'active' });
      expect(await self.unsubscribe(accountId, { earlierAddress: true })).toEqual({ ok: true });
      expect(await row(earlier)).toMatchObject({ status: 'unsubscribed', customerAccountId: accountId });
      expect(await self.getStatus(accountId)).toMatchObject({ earlierAddress: false });
    });

    it('stays with the account while another one has not verified the address', async () => {
      const second = await secondAccount(earlier, false);
      expect(await links.linkForAccount(second)).toBe(false);
      expect(await self.getStatus(accountId)).toMatchObject({ earlierAddress: true });
      expect(await row(earlier)).toMatchObject({ customerAccountId: accountId });
    });

    describe('when another account has verified it since', () => {
      let second: string;
      beforeEach(async () => {
        second = await secondAccount(earlier, true);
      });

      it('is not managed by the former account any more, also before it has moved', async () => {
        expect(await self.getStatus(accountId)).toMatchObject({ earlierAddress: false });
        expect(await self.unsubscribe(accountId, { earlierAddress: true })).toEqual({ ok: true });
        expect(await row(earlier)).toMatchObject({ status: 'active', customerAccountId: accountId });
      });

      it.each([
        ['on the event', () => links.linkForAccount(second)],
        ['in the daily pass', () => links.linkAll(null)],
        ['at a public sign-up', () => footer(earlier)],
        ['when that account subscribes', async () => self.subscribe(second, await consents())],
        ['when that account ends it', () => self.unsubscribe(second)],
      ])('goes to that account %s', async (_when, act) => {
        const before = await row(earlier);
        const records = await db.em().count(NewsletterSubscriberConsent, { subscriberId: before.id });
        await act();
        const after = await row(earlier);
        expect(after).toMatchObject({ id: before.id, customerAccountId: second, consentAt: expect.any(Date) });
        expect(await db.em().count(NewsletterSubscriberConsent, { subscriberId: before.id })).toBeGreaterThanOrEqual(records);
      });

      describe('and the link is refused (issue #3511)', () => {
        let refusing: NewsletterSelfService;
        beforeEach(() => {
          const customerAccounts = customerAccountPortsFor(() => db.em()).read;
          const commandBus = { run: async () => Promise.reject(new Error('refused')) } as never;
          refusing = new NewsletterSelfService(
            () => db.em(),
            subscribers,
            new NewsletterAccountLinkService({ emFactory: () => db.em(), commandBus, customerAccounts }),
            customerAccounts,
          );
        });
        const lastEntry = async (): Promise<Record<string, unknown>> => {
          const { id } = await row(earlier);
          const em = db.em();
          const [entry] = (await em.getConnection().execute(
            `select action, state_after from audit_log_entries where object_id = ? and action <> 'newsletter_subscriber.link_account' order by acted_at desc, id desc limit 1`,
            [id],
            'all',
            em.getTransactionContext(),
          )) as Array<{ action: string; state_after: Record<string, unknown> }>;
          return { action: entry!.action, ...entry!.state_after };
        };

        it('the entry says that the holder of the address ended the subscription', async () => {
          await refusing.unsubscribe(second);
          expect(await lastEntry()).toMatchObject({ action: 'newsletter_subscriber.unsubscribe', byAddressHolder: true });
          expect(await row(earlier)).toMatchObject({ status: 'unsubscribed', customerAccountId: accountId });
        });

        it('the entry says that the holder of the address signed up', async () => {
          await refusing.subscribe(second, await consents());
          expect(await lastEntry()).toMatchObject({ action: 'newsletter_subscriber.resubscribe', byAddressHolder: true });
        });

        it('an entry of the owner does not', async () => {
          await links.linkForAccount(second);
          await self.unsubscribe(second);
          expect(await lastEntry()).not.toHaveProperty('byAddressHolder');
        });
      });

      it('the operator is told which account it waits for, until it has moved (issue #3511)', async () => {
        expect(await links.verifiedBy(await row(earlier))).toEqual({ customerAccountId: second });
        const read = customerAccountPortsFor(() => db.em()).read;
        const outOfReach = new NewsletterAccountLinkService({
          emFactory: () => db.em(),
          commandBus: newsletterTestCommandBus(() => db.em()),
          customerAccounts: { findVerifiedByEmails: (emails) => read.findVerifiedByEmails(emails), findById: async () => null },
        });
        expect(await outOfReach.verifiedBy(await row(earlier))).toEqual({ customerAccountId: null });
        await links.linkForAccount(second);
        expect(await links.verifiedBy(await row(earlier))).toBeNull();
      });

      it('keeps its status and consent records when it moves', async () => {
        const before = await row(earlier);
        const records = await db.em().find(NewsletterSubscriberConsent, { subscriberId: before.id });
        await links.linkForAccount(second);
        expect(await row(earlier)).toMatchObject({ status: 'active', consentAt: before.consentAt });
        expect(await db.em().find(NewsletterSubscriberConsent, { subscriberId: before.id })).toEqual(records);
      });
    });
  });

  it('the accounts answer for verified, live addresses only, in any letter case', async () => {
    await secondAccount('not-verified@x.test', false);
    const read = customerAccountPortsFor(() => db.em()).read;
    const asked = [address.toUpperCase(), 'not-verified@x.test', 'nobody-has-it@x.test'];
    expect(await read.findVerifiedByEmails(asked)).toEqual([{ email: address, customerAccountId: accountId, organizationId }]);
    expect(await read.findVerifiedByEmails([])).toEqual([]);
    for (const gone of [{ deletedAt: new Date() }, { deletedAt: null, anonymizedAt: new Date() }]) {
      await account(gone);
      expect(await read.findVerifiedByEmails(asked)).toEqual([]);
    }
  });

  describe('linking (NewsletterAccountLinkService)', () => {
    it('links on the event, for a verified live account only, and once', async () => {
      await account({ emailVerifiedAt: null });
      await footer();
      expect(await links.linkForAccount(accountId)).toBe(false);
      await account({ emailVerifiedAt: new Date(), deletedAt: new Date() });
      expect(await links.linkForAccount(accountId)).toBe(false);
      await account({ deletedAt: null });
      expect(await links.linkForAccount(accountId)).toBe(true);
      expect(await row()).toMatchObject({ customerAccountId: accountId, organizationId, status: 'active' });
      expect(await links.linkForAccount(accountId)).toBe(false);
    });

    it('the pass links the ownerless subscribers of verified accounts, and no other', async () => {
      await account({ emailVerifiedAt: null });
      await footer();
      await footer('nobody-has-it@x.test');
      const unverified = await secondAccount('not-verified@x.test', false);
      await footer('not-verified@x.test');
      await account({ emailVerifiedAt: new Date() });

      expect(await links.linkAll(null, () => false)).toEqual({ linked: 0, next: null });
      const { linked, next } = await links.linkAll(null);
      expect(linked).toBeGreaterThanOrEqual(1);
      expect(next).toBeNull();
      expect(await row()).toMatchObject({ customerAccountId: accountId });
      expect((await row('nobody-has-it@x.test')).customerAccountId ?? null).toBeNull();
      expect((await row('not-verified@x.test')).customerAccountId ?? null).toBeNull();
      expect(unverified).toEqual(expect.any(String));
      expect((await links.linkAll(null)).linked).toBe(0);
    });

    it('links while a sign-up waits, and changes nothing of it', async () => {
      settings.mode = 'double';
      await footer();
      const waiting = await row();
      expect(waiting).toMatchObject({ customerAccountId: accountId, status: 'pending' });
      await db.em().nativeUpdate(NewsletterSubscriber, { email: address }, { customerAccountId: null, organizationId: null });
      db.em().clear();
      expect(await links.linkForAccount(accountId)).toBe(true);
      expect(await row()).toMatchObject({ customerAccountId: accountId, status: 'pending', pendingSignup: waiting.pendingSignup });
    });
  });
});
