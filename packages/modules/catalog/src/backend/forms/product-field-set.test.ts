/**
 * `specs/193-admin-form-extensions/` WP-P1, T053 (FR-003, FR-041, FR-081, FR-113,
 * FR-120, FR-124, I-5; `contracts/product-editor-adoption.md` §1,
 * `contracts/field-rules.md` §2, `contracts/hookable-writers.md` §3.1).
 *
 * The product field set agrees with the two bodies that write it — the admin
 * create and the editor's scoped save — under the editor's keys (FR-082), and
 * every writer `catalog` registers with `ctx.fieldSets` is proven by its own
 * Command: the four hookable actions (the two scoped ones per saved scope) and
 * the bulk edit's `product.bulk_update.item`, a rule-check-only writer
 * (D-300.8). No render changes here: this is the declaration the editor's
 * sections adopt from WP-P2 on.
 */
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CATALOG_HOOKABLE_ACTIONS,
  PRODUCT_FIELD_SET,
  PRODUCT_FORMS,
  PRODUCT_HOOKABLE_ACTIONS as PRODUCT,
  createProductRequestSchema,
  scopedValueChangesSchema,
  type ProductScopedValuesHookData,
  type ProductScopedValuesHookScope,
  type SaveScopedValuesRequest,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { FieldScopedProjection } from '@endora-commerce/platform/kernel';
import { expectFieldSetMatchesSchemas, expectFieldSetWriters, type FieldSetSchemaPaths } from '@endora-commerce/test-kit/forms';
import { manifest } from '../../manifest.js';
import {
  PRODUCT_BULK_UPDATE_ITEM_ACTION,
  duplicateHookScopes,
  scopedValuesHookScope,
  type ProductDuplicateHookData,
} from '../commands/product-hook-data.js';
import { scopedValuesCopyCommand, scopedValuesSaveCommand, type ScopedValuesCommandDeps } from '../commands/scoped-values.commands.js';
import { Product } from '../entities/product.entity.js';
import { NO_PRODUCT_HIDDEN } from '../services/admin-product-visibility.js';
import { CatalogAdminService } from '../services/catalog-admin.service.js';
import { runScopedImport, type ScopedImportDeps } from '../services/scoped-values-import.js';
import type { ScopedSavePlan } from '../services/scoped-values-save.service.js';
import { UrlKeyService } from '../services/url-key.service.js';
import { ProductScopesService, planProductScopeWrite, type ProductScopeWriteState } from '../services/product-scopes.service.js';
import {
  PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK,
  PRODUCT_BULK_UPDATE_SCOPED_STATUS_RULE_CHECK,
  PRODUCT_DUPLICATE_RULE_CHECK,
  PRODUCT_SCOPED_VALUES_COPY_RULE_CHECK,
  PRODUCT_URL_KEYS_UPDATE_RULE_CHECK,
  productFieldSetRegistration,
  productFieldSetRegistrationWith,
} from './product-field-set.js';

const P1 = '00000000-0000-4000-8000-0000001930a1';
const CHANNEL = '00000000-0000-4000-8000-0000001930c1';
const CATEGORY = '00000000-0000-4000-8000-0000001930d1';
const SET_ID = '00000000-0000-4000-8000-0000001930e1';
const IMG = '00000000-0000-4000-8000-0000001930f1';

/**
 * Where the two write bodies carry a key under another name: the admin create body
 * (`createProductRequestSchema`) and the editor's scoped save (`scopedValueChangesSchema`).
 * Every other key is carried under its own name, or by one body only — `type` by the create,
 * `urlKey`, `window`, `audience` and the media composites by the scoped save (FR-082: the keys
 * are the editor's, not the wire's).
 */
const WIRE_PATHS = {
  create: { categories: 'categoryIds' },
  update: { attributeSetId: 'product.attributeSetId', categories: 'product.categoryIds', 'attributeValues.*': 'attributes.*' },
} as const satisfies FieldSetSchemaPaths;

function product(): Product {
  return Object.assign(new Product(), {
    id: P1,
    sku: 'SKU-193',
    slug: 'drill',
    type: 'simple',
    status: 'active',
    name: 'Drill',
    description: 'A cordless drill.',
    stockMode: null,
    visibility: 'organization_restricted',
    attributeValues: { material: 'Steel' },
    allowedOrganizationIds: ['00000000-0000-4000-8000-0000001930a9'],
    attributeSetId: SET_ID,
    returnable: true,
    publishFrom: new Date('2026-12-01T00:00:00Z'),
    publishUntil: null,
    createdAt: new Date('2026-11-28T00:00:00Z'),
    updatedAt: new Date('2026-11-28T00:00:00Z'),
  });
}

/** A bus stand-in that keeps each Command it is handed and answers `answer` without running it. */
function capturingBus<T>(answer: T) {
  const commands: Array<Command<unknown>> = [];
  const bus = {
    run: async <R>(command: Command<R>): Promise<R> => {
      commands.push(command as Command<unknown>);
      return answer as unknown as R;
    },
  };
  return { commands, bus };
}

function admin(bus: { run: CommandBus['run'] }, em: Partial<EntityManager> = {}): CatalogAdminService {
  return new CatalogAdminService(() => em as EntityManager, { emit: () => undefined } as never, undefined, undefined, bus as unknown as CommandBus);
}

