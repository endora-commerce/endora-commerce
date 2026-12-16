import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { ProductScopedValuesHookData, ProductScopedWriteCell, ScopeRef } from '@endora-commerce/contracts';
import type { Command, FieldRuleProbe } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';

import type { ScopedProductState } from './scoped-values-state.js';

/**
 * `specs/193-admin-form-extensions/` D-300.95 (issue #2156) — the products import's dry run asks
 * the field-rule check the real run's Command asks, for the same hook data: both build it with
 * `planImport` (the plan, unchanged cells dropped, the hook scopes). The product's state is the
 * one read both take, so the comparison is of the two paths and nothing else; the run's writers
 * are stubbed, since what is compared is what reaches `beforeCommit`.
 */

const PRODUCT_ID = '00000000-0000-4000-8000-000000000001';
const CHANNEL = '00000000-0000-4000-8000-0000000000c1';
const STORED_NAME = 'A name stored long before any rule capped names at a short length';

let state: ScopedProductState;

vi.mock('./scoped-values-state.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./scoped-values-state.js')>()),
  loadScopedState: async () => state,
  bumpScopeVersion: async () => undefined,
}));
vi.mock('./scoped-values-save.service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./scoped-values-save.service.js')>()),
  writeScopedSave: async () => undefined,
}));

const { planScopedImport, runScopedImport } = await import('./scoped-values-import.js');

