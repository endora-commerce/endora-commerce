import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  ProductImportCell,
  ProductImportRow,
  ScopeRef,
  SeoCellCheckAnswer,
  SeoProductCellCheck,
  SeoProductMetaOwnValue,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';

import type { ScopedProductState } from './scoped-values-state.js';
import type { ScopedImportDeps, ScopedImportSeoPort } from './scoped-values-import.js';

/**
 * Spec 216, PR-1 step A (T112; FR-061, FR-062; `contracts/products-csv-seo.md` §2a,
 * `contracts/ports.md` §11.3) — the products import checks every SEO cell of a call **once**,
 * through `seoProductMetaWritePort.checkCells`, before any row is planned or written, the same in the
 * dry run and the run. A refused cell is a field error with the check's code as text; the row's
 * other cells — SEO and catalog — apply. Without `writeSeo`, or with `seo` absent, nothing is checked
 * and every SEO cell is `not_supported`. Per-product Commands are unchanged: one failing row is
 * reported on its own and the others are written.
 */

const P = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002', '00000000-0000-4000-8000-000000000003'];
const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const G: ScopeRef = { level: 'global' };
const C: ScopeRef = { level: 'channel', channelId: CHANNEL };

const order: string[] = [];
const written: Array<{ productId: string; scope: ScopeRef; fields: string[] }> = [];

vi.mock('./scoped-values-state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./scoped-values-state.js')>()),
  loadScopedState: async (_em: unknown, productId: string) => {
    order.push(`load:${productId}`);
    return stateOf(productId);
  },
  bumpScopeVersion: async () => undefined,
}));
vi.mock('./scoped-values-save.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./scoped-values-save.service.js')>()),
  writeScopedSave: async (_em: unknown, state: ScopedProductState, plan: { scope: ScopeRef; changedFields: string[] }) => {
    written.push({ productId: state.product.id, scope: plan.scope, fields: plan.changedFields });
  },
}));

const { CatalogBulkImportService } = await import('./catalog-bulk-import.service.js');
const { runScopedImport } = await import('./scoped-values-import.js');

function stateOf(productId: string): ScopedProductState {
  return {
    product: { id: productId, name: 'Drill', description: 'Stored', status: 'active', visibility: 'public', allowedOrganizationIds: [], attributeValues: {} },
    version: '1',
    categoryIds: [],
    members: [{ id: CHANNEL, code: 'web', name: 'Web', languages: ['pl-PL'], defaultLanguage: 'pl-PL' }],
    pendingChannels: [],
    channelRows: [],
    languageRows: [],
    valueOverrides: [],
    galleryItems: [],
    galleryLabels: [],
    galleryOverrides: [],
    roleOverrides: [],
    attachments: [],
    attachmentOverrides: [],
    packagingUnits: [],
    packagingOverrides: [],
    urlKeys: [],
    attributes: new Map(),
  } as unknown as ScopedProductState;
}

