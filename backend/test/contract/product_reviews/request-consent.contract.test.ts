import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  PRODUCT_REVIEWS_SETTING_CODES as CODES,
  PRODUCT_REVIEW_REQUEST_CONSENT_PURPOSE as PURPOSE,
  productReviewRequestConsentStateSchema,
  type ProductReviewRequestConsentState,
} from '@endora-commerce/contracts';
import { TEST_CONSENT_SENDER, clearConsentSender, setConsentSender } from '../../helpers/consent-sender.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import {
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  deletePurchases,
  insertPurchase,
  offerEnglishOnChannelA,
  readRows,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';
import { OTHER_TEST_CUSTOMER_ID, OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/215-product-reviews/` T097 — the customer's consent to review requests (contracts/storefront-api.md
 * §2; FR-062 – FR-064). The consent is written by the register of `customer_accounts`; what this module
 * adds is whether requests are offered on the channel, and whether the order named is the caller's.
 */

const ROUTE = '/api/v1/me/product-reviews/request-consent';
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const NOTHING = '00000000-0000-4000-8000-0000000215f0';

describe('product_reviews — the consent to review requests', () => {
  let h: BackendServerHandle;
  const orders: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    await offerEnglishOnChannelA(h);
    await seedOtherTestCustomer(h.em().fork());
  }, 120_000);

  beforeEach(async () => {
    await setConsentSender(h, [PR_CHANNEL_A]);
  });

  afterEach(async () => {
    await clearConsentSender(h, [PR_CHANNEL_A, PR_CHANNEL_B]);
    await readRows(h, `delete from "customer_communication_consents"`);
    await deletePurchases(h, orders.splice(0));
    await resetReviewSettings(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const call = (method: 'GET' | 'POST' | 'DELETE', input: { payload?: unknown; cookies?: Record<string, string>; language?: string; channel?: string } = {}) =>
    h.app.inject({
      method,
      url: ROUTE,
      cookies: input.cookies ?? CUSTOMER,
      headers: { 'x-sales-channel': input.channel ?? PR_CHANNEL_A, 'accept-language': input.language ?? 'pl-PL' },
      ...(input.payload === undefined ? {} : { payload: input.payload as object }),
    });
  const stateOf = (res: { json(): unknown }): ProductReviewRequestConsentState =>
    productReviewRequestConsentStateSchema.parse((res.json() as { data: unknown }).data);
  const codeOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;
  const shownHash = async (language = 'pl-PL') => stateOf(await call('GET', { language })).wording!.textHash;
  const stored = () => readRows(h, `select * from "customer_communication_consents" order by "created_at"`);
  const switchOn = () => setReviewSetting(h, CODES.REQUESTS_ENABLED, true, [PR_CHANNEL_A]);
  const orderOf = async (customerAccountId: string, organizationId: string) => {
    const id = await insertPurchase(h, {
      customerAccountId,
      organizationId,
      salesChannelId: await channelIdOf(h, PR_CHANNEL_A),
      productId: SEED_PRODUCT_101_ID,
    });
    orders.push(id);
    return id;
  };

  it('asks for a session on every route', async () => {
    for (const method of ['GET', 'POST', 'DELETE'] as const) {
      expect((await call(method, { cookies: {}, ...(method === 'POST' ? { payload: { source: 'x' } } : {}) })).statusCode, method).toBe(401);
    }
  });

  it('answers the state, the text in the shopper’s language and its hash, for nobody else to keep', async () => {
    await switchOn();
    const pl = await call('GET');
    expect(pl.statusCode, pl.body).toBe(200);
    expect(pl.headers['cache-control']).toBe('private, no-store');
    const [polish, english] = [stateOf(pl), stateOf(await call('GET', { language: 'en-US' }))];
    expect(polish).toMatchObject({ offered: true, active: false, grantedAt: null, source: null });
    expect(polish.wording!.text).toMatch(/^Zgadzam się/);
    expect(english.wording!.text).toMatch(/^I agree/);
    expect(polish.wording!.textHash).not.toBe(english.wording!.textHash);
    for (const { wording } of [polish, english]) {
      expect(wording!.text).toContain(TEST_CONSENT_SENDER.name);
      expect(wording!.notice).toContain(TEST_CONSENT_SENDER.name);
      expect(wording!.privacyPolicyUrl).toBe(TEST_CONSENT_SENDER.privacyPolicyUrl);
      expect(`${wording!.text}${wording!.notice}`).not.toMatch(/[{}]/);
    }
  });

  it.each(['name', 'privacyPolicyUrl'] as const)('is not offered while the shop has not given its %s', async (missing) => {
    await switchOn();
    await setConsentSender(h, [PR_CHANNEL_A], { [missing]: '' });
    expect(stateOf(await call('GET'))).toMatchObject({ offered: false, active: false, wording: null });
    const res = await call('POST', { payload: { source: 'account', textHash: 'a'.repeat(64) } });
    expect(res.statusCode).toBe(422);
    expect(codeOf(res)).toBe('PRODUCT_REVIEW_REQUESTS_NOT_OFFERED');
    expect(await stored()).toEqual([]);
  });

  it('is not offered while the shop’s own wording does not name the sender; withdrawing still answers, and the shop is told', async () => {
    await switchOn();
    expect((await call('POST', { payload: { source: 'account', textHash: await shownHash() } })).statusCode).toBe(200);
    const override = { surface: 'platform', namespace: 'product_reviews', key: 'requestConsent.text', language: 'pl', salesChannelId: null };
    const editor = (method: 'PUT' | 'DELETE', payload: object) =>
      h.app.inject({ method, url: '/api/v1/admin/i18n/translations/override', cookies: ADMIN, payload });
    const saved = await editor('PUT', { ...override, forms: { other: 'Zgadzam się na e-maile.' } });
    expect(saved.statusCode, saved.body).toBe(200);
    try {
      // The consent given before holds; nobody new is asked.
      expect(stateOf(await call('GET'))).toMatchObject({ offered: false, active: true, wording: null });
      const settings = await h.app.inject({ method: 'GET', url: '/api/v1/admin/settings', cookies: ADMIN });
      expect(settings.body).toContain('consent_text_unnamed');
      const withdrawn = await call('DELETE');
      expect(withdrawn.statusCode, withdrawn.body).toBe(200);
      expect(stateOf(withdrawn)).toMatchObject({ offered: false, active: false, wording: null });
      expect((await stored())[0]).toMatchObject({ withdrawal_source: 'account' });
      const refused = await call('POST', { payload: { source: 'account', textHash: 'a'.repeat(64) } });
      expect([refused.statusCode, codeOf(refused)]).toEqual([422, 'COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE']);
    } finally {
      await editor('DELETE', { ...override, revision: 1 });
    }
    expect(stateOf(await call('GET'))).toMatchObject({ offered: true });
  });

  it('given in one shop it is not given in another, and withdrawing it there leaves it here', async () => {
    await switchOn();
    await call('POST', { payload: { source: 'account', textHash: await shownHash() } });
    expect(stateOf(await call('GET')).active).toBe(true);
    expect(stateOf(await call('GET', { channel: PR_CHANNEL_B })).active).toBe(false);
    await call('DELETE', { channel: PR_CHANNEL_B });
    expect(stateOf(await call('GET')).active).toBe(true);
  });

  it('is offered per channel, and only where reviews are collected', async () => {
    expect(stateOf(await call('GET')).offered).toBe(false);
    await switchOn();
    expect(stateOf(await call('GET')).offered).toBe(true);
    expect(stateOf(await call('GET', { channel: PR_CHANNEL_B })).offered).toBe(false);
    await setReviewSetting(h, CODES.CHANNEL_ENABLED, false, [PR_CHANNEL_A]);
    expect(stateOf(await call('GET')).offered).toBe(false);
  });

  it('a grant at the checkout is recorded once, with its order and the text shown', async () => {
    await switchOn();
    const from = new Date();
    const orderId = await orderOf(TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID);
    const payload = { source: 'checkout', orderId, textHash: await shownHash() };
    const res = await call('POST', { payload });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(stateOf(res)).toMatchObject({ offered: true, active: true, source: 'checkout', grantedAt: expect.any(String) });
    expect((await call('POST', { payload })).statusCode).toBe(200);
    const rows = await stored();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      customer_account_id: TEST_CUSTOMER_ID,
      purpose_code: PURPOSE,
      source: 'checkout',
      provenance_kind: 'order',
      provenance_id: orderId,
      sales_channel_id: await channelIdOf(h, PR_CHANNEL_A),
      language: 'pl-PL',
      text_hash: payload.textHash,
    });
    expect(rows[0]!['text']).toContain(TEST_CONSENT_SENDER.name);
    expect(rows[0]!['sender_name']).toBe(TEST_CONSENT_SENDER.name);
    const entries = (await h.auditLogService.query({ action: 'communication_consent.grant' })).filter((entry) => entry.actedAt >= from);
    expect(entries).toHaveLength(1);
  });

  it('a text that changed since it was shown is refused and stored nowhere', async () => {
    await switchOn();
    const res = await call('POST', { payload: { source: 'account', textHash: 'a'.repeat(64) } });
    expect(res.statusCode).toBe(409);
    expect(codeOf(res)).toBe('COMMUNICATION_CONSENT_TEXT_CHANGED');
    expect(await stored()).toEqual([]);
  });

  it('somebody else’s order, or none, is not found', async () => {
    await switchOn();
    const textHash = await shownHash();
    const theirs = await orderOf(OTHER_TEST_CUSTOMER_ID, OTHER_TEST_ORGANIZATION_ID);
    for (const orderId of [theirs, NOTHING]) {
      const res = await call('POST', { payload: { source: 'checkout', orderId, textHash } });
      expect(res.statusCode, res.body).toBe(404);
      expect(codeOf(res)).toBe('ORDER_NOT_FOUND');
    }
    expect(await stored()).toEqual([]);
  });

  it('where no requests are sent there is nothing to agree to', async () => {
    const res = await call('POST', { payload: { source: 'account', textHash: await shownHash() } });
    expect(res.statusCode).toBe(422);
    expect(codeOf(res)).toBe('PRODUCT_REVIEW_REQUESTS_NOT_OFFERED');
    expect(await stored()).toEqual([]);
  });

  it('a body naming a text, an account or an order without a checkout is refused', async () => {
    await switchOn();
    const textHash = await shownHash();
    for (const extra of [{ text: 'x' }, { customerAccountId: NOTHING }, { orderId: NOTHING }]) {
      expect((await call('POST', { payload: { source: 'account', textHash, ...extra } })).statusCode).toBe(400);
    }
  });

  it('withdraws, also after the channel stopped asking, and answers the same when nothing is active', async () => {
    await switchOn();
    await call('POST', { payload: { source: 'account', textHash: await shownHash() } });
    await setReviewSetting(h, CODES.REQUESTS_ENABLED, false, [PR_CHANNEL_A]);
    for (let i = 0; i < 2; i += 1) {
      const res = await call('DELETE');
      expect(res.statusCode, res.body).toBe(200);
      expect(stateOf(res)).toMatchObject({ offered: false, active: false, grantedAt: null, source: null });
    }
    expect(await stored()).toMatchObject([{ withdrawal_source: 'account' }]);
  });

  it('an administrator acting for the customer cannot agree, and can withdraw', async () => {
    await switchOn();
    const textHash = await shownHash();
    await call('POST', { payload: { source: 'account', textHash } });
    const opened = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { customerAccountId: TEST_CUSTOMER_ID },
    });
    const cookies = Object.fromEntries(opened.cookies.map((cookie) => [cookie.name, cookie.value]));
    expect((await call('DELETE', { cookies })).statusCode).toBe(200);
    const res = await call('POST', { payload: { source: 'account', textHash }, cookies });
    expect(res.statusCode, res.body).toBe(403);
    expect(codeOf(res)).toBe('COMMUNICATION_CONSENT_ON_BEHALF_REFUSED');
  });
});
