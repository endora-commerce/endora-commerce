// `dist`, not `src`: `NewsletterSubscriber` is a `@TransitivelyScoped` parent since feature 196
// (`NewsletterSubscriberConsent` names it), and the platform resolves a tenant chain by class
// name, so a second copy of the class loaded from source is refused at ORM init. The services
// below are the module instance the composed platform already holds (`check:singleton-identity`).
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT } from '@endora-commerce/contracts';
import { CustomerAccount, NewsletterSubscriber } from '../../helpers/package-entities.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import type { NewsletterAccountLinkService } from '../../../../packages/modules/newsletter/dist/backend/services/account-link.service.js';

/**
 * A newsletter subscriber written through the customer's own route carries the
 * organisation of the account that owns it — feature 087 Group B, ruling D-187.
 *
 * ## Why this is asserted at the route rather than on the service
 *
 * `newsletter_subscribers_organization_attribution_chk` refuses an owned row
 * with no organisation, and
 * `test/integration/tenancy/customer-scoped-organization-completeness.test.ts`
 * proves the refusal behaviourally for every class that carries the column. So
 * the question left over is not *"does the database refuse it"* — it is *"does
 * the one write path in this module produce a row the database accepts, and
 * does it produce the **right** organisation"*. `POST /api/v1/me/newsletter/subscribe`
 * derives the account from the session and never from the body, so entering at
 * the route is what makes the answer about the production path.
 *
 * ## The ownerless half is the other direction, and on this table it is the
 * ordinary case
 *
 * FR-011 requires an ownerless row to be representable, and nowhere more than
 * here: `POST /api/v1/newsletter/subscribe` takes an e-mail address and a
 * channel code and **no account at all**, so every subscriber who has never
 * signed in is such a row — on this table they are the majority, not the edge.
 * A constraint written as an equivalence, or a stamp that reached for the
 * request's ambient organisation, would refuse the storefront sign-up outright,
 * which is a customer-facing regression the `CHECK` alone cannot report.
 *
 * The owner is the account that has **verified** the address, whoever signs it
 * up; an account that merely has the address owns nothing.
 */