/** A bus stand-in that keeps the Command it is handed and refuses it, so nothing after the run is read. */
function refusingBus() {
  const commands: Array<Command<unknown>> = [];
  const bus = {
    run: async <R>(command: Command<R>): Promise<R> => {
      commands.push(command as Command<unknown>);
      throw new Error('captured');
    },
  };
  return { commands, bus };
}

/**
 * What a scoped save leaves at a scope, built by the save's own hook-data builder from a
 * plan that names one cell of every family the field set holds — and some it does not
 * (a gallery alt text, an SEO title), which the projection ignores.
 */
function savedScope(scope: ScopedSavePlan['scope']): ProductScopedValuesHookScope {
  const cell = (path: string, family: string, field: string, op: unknown) => ({ path, family, field, op, bodyPath: [field] });
  const plan = {
    scope,
    cells: [
      cell('name', 'value', 'name', { op: 'set', value: 'Wiertarka' }),
      cell('description', 'value', 'description', { op: 'empty' }),
      cell('status', 'status', 'status', { op: 'set', value: 'inactive' }),
      cell('window', 'channelRow', 'window', { op: 'set', value: { from: null, until: '2027-01-01T00:00:00.000Z' } }),
      cell('audience', 'channelRow', 'audience', { op: 'inherit' }),
      cell('urlKey', 'urlKey', 'urlKey', { op: 'set', value: 'wiertarka' }),
      cell('attribute:material', 'value', 'material', { op: 'set', value: 'Stal' }),
      cell('product.attributeSetId', 'product', 'attributeSetId', { op: 'set', value: SET_ID }),
      cell('product.categoryIds', 'product', 'categoryIds', { op: 'set', value: [CATEGORY] }),
      cell(`gallery:${IMG}:altText`, 'gallery', 'alt_text', { op: 'set', value: 'Front' }),
    ],
    changedFields: ['name', 'description', 'scopedStatus', 'publicationWindow', 'audience', 'urlKeys', 'attributeValues', 'attributeSetId', 'categoryIds', 'gallery'],
  } as unknown as ScopedSavePlan;
  return scopedValuesHookScope(plan, { after: { 'seo:title': 'Wiertarka' }, changedFields: [...plan.changedFields, 'seo'] });
}

const OTHER_CHANNEL = '00000000-0000-4000-8000-0000001930c2';

/** What a key write answers when it wrote every key it was given. */
function urlKeyEffects() {
  return {
    changed: true,
    before: { slug: 'drill', keys: [], redirectsDeleted: [] },
    after: { slug: 'drill', keys: [{ channelId: CHANNEL, languageCode: 'pl-PL', key: 'wiertarka' }], redirectsInserted: [] },
    issues: [],
  };
}

const SCOPES: ProductScopedValuesHookScope[] = [savedScope({ level: 'global' }), savedScope({ level: 'channel_language', channelId: CHANNEL, languageCode: 'pl-PL' })];

/** The product's scope rows before a scopes write: `CHANNEL` holds an `inactive` status and a window override. */
function scopeState(): ProductScopeWriteState {
  return {
    productId: P1,
    productType: 'simple',
    globalWindow: { from: null, until: null },
    channelRows: [
      {
        productId: P1,
        channelId: CHANNEL,
        status: 'inactive',
        window: { from: null, until: new Date('2027-01-01T00:00:00Z') },
        audience: null,
        minOrderQuantityOverridden: false,
        minOrderQuantity: null,
        returnable: null,
      },
    ],
    languageRows: [],
    memberChannels: new Map([
      [CHANNEL, ['pl-PL', 'de-DE']],
      [OTHER_CHANNEL, ['pl-PL']],
    ]),
  };
}

/**
 * A scopes `PATCH` (`product.scopes.update`) touching every field of the set it writes, and some it
 * does not: at `CHANNEL` its status set, its window override removed, its audience set and its
 * returnable flag (no field of the set); a language status at `CHANNEL` × `pl-PL`, named in another
 * spelling; at `OTHER_CHANNEL` a minimum order quantity alone (no field of the set, so no scope of
 * it); and the Global window.
 */
const SCOPES_REQUEST = {
  channels: [
    {
      channelId: CHANNEL,
      status: 'active' as const,
      window: { inherit: true as const },
      audience: { visibility: 'organization_restricted' as const, allowedOrganizationIds: ['00000000-0000-4000-8000-0000001930a9'] },
      returnable: false,
      languageStatuses: [{ languageCode: 'PL-pl', status: 'inactive' as const }],
    },
    { channelId: OTHER_CHANNEL, minOrderQuantity: 5 },
  ],
  global: { publishFrom: '2026-12-01T00:00:00.000Z' },
};

/** The bulk edit's channel status of one product: one Channel and one Channel × language status. */
const BULK_STATUS_REQUEST = {
  channels: [{ channelId: CHANNEL, status: 'active' as const, languageStatuses: [{ languageCode: 'pl-PL', status: 'inactive' as const }] }],
};

/**
 * A scoped Command after its run. The scopes it saved are what `run` collects, so before a run
 * its real hook data is `{ productId, scopes: [] }`. The projection is handed that very object,
 * from the Command's own `hookData`, with only `scopes` filled — by the scopes its own builder
 * (`scopedValuesHookScope`) makes for a plan; the real object's shape is asserted first, so a
 * change to it fails here rather than being papered over.
 */
