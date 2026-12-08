import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  PRODUCT_FIELD_SET,
  PRODUCT_HOOKABLE_ACTIONS,
  type FieldOverride,
  type ProductScopedValuesHookScope,
  type ScopeRef,
} from '@endora-commerce/contracts';
import type { Command, CommandActor, CommandBus } from '@endora-commerce/platform/commands';
import { sealedFormRegistry } from '@endora-commerce/test-kit/forms';
import { manifest } from '../../manifest.js';
import {
  PRODUCT_BULK_UPDATE_ITEM_ACTION,
  PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION,
  duplicateHookScopes,
  productCreateHookData,
  productDuplicateHookData,
  productUpdateHookData,
  scopedValuesHookScope,
} from '../commands/product-hook-data.js';
import { Product } from '../entities/product.entity.js';
import { productFieldSetRegistration } from './product-field-set.js';
import { planProductScopeWrite, type ProductScopeWriteState } from '../services/product-scopes.service.js';
import type { ScopedSavePlan } from '../services/scoped-values-save.service.js';
import { NO_PRODUCT_HIDDEN } from '../services/admin-product-visibility.js';
import { UrlKeyService, type UrlKeySideEffects } from '../services/url-key.service.js';

/**
 * `specs/193-admin-form-extensions/` WP-P2, T110 — invariant P-5 of
 * `contracts/product-editor-adoption.md` §2 (FR-045, FR-124, US10 scenario 3;
 * D-300.35, D-300.50, R-27.9).
 *
 * A deployment tightens the Content fields of the product field set, and
 * **every** registered writer of them is refused at **every** scope it writes:
 * the create and the update, both scoped writers, the duplicate — its copied
 * Channel and Channel × language overrides included — the copy to other
 * channels and the URL-key write. A tightened `urlKey` pattern binds the slug
 * the create and the duplicate derive. The duplicate names nothing as
 * changed, so a `writePermission` never stops it, while an update by an
 * operator without the permission is refused.
 *
 * WP-P3, T112 (D-300.36): the same for the Availability section's `status` —
 * a narrowed `options` binds the create, the update, both scoped writers, the
 * bulk edit's item, the duplicate's Global copy and the per-channel scopes
 * write (`product.scopes.update`) at Channel and Channel × language; a
 * `writePermission` on it is asked of a write that changes a status only.
 *
 * Composed the way `composeModules` composes it: `catalog`'s real field set,
 * writer registration and manifest, and a deployment override, sealed into a
 * form registry by the test kit's `sealedFormRegistry`; each writer's check is
 * the one the bus runs first in the action's `beforeCommit` phase, handed the hook data each Command supplies
 * (built by the Command's own builder; `product-field-set.test.ts` proves the
 * Commands supply it, and the duplicate's copied scopes are read on a real
 * database in `backend/test/contract/catalog/duplicate-field-rules.test.ts`).
 */

const P1 = '00000000-0000-4000-8000-0000001931a1';
const CHANNEL = '00000000-0000-4000-8000-0000001931c1';
const OTHER = '00000000-0000-4000-8000-0000001931c2';
const ADMIN: CommandActor = { actorAdminUserId: '00000000-0000-4000-8000-0000001931ad', impersonatedCustomerAccountId: null, kind: 'admin' } as CommandActor;

const CAP = 12;
/** The deployment caps a name at its ERP's length… */
const NAME_CAP: FieldOverride = { target: 'product.name', validation: { maxLength: CAP }, reason: 'The ERP holds 12 characters of a product name.' };
/** …a description likewise… */
const DESCRIPTION_CAP: FieldOverride = { target: 'product.description', validation: { maxLength: 40 }, reason: 'The ERP holds 40 characters of a description.' };
/** …and allows letters only in a URL key. */
const URL_LETTERS: FieldOverride = { target: 'product.urlKey', validation: { pattern: '^[a-z]+$' }, reason: 'The storefront router takes letters only.' };
/** Only a content manager renames a product. */
const NAME_GUARD: FieldOverride = { target: 'product.name', writePermission: 'catalog:configure', reason: 'Product names are set by the content team.' };

