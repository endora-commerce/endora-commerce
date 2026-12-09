import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { registerValues } from '@endora-commerce/platform/composition';
import { SettingNotRegistered, SettingOutOfScopeForChannel } from '../../../src/kernel/index.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  CONSOLIDATE_LINES_SETTING,
  acceptedMultiLineQuote,
  basketLines,
  resetConsolidation,
  setConsolidation,
} from '../../helpers/quote-consolidation.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const PROBE_STOREFRONT = 'https://consolidation-probe.example.test';

/**
 * `specs/205-quote-conversion-line-consolidation/` FR-003 (Q-1), Principle XII — the setting that
 * governs a conversion is the one resolved for the channel the basket is seeded on: the quote's own
 * channel, for the buyer (199 T037) and the operator alike; for a legacy quote on no channel, the
 * channel converted on.
 *
 * Channel A is an EUR probe channel; channel B is the one a buyer request without a channel header
 * resolves to. Each case is run both ways round — on for A only, then on for B only — so a pass
 * cannot come from reading the other channel's value.
 */
describe('205 — line consolidation follows the basket’s sales channel', () => {
  let h: BackendServerHandle;
  let probe: ChannelAssortment;
  let channelB = { id: '', code: '' };
  /** The channel codes a case gave a value of their own; reset after it. */
  const touched = new Set<string>();

  const sql = <T extends object>(query: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(query, params);

  async function onFor(channelCode: string): Promise<void> {
    await setConsolidation(h, false);
    await setConsolidation(h, true, [channelCode]);
    touched.add(channelCode);
  }

  /** Two lines of one product at one price, raised on A (the probe) or on B (no header). */
  const quoteOn = (channel: 'A' | 'B') =>
    channel === 'A'
      ? acceptedMultiLineQuote(
          h,
          {
            items: [
              { productId: probe.soldHereId, quantity: 5, agreedUnitPrice: 9 },
              { productId: probe.soldHereId, quantity: 3, agreedUnitPrice: 9 },
            ],
          },
          { headers: { 'x-sales-channel': probe.code } },
        )
      : acceptedMultiLineQuote(h, {
          items: [
            { productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 10 },
            { productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 10 },
          ],
        });

  /** The buyer's conversion, on A (`x-sales-channel`) or on B (no header). */
  async function convertOn(id: string, channel: 'A' | 'B'): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${id}/convert-to-order`,
      cookies: BUYER,
      ...(channel === 'A' ? { headers: { 'x-sales-channel': probe.code } } : {}),
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { cartId: string } }).data.cartId;
  }

  async function prepare(id: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/quote-requests/${id}/prepare-customer-basket`,
      cookies: ADMIN,
      payload: {},
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { cartId: string } }).data.cartId;
  }

  const quantities = async (cartId: string) => (await basketLines(h, cartId)).map((line) => line.quantity);

  const basketChannel = async (cartId: string) =>
    (await sql<{ sales_channel_id: string }>(`select "sales_channel_id" from "carts" where "id" = ?`, [cartId]))[0]!
      .sales_channel_id;

  beforeAll(async () => {
    h = await setupBackendServer();
    probe = await seedProbeChannelAssortment(h.em(), 'cons205', { currency: 'EUR' });
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/sales_channels.storefront_url/value',
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [probe.code], value: `${PROBE_STOREFRONT}/` },
    });
    expect(res.statusCode, res.body).toBe(200);
    // Channel B: whatever a buyer request without a channel header records on its quote.
    const probeQuote = await quoteOn('B');
    const [row] = await sql<{ id: string; code: string }>(
      `select sc."id", sc."code" from "quote_requests" q join "sales_channels" sc on sc."id" = q."sales_channel_id" where q."id" = ?`,
      [probeQuote],
    );
    channelB = { id: row!.id, code: row!.code };
    expect(channelB.id).not.toBe(probe.id);
  }, 120_000);

  afterEach(async () => {
    await resetConsolidation(h, [...touched]);
    touched.clear();
  });

  afterAll(async () => {
    if (!h) return;
    await resetConsolidation(h, [...touched]);
    await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/settings/sales_channels.storefront_url/values?salesChannelCodes=${probe.code}`,
      cookies: ADMIN,
    });
    // `quote_requests_sales_channel_fk` is `on delete restrict` — release the probe channel.
    await sql('update "quote_requests" set "sales_channel_id" = null where "sales_channel_id" = ?', [probe.id]);
    await teardownBackendServer(h);
  });

  it('on for A only: a quote on A merges, the same shape on B does not', async () => {
    await onFor(probe.code);
    expect(await quantities(await convertOn(await quoteOn('A'), 'A'))).toEqual([8]);
    expect(await quantities(await convertOn(await quoteOn('B'), 'B'))).toEqual([5, 3]);
  });

  it('on for B only: the quote on A does not merge, the one on B does', async () => {
    await onFor(channelB.code);
    expect(await quantities(await convertOn(await quoteOn('A'), 'A'))).toEqual([5, 3]);
    expect(await quantities(await convertOn(await quoteOn('B'), 'B'))).toEqual([8]);
  });

  it('a quote raised on A and converted from B follows A, the basket’s channel (199 T037)', async () => {
    await onFor(probe.code);
    const merged = await convertOn(await quoteOn('A'), 'B');
    expect(await basketChannel(merged)).toBe(probe.id);
    expect(await quantities(merged)).toEqual([8]);

    await resetConsolidation(h, [...touched]);
    touched.clear();
    await onFor(channelB.code);
    const unmerged = await convertOn(await quoteOn('A'), 'B');
    expect(await basketChannel(unmerged)).toBe(probe.id);
    expect(await quantities(unmerged)).toEqual([5, 3]);
  });

  it('a legacy quote on no channel follows the channel it is converted on', async () => {
    const legacy = async () => {
      const id = await quoteOn('B');
      await sql('update "quote_requests" set "sales_channel_id" = null where "id" = ?', [id]);
      return id;
    };
    await onFor(channelB.code);
    const merged = await convertOn(await legacy(), 'B');
    expect(await basketChannel(merged)).toBe(channelB.id);
    expect(await quantities(merged)).toEqual([8]);

    await resetConsolidation(h, [...touched]);
    touched.clear();
    await onFor(probe.code);
    expect(await quantities(await convertOn(await legacy(), 'B'))).toEqual([5, 3]);
  });

  it('the operator’s prepare follows the quote’s channel', async () => {
    await onFor(probe.code);
    const onA = await prepare(await quoteOn('A'));
    expect(await basketChannel(onA)).toBe(probe.id);
    expect(await quantities(onA)).toEqual([8]);
    expect(await quantities(await prepare(await quoteOn('B')))).toEqual([5, 3]);

    await resetConsolidation(h, [...touched]);
    touched.clear();
    await onFor(channelB.code);
    expect(await quantities(await prepare(await quoteOn('A')))).toEqual([5, 3]);
    expect(await quantities(await prepare(await quoteOn('B')))).toEqual([8]);
  });

  /**
   * Research R-6 and `index.ts`' `settingFor` — the composed read degrades to off for the two
   * failures it may absorb, and any other failure fails the conversion with the basket untouched.
   * The setting is on for every channel, so a read that reached the stored value would merge.
   */
  describe('when the setting cannot be read', () => {
    /** The settings port, failing for the consolidation setting only, for the length of `run`. */
    async function withFailingRead<T>(error: Error, run: () => Promise<T>): Promise<T> {
      const original = h.container.cradle['settingsReadPort'] as Record<string | symbol, unknown> & {
        get: (...args: unknown[]) => Promise<unknown>;
      };
      const get = async (...args: unknown[]) => {
        if (args[0] === CONSOLIDATE_LINES_SETTING) throw error;
        return original.get(...args);
      };
      // Every other method answers from the real port, bound to it.
      const failing = new Proxy(original, {
        get: (target, property) => {
          if (property === 'get') return get;
          const value = Reflect.get(target, property, target);
          return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
        },
      });
      registerValues(h.container, { settingsReadPort: failing });
      try {
        return await run();
      } finally {
        registerValues(h.container, { settingsReadPort: original });
      }
    }

    it('the positive control: readable and on for every channel, the lines merge', async () => {
      await setConsolidation(h, true);
      expect(await quantities(await convertOn(await quoteOn('B'), 'B'))).toEqual([8]);
    });

    it('a setting not registered yet reads as off', async () => {
      await setConsolidation(h, true);
      const id = await quoteOn('B');
      const cartId = await withFailingRead(new SettingNotRegistered(CONSOLIDATE_LINES_SETTING), () => convertOn(id, 'B'));
      expect(await quantities(cartId)).toEqual([5, 3]);
    });

    it('a setting out of scope for the channel reads as off', async () => {
      await setConsolidation(h, true);
      const id = await quoteOn('B');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        const cartId = await withFailingRead(new SettingOutOfScopeForChannel(CONSOLIDATE_LINES_SETTING, channelB.id), () =>
          convertOn(id, 'B'),
        );
        expect(await quantities(cartId)).toEqual([5, 3]);
      } finally {
        warn.mockRestore();
      }
    });

    it('any other failure fails the conversion and leaves the basket as it was (fail closed)', async () => {
      await setConsolidation(h, true);
      // A basket holding one line before the failed conversion.
      await convertOn(
        await acceptedMultiLineQuote(h, { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }] }),
        'B',
      );
      const before = await basketLines(h, { customerAccountId: TEST_CUSTOMER_ID });
      const id = await quoteOn('B');
      const res = await withFailingRead(new Error('settings store unavailable'), () =>
        h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${id}/convert-to-order`, cookies: BUYER, payload: {} }),
      );
      expect(res.statusCode, res.body).toBe(500);
      expect(await basketLines(h, { customerAccountId: TEST_CUSTOMER_ID })).toEqual(before);
    });
  });
});
