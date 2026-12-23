import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FILTER_LANDING_PAGES_CHANGED_EVENT, parseCsv, serializeCsv } from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import { hashPassword } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * `specs/218-filter-landing-pages/` US7 (T080 – T083; FR-042, FR-043) — the filter landing pages
 * file over HTTP and the real tables: the gates, a dry run that writes nothing, an apply with one
 * audit entry, the round trip, moves between pages, what an import never touches, and a save that
 * lands while a file is imported. Which row is refused why is the plan's own test.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
/** `stub-settings-viewer-session` — given `filter_landing_pages:read` and nothing else below. */
const READER = { b2b_session: 'stub-settings-viewer-session' };
/** `stub-content-editor-session` — given `filter_landing_pages:write` and nothing else below. */
const WRITER = { b2b_session: 'stub-content-editor-session' };
const HEADER = ['channel', 'code', 'language', 'category', 'filters', 'active', 'position', 'slug', 'title', 'metaDescription', 'heading'];

interface Report {
  imported: number;
  importId?: string;
  summary: Record<'created' | 'updated' | 'unchanged' | 'refused', number>;
  rows: Array<{ rowNumber: number; outcome: string; code?: string; message?: string; details?: Record<string, unknown>; warnings?: string[]; warningMessages?: Array<{ message: string }> }>;
}

