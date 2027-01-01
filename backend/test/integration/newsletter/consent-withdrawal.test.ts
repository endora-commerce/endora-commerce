// `dist`, not `src`: the services are the module instance the composed platform holds — a second
// copy of `NewsletterSubscriber`, a `@TransitivelyScoped` parent, is refused at ORM init.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { newsletterTestCommandBus, newsletterTestErasure } from '../../helpers/newsletter-command-bus.js';
import { GIVES_MARKETING_CONSENT, newsletterConfirmationEmail, newsletterConsentDeps } from '../../helpers/newsletter-consents.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterSubscriberService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber.service.js';
import { NewsletterSubscriberAdminService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber-admin.service.js';
import { NewsletterAccountLinkService } from '../../../../packages/modules/newsletter/dist/backend/services/account-link.service.js';
import { NewsletterSelfService } from '../../../../packages/modules/newsletter/dist/backend/services/self.service.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { CustomerAccount, NewsletterSubscriber, NewsletterSuppression, Organization } from '../../helpers/package-entities.js';

/**
 * `specs/196-newsletter-consents/` T087 (US5-1 – US5-3, FR-027, FR-028) —
 * unsubscribing withdraws every open consent record of the subscriber at one
 * moment and keeps the rows as history; a repeat changes nothing; a bounce,
 * complaint or deactivation is not an unsubscribe and withdraws nothing; a
 * delete erases the records with the subscriber and keeps the address
 * suppressed.
 */

class FakeSettings {
  async get<T>(code: string, _channelId: string, schema: z.ZodType<T>): Promise<T> {
    if (code === 'newsletter.opt_in_mode') return schema.parse('single');
    if (code === 'newsletter.confirm_ttl_hours') return schema.parse(168);
    return schema.parse('' as unknown);
  }
}

type RecordRow = { code: string; withdrawn_at: string | null };

describe('newsletter consent withdrawal and erasure (T087)', () => {
  let db: TestDb;
  let service: NewsletterSubscriberService;
  let admin: NewsletterSubscriberAdminService;
  let self: NewsletterSelfService;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    const commandBus = newsletterTestCommandBus(() => db.em());
    const optIn = new NewsletterOptInService(new FakeSettings() as unknown as SettingsService, new NewsletterTokenHelper('s'));
    service = new NewsletterSubscriberService({
      emFactory: () => db.em(),
      optIn,
      customerAccounts: customerAccountPortsFor(() => db.em()).read,
      confirmationEmail: newsletterConfirmationEmail(() => db.em(), optIn),
      commandBus,
      ...newsletterConsentDeps(() => db.em()),
    });
    admin = new NewsletterSubscriberAdminService(() => db.em(), commandBus, { runningOf: async () => ({ owned: [], sameAddress: null }), verifiedBy: async () => null }, newsletterTestErasure());
    const customerAccounts = customerAccountPortsFor(() => db.em()).read;
    const links = new NewsletterAccountLinkService({ emFactory: () => db.em(), commandBus, customerAccounts });
    self = new NewsletterSelfService(() => db.em(), service, links, customerAccounts);
    // A second definition, so a subscriber holds two open records.
    await db.em().execute(
      `insert into newsletter_consent_definitions (id, code, type, texts, required, active, position, version, created_at, updated_at)
       select gen_random_uuid(), 's196w_terms', 'terms', texts, false, true, 99, 1, now(), now()
         from newsletter_consent_definitions where code = 'newsletter_marketing'`,
    );
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  async function subscribed(email: string): Promise<NewsletterSubscriber> {
    await service.subscribe({
      email,
      salesChannelId: null,
      consents: { ...GIVES_MARKETING_CONSENT, codes: ['newsletter_marketing', 's196w_terms'] },
    });
    db.em().clear();
    return db.em().findOneOrFail(NewsletterSubscriber, { email });
  }

  async function records(subscriberId: string): Promise<RecordRow[]> {
    return (await db.em().execute(
      `select code, withdrawn_at from newsletter_subscriber_consents where subscriber_id = ? order by code`,
      [subscriberId],
    )) as RecordRow[];
  }

  async function unsubscribedAt(email: string): Promise<number> {
    db.em().clear();
    return (await db.em().findOneOrFail(NewsletterSubscriber, { email })).unsubscribedAt!.getTime();
  }

  it('the link and admin path (one Command) withdraw both records at the unsubscribe time, keeping them', async () => {
    const subscriber = await subscribed('w1@s196.test');
    expect((await records(subscriber.id)).every((row) => row.withdrawn_at === null)).toBe(true);

    await service.unsubscribe(subscriber.id, 'enough');
    const rows = await records(subscriber.id);
    expect(rows).toHaveLength(2);
    const at = await unsubscribedAt('w1@s196.test');
    expect(rows.map((row) => new Date(row.withdrawn_at!).getTime())).toEqual([at, at]);
  });

  it('the account path withdraws too', async () => {
    const organization = db.em().create(Organization, {
      name: 'S196 withdrawal',
      taxId: `PLNLWDR${String(Date.now()).slice(-7)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: {
        street: 'ul. Subskrypcji 1',
        city: 'Warszawa',
        postalCode: '00-100',
        country: 'PL',
      },
    });
    await db.em().persist(organization).flush();
    const account = db.em().create(CustomerAccount, {
      organizationId: organization.id,
      email: 'w2@s196.test',
      passwordHash: 'x'.repeat(60),
      firstName: 'With',
      lastName: 'Draws',
      emailVerifiedAt: new Date(),
    });
    await db.em().persist(account).flush();
    const subscriber = await subscribed('w2@s196.test');
    await self.unsubscribe(account.id);
    const at = await unsubscribedAt('w2@s196.test');
    expect((await records(subscriber.id)).map((row) => new Date(row.withdrawn_at!).getTime())).toEqual([at, at]);
  });

  it('a repeated unsubscribe changes no record (US5-2)', async () => {
    const subscriber = await subscribed('w3@s196.test');
    await service.unsubscribe(subscriber.id);
    const first = await records(subscriber.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    await service.unsubscribe(subscriber.id);
    expect(await records(subscriber.id)).toEqual(first);
  });

  it('a bounce, a complaint and a deactivation withdraw nothing', async () => {
    const bounced = await subscribed('w4@s196.test');
    await service.suppress('w4@s196.test', 'bounce');
    expect((await records(bounced.id)).every((row) => row.withdrawn_at === null)).toBe(true);

    const complained = await subscribed('w5@s196.test');
    await service.suppress('w5@s196.test', 'complaint');
    expect((await records(complained.id)).every((row) => row.withdrawn_at === null)).toBe(true);

    const deactivated = await subscribed('w6@s196.test');
    await admin.deactivate(deactivated.id, deactivated.version);
    expect((await records(deactivated.id)).every((row) => row.withdrawn_at === null)).toBe(true);
  });

  it('a delete leaves no record and keeps the address suppressed (US5-3)', async () => {
    const subscriber = await subscribed('w7@s196.test');
    expect(await records(subscriber.id)).toHaveLength(2);
    await admin.remove(subscriber.id);
    expect(await records(subscriber.id)).toEqual([]);
    db.em().clear();
    expect(await db.em().count(NewsletterSubscriber, { email: 'w7@s196.test' })).toBe(0);
    expect(await db.em().findOne(NewsletterSuppression, { email: 'w7@s196.test' })).toMatchObject({ reason: 'unsubscribe' });
  });
});
