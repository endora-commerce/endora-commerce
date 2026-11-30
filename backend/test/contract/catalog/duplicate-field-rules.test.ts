import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_FIELD_SET, type FieldOverride } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../../../packages/modules/catalog/dist/manifest.js';
import { CatalogAdminService, type CatalogEventBus } from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { productFieldSetRegistration } from '../../../../packages/modules/catalog/dist/backend/forms/product-field-set.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * `specs/193-admin-form-extensions/` WP-P2, T110 (D-300.35, D-300.50, FR-045,
 * FR-124) — `product.duplicate` is a scoped rule-check-only `create` writer of
 * the product field set, on a real database: what the duplicate **copied** at
 * Channel and Channel × language, read back on its own transaction, is held to
 * a deployment's tightened rules at its own scope. A refusal rolls the whole
 * copy back — no product, no audit entry.
 *
 * The bus is a real `CommandBus` whose command-hook registry consults a
 * `FormRegistry` sealed over `catalog`'s field set, writers and manifest and a
 * deployment override, as `composeModules` wires them.
 */

const NAME_CAP: FieldOverride = { target: 'product.name', validation: { maxLength: 12 }, reason: 'The ERP holds 12 characters of a product name.' };
const DESCRIPTION_CAP: FieldOverride = { target: 'product.description', validation: { maxLength: 24 }, reason: 'The ERP holds 24 characters of a description.' };
const NAME_GUARD: FieldOverride = { target: 'product.name', writePermission: 'catalog:configure', reason: 'Product names are set by the content team.' };

describe('193 T110 — the duplicate holds every copied value to the field rules, at its scope', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  const copies: string[] = [];

  function duplicateUnder(overrides: readonly FieldOverride[]): (id: string) => Promise<{ id: string; sku: string }> {
    const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'catalog', ...declaration }));
    const forms = new FormRegistry({ permissionChecker: () => ({ hasPermission: async () => false }) as never });
    forms.registerFieldSets('catalog', [productFieldSetRegistration]);
    forms.seal({
      fieldSets: [{ moduleId: 'catalog', set: PRODUCT_FIELD_SET }],
      adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'catalog', form })),
      formOverrides: overrides.map((override) => ({ moduleId: 'acme', override })),
      inputControls: [],
      hookableActions,
      moduleDependencies: { catalog: [], acme: ['catalog'] },
      permissionCodes: [...(manifest.permissions ?? []).map((permission) => permission.code), 'catalog:configure'],
      origins: { catalog: 'core', acme: 'deployment' },
      installedPackageNames: {},
    });
    const hooks = sealedCommandHookRegistry({ hookableActions, moduleDependencies: { catalog: [], acme: ['catalog'] }, hooks: [] });
    hooks.useFieldRuleCheck(forms);
    const events = new EventBus();
    const bus = new CommandBus(h.orm, h.auditLogService, events, { hooks });
    const service = new CatalogAdminService(() => h.orm.em.fork(), events as CatalogEventBus, h.auditLogService, undefined, bus);
    return (id) => withSystemScope('193 T110 duplicate field rules', () => service.duplicateProduct(id));
  }

  const productsWithSkuLike = async (sku: string): Promise<number> =>
    (await fx.sql<{ n: string }>(`select count(*)::text as n from products where sku like ?`, [`${sku}-copy%`]))[0]!.n === '0' ? 0 : 1;
  const auditsFor = async (sourceId: string): Promise<number> =>
    Number(
      (
        await fx.sql<{ n: string }>(
          `select count(*)::text as n from audit_log_entries where action = 'product.duplicate' and state_after->>'sourceProductId' = ?`,
          [sourceId],
        )
      )[0]!.n,
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
  });

  afterAll(async () => {
    if (h) {
      for (const id of copies) await fx.sql(`delete from products where id = ?`, [id]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('refuses a copy whose copied Channel name override breaks a tightened name, and writes nothing', async () => {
    const source = await fx.product({ channels: [channel], name: 'Drill' });
    await fx.save(source, { channelId: channel }, { name: 'Cordless drill 18V' });
    const sku = (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [source]))[0]!.sku;

    const error = await duplicateUnder([NAME_CAP])(source).then(
      () => null,
      (caught: unknown) => caught as { statusCode?: number; code?: string; details?: unknown },
    );
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error!.details).toEqual([expect.objectContaining({ path: 'name', code: 'too_long' })]);
    // The Command rolled back: no copy, no audit entry.
    expect(await productsWithSkuLike(sku)).toBe(0);
    expect(await auditsFor(source)).toBe(0);
  });

  it('refuses a copied Channel × language description override over a tightened description', async () => {
    const source = await fx.product({ channels: [channel], name: 'Saw', description: 'Short.' });
    await fx.save(source, { channelId: channel, languageCode: 'pl-PL' }, { description: 'Piła ręczna z wymiennym ostrzem i etui.' });
    const error = await duplicateUnder([DESCRIPTION_CAP])(source).then(
      () => null,
      (caught: unknown) => caught as { statusCode?: number; details?: unknown },
    );
    expect(error).toMatchObject({ statusCode: 422 });
    expect(error!.details).toEqual([expect.objectContaining({ path: 'description', code: 'too_long' })]);
  });

  it('lets a copy through when every copied value fits, and never asks a name guard of it', async () => {
    const source = await fx.product({ channels: [channel], name: 'Drill' });
    await fx.save(source, { channelId: channel }, { name: 'Drill Retail' });
    const copy = await duplicateUnder([NAME_CAP, NAME_GUARD])(source);
    copies.push(copy.id);
    expect(copy.id).not.toBe(source);
    expect(await auditsFor(source)).toBe(1);
    // The copy holds the override it was held to.
    const [override] = await fx.sql<{ value: { v: string } }>(
      `select value from product_value_overrides where product_id = ? and attribute_key = 'name' and channel_id = ? and language_code is null`,
      [copy.id, channel],
    );
    expect(override?.value.v).toBe('Drill Retail');
  });
});
