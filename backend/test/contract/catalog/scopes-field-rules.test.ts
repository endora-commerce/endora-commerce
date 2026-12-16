import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, PRODUCT_FIELD_SET, type FieldOverride, type PatchProductScopesRequest } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../../../packages/modules/catalog/dist/manifest.js';
import { ProductScopesService } from '../../../../packages/modules/catalog/dist/backend/services/product-scopes.service.js';
import { CatalogAdminService, type CatalogEventBus } from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { CatalogBulkUpdateService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-update.service.js';
import { SYSTEM_PRODUCT_SCOPE } from '../../../../packages/modules/catalog/dist/backend/services/admin-product-visibility.js';
import { productFieldSetRegistration } from '../../../../packages/modules/catalog/dist/backend/forms/product-field-set.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * `specs/193-admin-form-extensions/` WP-P3, T112 (D-300.35, D-300.36, FR-113,
 * FR-124) — `product.scopes.update`, the Availability section's per-channel
 * write (`PATCH …/products/:id/scopes`; per product, the bulk scoped-status edit
 * runs the same write as `product.bulk_update.scoped_status` since
 * `specs/202-product-visibility-rules/` amended D-300.36), is a scoped writer of
 * the product field set's `status`, on a real database: a tightened status is held at Channel and at
 * Channel × language, and a refusal rolls the whole write back — no scope row,
 * no audit entry. A `writePermission` on status is asked of a write that
 * changes a status, and of no other.
 *
 * The bus is a real `CommandBus` whose command-hook registry consults a
 * `FormRegistry` sealed over `catalog`'s field set, writers and manifest and a
 * deployment override, as `composeModules` wires them.
 */

const INACTIVE_ONLY: FieldOverride = {
  target: 'product.status',
  validation: { options: ['inactive'] },
  reason: 'Products are activated by the ERP feed, never in the admin.',
};
const STATUS_GUARD: FieldOverride = { target: 'product.status', writePermission: 'catalog:configure', reason: 'Only the catalogue manager publishes a product.' };