/** WP-P3: products go live through the ERP feed, never from the admin… */
const STATUS_INACTIVE_ONLY: FieldOverride = {
  target: 'product.status',
  validation: { options: ['inactive'] },
  reason: 'Products are activated by the ERP feed, never in the admin.',
};
/** …or only a catalogue manager publishes one. */
const STATUS_GUARD: FieldOverride = { target: 'product.status', writePermission: 'catalog:configure', reason: 'Only the catalogue manager publishes a product.' };

const LONG = 'Cordless drill 18V';
const LONG_TEXT = 'A cordless drill with two batteries, a charger and a case.';

const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'catalog', ...declaration }));

function ruled(overrides: readonly FieldOverride[], granted: readonly string[] = []) {
  const forms = sealedFormRegistry({
    permissionChecker: () => ({ hasPermission: async (_admin: string, code: string) => granted.includes(code) }) as never,
    writers: [{ moduleId: 'catalog', registration: productFieldSetRegistration }],
    fieldSets: [{ moduleId: 'catalog', set: PRODUCT_FIELD_SET }],
    adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'catalog', form })),
    formOverrides: overrides.map((override) => ({ moduleId: 'acme', override })),
    hookableActions,
    moduleDependencies: { catalog: [], acme: ['catalog'] },
    permissionCodes: [...(manifest.permissions ?? []).map((permission) => permission.code), 'catalog:configure'],
    origins: { catalog: 'core', acme: 'deployment' },
  });
  /** What the check answers the write: `null` when it lets it through, else the refusal. */
  return async (action: string, data: unknown, actor: CommandActor = ADMIN): Promise<{ statusCode?: number; code?: string; details?: unknown } | null> => {
    const check = forms.fieldRuleCheck(action);
    expect(check, `'${action}' has a field-rule check`).toBeDefined();
    try {
      await check!({ action, objectType: 'product', objectId: P1, data, actor, buyerSelfService: false });
      return null;
    } catch (error) {
      return error as { statusCode?: number; code?: string; details?: unknown };
    }
  };
}

function product(over: Partial<Product> = {}): Product {
  return Object.assign(new Product(), {
    id: P1,
    sku: 'SKU-1931',
    slug: 'drill',
    type: 'simple',
    status: 'inactive',
    name: 'Drill',
    description: 'A drill.',
    stockMode: null,
    visibility: 'public',
    attributeValues: {},
    allowedOrganizationIds: [],
    attributeSetId: null,
    returnable: true,
    publishFrom: null,
    publishUntil: null,
    createdAt: new Date('2026-11-30T00:00:00Z'),
    updatedAt: new Date('2026-11-30T00:00:00Z'),
    ...over,
  });
}

/** A scope's entry, as the scoped save's own builder makes it from a plan of `cells`. */
function savedAt(scope: ScopeRef, cells: Record<string, unknown>): ProductScopedValuesHookScope {
  const plan = {
    scope,
    cells: Object.entries(cells).map(([path, value]) => ({ path, family: 'value', field: path, op: { op: 'set', value }, bodyPath: [path] })),
    changedFields: Object.keys(cells),
  } as unknown as ScopedSavePlan;
  return scopedValuesHookScope(plan);
}

const GLOBAL: ScopeRef = { level: 'global' };
const AT_CHANNEL: ScopeRef = { level: 'channel', channelId: CHANNEL };
const AT_LOCALE: ScopeRef = { level: 'channel_language', channelId: CHANNEL, languageCode: 'pl-PL' };

/** The hook data `product.url_keys.update` supplies for `writes`, from its own Command. */
async function urlKeysData(globalKey: string | undefined, channelKeys: Array<{ channelId: string; languageCode?: string; key: string | null }>): Promise<unknown> {
  const commands: Array<Command<unknown>> = [];
  const bus = {
    run: async <R>(command: Command<R>): Promise<R> => {
      commands.push(command as Command<unknown>);
      throw new Error('captured');
    },
  };
  await new UrlKeyService(() => ({}) as EntityManager, {} as never, bus as unknown as CommandBus)
    .update(P1, { ...(globalKey === undefined ? {} : { globalKey }), channelKeys } as never, NO_PRODUCT_HIDDEN)
    .catch(() => undefined);
  const effects: UrlKeySideEffects = {
    changed: true,
    before: { slug: 'drill', keys: [], redirectsDeleted: [] },
    after: { slug: 'drill', keys: [], redirectsInserted: [] },
    issues: [],
  };
  return commands[0]!.hookData!(effects);
}

