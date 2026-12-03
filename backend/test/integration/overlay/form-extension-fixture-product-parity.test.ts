import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  BulkImportReport,
  CatalogBulkImportPort,
  CatalogProductCommandPort,
  ProductImportCell,
  ScopeRef,
} from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';

import { FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX } from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import {
  ADMIN,
  FIXTURE,
  bootOnDeploymentDatabase,
  effectiveForm,
  effectiveForms,
  refusalOf,
  setActive,
  type FixtureServer,
} from './form-extension-fixture-harness.js';

/**
 * `specs/193-admin-form-extensions/` T072, SC-002 — the product half of the
 * 4-path parity (the organization half is `form-extension-fixture-parity.test.ts`).
 * `form_extension_fixture` caps `product.name` at the ERP's
 * {@link FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX} characters, and the same long
 * name is refused `422 FIELD_RULE_VIOLATION`, `name` / `too_long`, with nothing
 * written and no audit entry, on
 *
 *  - **`product.update`, at Global**, and
 *  - **`product.scoped_values.save`, at Channel × language**,
 *
 * through each path that writes a product name. Each path is the one the
 * product actually has, which is not the organization's set:
 *
 *  1. **the form** — the product editor runs no client check of a deployment
 *     rule: its one Save sends the staged cells as `PUT …/scoped-values` at the
 *     scope shown, under the version it read (`catalog`'s `ProductEditor.tsx`
 *     `hostPart`, the body its `stagedToChanges` and `scopeToRequest` build for
 *     a staged name), so its refusal is the server's. Its
 *     `PATCH …/products/:id` carries slot values only, never a name, so **the
 *     form writes no name through `product.update`**: an operator renaming at
 *     Global is a scoped save at Global, held here. The body is written out
 *     rather than imported, so this host test names no module's internals;
 *  2. **the admin API** — `PATCH …/products/:id` (`product.update`) and
 *     `PUT …/scoped-values` (`product.scoped_values.save`);
 *  3. **an import row** — `catalogBulkImportPort.importProducts` under the
 *     system actor. **No import runs either action**: each row runs
 *     `product.scoped_values.import`, the registered writer of the same field at
 *     the same scope. The refusal reaches the report as a row error carrying
 *     `code` and the rule's `details[]`, each with the CSV `column` its cell
 *     came from (D-300.93); it is no field error, since nothing of the row applied;
 *  4. **a port call** — `catalogProductCommandPort.update` runs `product.update`.
 *     **No port method runs the scoped save** (the port's own doc: the editor's
 *     save of one scope is not offered); `applyScopedValues` runs
 *     `product.scoped_values.import` at the scope its cells name.
 */

const CAP = FORM_EXTENSION_FIXTURE_PRODUCT_NAME_MAX;
/** Over the fixture's cap, under core's own `PRODUCT_NAME_MAX`, so only the rule refuses it. */
const LONG_NAME = `Wiertarka udarowa ${'Ż'.repeat(CAP)}`;
const FITS = 'N'.repeat(CAP);
const SOURCE = 'erp.product-master';
const PRODUCTS = '/api/v1/admin/catalog/products';
const LANGUAGE = 'pl-PL';
const expected = [{ path: 'name', code: 'too_long' }];

let server: FixtureServer;
let h: BackendServerHandle;
let fx: ScopedValuesFixture;
let port: CatalogProductCommandPort;
let imports: CatalogBulkImportPort;
let channel: string;
const admin: TenantContext = { mode: 'all', actor: { kind: 'admin', id: TEST_ADMIN_ID } };
const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => runWithTenantContext(admin, fn);
const asImport = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('test: ERP product-master import row', fn);

const GLOBAL: ScopeRef = { level: 'global' };
const atLocale = (): ScopeRef => ({ level: 'channel_language', channelId: channel, languageCode: LANGUAGE });

interface Detail {
  readonly path: string;
  readonly code: string;
}
const codesOf = (details: unknown): Detail[] =>
  (Array.isArray(details) ? (details as Detail[]) : []).map(({ path, code }) => ({ path, code }));

