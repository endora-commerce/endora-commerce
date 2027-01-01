import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import {
  addressClassKey,
  parseCsv,
  readCsvCell,
  rowsToRecords,
  urlRedirectCsvRowSchema,
  type AddressClass,
  type AdminViewerContext,
  type CompiledEntityAddresses,
  type UrlAddressSource,
  type UrlRedirectCsvRow,
  type TranslationLanguage,
  type UrlRedirectImportReport,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { UrlRedirectImport } from '../entities/url-redirect-import.entity.js';
import { UrlRedirectRule } from '../entities/url-redirect-rule.entity.js';
import { UrlAddressSourceRegistry } from './address-source-registry.js';
import { naturalKeyHash } from './natural-key.js';
import type { RuleMessageTranslate } from './issues.js';
import { RuleImportService, type RuleImportChannel } from './rule-import.js';
import { RuleService } from './rule.service.js';
import { createRuleValidatorStore, RuleValidator } from './rule-validator.js';

/**
 * `specs/213-url-redirects/` T075 (US2; `contracts/csv-format.md`, research R-12, R-16) — the rule
 * import behind `urlRedirectRuleCommandPort.importRules`, on the real Command Bus with a recording
 * audit port and an in-memory entity manager, the real validator and graph check, and an address
 * registry of fake sources:
 *
 * - a dry run writes nothing and reports exactly the fixture's findings
 *   (`specs/213-url-redirects/fixtures/migration-sample.expected.json`, T074);
 * - an apply writes **one** `url_redirect.import` audit entry with the import id and the counts,
 *   and an `url_redirect_imports` row whose `pre_state` holds the updated and deleted rows;
 * - `flattenChains` points the chain's head at its final target;
 * - rows upsert by natural key, `action=delete` deletes, a row without `status` stores 301 (FR-004);
 * - a regex-looking source is refused per row with its sentence naming `*` and `**` (ruling OQ-2);
 * - business keys resolve through the sources' `resolveKeys` within the calling administrator's
 *   visibility: a hidden product's SKU is refused exactly like an unknown one (review 11); a
 *   category is named by slug path or by its bare Global key (214 §7.5, §7.7);
 * - an unknown `target_type` is refused, read-only rows are skipped;
 * - a delete, or an update switching a rule off, that exposes a loop is refused for that row with
 *   `URL_REDIRECT_LOOP` (review N1; research R-12 amendment N1);
 * - every row goes through `RuleValidator`: a dot-segment target is `URL_REDIRECT_TARGET_INVALID`.
 */

const RETAIL = '21300000-0000-4000-8000-0000000074c1';
const WHOLESALE = '21300000-0000-4000-8000-0000000074c2';
const ADMIN_RESTRICTED = '21300000-0000-4000-8000-0000000074a1';
const ADMIN_FULL = '21300000-0000-4000-8000-0000000074a2';
const P_DRILL = '21300000-0000-4000-8000-0000000074b1';
const P_SAW = '21300000-0000-4000-8000-0000000074b2';
const P_HIDDEN = '21300000-0000-4000-8000-0000000074b3';
const CAT_DRILLS = '21300000-0000-4000-8000-0000000074d1';
const CMS_ABOUT = '21300000-0000-4000-8000-0000000074d2';

const S_UPDATE = '21300000-0000-4000-8000-000000007401';
const S_SAME = '21300000-0000-4000-8000-000000007402';
const S_DELETE = '21300000-0000-4000-8000-000000007403';
const X1 = '21300000-0000-4000-8000-0000000074e1';
const Y1 = '21300000-0000-4000-8000-0000000074e2';
const C1 = '21300000-0000-4000-8000-0000000074e3';
const X2 = '21300000-0000-4000-8000-0000000074f1';
const Y2 = '21300000-0000-4000-8000-0000000074f2';
const C2 = '21300000-0000-4000-8000-0000000074f3';

const FIXTURE_DIR = new URL('../../../../../../specs/213-url-redirects/fixtures/', import.meta.url);

const CHANNELS: RuleImportChannel[] = [
  { id: RETAIL, code: 'retail', active: true, anonymousAccess: true, defaultLanguage: 'en', prefixDefaultLanguage: false, languages: ['en', 'de'] },
  { id: WHOLESALE, code: 'wholesale', active: true, anonymousAccess: true, defaultLanguage: 'en', prefixDefaultLanguage: false, languages: ['en'] },
];

// ---------------------------------------------------------------------------------------------
// An in-memory entity manager: equality, `$in`, `$ne` and `$or`; a `null` and an absent column are one.
// ---------------------------------------------------------------------------------------------

type Row = Record<string, unknown>;

function same(actual: unknown, expected: unknown): boolean {
  return (actual ?? null) === (expected ?? null);
}

function matches(candidate: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (key === '$or') return (value as Record<string, unknown>[]).some((alt) => matches(candidate, alt));
    if (key === '$and') return (value as Record<string, unknown>[]).every((alt) => matches(candidate, alt));
    const actual = candidate[key];
    if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
      const op = value as Record<string, unknown>;
      if ('$in' in op) return (op['$in'] as unknown[]).some((v) => same(actual, v));
      if ('$ne' in op) return !same(actual, op['$ne']);
      if ('$gt' in op) return String(actual) > String(op['$gt']);
    }
    return same(actual, value);
  });
}