const refusedOn = (refusal: { details?: unknown } | null): string[] =>
  ((refusal?.details as Array<{ path: string; code: string }> | undefined) ?? []).map((detail) => `${detail.path}:${detail.code}`);

describe('P-5 — a tightened name binds every writer of it, at every scope it writes (US10 scenario 3, FR-124)', () => {
  const check = ruled([NAME_CAP, DESCRIPTION_CAP]);
  const name = (scope: ScopeRef, value: string) => ({ productId: P1, scopes: [savedAt(scope, { name: value })] });

  it('the create', async () => {
    expect(refusedOn(await check('product.create', productCreateHookData(product({ name: LONG }), [])))).toEqual(['name:too_long']);
    expect(await check('product.create', productCreateHookData(product({ name: 'Drill' }), []))).toBeNull();
  });

  it('the update', async () => {
    expect(refusedOn(await check('product.update', productUpdateHookData(product({ name: LONG }), ['name'], undefined, [])))).toEqual(['name:too_long']);
    // Not retroactive (D-300.11): a stored long name stays, and an edit of another field goes through.
    expect(await check('product.update', productUpdateHookData(product({ name: LONG }), ['status'], undefined, []))).toBeNull();
  });

  for (const action of [PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave.action, PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport.action]) {
    it(`${action}, at Global, Channel and Channel × language`, async () => {
      for (const scope of [GLOBAL, AT_CHANNEL, AT_LOCALE]) {
        expect(refusedOn(await check(action, name(scope, LONG))), scope.level).toEqual(['name:too_long']);
        expect(await check(action, name(scope, 'Wiertarka')), scope.level).toBeNull();
      }
    });
  }

  it('the copy to other channels, at each target scope', async () => {
    const copy = (value: string) => ({
      productId: P1,
      scopes: [savedAt({ level: 'channel_language', channelId: OTHER, languageCode: 'pl-PL' }, { name: value }), savedAt(AT_LOCALE, { name: value })],
    });
    expect(refusedOn(await check('product.scoped_values.copy_to_channels', copy(LONG)))).toEqual(['name:too_long', 'name:too_long']);
    expect(await check('product.scoped_values.copy_to_channels', copy('Wiertarka'))).toBeNull();
  });

  it('the duplicate, its "(copy)" Global name', async () => {
    const data = productDuplicateHookData(product({ name: 'Cordless (copy)' }), [], []);
    expect(refusedOn(await check('product.duplicate', data))).toEqual(['name:too_long']);
  });

  it('the duplicate, a copied Channel and Channel × language override of name and description (D-300.50)', async () => {
    const scopes = duplicateHookScopes(
      [
        { attributeKey: 'name', channelId: CHANNEL, languageCode: null, value: LONG },
        { attributeKey: 'description', channelId: CHANNEL, languageCode: 'pl-PL', value: LONG_TEXT },
      ],
      [],
    );
    const refusal = await check('product.duplicate', productDuplicateHookData(product({ name: 'Drill (copy)' }), [], scopes));
    expect(refusal).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(refusedOn(refusal)).toEqual(['name:too_long', 'description:too_long']);
    // A copy whose every value fits goes through.
    const fits = duplicateHookScopes([{ attributeKey: 'name', channelId: CHANNEL, languageCode: null, value: 'Drill Retail' }], []);
    expect(await check('product.duplicate', productDuplicateHookData(product({ name: 'Drill (copy)' }), [], fits))).toBeNull();
  });

  it('lists the writers of name it held, and they are every registered writer of it', () => {
    const writersOfName = productFieldSetRegistration.writers.filter((writer) => writer.writes.includes('name')).map((writer) => writer.on.action);
    expect(writersOfName.sort()).toEqual(
      [
        'product.create',
        'product.update',
        'product.scoped_values.save',
        'product.scoped_values.import',
        'product.duplicate',
        'product.scoped_values.copy_to_channels',
      ].sort(),
    );
    // The bulk edit writes no name.
    expect(writersOfName).not.toContain(PRODUCT_BULK_UPDATE_ITEM_ACTION);
  });
});