function afterRun<T>(command: Command<T>, scopes: readonly ProductScopedValuesHookScope[], statusData = true): Command<T> {
  const original = command.hookData!;
  return {
    ...command,
    hookData: (result: T): ProductScopedValuesHookData => {
      const real = original(result) as ProductScopedValuesHookData;
      // `products` is `specs/202-product-visibility-rules/` T049's status data, beside this ref's keys,
      // on the writers that can write a status; the copy to channels copies no status, so has none.
      expect(real).toEqual({ productId: P1, scopes: [], ...(statusData ? { products: [] } : {}) });
      return { ...real, scopes };
    },
  };
}

describe('PRODUCT_FIELD_SET agrees with the bodies that write it (FR-003)', () => {
  it('matches the admin create body and the editor’s scoped save, under the editor’s keys', () => {
    expectFieldSetMatchesSchemas(PRODUCT_FIELD_SET, { create: createProductRequestSchema, update: scopedValueChangesSchema }, { paths: WIRE_PATHS });
  });
});

describe('the writers catalog registers (T053, I-5, D-300.8)', () => {
  it('lists the four hookable actions, then the rule-check-only writers: the bulk edit’s item, the duplicate, the copy and the URL keys (D-300.35)', () => {
    expect(productFieldSetRegistration.set).toBe(PRODUCT_FIELD_SET);
    expect(
      productFieldSetRegistration.writers.map((writer) => [writer.on.action, writer.mode, writer.scoped === true, writer.ruleCheckOnly === true]),
    ).toEqual([
      ['product.create', 'create', false, false],
      ['product.update', 'update', false, false],
      ['product.scoped_values.save', 'update', true, false],
      ['product.scoped_values.import', 'update', true, false],
      ['product.bulk_update.item', 'update', false, true],
      // WP-P2 (T110): the duplicate is a scoped create; the copy and the URL keys scoped updates.
      ['product.duplicate', 'create', true, true],
      ['product.scoped_values.copy_to_channels', 'update', true, true],
      ['product.url_keys.update', 'update', true, true],
      // WP-P3 (T112): the per-channel scope write, a scoped update — hookable for
      // `specs/202-product-visibility-rules/` T049; the bulk edit's channel status under its own
      // unhookable action is the rule-check-only one (FR-113).
      ['product.scopes.update', 'update', true, false],
      ['product.bulk_update.scoped_status', 'update', true, true],
    ]);
    expect(productFieldSetRegistration.writers.slice(0, 4).map((writer) => writer.on)).toEqual(Object.values(PRODUCT));
  });

  it('keeps the rule-check-only actions module-local: not a published ref, not declared hookable (FR-113)', () => {
    expect(PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK.action).toBe(PRODUCT_BULK_UPDATE_ITEM_ACTION);
    const local = [
      PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK,
      PRODUCT_DUPLICATE_RULE_CHECK,
      PRODUCT_SCOPED_VALUES_COPY_RULE_CHECK,
      PRODUCT_URL_KEYS_UPDATE_RULE_CHECK,
      PRODUCT_BULK_UPDATE_SCOPED_STATUS_RULE_CHECK,
    ].map((ref) => ref.action);
    for (const action of local) {
      expect(Object.values(PRODUCT).map((ref) => ref.action)).not.toContain(action);
      expect((manifest.hookableActions ?? []).map((declaration) => declaration.action)).not.toContain(action);
    }
  });

  it('projects what each writer writes, from its own Command — the scoped two per saved scope', async () => {
    const created = capturingBus(product());
    await admin(created.bus).createProduct({
      sku: 'SKU-193',
      type: 'simple',
      name: 'Drill',
      description: 'A cordless drill.',
      visibility: 'public',
      // A non-empty bag is checked against the attribute definitions first; the hook data is
      // the result's record, which holds `material`.
      attributeValues: {},
      categoryIds: [CATEGORY],
    } as never);
    const updated = capturingBus(product());
    await admin(updated.bus).updateProductAudited(P1, { name: 'Drill', categoryIds: [CATEGORY], publishFrom: null });
    const bulk = capturingBus(product());
    await admin(bulk.bus).updateProductForBulkEdit(P1, { status: 'inactive', categoryIds: [CATEGORY] });
    const imported = capturingBus({ applied: 1, refused: [], urlKeys: [], changedFields: ['name'] });
    await runScopedImport(
      imported.bus as unknown as Pick<CommandBus, 'run'>,
      {} as ScopedImportDeps,
      P1,
      [{ scope: { level: 'global' }, field: 'name', op: { op: 'set', value: 'Drill' } }] as never,
      { source: 'pim_akeneo' },
    );
    const body: SaveScopedValuesRequest = { scope: { channelId: CHANNEL, languageCode: 'pl-PL' }, version: '1', changes: { name: 'Wiertarka' } } as never;
    const scopedResult = { state: {} as never, scope: SCOPES[1]!.scope, changedFields: ['name'], warnings: [] };
    const duplicated = capturingBus(product());
    await admin(duplicated.bus, { findOne: (async () => product()) as never }).duplicateProduct(P1);
    const copy = scopedValuesCopyCommand({} as ScopedValuesCommandDeps, P1, {
      field: 'name',
      from: { channelId: CHANNEL, languageCode: 'pl-PL' },
      toChannelIds: [OTHER_CHANNEL],
      version: '1',
    } as never);
    const keys = refusingBus();
    await new UrlKeyService(() => ({}) as EntityManager, {} as never, keys.bus as unknown as CommandBus)
      .update(P1, { globalKey: 'Drill', channelKeys: [{ channelId: CHANNEL, languageCode: 'pl-PL', key: 'wiertarka' }] } as never, NO_PRODUCT_HIDDEN)
      .catch(() => undefined);
    const scopesWrite = refusingBus();
    await new ProductScopesService(() => ({}) as EntityManager, {} as never, scopesWrite.bus as unknown as CommandBus)
      .writeStatus(P1, SCOPES_REQUEST)
      .catch(() => undefined);
    const bulkStatus = refusingBus();
    await new ProductScopesService(() => ({}) as EntityManager, {} as never, bulkStatus.bus as unknown as CommandBus)
      .writeStatusForBulkEdit(P1, BULK_STATUS_REQUEST)
      .catch(() => undefined);

    expectFieldSetWriters(productFieldSetRegistration, {
      'product.create': { command: created.commands.find((c) => c.action === PRODUCT.create.action)!, result: product() },
      'product.update': { command: updated.commands.find((c) => c.action === PRODUCT.update.action)!, result: product() },
      'product.scoped_values.save': {
        command: afterRun(scopedValuesSaveCommand({} as ScopedValuesCommandDeps, P1, body, undefined, NO_PRODUCT_HIDDEN), SCOPES),
        result: scopedResult,
      },
      'product.scoped_values.import': {
        command: afterRun(imported.commands[0]!, SCOPES),
        result: { applied: 1, refused: [], urlKeys: [], changedFields: ['name'] },
      },
      'product.bulk_update.item': { command: bulk.commands.find((c) => c.action === PRODUCT_BULK_UPDATE_ITEM_ACTION)!, result: product() },
      // Before its run the duplicate has copied nothing: its own hook data is the Global copy alone.
      'product.duplicate': { command: duplicated.commands.find((c) => c.action === PRODUCT_DUPLICATE_RULE_CHECK.action)!, result: product() },
      'product.scoped_values.copy_to_channels': {
        command: afterRun(copy, [savedScope({ level: 'channel_language', channelId: OTHER_CHANNEL, languageCode: 'pl-PL' })], false),
        result: { overwrites: [], applied: 1, version: '2', changedFields: ['name'] },
      },
      'product.url_keys.update': { command: keys.commands[0]!, result: urlKeyEffects() },
      'product.scopes.update': {
        command: afterRun(scopesWrite.commands[0]!, planProductScopeWrite(scopeState(), SCOPES_REQUEST).hookScopes),
        result: { changedFields: ['scopedStatus', 'publicationWindow', 'audience'], warnings: [] },
      },
      // The bulk edit's channel status carries no status hook data: nothing may hook it (FR-113).
      'product.bulk_update.scoped_status': {
        command: afterRun(bulkStatus.commands[0]!, planProductScopeWrite(scopeState(), BULK_STATUS_REQUEST).hookScopes, false),
        result: { changedFields: ['scopedStatus'], warnings: [] },
      },
    });
  });

  it('projects the scoped Commands’ own hook data before a run as no scope at all', () => {
    const body: SaveScopedValuesRequest = { scope: { channelId: CHANNEL }, version: '1', changes: { name: 'Wiertarka' } } as never;
    const save = scopedValuesSaveCommand({} as ScopedValuesCommandDeps, P1, body, undefined, NO_PRODUCT_HIDDEN);
    const writer = productFieldSetRegistration.writers.find((candidate) => candidate.on.action === PRODUCT.scopedValuesSave.action)!;
    expect(writer.project(save.hookData!({ state: {} as never, scope: { level: 'channel', channelId: CHANNEL }, changedFields: [], warnings: [] }))).toEqual([]);
  });

  it('a scoped projection holds each scope’s own value: a value, an empty override, an inherit as no value — and the global value is the one `required` binds (FR-124)', () => {
    const save = productFieldSetRegistration.writers.find((writer) => writer.on.action === PRODUCT.scopedValuesSave.action)!;
    const [global, locale] = save.project({ productId: P1, scopes: SCOPES } satisfies ProductScopedValuesHookData) as readonly FieldScopedProjection[];
    expect(global!.scope).toBeNull();
    expect(locale!.scope).toBe(`channel:${CHANNEL}/pl-PL`);
    expect(locale!.after).toMatchObject({
      name: 'Wiertarka',
      description: null,
      status: 'inactive',
      window: { from: null, until: '2027-01-01T00:00:00.000Z' },
      audience: undefined,
      urlKey: 'wiertarka',
      attributeSetId: SET_ID,
      categories: [CATEGORY],
      'attributeValues.material': 'Stal',
    });
    expect(locale!.after).not.toHaveProperty('gallery');
    expect('changed' in locale! ? [...locale.changed].sort() : null).toEqual(
      ['attributeSetId', 'attributeValues.material', 'audience', 'categories', 'description', 'name', 'status', 'urlKey', 'window'].sort(),
    );
  });

  it('an update names what changed under the field set’s keys, and leaves out what it did not name', () => {
    const update = productFieldSetRegistration.writers.find((writer) => writer.on.action === PRODUCT.update.action)!;
    const row = product();
    const projected = update.project({
      product: { ...row, attributeValues: row.attributeValues, allowedOrganizationIds: row.allowedOrganizationIds },
      changedFields: ['visibility', 'publicationWindow', 'sku', 'returnable', 'attributeValues'],
    });
    expect(projected).toMatchObject({
      after: {
        audience: { visibility: 'organization_restricted', allowedOrganizationIds: row.allowedOrganizationIds },
        window: { from: '2026-12-01T00:00:00.000Z', until: null },
        categories: undefined,
      },
      changed: ['audience', 'window'],
    });
  });
});

