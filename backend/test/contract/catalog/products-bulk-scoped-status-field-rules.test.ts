import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PRODUCT_FIELD_SET, type BulkUpdateProductsRequest, type FieldOverride } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../../../packages/modules/catalog/dist/manifest.js';
import {
  CatalogAdminService,
  type CatalogEventBus,
} from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { CatalogBulkUpdateService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-update.service.js';
import { ProductScopesService } from '../../../../packages/modules/catalog/dist/backend/services/product-scopes.service.js';
import { productFieldSetRegistration } from '../../../../packages/modules/catalog/dist/backend/forms/product-field-set.js';
import { SYSTEM_PRODUCT_SCOPE } from '../../../../packages/modules/catalog/dist/backend/services/admin-product-visibility.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * `specs/193-admin-form-extensions/` FR-113, T112 (D-300.36), on the branch of
 * `specs/202-product-visibility-rules/` — after the merge of master the bulk edit's per-product
 * channel status runs under its own unhookable action, `product.bulk_update.scoped_status`
 * (`writeStatusForBulkEdit`), registered as a scoped rule-check-only writer of the product field set's `status` and listed in the catalog
 * manifest's `ruleCheckActions`. The field-rule check is dispatched on the action name, so this
 * file proves, on a real database and through the bulk run itself, that a declared rule on
 * `status` still holds the bulk scoped status:
 *
 * - a `scopedStatus` the rule refuses fails per product with `FIELD_RULE_VIOLATION` (and a
 *   `writePermission` the operator lacks with `FIELD_WRITE_FORBIDDEN`), at Channel and at
 *   Channel × language; the scope row is not written and no scope audit entry is left; the run
 *   reports it in its results and summary, and the other products of the run are judged on their own;
 * - a `scopedStatus` the rule allows is written;
 * - the single `PATCH …/products/:id/scopes` write (`ProductScopesService.apply`) is held to the
 *   same rule.
 *
 * The bus is a real `CommandBus` whose command-hook registry consults a `FormRegistry` sealed over
 * catalog's field set, writers, hookable and rule-check actions and a deployment override, as
 * `composeModules` wires them (the harness of `scopes-field-rules.test.ts`).
 */

const INACTIVE_ONLY: FieldOverride = {
  target: 'product.status',
  validation: { options: ['inactive'] },
  reason: 'Products are activated by the ERP feed, never in the admin.',
};
const STATUS_GUARD: FieldOverride = { target: 'product.status', writePermission: 'catalog:configure', reason: 'Only the catalogue manager publishes a product.' };

interface Outcome {
  productId: string;
  status: string;
  reason?: string;
  details?: { code?: string };
  changedFields?: string[];
}

describe('193-admin-form-extensions FR-113 — the bulk scoped status is held to the field rules on status, per product', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string; // pl-PL, en-US
  let elsewhere: string; // pl-PL — the outsider's only channel

  function composedUnder(overrides: readonly FieldOverride[]) {
    const hookableActions = (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'catalog', ...declaration }));
    const forms = new FormRegistry({ permissionChecker: () => ({ hasPermission: async () => false }) as never });
    forms.registerFieldSets('catalog', [productFieldSetRegistration]);
    forms.seal({
      fieldSets: [{ moduleId: 'catalog', set: PRODUCT_FIELD_SET }],
      adminForms: (manifest.adminForms ?? []).map((form) => ({ moduleId: 'catalog', form })),
      formOverrides: overrides.map((override) => ({ moduleId: 'acme', override })),
      inputControls: [],
      hookableActions,
      ruleCheckActions: (manifest.ruleCheckActions ?? []).map((action) => ({ moduleId: 'catalog', action })),
      moduleDependencies: { catalog: [], acme: ['catalog'] },
      permissionCodes: [...(manifest.permissions ?? []).map((permission) => permission.code), 'catalog:configure'],
      origins: { catalog: 'core', acme: 'deployment' },
      installedPackageNames: {},
    });
    const hooks = sealedCommandHookRegistry({ hookableActions, moduleDependencies: { catalog: [], acme: ['catalog'] }, hooks: [] });
    hooks.useFieldRuleCheck(forms);
    const em = (): EntityManager => h.orm.em.fork();
    const events = new EventBus();
    const bus = new CommandBus(h.orm, h.auditLogService, events, { hooks });
    const membership = (h.container as unknown as { resolve<T>(n: string): T }).resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
    const catalogAdmin = new CatalogAdminService(em, events as CatalogEventBus, h.auditLogService, membership, bus);
    const scopes = new ProductScopesService(em, membership, bus);
    const bulkUpdate = new CatalogBulkUpdateService(em, catalogAdmin, membership, h.auditLogService, scopes);
    // An operator's write: the field-rule check asks a `writePermission` of the admin actor.
    const asAdmin = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(TEST_ADMIN_ID, '193 FR-113 bulk scoped status field rules', fn);
    return {
      bulk: (productIds: string[], scopedStatus: NonNullable<BulkUpdateProductsRequest['fields']['scopedStatus']>) =>
        asAdmin(() => bulkUpdate.bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds, fields: { scopedStatus } })),
      patch: (productId: string, status: 'active' | 'inactive') =>
        asAdmin(() => scopes.apply(productId, { channels: [{ channelId: channel, status }] })),
    };
  }

  const outcomeOf = (results: readonly Outcome[], productId: string): Outcome | undefined => results.find((r) => r.productId === productId);
  const channelStatus = async (productId: string): Promise<string | null | undefined> =>
    (await fx.sql<{ status: string | null }>(`select status from product_channel_scopes where product_id = ? and sales_channel_id = ?`, [productId, channel]))[0]
      ?.status;
  const languageStatus = async (productId: string): Promise<string | undefined> =>
    (
      await fx.sql<{ status: string }>(
        `select status from product_channel_language_scopes where product_id = ? and sales_channel_id = ? and language_code = 'pl-PL'`,
        [productId, channel],
      )
    )[0]?.status;
  const auditsFor = async (productId: string, action: string): Promise<number> =>
    Number(
      (await fx.sql<{ n: string }>(`select count(*)::text as n from audit_log_entries where action = ? and object_id = ?`, [action, productId]))[0]!.n,
    );
  const bulkAudits = (productId: string) => auditsFor(productId, 'product.bulk_update.scoped_status');

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    elsewhere = await fx.channel(['pl-PL']);
  });

  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('refuses a Channel scopedStatus the rule does not allow, per product: FIELD_RULE_VIOLATION, nothing written, the run reports it', async () => {
    const violators = [await fx.product({ channels: [channel] }), await fx.product({ channels: [channel] })];
    const outsider = await fx.product({ channels: [elsewhere] });
    const run = await composedUnder([INACTIVE_ONLY]).bulk([...violators, outsider], { channelId: channel, languageCode: null, value: 'active' });

    for (const id of violators) {
      expect(outcomeOf(run.results, id)).toMatchObject({
        status: 'failed',
        reason: 'validation_failed',
        details: { code: 'FIELD_RULE_VIOLATION' },
      });
      expect(await channelStatus(id)).toBeUndefined();
      expect(await bulkAudits(id)).toBe(0);
    }
    // Each product is judged on its own: the outsider is skipped for its scope, not for the rule.
    expect(outcomeOf(run.results, outsider)).toMatchObject({ status: 'skipped', reason: 'scope_invalid' });
    expect(run.summary).toEqual({ succeeded: 0, skipped: 1, failed: 2, total: 3 });
  });

  it('refuses a Channel × language scopedStatus likewise', async () => {
    const product = await fx.product({ channels: [channel] });
    const run = await composedUnder([INACTIVE_ONLY]).bulk([product], { channelId: channel, languageCode: 'pl-PL', value: 'active' });
    expect(run.results).toEqual([
      expect.objectContaining({ productId: product, status: 'failed', reason: 'validation_failed', details: expect.objectContaining({ code: 'FIELD_RULE_VIOLATION' }) }),
    ]);
    expect(await languageStatus(product)).toBeUndefined();
    expect(await bulkAudits(product)).toBe(0);
  });

  it('writes a scopedStatus the rule allows, at Channel and at Channel × language, with its audit entry', async () => {
    const [atChannel, atLanguage] = [await fx.product({ channels: [channel] }), await fx.product({ channels: [channel] })];
    const write = composedUnder([INACTIVE_ONLY]);
    const channelRun = await write.bulk([atChannel], { channelId: channel, languageCode: null, value: 'inactive' });
    expect(channelRun.results).toEqual([{ productId: atChannel, status: 'succeeded', changedFields: ['scopedStatus'] }]);
    const languageRun = await write.bulk([atLanguage], { channelId: channel, languageCode: 'pl-PL', value: 'inactive' });
    expect(languageRun.results).toEqual([{ productId: atLanguage, status: 'succeeded', changedFields: ['scopedStatus'] }]);
    expect(await channelStatus(atChannel)).toBe('inactive');
    expect(await languageStatus(atLanguage)).toBe('inactive');
    expect(await bulkAudits(atChannel)).toBe(1);
    expect(await bulkAudits(atLanguage)).toBe(1);
  });

  it('refuses a scopedStatus the operator may not write with FIELD_WRITE_FORBIDDEN, per product, writing nothing', async () => {
    const product = await fx.product({ channels: [channel] });
    const run = await composedUnder([STATUS_GUARD]).bulk([product], { channelId: channel, languageCode: null, value: 'inactive' });
    expect(run.results).toEqual([
      expect.objectContaining({ productId: product, status: 'failed', reason: 'validation_failed', details: expect.objectContaining({ code: 'FIELD_WRITE_FORBIDDEN' }) }),
    ]);
    expect(run.summary).toMatchObject({ succeeded: 0, failed: 1 });
    expect(await channelStatus(product)).toBeUndefined();
    expect(await bulkAudits(product)).toBe(0);
  });

  it('holds the single PATCH scopes write to the same rule', async () => {
    const product = await fx.product({ channels: [channel] });
    const write = composedUnder([INACTIVE_ONLY]);
    const error = await write.patch(product, 'active').then(
      () => null,
      (caught: unknown) => caught as { statusCode?: number; code?: string },
    );
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(await channelStatus(product)).toBeUndefined();
    expect(await auditsFor(product, 'product.scopes.update')).toBe(0);
    await write.patch(product, 'inactive');
    expect(await channelStatus(product)).toBe('inactive');
  });
});