describe('P-5 — a tightened urlKey pattern binds every key write, the derived slug included (D-300.35, D-300.50)', () => {
  const check = ruled([URL_LETTERS]);

  it('the slug the create derives', async () => {
    expect(refusedOn(await check('product.create', productCreateHookData(product({ slug: 'cordless-drill' }), [])))).toEqual(['urlKey:pattern']);
    expect(await check('product.create', productCreateHookData(product({ slug: 'drill' }), []))).toBeNull();
  });

  it('the slug the duplicate derives', async () => {
    expect(refusedOn(await check('product.duplicate', productDuplicateHookData(product({ slug: 'drill-copy' }), [], [])))).toEqual(['urlKey:pattern']);
  });

  it('the scoped save, at each scope', async () => {
    for (const scope of [GLOBAL, AT_CHANNEL, AT_LOCALE]) {
      const data = { productId: P1, scopes: [savedAt(scope, { urlKey: 'drill-2' })] };
      expect(refusedOn(await check('product.scoped_values.save', data)), scope.level).toEqual(['urlKey:pattern']);
    }
  });

  it('the URL-key write, at Global and at Channel × language; removing a key is no value to hold', async () => {
    expect(refusedOn(await check('product.url_keys.update', await urlKeysData('drill-2', [])))).toEqual(['urlKey:pattern']);
    expect(refusedOn(await check('product.url_keys.update', await urlKeysData(undefined, [{ channelId: CHANNEL, languageCode: 'pl-PL', key: 'wiertarka-pl' }])))).toEqual([
      'urlKey:pattern',
    ]);
    expect(await check('product.url_keys.update', await urlKeysData('drill', [{ channelId: CHANNEL, key: null }]))).toBeNull();
  });
});

describe('P-5 — a writePermission on name asks the actor’s changes only (R-27.9)', () => {
  it('refuses an operator without it who renames, with 403; lets one holding it through', async () => {
    const without = ruled([NAME_GUARD]);
    expect(await without('product.update', productUpdateHookData(product({ name: 'Saw' }), ['name'], undefined, []))).toMatchObject({
      statusCode: 403,
      code: 'FIELD_WRITE_FORBIDDEN',
    });
    const holding = ruled([NAME_GUARD], ['catalog:configure']);
    expect(await holding('product.update', productUpdateHookData(product({ name: 'Saw' }), ['name'], undefined, []))).toBeNull();
  });

  it('never stops a duplicate: a copied name and the derived slug are no actor’s change', async () => {
    const without = ruled([NAME_GUARD]);
    const scopes = duplicateHookScopes([{ attributeKey: 'name', channelId: CHANNEL, languageCode: null, value: 'Drill Retail' }], []);
    expect(await without('product.duplicate', productDuplicateHookData(product({ name: 'Drill (copy)' }), [], scopes))).toBeNull();
  });

  it('asks it of the copy to other channels, which an operator chose', async () => {
    const without = ruled([NAME_GUARD]);
    const data = { productId: P1, scopes: [savedAt({ level: 'channel_language', channelId: OTHER, languageCode: 'pl-PL' }, { name: 'Wiertarka' })] };
    expect(await without('product.scoped_values.copy_to_channels', data)).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
  });
});

/** The product's scope rows before a scopes write: a member of `CHANNEL` (`pl-PL`) and `OTHER`, no override yet. */
function scopeState(): ProductScopeWriteState {
  return {
    productId: P1,
    productType: 'simple',
    globalWindow: { from: null, until: null },
    channelRows: [],
    languageRows: [],
    memberChannels: new Map([
      [CHANNEL, ['pl-PL']],
      [OTHER, ['pl-PL']],
    ]),
  };
}

/** The hook data `product.scopes.update` supplies for a `PATCH …/scopes` body, built by its own plan. */
const scopesWrite = (request: Parameters<typeof planProductScopeWrite>[1]) => ({ productId: P1, scopes: planProductScopeWrite(scopeState(), request).hookScopes });