describe('what each writer lists in writes (I-5)', () => {
  it('lists only keys of the field set', () => {
    const keys = new Set<string>(PRODUCT_FIELD_SET.fields.map((field) => field.key));
    for (const writer of productFieldSetRegistration.writers) {
      expect(writer.writes.filter((key) => !keys.has(key)), writer.on.action).toEqual([]);
    }
  });

  it('the create lists and projects the URL key it derives, and keeps it out of what the actor chose (D-300.35)', () => {
    const create = productFieldSetRegistration.writers.find((writer) => writer.on.action === PRODUCT.create.action)!;
    expect(create.writes).toContain('urlKey');
    const projected = create.project({ product: { ...product(), slug: 'drill-2' }, categoryIds: [] }) as {
      after: Record<string, unknown>;
      changed?: readonly string[];
    };
    expect(projected.after['urlKey']).toBe('drill-2');
    expect(projected.changed).toBeDefined();
    expect(projected.changed).not.toContain('urlKey');
  });
});

describe('the manifest declares the field set and the form its editor renders (T055, T111)', () => {
  it('lists PRODUCT_FIELD_SET in fieldSets', () => {
    expect(manifest.fieldSets).toEqual([PRODUCT_FIELD_SET]);
  });

  it('lists product.edit in adminForms from the merge request whose editor first renders it (WP-P2, D-300.37)', () => {
    expect(PRODUCT_FORMS.edit.id).toBe('product.edit');
    expect(manifest.adminForms).toEqual([PRODUCT_FORMS.edit]);
  });
});