describe('Import/Export — filter-landing-pages (218 US7)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `f218-${tag}` };
  const brand = `flpi_brand_${tag}`;
  const parent = `flpi-tools-${tag}`;
  const child = `flpi-drills-${tag}`;
  let categoryId: string;

  const sql = async <T = unknown>(query: string, params: unknown[] = []): Promise<T> => (await h.em().fork().getConnection().execute(query, params)) as T;

  async function post(url: string, payload: Record<string, unknown>): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function grant(adminUserId: string, permission: string): Promise<void> {
    const code = permission.replace(':', '_');
    const role = await h.app.inject({ method: 'PUT', url: `/api/v1/admin/admin-roles/${code}`, cookies: ADMIN, payload: { code, name: code, permissions: [permission] } });
    expect(role.statusCode, role.body).toBe(200);
    const adminRoleId = (role.json() as { data: { id: string } }).data.id;
    const em = h.em();
    const user = await em.findOne(AdminUser, { id: adminUserId });
    if (user === null) {
      em.create(AdminUser, {
        id: adminUserId,
        email: `${code}@example.com`,
        passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
        firstName: 'Landing',
        lastName: code,
        adminRoleId,
        status: 'active',
      });
    } else {
      user.adminRoleId = adminRoleId;
    }
    await em.flush();
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"F218"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await grant('00000000-0000-4000-8000-0000000000d1', 'filter_landing_pages:read');
    await grant('00000000-0000-4000-8000-0000000000d3', 'filter_landing_pages:write');
    await post('/api/v1/admin/catalog/attributes', {
      key: brand,
      label: { 'en-US': brand },
      labelDefault: brand,
      type: 'select',
      isSearchable: false,
      isFilterable: true,
      isVariantAxis: false,
      options: ['bosch', 'makita', 'dewalt', 'late'].map((value) => ({ value, labelDefault: value, isDefault: false })),
    });
    const parentId = await post('/api/v1/admin/catalog/categories', { name: { 'en-US': parent }, slug: parent });
    categoryId = await post('/api/v1/admin/catalog/categories', { name: { 'en-US': child }, slug: child, parentCategoryId: parentId });
    const productId = await post('/api/v1/admin/catalog/products', {
      sku: `FLPI-${tag}`,
      type: 'simple',
      name: 'Drill',
      description: 'Drill',
      categoryIds: [categoryId],
      attributeValues: {},
      visibility: 'public',
    });
    await sql(`update "products" set "status" = 'active', "attribute_values" = "attribute_values" || ?::jsonb where "id" = ?`, [JSON.stringify({ [brand]: 'bosch' }), productId]);
    const { salesChannelMembershipPort } = h.container.cradle as unknown as {
      salesChannelMembershipPort: { addToChannel: (channelId: string, type: string, id: string) => Promise<unknown> };
    };
    await salesChannelMembershipPort.addToChannel(channel.id, 'product', productId);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const row = (code: string, language: string, slug: string, cells: Record<string, string> = {}): string[] => {
    const record: Record<string, string> = {
      channel: channel.code,
      code,
      language,
      category: categoryId,
      filters: `${brand}=bosch`,
      active: '',
      position: '',
      slug,
      title: `Title ${slug}`,
      metaDescription: '',
      heading: `Heading ${slug}`,
      ...cells,
    };
    return HEADER.map((column) => record[column]!);
  };

  const inject = (rows: string[][], query = '', cookies: Record<string, string> = ADMIN) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/import/filter-landing-pages${query}`,
      headers: { 'content-type': 'text/csv' },
      cookies,
      payload: serializeCsv([HEADER, ...rows]),
    });
  const importRows = async (...args: Parameters<typeof inject>): Promise<Report> => {
    const res = await inject(...args);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Report }).data;
  };
  const exportRows = async (query = `?salesChannelId=${channel.id}`): Promise<string[][]> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/export/filter-landing-pages.csv${query}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return parseCsv(res.body);
  };
  const versions = () =>
    sql<Array<{ code: string; version: number; language: string; slug: string; changed: Date | string }>>(
      `select p."code", p."version", l."language_code" as "language", l."slug", l."content_changed_at" as "changed"
         from "filter_landing_pages" p join "filter_landing_page_languages" l on l."filter_landing_page_id" = p."id"
        where p."sales_channel_id" = ? order by 1, 3`,
      [channel.id],
    );
  const audits = async () => Number((await sql<Array<{ n: string }>>(`select count(*)::text as n from "audit_log_entries" where "action" = 'filter_landing_page.import'`))[0]!.n);

  it('gates the export on :read and the import on :write, before anything about the file is answered', async () => {
    const read = (cookies: Record<string, string>) => h.app.inject({ method: 'GET', url: '/api/v1/admin/export/filter-landing-pages.csv', cookies });
    expect((await read(READER)).statusCode).toBe(200);
    expect((await read(WRITER)).statusCode).toBe(403);
    expect((await inject([], '', READER)).statusCode).toBe(403);
    expect((await inject([], '?dryRun=true', WRITER)).statusCode).toBe(200);
  });

  it('refuses a category to an administrator who may not read the catalogue', async () => {
    const report = await importRows([row('unread', 'pl-PL', 'unread')], '?dryRun=true', WRITER);
    expect(report.rows).toEqual([expect.objectContaining({ outcome: 'refused', code: 'unknown_category' })]);
  });

  it('reports a dry run in the language of the request, and writes nothing', async () => {
    const before = await audits();
    const speak = async (preferredLanguage: 'pl' | null) => {
      const res = await h.app.inject({ method: 'PATCH', url: '/api/v1/admin/me/preferred-language', cookies: ADMIN, payload: { preferredLanguage } });
      expect(res.statusCode, res.body).toBe(200);
    };
    await speak('pl');
    const report = await importRows(
      [row('bosch', 'pl-PL', 'bosch'), row('makita', 'pl-PL', 'makita', { filters: `${brand}=makita` }), row('bad', 'de-DE', 'bad', { filters: `${brand}=late` })],
      '?dryRun=true',
    ).finally(() => speak(null));
    expect(report.summary).toMatchObject({ created: 2, updated: 0, unchanged: 0, refused: 1 });
    expect(report.importId).toBeUndefined();
    expect(report.rows).toEqual([
      { rowNumber: 2, outcome: 'created' },
      { rowNumber: 3, outcome: 'created', warnings: ['no_matching_products'], warningMessages: [expect.objectContaining({ message: expect.stringContaining('Żaden produkt') })] },
      expect.objectContaining({ rowNumber: 4, outcome: 'refused', code: 'language_not_offered', details: { language: 'de-DE' }, message: 'Kanał sprzedaży nie ma języka „de-DE”.' }),
    ]);
    expect(await versions()).toEqual([]);
    expect(await audits()).toBe(before);
  });

  it('writes the accepted rows with one audit entry and one announcement, and refuses the others', async () => {
    const heard: Array<{ landingPageIds: string[]; salesChannelIds: string[]; categoryIds: string[] }> = [];
    const { eventBus } = h.container.cradle as unknown as { eventBus: EventBus };
    const stop = eventBus.on(FILTER_LANDING_PAGES_CHANGED_EVENT as never, ((payload: (typeof heard)[number]) => void heard.push(payload)) as never) as unknown;
    const report = await importRows(
      [
        row('bosch', 'pl-PL', 'bosch', { category: `${parent}/${child}`, position: '4' }),
        row('bosch', 'en-US', 'bosch-en', { category: `${parent}/${child}` }),
        row('odd', 'pl-PL', 'odd', { category: child, filters: `${brand}=dewalt`, title: '=1+1', metaDescription: "- a 'dash'", active: 'false' }),
        row('other', 'xx', 'other'),
      ],
      '?fileName=pages.csv',
    );
    if (typeof stop === 'function') (stop as () => void)();
    expect(report.summary).toMatchObject({ created: 3, updated: 0, unchanged: 0, refused: 1 });
    expect((await versions()).map(({ code, version, language, slug }) => [code, version, language, slug])).toEqual([
      ['bosch', 1, 'en-US', 'bosch-en'],
      ['bosch', 1, 'pl-PL', 'bosch'],
      ['odd', 1, 'pl-PL', 'odd'],
    ]);
    const entries = await sql<Array<{ state_before: unknown; state_after: Record<string, unknown> }>>(
      `select "state_before", "state_after" from "audit_log_entries" where "object_type" = 'filter_landing_page_import' and "object_id" = ?`,
      [report.importId],
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]!.state_after).toMatchObject({ fileName: 'pages.csv', created: 3, updated: 0, unchanged: 0, refused: 1, warned: 1 });
    expect(entries[0]!.state_after['landingPageIds']).toHaveLength(2);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toMatchObject({ salesChannelIds: [channel.id], categoryIds: [categoryId] });
    expect(heard[0]!.landingPageIds).toHaveLength(2);
  });

  it('serves an imported page from the admin and the storefront at once', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/filter-landing-pages/categories/${categoryId}?channel=${channel.code}&language=pl-PL`,
      headers: { 'x-sales-channel': channel.code },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { data: { landingPages: Array<{ heading: string }> } }).data.landingPages.map(({ heading }) => heading)).toEqual(['Heading bosch']);
  });

  it('exports one row per page and language, and importing that file changes nothing', async () => {
    const [header, ...rows] = await exportRows();
    expect(header).toEqual(HEADER);
    expect(rows.map((cells) => [cells[1], cells[2], cells[3], cells[4], cells[5], cells[6]])).toEqual([
      ['bosch', 'en-US', categoryId, `${brand}=bosch`, 'true', '4'],
      ['bosch', 'pl-PL', categoryId, `${brand}=bosch`, 'true', '4'],
      ['odd', 'pl-PL', categoryId, `${brand}=dewalt`, 'false', '0'],
    ]);
    const stored = await versions();
    const before = await audits();
    const report = await importRows(rows);
    expect(report.summary).toMatchObject({ created: 0, updated: 0, unchanged: 3, refused: 0 });
    expect(report.importId).toBeUndefined();
    expect(await versions()).toEqual(stored);
    expect(await audits()).toBe(before);
    expect(await exportRows(`?salesChannelId=${channel.id}&isActive=false`)).toHaveLength(2);
  });

  it('changes one version and keeps the other one, its page builder documents and its content date', async () => {
    const intro = { root: { props: {} }, content: [] };
    await sql(`update "filter_landing_page_languages" set "intro_content" = ?::jsonb where "sales_channel_id" = ?`, [JSON.stringify(intro), channel.id]);
    const before = await versions();
    const report = await importRows([row('bosch', 'PL-pl', 'bosch', { title: 'New title', category: '', filters: '' })]);
    expect(report.summary).toMatchObject({ created: 0, updated: 1, unchanged: 0, refused: 0 });
    const after = await versions();
    expect(after.map(({ version }) => version)).toEqual([2, 2, 1]);
    expect(after.map(({ language, changed }, i) => [language, String(changed) === String(before[i]!.changed)])).toEqual([['en-US', true], ['pl-PL', false], ['pl-PL', true]]);
    const documents = await sql<Array<{ intro_content: unknown }>>(`select "intro_content" from "filter_landing_page_languages" where "sales_channel_id" = ?`, [channel.id]);
    expect(documents.map((document) => document.intro_content)).toEqual([intro, intro, intro]);
  });

  it('lets two pages exchange their slugs and their filters in one file', async () => {
    const report = await importRows([
      row('bosch', 'pl-PL', 'odd', { filters: `${brand}=dewalt`, title: 'New title' }),
      row('odd', 'pl-PL', 'bosch', { active: 'false' }),
    ]);
    expect(report.summary).toMatchObject({ updated: 2, refused: 0 });
    const signatures = await sql<Array<{ code: string; filter_signature: string }>>(`select "code", "filter_signature" from "filter_landing_pages" where "sales_channel_id" = ? order by 1`, [channel.id]);
    expect(signatures.map(({ code, filter_signature: signature }) => [code, signature])).toEqual([['bosch', `${brand}=dewalt`], ['odd', `${brand}=bosch`]]);
    expect((await versions()).map(({ slug }) => slug)).toEqual(['bosch-en', 'odd', 'bosch']);
  });

  it('plans again when a page is saved at the file’s slug between the plan and the write', async () => {
    const service = (h.container.cradle as unknown as { filterLandingPageImportService: { deps: { attributes: () => Promise<unknown>; commandBus: { run: (command: unknown) => Promise<unknown> } } } })
      .filterLandingPageImportService;
    const { commandBus } = service.deps;
    // The first Command meets a page committed after its plan: its own plan reads the holders before
    // the insert, so the insert is made from inside the plan's transaction window.
    let raced = false;
    const deps = service.deps as { commandBus: unknown };
    deps.commandBus = {
      run: (command: { run: (ctx: { em: { execute: (sql: string, params?: unknown[]) => Promise<unknown> } }) => Promise<unknown> }) =>
        commandBus.run({
          ...command,
          run: async (ctx: Parameters<typeof command.run>[0]) => {
            const execute = ctx.em.execute.bind(ctx.em);
            ctx.em.execute = async (text: string, params?: unknown[]) => {
              if (!raced && text.includes('insert into "filter_landing_pages"')) {
                raced = true;
                await post('/api/v1/admin/filter-landing-pages', {
                  salesChannelId: channel.id,
                  categoryId,
                  code: 'editor',
                  filters: [{ attributeKey: brand, values: ['late'] }],
                  languages: [{ languageCode: 'pl-PL', slug: 'editor', title: 'Editor', heading: 'Editor' }],
                });
              }
              return execute(text, params);
            };
            return command.run(ctx);
          },
        }),
    };
    try {
      const report = await importRows([row('file', 'pl-PL', 'file', { filters: `${brand}=late` }), row('file2', 'pl-PL', 'file2', { filters: `${brand}=late|makita` })]);
      expect(raced).toBe(true);
      expect(report.rows).toEqual([
        expect.objectContaining({ rowNumber: 2, outcome: 'refused', code: 'duplicate_filters', details: { holderCode: 'editor' } }),
        expect.objectContaining({ rowNumber: 3, outcome: 'created' }),
      ]);
    } finally {
      deps.commandBus = commandBus;
    }
  });

  it('withdraws the entity while filter_landing_pages is off', async () => {
    await withModuleOff('filter_landing_pages', 'deactivated', async () => {
      const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', cookies: ADMIN });
      expect(list.statusCode, list.body).toBe(200);
      expect((list.json() as { data: { entities: Array<{ name: string }> } }).data.entities.map(({ name }) => name)).not.toContain('filter-landing-pages');
      expect((await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/filter-landing-pages.csv', cookies: ADMIN })).statusCode).toBe(404);
    });
  });
});
