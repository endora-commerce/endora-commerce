import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';

/**
 * `specs/173-b2c-address-book-merge/` SC-001 — for an individual (B2C) customer,
 * the addresses on "My addresses" / "Moje adresy" are the addresses checkout
 * offers, in both directions and in both languages.
 *
 * The storefront pages are pinned by `storefront/test/account/address-book.test.tsx`
 * (T-S1, T-S3): `/addresses` adds through `createAddressAction` and lists through
 * `listAddresses`; checkout lists through `listAddresses` and creates a typed
 * address through `createAddress` before it places the order. Both clients are
 * `storefront/lib/api/organization.ts`, so the calls are
 * `POST` and `GET /api/v1/organizations/mine/addresses`. This test makes those
 * calls, each with the payload its page sends, for a customer registered through
 * the storefront's own sign-up (so the account stands in a real personal
 * Organization), and reads each address back through the other page's call.
 */
describe('SC-001 — one address book for a B2C customer, /addresses ↔ checkout (spec 173)', () => {
  let h: BackendServerHandle;
  let cookie: string;

  function cookieFromResponse(setCookie: string | string[] | undefined): string {
    const raw = Array.isArray(setCookie) ? setCookie.join('\n') : String(setCookie ?? '');
    const m = raw.match(/b2b_session=([^;]+)/);
    if (!m) throw new Error(`no b2b_session cookie in: ${raw}`);
    return decodeURIComponent(m[1]!);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([customersManifest.settings!]);
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/customers.allow_registration_without_organization/value',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { scope: 'all', value: true },
    });
    const reg = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: {
        email: `sc001-${Date.now()}@example.test`,
        password: 'a-very-strong-pass',
        firstName: 'Anna',
        lastName: 'Nowak',
        acceptedTermsVersion: 'v1',
      },
    });
    expect(reg.statusCode, reg.body).toBe(201);
    cookie = cookieFromResponse(reg.headers['set-cookie']);
    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me', cookies: { b2b_session: cookie } });
    expect(me.statusCode, me.body).toBe(200);
    expect((me.json() as { data: { organization: { isPersonal: boolean } } }).data.organization.isPersonal).toBe(
      true,
    );
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function create(payload: Record<string, unknown>, language: 'en' | 'pl'): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/mine/addresses',
      cookies: { b2b_session: cookie },
      headers: { 'accept-language': language },
      payload,
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function list(language: 'en' | 'pl'): Promise<Array<{ id: string; street: string; isDefault: boolean }>> {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/organizations/mine/addresses',
      cookies: { b2b_session: cookie },
      headers: { 'accept-language': language },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Array<{ id: string; street: string; isDefault: boolean }> }).data;
  }

  describe.each(['en', 'pl'] as const)('in %s', (language) => {
    it('an address added on /addresses is offered at checkout', async () => {
      // `createAddressAction`'s payload: the form's fields, the country upper-cased, and the
      // default flag the form offers.
      const id = await create(
        {
          kind: 'delivery',
          recipientName: 'Anna Home',
          street: `ul. Domowa 1 (${language})`,
          city: 'Gdańsk',
          postalCode: '80-001',
          country: 'PL',
          isDefault: true,
        },
        language,
      );
      const offered = await list(language);
      expect(offered.find((a) => a.id === id)).toMatchObject({ street: `ul. Domowa 1 (${language})`, isDefault: true });
    });

    it('an address typed at checkout is listed on /addresses', async () => {
      // `buildPlaceOrderPayload`'s payload: the typed fields, no default flag, phone only when typed.
      const id = await create(
        {
          kind: 'delivery',
          recipientName: 'Anna Office',
          street: `ul. Biurowa 9 (${language})`,
          city: 'Sopot',
          postalCode: '81-001',
          country: 'PL',
        },
        language,
      );
      const listed = await list(language);
      expect(listed.find((a) => a.id === id)).toMatchObject({ street: `ul. Biurowa 9 (${language})` });
    });
  });
});
