import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_FIELD_SET, type FieldOverride, type PatchProductScopesRequest } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import { EventBus } from '@endora-commerce/platform/events';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { manifest } from '../../../../packages/modules/catalog/dist/manifest.js';
import { ProductScopesService } from '../../../../packages/modules/catalog/dist/backend/services/product-scopes.service.js';
import { productFieldSetRegistration } from '../../../../packages/modules/catalog/dist/backend/forms/product-field-set.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * `specs/193-admin-form-extensions/` WP-P3, T112 (D-300.35, D-300.36, FR-113,
 * FR-124) — `product.scopes.update`, the Availability section's per-channel
 * write (`PATCH …/products/:id/scopes`, and per product the bulk scoped-status
 * edit), is a scoped rule-check-only writer of the product field set's
 * `status`, on a real database: a tightened status is held at Channel and at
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

  function scopesUnder(overrides: readonly FieldOverride[]): (productId: string, request: PatchProductScopesRequest) => Promise<unknown> {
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
    const bus = new CommandBus(h.orm, h.auditLogService, new EventBus(), { hooks });
    const membership = (h.container as unknown as { resolve<T>(n: string): T }).resolve<SalesChannelMembershipPort>('salesChannelMembershipPort');
    const service = new ProductScopesService(() => h.orm.em.fork(), membership, bus);
    // An operator's write: the field-rule check asks a `writePermission` of the admin actor.
    return (productId, request) => withSystemScopeActingFor(TEST_ADMIN_ID, '193 T112 scopes field rules', () => service.writeStatus(productId, request));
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
  const auditsFor = async (productId: string): Promise<number> =>
    Number(
      (await fx.sql<{ n: string }>(`select count(*)::text as n from audit_log_entries where action = 'product.scopes.update' and object_id = ?`, [productId]))[0]!.n,
    );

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
});