/** A stand-in for `seo`'s write port: refuses `TOO LONG` as `too_long`, normalises a set value to upper case. */
function fakeSeo(stored: Record<string, Record<string, SeoProductMetaOwnValue>> = {}) {
  const checkCells = vi.fn(async ({ cells }: { cells: readonly SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]> => {
    order.push('check');
    return cells.map((cell) =>
      cell.op.op === 'set' && cell.op.value === 'TOO LONG'
        ? { ok: false, code: 'too_long' }
        : { ok: true, op: cell.op.op === 'set' ? { op: 'set', value: cell.op.value.toUpperCase() } : cell.op },
    );
  });
  const readWithin = vi.fn(async (_em: unknown, input: { productId: string; fields: string[] }) =>
    Object.fromEntries(input.fields.map((field) => [field, stored[input.productId]?.[field] ?? { inherited: true }])),
  );
  const applyWithin = vi.fn(async (_em: unknown, _input: { productId: string; scope: ScopeRef; changes: Record<string, unknown> }) => ({ before: {}, after: {} }));
  const port = { checkCells, readWithin, applyWithin } as unknown as ScopedImportSeoPort;
  return { port, checkCells, readWithin, applyWithin };
}

interface Run {
  command: Command<unknown>;
  result: unknown;
  before?: unknown;
  after?: unknown;
}

function harness(options: { seoPresent?: boolean | (() => boolean); failFor?: string; seo?: ReturnType<typeof fakeSeo> } = {}) {
  const seo = options.seo ?? fakeSeo();
  const runs: Run[] = [];
  const em = {
    find: async () => P.map((id, i) => ({ id, sku: `SKU-${i}` })),
    execute: async () => [],
    flush: async () => undefined,
  } as unknown as EntityManager;
  const bus = {
    async run<T>(command: Command<T>): Promise<T> {
      order.push(`run:${command.objectId}`);
      if (command.objectId === options.failFor) throw new HttpError(409, 'PRODUCT_LOCKED' as never, 'Locked.');
      const outcome = await command.run({ em, actor: {} as never });
      runs.push({ command: command as Command<unknown>, result: outcome.result, before: outcome.before, after: outcome.after });
      return outcome.result;
    },
    checkFieldRules: vi.fn(async () => undefined),
  } as unknown as CommandBus;
  const present = options.seoPresent ?? true;
  const deps = {
    membership: { listChannelsForEntity: async () => [] },
    listAttributes: async () => [],
    urlKeys: () => ({ lockAndCheck: async () => ({ changed: false, before: {}, after: {}, issues: [] }) }),
    seo: { isPresent: typeof present === 'function' ? present : () => present, port: () => seo.port },
  } as unknown as ScopedImportDeps;
  const service = new CatalogBulkImportService(bus, undefined, { emFactory: () => em, importDeps: deps });
  return { service, seo, runs, deps, bus };
}

const cell = (field: ProductImportCell['field'], scope: ScopeRef, value: string | null, column: string = field): ProductImportCell => ({
  scope,
  field,
  op: value === null ? { op: 'empty' } : { op: 'set', value },
  column,
});

/** Three rows, each a name and SEO cells. */
function threeRows(): ProductImportRow[] {
  return [
    { sku: 'SKU-0', cells: [cell('name', C, 'Wiertarka', 'name@web'), cell('seo:title', G, 'TOO LONG', 'seo:title'), cell('seo:description', G, 'opis', 'seo:description')] },
    { sku: 'SKU-1', cells: [cell('seo:title', C, 'tytuł', 'seo:title@web')] },
    { sku: 'SKU-2', cells: [cell('name', C, 'Młot', 'name@web'), cell('seo:ogTitle', G, null, 'seo:ogTitle')] },
  ];
}

beforeEach(() => {
  order.length = 0;
  written.length = 0;
});

describe('importProducts — the SEO check step (spec 216, T112)', () => {
  it.each([false, true])('calls checkCells once with every SEO cell of every row, before any plan or Command (dryRun %s)', async (dryRun) => {
    const { service, seo } = harness();
    await (service.importProducts as (rows: ProductImportRow[], options: object) => Promise<unknown>)(threeRows(), { dryRun, writeSeo: true });
    expect(seo.checkCells).toHaveBeenCalledTimes(1);
    expect(seo.checkCells.mock.calls[0]![0].cells).toEqual([
      { productId: P[0], scope: G, field: 'title', op: { op: 'set', value: 'TOO LONG' } },
      { productId: P[0], scope: G, field: 'description', op: { op: 'set', value: 'opis' } },
      { productId: P[1], scope: C, field: 'title', op: { op: 'set', value: 'tytuł' } },
      { productId: P[2], scope: G, field: 'ogTitle', op: { op: 'empty' } },
    ]);
    expect(order[0]).toBe('check');
    expect(order.filter((step) => step === 'check')).toHaveLength(1);
  });

  it('a refused cell is a field error with the check’s code; the row’s other cells, SEO and name, are written with the normalised op', async () => {
    const { service, seo, runs } = harness();
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(threeRows(), {
      writeSeo: true,
    });
    expect(report).toEqual({ imported: 3, errors: [], fieldErrors: [{ index: 0, column: 'seo:title', code: 'too_long' }] });
    expect(seo.applyWithin.mock.calls.map(([, input]) => [input.productId, input.scope, input.changes])).toEqual([
      [P[0], G, { description: { op: 'set', value: 'OPIS' } }],
      [P[1], C, { title: { op: 'set', value: 'TYTUŁ' } }],
      [P[2], G, { ogTitle: { op: 'empty' } }],
    ]);
    expect(written.map((w) => [w.productId, w.fields])).toEqual([
      [P[0], ['name']],
      [P[2], ['name']],
    ]);
    // OQ-7 (ruled B, 2026-12-23): `seo` stays for every existing reader, `seo:<field>` names what changed.
    const first = runs[0]!;
    expect(first.command.event?.(first.result as never)).toMatchObject({
      eventName: 'product.updated.v1',
      payload: { productId: P[0], changedFields: ['name', 'seo', 'seo:description'] },
    });
    expect(first.after).toMatchObject({
      source: 'import_export',
      changedFields: ['name', 'seo', 'seo:description'],
      cells: { 'seo:description@G': 'OPIS', [`name@C:${CHANNEL}`]: 'Wiertarka' },
    });
    expect(first.before).toMatchObject({ cells: { 'seo:description@G': { inherited: true } } });
    expect(first.command.outboxData?.(first.result as never)).toEqual({ productId: P[0], changedFields: ['name', 'seo', 'seo:description'] });
  });

  it('the dry run reports the same refusals and writes nothing', async () => {
    const { service, seo } = harness();
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(threeRows(), {
      dryRun: true,
      writeSeo: true,
    });
    expect(report).toEqual({ imported: 3, errors: [], fieldErrors: [{ index: 0, column: 'seo:title', code: 'too_long' }] });
    expect(seo.applyWithin).not.toHaveBeenCalled();
    expect(written).toEqual([]);
    expect(order.some((step) => step.startsWith('run:'))).toBe(false);
  });

  it('an seo:<x> family the column table does not hold is not_supported, and is not sent to the check', async () => {
    const { service, seo } = harness();
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(
      [{ sku: 'SKU-0', cells: [cell('seo:robots', G, 'NOINDEX, FOLLOW', 'seo:robots'), cell('name', C, 'Wiertarka', 'name@web')] }],
      { writeSeo: true },
    );
    expect(report).toEqual({ imported: 1, errors: [], fieldErrors: [{ index: 0, column: 'seo:robots', code: 'not_supported' }] });
    expect(seo.checkCells).not.toHaveBeenCalled();
  });

  it.each([
    ['without writeSeo', { writeSeo: false }, true],
    ['with seo absent', { writeSeo: true }, false],
  ])('%s nothing is checked and every SEO cell is not_supported; the rest applies', async (_label, options, seoPresent) => {
    const { service, seo } = harness({ seoPresent });
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(threeRows(), options);
    expect(seo.checkCells).not.toHaveBeenCalled();
    expect(seo.applyWithin).not.toHaveBeenCalled();
    expect(report.fieldErrors).toEqual([
      { index: 0, column: 'seo:title', code: 'not_supported' },
      { index: 0, column: 'seo:description', code: 'not_supported' },
      { index: 1, column: 'seo:title@web', code: 'not_supported' },
      { index: 2, column: 'seo:ogTitle', code: 'not_supported' },
    ]);
    expect(report.imported).toBe(2);
    expect(written.map((w) => w.productId)).toEqual([P[0], P[2]]);
  });

  it('seo switched off between the check and a row’s Command: that row’s SEO cells are not_supported, its other cells apply', async () => {
    let calls = 0;
    // Present for the check (the first probe), absent at the Commands.
    const { service, seo } = harness({ seoPresent: () => calls++ === 0 });
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(
      [threeRows()[0]!],
      { writeSeo: true },
    );
    expect(seo.checkCells).toHaveBeenCalledTimes(1);
    expect(seo.applyWithin).not.toHaveBeenCalled();
    expect(report.fieldErrors).toEqual([
      { index: 0, column: 'seo:title', code: 'too_long' },
      { index: 0, column: 'seo:description', code: 'not_supported' },
    ]);
    expect(written.map((w) => [w.productId, w.fields])).toEqual([[P[0], ['name']]]);
  });

  it('an SEO cell equal to what the scope holds writes nothing; a row whose every cell is unchanged runs no write (FR-006)', async () => {
    const seo = fakeSeo({ [P[1]!]: { title: { own: 'TYTUŁ' } } });
    const { service, runs } = harness({ seo });
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(
      [threeRows()[1]!],
      { writeSeo: true },
    );
    expect(report).toEqual({ imported: 1, errors: [] });
    expect(seo.applyWithin).not.toHaveBeenCalled();
    expect(runs).toEqual([]);
  });

  it('one failing row is reported on its own; the other rows are still written (per-product Commands)', async () => {
    const { service, seo } = harness({ failFor: P[1]! });
    const report = await (service.importProducts as (rows: ProductImportRow[], options: object) => ReturnType<typeof service.importProducts>)(threeRows(), {
      writeSeo: true,
    });
    expect(report.errors).toEqual([{ index: 1, reason: 'PRODUCT_LOCKED: Locked.' }]);
    expect(report.imported).toBe(2);
    expect(seo.applyWithin.mock.calls.map(([, input]) => input.productId)).toEqual([P[0], P[2]]);
  });
});

describe('runScopedImport — SEO refusals stay internal (T112)', () => {
  it('no check code enters ProductScopedWriteResult.refused, whose codes are a closed set', async () => {
    const { deps, bus } = harness();
    const result = await runScopedImport(bus, deps, P[0]!, [cell('seo:title', G, 'x')], {
      source: 'import_export',
      path: 'import',
      seo: { answers: new Map([[0, { ok: false, code: 'too_long' }]]) },
    });
    expect(result.refused).toEqual([]);
    expect(result.seoRefused).toEqual([{ index: 0, code: 'too_long' }]);
  });
});
