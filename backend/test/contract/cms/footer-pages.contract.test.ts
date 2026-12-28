import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cmsFooterPagesAdminReadSchema, cmsPageIndexResponseSchema, type CmsFooterPagesAdminRead } from '@endora-commerce/contracts';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * The CMS pages a sales channel's footer links to (issue #3044): the admin read and write, and what
 * the storefront's page index answers of them with `footer=1`.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
/** `cms.read` and `cms.write`. */
const CONTENT_MANAGER = { b2b_session: 'stub-content-manager-session' };
const RUN = `footer-${randomUUID().slice(0, 8)}`;
const LANGUAGES = ['en-US', 'pl-PL'];

describe('footer pages (issue #3044)', () => {
  let h: BackendServerHandle;
  let channel: { id: string; code: string };
  let other: { id: string; code: string };
  let about: string;
  let terms: string;
  let draft: string;
  let foreign: string;

  async function createChannel(suffix: string): Promise<{ id: string; code: string }> {
    const em = h.em();
    const created = em.create(SalesChannel, {
      code: `${RUN}-${suffix}`,
      name: { 'en-US': suffix },
      languages: LANGUAGES,
      defaultLanguage: 'en-US',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
      active: true,
      systemDefault: false,
      status: 'active',
    });
    await em.persist(created).flush();
    return { id: created.id, code: created.code };
  }

  async function createPage(slug: string, on: { id: string }, status = 'published', translations: object = {}): Promise<string> {
    const id = randomUUID();
    const tree = { root: { props: {} }, content: [] };
    await h.em().execute(
      `insert into cms_pages (id, path, status, name, slug, active, content, languages, translations, version, created_at, updated_at)
       values (?, ?, ?, ?, ?, true, ?::jsonb, ?::jsonb, ?::jsonb, 1, now(), now())`,
      [id, `${RUN}-${slug}`, status, `Page ${slug}`, `${RUN}-${slug}`,
        JSON.stringify({ languages: { 'en-US': tree, 'pl-PL': tree } }), JSON.stringify(LANGUAGES), JSON.stringify(translations)],
    );
    await h.em().execute('insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)', [id, on.id, `${RUN}-${slug}`]);
    return id;
  }

  const url = (id = channel.id): string => `/api/v1/admin/cms/footer-pages/${id}`;
  const get = (id?: string, cookies = ADMIN) => h.app.inject({ method: 'GET', url: url(id), cookies });
  const put = (payload: object, id?: string, cookies: Record<string, string> = CONTENT_MANAGER) =>
    h.app.inject({ method: 'PUT', url: url(id), cookies, payload });
  const save = async (support: string[] | null, legal: string[], expectedVersion = 0): Promise<CmsFooterPagesAdminRead> => {
    const res = await put({ support, legal, expectedVersion });
    expect(res.statusCode, res.body).toBe(200);
    return cmsFooterPagesAdminReadSchema.parse(res.json().data);
  };
  const audits = () => h.em().find(AuditLogEntry, { action: 'cms.footer_pages.update', objectId: channel.id }, { orderBy: { actedAt: 'asc' } });
  const index = async (query: string, code = channel.code) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/cms/pages/by-channel${query}`, headers: { 'x-sales-channel': code } });
    expect(res.statusCode, res.body).toBe(200);
    return cmsPageIndexResponseSchema.strict().parse(res.json().data);
  };
  const names = (pages: Array<{ links: Array<{ language: string; name: string }> }> | null | undefined) =>
    pages?.map(({ links }) => links.map(({ language, name }) => `${language} ${name}`));

  beforeAll(async () => {
    h = await setupBackendServer({ seed: 'none' });
    channel = await createChannel('main');
    other = await createChannel('other');
    about = await createPage('about', channel, 'published', { 'pl-PL': { name: 'O nas', slug: `${RUN}-o-nas` } });
    terms = await createPage('terms', channel);
    draft = await createPage('draft', channel, 'draft');
    foreign = await createPage('foreign', other);
  }, 60_000);

  beforeEach(async () => {
    await h.em().execute('delete from cms_footer_pages where sales_channel_id in (?, ?)', [channel.id, other.id]);
  });

  afterAll(async () => {
    await h.em().execute('delete from cms_footer_pages where sales_channel_id in (?, ?)', [channel.id, other.id]);
    await h.em().execute('delete from cms_pages where path like ?', [`${RUN}-%`]);
    await h.em().nativeDelete(SalesChannel, { id: { $in: [channel.id, other.id] } });
    await teardownBackendServer(h);
  });

  it('answers no choice for a channel nobody set, to the admin and to the storefront', async () => {
    expect((await get()).json().data).toEqual({ salesChannelId: channel.id, support: null, legal: [], version: 0 });
    expect(await index('?slugs=none&footer=1')).toEqual({ pages: [], footer: { support: null, legal: [] } });
    // Without the parameter the answer is the one callers had before.
    expect(await index('?slugs=none')).toEqual({ pages: [] });
  });

  it('saves both groups in order and says which pages the footer cannot link', async () => {
    const saved = await save([draft, about], [foreign, terms]);
    expect(saved).toMatchObject({
      version: 1,
      support: [{ id: draft, name: 'Page draft', status: 'draft', linked: false }, { id: about, linked: true }],
      legal: [{ id: foreign, status: 'published', linked: false }, { id: terms, linked: true }],
    });
    expect((await get()).json().data).toEqual(saved);
    expect((await get(other.id)).json().data.version).toBe(0);
  });

  it('gives the storefront the chosen pages it can serve, by name and address in every language', async () => {
    await save([draft, about], [foreign, terms]);
    const { pages, footer } = await index(`?slugs=${RUN}-terms&footer=1`);
    expect(pages.map(({ slug }) => slug)).toEqual([`${RUN}-terms`]);
    expect(names(footer?.support)).toEqual([['en-US Page about', 'pl-PL O nas']]);
    expect(footer?.support?.[0]?.links.map((link) => link.url)).toEqual([`/en/${RUN}-about`, `/pl/${RUN}-o-nas`]);
    expect(names(footer?.legal)).toEqual([['en-US Page terms', 'pl-PL Page terms']]);
    // The whole index is unchanged by the choice, and another channel does not see it.
    expect((await index('?footer=1')).pages).toEqual((await index('')).pages);
    expect((await index('?footer=1', other.code)).footer).toEqual({ support: null, legal: [] });
  });

  it('keeps an empty support group apart from no choice', async () => {
    await save([], []);
    expect((await get()).json().data).toMatchObject({ support: [], legal: [], version: 1 });
    expect((await index('?slugs=none&footer=1')).footer).toEqual({ support: [], legal: [] });
  });

  it('goes back to the default, and still refuses a save made from before it', async () => {
    await save([about], []);
    expect(await save(null, [], 1)).toMatchObject({ support: null, legal: [], version: 2 });
    expect((await index('?slugs=none&footer=1')).footer).toEqual({ support: null, legal: [] });
    await save([terms], [], 2);
    expect((await put({ support: [], legal: [], expectedVersion: 1 })).statusCode).toBe(409);
  });

  it('writes one audit entry per change, and none for no change', async () => {
    const before = (await audits()).length;
    await save(null, []);
    expect((await audits()).length).toBe(before);
    await save([about], [terms]);
    await save(null, [], 1);
    await save(null, [], 2);
    const entries = (await audits()).slice(before);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ stateAfter: { supportPageIds: [about], legalPageIds: [terms], version: 1 } });
    expect(entries[0]!.stateBefore ?? null).toBeNull();
    expect(entries[1]).toMatchObject({
      stateBefore: { supportPageIds: [about], version: 1 },
      stateAfter: { supportPageIds: null, legalPageIds: [], version: 2 },
    });
  });

  it('refuses a stale version', async () => {
    await save([about], []);
    const res = await put({ support: [], legal: [], expectedVersion: 0 });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.code).toBe('VERSION_CONFLICT');
    expect((await get()).json().data.support).toHaveLength(1);
  });

  it.each([
    ['a page chosen twice', () => ({ support: [about], legal: [about] })],
    ['more than ten pages', () => ({ support: Array.from({ length: 11 }, () => randomUUID()), legal: [] })],
    ['no legal group', () => ({ support: null })],
  ])('refuses %s', async (_name, body) => {
    const res = await put({ ...body(), expectedVersion: 0 });
    expect(res.statusCode).toBe(400);
    expect(res.json().error.code).toBe('VALIDATION_FAILED');
  });

  it('refuses a page and a channel that do not exist', async () => {
    const page = await put({ support: [randomUUID()], legal: [], expectedVersion: 0 });
    expect([page.statusCode, page.json().error.code]).toEqual([404, 'CMS_PAGE_NOT_FOUND']);
    for (const res of [await get(randomUUID()), await put({ support: null, legal: [], expectedVersion: 0 }, randomUUID())]) {
      expect([res.statusCode, res.json().error.code]).toEqual([404, 'UNKNOWN_SALES_CHANNEL']);
    }
  });

  it('answers no one without a session', async () => {
    expect((await h.app.inject({ method: 'GET', url: url() })).statusCode).toBe(401);
    expect((await put({ support: null, legal: [], expectedVersion: 0 }, undefined, {})).statusCode).toBe(401);
  });

  it('keeps a page the footer links to until it is taken out of the list', async () => {
    const id = await createPage('linked', channel);
    const remove = () => h.app.inject({ method: 'DELETE', url: `/api/v1/admin/cms/pages/${id}`, cookies: ADMIN });
    await save(null, [id]);
    const refused = await remove();
    expect([refused.statusCode, refused.json().error.code]).toEqual([409, 'CMS_REFERENCED']);
    await save(null, [], 1);
    expect((await remove()).statusCode).toBeLessThan(300);
  });
});
