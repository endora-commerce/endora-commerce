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
  PRESENTATION_OVERRIDES,
  PRODUCT_FIELD_SET,
  PRODUCT_FORMS,
  PRODUCT_HOOKABLE_ACTIONS as PRODUCT,
  createProductRequestSchema,
  scopedValueChangesSchema,
  type FieldDeclaration,
  type ProductScopedValuesHookData,
  type ProductScopedValuesHookScope,
  type SaveScopedValuesRequest,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { FieldScopedProjection } from '@endora-commerce/platform/kernel';
import { expectFieldSetMatchesSchemas, expectFieldSetWriters, type FieldSetSchemaPaths } from '@endora-commerce/test-kit/forms';
import { manifest } from '../../manifest.js';
import { PRODUCT_BULK_UPDATE_ITEM_ACTION, scopedValuesHookScope } from '../commands/product-hook-data.js';
import { scopedValuesSaveCommand, type ScopedValuesCommandDeps } from '../commands/scoped-values.commands.js';
import { Product } from '../entities/product.entity.js';
import { CatalogAdminService } from '../services/catalog-admin.service.js';
import { runScopedImport, type ScopedImportDeps } from '../services/scoped-values-import.js';
import type { ScopedSavePlan } from '../services/scoped-values-save.service.js';
import { PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK, productFieldSetRegistration } from './product-field-set.js';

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

