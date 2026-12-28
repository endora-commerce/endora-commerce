// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';
import type { z } from 'zod';
import type { AuditPort, RecordAuditInput } from '@endora-commerce/platform/kernel';
import { setupTestDb, type TestDb } from '../../helpers/test-db.js';
import { GIVES_MARKETING_CONSENT, newsletterConfirmationEmail, newsletterConsentDeps } from '../../helpers/newsletter-consents.js';
import { customerAccountPortsFor } from '../../helpers/customer-account-ports.js';
import { newsletterTestCommandBus } from '../../helpers/newsletter-command-bus.js';
import { NewsletterTokenHelper } from '../../../../packages/modules/newsletter/dist/backend/services/token.helper.js';
import { NewsletterOptInService } from '../../../../packages/modules/newsletter/dist/backend/services/opt-in.service.js';
import { NewsletterSubscriberService } from '../../../../packages/modules/newsletter/dist/backend/services/subscriber.service.js';
import { NewsletterAudienceResolver } from '../../../../packages/modules/newsletter/dist/backend/services/audience-resolver.js';
import type { SettingsService } from '../../../src/kernel/settings/settings.service.js';
import { NewsletterSubscriber, NewsletterSubscriberTag, NewsletterSuppression, NewsletterTag } from '../../helpers/package-entities.js';

class FakeSettings {
  async get<T>(code: string, _ch: string, schema: z.ZodType<T>): Promise<T> {
    if (code === 'newsletter.opt_in_mode') return schema.parse('single');
    if (code === 'newsletter.confirm_ttl_hours') return schema.parse(168);
    return schema.parse('' as unknown);
  }
}