const entryCount = (objectId: string) => h.em().fork().count(AuditLogEntry, { objectId });
const skuOf = async (id: string) => (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [id]))[0]!.sku;

/** The name the scope shows, and the editor version: what a refused write must leave as it was. */
async function stateAt(id: string, scope: ScopeRef): Promise<{ name: unknown; version: string; entries: number }> {
  const data = await fx.read(id, scopeToRequest(scope));
  return { name: data.fields.name.value, version: data.version, entries: await entryCount(id) };
}

/** The request form of a scope, as the editor's `scopeToRequest` writes it. */
function scopeToRequest(scope: ScopeRef): { channelId?: string; languageCode?: string } {
  if (scope.level === 'global') return {};
  if (scope.level === 'channel') return { channelId: scope.channelId };
  return { channelId: scope.channelId, languageCode: scope.languageCode };
}

/**
 * The editor's Save of a staged name at `scope`: the scope it shows, the
 * version it read with that scope's channel, and the `changes` its
 * `stagedToChanges` builds for one staged `name` cell (`{ name: <value> }`).
 */
async function editorSave(id: string, scope: ScopeRef, name: string) {
  const request = scopeToRequest(scope);
  const { version } = await fx.read(id, request);
  return h.app.inject({
    method: 'PUT',
    url: `${PRODUCTS}/${id}/scoped-values`,
    cookies: ADMIN,
    payload: { scope: request, version, changes: { name } },
  });
}

/** One products-file row writing a name at `scope`. */
async function importName(id: string, scope: ScopeRef, name: string): Promise<BulkImportReport> {
  const cell: ProductImportCell = { scope, field: 'name', op: { op: 'set', value: name }, column: 'name' };
  return asImport(async () => imports.importProducts([{ sku: await skuOf(id), cells: [cell] }]));
}

/**
 * The import report of a row the rule refused: a row error carrying the code and the same
 * `details[]` as the other three paths, the cell's column beside it (D-300.93); nothing imported,
 * and no field error, since the rule discarded the whole row.
 */
function expectRowRefused(report: BulkImportReport): void {
  expect(report.imported).toBe(0);
  expect(report.errors).toHaveLength(1);
  const [error] = report.errors;
  expect(error!.reason).toMatch(/^FIELD_RULE_VIOLATION: /u);
  expect(error!.code).toBe('FIELD_RULE_VIOLATION');
  expect(codesOf(error!.details)).toEqual(expected);
  expect(error!.details).toEqual([expect.objectContaining({ column: 'name', params: { limit: CAP } })]);
  expect(report.fieldErrors).toBeUndefined();
}

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  fx = scopedValuesFixture(() => h);
  port = h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort');
  imports = h.container.resolve<CatalogBulkImportPort>('catalogBulkImportPort');
  channel = await fx.channel([LANGUAGE, 'en-US']);
  await setActive(h, FIXTURE, true);
}, 180_000);

afterAll(async () => {
  await server?.close();
});