describe('the writers WP-P2 registers (T110, D-300.35, D-300.50, R-27.1)', () => {
  const writer = (action: string) => productFieldSetRegistration.writers.find((candidate) => candidate.on.action === action)!;

  it('the duplicate projects the copy’s Global values, the slug it derives included, and one entry per copied scope — naming nothing as changed', () => {
    const scopes = duplicateHookScopes(
      [
        { attributeKey: 'name', channelId: CHANNEL, languageCode: null, value: 'Drill Retail' },
        { attributeKey: 'description', channelId: CHANNEL, languageCode: 'pl-PL', value: null },
        { attributeKey: 'material', channelId: CHANNEL, languageCode: 'pl-PL', value: 'Stal' },
      ],
      [
        {
          channelId: CHANNEL,
          windowOverridden: true,
          publishFrom: null,
          publishUntil: new Date('2027-01-01T00:00:00Z'),
          visibility: null,
          allowedOrganizationIds: null,
        },
        // A channel row holding nothing the set has (an MOQ alone) is no scope of it.
        { channelId: OTHER_CHANNEL, windowOverridden: false, publishFrom: null, publishUntil: null, visibility: null, allowedOrganizationIds: null },
      ],
    );
    const data: ProductDuplicateHookData = {
      product: { ...product(), slug: 'drill-copy', name: 'Drill (copy)', status: 'inactive' } as never,
      categoryIds: [CATEGORY],
      scopes,
    };
    const [global, channel, locale, ...rest] = writer('product.duplicate').project(data) as readonly FieldScopedProjection[];
    expect(rest).toEqual([]);
    expect(global).toMatchObject({ scope: null, changed: [] });
    expect(global!.after).toMatchObject({ name: 'Drill (copy)', urlKey: 'drill-copy', status: 'inactive', categories: [CATEGORY], 'attributeValues.material': 'Steel' });
    expect(channel).toMatchObject({ scope: `channel:${CHANNEL}`, changed: [] });
    expect(channel!.after).toMatchObject({ name: 'Drill Retail', window: { from: null, until: '2027-01-01T00:00:00.000Z' }, urlKey: undefined });
    expect(locale).toMatchObject({ scope: `channel:${CHANNEL}/pl-PL`, changed: [] });
    expect(locale!.after).toMatchObject({ description: null, 'attributeValues.material': 'Stal', name: undefined });
  });

  it('the copy to channels projects one entry per target scope, with the copied field as changed, and no gallery or attachment text', () => {
    const target = savedScope({ level: 'channel_language', channelId: OTHER_CHANNEL, languageCode: 'pl-PL' });
    const [only, ...rest] = writer('product.scoped_values.copy_to_channels').project({ productId: P1, scopes: [target] }) as readonly FieldScopedProjection[];
    expect(rest).toEqual([]);
    expect(only!.scope).toBe(`channel:${OTHER_CHANNEL}/pl-PL`);
    expect(only!.after).toMatchObject({ name: 'Wiertarka', description: null, 'attributeValues.material': 'Stal' });
    expect(Object.keys(only!.after).filter((key) => !['name', 'description'].includes(key) && !key.startsWith('attributeValues.'))).toEqual([]);
    expect('changed' in only! ? [...only.changed].sort() : null).toEqual(['attributeValues.material', 'description', 'name']);
  });

  it('the URL-key write projects each key it wrote at its scope, normalised, and not one an integration skipped', async () => {
    const keys = refusingBus();
    await new UrlKeyService(() => ({}) as EntityManager, {} as never, keys.bus as unknown as CommandBus)
      .importKeys(
        P1,
        [
          { channelId: null, languageCode: null, key: 'Drill' },
          { channelId: CHANNEL, languageCode: null, key: null },
          { channelId: CHANNEL, languageCode: 'pl-PL', key: 'wiertarka' },
        ],
        'pim_akeneo',
      )
      .catch(() => undefined);
    const command = keys.commands[0]!;
    expect(command.action).toBe('product.url_keys.update');
    const effects = { ...urlKeyEffects(), issues: [{ key: 'wiertarka', holder: { productId: 'other' } }] };
    const projected = writer('product.url_keys.update').project(command.hookData!(effects as never)) as readonly FieldScopedProjection[];
    expect(projected.map((entry) => [entry.scope, entry.after['urlKey'], 'changed' in entry ? entry.changed : null])).toEqual([
      [null, 'drill', ['urlKey']],
      [`channel:${CHANNEL}`, undefined, ['urlKey']],
    ]);
  });

  it('widens name, description and urlKey to validation and writePermission, now that every writer of them is registered', () => {
    const accepts = (key: string): readonly string[] => PRODUCT_FIELD_SET.fields.find((field) => field.key === key)!.accepts;
    for (const key of ['name', 'description', 'urlKey']) {
      expect(accepts(key), key).toEqual(expect.arrayContaining(['validation', 'writePermission']));
    }
    expect(accepts('name')).not.toContain('hidden');
    // The sections not adopted yet stay presentation only (`status` widens with Availability, below;
    // the attribute family with WP-P7b, at the end).
    for (const key of ['attributeSetId', 'categories']) {
      expect(accepts(key), key).not.toContain('validation');
    }
  });
});

