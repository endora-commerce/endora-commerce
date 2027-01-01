import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BulkImportReport, ProductImportCell, ProductImportRow, ProductScopedValuesHookData, ScopeRef } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216, PR-1 step A (T022, T023; FR-003 – FR-007, FR-061; `contracts/products-csv-seo.md` §2,
 * §2a, §5) — a products row's SEO cells, written by `catalog`'s products import with `writeSeo`, on
 * Postgres and the real `seo` write port:
 *
 * - SEO and catalog cells of one row are one `product.scoped_values.import` Command: one audit entry
 *   naming `seo:<field>@<scope>` before and after, `changedFields` ⊇ `name`, `seo`, `seo:<field>`
 *   (OQ-7 ruled B), one `product.updated.v1` naming them, and the Command's hook data carrying the
 *   SEO cells as the save's does;
 * - `NULL` stores `''`, `INHERIT` removes; each bad cell is refused on its own with the check's code
 *   (`unsafe_url`, `too_long`) and the row's other cells apply;
 * - an SEO-only row equal to what is stored writes, audits, announces and bumps nothing (FR-006);
 * - the dry run reports the same and writes nothing;
 * - with `seo` off, the SEO cells are `not_supported` and the rest applies.
 *
 * `writeSeo` is not on `CatalogBulkImportPort` in step A (no adapter passes it); the test calls the
 * composed service with it, which is what the products adapter does from PR-1 step B.
 */
