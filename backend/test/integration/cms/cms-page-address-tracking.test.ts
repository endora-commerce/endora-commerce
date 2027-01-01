import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TrackedAddress, UrlAddressSource } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/213-url-redirects/` T085 (US4; research R-8, R-19) — the `cms_page` address source tracks
 * moves: `addressesOf(ids, { includeDependents })` answers each named page's current addresses per
 * channel and language, and with `includeDependents` every descendant whose public path includes a
 * named page (a slug, a language's slug, a parent whose path is included, the parent-path option
 * toggled); `listAddresses(channel, cursor, limit)` pages every published page of a channel.
 *
 * DB-backed, so it lives here rather than beside the source: the package suites run without
 * Postgres (the T035 precedent).
 */

describe('cms page address source — move tracking (213 T085)', () => {
  let h: BackendServerHandle;
  let source: UrlAddressSource;
  const tag = randomUUID().slice(0, 8);
  const channelX = randomUUID();
  const channelY = randomUUID();
  const ids = { parent: randomUUID(), child: randomUUID(), grand: randomUUID(), flat: randomUUID(), draft: randomUUID() };
  const slug = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);

  async function page(
    id: string,
    name: string,
    options: { status?: string; languages?: string[]; channels?: string[]; translations?: Record<string, { slug: string }> } = {},
  ) {
    const status = options.status ?? 'published';
    const languages = options.languages ?? ['en-US'];
    const content = { languages: Object.fromEntries(languages.map((l) => [l, { root: { props: {} }, content: [] }])) };
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords, content, languages, translations, version)
       values (?, ?, ?, '{"en-US":"t"}'::jsonb, '{"en-US":""}'::jsonb, ?, null, now(), now(), ?, ?, true, null,
               '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, ?::jsonb, ?::jsonb, ?::jsonb, 1)`,
      [
        id,
        `${slug(name)}-${id.slice(0, 8)}`,
        status,
        status === 'published' ? new Date() : null,
        `Page ${name}`,
        slug(name),
        JSON.stringify(content),
        JSON.stringify(languages),
        JSON.stringify(options.translations ?? {}),
      ],
    );
    for (const channel of options.channels ?? [channelX]) {
      await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [id, channel, slug(name)]);
    }
  }

  const nest = (child: string, parent: string, included: boolean) =>
    sql(`update cms_pages set parent_page_id = ?, parent_path_in_url = ? where id = ?`, [parent, included, child]);

  /** One line per address, sorted, so a comparison reads as a list. */
  const lines = (items: readonly TrackedAddress[]) =>
    items.map((a) => `${a.entityType} ${a.entityId} ${a.salesChannelId} ${a.languageCode} ${a.logicalPath}`).sort();
  const line = (id: string, channel: string, language: string, path: string) => `cms_page ${id} ${channel} ${language} ${path}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const id of [channelX, channelY]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"213 cms tracking"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, `urt-${id.slice(0, 8)}`],
      );
    }
    const both = ['en-US', 'pl-PL'];
    await page(ids.parent, 'parent', { languages: both, channels: [channelX, channelY], translations: { 'pl-PL': { slug: slug('rodzic') } } });
    await page(ids.child, 'child', { languages: both, channels: [channelX, channelY] });
    await page(ids.grand, 'grand');
    await page(ids.flat, 'flat');
    await page(ids.draft, 'draft', { status: 'draft' });
    await nest(ids.child, ids.parent, true);
    await nest(ids.grand, ids.child, true);
    await nest(ids.flat, ids.parent, false);
    await nest(ids.draft, ids.parent, true);
    source = h.container
      .resolve<{ lookup(type: string): { source: UrlAddressSource } | null }>('urlAddressSourceRegistry')
      .lookup('cms_page')!.source;
  });

  afterAll(async () => {
    if (h) {
      const all = Object.values(ids);
      const list = all.map(() => '?').join(',');
      await sql(`delete from cms_page_sales_channels where page_id in (${list})`, all);
      await sql(`update cms_pages set parent_page_id = null where id in (${list})`, all);
      await sql(`delete from cms_pages where id in (${list})`, all);
      await sql(`delete from sales_channels where id in (?, ?)`, [channelX, channelY]);
      await teardownBackendServer(h);
    }
  });

  it('declares move tracking with both tracking methods', () => {
    expect(source.tracksMoves).toBe(true);
    expect(typeof source.addressesOf).toBe('function');
    expect(typeof source.listAddresses).toBe('function');
  });

  it('answers a named page on every channel and language it is served in, and only it without dependents', async () => {
    expect(lines(await source.addressesOf!([ids.parent], { includeDependents: false }))).toEqual(
      [
        line(ids.parent, channelX, 'en-US', `/${slug('parent')}`),
        line(ids.parent, channelX, 'pl-PL', `/${slug('rodzic')}`),
        line(ids.parent, channelY, 'en-US', `/${slug('parent')}`),
        line(ids.parent, channelY, 'pl-PL', `/${slug('rodzic')}`),
      ].sort(),
    );
  });

  it('adds every published descendant whose public path includes the named page, through every included level', async () => {
    expect(lines(await source.addressesOf!([ids.parent], { includeDependents: true }))).toEqual(
      [
        line(ids.parent, channelX, 'en-US', `/${slug('parent')}`),
        line(ids.parent, channelX, 'pl-PL', `/${slug('rodzic')}`),
        line(ids.parent, channelY, 'en-US', `/${slug('parent')}`),
        line(ids.parent, channelY, 'pl-PL', `/${slug('rodzic')}`),
        line(ids.child, channelX, 'en-US', `/${slug('parent')}/${slug('child')}`),
        line(ids.child, channelX, 'pl-PL', `/${slug('rodzic')}/${slug('child')}`),
        line(ids.child, channelY, 'en-US', `/${slug('parent')}/${slug('child')}`),
        line(ids.child, channelY, 'pl-PL', `/${slug('rodzic')}/${slug('child')}`),
        line(ids.grand, channelX, 'en-US', `/${slug('parent')}/${slug('child')}/${slug('grand')}`),
      ].sort(),
    );
  });

  it('follows the parent-path option: a child that stops including its parent is no longer its dependent', async () => {
    await nest(ids.child, ids.parent, false);
    try {
      const fromParent = lines(await source.addressesOf!([ids.parent], { includeDependents: true }));
      expect(fromParent.some((l) => l.includes(ids.child) || l.includes(ids.grand))).toBe(false);
      // The child itself, named, answers its new address and its own dependent's.
      expect(lines(await source.addressesOf!([ids.child], { includeDependents: true }))).toEqual(
        [
          line(ids.child, channelX, 'en-US', `/${slug('child')}`),
          line(ids.child, channelX, 'pl-PL', `/${slug('child')}`),
          line(ids.child, channelY, 'en-US', `/${slug('child')}`),
          line(ids.child, channelY, 'pl-PL', `/${slug('child')}`),
          line(ids.grand, channelX, 'en-US', `/${slug('child')}/${slug('grand')}`),
        ].sort(),
      );
    } finally {
      await nest(ids.child, ids.parent, true);
    }
  });

  it('answers nothing for an unknown or unpublished page', async () => {
    expect(await source.addressesOf!([randomUUID(), ids.draft], { includeDependents: true })).toEqual([]);
    expect(await source.addressesOf!([], { includeDependents: true })).toEqual([]);
  });

  it('pages every published page of a channel, stably, each page within the limit', async () => {
    const seen: TrackedAddress[] = [];
    let cursor: string | null = null;
    let calls = 0;
    do {
      const page: { items: readonly TrackedAddress[]; next: string | null } = await source.listAddresses!(channelX, cursor, 3);
      expect(page.items.length).toBeGreaterThan(0);
      expect(page.items.length).toBeLessThanOrEqual(3);
      seen.push(...page.items);
      cursor = page.next;
      calls += 1;
      expect(calls).toBeLessThan(20);
    } while (cursor !== null);
    expect(lines(seen)).toEqual(
      [
        line(ids.parent, channelX, 'en-US', `/${slug('parent')}`),
        line(ids.parent, channelX, 'pl-PL', `/${slug('rodzic')}`),
        line(ids.child, channelX, 'en-US', `/${slug('parent')}/${slug('child')}`),
        line(ids.child, channelX, 'pl-PL', `/${slug('rodzic')}/${slug('child')}`),
        line(ids.grand, channelX, 'en-US', `/${slug('parent')}/${slug('child')}/${slug('grand')}`),
        line(ids.flat, channelX, 'en-US', `/${slug('flat')}`),
      ].sort(),
    );
    expect(new Set(lines(seen)).size).toBe(seen.length);
    // The same cursor answers the same page.
    const first = await source.listAddresses!(channelX, null, 3);
    expect(lines((await source.listAddresses!(channelX, null, 3)).items)).toEqual(lines(first.items));
    expect(await source.listAddresses!(randomUUID(), null, 3)).toEqual({ items: [], next: null });
  });
});