describe('ruleCheckActions (#2030 ruling on #2086, field-rules.md §2)', () => {
  it('lists exactly the rule-check-only writers this module registers', () => {
    const ruleCheckOnly = productFieldSetRegistration.writers.filter((writer) => writer.ruleCheckOnly === true).map((writer) => writer.on.action);
    expect([...(manifest.ruleCheckActions ?? [])].sort()).toEqual([...ruleCheckOnly].sort());
    expect([...(manifest.ruleCheckActions ?? [])].sort()).toEqual([
      'product.bulk_update.item',
      'product.bulk_update.scoped_status',
      'product.duplicate',
      'product.scoped_values.copy_to_channels',
      'product.url_keys.update',
    ]);
  });
});

describe('the writer WP-P3 registers (T112, D-300.35, D-300.36, R-27.2)', () => {
  const writer = productFieldSetRegistration.writers.find((candidate) => candidate.on.action === 'product.scopes.update')!;

  it('the scopes write projects each scope it changed — Channel, Channel × language and the Global window — with what it changed there', () => {
    const projected = writer.project({ productId: P1, scopes: planProductScopeWrite(scopeState(), SCOPES_REQUEST).hookScopes }) as readonly FieldScopedProjection[];
    expect(projected.map((entry) => [entry.scope, entry.after, 'changed' in entry ? [...entry.changed].sort() : null])).toEqual([
      [null, { window: { from: '2026-12-01T00:00:00.000Z', until: null } }, ['window']],
      [
        `channel:${CHANNEL}`,
        {
          status: 'active',
          // Removing the window override leaves no value at the channel: nothing to hold.
          window: undefined,
          audience: { visibility: 'organization_restricted', allowedOrganizationIds: ['00000000-0000-4000-8000-0000001930a9'] },
        },
        ['audience', 'status', 'window'],
      ],
      // The channel's own spelling of the language.
      [`channel:${CHANNEL}/pl-PL`, { status: 'inactive' }, ['status']],
    ]);
  });

  it('is the hookable product.scopes.update (spec 202 T049), not a rule-check-only writer', () => {
    expect(writer.on).toBe(CATALOG_HOOKABLE_ACTIONS.productScopesUpdate);
    expect(writer.ruleCheckOnly).toBeUndefined();
    expect((manifest.hookableActions ?? []).map((declaration) => declaration.action)).toContain('product.scopes.update');
  });

  it('the bulk edit’s channel status projects the status it changed, per scope, as a rule-check-only writer (FR-113)', () => {
    const bulk = productFieldSetRegistration.writers.find((candidate) => candidate.on === PRODUCT_BULK_UPDATE_SCOPED_STATUS_RULE_CHECK)!;
    expect(bulk.ruleCheckOnly).toBe(true);
    expect(bulk.project({ productId: P1, scopes: planProductScopeWrite(scopeState(), BULK_STATUS_REQUEST).hookScopes })).toEqual([
      { scope: `channel:${CHANNEL}`, after: { status: 'active' }, changed: ['status'] },
      { scope: `channel:${CHANNEL}/pl-PL`, after: { status: 'inactive' }, changed: ['status'] },
    ]);
  });

  it('names a field the request re-sends unchanged nowhere, and a request that changes nothing projects no scope', () => {
    const resent = planProductScopeWrite(scopeState(), { channels: [{ channelId: CHANNEL, status: 'inactive', returnable: true }] });
    expect(writer.project({ productId: P1, scopes: resent.hookScopes })).toEqual([]);
  });

  it('removing a language status is a change at Channel × language, with no value left to hold', () => {
    const state = { ...scopeState(), languageRows: [{ productId: P1, channelId: CHANNEL, languageCode: 'pl-PL', status: 'active' as const }] };
    const removed = planProductScopeWrite(state, { channels: [{ channelId: CHANNEL, languageStatuses: [{ languageCode: 'pl-PL', status: { inherit: true } }] }] });
    expect(writer.project({ productId: P1, scopes: removed.hookScopes })).toEqual([
      { scope: `channel:${CHANNEL}/pl-PL`, after: { status: undefined }, changed: ['status'] },
    ]);
  });

  it('widens status to validation and writePermission, now that every writer of it is registered', () => {
    const status = PRODUCT_FIELD_SET.fields.find((field) => field.key === 'status')!;
    expect(status.accepts).toEqual(expect.arrayContaining(['label', 'help', 'position', 'hidden', 'readOnly', 'validation', 'writePermission']));
    // `audience` and `window` are composites: presentation only (D-300.35).
    for (const key of ['audience', 'window']) {
      const accepts = PRODUCT_FIELD_SET.fields.find((field) => field.key === key)!.accepts;
      expect(accepts, key).not.toContain('validation');
      expect(accepts, key).not.toContain('writePermission');
    }
  });
});