describe('216 step A — SEO cells in the products import (T022)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  const products: string[] = [];
  const events: Array<{ productId: string; changedFields: string[] }> = [];
  const commands: Array<{ command: Command<unknown>; result: unknown }> = [];

  type Importer = (rows: readonly ProductImportRow[], options: { dryRun?: boolean; writeSeo?: boolean }) => Promise<BulkImportReport>;
  const importProducts: Importer = (rows, options) =>
    withSystemScope('216 products import seo test', () => {
      const service = (h.container.cradle as unknown as { catalogBulkImportPort: { importProducts: Importer } }).catalogBulkImportPort;
      return service.importProducts(rows, options);
    });
  const product = async () => {
    const id = await fx.product({ channels: [channel] });
    products.push(id);
    return id;
  };
  const skuOf = async (id: string) => (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [id]))[0]!.sku;
  const audits = (id: string) =>
    fx.sql<{ before_state: Record<string, unknown>; after_state: Record<string, unknown> }>(
      `select state_before as before_state, state_after as after_state from audit_log_entries where action = 'product.scoped_values.import' and object_id = ? order by id`,
      [id],
    );
  const seoRows = (id: string) =>
    fx.sql<{ sales_channel_id: string | null; locale: string | null; title: string | null; description: string | null; og_image_url: string | null }>(
      `select sales_channel_id::text, locale, title, description, og_image_url from seo_meta_overrides where entity_type = 'product' and entity_id = ? order by sales_channel_id nulls first, locale nulls first`,
      [id],
    );
  const set = (field: ProductImportCell['field'], scope: ScopeRef, value: string, column: string): ProductImportCell => ({ scope, field, op: { op: 'set', value }, column });
  const G: ScopeRef = { level: 'global' };
  const C = (): ScopeRef => ({ level: 'channel', channelId: channel });
  const CL = (): ScopeRef => ({ level: 'channel_language', channelId: channel, languageCode: 'pl-PL' });

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    h.eventBus.on('product.updated.v1' as never, (payload: unknown) => {
      events.push(payload as { productId: string; changedFields: string[] });
    });
    // What a registered command hook is handed: the Command's hook data, read off the real bus.
    const bus = (h.container.cradle as unknown as { commandBus: CommandBus }).commandBus;
    const run = bus.run.bind(bus);
    bus.run = (async <T>(command: Command<T>): Promise<T> => {
      const result = await run(command);
      if (command.action === 'product.scoped_values.import') commands.push({ command: command as Command<unknown>, result });
      return result;
    }) as CommandBus['run'];
  });

  beforeEach(() => {
    events.length = 0;
    commands.length = 0;
  });

  afterAll(async () => {
    if (h) {
      for (const id of products) await fx.sql(`delete from seo_meta_overrides where entity_id = ?`, [id]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('one row of SEO and name cells at three scopes is one audited Command naming seo and seo:<field>', async () => {
    const id = await product();
    const report = await importProducts(
      [
        {
          sku: await skuOf(id),
          cells: [
            set('seo:title', G, 'Wiertarka G', 'seo:title'),
            set('seo:description', C(), 'Opis kanału', 'seo:description@web'),
            set('seo:title', CL(), 'Wiertarka PL', 'seo:title@web/pl-PL'),
            set('name', CL(), 'Wiertarka', 'name@web/pl-PL'),
          ],
        },
      ],
      { writeSeo: true },
    );
    expect(report).toEqual({ imported: 1, errors: [] });
    expect(await seoRows(id)).toEqual([
      { sales_channel_id: null, locale: null, title: 'Wiertarka G', description: null, og_image_url: null },
      { sales_channel_id: channel, locale: null, title: null, description: 'Opis kanału', og_image_url: null },
      { sales_channel_id: channel, locale: 'pl-PL', title: 'Wiertarka PL', description: null, og_image_url: null },
    ]);
    const entries = await audits(id);
    expect(entries).toHaveLength(1);
    const CLKEY = `CL:${channel}/pl-PL`;
    expect(entries[0]!.before_state).toMatchObject({
      source: 'import_export',
      cells: { 'seo:title@G': { inherited: true }, [`seo:title@${CLKEY}`]: { inherited: true }, [`seo:description@C:${channel}`]: { inherited: true } },
    });
    expect(entries[0]!.after_state).toMatchObject({
      cells: { 'seo:title@G': 'Wiertarka G', [`seo:title@${CLKEY}`]: 'Wiertarka PL', [`name@${CLKEY}`]: 'Wiertarka' },
    });
    const changedFields = entries[0]!.after_state['changedFields'] as string[];
    expect(changedFields).toEqual(expect.arrayContaining(['name', 'seo', 'seo:title', 'seo:description']));
    expect(events.filter((event) => event.productId === id)).toEqual([expect.objectContaining({ changedFields })]);

    // FR-005 — the hook data a field rule or command hook is handed carries the SEO cells per scope.
    const [ran] = commands;
    const data = ran!.command.hookData!(ran!.result as never) as ProductScopedValuesHookData;
    expect(data.scopes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ scope: G, after: { 'seo:title': 'Wiertarka G' }, changedFields: ['seo', 'seo:title'] }),
        expect.objectContaining({
          scope: CL(),
          after: { name: 'Wiertarka', 'seo:title': 'Wiertarka PL' },
          changedFields: expect.arrayContaining(['name', 'seo', 'seo:title']),
        }),
      ]),
    );
  });

  it('NULL stores the deliberately empty value; INHERIT removes the own value (the row goes when it holds nothing)', async () => {
    const id = await product();
    await fx.sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, sales_channel_id, locale, title, created_at, updated_at) values (?, 'product', ?, ?, 'pl-PL', 'Stary', now(), now())`,
      [randomUUID(), id, channel],
    );
    const report = await importProducts(
      [
        {
          sku: await skuOf(id),
          cells: [
            { scope: G, field: 'seo:description', op: { op: 'empty' }, column: 'seo:description' },
            { scope: CL(), field: 'seo:title', op: { op: 'inherit' }, column: 'seo:title@web/pl-PL' },
          ],
        },
      ],
      { writeSeo: true },
    );
    expect(report).toEqual({ imported: 1, errors: [] });
    expect(await seoRows(id)).toEqual([{ sales_channel_id: null, locale: null, title: null, description: '', og_image_url: null }]);
  });

  it('a bad cell is refused on its own with the check’s code; the row’s other SEO and name cells apply (dry run alike)', async () => {
    const id = await product();
    const row = async (): Promise<ProductImportRow> => ({
      sku: await skuOf(id),
      cells: [
        set('seo:title', G, 'T'.repeat(161), 'seo:title'),
        set('seo:description', G, 'Dobry opis', 'seo:description'),
        set('seo:ogImageUrl', C(), 'javascript:alert(1)', 'seo:ogImageUrl@web'),
        set('name', CL(), 'Wiertarka', 'name@web/pl-PL'),
      ],
    });
    const expected = {
      imported: 1,
      errors: [],
      fieldErrors: [
        { index: 0, column: 'seo:title', code: 'too_long' },
        { index: 0, column: 'seo:ogImageUrl@web', code: 'unsafe_url' },
      ],
    };
    const dry = await importProducts([await row()], { dryRun: true, writeSeo: true });
    expect(dry).toEqual(expected);
    expect(await seoRows(id)).toEqual([]);
    expect(await audits(id)).toEqual([]);

    expect(await importProducts([await row()], { writeSeo: true })).toEqual(expected);
    expect(await seoRows(id)).toEqual([{ sales_channel_id: null, locale: null, title: null, description: 'Dobry opis', og_image_url: null }]);
    expect((await fx.read(id, { channelId: channel, languageCode: 'pl-PL' })).fields.name.value).toBe('Wiertarka');
    expect(await audits(id)).toHaveLength(1);
  });

  it('an SEO-only row equal to what is stored writes, audits, announces and bumps nothing (FR-006)', async () => {
    const id = await product();
    const row = async (): Promise<ProductImportRow> => ({ sku: await skuOf(id), cells: [set('seo:title', C(), 'Tytuł', 'seo:title@web')] });
    await importProducts([await row()], { writeSeo: true });
    const version = (await fx.read(id)).version;
    events.length = 0;

    expect(await importProducts([await row()], { writeSeo: true })).toEqual({ imported: 1, errors: [] });
    expect(await audits(id)).toHaveLength(1);
    expect(events.filter((event) => event.productId === id)).toEqual([]);
    expect((await fx.read(id)).version).toBe(version);
  });

  it('writes the robots directive and the canonical page, and an unchanged row writes nothing (spec 220)', async () => {
    const id = await product();
    const target = await product();
    const directives = () =>
      fx.sql(`select sales_channel_id::text as channel, title, robots, canonical_kind, canonical_entity_id::text as target from seo_meta_overrides where entity_id = ? order by sales_channel_id nulls first`, [id]);
    const row = async (robots: string): Promise<ProductImportRow> => ({
      sku: await skuOf(id),
      cells: [
        set('seo:robots', G, robots, 'seo:robots'),
        set('seo:canonical', C(), `product:${target.toUpperCase()}`, 'seo:canonical@web'),
      ],
    });
    expect(await importProducts([await row('noindex, follow')], { writeSeo: true })).toEqual({ imported: 1, errors: [] });
    const stored = [
      { channel: null, title: null, robots: 'NOINDEX, FOLLOW', canonical_kind: null, target: null },
      { channel, title: null, robots: null, canonical_kind: 'entity', target },
    ];
    expect(await directives()).toEqual(stored);
    const entries = await audits(id);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.after_state).toMatchObject({
      cells: { 'seo:robots@G': 'NOINDEX, FOLLOW', [`seo:canonical@C:${channel}`]: `product:${target}` },
      changedFields: ['seo', 'seo:robots', 'seo:canonical'],
    });

    expect(await importProducts([await row('NOINDEX, FOLLOW')], { writeSeo: true })).toEqual({ imported: 1, errors: [] });
    expect(await audits(id)).toHaveLength(1);

    // Removing one directive keeps the row that holds the other; at Global only a neutral value resets.
    const inherit = async (scope: ScopeRef, field: 'seo:robots' | 'seo:canonical', column: string) =>
      importProducts([{ sku: await skuOf(id), cells: [{ scope, field, op: { op: 'inherit' }, column }] }], { writeSeo: true });
    expect(await inherit(C(), 'seo:canonical', 'seo:canonical@web')).toEqual({ imported: 1, errors: [] });
    expect(await directives()).toEqual([stored[0]]);
    expect((await inherit(G, 'seo:robots', 'seo:robots')).fieldErrors).toEqual([{ index: 0, column: 'seo:robots', code: 'inherit_at_global' }]);
  });

  it('refuses each bad directive cell on its own, dry run alike, also while cms is off (spec 220)', async () => {
    const id = await product();
    const sku = await skuOf(id);
    const missing = randomUUID();
    const row: ProductImportRow = {
      sku,
      cells: [
        set('seo:robots', G, 'noindex', 'seo:robots'),
        set('seo:canonical', G, `product:${id}`, 'seo:canonical'),
        set('seo:canonical', C(), `cms_page:${missing}`, 'seo:canonical@web'),
        { scope: CL(), field: 'seo:canonical', op: { op: 'empty' }, column: 'seo:canonical@web/pl-PL' },
        set('seo:title', G, 'Wiertarka', 'seo:title'),
      ],
    };
    const expected = {
      imported: 1,
      errors: [],
      fieldErrors: [
        { index: 0, column: 'seo:robots', code: 'invalid_robots' },
        { index: 0, column: 'seo:canonical', code: 'canonical_target_self' },
        { index: 0, column: 'seo:canonical@web', code: 'canonical_target_missing' },
        { index: 0, column: 'seo:canonical@web/pl-PL', code: 'not_emptyable' },
      ],
    };
    expect(await importProducts([row], { dryRun: true, writeSeo: true })).toEqual(expected);
    expect(await seoRows(id)).toEqual([]);
    expect(await withModuleOff('cms', 'deactivated', () => importProducts([row], { writeSeo: true }))).toEqual(expected);
    expect((await seoRows(id)).map((stored) => stored.title)).toEqual(['Wiertarka']);
  });

  it('without writeSeo every SEO cell is not_supported and the rest applies — what every caller of the port gets in step A', async () => {
    const id = await product();
    const report = await importProducts([{ sku: await skuOf(id), cells: [set('seo:title', G, 'T', 'seo:title'), set('name', CL(), 'Młot', 'name@web/pl-PL')] }], {});
    expect(report).toEqual({ imported: 1, errors: [], fieldErrors: [{ index: 0, column: 'seo:title', code: 'not_supported' }] });
    expect(await seoRows(id)).toEqual([]);
  });

  it('with seo off the SEO cells are not_supported and the rest applies', async () => {
    const id = await product();
    const sku = await skuOf(id);
    const report = await withModuleOff('seo', 'deactivated', () =>
      importProducts([{ sku, cells: [set('seo:title', G, 'T', 'seo:title'), set('name', CL(), 'Młot', 'name@web/pl-PL')] }], { writeSeo: true }),
    );
    expect(report).toEqual({ imported: 1, errors: [], fieldErrors: [{ index: 0, column: 'seo:title', code: 'not_supported' }] });
    expect(await seoRows(id)).toEqual([]);
    expect((await fx.read(id, { channelId: channel, languageCode: 'pl-PL' })).fields.name.value).toBe('Młot');
  });
});
