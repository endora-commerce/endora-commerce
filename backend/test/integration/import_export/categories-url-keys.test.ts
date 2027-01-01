import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asFunction, type Resolver } from 'awilix';
import {
  ERROR_CODES,
  channelUrlLanguages,
  parseCsv,
  serializeCsv,
  storefrontPagePath,
  toScopeChannel,
  type BulkImportWarning,
  type ChannelUrlFacts,
  type UrlRedirectRuleReadPort,
} from '@endora-commerce/contracts';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { Category } from '../../helpers/package-entities.js';
import { warningRowNumber } from '../../../../packages/modules/import_export/src/admin/lib/warning-row-number.js';

/**
 * Feature 214 (T046; `specs/214-category-url-keys/contracts/csv-format.md`, research R-12, ruling
 * OQ-3, SC-006) — the categories file against a real database, through the import and export
 * routes: keys go through catalog's one writer in integration mode inside the file's one Command
 * (`catalog.categories.import`). A taken Channel or Channel × language key is a field error and the
 * rest applies; a row with `id` is matched by id and its `slug` renames the Global key; an unknown
 * `id` and a taken Global key on a new category are row errors that apply nothing; more than 1 000
 * new keys in one file are `limit_reached`; the audit entry counts the keys; each touched category
 * announces `category.url_keys.updated.v1` once; an exported file imports unchanged as a no-op and
 * exports again cell-identical.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CATEGORIES = '/api/v1/admin/catalog/categories';

interface Report {
  imported: number;
  errors: Array<{ rowNumber: number; reason: string; code?: string }>;
  fieldErrors?: Array<{ rowNumber: number; column: string; code: string }>;
}

describe('214 T046 — the categories file writes URL keys through the one writer [integration]', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const prefix = `t214f-${stamp}`;
  const k = (base: string): string => `${prefix}-${base}`;
  const events: Array<{ name: string; categoryId: string }> = [];
  const offs: Array<() => void> = [];
  let channel: { id: string; code: string; languages: string[] };
  /** A language of `channel` other than its default, for the Channel × language column. */
  let language: string;

  const conn = () => h.em().fork().getConnection();

  async function create(slug: string, channelUrlKeys: Array<{ channelId: string; languageCode?: string; key: string }> = []): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: CATEGORIES,
      cookies: ADMIN,
      payload: { name: { 'en-US': slug }, slug, ...(channelUrlKeys.length > 0 ? { channelUrlKeys } : {}) },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json().data as { id: string }).id;
  }

  async function importCsv(lines: readonly string[] | string): Promise<{ status: number; report: Report; body: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/import/categories',
      headers: { 'content-type': 'text/csv' },
      cookies: ADMIN,
      payload: typeof lines === 'string' ? lines : lines.join('\n'),
    });
    return { status: res.statusCode, report: (res.json() as { data: Report }).data, body: res.body };
  }

  async function exportCsv(): Promise<string[][]> {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/categories.csv', cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return parseCsv(res.body);
  }

  const categoryBySlug = (slug: string) => h.em().fork().findOne(Category, { slug, deletedAt: null });

  async function keysOf(categoryId: string): Promise<Array<{ channel: string; language: string | null; key: string }>> {
    const rows = await conn().execute<Array<{ sales_channel_id: string; language_code: string | null; key: string }>>(
      `select "sales_channel_id"::text, "language_code", "key" from "category_url_keys" where "category_id" = ? order by "key"`,
      [categoryId],
    );
    return rows.map((row) => ({ channel: row.sales_channel_id, language: row.language_code, key: row.key }));
  }

  async function lastImportEntry(): Promise<AuditLogEntry | null> {
    return h.em().fork().findOne(AuditLogEntry, { action: 'catalog.categories.import' }, { orderBy: { actedAt: 'desc', id: 'desc' } });
  }

  const importAudits = () => h.em().fork().count(AuditLogEntry, { action: 'catalog.categories.import' });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
  const eventsFor = (id: string) => events.filter((event) => event.categoryId === id).map((event) => event.name).sort();

  beforeAll(async () => {
    h = await setupBackendServer();
    // A channel of this file's own, offering two languages (the seeded ones offer one).
    const id = randomUUID();
    await conn().execute(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "default_currency", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T214 file"}'::jsonb, 'pl-PL', '["pl-PL","en-US"]'::jsonb, 'PLN', now(), now())`,
      [id, `${prefix}-web`],
    );
    const created = await h.em().fork().findOneOrFail(SalesChannel, { id });
    channel = { id, code: created.code, languages: [...toScopeChannel(created).languages] };
    language = 'en-US';
    for (const name of ['category.updated.v1', 'category.url_keys.updated.v1'] as const) {
      offs.push(
        h.eventBus.on(name as never, (payload: unknown) => {
          events.push({ name, categoryId: (payload as { categoryId: string }).categoryId });
        }),
      );
    }
  });

  afterAll(async () => {
    if (!h) return;
    for (const off of offs) off();
    const ids = `select "id" from "categories" where "slug" like ?`;
    await conn().execute(`delete from "category_url_keys" where "category_id" in (${ids})`, [`${prefix}-%`]);
    await conn().execute(`delete from "sales_channel_categories" where "category_id" in (${ids})`, [`${prefix}-%`]);
    // Children before parents: the tree is at most two levels deep here.
    await conn().execute(`delete from "categories" where "slug" like ? and "parent_category_id" is not null`, [`${prefix}-%`]);
    await conn().execute(`delete from "categories" where "slug" like ?`, [`${prefix}-%`]);
    await conn().execute(`delete from "sales_channels" where "id" = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it('a taken Channel key is a field error naming its column; the row and the rest of the file apply', async () => {
    await create(k('holder'), [{ channelId: channel.id, key: k('taken') }]);
    const { status, report, body } = await importCsv([
      `slug,parent_slug,sort_order,name_en,urlKey@${channel.code},urlKey@${channel.code}/${language}`,
      `${k('x')},,1,X,${k('taken')},${k('x-cl')}`,
      `${k('y')},,2,Y,${k('y-c')},`,
    ]);
    expect(status, body).toBe(200);
    expect(report.errors).toEqual([]);
    expect(report.imported).toBe(2);
    expect(report.fieldErrors).toEqual([{ rowNumber: 2, column: `urlKey@${channel.code}`, code: ERROR_CODES.CATEGORY_URL_KEY_TAKEN }]);
    const x = await categoryBySlug(k('x'));
    const y = await categoryBySlug(k('y'));
    expect(await keysOf(x!.id)).toEqual([{ channel: channel.id, language, key: k('x-cl') }]);
    expect(await keysOf(y!.id)).toEqual([{ channel: channel.id, language: null, key: k('y-c') }]);
  });

  it('a row with id is matched by id: its slug renames the Global key; a taken one is a field error and the rest applies', async () => {
    const a = await create(k('a'));
    const b = await create(k('b'));
    await create(k('b-holder'));
    events.length = 0;
    const { report } = await importCsv([
      'id,slug,parent_slug,sort_order,name_en',
      `${a},${k('a-renamed')},,4,A renamed`,
      `${b},${k('b-holder')},,5,B renamed`,
    ]);
    expect(report.errors).toEqual([]);
    expect(report.imported).toBe(2);
    expect(report.fieldErrors).toEqual([{ rowNumber: 3, column: 'slug', code: ERROR_CODES.CATEGORY_SLUG_TAKEN }]);
    const renamed = await h.em().fork().findOneOrFail(Category, { id: a });
    expect(renamed.slug).toBe(k('a-renamed'));
    expect(renamed.sortOrder).toBe(4);
    const kept = await h.em().fork().findOneOrFail(Category, { id: b });
    expect(kept.slug).toBe(k('b'));
    expect(kept.name['en-US']).toBe('B renamed');
    await settle();
    expect(eventsFor(a)).toEqual(['category.updated.v1', 'category.url_keys.updated.v1']);
    // Its key was refused; its name and order changed.
    expect(eventsFor(b)).toEqual(['category.updated.v1']);
  });

  it('two categories swap keys in one file, through a third: each old key means its present holder (issue #3088)', async () => {
    const a = await create(k('swap-x'));
    const b = await create(k('swap-y'));
    const { report } = await importCsv(['id,slug,parent_slug,sort_order,name_en', `${a},${k('swap-tmp')},,1,A`, `${b},${k('swap-x')},,1,B`, `${a},${k('swap-y')},,1,A`]);
    expect(report.errors).toEqual([]);
    expect(report.fieldErrors ?? []).toEqual([]);
    expect([(await categoryBySlug(k('swap-y')))!.id, (await categoryBySlug(k('swap-x')))!.id]).toEqual([a, b]);
    const former = await conn().execute(`select "slug", "category_id"::text from "category_former_slugs" where "slug" like ?`, [`${k('swap')}%`]);
    expect(former).toEqual([{ slug: k('swap-tmp'), category_id: a }]);
  });

  it('an unknown id is a row error and the file applies nothing', async () => {
    const before = await importAudits();
    const { report } = await importCsv(['id,slug,parent_slug,sort_order,name_en', `,${k('never-1')},,1,N`, `${randomUUID()},${k('never-2')},,1,N`]);
    expect(report.imported).toBe(0);
    expect(report.errors).toEqual([expect.objectContaining({ rowNumber: 3 })]);
    expect(await categoryBySlug(k('never-1'))).toBeNull();
    expect(await categoryBySlug(k('never-2'))).toBeNull();
    expect(await importAudits()).toBe(before);
  });

  it("a taken Global key on a new category is a row error and the file applies nothing", async () => {
    await create(k('g-holder'), [{ channelId: channel.id, key: k('g-held') }]);
    const before = await importAudits();
    const { report } = await importCsv(['slug,parent_slug,sort_order,name_en', `${k('g-fresh')},,1,F`, `${k('g-held')},,1,H`]);
    expect(report.imported).toBe(0);
    expect(report.errors).toEqual([expect.objectContaining({ rowNumber: 3, code: ERROR_CODES.CATEGORY_SLUG_TAKEN })]);
    expect(await categoryBySlug(k('g-fresh'))).toBeNull();
    expect(await importAudits()).toBe(before);
  });

  it('a slug in another case names the existing category, never a second one beside it', async () => {
    const id = await create(k('case'));
    const { report } = await importCsv(['slug,parent_slug,sort_order,name_en', `${k('CASE').toUpperCase()},,9,Case`]);
    expect(report.errors).toEqual([]);
    const rows = await conn().execute<Array<{ id: string }>>(`select "id"::text from "categories" where lower("slug") = ? and "deleted_at" is null`, [k('case')]);
    expect(rows.map((row) => row.id)).toEqual([id]);
    expect((await h.em().fork().findOneOrFail(Category, { id })).sortOrder).toBe(9);
  });

  it('a bare urlKey column is the Global key', async () => {
    const { report } = await importCsv(['urlKey,parent_slug,sort_order,name_en', `${k('alias')},,1,Alias`]);
    expect(report.errors).toEqual([]);
    expect(await categoryBySlug(k('alias'))).not.toBeNull();
  });

  it('one audit entry with the key counts; each event once per category whose keys and fields changed', async () => {
    const p = await create(k('ev-p'));
    const q = await create(k('ev-q'));
    await create(k('ev-holder'), [{ channelId: channel.id, key: k('ev-taken') }]);
    const before = await importAudits();
    events.length = 0;
    const { report } = await importCsv([
      `id,slug,parent_slug,sort_order,name_en,urlKey@${channel.code},urlKey@${channel.code}/${language}`,
      `${p},${k('ev-p')},,1,P,${k('ev-p-c')},${k('ev-p-cl')}`,
      `${q},${k('ev-q')},,1,Q,${k('ev-taken')},${k('ev-q-cl')}`,
    ]);
    expect(report.errors).toEqual([]);
    expect(await importAudits()).toBe(before + 1);
    const entry = await lastImportEntry();
    expect(entry!.stateAfter).toMatchObject({ rows: 2, created: 0, updated: 2, urlKeys: { written: 3, skipped: 1 } });
    await settle();
    expect(eventsFor(p)).toEqual(['category.updated.v1', 'category.url_keys.updated.v1']);
    expect(eventsFor(q)).toEqual(['category.updated.v1', 'category.url_keys.updated.v1']);
  });

  it('more than 1 000 new keys in one file: the keys beyond the 1 000th are limit_reached field errors', async () => {
    const lines = [`slug,parent_slug,sort_order,name_en,urlKey@${channel.code}`];
    for (let i = 0; i < 1_001; i += 1) lines.push(`${k(`lim-${i}`)},,0,L${i},${k(`lim-${i}-c`)}`);
    const { report, body } = await importCsv(lines);
    expect(report.errors, body.slice(0, 500)).toEqual([]);
    expect(report.imported).toBe(1_001);
    expect(report.fieldErrors).toEqual([{ rowNumber: 1_002, column: `urlKey@${channel.code}`, code: 'limit_reached' }]);
    const last = await categoryBySlug(k('lim-1000'));
    expect(await keysOf(last!.id)).toEqual([]);
  }, 120_000);

  it('export, then import unchanged: every row matched by id, no key written, no key audit, no event; exported again cell-identical (SC-006)', async () => {
    const parent = await create(k('rt-parent'), [{ channelId: channel.id, key: k('rt-parent-c') }]);
    const childRes = await h.app.inject({
      method: 'POST',
      url: CATEGORIES,
      cookies: ADMIN,
      payload: {
        name: { 'en-US': 'Child' },
        slug: k('rt-child'),
        parentCategoryId: parent,
        channelUrlKeys: [{ channelId: channel.id, languageCode: language, key: k('rt-child-cl') }],
      },
    });
    expect(childRes.statusCode, childRes.body).toBe(201);
    const child = (childRes.json().data as { id: string }).id;

    const [header, ...rows] = await exportCsv();
    expect(header![0]).toBe('id');
    const mine = rows.filter((row) => row[1]!.startsWith(`${prefix}-rt-`));
    expect(mine.map((row) => row[0]).sort()).toEqual([child, parent].sort());
    // Own keys only, under their columns; empty where the category inherits.
    const cell = (id: string, column: string) => mine.find((row) => row[0] === id)![header!.indexOf(column)];
    expect(cell(parent, `urlKey@${channel.code}`)).toBe(k('rt-parent-c'));
    expect(cell(parent, `urlKey@${channel.code}/${language}`)).toBe('');
    expect(cell(child, `urlKey@${channel.code}`)).toBe('');
    expect(cell(child, `urlKey@${channel.code}/${language}`)).toBe(k('rt-child-cl'));
    const keysBefore = await conn().execute(`select * from "category_url_keys" where "category_id" in (?, ?) order by "id"`, [parent, child]);
    const categoriesBefore = await conn().execute(`select count(*)::int as n from "categories"`);
    events.length = 0;

    const { report } = await importCsv(serializeCsv([header!, ...mine]));
    expect(report).toMatchObject({ imported: 2, errors: [] });
    expect(report.fieldErrors ?? []).toEqual([]);
    expect(await conn().execute(`select * from "category_url_keys" where "category_id" in (?, ?) order by "id"`, [parent, child])).toEqual(keysBefore);
    expect(await conn().execute(`select count(*)::int as n from "categories"`)).toEqual(categoriesBefore);
    const entry = await lastImportEntry();
    expect(entry!.stateAfter).toEqual({ rows: 2, created: 0, updated: 2 });
    await settle();
    expect(eventsFor(parent)).toEqual([]);
    expect(eventsFor(child)).toEqual([]);

    const [headerAgain, ...rowsAgain] = await exportCsv();
    expect(headerAgain).toEqual(header);
    expect(rowsAgain.filter((row) => row[1]!.startsWith(`${prefix}-rt-`))).toEqual(mine);
  });

  /**
   * Review of PR #2797 — a key advisory lock per key, all in the file's one transaction, grows with
   * the file: a 5 000-row file with channel × language keys can exhaust the shared lock table
   * (`max_locks_per_transaction` × connections, ~6 400 on a stock server) and holds it against
   * every other session meanwhile. A file past the bound takes the category key namespace instead.
   * Watched from another connection: the advisory locks the importing backend holds in this
   * database, the category tree lock (issue #1999) aside, polled through the run — they only grow
   * until the commit, so the last poll before it sees the most.
   */
  it('a large file holds at most one category key advisory lock, however many keys it writes', async () => {
    const lines = [`slug,parent_slug,sort_order,name_en,urlKey@${channel.code},urlKey@${channel.code}/${language}`];
    for (let i = 0; i < 1_200; i += 1) {
      const keys = i < 300 ? [k(`lk-${i}-c`), k(`lk-${i}-cl`)] : ['', ''];
      lines.push(`${k(`lk-${i}`)},,0,L${i},${keys.join(',')}`);
    }
    // Every backend is counted: the poller's own queries take no advisory lock, and its connection
    // is a pooled one, so excluding the pid it first ran on could exclude the importing backend.
    const poller = h.em().fork().getConnection();
    let most = 0;
    let polling = true;
    const poll = (async () => {
      while (polling) {
        const held = await poller.execute<Array<{ n: number }>>(
          `select coalesce(max(n), 0)::int as "n" from (
             select l."pid", count(*) as n from pg_locks l
              where l."locktype" = 'advisory' and l."granted"
                and l."database" = (select "oid" from pg_database where "datname" = current_database())
                and ((l."classid"::bigint << 32) | l."objid"::bigint) <> hashtextextended('catalog.category-tree', 0)
              group by l."pid") per_backend`,
        );
        most = Math.max(most, held[0]!.n);
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
    })();
    const { report, body } = await importCsv(lines);
    polling = false;
    await poll;
    expect(report.errors, body.slice(0, 500)).toEqual([]);
    expect(report.imported).toBe(1_200);
    expect(most, 'category key advisory locks held at once by the importing transaction').toBeGreaterThan(0);
    expect(most, 'category key advisory locks held at once by the importing transaction').toBeLessThanOrEqual(1);
  }, 120_000);

  /**
   * SC-006 sets 30 s for this file. The limit here is 60 s, because the suite shares
   * its runner (issue #3102). Measured on 4 cores on 25 December 2026, the import request alone:
   * 20.8 s and 20.7 s with nothing beside it, 29.4 s beside six busy processes. The time is the import's:
   * building the file is outside it. A writer that saved the categories one by one took 134 s.
   */
  const IMPORT_LIMIT_MS = 60_000;

  it('5 000 rows with four key columns import within the limit and round-trip cell-identical (SC-006)', async () => {
    const other = channel.languages.find((code) => code !== language)!;
    const columns = [`urlKey@${channel.code}`, `urlKey@${channel.code}/${language}`, `urlKey@${channel.code}/${other}`];
    // The fourth key column: a second channel when there is one, else the same scopes cannot repeat.
    const channels = await h.em().fork().find(SalesChannel, { id: { $ne: channel.id } }, { orderBy: { code: 'asc' }, limit: 1 });
    expect(channels.length, 'the test database needs a second sales channel').toBe(1);
    columns.push(`urlKey@${channels[0]!.code}`);
    const lines = [`slug,parent_slug,sort_order,name_en,${columns.join(',')}`];
    // 250 rows carry all four keys (1 000 new keys, the per-file limit); the rest inherit.
    for (let i = 0; i < 5_000; i += 1) {
      const keys = i < 250 ? columns.map((_, c) => k(`big-${i}-${c}`)) : columns.map(() => '');
      lines.push(`${k(`big-${i}`)},,0,B${i},${keys.join(',')}`);
    }
    const started = performance.now();
    const { report, body } = await importCsv(lines);
    const elapsed = performance.now() - started;
    console.warn(`[214 T046] 5 000-row categories import: ${Math.round(elapsed)} ms`);
    expect(report.errors, body.slice(0, 500)).toEqual([]);
    expect(report.imported).toBe(5_000);
    expect(report.fieldErrors ?? []).toEqual([]);
    expect(elapsed).toBeLessThan(IMPORT_LIMIT_MS);
    const written = await conn().execute<Array<{ n: number }>>(
      `select count(*)::int as n from "category_url_keys" k join "categories" c on c."id" = k."category_id" where c."slug" like ?`,
      [`${prefix}-big-%`],
    );
    expect(written[0]!.n).toBe(1_000);

    const [header, ...rows] = await exportCsv();
    const mine = rows.filter((row) => row[1]!.startsWith(`${prefix}-big-`));
    expect(mine).toHaveLength(5_000);
    const reimported = await importCsv(serializeCsv([header!, ...mine]));
    expect(reimported.report).toMatchObject({ imported: 5_000, errors: [] });
    expect(reimported.report.fieldErrors ?? []).toEqual([]);
    const [, ...rowsAgain] = await exportCsv();
    expect(rowsAgain.filter((row) => row[1]!.startsWith(`${prefix}-big-`))).toEqual(mine);
  }, 180_000);

  /**
   * Feature 214 (T066; ruling OQ-4a, `contracts/csv-format.md` § *Warnings*) — a key the file writes
   * at the exact source of an enabled URL redirects rule is written, and the report warns about it
   * per row; the port is asked once per channel for the whole file, before the import's Command.
   * With `url_redirects` off the port is not resolved and nothing warns. A language rule meets the
   * logical path `/c/<key>`, a language-neutral rule the browser path (`/en/c/<key>`), as the
   * request-time matcher compares them (url_redirects PR #2890).
   */
  describe('keys over a URL redirects rule\'s source (214 T066)', () => {
    const PORT = 'urlRedirectRuleReadPort';
    const rules: string[] = [];
    /** Where a category at `key` is served on this file's channel in `languageCode` — what a language-neutral rule meets. */
    const browserPath = async (key: string, languageCode: string): Promise<string> => {
      const row = await h.em().fork().findOneOrFail(SalesChannel, { id: channel.id });
      const facts: ChannelUrlFacts = { languages: channel.languages, defaultLanguage: row.defaultLanguage, prefixDefaultLanguage: row.prefixDefaultLanguage };
      return storefrontPagePath({ path: `/c/${key}`, languageCode, channel: facts });
    };

    async function createRule(body: Record<string, unknown>): Promise<string> {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/url-redirects/rules',
        cookies: ADMIN,
        payload: { salesChannelId: channel.id, languageCode: null, matchType: 'exact', target: { kind: 'path', path: '/elsewhere' }, ...body },
      });
      expect(res.statusCode, res.body).toBe(201);
      const id = (res.json() as { data: { id: string } }).data.id;
      rules.push(id);
      return id;
    }

    /** Runs `body` with the port's registration wrapped: each resolution and each `rulesAtSources` call counted. */
    async function counting<T>(body: (seen: { resolved: number; calls: string[] }) => Promise<T>): Promise<T> {
      const original = h.container.registrations[PORT] as Resolver<UrlRedirectRuleReadPort>;
      const seen = { resolved: 0, calls: [] as string[] };
      h.container.register({
        [PORT]: asFunction((): UrlRedirectRuleReadPort => {
          seen.resolved += 1;
          const port = original.resolve(h.container);
          return {
            exportRows: (...args) => port.exportRows(...args),
            rulesAtSources: (channelId, items, exceptTarget) => {
              seen.calls.push(channelId);
              return port.rulesAtSources(channelId, items, exceptTarget);
            },
          };
        }),
      });
      try {
        return await body(seen);
      } finally {
        h.container.register(PORT, original);
      }
    }

    afterAll(async () => {
      for (const id of rules) await conn().execute('delete from "url_redirect_rules" where "id" = ?', [id]);
    });

    it('a cell over a rule\'s source is written and the report warns about it; one rulesAtSources call per channel for the file', async () => {
      const scoped = await createRule({ source: `/c/${k('shadowed')}`, languageCode: language });
      // Language-neutral: it meets the browser path, here this channel's default language's.
      const global = await createRule({ source: await browserPath(k('sh-global'), 'pl-PL'), salesChannelId: null, applies: 'if_not_found' });
      const column = `urlKey@${channel.code}/${language}`;
      const { status, report, body, seen } = await counting(async (seen) => ({
        ...(await importCsv([
          `slug,parent_slug,sort_order,name_en,${column}`,
          `${k('sh-a')},,1,A,${k('shadowed')}`,
          `${k('sh-b')},,2,B,${k('sh-b-cl')}`,
          `${k('sh-global')},,3,G,`,
        ])),
        seen,
      }));
      expect(status, body).toBe(200);
      expect(report.errors).toEqual([]);
      expect(report.imported).toBe(3);
      const warnings = (report as Report & { warnings?: unknown[] }).warnings;
      expect(warnings).toEqual([
        { kind: 'url_key_shadows_redirect', index: 0, column, key: k('shadowed'), ruleIds: [scoped] },
        { kind: 'url_key_shadows_redirect', index: 2, column: 'slug', key: k('sh-global'), ruleIds: [global] },
      ]);
      const a = await categoryBySlug(k('sh-a'));
      expect(await keysOf(a!.id)).toEqual([{ channel: channel.id, language, key: k('shadowed') }]);
      // Every channel the file makes an address live on is asked once, this file's channel among them.
      expect(seen.calls.filter((id) => id === channel.id)).toHaveLength(1);
      expect(new Set(seen.calls).size).toBe(seen.calls.length);
    });

    it('a language-neutral rule at the browser path /<prefix>/c/<key> warns with its index; one at the bare /c/<key> does not', async () => {
      const row = await h.em().fork().findOneOrFail(SalesChannel, { id: channel.id });
      const url = channelUrlLanguages({ languages: channel.languages, defaultLanguage: row.defaultLanguage, prefixDefaultLanguage: row.prefixDefaultLanguage })
        .find((l) => l.languageCode === language)!;
      expect(url.prefixed, `the file's channel serves ${language} under a prefix`).toBe(true);
      const path = `/${url.prefix}/c/${k('nb-browser')}`;
      expect(await browserPath(k('nb-browser'), language)).toBe(path);
      const browser = await createRule({ source: path });
      await createRule({ source: `/c/${k('nb-bare')}` });
      const column = `urlKey@${channel.code}/${language}`;
      const { status, report, body } = await importCsv([
        `slug,parent_slug,sort_order,name_en,${column}`,
        `${k('nb-a')},,1,A,${k('nb-bare')}`,
        `${k('nb-b')},,2,B,${k('nb-browser')}`,
      ]);
      expect(status, body).toBe(200);
      expect(report.errors).toEqual([]);
      expect(report.imported).toBe(2);
      expect((report as Report & { warnings?: unknown[] }).warnings).toEqual([
        { kind: 'url_key_shadows_redirect', index: 1, column, key: k('nb-browser'), ruleIds: [browser] },
      ]);
      const b = await categoryBySlug(k('nb-b'));
      expect(await keysOf(b!.id)).toEqual([{ channel: channel.id, language, key: k('nb-browser') }]);
    });

    /**
     * The import screen (T073) shows a warning at `warningRowNumber(warning)`, which turns the owner's
     * 0-based `index` into the sheet row. Through the real categories adapter, the row it shows is the
     * row of the sheet the key is on, counting the header as row 1 — the same number the server gives
     * a refused cell on that row, so the two lists agree.
     */
    it('the screen shows the warning at the sheet row of the key, the header being row 1, as it shows a refused cell of that row', async () => {
      await create(k('row-holder'), [{ channelId: channel.id, key: k('row-taken') }]);
      const rule = await createRule({ source: `/c/${k('row-shadowed')}`, languageCode: language });
      const keyColumn = `urlKey@${channel.code}/${language}`;
      const sheet = [
        `slug,parent_slug,sort_order,name_en,urlKey@${channel.code},${keyColumn}`,
        `${k('row-a')},,1,A,,`,
        `${k('row-b')},,2,B,,`,
        `${k('row-c')},,3,C,${k('row-taken')},${k('row-shadowed')}`,
      ];
      const { status, report, body } = await importCsv(sheet);
      expect(status, body).toBe(200);
      expect(report.errors).toEqual([]);
      expect(report.imported).toBe(3);
      const warnings = (report as Report & { warnings?: BulkImportWarning[] }).warnings ?? [];
      expect(warnings).toEqual([{ kind: 'url_key_shadows_redirect', index: 2, column: keyColumn, key: k('row-shadowed'), ruleIds: [rule] }]);

      // The sheet row of the key, as a spreadsheet numbers it: the header is row 1.
      const sheetRow = sheet.findIndex((line) => line.endsWith(`,${k('row-shadowed')}`)) + 1;
      expect(sheetRow).toBe(4);
      expect(warningRowNumber(warnings[0]!)).toBe(sheetRow);
      expect(report.fieldErrors).toEqual([{ rowNumber: sheetRow, column: `urlKey@${channel.code}`, code: ERROR_CODES.CATEGORY_URL_KEY_TAKEN }]);
    });

    it('with url_redirects off: the key is written, nothing warns and the port is not resolved', async () => {
      await createRule({ source: `/c/${k('sh-off')}`, languageCode: language });
      const { status, report, body, seen } = await counting(async (seen) => ({
        ...(await withModuleOff('url_redirects', 'deactivated', () =>
          importCsv([`slug,parent_slug,sort_order,name_en,urlKey@${channel.code}/${language}`, `${k('sh-off-a')},,1,A,${k('sh-off')}`]),
        )),
        seen,
      }));
      expect(status, body).toBe(200);
      expect(report.imported).toBe(1);
      expect((report as Report & { warnings?: unknown[] }).warnings).toBeUndefined();
      expect(seen.resolved).toBe(0);
      const a = await categoryBySlug(k('sh-off-a'));
      expect(await keysOf(a!.id)).toEqual([{ channel: channel.id, language, key: k('sh-off') }]);
    });
  });
});
