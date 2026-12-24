import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2687 — a category's or CMS page's SEO override is stored at a language (the admin
 * editor's language row; naming none is `en-US`), and the resolver walked only a row with neither
 * a channel nor a language for them, so the override was saved, audited and never resolved: the
 * admin "resolved" value and every consumer of the resolver showed the derived rule.
 *
 * Written through the editor's own `PUT` and read back through its `GET`, for both entity types:
 *
 * - the row at the request language answers, field by field, with `sources` `set`;
 * - a language with no row falls back to the derived rule — never to another language's row;
 * - naming no language is the `en-US` row, as the write side addresses it;
 * - a category or CMS page takes no channel (`422`), so there is no channel × language walk.
 */
describe('category and CMS page language-scoped SEO overrides resolve (#2687)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  let categoryId: string;
  let cmsPageId: string;

  interface MetaBody {
    data: {
      resolved: {
        title: string;
        description: string;
        openGraph: { title: string; description: string; image: string | null };
        source: 'rule' | 'override';
        locale: string;
      };
      sources: Record<string, string>;
      overrideLanguages: string[];
    };
  }

  async function sql(query: string, params: unknown[] = []): Promise<unknown> {
    return h.em().getConnection().execute(query, params);
  }

  const metaUrl = (entityType: string, entityId: string, query = ''): string =>
    `/api/v1/admin/seo/meta/${entityType}/${entityId}${query}`;

  async function read(entityType: string, entityId: string, query = ''): Promise<MetaBody['data']> {
    const res = await h.app.inject({ method: 'GET', url: metaUrl(entityType, entityId, query), ...admin });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as MetaBody).data;
  }

  async function write(entityType: string, entityId: string, payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({ method: 'PUT', url: metaUrl(entityType, entityId), ...admin, payload });
    expect(res.statusCode, res.body).toBe(200);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    categoryId = randomUUID();
    await sql(
      `insert into categories (id, name, slug, created_at, updated_at)
       values (?, '{"en-US":"Valves","pl-PL":"Zawory"}'::jsonb, ?, now(), now())`,
      [categoryId, `seo-language-${run}`],
    );
    cmsPageId = randomUUID();
    const now = new Date();
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords,
         content, languages, version, share_image_asset_id)
       values (?, ?, 'published', ?::jsonb, ?::jsonb, ?, null, ?, ?, ?, ?, true, null,
         ?::jsonb, ?::jsonb, null, ?::jsonb, ?::jsonb, 1, null)`,
      [
        cmsPageId,
        `seo-language-${run}`,
        JSON.stringify({ 'en-US': 'About' }),
        JSON.stringify({ 'en-US': '<p>Body</p>' }),
        now,
        now,
        now,
        `About ${run}`,
        `seo-language-${run}`,
        JSON.stringify({ 'en-US': 'About us', 'pl-PL': 'O nas' }),
        JSON.stringify({ 'en-US': 'Who we are.', 'pl-PL': 'Kim jesteśmy.' }),
        JSON.stringify({ schema_version: 1, languages: {} }),
        JSON.stringify(['en-US', 'pl-PL']),
      ],
    );
  });

  afterAll(async () => {
    if (h) {
      await sql(`delete from seo_meta_overrides where entity_id in (?, ?)`, [categoryId, cmsPageId]);
      await sql(`delete from categories where id = ?`, [categoryId]);
      await sql(`delete from cms_pages where id = ?`, [cmsPageId]);
      await teardownBackendServer(h);
    }
  });

  const full = {
    title: 'Zawory przemysłowe — sklep',
    description: 'Zawory kulowe i zwrotne od ręki.',
    ogTitle: 'Zawory na każdą instalację',
    ogDescription: 'Sprawdź zawory w naszym sklepie.',
    ogImageUrl: 'https://img.test/zawory.png',
  };

  for (const entity of [
    { type: 'category', id: () => categoryId, derivedPl: 'Zawory', derivedEn: 'Valves' },
    { type: 'cms_page', id: () => cmsPageId, derivedPl: 'O nas', derivedEn: 'About us' },
  ] as const) {
    describe(entity.type, () => {
      it('resolves the override at its language, every field from the language row', async () => {
        await write(entity.type, entity.id(), { locale: 'pl-PL', ...full });

        const meta = await read(entity.type, entity.id(), '?locale=pl-PL');
        expect(meta.resolved).toMatchObject({
          title: full.title,
          description: full.description,
          openGraph: { title: full.ogTitle, description: full.ogDescription, image: full.ogImageUrl },
          source: 'override',
          locale: 'pl-PL',
        });
        expect(meta.sources).toEqual({
          title: 'set',
          description: 'set',
          ogTitle: 'set',
          ogDescription: 'set',
          ogImageUrl: 'set',
        });
      });

      it('matches the language case-insensitively', async () => {
        const meta = await read(entity.type, entity.id(), '?locale=pl-pl');
        expect(meta.resolved.title).toBe(full.title);
      });

      it('falls back to the derived rule at a language with no row, never to another language', async () => {
        const meta = await read(entity.type, entity.id(), '?locale=en-US');
        expect(meta.resolved.title).toBe(entity.derivedEn);
        expect(meta.resolved.source).toBe('rule');
        expect(Object.values(meta.sources).every((source) => source === 'derived')).toBe(true);
      });

      it('naming no language reads the en-US row, as the editor writes it', async () => {
        await write(entity.type, entity.id(), { title: 'English override' });
        const meta = await read(entity.type, entity.id());
        expect(meta.resolved).toMatchObject({ title: 'English override', source: 'override', locale: 'en-US' });
        expect(meta.sources).toMatchObject({ title: 'set', description: 'derived' });
        // The Polish row is untouched by the English one.
        expect((await read(entity.type, entity.id(), '?locale=pl-PL')).resolved.title).toBe(full.title);
      });

      it('names every language with an override, whichever is read and whether a channel uses it', async () => {
        await write(entity.type, entity.id(), { locale: 'cs-CZ', title: 'Ventily' });
        expect((await read(entity.type, entity.id(), '?locale=pl-PL')).overrideLanguages).toEqual(['cs-CZ', 'en-US', 'pl-PL']);
        const res = await h.app.inject({ method: 'DELETE', url: metaUrl(entity.type, entity.id(), '?locale=cs-CZ'), ...admin });
        expect(res.statusCode, res.body).toBe(204);
        expect((await read(entity.type, entity.id(), '?locale=cs-CZ')).overrideLanguages).toEqual(['en-US', 'pl-PL']);
      });

      it('a field the row leaves unset takes the derived rule', async () => {
        const meta = await read(entity.type, entity.id(), '?locale=en-US');
        expect(meta.resolved.openGraph.title).toBe(entity.derivedEn);
        expect(meta.sources['ogTitle']).toBe('derived');
      });

      it('takes no channel, so there is no channel × language walk to resolve', async () => {
        const res = await h.app.inject({
          method: 'GET',
          url: metaUrl(entity.type, entity.id(), `?channelId=${randomUUID()}&locale=pl-PL`),
          ...admin,
        });
        expect(res.statusCode, res.body).toBe(422);
      });
    });
  }
});
