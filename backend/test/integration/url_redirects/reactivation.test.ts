import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { matchRedirect, type CompiledRedirectMap } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T038, review of PR #2735 (S3) — off → on. While the module is off its
 * gated subscribers drop the owners' change events, so a product key changed meanwhile asks for
 * no compile. Switched back on, the module must not keep serving the map compiled before it went
 * off: every channel's serving copy is dropped, and the next read compiles the current addresses.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

describe('url_redirects re-activation (213 T038; PR #2735 review S3)', () => {
  let h: BackendServerHandle;
  const jobs: string[] = [];
  const queue = {
    add: async (_name: string, data: { channelId: string }) => {
      jobs.push(data.channelId);
      return {};
    },
    close: async () => undefined,
  };
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const productId = randomUUID();
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const service = () =>
    h.container.resolve<{ compile(channelId: string): Promise<unknown>; publicMap(channelId: string): Promise<CompiledRedirectMap> }>(
      'urlRedirectCompileService',
    );
  const request = { rawPath: `/reactivate-old-${tag}`, search: '', language: null };

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: queue } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"213 reactivation"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, `urr-${tag}`],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Reactivation product', null, now(), now())`,
      [productId, `URR-${tag}`.toUpperCase(), `before-${tag}`],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelId, productId]);
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: channelId,
        languageCode: null,
        matchType: 'exact',
        source: request.rawPath,
        target: { kind: 'entity', entityType: 'product', entityId: productId },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelId]);
      await sql(`delete from sales_channel_products where product_id = ?`, [productId]);
      await sql(`delete from products where id = ?`, [productId]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  it('serves the current address after the module is switched back on', async () => {
    await service().compile(channelId);
    expect(matchRedirect(await service().publicMap(channelId), request)).toMatchObject({ location: `/en/p/before-${tag}` });

    await withModuleOff('url_redirects', 'deactivated', async () => {
      await sql(`update products set slug = ? where id = ?`, [`after-${tag}`, productId]);
      h.eventBus.emit('product.updated.v1' as never, { eventId: randomUUID(), occurredAt: new Date().toISOString(), productId, urlKeys: [] } as never);
    });

    // The drop runs from the presence install, asynchronously; it lands within a moment.
    await vi.waitFor(async () => {
      expect(matchRedirect(await service().publicMap(channelId), request)).toMatchObject({ location: `/en/p/after-${tag}` });
    });
  });
});