function memoryOrm(seed: { rules?: UrlRedirectRule[]; imports?: UrlRedirectImport[] } = {}) {
  const tables = new Map<unknown, Row[]>([
    [UrlRedirectRule, (seed.rules ?? []) as unknown as Row[]],
    [UrlRedirectImport, (seed.imports ?? []) as unknown as Row[]],
  ]);
  const table = (entity: unknown): Row[] => {
    let rows = tables.get(entity);
    if (rows === undefined) {
      rows = [];
      tables.set(entity, rows);
    }
    return rows;
  };
  const pending: Array<{ entity: unknown; row: Row; kind: 'persist' | 'remove' }> = [];
  const classOf = (row: Row): unknown => (row instanceof UrlRedirectImport ? UrlRedirectImport : UrlRedirectRule);
  const sortRows = (rows: Row[], orderBy: Record<string, string> | undefined): Row[] => {
    if (orderBy === undefined) return rows;
    const keys = Object.entries(orderBy);
    return [...rows].sort((a, b) => {
      for (const [key, dir] of keys) {
        const av = a[key] ?? null;
        const bv = b[key] ?? null;
        if (av === bv) continue;
        const nullsFirst = !dir.includes('nulls last');
        if (av === null) return nullsFirst ? -1 : 1;
        if (bv === null) return nullsFirst ? 1 : -1;
        const cmp = av instanceof Date && bv instanceof Date ? av.getTime() - bv.getTime() : String(av) < String(bv) ? -1 : 1;
        return dir.startsWith('desc') ? -cmp : cmp;
      }
      return 0;
    });
  };
  const em = {
    async findOne(entity: unknown, where: Record<string, unknown>) {
      return table(entity).find((row) => matches(row, where)) ?? null;
    },
    async find(
      entity: unknown,
      where: Record<string, unknown> = {},
      options: { orderBy?: Record<string, string>; limit?: number; offset?: number } = {},
    ) {
      const found = sortRows(table(entity).filter((row) => matches(row, where)), options.orderBy);
      const offset = options.offset ?? 0;
      return found.slice(offset, options.limit === undefined ? undefined : offset + options.limit);
    },
    async count(entity: unknown, where: Record<string, unknown> = {}) {
      return table(entity).filter((row) => matches(row, where)).length;
    },
    create(entity: new () => object, data: Row) {
      return Object.assign(new entity(), data);
    },
    persist(row: Row) {
      const entity = classOf(row);
      if (!table(entity).includes(row) && !pending.some((p) => p.row === row && p.kind === 'persist')) pending.push({ entity, row, kind: 'persist' });
      return em;
    },
    remove(row: Row) {
      pending.push({ entity: classOf(row), row, kind: 'remove' });
      return em;
    },
    async flush() {
      for (const { entity, row, kind } of pending.splice(0)) {
        const rows = table(entity);
        if (kind === 'persist') rows.push(row);
        else {
          const at = rows.indexOf(row);
          if (at >= 0) rows.splice(at, 1);
        }
      }
    },
    async insertMany(entity: unknown, data: Row[]) {
      table(entity).push(...data);
    },
    async execute() {
      return [];
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
    fork() {
      return em;
    },
  };
  const audits: Array<Record<string, unknown>> = [];
  const events: Array<Record<string, unknown>> = [];
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('an import wrote its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const eventBus = new EventBus<Record<string, EventBase>>();
  eventBus.on('url_redirects.rules.changed.v1', (payload) => {
    events.push(payload as unknown as Record<string, unknown>);
  });
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  return {
    em: em as unknown as EntityManager,
    rules: table(UrlRedirectRule) as unknown as UrlRedirectRule[],
    imports: table(UrlRedirectImport) as unknown as UrlRedirectImport[],
    audits,
    events,
    bus: new CommandBus(orm, audit, eventBus),
  };
}

/** A stored rule, as the init migration's columns hold it. */
function storedRule(
  id: string,
  fields: { source: string; target?: string; matchType?: 'exact' | 'prefix' | 'pattern'; salesChannelId?: string | null; statusCode?: 301 | 302 | 307 | 308 | 410 },
): UrlRedirectRule {
  const matchType = fields.matchType ?? 'exact';
  const salesChannelId = fields.salesChannelId === undefined ? RETAIL : fields.salesChannelId;
  return Object.assign(new UrlRedirectRule(), {
    id,
    salesChannelId,
    languageCode: null,
    matchType,
    sourcePath: fields.source,
    sourcePathFolded: fields.source.toLowerCase(),
    sourceQuery: null,
    sourceQueryKey: '',
    sourceDisplay: fields.source,
    queryHandling: 'ignore',
    applies: 'always',
    statusCode: fields.statusCode ?? 301,
    targetKind: fields.target === undefined ? 'none' : 'path',
    targetPath: fields.target ?? null,
    targetUrl: null,
    targetEntityType: null,
    targetEntityId: null,
    keepRemainder: false,
    enabled: true,
    origin: 'manual',
    importId: null,
    note: null,
    hitCount: '0',
    lastHitAt: null,
    naturalKeyHash: naturalKeyHash({ salesChannelId, languageCode: null, matchType, sourcePath: fields.source, sourceQueryKey: '' }),
    version: 1,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
  });
}

function seedRules(): UrlRedirectRule[] {
  return [
    storedRule(S_UPDATE, { source: '/existing/update-me', target: '/old-target' }),
    storedRule(S_SAME, { source: '/existing/same', target: '/same-target' }),
    storedRule(S_DELETE, { source: '/existing/delete-me', target: '/gone-target' }),
    // While C answers `/expose/b`, X → C is a chain; without C, `/expose/a` → `/expose/b` → Y → `/expose/a`.
    storedRule(X1, { source: '/expose/a', target: '/expose/b' }),
    storedRule(Y1, { source: '/expose/b', target: '/expose/a', matchType: 'prefix' }),
    storedRule(C1, { source: '/expose/b', target: '/expose/c' }),
    storedRule(X2, { source: '/expose2/a', target: '/expose2/b' }),
    storedRule(Y2, { source: '/expose2/b', target: '/expose2/a', matchType: 'prefix' }),
    storedRule(C2, { source: '/expose2/b', target: '/expose2/c' }),
  ];
}

// ---------------------------------------------------------------------------------------------
// The address sources: a product (SKUs, one hidden from the restricted administrator, a live
// address and a former key), a category (Global key or slug path) and a CMS page (two live pages).
// ---------------------------------------------------------------------------------------------

interface SourceCalls {
  readonly resolveKeys: Array<{ entityType: string; keys: readonly string[]; viewer: AdminViewerContext }>;
}

function fakeSource(
  entityType: string,
  spec: {
    keys: (viewer: AdminViewerContext) => Record<string, string>;
    addresses: Record<string, string>;
    classes?: Record<string, AddressClass>;
  },
  calls: SourceCalls,
): UrlAddressSource {
  const known = new Set([...Object.values(spec.keys({ adminUserId: null })), ...Object.values(spec.keys({ adminUserId: ADMIN_FULL }))]);
  return {
    entityType,
    changeEvents: [],
    tracksMoves: false,
    async compileAddresses(_channelId, ids) {
      const out = new Map<string, CompiledEntityAddresses>();
      for (const id of ids) {
        const path = spec.addresses[id];
        if (path !== undefined) out.set(id, { visibility: 'public', paths: new Map([['en', path]]) });
      }
      return out;
    },
    async visibleAddress() {
      return null;
    },
    async classifyPaths(_channelId, items) {
      const out = new Map<string, AddressClass>();
      for (const item of items) {
        const cls = spec.classes?.[addressClassKey(item.languageCode, item.logicalPath)];
        if (cls !== undefined) out.set(addressClassKey(item.languageCode, item.logicalPath), cls);
      }
      return out;
    },
    async resolveKeys(keys, viewer) {
      calls.resolveKeys.push({ entityType, keys: [...keys], viewer });
      const visible = spec.keys(viewer);
      return new Map(keys.filter((key) => visible[key] !== undefined).map((key) => [key, visible[key] as string]));
    },
    async visibleToAdmin(ids, viewer) {
      const visible = new Set(Object.values(spec.keys(viewer)));
      return new Set(ids.filter((id) => visible.has(id)));
    },
    async missing(ids) {
      return new Set(ids.filter((id) => !known.has(id)));
    },
    async formerAddresses() {
      return { items: [], next: null };
    },
  };
}

/** The module's own bundles, as `_i18n` serves them; `{name}` filled from the params. */
const BUNDLES: Record<string, Record<string, string>> = {
  en: JSON.parse(readFileSync(new URL('../../../i18n/en.json', import.meta.url), 'utf8')) as Record<string, string>,
  pl: JSON.parse(readFileSync(new URL('../../../i18n/pl.json', import.meta.url), 'utf8')) as Record<string, string>,
};

function fill(text: string, params: Readonly<Record<string, string | number>> = {}): string {
  return text.replace(/\{(\w+)\}/g, (whole, name: string) => (params[name] === undefined ? whole : String(params[name])));
}

/** A translator over {@link BUNDLES}, recording the languages it was asked for. */
function bundleTranslate(asked: string[] = []): RuleMessageTranslate {
  return async (key, language, params) => {
    asked.push(language);
    const text = BUNDLES[language]?.[key];
    return text === undefined ? null : fill(text, params);
  };
}

function world(
  seed: { rules?: UrlRedirectRule[] } = { rules: seedRules() },
  translate: RuleMessageTranslate | undefined = bundleTranslate(),
  channelList: readonly RuleImportChannel[] = CHANNELS,
) {
  const db = memoryOrm(seed);
  const calls: SourceCalls = { resolveKeys: [] };
  const registry = new UrlAddressSourceRegistry();
  registry.register(
    fakeSource(
      'product',
      {
        keys: (viewer) => ({
          'DRILL-1': P_DRILL,
          'SAW-2': P_SAW,
          ...(viewer.adminUserId === ADMIN_RESTRICTED ? {} : { 'HIDDEN-1': P_HIDDEN }),
        }),
        addresses: { [P_DRILL]: '/p/drill-1', [P_SAW]: '/p/saw-2', [P_HIDDEN]: '/p/hidden-1' },
        classes: { [addressClassKey('en', '/p/drill-1')]: 'live', [addressClassKey('en', '/p/old-drill')]: 'former' },
      },
      calls,
    ),
    'catalog',
  );
  registry.register(
    fakeSource(
      'category',
      // The source's own rule (214 §7.7): a value without `/` is tried as a Global key first.
      { keys: () => ({ drills: CAT_DRILLS, 'tools/drills': CAT_DRILLS }), addresses: { [CAT_DRILLS]: '/tools/drills' } },
      calls,
    ),
    'catalog',
  );
  registry.register(
    fakeSource(
      'cms_page',
      {
        keys: () => ({ about: CMS_ABOUT }),
        addresses: { [CMS_ABOUT]: '/about' },
        classes: { [addressClassKey('en', '/about')]: 'live', [addressClassKey('en', '/contact')]: 'live' },
      },
      calls,
    ),
    'cms',
  );
  const settings = {
    async getMany(codes: string[]) {
      const out = new Map<string, { ok: true; value: unknown }>();
      for (const code of codes) {
        if (code === 'url_redirects.allowed_external_hosts') out.set(code, { ok: true, value: 'partner.example' });
      }
      return out as never;
    },
  };
  const channels = async () => channelList;
  const validator = new RuleValidator({ channels, settings, registry, store: createRuleValidatorStore(() => db.em) });
  const rules = new RuleService({
    emFactory: () => db.em,
    commandBus: db.bus,
    validator,
    registry,
    channels,
    snapshots: async () => new Map(),
    defaultChannelId: async () => RETAIL,
  });
  const imports = new RuleImportService({
    emFactory: () => db.em,
    commandBus: db.bus,
    validator,
    registry,
    channels,
    graph: (drafts, em, removal, locked, classifyRegistry) => rules.checkGraph(drafts, em, removal, locked, classifyRegistry),
    ...(translate === undefined ? {} : { translate }),
  });
  return { db, imports, calls, validator };
}

/** The fixture's rows as the import centre hands them over: each cell read back with `readCsvCell`, empty cells left out. */
function fixtureRows(): UrlRedirectCsvRow[] {
  const records = rowsToRecords(parseCsv(readFileSync(new URL('migration-sample.csv', FIXTURE_DIR), 'utf8')));
  return records.map((record) => csvRow(record));
}

function csvRow(record: Record<string, string>): UrlRedirectCsvRow {
  const cells = Object.fromEntries(
    Object.entries(record)
      .map(([key, value]) => [key, readCsvCell(value.trim())] as const)
      .filter(([, value]) => value !== ''),
  );
  return urlRedirectCsvRowSchema.parse(cells);
}

const expectedReport = (): UrlRedirectImportReport =>
  (JSON.parse(readFileSync(new URL('migration-sample.expected.json', FIXTURE_DIR), 'utf8')) as { report: UrlRedirectImportReport }).report;

/** The report's rows as the fixture states them: no sentence, which is asserted on its own. */
function comparable(report: UrlRedirectImportReport) {
  const { created, updated, unchanged, deleted, skipped, refused } = report;
  return {
    created,
    updated,
    unchanged,
    deleted,
    skipped,
    refused,
    rows: report.rows.map(({ message: _message, warningMessages: _warningMessages, ...row }) => row),
  };
}

const asAdmin = <T>(adminUserId: string, fn: () => Promise<T>): Promise<T> =>
  withSystemScopeActingFor(adminUserId, 'url_redirects unit test: rule import', fn);

const run = (
  w: ReturnType<typeof world>,
  rows: readonly UrlRedirectCsvRow[],
  options: { dryRun: boolean; flattenChains?: boolean; language?: TranslationLanguage },
  admin = ADMIN_RESTRICTED,
) =>
  asAdmin(admin, () =>
    w.imports.importRules(rows, {
      dryRun: options.dryRun,
      flattenChains: options.flattenChains ?? false,
      fileName: 'migration-sample.csv',
      ...(options.language === undefined ? {} : { language: options.language }),
    }),
  );

const lineOf = (rows: readonly UrlRedirectCsvRow[], source: string, from = 0): number => rows.findIndex((row, i) => i >= from && row.source === source) + 1;

describe('importRules — dry run (213 T075)', () => {
  it('writes nothing and reports exactly the fixture\'s findings', async () => {
    const w = world();
    const before = JSON.parse(JSON.stringify(w.db.rules)) as unknown;
    const report = await run(w, fixtureRows(), { dryRun: true });
    expect(comparable(report)).toEqual(expectedReport());
    expect(report.importId).toBeUndefined();
    expect(JSON.parse(JSON.stringify(w.db.rules)) as unknown).toEqual(before);
    expect(w.db.imports).toHaveLength(0);
    expect(w.db.audits).toHaveLength(0);
    expect(w.db.events).toHaveLength(0);
  });

  it('refuses each regex-looking row with the sentence naming * and **, and leaves the other rows alone (ruling OQ-2)', async () => {
    const w = world();
    const rows = fixtureRows();
    const report = await run(w, rows, { dryRun: true });
    const regex = report.rows.filter((row) => row.code === 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED');
    expect(regex.map((row) => row.line)).toEqual([lineOf(rows, '^/shop/(.*)\\.html$'), lineOf(rows, '/cat/(\\d+)'), lineOf(rows, '/x/[0-9]+')]);
    for (const row of regex) {
      expect(row.message).toContain('*');
      expect(row.message).toContain('**');
    }
    // The rows around them are counted as the fixture says.
    expect(report.created).toBe(expectedReport().created);
  });

  it('refuses a hidden product\'s SKU exactly as an unknown one, and resolves it for an administrator who may see it (review 11)', async () => {
    const rows = fixtureRows();
    const restricted = await run(world(), rows, { dryRun: true });
    const unknown = restricted.rows.find((row) => row.line === lineOf(rows, '/sku/unknown'));
    const hidden = restricted.rows.find((row) => row.line === lineOf(rows, '/sku/hidden'));
    expect(hidden).toMatchObject({ outcome: 'refused', code: unknown?.code });
    expect(Object.keys(hidden?.details ?? {})).toEqual(Object.keys(unknown?.details ?? {}));
    expect(hidden?.message).toBe(unknown?.message);

    const w = world();
    const full = await run(w, rows, { dryRun: true }, ADMIN_FULL);
    expect(full.rows.find((row) => row.line === lineOf(rows, '/sku/hidden'))).toBeUndefined();
    expect(full.created).toBe(restricted.created + 1);
    // Every product key was asked of the source for the caller, never for someone else.
    expect(w.calls.resolveKeys.filter((call) => call.entityType === 'product').every((call) => call.viewer.adminUserId === ADMIN_FULL)).toBe(true);
  });

  it('hands a category value to its source as written: a bare Global key and a slug path (214 §7.5, §7.7)', async () => {
    const w = world();
    await run(w, fixtureRows(), { dryRun: true });
    const asked = w.calls.resolveKeys.filter((call) => call.entityType === 'category').flatMap((call) => call.keys);
    expect(asked).toEqual(expect.arrayContaining(['drills', 'tools/drills']));
  });

  it('with flattenChains points the chain\'s head at the final target and reports it', async () => {
    const w = world();
    const rows = fixtureRows();
    const report = await run(w, rows, { dryRun: true, flattenChains: true });
    const head = report.rows.find((row) => row.line === lineOf(rows, '/chain/a'));
    expect(head).toMatchObject({ outcome: 'created', warnings: ['CHAIN_FLATTENED'], details: { target: '/chain/c' } });
    expect(report.refused).toBe(expectedReport().refused - 1);
  });
});

describe('importRules — a removal that leaves a keep-the-rest rule into another redirect (213 T140)', () => {
  const [K, Y, C, D] = ['8401', '8402', '8403', '8404'].map((tail) => `21300000-0000-4000-8000-00000000${tail}`) as [string, string, string, string];
  // K keeps the rest of `/left/old` → `/left/mid`; C answers the bare `/left/old`, so nobody takes K → Y.
  const seed = () => [
    Object.assign(storedRule(K, { source: '/left/old', target: '/left/mid', matchType: 'prefix' }), { keepRemainder: true }),
    storedRule(Y, { source: '/left/mid', target: '/left/new' }),
    storedRule(C, { source: '/left/old', target: '/left/new' }),
    storedRule(D, { source: '/left/other', target: '/left/new' }),
  ];
  const CODE = 'KEEP_REMAINDER_CHAIN_LEFT';

  it('says it on the row that deletes the rule, naming the address left, and on no other; the row still applies', async () => {
    const rows = [csvRow({ channel: 'retail', source: '/left/other', action: 'delete' }), csvRow({ channel: 'retail', source: '/left/old', action: 'delete' })];
    const dry = await run(world({ rules: seed() }), rows, { dryRun: true, language: 'pl' });
    expect(dry).toMatchObject({ deleted: 2, refused: 0 });
    expect(dry.rows.find((row) => row.line === 1)?.warnings).toBeUndefined();
    expect(dry.rows.find((row) => row.line === 2)?.warningMessages).toEqual([
      { code: CODE, message: fill(BUNDLES['pl']?.[`warnings.${CODE}`] as string, { source: '/left/old' }) },
    ]);
    const w = world({ rules: seed() });
    expect(await run(w, rows, { dryRun: false })).toMatchObject({ deleted: 2, refused: 0 });
    expect(w.db.rules.map((rule) => rule.id).sort()).toEqual([K, Y].sort());
  });

  it('says it on a row that switches the rule off, and not when the rule left goes with it', async () => {
    const off = csvRow({ channel: 'retail', source: '/left/old', target: '/left/new', enabled: 'false' });
    const report = await run(world({ rules: seed() }), [off], { dryRun: true });
    expect(report.rows).toMatchObject([{ line: 1, outcome: 'updated', warnings: [CODE] }]);
    const both = [csvRow({ channel: 'retail', source: '/left/old', action: 'delete' }), csvRow({ channel: 'retail', source: '/left/old', match: 'prefix', action: 'delete' })];
    const together = await run(world({ rules: seed() }), both, { dryRun: true });
    expect(together).toMatchObject({ deleted: 2, refused: 0 });
    expect(together.rows.flatMap((row) => row.warnings ?? [])).toEqual([]);
  });
});

describe('importRules — apply (213 T075)', () => {
  it('writes one url_redirect.import entry with the import id and the counts, and the pre-state of what it changed', async () => {
    const w = world();
    const rows = fixtureRows();
    const report = await run(w, rows, { dryRun: false });
    const expected = expectedReport();
    expect(comparable(report)).toEqual(expected);
    expect(report.importId).toEqual(expect.any(String));

    expect(w.db.audits).toHaveLength(1);
    expect(w.db.audits[0]).toMatchObject({
      action: 'url_redirect.import',
      objectType: 'url_redirect_import',
      objectId: report.importId,
      stateBefore: null,
      stateAfter: {
        importId: report.importId,
        fileName: 'migration-sample.csv',
        created: expected.created,
        updated: expected.updated,
        deleted: expected.deleted,
        unchanged: expected.unchanged,
      },
    });
    expect(w.db.events).toHaveLength(1);

    expect(w.db.imports).toHaveLength(1);
    const stored = w.db.imports[0] as UrlRedirectImport;
    expect(stored).toMatchObject({
      id: report.importId,
      fileName: 'migration-sample.csv',
      createdCount: expected.created,
      updatedCount: expected.updated,
      deletedCount: expected.deleted,
      unchangedCount: expected.unchanged,
      revertedAt: null,
    });
    const records = (stored.preState as { records: Array<{ recordId: string; before: { row: Record<string, unknown> | null } }> }).records;
    const rowOf = (id: string) => records.find((record) => record.recordId === id)?.before.row;
    expect(rowOf(S_UPDATE)).toMatchObject({ id: S_UPDATE, targetPath: '/old-target', version: 1 });
    expect(rowOf(S_DELETE)).toMatchObject({ id: S_DELETE, targetPath: '/gone-target' });
    expect(rowOf(S_SAME)).toBeUndefined();
  });

  it('finds one rule in the two spellings of an accented source, in the file and in the store (issue #3147)', async () => {
    const w = world();
    const row = (source: string, target: string) => csvRow({ source, target_type: 'path', target });
    const first = await run(w, [row('/cafe\u0301', '/one')], { dryRun: false });
    expect(first).toMatchObject({ created: 1, refused: 0 });
    const again = await run(w, [row('/caf\u00e9', '/two')], { dryRun: false });
    expect(again).toMatchObject({ created: 0, updated: 1, refused: 0 });
    const twice = await run(w, [row('/ko\u0301', '/one'), row('/k\u00f3', '/two')], { dryRun: true });
    expect(twice).toMatchObject({ created: 1, refused: 1 });
    const removed = await run(w, [csvRow({ source: '/cafe%CC%81', action: 'delete' })], { dryRun: false });
    expect(removed).toMatchObject({ deleted: 1, refused: 0 });
  });

  it('upserts by natural key and deletes with action=delete', async () => {
    const w = world();
    const report = await run(w, fixtureRows(), { dryRun: false });
    const updated = w.db.rules.find((rule) => rule.id === S_UPDATE);
    expect(updated).toMatchObject({ targetPath: '/new-target', version: 2, importId: report.importId, origin: 'manual' });
    expect(w.db.rules.find((rule) => rule.id === S_SAME)).toMatchObject({ version: 1, importId: null });
    expect(w.db.rules.find((rule) => rule.id === S_DELETE)).toBeUndefined();
    // The rules whose removal exposed a loop are untouched.
    expect(w.db.rules.find((rule) => rule.id === C1)).toMatchObject({ enabled: true, version: 1 });
    expect(w.db.rules.find((rule) => rule.id === C2)).toMatchObject({ enabled: true, version: 1 });
    const created = w.db.rules.filter((rule) => rule.importId === report.importId && rule.origin === 'import');
    expect(created).toHaveLength(expectedReport().created);
  });

  it('stores 301 for a row without status (FR-004) and keeps a note that begins with =, +, - or @', async () => {
    const w = world();
    await run(w, fixtureRows(), { dryRun: false });
    const bySource = (source: string) => w.db.rules.find((rule) => rule.sourcePath === source);
    expect(bySource('/legacy/item-3.html')).toMatchObject({ statusCode: 301 });
    expect(bySource('/legacy/item-2.html')).toMatchObject({ statusCode: 308 });
    expect(bySource('/note/eq')?.note).toBe('=SUM(A1:A2)');
    expect(bySource('/note/plus')?.note).toBe('+48 campaign');
    expect(bySource('/note/minus')?.note).toBe('-old campaign');
    expect(bySource('/note/at')?.note).toBe('@spring');
    expect(bySource('/p/old-drill')).toMatchObject({ targetKind: 'entity', targetEntityType: 'product', targetEntityId: P_DRILL });
    expect(bySource('/cat/drills-old')).toMatchObject({ targetKind: 'entity', targetEntityType: 'category', targetEntityId: CAT_DRILLS });
    expect(bySource('/old-about')).toMatchObject({ targetKind: 'entity', targetEntityType: 'cms_page', targetEntityId: CMS_ABOUT });
    // Read-only, regex-looking and refused rows wrote nothing.
    expect(bySource('/p/old-saw')).toBeUndefined();
    expect(bySource('/loop/a')).toBeUndefined();
    expect(bySource('/dot/x')).toBeUndefined();
  });

  it('with flattenChains writes A → C and B → C (US2 scenario 2)', async () => {
    const w = world();
    await run(w, fixtureRows(), { dryRun: false, flattenChains: true });
    expect(w.db.rules.find((rule) => rule.sourcePath === '/chain/a')).toMatchObject({ targetPath: '/chain/c' });
    expect(w.db.rules.find((rule) => rule.sourcePath === '/chain/b')).toMatchObject({ targetPath: '/chain/c' });
  });

  it('an apply that changes nothing records no import', async () => {
    const w = world({ rules: [storedRule(S_SAME, { source: '/existing/same', target: '/same-target' })] });
    const report = await run(w, [csvRow({ source: '/existing/same', channel: 'retail', target_type: 'path', target: '/same-target' })], { dryRun: false });
    expect(report).toMatchObject({ unchanged: 1, created: 0 });
    expect(report.importId).toBeUndefined();
    expect(w.db.audits).toHaveLength(0);
    expect(w.db.imports).toHaveLength(0);
  });
});

describe('exportRows → importRules (213 T075, US2 scenario 9)', () => {
  it('re-imports what it exported as unchanged, notes beginning with =, +, - or @ included', async () => {
    const w = world();
    await run(w, fixtureRows(), { dryRun: false });
    const exported: UrlRedirectCsvRow[] = [];
    let cursor: string | null = null;
    do {
      const page = await asAdmin(ADMIN_FULL, () => w.imports.exportRows({}, cursor, 250));
      exported.push(...page.rows);
      cursor = page.next;
    } while (cursor !== null);
    expect(exported.length).toBe(w.db.rules.length);
    expect(exported.find((row) => row.source === '/note/minus')?.note).toBe('-old campaign');
    expect(exported.find((row) => row.source === '/p/old-drill')).toMatchObject({ target_type: 'product', target: P_DRILL });
    const again = await run(w, exported, { dryRun: true }, ADMIN_FULL);
    expect(again).toMatchObject({ created: 0, updated: 0, deleted: 0, refused: 0, unchanged: exported.length });
  });

  it('omits and counts the rules whose entity target the exporting administrator may not see (review 11)', async () => {
    const w = world();
    await run(w, [csvRow({ source: '/sku/hidden', channel: 'retail', target_type: 'product', target: 'HIDDEN-1' })], { dryRun: false }, ADMIN_FULL);
    const full = await asAdmin(ADMIN_FULL, () => w.imports.exportRows({}, null, 1000));
    expect(full.rows.some((row) => row.target === P_HIDDEN)).toBe(true);
    expect(full.omittedNotVisible).toBe(0);
    const restricted = await asAdmin(ADMIN_RESTRICTED, () => w.imports.exportRows({}, null, 1000));
    expect(restricted.rows.some((row) => row.target === P_HIDDEN)).toBe(false);
    expect(restricted.omittedNotVisible).toBe(1);
  });
});

/**
 * Issue #3129 — a list from another shop has no `target_type`. A path and a full URL say what they
 * are; anything else is refused by a sentence that names the column and its values. The type read
 * from the target meets the checks an explicit one meets, so the two answer alike.
 */
describe('importRules — a row without target_type (issue #3129)', () => {
  const answer = async (row: Record<string, string>) => {
    const w = world({ rules: [] }, bundleTranslate());
    const report = await run(w, [csvRow({ source: '/moved', ...row })], { dryRun: false });
    const stored = await asAdmin(ADMIN_FULL, () => w.imports.exportRows({}, null, 10));
    const { outcome, code, details, message, warnings } = report.rows[0] ?? {};
    return {
      counts: { created: report.created, refused: report.refused },
      row: { outcome, code, details, message, warnings },
      stored: stored.rows.filter((r) => r.source === '/moved').map((r) => [r.target_type, r.target]),
    };
  };

  it.each([
    ['a path', '/new', 'path', 'created'],
    ['a path with a dot segment', '/a/../b', 'path', 'refused'],
    ['a protocol-relative address', '//example.com/x', 'path', 'refused'],
    ['a full URL', 'https://partner.example/x', 'url', 'created'],
    ['a full URL on a foreign host', 'https://foreign.example.net/x', 'url', 'refused'],
    ['an http URL', 'http://foreign.example.net/x', 'url', 'refused'],
    ['a URL in capitals', 'HTTPS://foreign.example.net/x', 'url', 'refused'],
  ])('answers %s as the same row with its type', async (_form, target, targetType, outcome) => {
    const inferred = await answer({ target });
    expect(inferred).toEqual(await answer({ target, target_type: targetType }));
    expect(inferred.counts).toEqual(outcome === 'created' ? { created: 1, refused: 0 } : { created: 0, refused: 1 });
    expect(inferred.stored).toEqual(outcome === 'created' ? [[targetType, target]] : []);
  });

  it('refuses any other target, naming the column and the values it takes, in the request\'s language', async () => {
    for (const language of ['en', 'pl'] as const) {
      const report = await run(world({ rules: [] }, bundleTranslate()), [csvRow({ source: '/a', target: 'DRILL-1' }), csvRow({ source: '/b', target: '/new' })], {
        dryRun: true,
        language,
      });
      expect(report).toMatchObject({ created: 1, refused: 1 });
      const row = report.rows.find((r) => r.line === 1);
      expect(row).toMatchObject({ outcome: 'refused', code: 'TARGET_TYPE_REQUIRED', details: { column: 'target_type', target: 'DRILL-1' } });
      expect(row?.message).toContain('target_type');
      for (const type of ['path', 'url', 'product', 'category', 'cms_page']) expect(row?.message, type).toContain(type);
      expect(row?.message).not.toMatch(/\{\w+\}/);
    }
  });

  it('lets an explicit type win over the look of the target', async () => {
    const explicit = await answer({ target: '/new', target_type: 'product' });
    expect(explicit.row).toMatchObject({ outcome: 'refused', code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND', details: { entityType: 'product' } });
  });

  it('asks nothing of a 410 row or a delete row', async () => {
    const w = world({ rules: [] }, bundleTranslate());
    const report = await run(w, [csvRow({ source: '/retired', status: '410' }), csvRow({ source: '/never', action: 'delete', target: 'DRILL-1' })], { dryRun: true });
    expect(report.created).toBe(1);
    expect(report.rows.find((r) => r.line === 2)?.code).toBe('URL_REDIRECT_RULE_NOT_FOUND');
  });
});

/**
 * `specs/213-url-redirects/` T081a (FR-029; `specs/conventions/module-i18n.md`, case 1) — each
 * refused row and each warning carries its code and a sentence in the language of the request,
 * read from this module's own bundle (`issues.test.ts` covers the keys a refusal is read from).
 * English when
 * no language is given; the English of `issues.ts` when the bundle has no sentence. The codes do
 * not change with the language: integrators branch on them, not on the text.
 */
describe('importRules — sentences in the request\'s language (213 T081a)', () => {
  const pick = (report: UrlRedirectImportReport, line: number) => report.rows.find((row) => row.line === line);

  it('words every refusal and every warning from the Polish bundle when asked for Polish', async () => {
    const asked: string[] = [];
    const report = await run(world(undefined, bundleTranslate(asked)), fixtureRows(), { dryRun: true, language: 'pl' });
    const pl = BUNDLES['pl'] as Record<string, string>;
    expect(pick(report, 1)?.message).toBe(fill(pl['errors.URL_REDIRECT_LOOP'] as string, { sourceList: '/loop/a, /loop/b' }));
    expect(pick(report, 15)?.message).toBe(pl['import.refusal.DUPLICATE_IN_FILE']);
    expect(pick(report, 17)?.message).toBe(pl['errors.URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED']);
    expect(pick(report, 36)?.message).toBe(pl['import.refusal.UNKNOWN_SALES_CHANNEL']);
    expect(pick(report, 8)?.warningMessages).toEqual([{ code: 'URL_REDIRECT_SHADOWS_LIVE_PAGE', message: pl['warnings.URL_REDIRECT_SHADOWS_LIVE_PAGE'] }]);
    expect(pick(report, 9)?.warningMessages).toEqual([{ code: 'SHADOWED_BY_LIVE_PAGE', message: pl['warnings.SHADOWED_BY_LIVE_PAGE'] }]);
    expect(pick(report, 5)?.message).toBe(pl['errors.URL_REDIRECT_TARGET_OFFSITE']);
    expect(pick(report, 32)?.message).toBe(pl['errors.URL_REDIRECT_RULE_NOT_FOUND']);
    expect(new Set(asked)).toEqual(new Set(['pl']));
  });

  it('refuses a row for the checkout by its line, in each language', async () => {
    const rows = ['/kept', '/Checkout/step'].map((source) => csvRow({ source, target_type: 'path', target: '/new' }));
    for (const language of ['en', 'pl'] as const) {
      const report = await run(world(undefined, bundleTranslate([])), rows, { dryRun: true, language });
      expect(report.created).toBe(1);
      const sentence = (BUNDLES[language] as Record<string, string>)['errors.URL_REDIRECT_SOURCE_PROTECTED'] as string;
      // The undo report shows this sentence with no details to fill a placeholder from.
      expect(sentence).not.toContain('{');
      expect(pick(report, 2)).toMatchObject({ code: 'URL_REDIRECT_SOURCE_PROTECTED', message: sentence });
    }
  });

  it('keeps the codes and the warnings as they are, whatever the language', async () => {
    const polish = await run(world(), fixtureRows(), { dryRun: true, language: 'pl' });
    const english = await run(world(), fixtureRows(), { dryRun: true });
    expect(comparable(polish)).toEqual(expectedReport());
    expect(comparable(english)).toEqual(expectedReport());
    expect(polish.rows.map((row) => row.warningMessages?.map((w) => w.code))).toEqual(polish.rows.map((row) => row.warnings));
  });

  it('answers in English when no language is given', async () => {
    const asked: string[] = [];
    const report = await run(world(undefined, bundleTranslate(asked)), fixtureRows(), { dryRun: true });
    const en = BUNDLES['en'] as Record<string, string>;
    expect(pick(report, 17)?.message).toBe(en['errors.URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED']);
    expect(pick(report, 15)?.message).toBe(en['import.refusal.DUPLICATE_IN_FILE']);
    expect(pick(report, 8)?.warningMessages).toEqual([{ code: 'URL_REDIRECT_SHADOWS_LIVE_PAGE', message: en['warnings.URL_REDIRECT_SHADOWS_LIVE_PAGE'] }]);
    expect(new Set(asked)).toEqual(new Set(['en']));
  });

  it('fills a warning\'s sentence from its details: a lazy rule behind the language redirect (T153)', async () => {
    const closed = '21300000-0000-4000-8000-0000000074c9';
    const channels: RuleImportChannel[] = [
      ...CHANNELS,
      { id: closed, code: 'members', active: true, anonymousAccess: false, defaultLanguage: 'en', prefixDefaultLanguage: true, languages: ['en', 'de'] },
    ];
    const report = await run(world({ rules: [] }, bundleTranslate(), channels), [csvRow({ source: '/members-old', channel: 'members', target_type: 'path', target: '/members-new' })], {
      dryRun: true,
      language: 'pl',
    });
    const pl = BUNDLES['pl'] as Record<string, string>;
    expect(pick(report, 1)?.warningMessages).toEqual([
      {
        code: 'LAZY_RULE_BEHIND_LANGUAGE_REDIRECT',
        message: fill(pl['warnings.LAZY_RULE_BEHIND_LANGUAGE_REDIRECT'] as string, { prefixedSource: '/en/members-old', languageCode: 'en' }),
      },
    ]);
    expect(pick(report, 1)?.warningMessages?.[0]?.message).not.toMatch(/\{\w+\}/);
  });

  it('warns for a language rule whose target repeats the prefix, naming the path to write (issue #3263)', async () => {
    const shop = '21300000-0000-4000-8000-0000000074ca';
    const channels: RuleImportChannel[] = [
      ...CHANNELS,
      { id: shop, code: 'shop', active: true, anonymousAccess: true, defaultLanguage: 'pl', prefixDefaultLanguage: true, languages: ['pl', 'en'] },
    ];
    const row = csvRow({ source: '/old-tools', channel: 'shop', language: 'en', target_type: 'path', target: '/en/c/tools' });
    const report = await run(world({ rules: [] }, bundleTranslate(), channels), [row], { dryRun: true, language: 'pl' });
    const message = pick(report, 1)?.warningMessages?.find((w) => w.code === 'TARGET_REPEATS_LANGUAGE_PREFIX')?.message;
    expect(message).toContain('/c/tools');
    expect(message).not.toMatch(/\{\w+\}/);
  });

  it('falls back to the English of issues.ts when the bundle has no sentence', async () => {
    const report = await run(world(undefined, async () => null), fixtureRows(), { dryRun: true, language: 'pl' });
    expect(pick(report, 17)?.message).toContain('Regular expressions are not supported.');
    expect(pick(report, 15)?.message).toBe('Another row of the file has the same old address; only the first one is used.');
    expect(pick(report, 8)?.warningMessages?.[0]?.code).toBe('URL_REDIRECT_SHADOWS_LIVE_PAGE');
    expect(pick(report, 8)?.warningMessages?.[0]?.message).toEqual(expect.any(String));
  });
});