function productState(): ScopedProductState {
  return {
    product: {
      id: PRODUCT_ID,
      slug: 'drill',
      name: STORED_NAME,
      description: 'Stored description',
      status: 'active',
      publishFrom: null,
      publishUntil: null,
      visibility: 'public',
      allowedOrganizationIds: [],
      minOrderQuantity: null,
      returnable: true,
      attributeValues: {},
    },
    version: '1',
    categoryIds: [],
    members: [{ id: CHANNEL, code: 'web', name: 'Web', languages: ['pl-PL'], defaultLanguage: 'pl-PL' }],
    // Spec 202 (`202-product-visibility-rules`, T070) — no governed channel pending admission.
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

const deps = {
  membership: { listChannelsForEntity: async () => [] },
  listAttributes: async () => [],
  urlKeys: () => ({
    lockAndCheck: async () => ({ changed: true, before: {}, after: {}, issues: [] }),
  }),
} as never;

const GLOBAL: ScopeRef = { level: 'global' };
const AT_LOCALE: ScopeRef = { level: 'channel_language', channelId: CHANNEL, languageCode: 'pl-PL' };
const set = (field: ProductScopedWriteCell['field'], scope: ScopeRef, value: unknown): ProductScopedWriteCell => ({
  scope,
  field,
  op: { op: 'set', value },
});

/**
 * The hook data the real run's Command hands `beforeCommit`, through a bus that runs it to there.
 *
 * Spec 202 (`202-product-visibility-rules`, T049) — the real run's Command is also hookable for
 * the website rule, so its hook data carries `products` (the status moves `withProductStatusHookData`
 * reads on the transaction; the stand-in `em` answers them with no rows) beside the field set's
 * keys. That key is the website rule's admission, another module's hook, which the dry run says it
 * does not know; what the field-rule check reads is the rest, so the comparison is on the rest.
 */
async function hookDataOfRun(cells: readonly ProductScopedWriteCell[]): Promise<ProductScopedValuesHookData | undefined> {
  let data: ProductScopedValuesHookData | undefined;
  const em = { execute: async () => [], flush: async () => undefined } as unknown as EntityManager;
  const bus = {
    async run<T>(command: Command<T>): Promise<T> {
      const { result } = await command.run({ em, actor: {} as never });
      const { products: _products, ...fieldSetData } = command.hookData?.(result) as ProductScopedValuesHookData & { products?: unknown };
      data = fieldSetData;
      return result;
    },
  };
  await runScopedImport(bus, deps, PRODUCT_ID, cells, { source: 'import_export', path: 'import' });
  return data;
}

/** What the dry run asks the field-rule check, and its report. */
async function probeOfDryRun(cells: readonly ProductScopedWriteCell[], refuse?: HttpError) {
  const probes: FieldRuleProbe[] = [];
  const bus = {
    checkFieldRules: vi.fn(async (probe: FieldRuleProbe) => {
      probes.push(probe);
      if (refuse) throw refuse;
    }),
  };
  const report = await planScopedImport(bus, {} as EntityManager, deps, PRODUCT_ID, cells);
  return { probes, report, bus };
}

beforeEach(() => {
  state = productState();
});

describe('planScopedImport — the field-rule check of the dry run (D-300.95)', () => {
  it('asks the check for the hook data the real run hands it, for the same cells', async () => {
    const cells = [
      set('name', GLOBAL, 'New global name'),
      set('name', AT_LOCALE, 'Nowa nazwa'),
      set('description', AT_LOCALE, 'Opis'),
      set('urlKey', AT_LOCALE, 'wiertarka'),
    ];
    const fromRun = await hookDataOfRun(cells);
    const { probes } = await probeOfDryRun(cells);

    expect(fromRun?.scopes.length).toBeGreaterThan(0);
    expect(probes).toEqual([{ action: 'product.scoped_values.import', objectType: 'product', objectId: PRODUCT_ID, data: fromRun }]);
  });

  it('drops a cell that writes what its scope holds, as the run does: an unchanged re-import of a name stored before the rule is not checked', async () => {
    const unchanged = [set('name', GLOBAL, STORED_NAME)];
    expect(await hookDataOfRun(unchanged)).toBeUndefined();

    // A rule the stored name would break: the dry run must not ask it.
    const { probes, report } = await probeOfDryRun(unchanged, new HttpError(422, 'FIELD_RULE_VIOLATION', 'Too long.'));
    expect(probes).toEqual([]);
    expect(report.refused).toEqual([]);
  });

  it('leaves an unchanged cell out of the hook data beside a changed one', async () => {
    const cells = [set('name', GLOBAL, STORED_NAME), set('description', GLOBAL, 'New description')];
    const fromRun = await hookDataOfRun(cells);
    const { probes } = await probeOfDryRun(cells);
    expect(probes[0]!.data).toEqual(fromRun);
    expect((probes[0]!.data as ProductScopedValuesHookData).scopes).toEqual([
      expect.objectContaining({ after: { description: 'New description' } }),
    ]);
  });

  it('throws the check’s refusal, as the real run’s Command would', async () => {
    const refusal = new HttpError(422, 'FIELD_RULE_VIOLATION', 'Some values break the rules of this form.', [
      { path: 'name', code: 'too_long', params: { limit: 10 } },
    ] as never);
    await expect(probeOfDryRun([set('name', GLOBAL, 'A much longer name')], refusal)).rejects.toBe(refusal);
  });

  it('asks nothing where nothing would apply: every cell refused', async () => {
    const { probes, report } = await probeOfDryRun([set('name' as never, GLOBAL, 7)]);
    expect(probes).toEqual([]);
    expect(report.refused).toHaveLength(1);
  });

  it('takes an unchanged URL key as not written, and a changed one as written', async () => {
    state = { ...productState(), urlKeys: [{ salesChannelId: CHANNEL, languageCode: 'pl-PL', key: 'wiertarka' }] } as never;
    const same = await probeOfDryRun([set('urlKey', AT_LOCALE, 'wiertarka')]);
    expect(same.probes).toEqual([]);
    // The dry run checks no availability: the report still says written.
    expect(same.report.urlKeys).toEqual([{ written: true }]);

    const changed = await probeOfDryRun([set('urlKey', AT_LOCALE, 'wkretarka')]);
    expect((changed.probes[0]!.data as ProductScopedValuesHookData).scopes).toEqual([
      { scope: AT_LOCALE, after: { urlKey: 'wkretarka' }, changedFields: ['urlKeys'] },
    ]);
  });
});
