import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `url_redirects` off-state — Constitution XVII, `specs/213-url-redirects/` T020, research R-7.
 *
 * With the module off on either axis (operator deactivation through `url_redirects.enabled`, or
 * platform-unavailable) every route it owns answers `503 MODULE_DISABLED`, the presence projection
 * reports it absent (so no palette action, nav entry or settings group reaches the admin), its
 * settings are not editable, its rules are untouched, and switching it back on restores all of it.
 *
 * The admin rule and channel routes and the storefront map and resolve routes are declared here;
 * the telemetry route joins this declaration as it lands.
 *
 * Independence (ruling OQ-1): product former-key resolution belongs to `catalog` and follows
 * `seo`, so it answers the same with this module on or off; and with `seo` off this module's
 * routes still answer.
 */
describe('url_redirects off-state (213 T020)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const BASE = '/api/v1/admin/url-redirects';
  let ruleId: string;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    const created = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: admin,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source: `/off-${randomUUID()}`, target: { kind: 'path', path: '/on' } },
    });
    expect(created.statusCode, created.body).toBe(201);
    ruleId = (created.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('is absent from every surface while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, 'url_redirects', {
      routes: [
        { url: `${BASE}/rules`, cookies: admin },
        { url: `${BASE}/rules/${ruleId}`, cookies: admin },
        { method: 'POST', url: `${BASE}/rules`, cookies: admin, payload: { junk: true } },
        { method: 'PATCH', url: `${BASE}/rules/${ruleId}`, cookies: admin, payload: { junk: true } },
        { method: 'DELETE', url: `${BASE}/rules/${randomUUID()}`, cookies: admin },
        { method: 'POST', url: `${BASE}/rules/bulk`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/rules/validate`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: `${BASE}/rules/check-url`, cookies: admin, payload: { junk: true } },
        { url: `${BASE}/channels`, cookies: admin },
        { url: `${BASE}/target-entity-types`, cookies: admin },
        { url: '/api/v1/storefront/url-redirects/map' },
        { method: 'POST', url: '/api/v1/storefront/url-redirects/resolve', payload: { path: '/x', search: '', language: null } },
      ],
      adminPresence: { cookies: admin },
      settingWrite: { code: 'url_redirects.case_sensitive', value: true, cookies: admin },
    });
  });

  it('leaves the rules untouched while off', async () => {
    await withModuleOff('url_redirects', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
      expect(res.statusCode).toBe(503);
    });
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ id: ruleId, target: { kind: 'path', path: '/on' }, version: 1 });
  });

  it('leaves product former-key resolution to catalog: the same answer on and off', async () => {
    const probe = () =>
      h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/products/resolve/no-such-key-${randomUUID().slice(0, 8)}`,
        headers: { 'x-sales-channel': 'default' },
      });
    const on = await probe();
    const off = await withModuleOff('url_redirects', 'deactivated', probe);
    expect(off.statusCode).toBe(on.statusCode);
    expect(off.json().error?.code).toBe(on.json().error?.code);
    expect(off.json().error?.code).not.toBe('MODULE_DISABLED');
  });

  it('keeps answering with seo off (the switches are independent)', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${ruleId}`, cookies: admin });
      expect(res.statusCode).toBe(200);
    });
  });
});