describe('form_extension_fixture — 4-path parity on product (193 T072, SC-002) [integration]', () => {
  it(`serves the tightening on product.edit: name maxLength ${CAP}`, async () => {
    const field = effectiveForm(await effectiveForms(h), 'product.edit').fields.find((candidate) => candidate.key === 'name');
    expect(field?.validation).toMatchObject({ maxLength: CAP });
    expect(field?.overriddenBy).toContainEqual(expect.objectContaining({ module: FIXTURE, origin: 'deployment', kinds: ['validation'] }));
  });

  describe('product.update, at Global', () => {
    it('1. the form: the editor’s Global rename is refused, writing nothing (it sends no name on product.update)', async () => {
      const id = await fx.product({ channels: [channel], name: 'Parity form target' });
      const before = await stateAt(id, GLOBAL);
      const res = await editorSave(id, GLOBAL, LONG_NAME);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
      expect(codesOf(res.json().error.details)).toEqual(expected);
      expect(await stateAt(id, GLOBAL)).toEqual(before);
    });

    it('2. the admin API refuses the PATCH, writing nothing', async () => {
      const id = await fx.product({ channels: [channel], name: 'Parity API target' });
      const before = await stateAt(id, GLOBAL);
      const res = await h.app.inject({ method: 'PATCH', url: `${PRODUCTS}/${id}`, cookies: ADMIN, payload: { name: LONG_NAME } });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
      expect(codesOf(res.json().error.details)).toEqual(expected);
      expect(await stateAt(id, GLOBAL)).toEqual(before);
    });

    it('3. an import row naming the Global name is refused, writing nothing (product.scoped_values.import)', async () => {
      const id = await fx.product({ channels: [channel], name: 'Parity import target' });
      const before = await stateAt(id, GLOBAL);
      expectRowRefused(await importName(id, GLOBAL, LONG_NAME));
      expect(await stateAt(id, GLOBAL)).toEqual(before);
    });

    it('4. a port call is refused, writing nothing', async () => {
      const id = await fx.product({ channels: [channel], name: 'Parity port target' });
      const before = await stateAt(id, GLOBAL);
      const refused = await refusalOf(asAdmin(() => port.update(id, { name: LONG_NAME })));
      expect(refused).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
      expect(codesOf(refused.details)).toEqual(expected);
      expect(await stateAt(id, GLOBAL)).toEqual(before);
    });

    it('admits a name within the bound on every path', async () => {
      const id = await fx.product({ channels: [channel], name: 'Parity fits' });
      const form = await editorSave(id, GLOBAL, `${FITS.slice(1)}F`);
      expect(form.statusCode, form.body).toBe(200);
      const api = await h.app.inject({ method: 'PATCH', url: `${PRODUCTS}/${id}`, cookies: ADMIN, payload: { name: `${FITS.slice(1)}A` } });
      expect(api.statusCode, api.body).toBe(200);
      const report = await importName(id, GLOBAL, `${FITS.slice(1)}I`);
      expect(report).toMatchObject({ imported: 1, errors: [] });
      await asAdmin(() => port.update(id, { name: FITS }));
      expect((await fx.read(id)).fields.name.value).toBe(FITS);
    });
  });

  describe('product.scoped_values.save, at Channel × language', () => {
    it('1. the form: the editor’s save at the scope is refused, writing nothing', async () => {
      const id = await fx.product({ channels: [channel] });
      const before = await stateAt(id, atLocale());
      const res = await editorSave(id, atLocale(), LONG_NAME);
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
      expect(codesOf(res.json().error.details)).toEqual(expected);
      expect(await stateAt(id, atLocale())).toEqual(before);
    });

    it('2. the admin API refuses the PUT, writing nothing', async () => {
      const id = await fx.product({ channels: [channel] });
      const before = await stateAt(id, atLocale());
      const res = await fx.put(id, { channelId: channel, languageCode: LANGUAGE }, { name: LONG_NAME });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error.code).toBe('FIELD_RULE_VIOLATION');
      expect(codesOf(res.json().error.details)).toEqual(expected);
      expect(await stateAt(id, atLocale())).toEqual(before);
    });

    it('3. an import row naming the scope is refused, writing nothing (product.scoped_values.import)', async () => {
      const id = await fx.product({ channels: [channel] });
      const before = await stateAt(id, atLocale());
      expectRowRefused(await importName(id, atLocale(), LONG_NAME));
      expect(await stateAt(id, atLocale())).toEqual(before);
    });

    it('4. a port call at the scope is refused, writing nothing (applyScopedValues, product.scoped_values.import)', async () => {
      const id = await fx.product({ channels: [channel] });
      const before = await stateAt(id, atLocale());
      const cells = [{ scope: atLocale(), field: 'name' as const, op: { op: 'set' as const, value: LONG_NAME } }];
      const refused = await refusalOf(asImport(() => port.applyScopedValues(id, { cells }, { source: SOURCE })));
      expect(refused).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
      expect(codesOf(refused.details)).toEqual(expected);
      expect(await stateAt(id, atLocale())).toEqual(before);
    });

    it('admits a name within the bound on every path', async () => {
      const id = await fx.product({ channels: [channel] });
      const form = await editorSave(id, atLocale(), `${FITS.slice(1)}F`);
      expect(form.statusCode, form.body).toBe(200);
      const api = await fx.put(id, { channelId: channel, languageCode: LANGUAGE }, { name: `${FITS.slice(1)}A` });
      expect(api.statusCode, api.body).toBe(200);
      expect(await importName(id, atLocale(), `${FITS.slice(1)}I`)).toMatchObject({ imported: 1, errors: [] });
      const cells = [{ scope: atLocale(), field: 'name' as const, op: { op: 'set' as const, value: FITS } }];
      const written = await asImport(() => port.applyScopedValues(id, { cells }, { source: SOURCE }));
      expect(written.refused).toEqual([]);
      expect((await fx.read(id, scopeToRequest(atLocale()))).fields.name.value).toBe(FITS);
    });
  });

  /**
   * D-300.95 (issue #2156, research R-39) — the products import's *Check file* step is the same
   * call with `dryRun`: it asks the field-rule check the row's Command would ask, through
   * `CommandBus.checkFieldRules`, and writes nothing. A row of a 130-character name is reported
   * with the row error the import reports; the same row with the fixture off is not refused.
   */
  describe('the import’s dry run (Check file) holds the rule the import does', () => {
    const NAME_130 = 'N'.repeat(CAP + 10);
    const checkName = async (id: string, scope: ScopeRef, name: string): Promise<BulkImportReport> => {
      const cell: ProductImportCell = { scope, field: 'name', op: { op: 'set', value: name }, column: 'name' };
      return asImport(async () => imports.importProducts([{ sku: await skuOf(id), cells: [cell] }], { dryRun: true }));
    };

    it.each([
      ['at Global', () => GLOBAL],
      ['at Channel × language', atLocale],
    ])('reports the row error the import reports, column included, writing nothing (%s)', async (_label, scopeOf) => {
      const id = await fx.product({ channels: [channel], name: 'Dry-run target' });
      const before = await stateAt(id, scopeOf());

      const checked = await checkName(id, scopeOf(), NAME_130);
      expectRowRefused(checked);
      expect(checked.errors[0]!.details![0]!.column).toBe('name');
      expect(await stateAt(id, scopeOf())).toEqual(before);

      const imported = await importName(id, scopeOf(), NAME_130);
      expect(checked.errors).toEqual(imported.errors);
    });

    it('does not refuse an unchanged re-import of a name stored before the rule (D-300.11, FR-114)', async () => {
      const id = await fx.product({ channels: [channel], name: 'Before the rule' });
      await setActive(h, FIXTURE, false);
      try {
        expect(await importName(id, GLOBAL, NAME_130)).toMatchObject({ imported: 1, errors: [] });
      } finally {
        await setActive(h, FIXTURE, true);
      }
      const checked = await checkName(id, GLOBAL, NAME_130);
      expect(checked.errors).toEqual([]);
    });

    it('refuses nothing while the fixture is off', async () => {
      const id = await fx.product({ channels: [channel], name: 'Dry-run fixture off' });
      await setActive(h, FIXTURE, false);
      try {
        const checked = await checkName(id, GLOBAL, NAME_130);
        expect(checked).toMatchObject({ imported: 1, errors: [] });
      } finally {
        await setActive(h, FIXTURE, true);
      }
    });
  });

  it('holds the rule on neither action while the fixture is off', async () => {
    const id = await fx.product({ channels: [channel] });
    await setActive(h, FIXTURE, false);
    try {
      const patched = await h.app.inject({ method: 'PATCH', url: `${PRODUCTS}/${id}`, cookies: ADMIN, payload: { name: LONG_NAME } });
      expect(patched.statusCode, patched.body).toBe(200);
      const saved = await fx.put(id, { channelId: channel, languageCode: LANGUAGE }, { name: LONG_NAME });
      expect(saved.statusCode, saved.body).toBe(200);
    } finally {
      await setActive(h, FIXTURE, true);
    }
  });
});