describe('a newsletter subscriber carries the organisation of the account that owns it', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const rowFor = async (email: string): Promise<NewsletterSubscriber> => {
    h.em().clear();
    return h.em().findOneOrFail(NewsletterSubscriber, { email });
  };

  it('stamps the signed-in customer’s organisation on the self-service subscribe', async () => {
    h.em().clear();
    const account = await h.em().findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/newsletter/subscribe',
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { consents: ['newsletter_marketing'] },
    });
    expect(res.statusCode).toBe(200);

    const row = await rowFor(account.email);
    expect(row.customerAccountId).toBe(TEST_CUSTOMER_ID);
    // Derived from the **account's own row**, through `customerAccountReadPort`,
    // and not from the request's ambient context: that is what lets one
    // implementation serve this route and any later caller that names an
    // account without one. Compared against the account rather than against a
    // constant, so the assertion is about the derivation and not about a
    // fixture two files share.
    expect(row.organizationId).toBe(account.organizationId);
  });

  it('leaves a storefront sign-up owned by nobody, and does not invent an organisation', async () => {
    const email = `attribution-anonymous-${Date.now()}@example.com`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: { email, channelCode: 'default', consents: ['newsletter_marketing'] },
    });
    expect(res.statusCode).toBe(200);

    // MikroORM's `forceUndefined` reads a `NULL` back as `undefined`, so both
    // columns are normalised before the comparison rather than asserted with a
    // matcher that would pass on either value.
    const row = await rowFor(email);
    expect(row.customerAccountId ?? null).toBeNull();
    expect(row.organizationId ?? null).toBeNull();
  });

  it('stamps both when an ownerless subscriber is linked to the account that verifies its address', async () => {
    h.em().clear();
    const account = await h.em().findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID });
    const verifiedAt = account.emailVerifiedAt!;
    const { newsletterAccountLinkService } = h.container.cradle as never as {
      newsletterAccountLinkService: NewsletterAccountLinkService;
    };
    const setVerified = (emailVerifiedAt: Date | null) =>
      h.em().nativeUpdate(CustomerAccount, { id: TEST_CUSTOMER_ID }, { emailVerifiedAt });
    await h.em().nativeDelete(NewsletterSubscriber, { email: account.email });

    await setVerified(null);
    const signedUp = await h.app.inject({
      method: 'POST',
      url: '/api/v1/newsletter/subscribe',
      payload: { email: account.email, channelCode: 'default', consents: ['newsletter_marketing'] },
    });
    expect(signedUp.statusCode, signedUp.body).toBe(200);
    const before = await rowFor(account.email);
    expect(before.customerAccountId ?? null).toBeNull();
    expect(before.organizationId ?? null).toBeNull();

    // As the module's subscriber of the event does: a caller with no tenant scope of its own.
    await setVerified(verifiedAt);
    h.eventBus.emit(CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT as never, {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      customerAccountId: TEST_CUSTOMER_ID,
      organizationId: account.organizationId,
    } as never);
    await vi.waitFor(async () => {
      expect(await rowFor(account.email)).toMatchObject({
        customerAccountId: TEST_CUSTOMER_ID,
        organizationId: account.organizationId,
      });
    });
    expect(await newsletterAccountLinkService.linkForAccount(TEST_CUSTOMER_ID)).toBe(false);
  });

  describe('while the organization of an account is being merged', () => {
    const cradle = () =>
      h.container.cradle as never as { newsletterAccountLinkService: NewsletterAccountLinkService };
    const pass = () => withSystemScope('test: the daily link pass', () => cradle().newsletterAccountLinkService.linkAll(null));
    const accountIn = async (organizationId: string): Promise<{ id: string; email: string }> => {
      const em = h.em().fork();
      const account = em.create(CustomerAccount, {
        organizationId,
        organizationRoleId: await predefinedRoleIdOf(em, organizationId, 'member'),
        email: `merging-${randomUUID()}@example.test`,
        emailVerifiedAt: new Date(),
        passwordHash: 'x'.repeat(60),
        firstName: 'Mer',
        lastName: 'Ging',
      });
      await em.persist(account).flush();
      return { id: account.id, email: account.email };
    };
    const signUp = async (email: string): Promise<void> => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/newsletter/subscribe',
        payload: { email, channelCode: 'default', consents: ['newsletter_marketing'] },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ data: { status: 'pending' } });
    };

    afterEach(() => mergeFreezeState.clear());

    it('a public sign-up leaves the subscriber with the account that had the address, when that one is being merged', async () => {
      const merging = await seedAdHocOrganization(h.em().fork(), `Merging ${randomUUID().slice(0, 8)}`);
      const former = await accountIn(merging.id);
      const holder = await accountIn(TEST_ORGANIZATION_ID);
      await h.em().getConnection().execute(
        `insert into newsletter_subscribers (id, email, status, customer_account_id, organization_id, created_at, updated_at) values (?, ?, 'active', ?, ?, now(), now())`,
        [randomUUID(), holder.email, former.id, merging.id],
      );
      mergeFreezeState.freeze('organization', merging.id, randomUUID());

      await signUp(holder.email);
      expect((await rowFor(holder.email)).customerAccountId).toBe(former.id);

      mergeFreezeState.clear();
      await pass();
      expect(await rowFor(holder.email)).toMatchObject({ customerAccountId: holder.id, organizationId: TEST_ORGANIZATION_ID });
    });

    it('a public sign-up succeeds, and the daily pass links it afterwards without stopping at one that is refused', async () => {
      const merging = await seedAdHocOrganization(h.em().fork(), `Merging ${randomUUID().slice(0, 8)}`);
      const held = await accountIn(merging.id);
      const free = await accountIn(TEST_ORGANIZATION_ID);
      mergeFreezeState.freeze('organization', merging.id, randomUUID());

      await signUp(held.email);
      expect((await rowFor(held.email)).customerAccountId ?? null).toBeNull();
      // The refused one comes first in the pass, which goes in id order.
      await h.em().getConnection().execute(`update newsletter_subscribers set id = '00000000-0000-4000-8000-000000000001' where email = ?`, [held.email]);
      await h.em().getConnection().execute(`insert into newsletter_subscribers (id, email, status, created_at, updated_at) values (?, ?, 'active', now(), now())`, [randomUUID(), free.email]);

      expect((await pass()).next).toBeNull();
      expect((await rowFor(held.email)).customerAccountId ?? null).toBeNull();
      expect((await rowFor(free.email)).customerAccountId).toBe(free.id);

      mergeFreezeState.clear();
      await pass();
      expect(await rowFor(held.email)).toMatchObject({ customerAccountId: held.id, organizationId: merging.id });
    });
  });
});
