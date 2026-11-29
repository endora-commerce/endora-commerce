import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import { CustomerAccount } from '../../helpers/package-entities.js';

/**
 * `specs/193-admin-form-extensions/` WP-E3, T048 (FR-013, FR-015, FR-016,
 * D-300.1) — the customer page's slot values travel on the writes it already
 * makes, and come back on its read.
 *
 * - `PATCH /api/v1/admin/customers/:id/custom-fields` carries `extensions`
 *   beside the custom-field values and hands it to
 *   `customer.custom_fields.update` unchanged, so a key no present hook module
 *   claims there is refused before anything is written. The body stays the flat
 *   custom-field bag it was: `extensions` is the slot envelope only when it is
 *   an object, which no customer custom-field value can be.
 * - `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` (the
 *   member profile) carries `extensions` to `customer_account.update_profile`.
 * - `GET /api/v1/admin/customers/:id?extensions=…` answers `extensions`, with
 *   only the modules that serve the customer on admin reads (none on this
 *   composition); without the parameter the detail is what it always was.
 *
 * No module of the composition hooks either action, so every non-empty slice
 * is unclaimed: what these tests hold is that the slice reaches the Command
 * (its refusal is the Command's), that nothing is written then, and that an
 * empty or absent `extensions` changes nothing.
 */

const SESSION = { b2b_session: 'stub-admin-session' };

describe('extensions on the customer page’s writes and read (193 T048)', () => {
  let h: BackendServerHandle;
  let customerId: string;
  let organizationId: string;

  const patchCustomFields = (payload: unknown) =>
    h.app.inject({ method: 'PATCH', url: `/api/v1/admin/customers/${customerId}/custom-fields`, cookies: SESSION, payload: payload as object });
  const patchProfile = (payload: Record<string, unknown>) =>
    h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/organizations/${organizationId}/members/${customerId}`,
      cookies: SESSION,
      payload,
    });
  const entries = (action: string) => h.em().fork().find(AuditLogEntry, { objectId: customerId, action });
  const account = () => h.em().fork().findOne(CustomerAccount, { id: customerId });

  beforeAll(async () => {
    h = await setupBackendServer();
    const reconciler = new ManifestReconciler(h.em());
    await reconciler.apply([customersManifest.settings!]);
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/customers.allow_registration_without_organization/value',
      cookies: SESSION,
      payload: { scope: 'all', value: true },
    });
    const email = `extensions-${Date.now()}@example.test`;
    const registered = await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: { email, password: 'a-very-strong-pass', firstName: 'Slot', lastName: 'Holder', acceptedTermsVersion: 'v1' },
    });
    expect(registered.statusCode, registered.body).toBeLessThan(300);
    const row = (await h.em().findOne(CustomerAccount, { email }))!;
    customerId = row.id;
    organizationId = row.organizationId;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('PATCH /api/v1/admin/customers/:id/custom-fields', () => {
    it('hands extensions to customer.custom_fields.update: a key nobody claims is refused, and nothing is written', async () => {
      const before = (await entries('customer.custom_fields.update')).length;
      const res = await patchCustomFields({ extensions: { nobody_here: { note: 'x' } } });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect(await entries('customer.custom_fields.update')).toHaveLength(before);
    });

    it('answers an empty extensions object exactly as the bag without it', async () => {
      const res = await patchCustomFields({ extensions: {} });
      expect(res.statusCode, res.body).toBe(200);
      const written = await entries('customer.custom_fields.update');
      expect(written.at(-1)?.stateAfter).not.toHaveProperty('extensions');
      expect((await account())?.customFieldValues ?? {}).not.toHaveProperty('extensions');
    });

    it('refuses a malformed extensions object at the boundary', async () => {
      const nine = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`acme_${index}`, {}]));
      for (const extensions of [nine, { 'Not-A-Module': {} }]) {
        const res = await patchCustomFields({ extensions });
        expect(res.statusCode, JSON.stringify(extensions)).toBe(400);
      }
    });

    it('reads an extensions key that is not an object as the custom field it would name, as before', async () => {
      // No customer custom field is defined here, so the value port refuses the
      // unknown key — the same answer a body without the envelope gets.
      const named = await patchCustomFields({ extensions: 'a value' });
      const plain = await patchCustomFields({ not_defined_here: 'a value' });
      expect(named.statusCode, named.body).toBe(plain.statusCode);
      expect(named.statusCode).not.toBe(400);
    });
  });

  describe('PATCH /api/v1/admin/organizations/:id/members/:customerAccountId (the member profile)', () => {
    it('hands extensions to customer_account.update_profile: a key nobody claims is refused, and nothing changes', async () => {
      const res = await patchProfile({ firstName: 'Changed', extensions: { nobody_here: { note: 'x' } } });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json()).toMatchObject({ error: { code: 'COMMAND_EXTENSION_UNCLAIMED' } });
      expect((await account())?.firstName).toBe('Slot');
      expect(await entries('customer_account.update_profile')).toHaveLength(0);
    });

    it('writes as before with an empty extensions object', async () => {
      const res = await patchProfile({ firstName: 'Renamed', extensions: {} });
      expect(res.statusCode, res.body).toBe(200);
      expect((await account())?.firstName).toBe('Renamed');
      const written = await entries('customer_account.update_profile');
      expect(written).toHaveLength(1);
      expect(written[0]!.stateAfter).not.toHaveProperty('extensions');
    });
  });

  describe('GET /api/v1/admin/customers/:id', () => {
    it('answers extensions when the request names modules, holding only the ones that serve the customer', async () => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${customerId}?extensions=acme_erp`, cookies: SESSION });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: Record<string, unknown> }).data['extensions']).toEqual({});
    });

    it('answers the detail it always did without the parameter', async () => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${customerId}`, cookies: SESSION });
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: Record<string, unknown> }).data).not.toHaveProperty('extensions');
    });

    it('refuses a malformed extensions parameter', async () => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${customerId}?extensions=Not-A-Module`, cookies: SESSION });
      expect(res.statusCode, res.body).toBe(400);
    });
  });
});
