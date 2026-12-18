import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` owner ruling OD-2 with research R-22 §3 step 1: the unique index is on
 * the case-preserved natural key, so it cannot see `/Foo` and `/foo` collide on a channel that
 * ignores case. Two such creates racing each other both pass the service's pre-check; the
 * per-folded-key advisory lock (`lockNaturalKeys`) taken inside the write transaction, before the
 * re-check, lets exactly one through — whichever arrives first.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';

describe('url_redirects concurrent case-variant creates (OD-2, R-22 §3 step 1)', () => {
  let h: BackendServerHandle;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    // Not the default channel, whose setting another suite toggles; its own setting cleared to the default (off).
    const channels = await h.em().find(SalesChannel, { systemDefault: false }, { orderBy: { code: 'asc' } });
    const channel = channels[0] ?? (await h.em().findOneOrFail(SalesChannel, { systemDefault: true }));
    channelId = channel.id;
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channel.code}`, cookies: ADMIN });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = (source: string, target: string) =>
    h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: target } },
    });

  async function race(first: string, second: string): Promise<void> {
    const tag = randomUUID().slice(0, 8);
    const results = await Promise.all([create(`${first}-${tag}`, `/one-${tag}`), create(`${second}-${tag}`, `/two-${tag}`)]);
    const statuses = results.map((r) => r.statusCode).sort();
    expect(statuses, results.map((r) => r.body).join('\n')).toEqual([201, 422]);
    const refused = results.find((r) => r.statusCode === 422);
    expect((refused?.json() as { error: { code: string } }).error.code).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
  }

  it('lets exactly one of /Race and /race through, the other refused as a case variant', async () => {
    await race('/Race', '/race');
  });

  it('does the same in the other order', async () => {
    await race('/race', '/Race');
  });
});
