import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { Secret, TOTP } from 'otpauth';
import type { CustomerSignInCompletionPort } from '@endora-commerce/contracts';
import { buildServer, composeApp } from '@endora-commerce/platform/composition';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import { MODULES } from '../../../src/composition.generated.js';
import { closeOrm, initOrm } from '../../../src/db/index.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';
import { Cart, CartItem, Comparison } from '../../helpers/package-entities.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { TEST_CUSTOMER_EMPTY_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer } from '../../helpers/test-server.js';

const SESSION_SECRET = 'instance-customer-sign-in-test-secret';

/**
 * A customer sign-in on the composition a generated instance runs (issue #3096).
 *
 * `endora new instance` writes an `index.ts` that calls the platform's `composeApp` and contributes nothing.
 * This repository's own `src/composition.ts` contributes a few dozen values on top, and the test harness
 * mirrors it, so a capability that hangs on such a value works in every other test and is missing in a shop.
 * That is how the guest basket was lost at sign-in there. This file therefore composes the same modules
 * **without** a `contribute` callback; adding one would remove the only thing it proves.
 *
 * The harness runs first for its fixtures alone (the stub customer, the priced products), and is closed
 * before the instance is composed over the same database.
 */
describe('a customer sign-in on a composition that contributes nothing', () => {
  let composition: Awaited<ReturnType<typeof composeApp>> | undefined;
  let app: FastifyInstance | undefined;
  const originalEnv = { role: process.env['BACKEND_ROLE'], secret: process.env['SESSION_COOKIE_SECRET'] };

  beforeAll(async () => {
    const fixtures = await setupBackendServer();
    const em = fixtures.em();
    for (const cart of await em.find(Cart, { customerAccountId: TEST_CUSTOMER_EMPTY_ID, status: 'active' })) {
      await em.nativeDelete(CartItem, { cartId: cart.id });
    }
    await em.nativeDelete(Cart, { customerAccountId: TEST_CUSTOMER_EMPTY_ID, status: 'active' });
    await em.nativeDelete(Comparison, { customerAccountId: TEST_CUSTOMER_EMPTY_ID });
    // The second step and the private registration below; a shop's operator switches both on in the settings.
    for (const code of ['mfa.storefront.totp_enabled', 'customers.allow_registration_without_organization']) {
      await fixtures.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
    await teardownBackendServer(fixtures);

    // HTTP only: no queue consumers on the Redis the rest of the suite shares.
    process.env['BACKEND_ROLE'] = 'api';
    // An instance's `index.ts` refuses to start without it.
    process.env['SESSION_COOKIE_SECRET'] = SESSION_SECRET;
    composition = await composeApp({
      deploymentRoot: deploymentRoot(),
      composition: { modules: MODULES, manifests: REGISTERED_MANIFESTS, orm: { open: initOrm, close: closeOrm } },
    });
    app = await buildServer({
      sessionCookieSecret: SESSION_SECRET,
      openApi: { title: 'instance', version: '0.0.0', serverUrl: 'http://localhost:3001' },
      modules: composition.modules,
      errorEnvelope: composition.errorEnvelope,
      apiInterceptors: composition.apiInterceptors,
    });
  });

  afterAll(async () => {
    registryCache.stopFallbackRefresh();
    if (app) await app.close();
    if (composition) await composition.dispose();
    registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((e) => e.manifest.id));
    for (const [name, value] of [
      ['BACKEND_ROLE', originalEnv.role],
      ['SESSION_COOKIE_SECRET', originalEnv.secret],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  const em = () => composition!.container.resolve<() => import('@mikro-orm/postgresql').EntityManager>('emFactory')();

  async function guestBasket(productId: string): Promise<string> {
    const token = `anon-${randomUUID()}`;
    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId, quantity: 1 },
      cookies: { b2b_cart_anon: token },
    });
    expect(res.statusCode, res.body).toBe(200);
    return token;
  }

  async function signIn(cookies: Record<string, string>) {
    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email: 'stub-customer-empty@example.com', password: STUB_CUSTOMER_PASSWORD },
      cookies,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res;
  }

  /** The assertions read rows, and complete a sign-in, outside a request. */
  const outsideRequest = <T>(run: () => Promise<T>) => enterSystemScope('instance-customer-sign-in test', run);

  const lines = () =>
    outsideRequest(async () => {
      const cart = await em().findOneOrFail(Cart, { customerAccountId: TEST_CUSTOMER_EMPTY_ID, status: 'active' });
      return (await em().find(CartItem, { cartId: cart.id }))
        .map((line) => ({ productId: line.productId, quantity: line.quantity }))
        .sort((a, b) => a.productId.localeCompare(b.productId));
    });

  it('merges the guest basket, takes the guest comparison over, and does the same after a second step', async () => {
    // --- the password sign-in -----------------------------------------------------------------
    const basket = await guestBasket(SEED_PRODUCT_101_ID);
    const compared = await app!.inject({
      method: 'POST',
      url: '/api/v1/comparisons/me/products',
      payload: { productId: SEED_PRODUCT_101_ID },
    });
    expect(compared.statusCode, compared.body).toBe(200);
    const compareToken = compared.cookies.find((cookie) => cookie.name === 'compare_token')!.value;

    const first = await signIn({ b2b_cart_anon: basket, compare_token: compareToken });
    expect(first.json().data.basketMerge?.outcome).toBe('adopted');
    // A storefront of 0.116.0 told about a merge under the old name answers errors until its cookie expires.
    expect(first.json().data).not.toHaveProperty('cartMerge');
    expect(first.cookies.find((cookie) => cookie.name === 'b2b_cart_anon')?.value).toBe('');
    expect(await lines()).toEqual([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
    expect(await outsideRequest(() => em().count(Comparison, { customerAccountId: TEST_CUSTOMER_EMPTY_ID }))).toBe(1);

    // A storefront of 0.116.0 is not told of the merge, so its browser keeps the merged basket's cookie. After
    // signing out it must get a new basket, never the merged one and never an error.
    const kept = await app!.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_102_ID, quantity: 1 },
      cookies: { b2b_cart_anon: basket },
    });
    expect(kept.statusCode, kept.body).toBe(200);
    expect(kept.json().data.items).toHaveLength(1);
    expect(await lines()).toEqual([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);

    // --- the second step ----------------------------------------------------------------------
    const session = { b2b_session: first.cookies.find((cookie) => cookie.name === 'b2b_session')!.value };
    const setup = await app!.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: session });
    expect(setup.statusCode, setup.body).toBe(200);
    const totp = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(setup.json().data.secret) });
    const activate = await app!.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      payload: { code: totp.generate() },
      cookies: session,
    });
    expect(activate.statusCode, activate.body).toBe(200);

    const second = await guestBasket(SEED_PRODUCT_102_ID);
    const password = await signIn({ b2b_cart_anon: second });
    expect(password.json().data.status).toBe('mfaRequired');
    const verify = await app!.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/mfa/verify',
      payload: { challengeId: password.json().data.challengeId, code: activate.json().data.recoveryCodes[0] },
      cookies: { b2b_cart_anon: second },
    });
    expect(verify.statusCode, verify.body).toBe(200);
    expect(verify.json().data.basketMerge?.outcome).toBe('merged');
    expect(await lines()).toEqual([
      { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      { productId: SEED_PRODUCT_102_ID, quantity: 1 },
    ]);

    // --- a federated sign-in: the same port, with the channel it was started on ---------------
    // The exchange itself is `test/integration/mfa/customer-oauth-basket-carry-over.test.ts`'s.
    const third = await guestBasket(SEED_PRODUCT_102_ID);
    const failures: string[] = [];
    const completion = await outsideRequest(async () =>
      composition!.container.resolve<CustomerSignInCompletionPort>('customerSignInCompletionPort').complete({
        customerAccountId: TEST_CUSTOMER_EMPTY_ID,
        cookies: { b2b_cart_anon: third },
        salesChannelId: await systemDefaultSalesChannelId(em()),
        log: { error: (details, message) => failures.push(`${message} ${String((details as { err?: unknown }).err)}`) },
      }),
    );
    expect(failures).toEqual([]);
    expect(completion).toMatchObject({ basketMerge: { outcome: 'merged' }, cartMerge: null, clearAnonymousCartCookie: true });
    expect(await lines()).toEqual([
      { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      { productId: SEED_PRODUCT_102_ID, quantity: 2 },
    ]);
  });

  it('gives a private customer who registers the basket and the comparison they had as a guest', async () => {
    const basket = await guestBasket(SEED_PRODUCT_101_ID);
    const compared = await app!.inject({
      method: 'POST',
      url: '/api/v1/comparisons/me/products',
      payload: { productId: SEED_PRODUCT_101_ID },
    });
    const compareToken = compared.cookies.find((cookie) => cookie.name === 'compare_token')!.value;

    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: {
        email: `i3096-${randomUUID()}@example.com`,
        password: 'a-very-strong-pass-3096',
        firstName: 'Jan',
        lastName: 'Nowy',
        acceptedTermsVersion: '2025-01',
      },
      cookies: { b2b_cart_anon: basket, compare_token: compareToken },
    });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().data.basketMerge?.outcome).toBe('adopted');
    expect(res.cookies.find((cookie) => cookie.name === 'b2b_cart_anon')?.value).toBe('');
    const customerAccountId = res.json().data.customerAccount.id as string;
    await outsideRequest(async () => {
      const cart = await em().findOneOrFail(Cart, { customerAccountId, status: 'active' });
      expect(await em().count(CartItem, { cartId: cart.id, productId: SEED_PRODUCT_101_ID })).toBe(1);
      expect(await em().count(Comparison, { customerAccountId })).toBe(1);
    });
  });
});
