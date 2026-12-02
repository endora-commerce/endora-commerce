import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_FIELD_SET, type CreateProductRequest, type FieldOverride, type UpdateProductRequest } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../../../packages/modules/catalog/dist/manifest.js';
import { CatalogAdminService, type CatalogEventBus } from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { productFieldSetRegistration } from '../../../../packages/modules/catalog/dist/backend/forms/product-field-set.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { createAttributeFixture } from '../../helpers/seed-catalog.js';

/**
 * `specs/193-admin-form-extensions/` WP-P7b, T113 (D-300.35, D-300.88, FR-045, FR-124) — the
 * product update and the bulk edit's item hold a deployment's rule on one attribute, on a real
 * database: an update that changes the attribute to a value the rule refuses is
 * `422 FIELD_RULE_VIOLATION` at `attributeValues.<code>`, and the whole write rolls back — no value,
 * no audit entry. An update of another attribute, or of another field, leaves a stored value that
 * breaks the rule alone (D-300.11): `changedAttributeKeys` names only what moved.
 *
 * D-300.92: a member rule binds only a value the record holds. A product whose attribute set lacks
 * the attribute holds none, so its create — by the admin `POST` or the API-key upsert — and its
 * duplicate pass a length cap and a pattern on that attribute; `required` on a member, which would
 * refuse them, is refused when the forms are sealed.
 *
 * The bus is a real `CommandBus` whose command-hook registry consults a `FormRegistry` sealed over
 * `catalog`'s field set, writers and manifest and a deployment override, as `composeModules` wires
 * them.
 */