function admin(bus: { run: CommandBus['run'] }): CatalogAdminService {
  return new CatalogAdminService(() => ({}) as EntityManager, { emit: () => undefined } as never, undefined, undefined, bus as unknown as CommandBus);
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

const SCOPES: ProductScopedValuesHookScope[] = [savedScope({ level: 'global' }), savedScope({ level: 'channel_language', channelId: CHANNEL, languageCode: 'pl-PL' })];

/**
 * A scoped Command after its run: the scopes it saved are what `run` collects, so its hook
 * data names none before it — the Command is the real one, handed the scopes its own builder
 * makes for a plan.
 */
function afterRun<T>(command: Command<T>, scopes: readonly ProductScopedValuesHookScope[]): Command<T> {
  return { ...command, hookData: (): ProductScopedValuesHookData => ({ productId: P1, scopes }) };
}

describe('PRODUCT_FIELD_SET agrees with the bodies that write it (FR-003)', () => {
  it('matches the admin create body and the editor’s scoped save, under the editor’s keys', () => {
    expectFieldSetMatchesSchemas(PRODUCT_FIELD_SET, { create: createProductRequestSchema, update: scopedValueChangesSchema }, { paths: WIRE_PATHS });
  });
});

describe('the writers catalog registers (T053, I-5, D-300.8)', () => {
  it('lists the four hookable actions and the bulk edit’s item write, which alone is rule-check-only', () => {
    expect(productFieldSetRegistration.set).toBe(PRODUCT_FIELD_SET);
    expect(
      productFieldSetRegistration.writers.map((writer) => [writer.on.action, writer.mode, writer.scoped === true, writer.ruleCheckOnly === true]),
    ).toEqual([
      ['product.create', 'create', false, false],
      ['product.update', 'update', false, false],
      ['product.scoped_values.save', 'update', true, false],
      ['product.scoped_values.import', 'update', true, false],
      ['product.bulk_update.item', 'update', false, true],
    ]);
    expect(productFieldSetRegistration.writers.slice(0, 4).map((writer) => writer.on)).toEqual(Object.values(PRODUCT));
  });

  it('keeps the bulk edit’s action module-local: not a published ref, not declared hookable (FR-113)', () => {
    expect(PRODUCT_BULK_UPDATE_ITEM_RULE_CHECK.action).toBe(PRODUCT_BULK_UPDATE_ITEM_ACTION);
    expect(Object.values(PRODUCT).map((ref) => ref.action)).not.toContain(PRODUCT_BULK_UPDATE_ITEM_ACTION);
    expect((manifest.hookableActions ?? []).map((declaration) => declaration.action)).not.toContain(PRODUCT_BULK_UPDATE_ITEM_ACTION);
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

    expectFieldSetWriters(productFieldSetRegistration, {
      'product.create': { command: created.commands.find((c) => c.action === PRODUCT.create.action)!, result: product() },
      'product.update': { command: updated.commands.find((c) => c.action === PRODUCT.update.action)!, result: product() },
      'product.scoped_values.save': {
        command: afterRun(scopedValuesSaveCommand({} as ScopedValuesCommandDeps, P1, body, undefined), SCOPES),
        result: scopedResult,
      },
      'product.scoped_values.import': {
        command: afterRun(imported.commands[0]!, SCOPES),
        result: { applied: 1, refused: [], urlKeys: [], changedFields: ['name'] },
      },
      'product.bulk_update.item': { command: bulk.commands.find((c) => c.action === PRODUCT_BULK_UPDATE_ITEM_ACTION)!, result: product() },
    });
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

/**
 * I-5 (`contracts/field-rules.md` §2): a server-enforced kind (`validation`, `requiredWhen`,
 * `writePermission`) is invited only on a field **every** bus writer of which is a registered
 * writer that projects it. Composition's `accepts-unenforceable` sees only whether *some*
 * registered writer lists the key, so the rest of the argument is the owner's, and it is held
 * here: the product writes on the Command Bus that are **not** registered writers, and the keys
 * each changes. While a field is in one of these lists, it accepts presentation kinds only.
 *
 * Measured on this branch (`packages/modules/catalog/src/backend/`). Registering any of them as a
 * rule-check-only writer (FR-113: it then supplies hook data) is what widens a field's `accepts`.
 */
const UNREGISTERED_WRITERS: Readonly<Record<string, readonly string[]>> = {
  // `CatalogAdminService.duplicateProduct` — a create that copies the row, its bridges and every
  // scoped value (feature 174 FR-119) and allocates a fresh global URL key.
  'product.duplicate': PRODUCT_FIELD_SET.fields.map((field) => field.key),
  // `scopedValuesCopyCommand` — name, description, a text attribute, gallery and attachment texts.
  'product.scoped_values.copy_to_channels': ['name', 'description', 'attributeValues.*', 'gallery', 'attachments'],
  // `ProductScopesService` — the per-channel rows: status, audience and publication window.
  'product.scopes.update': ['status', 'audience', 'window'],
  // `UrlKeyService` — the URL keys at every scope.
  'product.url_keys.update': ['urlKey'],
  // `GalleryService`, `AttachmentService` — the asset sets and their order.
  'product.media.update': ['gallery'],
  'gallery.create': ['gallery'],
  // `specs/192-organization-merge/` — the audience allow-lists name the merge survivor.
  'catalog.product.merge_reassign': ['audience'],
  // Neither carries a per-attribute diff in `ProductUpdateHookData` (`changedFields` names
  // `attributeValues` alone), so neither can project a family member's change.
  'product.update (attributeValues)': ['attributeValues.*'],
  'product.bulk_update.item (attributeValues)': ['attributeValues.*'],
};

describe('every field’s accepts is enforceable by its writers (I-5)', () => {
  const SERVER_KINDS = new Set(['validation', 'requiredWhen', 'writePermission']);

  it('invites a server-enforced kind on no field an unregistered bus write changes', () => {
    const unenforceable = (PRODUCT_FIELD_SET.fields as readonly FieldDeclaration[])
      .filter((field) => field.accepts.some((kind) => SERVER_KINDS.has(kind)) || field.writePermission !== undefined)
      .flatMap((field) =>
        Object.entries(UNREGISTERED_WRITERS)
          .filter(([, keys]) => keys.includes(field.key))
          .map(([writer]) => `${field.key} ← ${writer}`),
      );
    expect(unenforceable).toEqual([]);
  });

  it('so, on this branch, every field invites presentation kinds only', () => {
    const presentation = new Set<string>(PRESENTATION_OVERRIDES);
    expect(PRODUCT_FIELD_SET.fields.filter((field) => field.accepts.some((kind) => !presentation.has(kind))).map((field) => field.key)).toEqual([]);
  });

  it('lists in writes only keys of the field set, and a key a writer can change and projects', () => {
    const keys = new Set<string>(PRODUCT_FIELD_SET.fields.map((field) => field.key));
    for (const writer of productFieldSetRegistration.writers) {
      expect(writer.writes.filter((key) => !keys.has(key)), writer.on.action).toEqual([]);
    }
  });
});

describe('the manifest declares the field set, and no form yet (T055)', () => {
  it('lists PRODUCT_FIELD_SET in fieldSets', () => {
    expect(manifest.fieldSets).toEqual([PRODUCT_FIELD_SET]);
  });

  it('does not list product.edit in adminForms until a host renders it (WP-P2; check:admin-forms `unrendered-form`)', () => {
    expect(PRODUCT_FORMS.edit.id).toBe('product.edit');
    expect(manifest.adminForms ?? []).toEqual([]);
  });
});