describe('P-5 — a tightened status binds every writer of it, at every scope it writes (WP-P3, T112, D-300.35, D-300.36)', () => {
  const check = ruled([STATUS_INACTIVE_ONLY]);
  const status = (scope: ScopeRef, value: string) => ({ productId: P1, scopes: [savedAt(scope, { status: value })] });

  it('the create', async () => {
    expect(refusedOn(await check('product.create', productCreateHookData(product({ status: 'active' }), [])))).toEqual(['status:not_an_option']);
    expect(await check('product.create', productCreateHookData(product({ status: 'inactive' }), []))).toBeNull();
  });

  it('the update, and the bulk edit’s product write', async () => {
    for (const action of ['product.update', PRODUCT_BULK_UPDATE_ITEM_ACTION]) {
      expect(refusedOn(await check(action, productUpdateHookData(product({ status: 'active' }), ['status'], undefined, []))), action).toEqual(['status:not_an_option']);
      // Not retroactive (D-300.11): an active product keeps its status through an edit of another field.
      expect(await check(action, productUpdateHookData(product({ status: 'active' }), ['attributeSetId'], undefined, [])), action).toBeNull();
    }
  });

  for (const action of [PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave.action, PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport.action]) {
    it(`${action}, at Global, Channel and Channel × language`, async () => {
      for (const scope of [GLOBAL, AT_CHANNEL, AT_LOCALE]) {
        expect(refusedOn(await check(action, status(scope, 'active'))), scope.level).toEqual(['status:not_an_option']);
        expect(await check(action, status(scope, 'inactive')), scope.level).toBeNull();
      }
    });
  }

  it('the duplicate: its Global copy starts inactive, and copies no Channel status (163 Q1-d)', async () => {
    expect(await check('product.duplicate', productDuplicateHookData(product({ status: 'inactive' }), [], []))).toBeNull();
    expect(refusedOn(await check('product.duplicate', productDuplicateHookData(product({ status: 'active' }), [], [])))).toEqual(['status:not_an_option']);
  });

  it('the bulk scoped-status edit, under its own unhookable action (spec 193 FR-113), at Channel and at Channel × language', async () => {
    const atChannel = scopesWrite({ channels: [{ channelId: CHANNEL, status: 'active' }] });
    expect(refusedOn(await check(PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION, atChannel))).toEqual(['status:not_an_option']);
    const atLocale = scopesWrite({ channels: [{ channelId: OTHER, languageStatuses: [{ languageCode: 'pl-PL', status: 'active' }] }] });
    expect(refusedOn(await check(PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION, atLocale))).toEqual(['status:not_an_option']);
    expect(await check(PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION, scopesWrite({ channels: [{ channelId: CHANNEL, status: 'inactive' }] }))).toBeNull();
  });

  it('the scopes write, at Channel and at Channel × language', async () => {
    const atChannel = scopesWrite({ channels: [{ channelId: CHANNEL, status: 'active' }] });
    const refusal = await check('product.scopes.update', atChannel);
    expect(refusal).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(refusedOn(refusal)).toEqual(['status:not_an_option']);
    const atLocale = scopesWrite({ channels: [{ channelId: OTHER, languageStatuses: [{ languageCode: 'pl-PL', status: 'active' }] }] });
    expect(refusedOn(await check('product.scopes.update', atLocale))).toEqual(['status:not_an_option']);
    // A status the rule allows, and removing an override, go through.
    expect(await check('product.scopes.update', scopesWrite({ channels: [{ channelId: CHANNEL, status: 'inactive' }] }))).toBeNull();
    const withOverride = { ...scopeState(), languageRows: [{ productId: P1, channelId: CHANNEL, languageCode: 'pl-PL', status: 'active' as const }] };
    const removal = { productId: P1, scopes: planProductScopeWrite(withOverride, { channels: [{ channelId: CHANNEL, languageStatuses: [{ languageCode: 'pl-PL', status: { inherit: true } }] }] }).hookScopes };
    expect(await check('product.scopes.update', removal)).toBeNull();
  });

  it('lists the writers of status it held, and they are every registered writer of it', () => {
    const writersOfStatus = productFieldSetRegistration.writers.filter((writer) => writer.writes.includes('status')).map((writer) => writer.on.action);
    expect(writersOfStatus.sort()).toEqual(
      [
        'product.create',
        'product.update',
        'product.scoped_values.save',
        'product.scoped_values.import',
        PRODUCT_BULK_UPDATE_ITEM_ACTION,
        'product.duplicate',
        'product.scopes.update',
        PRODUCT_BULK_UPDATE_SCOPED_STATUS_ACTION,
      ].sort(),
    );
  });
});