describe('193 T113 — the update and the bulk item hold a tightened attribute, and only the attributes they change', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let tagline: string;
  let material: string;
  let isbn: string;
  const created: string[] = [];

  function serviceUnder(overrides: readonly FieldOverride[]): CatalogAdminService {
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
      permissionCodes: (manifest.permissions ?? []).map((permission) => permission.code),
      origins: { catalog: 'core', acme: 'deployment' },
      installedPackageNames: {},
    });
    const hooks = sealedCommandHookRegistry({ hookableActions, moduleDependencies: { catalog: [], acme: ['catalog'] }, hooks: [] });
    hooks.useFieldRuleCheck(forms);
    const events = new EventBus();
    const bus = new CommandBus(h.orm, h.auditLogService, events, { hooks });
    const attributeRead = (h.container as unknown as { resolve<T>(name: string): T }).resolve<unknown>('catalogAttributeReadPort');
    return new CatalogAdminService(() => h.orm.em.fork(), events as CatalogEventBus, h.auditLogService, undefined, bus, attributeRead as never);
  }

  const asOperator = <T>(write: () => Promise<T>): Promise<T> => withSystemScopeActingFor(TEST_ADMIN_ID, '193 T113 attribute field rules', write);
  const refusalOf = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (caught: unknown) => caught as { statusCode?: number; code?: string; details?: unknown },
    );
  const valuesOf = async (productId: string): Promise<Record<string, unknown>> =>
    (await fx.sql<{ attribute_values: Record<string, unknown> }>(`select attribute_values from products where id = ?`, [productId]))[0]!.attribute_values;
  const auditsFor = async (productId: string, action: string): Promise<number> =>
    Number((await fx.sql<{ n: string }>(`select count(*)::text as n from audit_log_entries where action = ? and object_id = ?`, [action, productId]))[0]!.n);

  const rule = (): FieldOverride => ({
    target: `product.attributeValues.${tagline}`,
    validation: { maxLength: 12, pattern: '^[\\p{L} ]+$' },
    reason: 'The label printer holds 12 letters of a tagline.',
  });

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    tagline = await fx.attribute({ key: 'tagline', valueType: 'string' });
    material = await fx.attribute({ key: 'material', valueType: 'string' });
    // An attribute outside the fixture's set, which holds `tagline` and `material` only.
    isbn = `isbn_${fx.run.replace(/-/g, '')}`;
    await createAttributeFixture(h.orm.em.fork(), { key: isbn, label: { 'en-US': 'ISBN' }, labelDefault: 'ISBN', valueType: 'string' as never });
  });

  afterAll(async () => {
    if (h) {
      for (const id of created) await fx.sql(`delete from products where id = ?`, [id]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  for (const [action, write] of [
    ['product.update', (service: CatalogAdminService, id: string, req: UpdateProductRequest) => service.updateProductAudited(id, req)],
    ['product.bulk_update.item', (service: CatalogAdminService, id: string, req: UpdateProductRequest) => service.updateProductForBulkEdit(id, req)],
  ] as const) {
    it(`${action}: refuses a changed attribute the rule does not allow, at attributeValues.<code>, and writes nothing`, async () => {
      const product = await fx.product({ attributeValues: { [tagline]: 'Strong' } });
      const service = serviceUnder([rule()]);
      for (const [value, code] of [
        ['Strong and very light', 'too_long'],
        ['Mocna 2', 'pattern'],
      ] as const) {
        const error = await refusalOf(asOperator(() => write(service, product, { attributeValues: { [tagline]: value } } as UpdateProductRequest)));
        expect(error, value).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
        expect(error!.details, value).toEqual([expect.objectContaining({ path: `attributeValues.${tagline}`, code })]);
      }
      expect((await valuesOf(product))[tagline]).toBe('Strong');
      expect(await auditsFor(product, action)).toBe(0);
    });

    it(`${action}: lets an allowed value through, and leaves a stored value that breaks the rule alone while another attribute changes`, async () => {
      const product = await fx.product({ attributeValues: { [tagline]: 'Stored before the rule 42', [material]: 'Steel' } });
      const service = serviceUnder([rule()]);
      await asOperator(() => write(service, product, { attributeValues: { [material]: 'Aluminium' } } as UpdateProductRequest));
      expect(await valuesOf(product)).toMatchObject({ [tagline]: 'Stored before the rule 42', [material]: 'Aluminium' });
      await asOperator(() => write(service, product, { status: 'inactive' } as UpdateProductRequest));
      await asOperator(() => write(service, product, { attributeValues: { [tagline]: 'Mocna' } } as UpdateProductRequest));
      expect((await valuesOf(product))[tagline]).toBe('Mocna');
      expect(await auditsFor(product, action)).toBe(3);
    });
  }

  describe('D-300.92 — a member rule on an attribute the product’s set lacks', () => {
    const isbnRule = (): FieldOverride => ({
      target: `product.attributeValues.${isbn}`,
      validation: { maxLength: 13, pattern: '^[0-9]+$' },
      reason: 'An ISBN is 13 digits.',
    });
    const setOf = async (productId: string): Promise<string> =>
      (await fx.sql<{ attribute_set_id: string }>(`select attribute_set_id from products where id = ?`, [productId]))[0]!.attribute_set_id;
    const body = (sku: string, attributeSetId: string) =>
      ({
        sku,
        type: 'simple',
        name: 'Drill without an ISBN',
        description: null,
        categoryIds: [],
        attributeSetId,
        attributeValues: { [tagline]: 'Strong' },
        visibility: 'public',
        status: 'active',
      }) as unknown as CreateProductRequest;

    it('lets the admin create, the API-key upsert create and the duplicate through', async () => {
      const source = await fx.product({ attributeValues: { [tagline]: 'Strong' } });
      const attributeSetId = await setOf(source);
      const service = serviceUnder([isbnRule()]);

      // The admin `POST`: the route's call, with its audit context.
      const posted = await asOperator(() =>
        service.createProduct(body(`D30092-${fx.run}-post`, attributeSetId), { actorAdminUserId: TEST_ADMIN_ID, impersonatedCustomerAccountId: null }),
      );
      created.push(posted.id);
      // The API-key upsert of a new SKU: the route's call, with no audit context.
      const upserted = await withSystemScope('193 D-300.92 api-key upsert', () => service.createProduct(body(`D30092-${fx.run}-put`, attributeSetId)));
      created.push(upserted.id);
      const copy = await withSystemScope('193 D-300.92 duplicate', () => service.duplicateProduct(source));
      created.push(copy.id);

      for (const id of [posted.id, upserted.id, copy.id]) {
        expect(await setOf(id), id).toBe(attributeSetId);
        expect(await valuesOf(id), id).not.toHaveProperty(isbn);
      }
    });

    it('refuses `required` on the member when the forms are sealed', () => {
      expect(() => serviceUnder([{ ...isbnRule(), validation: { required: true, maxLength: 13 } }])).toThrow(/override-not-accepted/u);
    });
  });
});