describe('the Identity section WP-P4 adopts widens nothing (T063, D-300.35, R-27.1)', () => {
  const accepts = (key: string): readonly string[] => PRODUCT_FIELD_SET.fields.find((field) => field.key === key)!.accepts;

  it('keeps type at label, help and position: required on create and fixed after it, so never hidden, locked or tightened', () => {
    expect([...accepts('type')].sort()).toEqual(['help', 'label', 'position']);
  });

  it('keeps attributeSetId presentation only, though every writer of it is registered: no case asks for a rule on it', () => {
    expect([...accepts('attributeSetId')].sort()).toEqual(['help', 'hidden', 'label', 'position', 'readOnly']);
    const writersOfSet = productFieldSetRegistration.writers.filter((writer) => writer.writes.includes('attributeSetId')).map((writer) => writer.on.action);
    expect(writersOfSet.length).toBeGreaterThan(0);
  });
});

describe('the Categories section WP-P5 adopts widens nothing (T063, D-300.35, R-27.1)', () => {
  const accepts = (key: string): readonly string[] => PRODUCT_FIELD_SET.fields.find((field) => field.key === key)!.accepts;

  it('keeps categories presentation only, though every writer of it is registered: no case asks for a rule on it', () => {
    expect([...accepts('categories')].sort()).toEqual(['help', 'hidden', 'label', 'position', 'readOnly']);
    const writersOfCategories = productFieldSetRegistration.writers.filter((writer) => writer.writes.includes('categories')).map((writer) => writer.on.action);
    expect(writersOfCategories.length).toBeGreaterThan(0);
  });
});

describe('the Media section WP-P6 adopts widens nothing (T063, D-300.35, D-300.81, R-27.1)', () => {
  const accepts = (key: string): readonly string[] => PRODUCT_FIELD_SET.fields.find((field) => field.key === key)!.accepts;

  it('keeps gallery and attachments at label, help, position and hidden: composites rendered as whole sections, never read-only or tightened', () => {
    for (const key of ['gallery', 'attachments']) {
      expect([...accepts(key)].sort(), key).toEqual(['help', 'hidden', 'label', 'position']);
      expect(accepts(key), key).not.toContain('readOnly');
      expect(accepts(key), key).not.toContain('validation');
      expect(accepts(key), key).not.toContain('writePermission');
    }
  });

  it('registers no writer of either: their writes are composite, ledgered as unregistered (D-300.35)', () => {
    for (const key of ['gallery', 'attachments']) {
      const writers = productFieldSetRegistration.writers.filter((writer) => writer.writes.includes(key as never)).map((writer) => writer.on.action);
      expect(writers, key).toEqual([]);
    }
  });
});

describe('the attribute family’s live members (T065e, WP-P7a, D-300.86)', () => {
  it('answers every attribute definition’s key, prefixed, read when asked and never before', async () => {
    let reads = 0;
    const registration = productFieldSetRegistrationWith(() => ({
      listAll: async () => {
        reads += 1;
        return [{ key: 'color' }, { key: 'size' }, { key: 'description_blocks' }];
      },
    }));
    expect(registration.set).toBe(productFieldSetRegistration.set);
    expect(registration.writers).toBe(productFieldSetRegistration.writers);
    expect(Object.keys(registration.familyMembers ?? {})).toEqual(['attributeValues.*']);
    expect(reads).toBe(0);
    expect(await registration.familyMembers!['attributeValues.*']!()).toEqual(['attributeValues.color', 'attributeValues.size', 'attributeValues.description_blocks']);
    expect(reads).toBe(1);
  });

});