describe('P-5 — a writePermission on status asks the actor’s changes only (WP-P3, R-27.9)', () => {
  it('refuses an operator without it who changes a channel status, with 403; lets one holding it through', async () => {
    const data = scopesWrite({ channels: [{ channelId: CHANNEL, status: 'active' }] });
    expect(await ruled([STATUS_GUARD])('product.scopes.update', data)).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(await ruled([STATUS_GUARD], ['catalog:configure'])('product.scopes.update', data)).toBeNull();
  });

  it('does not ask it of a scopes write that leaves the status alone: a window or an audience', async () => {
    const data = scopesWrite({
      channels: [{ channelId: CHANNEL, window: { from: '2026-12-01T00:00:00.000Z', until: null }, audience: { visibility: 'logged_in_only', allowedOrganizationIds: [] } }],
      global: { publishUntil: '2027-12-01T00:00:00.000Z' },
    });
    expect(await ruled([STATUS_GUARD])('product.scopes.update', data)).toBeNull();
  });

  it('never stops a duplicate, whose inactive start is no actor’s choice of status', async () => {
    expect(await ruled([STATUS_GUARD])('product.duplicate', productDuplicateHookData(product({ status: 'inactive' }), [], []))).toBeNull();
  });
});

/**
 * WP-P7b, T113 (D-300.35, D-300.88, D-300.89): a member of the attribute family is held like any
 * widened field. A deployment caps a text attribute and narrows its characters; each language's
 * value of a language-scoped member is held on its own, because every projection returns the map
 * as one flat array of its non-empty values. The rule names the member, never the family.
 */
