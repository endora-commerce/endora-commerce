import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { matchRedirect, type CompiledRedirectMap } from '@endora-commerce/contracts';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { cmsPageSeeder } from './helpers.js';

/**
 * Issue #3068 — a rule whose target belongs to a module that can be switched off follows that module's
 * switch: out of the map while the owner is off, back in it when the owner is on again, also when
 * the map was compiled in between. Two owners, because the rule is the registry's, not a module's.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

describe('url_redirects follows the switch of a target owner (issue #3068)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const pageId = randomUUID();
  const postId = randomUUID();
  const queue = { add: async () => ({}), close: async () => undefined };
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const service = () =>
    h.container.resolve<{ compile(channelId: string): Promise<unknown>; publicMap(channelId: string): Promise<CompiledRedirectMap> }>(
      'urlRedirectCompileService',
    );
  const locationOf = async (rawPath: string) => {
    const match = matchRedirect(await service().publicMap(channelId), { rawPath, search: '', language: null });
    return match === null || !('location' in match) ? null : match.location;
  };

  beforeAll(async () => {
    h = await setupBackendServer({ moduleOverrides: { urlRedirectCompileQueue: queue } });
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"Owner presence"}'::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, `uro-${tag}`],
    );
    await cmsPageSeeder(h, [channelId]).page(pageId, `page-${tag}`);
    await sql(
      `insert into blog_posts (id, slug, name, content, status, active, version, created_at, updated_at)
       values (?, ?, '{"en-US":"Post"}'::jsonb, '{}'::jsonb, 'published', true, 1, now(), now())`,
      [postId, `post-${tag}`],
    );
    await sql(`insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug) values (?, ?, ?)`, [postId, channelId, `post-${tag}`]);
    await sql(`insert into blog_post_languages (blog_post_id, language) values (?, 'en-US')`, [postId]);
    for (const [entityType, entityId] of [['cms_page', pageId], ['blog_post', postId]]) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/url-redirects/rules',
        cookies: ADMIN,
        payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source: `/old-${entityType}-${tag}`, target: { kind: 'entity', entityType, entityId } },
      });
      expect(res.statusCode, res.body).toBe(201);
    }
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from url_redirect_rules where source_display like ?`, [`%${tag}%`]);
      await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channelId]);
      await cmsPageSeeder(h, [channelId]).remove([pageId]);
      await sql(`delete from blog_posts where id = ?`, [postId]);
      await sql(`delete from sales_channels where id = ?`, [channelId]);
      await teardownBackendServer(h);
    }
  });

  /** `whileOff` runs its body with the owner off; the caller names the module, so `check:off-state-coverage` can read it. */
  async function followsTheSwitch(entityType: string, slug: string, whileOff: (body: () => Promise<void>) => Promise<void>): Promise<void> {
    const source = `/old-${entityType}-${tag}`;
    await service().compile(channelId);
    const address = await locationOf(source);
    expect(address).toContain(`${slug}-${tag}`);

    await whileOff(async () => {
      // Nothing else asks for a compile. The drop runs from the presence install, asynchronously.
      await vi.waitFor(async () => expect(await locationOf(source)).toBeNull(), { timeout: 5_000 });
      // What any rule saved meanwhile does: the map is compiled without the owner's addresses.
      await service().compile(channelId);
    });

    await vi.waitFor(async () => expect(await locationOf(source)).toBe(address), { timeout: 5_000 });
  }

  it('cms', async () => {
    await followsTheSwitch('cms_page', 'page', (body) => withModuleOff('cms', 'deactivated', body));
  });

  it('blog', async () => {
    await followsTheSwitch('blog_post', 'post', (body) => withModuleOff('blog', 'deactivated', body));
  });

  /**
   * Issue #3113 — a module switched while no process ran: the copy in Redis records the owners it
   * was compiled with, and the start's comparison drops it. The stored record is replaced here by
   * the one a compile made while `cms` was off, which is what a restart after such a switch finds.
   */
  it('drops at start a copy compiled while an owner was off', async () => {
    const compiles = h.container.resolve<{
      compile(channelId: string): Promise<unknown>;
      forgetChangedSinceCompile(channelIds: readonly string[]): Promise<string[]>;
    }>('urlRedirectCompileService');
    const redis = h.container.resolve<{ get(key: string): Promise<string | null>; set(key: string, value: string): Promise<unknown> }>('redis');
    const source = `/old-cms_page-${tag}`;
    await compiles.compile(channelId);
    const recorded = JSON.parse((await redis.get(`url_redirects:owners:${channelId}`)) ?? 'null') as string[];
    expect(recorded).toEqual(expect.arrayContaining(['blog', 'cms']));
    expect(await compiles.forgetChangedSinceCompile([channelId])).toEqual([]);

    await redis.set(`url_redirects:owners:${channelId}`, JSON.stringify(recorded.filter((id) => id !== 'cms')));
    expect(await compiles.forgetChangedSinceCompile([channelId])).toEqual([channelId]);
    expect(await locationOf(source)).toContain(`page-${tag}`);
  });
});
