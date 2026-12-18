import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { categoryLogicalPath } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CategoryEmitterFixture, type EmitterChannel } from '../../helpers/category-url-key-emitters-fixture.js';
import { CategoryUpgradeAnnouncer } from '../../../../packages/modules/catalog/src/backend/workers/category-upgrade-announce-worker.js';
import { MegamenuCache } from '../../../../packages/modules/megamenu/src/backend/services/megamenu-cache.js';

/**
 * Feature 214 (T037; SC-001, SC-002; FR-011, FR-026, FR-031; review S2; ruling OQ-5 condition 4)
 * — every backend emitter of a category address agrees with the resolve:
 *
 * - the tree, the megamenu and the backend sitemap name the same categories, and **every** URL they
 *   emit is the effective key at its channel and language — resolving it serves the category, never
 *   a redirect (SC-002: 100 % on effective keys, with narrower keys set);
 * - after an upgrade rename (simulated as the migration writes it: the slug changed outside the
 *   writer and a record row left unannounced) and the announcement job: the cached menus are gone
 *   from Redis and rebuild with the new link, the sitemaps are stale and regenerate with the new URL,
 *   the topmost renamed category is announced with `category.updated.v1` (the event search re-indexes
 *   the subtree on), and the old spelling answers 308;
 * - no recorded old spelling appears in a sitemap, a canonical, an alternate, `x-default`, a menu or
 *   the tree, before or after the announcement.
 */