describe('P-5 — a tightened attribute member binds every writer of the family, at every scope it writes (WP-P7b, T113)', () => {
  const TAGLINE_RULE: FieldOverride = {
    target: 'product.attributeValues.tagline',
    validation: { maxLength: CAP, pattern: '^[\\p{L} ]+$' },
    reason: 'The label printer holds 12 letters of a tagline.',
  };
  const TAGLINE_REQUIRED: FieldOverride = { target: 'product.attributeValues.tagline', validation: { required: true }, reason: 'Every product prints a tagline.' };
  const check = ruled([TAGLINE_RULE]);

  /** A language map: one language too long, one with a digit, one blank (which breaks nothing). */
  const TOO_LONG = { 'en-US': 'Strong', 'pl-PL': 'Mocna i lekka wiertarka', 'de-DE': '' };
  const PATTERN = { 'en-US': 'Strong', 'pl-PL': 'Mocna 2' };
  const FITS = { 'en-US': 'Strong', 'pl-PL': 'Mocna', 'de-DE': '' };
  const withTagline = (tagline: unknown) => product({ attributeValues: { tagline, material: 'Steel' } as never });
  const member = (scope: ScopeRef, value: unknown) => ({ productId: P1, scopes: [savedAt(scope, { 'attribute:tagline': value })] });

  it('the create', async () => {
    expect(refusedOn(await check('product.create', productCreateHookData(withTagline(TOO_LONG), [])))).toEqual(['attributeValues.tagline:too_long']);
    expect(refusedOn(await check('product.create', productCreateHookData(withTagline(PATTERN), [])))).toEqual(['attributeValues.tagline:pattern']);
    expect(await check('product.create', productCreateHookData(withTagline(FITS), []))).toBeNull();
  });

  it('the update and the bulk edit’s item, holding only the members they changed (D-300.11)', async () => {
    for (const action of ['product.update', PRODUCT_BULK_UPDATE_ITEM_ACTION]) {
      expect(refusedOn(await check(action, productUpdateHookData(withTagline(TOO_LONG), ['attributeValues'], undefined, ['tagline']))), action).toEqual([
        'attributeValues.tagline:too_long',
      ]);
      expect(refusedOn(await check(action, productUpdateHookData(withTagline(PATTERN), ['attributeValues'], undefined, ['tagline']))), action).toEqual([
        'attributeValues.tagline:pattern',
      ]);
      expect(await check(action, productUpdateHookData(withTagline(FITS), ['attributeValues'], undefined, ['tagline'])), action).toBeNull();
      // A stored tagline that breaks the rule stays editable in every other member and field.
      expect(await check(action, productUpdateHookData(withTagline(TOO_LONG), ['attributeValues', 'status'], undefined, ['material'])), action).toBeNull();
    }
  });

  for (const action of [PRODUCT_HOOKABLE_ACTIONS.scopedValuesSave.action, PRODUCT_HOOKABLE_ACTIONS.scopedValuesImport.action]) {
    it(`${action}, at Global, Channel and Channel × language`, async () => {
      for (const scope of [GLOBAL, AT_CHANNEL, AT_LOCALE]) {
        expect(refusedOn(await check(action, member(scope, 'Mocna i lekka wiertarka'))), scope.level).toEqual(['attributeValues.tagline:too_long']);
        expect(refusedOn(await check(action, member(scope, 'Mocna 2'))), scope.level).toEqual(['attributeValues.tagline:pattern']);
        expect(await check(action, member(scope, 'Mocna')), scope.level).toBeNull();
      }
      // A Global language map is held language by language.
      expect(refusedOn(await check(action, member(GLOBAL, TOO_LONG)))).toEqual(['attributeValues.tagline:too_long']);
    });
  }

  it('the copy to other channels, at each target scope', async () => {
    const copy = (value: string) => ({
      productId: P1,
      scopes: [savedAt({ level: 'channel_language', channelId: OTHER, languageCode: 'pl-PL' }, { 'attribute:tagline': value }), savedAt(AT_LOCALE, { 'attribute:tagline': value })],
    });
    expect(refusedOn(await check('product.scoped_values.copy_to_channels', copy('Mocna i lekka wiertarka')))).toEqual([
      'attributeValues.tagline:too_long',
      'attributeValues.tagline:too_long',
    ]);
    expect(await check('product.scoped_values.copy_to_channels', copy('Mocna'))).toBeNull();
  });

  it('the duplicate, its Global copy and a copied Channel × language override', async () => {
    expect(refusedOn(await check('product.duplicate', productDuplicateHookData(withTagline(PATTERN), [], [])))).toEqual(['attributeValues.tagline:pattern']);
    const scopes = duplicateHookScopes([{ attributeKey: 'tagline', channelId: CHANNEL, languageCode: 'pl-PL', value: 'Mocna i lekka wiertarka' }], []);
    expect(refusedOn(await check('product.duplicate', productDuplicateHookData(withTagline(FITS), [], scopes)))).toEqual(['attributeValues.tagline:too_long']);
    expect(await check('product.duplicate', productDuplicateHookData(withTagline(FITS), [], []))).toBeNull();
  });

  it('refuses required on a member when the forms are sealed: whether the attribute applies to a product is data (D-300.92)', () => {
    expect(() => ruled([TAGLINE_REQUIRED])).toThrow(/override-not-accepted/u);
    // A blank language breaks no bound: a member rule binds only the values the product holds.
    expect(() => ruled([TAGLINE_RULE])).not.toThrow();
  });

  it('lists the writers of the family it held, and they are every registered writer of it', () => {
    const writersOfFamily = productFieldSetRegistration.writers.filter((writer) => writer.writes.includes('attributeValues.*')).map((writer) => writer.on.action);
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

  it('refuses validation on the family’s own key at composition, naming the member remedy (D-300.89)', () => {
    expect(() => ruled([{ target: 'product.attributeValues.*', validation: { maxLength: CAP }, reason: 'Every attribute is short.' }])).toThrow(
      /override-not-accepted[\s\S]*attributeValues\.<code>/,
    );
  });
});