describe('193 T112 — the scopes write holds a channel status to the field rules, at its scope', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;

  /** A real Command Bus whose field-rule check is sealed over `catalog`'s field set and `overrides`. */
  function busUnder(overrides: readonly FieldOverride[]): CommandBus {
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
    return new CommandBus(h.orm, h.auditLogService, new EventBus(), { hooks });
  }

  const membershipPort = (): SalesChannelMembershipPort =>
    (h.container as unknown as { resolve<T>(n: string): T }).resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');

  function scopesUnder(overrides: readonly FieldOverride[]): (productId: string, request: PatchProductScopesRequest) => Promise<unknown> {
    const service = new ProductScopesService(() => h.orm.em.fork(), membershipPort(), busUnder(overrides));
    // An operator's write: the field-rule check asks a `writePermission` of the admin actor.
    return (productId, request) => withSystemScopeActingFor(TEST_ADMIN_ID, '193 T112 scopes field rules', () => service.writeStatus(productId, request));
  }

  /**
   * The bulk edit as `catalog` composes it (`CatalogBulkUpdateService`), every Command of it on the
   * one rule-checked bus: each product's `product.bulk_update.item`, then its channel memberships,
   * then its scoped status through `product.bulk_update.scoped_status` (the scopes write under the
   * bulk edit's own action, `specs/202-product-visibility-rules/` amended D-300.36) — three writes,
   * each its own transaction.
   */
  function bulkUnder(overrides: readonly FieldOverride[]): CatalogBulkUpdateService {
    const em = (): EntityManager => h.orm.em.fork();
    const bus = busUnder(overrides);
    const membership = membershipPort();
    const catalogAdmin = new CatalogAdminService(em, new EventBus() as unknown as CatalogEventBus, h.auditLogService, membership, bus);
    return new CatalogBulkUpdateService(em, catalogAdmin, membership, h.auditLogService, new ProductScopesService(em, membership, bus));
  }

  const refusalOf = (promise: Promise<unknown>) =>
    promise.then(
      () => null,
      (caught: unknown) => caught as { statusCode?: number; code?: string; details?: unknown },
    );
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
  const auditsFor = async (productId: string, action = 'product.scopes.update'): Promise<number> =>
    Number((await fx.sql<{ n: string }>(`select count(*)::text as n from audit_log_entries where action = ? and object_id = ?`, [action, productId]))[0]!.n);
  const channelStatusAt = async (productId: string, channelId: string): Promise<string | null | undefined> =>
    (await fx.sql<{ status: string | null }>(`select status from product_channel_scopes where product_id = ? and sales_channel_id = ?`, [productId, channelId]))[0]
      ?.status;
  const isMember = async (productId: string, channelId: string): Promise<boolean> =>
    (await fx.sql(`select 1 from sales_channel_products where product_id = ? and sales_channel_id = ?`, [productId, channelId])).length > 0;
  const visibilityOf = async (productId: string): Promise<string | undefined> =>
    (await fx.sql<{ visibility: string }>(`select visibility from products where id = ?`, [productId]))[0]?.visibility;

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
  });

  afterAll(async () => {
    if (h) {
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  it('refuses a Channel status a tightened status does not allow, and writes nothing', async () => {
    const product = await fx.product({ channels: [channel] });
    const error = await refusalOf(scopesUnder([INACTIVE_ONLY])(product, { channels: [{ channelId: channel, status: 'active' }] }));
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(error!.details).toEqual([expect.objectContaining({ path: 'status', code: 'not_an_option' })]);
    expect(await channelStatus(product)).toBeUndefined();
    expect(await auditsFor(product)).toBe(0);
  });

  it('refuses a Channel × language status likewise, and the rest of the same request with it', async () => {
    const product = await fx.product({ channels: [channel] });
    const error = await refusalOf(
      scopesUnder([INACTIVE_ONLY])(product, {
        channels: [{ channelId: channel, returnable: false, languageStatuses: [{ languageCode: 'pl-PL', status: 'active' }] }],
      }),
    );
    expect(error).toMatchObject({ statusCode: 422, code: 'FIELD_RULE_VIOLATION' });
    expect(await languageStatus(product)).toBeUndefined();
    // The returnable flag beside it was rolled back too.
    expect(await channelStatus(product)).toBeUndefined();
    expect(await auditsFor(product)).toBe(0);
  });

  it('lets a status the rule allows through, with its audit entry', async () => {
    const product = await fx.product({ channels: [channel] });
    await scopesUnder([INACTIVE_ONLY])(product, { channels: [{ channelId: channel, status: 'inactive', languageStatuses: [{ languageCode: 'pl-PL', status: 'inactive' }] }] });
    expect(await channelStatus(product)).toBe('inactive');
    expect(await languageStatus(product)).toBe('inactive');
    expect(await auditsFor(product)).toBe(1);
  });

  it('asks a writePermission on status of an operator who changes a status, and not of one who changes a window', async () => {
    const product = await fx.product({ channels: [channel] });
    const write = scopesUnder([STATUS_GUARD]);
    const error = await refusalOf(write(product, { channels: [{ channelId: channel, status: 'active' }] }));
    expect(error).toMatchObject({ statusCode: 403, code: 'FIELD_WRITE_FORBIDDEN' });
    expect(await channelStatus(product)).toBeUndefined();
    await write(product, { channels: [{ channelId: channel, window: { from: '2026-12-01T00:00:00.000Z', until: null } }] });
    expect(await auditsFor(product)).toBe(1);
  });

  /**
   * Issue #2114 (follow-up of #2093) — the bulk edit of a channel status runs the scopes write per
   * product (as `product.bulk_update.scoped_status`), so a tightened status refuses that product's scope write and reports the product
   * failed; the other products still change. A bulk edit is not one write: what the same request
   * set before the scope write — the product's own fields (`product.bulk_update.item`) and its
   * channel memberships — is committed already and stays. Only the status write is rolled back.
   */
  describe('the bulk edit of a channel status (issue #2114)', () => {
    let second: string;

    beforeAll(async () => {
      second = await fx.channel(['pl-PL']);
    });

    const runBulk = (overrides: readonly FieldOverride[], productIds: string[], fields: Record<string, unknown>) =>
      withSystemScopeActingFor(TEST_ADMIN_ID, '2114 bulk scoped status under a field rule', () =>
        // Spec 202 (`202-product-visibility-rules`) — the operator's product read scope: unnarrowed here.
        bulkUnder(overrides).bulkUpdate(SYSTEM_PRODUCT_SCOPE, { productIds, fields } as never),
      );

    it('fails the product whose channel status the rule refuses, and keeps what the bulk edit wrote before it', async () => {
      const product = await fx.product({ channels: [channel] });
      const result = await runBulk([INACTIVE_ONLY], [product], {
        visibility: 'logged_in_only',
        salesChannels: { mode: 'add', channelIds: [second] },
        scopedStatus: { channelId: second, languageCode: null, value: 'active' },
      });

      expect(result.summary).toMatchObject({ succeeded: 0, failed: 1, total: 1 });
      expect(result.results[0]).toMatchObject({
        productId: product,
        status: 'failed',
        reason: 'validation_failed',
        details: { code: ERROR_CODES.FIELD_RULE_VIOLATION },
      });
      // The status write is rolled back: no scope row, no scope-write audit entry under either action.
      expect(await channelStatusAt(product, second)).toBeUndefined();
      expect(await auditsFor(product)).toBe(0);
      expect(await auditsFor(product, 'product.bulk_update.scoped_status')).toBe(0);
      // What committed before it stays: the product's own field and the channel membership.
      expect(await visibilityOf(product)).toBe('logged_in_only');
      expect(await auditsFor(product, 'product.bulk_update.item')).toBe(1);
      expect(await isMember(product, second)).toBe(true);
    });

    it('refuses a Channel × language status likewise, and changes the products the rule allows', async () => {
      const refused = await fx.product({ channels: [channel] });
      const allowed = await fx.product({ channels: [channel] });
      await scopesUnder([])(allowed, { channels: [{ channelId: channel, languageStatuses: [{ languageCode: 'pl-PL', status: 'active' }] }] });

      const toActive = await runBulk([INACTIVE_ONLY], [refused], { scopedStatus: { channelId: channel, languageCode: 'pl-PL', value: 'active' } });
      expect(toActive.results[0]).toMatchObject({ status: 'failed', details: { code: ERROR_CODES.FIELD_RULE_VIOLATION } });
      expect(await languageStatus(refused)).toBeUndefined();

      const toInactive = await runBulk([INACTIVE_ONLY], [refused, allowed], {
        scopedStatus: { channelId: channel, languageCode: 'pl-PL', value: 'inactive' },
      });
      expect(toInactive.summary).toMatchObject({ succeeded: 2, failed: 0 });
      expect(await languageStatus(refused)).toBe('inactive');
      expect(await languageStatus(allowed)).toBe('inactive');
    });
  });
});