describe('the attribute family’s server rules (T113, WP-P7b; D-300.35, D-300.88)', () => {
  const writer = (action: string) => productFieldSetRegistration.writers.find((candidate) => candidate.on.action === action)!;
  const FAMILY = 'attributeValues.*';

  /** Stored values of every shape: a scalar, a number, a boolean, a language map, a multiselect map, a blank map. */
  const ATTRIBUTES = {
    material: 'Steel',
    weight: 2.5,
    cordless: true,
    tagline: { 'en-US': 'Strong', 'pl-PL': 'Mocna', 'de-DE': '' },
    features: { 'en-US': ['led', 'brake'], 'pl-PL': ['led'], 'de-DE': null },
    blank: { 'en-US': '', 'pl-PL': null },
  };
  const FLAT = {
    'attributeValues.material': 'Steel',
    'attributeValues.weight': 2.5,
    'attributeValues.cordless': true,
    'attributeValues.tagline': ['Strong', 'Mocna'],
    'attributeValues.features': ['led', 'brake', 'led'],
    'attributeValues.blank': [],
  };
  const stored = (): Product => Object.assign(product(), { attributeValues: structuredClone(ATTRIBUTES) });

  it('widens attributeValues.* to validation, and to nothing else (D-300.38: never hidden or read-only)', () => {
    const accepts = PRODUCT_FIELD_SET.fields.find((field) => field.key === FAMILY)!.accepts;
    expect([...accepts].sort()).toEqual(['help', 'label', 'position', 'validation']);
  });

  it('every writer that writes a member lists the family: the update and the bulk item too', () => {
    const writersOfFamily = productFieldSetRegistration.writers.filter((candidate) => candidate.writes.includes(FAMILY)).map((candidate) => candidate.on.action);
    expect(writersOfFamily.sort()).toEqual(
      [
        'product.create',
        'product.update',
        'product.scoped_values.save',
        'product.scoped_values.import',
        PRODUCT_BULK_UPDATE_ITEM_ACTION,
        'product.duplicate',
        'product.scoped_values.copy_to_channels',
      ].sort(),
    );
  });

  it('the create and the duplicate project a language map as one flat array of its non-empty values', () => {
    const created = writer('product.create').project({ product: stored(), categoryIds: [] }) as { after: Record<string, unknown> };
    expect(Object.fromEntries(Object.entries(created.after).filter(([key]) => key.startsWith('attributeValues.')))).toEqual(FLAT);
    const [global] = writer('product.duplicate').project({ product: stored() as never, categoryIds: [], scopes: [] } satisfies ProductDuplicateHookData) as readonly FieldScopedProjection[];
    expect(Object.fromEntries(Object.entries(global!.after).filter(([key]) => key.startsWith('attributeValues.')))).toEqual(FLAT);
  });

  for (const action of [PRODUCT.update.action, PRODUCT_BULK_UPDATE_ITEM_ACTION]) {
    it(`${action} projects every member flat, and names as changed only the members changedAttributeKeys names`, () => {
      const projected = writer(action).project({
        product: stored(),
        changedFields: ['attributeValues', 'status'],
        changedAttributeKeys: ['features', 'tagline'],
      }) as { after: Record<string, unknown>; changed: readonly string[] };
      expect(projected.after).toMatchObject(FLAT);
      expect([...projected.changed].sort()).toEqual(['attributeValues.features', 'attributeValues.tagline', 'status']);
    });

    it(`${action} names no member when changedAttributeKeys is empty`, () => {
      const projected = writer(action).project({ product: stored(), changedFields: ['status'], changedAttributeKeys: [] }) as { changed: readonly string[] };
      expect(projected.changed).toEqual(['status']);
    });
  }

  it('the scoped writers, the duplicate’s copied scopes and the copy flatten a language map cell too, and drop an inherit', () => {
    const at = { level: 'channel', channelId: CHANNEL } as const;
    const scope: ProductScopedValuesHookScope = {
      scope: at,
      after: { 'attribute:tagline': { 'en-US': 'Strong', 'pl-PL': '' }, 'attribute:material': 'Stal', 'attribute:features': { inherit: true } },
      changedFields: ['attributeValues'],
    };
    for (const action of [PRODUCT.scopedValuesSave.action, PRODUCT.scopedValuesImport.action, 'product.scoped_values.copy_to_channels']) {
      const [only] = writer(action).project({ productId: P1, scopes: [scope] } satisfies ProductScopedValuesHookData) as readonly FieldScopedProjection[];
      expect(only!.after, action).toEqual({ 'attributeValues.tagline': ['Strong'], 'attributeValues.material': 'Stal', 'attributeValues.features': undefined });
    }
    const scopes = duplicateHookScopes([{ attributeKey: 'tagline', channelId: CHANNEL, languageCode: null, value: { 'en-US': 'Strong', 'pl-PL': null } }], []);
    const [, channel] = writer('product.duplicate').project({ product: stored() as never, categoryIds: [], scopes } satisfies ProductDuplicateHookData) as readonly FieldScopedProjection[];
    expect(channel!.after['attributeValues.tagline']).toEqual(['Strong']);
  });
});
