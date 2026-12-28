import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel, Setting, SettingValue } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { systemDefaultSalesChannel } from '../../helpers/sales-channel-fixtures.js';

/**
 * The default robots policy is per sales channel (Constitution XII;
 * `specs/144-seo-search-engine-robots/` FR-002, FR-005).
 *
 * The failure this file exists to refuse is one channel's `noindex` being
 * served for another: a shop taken out of search because a neighbouring
 * channel is a staging copy, or — the direction that motivated the feature — a
 * demo left indexable because its policy was answered from a channel that has
 * none. So every case names two channels and asserts on both.
 */
describe('default robots policy — sales-channel scope', () => {
  let h: BackendServerHandle;
  let systemDefault: string;
  const admin = { b2b_session: 'stub-admin-session' };
  const A = 'pl_retail';
  const B = 'pl_b2b_vip';
  const SETTING = '/api/v1/admin/settings/seo.default_robots';

  beforeAll(async () => {
    h = await setupBackendServer();
    systemDefault = (await systemDefaultSalesChannel(h.em())).code;
    // The cases below are only about isolation if the three channels are three.
    expect(new Set([A, B, systemDefault]).size).toBe(3);
  });

  afterEach(async () => {
    for (const url of [
      `${SETTING}/values?salesChannelCodes=${A},${B},${systemDefault}`,
      `${SETTING}/values`,
    ]) {
      const res = await h.app.inject({ method: 'DELETE', url, cookies: admin });
      expect(res.statusCode, res.body).toBe(200);
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const storeFor = async (channels: readonly string[] | 'all', value: string): Promise<void> => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `${SETTING}/value`,
      cookies: admin,
      payload:
        channels === 'all'
          ? { scope: 'all', value }
          : { scope: 'subset', salesChannelCodes: channels, value },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  const policyFor = async (channel: string | null): Promise<unknown> => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/seo/robots-policy',
      ...(channel !== null ? { headers: { 'x-sales-channel': channel } } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    // The rule for filtered listings is another setting's, held at the end of this file.
    const { listings: _listings, ...policy } = (res.json() as { data: Record<string, unknown> }).data;
    return policy;
  };

  it('answers each channel its own value and never a neighbour’s', async () => {
    await storeFor([A], 'NOINDEX, NOFOLLOW');

    expect(await policyFor(A)).toEqual({ index: false, follow: false });
    expect(await policyFor(B)).toEqual({ index: true, follow: true });
  });

  it('answers the system-default channel when the request names none — not an aggregate', async () => {
    // Two channels restricted, the system default left alone: a request with no
    // channel is that channel's, so it is not restricted. An implementation that
    // answered "the most restrictive value any channel holds" fails here.
    await storeFor([A, B], 'NOINDEX, NOFOLLOW');
    expect(await policyFor(null)).toEqual({ index: true, follow: true });
    expect(await policyFor(systemDefault)).toEqual({ index: true, follow: true });

    // And the other direction: the system default restricted, differently from
    // its neighbours, is what a request with no channel gets.
    await storeFor([systemDefault], 'NOINDEX, FOLLOW');
    expect(await policyFor(null)).toEqual({ index: false, follow: true });
    expect(await policyFor(A)).toEqual({ index: false, follow: false });
  });

  it('lets a channel value override the all-channels value, and inherit it again after a reset', async () => {
    await storeFor('all', 'INDEX, NOFOLLOW');
    await storeFor([A], 'NOINDEX, FOLLOW');

    expect(await policyFor(A)).toEqual({ index: false, follow: true });
    expect(await policyFor(B)).toEqual({ index: true, follow: false });

    const reset = await h.app.inject({
      method: 'DELETE',
      url: `${SETTING}/values?salesChannelCodes=${A}`,
      cookies: admin,
    });
    expect(reset.statusCode, reset.body).toBe(200);

    expect(await policyFor(A)).toEqual({ index: true, follow: false });
    expect(await policyFor(B)).toEqual({ index: true, follow: false });
  });

  it('lets a channel stay indexable while every other channel is taken out of search', async () => {
    await storeFor('all', 'NOINDEX, NOFOLLOW');
    await storeFor([A], 'INDEX, FOLLOW');

    expect(await policyFor(A)).toEqual({ index: true, follow: true });
    expect(await policyFor(B)).toEqual({ index: false, follow: false });
    expect(await policyFor(null)).toEqual({ index: false, follow: false });
  });
});

/**
 * The rule for filtered listings, per channel (`specs/218-filter-landing-pages/` T104,
 * `contracts/seo-listing-robots.md` §2; FR-071, FR-072).
 */
describe('robots policy of filtered listings — sales-channel scope', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const A = 'pl_retail';
  const B = 'pl_b2b_vip';
  const CODE = 'seo.noindex_filtered_listings';
  const SETTING = `/api/v1/admin/settings/${CODE}`;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  const reset = async (): Promise<void> => {
    for (const url of [`${SETTING}/values?salesChannelCodes=${A},${B}`, `${SETTING}/values`]) {
      const res = await h.app.inject({ method: 'DELETE', url, cookies: admin });
      expect(res.statusCode, res.body).toBe(200);
    }
  };

  afterEach(reset);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const store = async (channels: readonly string[] | 'all', value: string): Promise<number> => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `${SETTING}/value`,
      cookies: admin,
      payload: channels === 'all' ? { scope: 'all', value } : { scope: 'subset', salesChannelCodes: channels, value },
    });
    return res.statusCode;
  };

  const answerFor = async (channel: string): Promise<unknown> => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/storefront/seo/robots-policy',
      headers: { 'x-sales-channel': channel },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: unknown }).data;
  };
  const answer = (noindexFromFilterCount: number | null) => ({ index: true, follow: true, listings: { noindexFromFilterCount } });

  it('answers the default, "two or more filters", where nothing is stored', async () => {
    expect(await answerFor(A)).toEqual(answer(2));
  });

  it('answers a channel its own value, else the all-channels value', async () => {
    expect(await store('all', 'never')).toBe(200);
    expect(await store([A], 'two_or_more_filters')).toBe(200);
    expect(await answerFor(A)).toEqual(answer(2));
    expect(await answerFor(B)).toEqual(answer(null));

    await reset();
    expect(await store([A], 'never')).toBe(200);
    expect(await answerFor(A)).toEqual(answer(null));
    expect(await answerFor(B)).toEqual(answer(2));
  });

  it('answers the same whether filter landing pages are on or off (FR-072)', async () => {
    const on = await answerFor(A);
    for (const axis of ['deactivated', 'platform-unavailable'] as const) {
      await withModuleOff('filter_landing_pages', axis, async () => {
        expect(await answerFor(A), axis).toEqual(on);
      });
    }
    expect(on).toEqual(answer(2));
  });

  it('refuses a value outside the choices when it is saved', async () => {
    expect(await store([A], 'three_or_more_filters')).toBeGreaterThanOrEqual(400);
    expect(await answerFor(A)).toEqual(answer(2));
  });

  it.each([['another word', 'sometimes'], ['a number', 2]])(
    'answers "never" for a stored value it cannot read (%s), and keeps the default robots',
    async (_name, value) => {
      // Written around the settings API, which refuses it.
      const em = h.em();
      const setting = await em.findOneOrFail(Setting, { code: CODE });
      const salesChannel = await em.findOneOrFail(SalesChannel, { code: B });
      // Saved and reset through the API first, so no cached answer stands in front of the row.
      expect(await store([B], 'never')).toBe(200);
      await reset();
      em.create(SettingValue, { setting, salesChannel, value });
      await em.flush();
      expect(await answerFor(B)).toEqual(answer(null));
      expect(await answerFor(A)).toEqual(answer(2));
    },
  );
});
