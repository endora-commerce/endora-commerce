import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';

/**
 * `specs/196-newsletter-consents/` T065, research R-14 — the newsletter no longer depends on `cms`.
 *
 * The edge stood only for the boot seed of the `newsletter_consent` CMS block, which registration
 * rendered as its consent label. The consents are the newsletter's own definitions now, so the spec's
 * edge case holds: with the CMS switched off the newsletter stays on, and registration and the account
 * page still read its consents (`GET /api/v1/newsletter/consents`). Dependencies fail closed
 * (Principle XVII), so this would be impossible while the edge stood.
 */
describe('newsletter with cms off (T065)', () => {
  let h: BackendServerHandle;
  const channel = { 'x-sales-channel': 'default' };

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function newsletterPresent(): Promise<boolean | undefined> {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/module-presence', headers: channel });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { modules: Array<{ id: string; present: boolean }> }).modules.find((m) => m.id === 'newsletter')
      ?.present;
  }

  it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
    'keeps the newsletter present and its consents served while cms is off (%s)',
    async (axis) => {
      await withModuleOff('cms', axis, async () => {
        expect(await newsletterPresent()).toBe(true);
        const res = await h.app.inject({ method: 'GET', url: '/api/v1/newsletter/consents', headers: channel });
        expect(res.statusCode, res.body).toBe(200);
        const codes = (res.json() as { data: { items: Array<{ code: string }> } }).data.items.map((item) => item.code);
        expect(codes).toContain('newsletter_marketing');
      });
    },
  );
});
