import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` owner ruling OD-2 (2026-12-17) and ruling Q4: a source keeps its case,
 * a case-sensitive channel holds `/Foo` and `/foo` side by side and does not take `/Old` → `/old`
 * for a loop; a case-insensitive channel refuses the variant and the loop; and the setting cannot
 * be turned off while variants exist, the refusal listing them.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BASE = '/api/v1/admin/url-redirects';
const SETTING = 'url_redirects.case_sensitive';

describe('url_redirects case sensitivity per channel (OD-2, Q4)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelCode: string;
  const tag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    h = await setupBackendServer();
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    channelId = channel.id;
    channelCode = channel.code;
  });

  afterAll(async () => {
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/${SETTING}/values?salesChannelCodes=${channelCode}`, cookies: ADMIN });
    await teardownBackendServer(h);
  });

  const setCaseSensitive = (value: boolean) =>
    h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/settings/${SETTING}/value`,
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [channelCode], value },
    });
  const create = (source: string, target: string) =>
    h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target: { kind: 'path', path: target } },
    });
  const code = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;

  it('on a case-insensitive channel refuses a case variant and takes /Old → /old for a loop', async () => {
    const first = await create(`/Bar-${tag}`, `/bar-target-${tag}`);
    expect(first.statusCode, first.body).toBe(201);
    const variant = await create(`/bar-${tag}`, `/other-${tag}`);
    expect(variant.statusCode, variant.body).toBe(422);
    expect(code(variant)).toBe('URL_REDIRECT_SOURCE_CASE_VARIANT');
    const loop = await create(`/Loop-${tag}`, `/loop-${tag}`);
    expect(loop.statusCode, loop.body).toBe(409);
    expect(code(loop)).toBe('URL_REDIRECT_LOOP');
  });

  it('on a case-sensitive channel keeps /Foo and /foo apart, and /Old → /old is no loop', async () => {
    const on = await setCaseSensitive(true);
    expect(on.statusCode, on.body).toBe(200);
    const upper = await create(`/Foo-${tag}`, `/upper-${tag}`);
    expect(upper.statusCode, upper.body).toBe(201);
    expect((upper.json() as { data: { source: string } }).data.source).toBe(`/Foo-${tag}`);
    const lower = await create(`/foo-${tag}`, `/lower-${tag}`);
    expect(lower.statusCode, lower.body).toBe(201);
    const old = await create(`/Old-${tag}`, `/old-${tag}`);
    expect(old.statusCode, old.body).toBe(201);
  });

  it('refuses turning case sensitivity off while variants exist, listing them', async () => {
    const off = await setCaseSensitive(false);
    expect(off.statusCode, off.body).toBe(422);
    const error = (off.json() as { error: { code: string; details: { salesChannelIds: string[]; groups: Array<{ rules: Array<{ sourcePath: string }> }> } } }).error;
    expect(error.code).toBe('URL_REDIRECT_CASE_VARIANTS_EXIST');
    expect(error.details.salesChannelIds).toEqual([channelId]);
    const paths = error.details.groups.flatMap((g) => g.rules.map((r) => r.sourcePath));
    expect(paths).toEqual(expect.arrayContaining([`/Foo-${tag}`, `/foo-${tag}`]));
  });
});
