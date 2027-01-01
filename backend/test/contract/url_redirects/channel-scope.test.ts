import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { urlRedirectListResponseSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T021 — channel scoping (Principle XII): a rule of channel A never
 * appears in channel B's list nor answers `check-url` on B; an all-channels rule appears on both.
 */
describe('url_redirects channel scope (213 T021)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const BASE = '/api/v1/admin/url-redirects';
  const tag = randomUUID().slice(0, 8);
  let channelA: string;
  let channelB: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const channels = await h.em().find(SalesChannel, {}, { orderBy: { code: 'asc' } });
    expect(channels.length).toBeGreaterThanOrEqual(2);
    channelA = (channels[0] as SalesChannel).id;
    channelB = (channels[1] as SalesChannel).id;
    for (const [salesChannelId, source] of [
      [channelA, `/only-a-${tag}`],
      [channelB, `/only-b-${tag}`],
      [null, `/everywhere-${tag}`],
    ] as const) {
      const res = await h.app.inject({
        method: 'POST',
        url: `${BASE}/rules`,
        cookies: admin,
        payload: { salesChannelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: `/to-${tag}` } },
      });
      expect(res.statusCode, res.body).toBe(201);
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const list = async (channelId: string) =>
    urlRedirectListResponseSchema
      .parse((await h.app.inject({ method: 'GET', url: `${BASE}/rules?q=${tag}&channelId=${channelId}&sort=source&order=asc`, cookies: admin })).json())
      .data.map((rule) => rule.sourceDisplay);

  it("lists a channel's own rules and the all-channels rules, never another channel's", async () => {
    expect(await list(channelA)).toEqual([`/everywhere-${tag}`, `/only-a-${tag}`]);
    expect(await list(channelB)).toEqual([`/everywhere-${tag}`, `/only-b-${tag}`]);
    expect(await list('all')).toEqual([`/everywhere-${tag}`]);
  });

  it('answers check-url on a channel with its own and the all-channels rules only', async () => {
    const check = async (channelId: string, url: string) =>
      (await h.app.inject({ method: 'POST', url: `${BASE}/rules/check-url`, cookies: admin, payload: { channelId, url } })).json().data as {
        rule: { sourceDisplay: string } | null;
      };
    expect((await check(channelA, `/only-a-${tag}`)).rule?.sourceDisplay).toBe(`/only-a-${tag}`);
    expect((await check(channelB, `/only-a-${tag}`)).rule).toBeNull();
    expect((await check(channelA, `/only-b-${tag}`)).rule).toBeNull();
    expect((await check(channelA, `/everywhere-${tag}`)).rule?.sourceDisplay).toBe(`/everywhere-${tag}`);
    expect((await check(channelB, `/everywhere-${tag}`)).rule?.sourceDisplay).toBe(`/everywhere-${tag}`);
  });
});