describe('newsletter suppression + events (US3/US6 edge cases)', () => {
  let db: TestDb;
  let events: Array<{ name: string; payload: Record<string, unknown> }>;
  let service: NewsletterSubscriberService;
  let deps: ConstructorParameters<typeof NewsletterSubscriberService>[0];
  let audience: NewsletterAudienceResolver;

  beforeAll(async () => {
    db = await setupTestDb();
  });
  afterAll(async () => {
    await db.close();
  });
  beforeEach(async () => {
    await db.beginTx();
    events = [];
    const optIn = new NewsletterOptInService(new FakeSettings() as unknown as SettingsService, new NewsletterTokenHelper('s'));
    deps = {
      emFactory: () => db.em(),
      optIn,
      ...newsletterConsentDeps(() => db.em()),
      // Feature 087 Group B / D-187 — the real read port, over this
      // transaction's own `customer_accounts`. Every subscribe in this file is
      // anonymous, so the port is never asked anything; wiring the real one
      // rather than a stub is what keeps that a fact about the file instead of
      // a fact about the stub.
      customerAccounts: customerAccountPortsFor(() => db.em()).read,
      confirmationEmail: newsletterConfirmationEmail(() => db.em(), optIn),
      emitEvent: (name, payload) => events.push({ name, payload }),
      commandBus: newsletterTestCommandBus(() => db.em()),
    };
    service = new NewsletterSubscriberService(deps);
    audience = new NewsletterAudienceResolver(() => db.em(), async () => null);
  });
  afterEach(async () => {
    await db.rollbackTx();
  });

  it('emits observability events on subscribe and unsubscribe', async () => {
    await service.subscribe({ email: 'a@x.test', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    expect(events.map((e) => e.name)).toContain('newsletter.subscribed.v1');

    const sub = await db.em().findOneOrFail(NewsletterSubscriber, { email: 'a@x.test' });
    await service.unsubscribe(sub.id, 'bye');
    expect(events.map((e) => e.name)).toContain('newsletter.unsubscribed.v1');
  });

  it('emits the event of a sign-up by a subscribed address when its link is followed', async () => {
    const email = 'again@x.test';
    vi.spyOn(deps.optIn, 'resolveMode').mockResolvedValue('double');
    const { id } = db.em().create(NewsletterSubscriber, { email, status: 'active' });
    await db.em().flush();
    await service.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    expect(events).toEqual([]);

    db.em().clear();
    const { pendingSignup } = await db.em().findOneOrFail(NewsletterSubscriber, { id });
    await service.confirm(id, pendingSignup!.id);
    await service.confirm(id, pendingSignup!.id);
    expect(events).toEqual([
      { name: 'newsletter.subscribed.v1', payload: { subscriberId: id, email, status: 'active' } },
    ]);
  });

  it('says once that a double opt-in subscriber confirmed (issue #1898)', async () => {
    const email = 'waits@x.test';
    vi.spyOn(deps.optIn, 'resolveMode').mockResolvedValue('double');
    await service.subscribe({ email, salesChannelId: null, consents: GIVES_MARKETING_CONSENT });
    const { id, pendingSignup } = await db.em().findOneOrFail(NewsletterSubscriber, { email });
    // The sign-up is announced as before, and says that it waits.
    expect(events).toEqual([{ name: 'newsletter.subscribed.v1', payload: { subscriberId: id, email, status: 'pending' } }]);
    events.length = 0;

    db.em().clear();
    // A link of another sign-up confirms nothing, and a link opened again nothing more.
    await service.confirm(id, '00000000-0000-4000-8000-0000000000ff');
    expect(events).toEqual([]);
    await service.confirm(id, pendingSignup?.id ?? null);
    await service.confirm(id, pendingSignup?.id ?? null);
    expect(events).toEqual([
      { name: 'newsletter.subscriber_confirmed.v1', payload: { subscriberId: id, email, salesChannelId: null } },
    ]);
  });

  it('suppresses a complaint address: excluded from audience and deactivated', async () => {
    const em = db.em();
    const tag = em.create(NewsletterTag, { code: 'promo', name: 'P' });
    const sub = em.create(NewsletterSubscriber, { email: 'b@x.test', status: 'active' });
    await em.flush();
    em.create(NewsletterSubscriberTag, { subscriberId: sub.id, tagId: tag.id });
    await em.flush();

    // Before suppression the subscriber is in the audience.
    expect(await audience.resolve({ type: 'tag', tagIds: [tag.id], salesChannelId: null })).toEqual([sub.id]);

    await service.suppress('b@x.test', 'complaint', 'feedback loop');

    // After suppression they are excluded everywhere.
    expect(await audience.resolve({ type: 'tag', tagIds: [tag.id], salesChannelId: null })).toEqual([]);
    db.em().clear();
    const after = await db.em().findOneOrFail(NewsletterSubscriber, { email: 'b@x.test' });
    expect(after.status).toBe('deactivated');
  });

  it('does not lift a complaint suppression on re-subscribe (only unsubscribe is lifted)', async () => {
    await service.suppress('c@x.test', 'complaint');
    await service.subscribe({ email: 'c@x.test', salesChannelId: null, consents: GIVES_MARKETING_CONSENT });

    db.em().clear();
    const suppression = await db.em().findOne(NewsletterSuppression, { email: 'c@x.test' });
    expect(suppression).not.toBeNull();
    expect(suppression?.reason).toBe('complaint');
  });
  it('a suppression with no subscriber is audited under the suppression row, never the address (#470)', async () => {
    const recorded: RecordAuditInput[] = [];
    // Issue #1381 — the write is a Command, so the bus records the entry
    // through `recordWithin`, inside the write's transaction; the rest of the
    // port is never reached.
    const auditLog = {
      recordWithin: (_em: unknown, entry: RecordAuditInput) => {
        recorded.push(entry);
        return {};
      },
    } as unknown as AuditPort;
    const audited = new NewsletterSubscriberService({
      ...deps,
      commandBus: newsletterTestCommandBus(() => db.em(), auditLog),
    });

    await audited.suppress('S470-Nobody@X.test', 'bounce');

    const suppression = await db.em().findOneOrFail(NewsletterSuppression, { email: 's470-nobody@x.test' });
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({
      action: 'newsletter_suppression.bounce',
      objectType: 'newsletter_suppression',
      objectId: suppression.id,
    });
    expect(JSON.stringify(recorded).toLowerCase()).not.toContain('s470-nobody');
  });
});