describe('214 T037 — the emitters on effective keys, before and after the upgrade', () => {
  let h: BackendServerHandle;
  let f: CategoryEmitterFixture;
  const stamp = `t214e-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const k = (base: string): string => `${stamp}-${base}`;
  let web: EmitterChannel;
  let b2b: EmitterChannel;
  let root: string;
  let plain: string;
  let narrowed: string;
  let renamed: string;
  const oldSpelling = `${stamp.toUpperCase()}_Narzedzia`;

  /** Every (channel, language) URL of our categories each emitter gives, as logical keys. */
  async function emitted(channel: EmitterChannel, language: string): Promise<{ tree: string[]; menu: string[]; sitemap: string[] }> {
    const tree = (await f.ourNodes(channel, language)).map((node) => categoryLogicalPath(node.urlKey));
    const menu = (await f.menuUrls(channel, language)).filter((url) => url.includes(stamp) || url.includes(stamp.toUpperCase()));
    const prefix = language === 'pl-PL' ? '/pl' : '/en';
    const sitemap = [...(await f.servedSitemap(channel)).matchAll(/<loc>[^<]*?(\/[a-z]{2}(?:-[a-z0-9]+)?)(\/c\/[^<]+)<\/loc>/g)]
      .filter((match) => match[1] === prefix && match[2]!.includes(stamp))
      .map((match) => match[2]!);
    return { tree, menu, sitemap };
  }

  /** Each logical path served (never redirected) at (C, L), and the category it serves. */
  async function served(paths: readonly string[], channel: EmitterChannel, language: string): Promise<string[]> {
    const ids: string[] = [];
    for (const path of paths) {
      const key = decodeURIComponent(path.replace(/^\/c\//, ''));
      const answer = await f.resolve(key, channel, language);
      expect(answer.kind, `${path} at ${channel.code}/${language}`).toBe('category');
      if (answer.kind === 'category') ids.push(answer.categoryId);
    }
    return ids.sort();
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new CategoryEmitterFixture(h, stamp);
    web = await f.channel('web', ['pl-PL', 'en-US'], 'pl-PL');
    b2b = await f.channel('b2b', ['en-US'], 'en-US');
    root = await f.category(k('root'));
    plain = await f.category(k('plain'), { parentCategoryId: root });
    narrowed = await f.category(k('narrowed'), {
      parentCategoryId: root,
      channelUrlKeys: [
        { channelId: web.id, key: k('narrowed-web') },
        { channelId: web.id, languageCode: 'en-US', key: k('narrowed-en') },
        { channelId: b2b.id, key: k('narrowed-b2b') },
      ],
    });
    renamed = await f.category(k('narzedzia-pre'), { parentCategoryId: root });
    await f.menu(web, root);
    await f.menu(b2b, root);
  });

  afterAll(async () => {
    if (!h) return;
    await f.cleanup();
    await teardownBackendServer(h);
  });

  const scopes = (): Array<[EmitterChannel, string]> => [
    [web, 'pl-PL'],
    [web, 'en-US'],
    [b2b, 'en-US'],
  ];

  it('the tree, the menu and the sitemap name the same categories, every URL on the effective key (SC-002)', async () => {
    const expected = [root, plain, narrowed, renamed].sort();
    for (const [channel, language] of scopes()) {
      const urls = await emitted(channel, language);
      expect(await served(urls.tree, channel, language), `tree ${channel.code}/${language}`).toEqual(expected);
      expect(await served(urls.menu, channel, language), `menu ${channel.code}/${language}`).toEqual(expected.filter((id) => id !== root));
      expect(await served(urls.sitemap, channel, language), `sitemap ${channel.code}/${language}`).toEqual(expected);
    }
    // The narrower keys are what the emitters use.
    expect((await emitted(web, 'en-US')).menu).toContain(`/c/${k('narrowed-en')}`);
    expect((await emitted(web, 'pl-PL')).sitemap).toContain(`/c/${k('narrowed-web')}`);
    expect((await emitted(b2b, 'en-US')).tree).toContain(`/c/${k('narrowed-b2b')}`);
  });

  it('after an upgrade rename and the announcement, every emitter catches up and the old spelling answers 308 (S2)', async () => {
    // Warm the menu cache and the sitemaps on the slug before the upgrade.
    for (const [channel, language] of scopes()) await f.menuUrls(channel, language);
    for (const channel of [web, b2b]) await f.sitemap(channel);
    expect(await h.redis.exists(MegamenuCache.composeKey(web.code, 'pl-PL'))).toBe(1);

    // What the migration writes: the slug outside the writer, one unannounced record row.
    await f.sql(`update "categories" set "slug" = ? where "id" = ?`, [k('narzedzia'), renamed]);
    await f.recordRename(renamed, oldSpelling, k('narzedzia'), true);

    const announced: Array<[string, string]> = [];
    const offs = ['category.updated.v1', 'category.url_keys.updated.v1'].map((name) =>
      h.eventBus.on(name as never, (payload: unknown) => {
        announced.push([name, (payload as { categoryId: string }).categoryId]);
      }),
    );
    try {
      await new CategoryUpgradeAnnouncer({ emFactory: () => h.em().fork(), eventBus: h.eventBus, batch: (fn) => fn() }).run();
      await expect.poll(() => announced.some(([name, id]) => name === 'category.updated.v1' && id === renamed)).toBe(true);
    } finally {
      for (const off of offs) off();
    }

    await expect.poll(async () => h.redis.exists(MegamenuCache.composeKey(web.code, 'pl-PL'))).toBe(0);
    for (const [channel, language] of scopes()) {
      const urls = await emitted(channel, language);
      expect(urls.menu).toContain(`/c/${k('narzedzia')}`);
      expect(urls.menu).not.toContain(`/c/${k('narzedzia-pre')}`);
      expect(urls.sitemap).toContain(`/c/${k('narzedzia')}`);
      expect(urls.sitemap).not.toContain(`/c/${k('narzedzia-pre')}`);
      expect(urls.tree).toContain(`/c/${k('narzedzia')}`);
      expect(await f.resolve(oldSpelling, channel, language)).toMatchObject({ kind: 'redirect', key: k('narzedzia'), permanent: true });
    }
  });

  it('no recorded old spelling is emitted anywhere (ruling OQ-5 condition 4)', async () => {
    for (const [channel, language] of scopes()) {
      const urls = await emitted(channel, language);
      const page = await f.resolve(k('narzedzia'), channel, language);
      const text = [...urls.tree, ...urls.menu, ...urls.sitemap, JSON.stringify(page)].join('\n').toLowerCase();
      expect(text.includes(oldSpelling.toLowerCase()), `${channel.code}/${language}`).toBe(false);
    }
  });
});
