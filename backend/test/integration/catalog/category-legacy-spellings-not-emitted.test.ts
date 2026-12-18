import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { CategoryEmitterFixture, type EmitterChannel } from '../../helpers/category-url-key-emitters-fixture.js';

/**
 * Feature 214 (T070; ruling OQ-5 condition 4; research R-21 point 4) — a spelling the upgrade
 * recorded answers a 308 and is **never emitted**: not in the backend sitemap of any channel, not in
 * a category page's canonical, hreflang alternates or `x-default` (the resolve's `paths`, also when
 * the page was reached through the legacy 308), not in the megamenu, not in the tree's `path` or
 * `urlKey`. Every emitter builds from effective keys; the record row is read by the resolve only.
 */
describe('214 T070 — recorded legacy spellings are never emitted', () => {
  let h: BackendServerHandle;
  let f: CategoryEmitterFixture;
  const stamp = `t214l-${randomUUID().replace(/-/g, '').slice(0, 8)}`;
  const k = (base: string): string => `${stamp}-${base}`;
  let web: EmitterChannel;
  let b2b: EmitterChannel;
  const legacy: string[] = [];
  let respelled: string;
  let narrowed: string;

  /** No legacy spelling, as stored or percent-encoded, anywhere in `text`. */
  const expectNoLegacy = (text: string, where: string): void => {
    for (const old of legacy) {
      expect(text.includes(old), `${old} in ${where}`).toBe(false);
      expect(text.includes(encodeURIComponent(old)), `${encodeURIComponent(old)} in ${where}`).toBe(false);
      expect(text.toLowerCase().includes(old.toLowerCase()), `${old} (any case) in ${where}`).toBe(false);
    }
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new CategoryEmitterFixture(h, stamp);
    web = await f.channel('web', ['pl-PL', 'en-US'], 'pl-PL');
    b2b = await f.channel('b2b', ['en-US'], 'en-US');
    const root = await f.category(k('root'));
    // Respelled by the upgrade (grammar): `T214L…_Akcesoria` became `…-akcesoria-x`.
    respelled = await f.category(k('akcesoria-x'), { parentCategoryId: root });
    // Respelled and later given narrower keys.
    narrowed = await f.category(k('ogrod-x'), {
      parentCategoryId: root,
      channelUrlKeys: [
        { channelId: web.id, languageCode: 'en-US', key: k('garden-en') },
        { channelId: b2b.id, key: k('garden-b2b') },
      ],
    });
    legacy.push(`${stamp.toUpperCase()}_Akcesoria_X`, `${stamp}_ogrod.html`);
    await f.recordRename(respelled, legacy[0]!, k('akcesoria-x'), true);
    await f.recordRename(narrowed, legacy[1]!, k('ogrod-x'), true);
    await f.menu(web, root);
    await f.menu(b2b, root);
  });

  afterAll(async () => {
    if (!h) return;
    await f.cleanup();
    await teardownBackendServer(h);
  });

  it('the legacy spellings answer their 308 — the fixture is live', async () => {
    for (const old of legacy) expect(await f.resolve(old, web, 'pl-PL')).toMatchObject({ kind: 'redirect', permanent: true });
  });

  it('no backend sitemap of any channel lists one', async () => {
    for (const channel of [web, b2b]) {
      const payload = await f.sitemap(channel);
      expect(payload).toContain(`/c/${k('akcesoria-x')}<`);
      expectNoLegacy(payload, `the ${channel.code} sitemap`);
    }
  });

  it('no canonical, alternate or x-default names one, also on the page the legacy 308 leads to', async () => {
    for (const [channel, language] of [[web, 'pl-PL'], [web, 'en-US'], [b2b, 'en-US']] as const) {
      for (const old of legacy) {
        const redirect = await f.resolve(old, channel, language);
        expect(redirect.kind).toBe('redirect');
        if (redirect.kind !== 'redirect') continue;
        expectNoLegacy(JSON.stringify(redirect), `the 308 of ${old}`);
        const page = await f.resolve(redirect.key, channel, language);
        expect(page.kind).toBe('category');
        expectNoLegacy(JSON.stringify(page), `the page ${redirect.path}`);
      }
    }
  });

  it('no megamenu link and no tree path or urlKey names one', async () => {
    for (const [channel, language] of [[web, 'pl-PL'], [web, 'en-US'], [b2b, 'en-US']] as const) {
      const urls = await f.menuUrls(channel, language);
      expect(urls.length).toBeGreaterThan(0);
      expectNoLegacy(urls.join('\n'), `the ${channel.code}/${language} menu`);
      const nodes = await f.ourNodes(channel, language);
      expect(nodes.map((node) => node.id).sort()).toEqual([...f.categories].sort());
      expectNoLegacy(JSON.stringify(nodes.map((node) => [node.path, node.urlKey])), `the ${channel.code}/${language} tree`);
    }
  });
});
