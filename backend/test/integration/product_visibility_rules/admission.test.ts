import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogProductCommandPort, FieldPath } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CatalogAdminService, type CatalogEventBus } from '../../../../packages/modules/catalog/dist/backend/services/catalog-admin.service.js';
import { CatalogBulkUpdateService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-bulk-update.service.js';
import { BulkOperationService } from '../../../../packages/modules/catalog/dist/backend/services/bulk-operation.service.js';
import { ProductScopesService } from '../../../../packages/modules/catalog/dist/backend/services/product-scopes.service.js';
import { SYSTEM_PRODUCT_SCOPE } from '../../../../packages/modules/catalog/dist/backend/services/admin-product-visibility.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { createImportProfile } from '../../helpers/import-profile.js';
import { attachRuleBySql, clearWebsiteRules, isMember, membershipPort, websiteRules } from './website-rule-fixtures.js';

/**
 * Spec 202 T068 — the reactivation `beforeCommit` hooks on every catalog Command T049 declares
 * (FR-092, FR-093, FR-059, FR-079; US4-3, US4-6, SC-005; owner H2 A, Q1 A, N2, N3, N5).
 *
 * - A global transition to active, or an un-archive, of a product on a governed channel removes
 *   that membership in the same transaction (governor token), deletes its admissions row and
 *   marks the product; the rule re-admits it on its next evaluation (≤ 5 min).
 * - A **channel** status (scope level `channel`) moving to active on a governed channel removes
 *   that membership — except the first channel-status write after admission (Q1 A), which only
 *   sets `post_admission_status_seen`. A per-language status never counts (H2 A, N3).
 * - Inherit: a stored channel status cleared to inherit counts when the global status is active.
 * - Each token removal deletes the admissions row; a re-admission inserts a fresh one, so the
 *   exemption applies again (N2).
 *
 * A bulk edit is not hookable (FR-113): its product writes run `product.bulk_update.item`,
 * `product.bulk_update.restore` and `product.bulk_update.scoped_status`, which the hook never sees,
 * so `catalog` refuses one that would switch on a governed-channel member (FR-059) and a write it
 * lets through leaves no website-rule row behind for its undo to miss.
 *
 * Every catalog write also marks the product through `product.updated.v1` (T059), so "not marked"
 * is not asserted; a removal is.
 */
describe('website-rule admission and reactivation (spec 202, T068)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let colour: string;
  let governed: string;
  let governedCode: string;
  let profileId: string;
  const PL = 'pl-PL';
  const service = () => websiteRules(h) as unknown as { markProducts(ids: readonly string[]): Promise<void>; evaluateMarked(): Promise<{ changed: number }> };
  const port = () => h.container.resolve<CatalogProductCommandPort>('catalogProductCommandPort');
  const api = (method: 'PUT' | 'PATCH' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url: `/api/v1/admin/catalog/products${url}`, ...ADMIN, ...(payload ? { payload } : {}) });

  async function ok(res: Awaited<ReturnType<typeof api>>): Promise<void> {
    expect(res.statusCode, res.body).toBeLessThan(300);
  }

  /** A product meeting the rule, not on the governed channel yet. */
  const product = (): Promise<string> => fx.product({ attributeValues: { [colour]: 'red' } });

  /** The rule's next evaluation of `id` (what the debounced job does). */
  async function evaluate(id: string): Promise<void> {
    await service().markProducts([id]);
    await service().evaluateMarked();
  }

  async function ledger(id: string): Promise<{ seen: boolean } | null> {
    const [row] = await fx.sql<{ seen: boolean }>(
      `select post_admission_status_seen as seen from website_rule_admissions where sales_channel_id = ? and product_id = ?`,
      [governed, id],
    );
    return row ?? null;
  }

  /** The effective channel status the admission recorded (R-11); `null` = unknown. */
  async function admittedStatus(id: string): Promise<string | null> {
    const [row] = await fx.sql<{ s: string | null }>(
      `select admitted_channel_status as s from website_rule_admissions where sales_channel_id = ? and product_id = ?`,
      [governed, id],
    );
    return row!.s;
  }

  async function marked(id: string): Promise<boolean> {
    return (await fx.sql(`select 1 from website_rule_stale_products where product_id = ?`, [id])).length > 0;
  }

  async function unmark(id: string): Promise<void> {
    await fx.sql(`delete from website_rule_stale_products where product_id = ?`, [id]);
  }

  /** The channel status of `id` on the governed channel, through the scopes update (`product.scopes.update`). */
  const channelStatus = async (id: string, status: 'active' | 'inactive' | { inherit: true }) =>
    ok(await api('PATCH', `/${id}/scopes`, { channels: [{ channelId: governed, status }] }));

  async function admitted(id: string): Promise<void> {
    await evaluate(id);
    expect(await isMember(h, governed, id)).toBe(true);
    expect(await ledger(id)).toEqual({ seen: false });
    await unmark(id);
  }

  /** The queued bulk path, composed over the harness's own command bus so the module's hooks run as in production. */
  function queued(): { ops: BulkOperationService; run: <T>(fn: () => Promise<T>) => Promise<T> } {
    const em = (): EntityManager => h.orm.em.fork();
    const cradle = h.container.cradle as unknown as Record<string, never>;
    const commandBus = cradle['commandBus'];
    const audit = cradle['auditLogService'];
    const membership = membershipPort(h);
    const catalogAdmin = new CatalogAdminService(em, h.eventBus as unknown as CatalogEventBus, audit, membership, commandBus);
    const scopes = new ProductScopesService(em, membership, commandBus);
    const bulk = new CatalogBulkUpdateService(em, catalogAdmin, membership, audit, scopes);
    const ops = new BulkOperationService(em, bulk, { events: h.eventBus as unknown as CatalogEventBus }, commandBus);
    return { ops, run: (fn) => withSystemScope('spec 202 admission — bulk worker', fn) };
  }

  const audits = async (action: string, id: string): Promise<number> =>
    (await fx.sql(`select 1 from audit_log_entries where action = ? and object_id = ?`, [action, id])).length;
  const archivedAt = async (id: string): Promise<Date | null> =>
    (await fx.sql<{ archived_at: Date | null }>(`select archived_at from products where id = ?`, [id]))[0]!.archived_at;

  async function evicted(id: string): Promise<void> {
    expect(await isMember(h, governed, id)).toBe(false);
    expect(await ledger(id)).toBeNull();
    expect(await marked(id)).toBe(true);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearWebsiteRules(h);
    fx = scopedValuesFixture(() => h);
    colour = await fx.attribute({ key: 'adm_colour', valueType: 'select', options: ['red', 'blue'] });
    governed = await fx.channel([PL]);
    governedCode = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [governed]))[0]!.code;
    await attachRuleBySql(h, [governed], `Admission ${fx.run}`, {
      match: 'all',
      conditions: [{ kind: 'attribute_choice', attributeKey: colour, optionKeys: ['red'] }],
    });
    profileId = await createImportProfile(h);
  }, 5 * 60_000);

  afterAll(async () => {
    await clearWebsiteRules(h);
    await fx.cleanup();
    await teardownBackendServer(h);
  });

  it('a product meeting the rule is never on the channel before admission, and is after it (US4-6, SC-005)', async () => {
    const id = await product();
    expect(await isMember(h, governed, id)).toBe(false);
    await admitted(id);
  });

  describe('global reactivation (FR-092)', () => {
    it('product.update inactive → active removes the governed membership, deletes the admission and marks; re-admitted on evaluation', async () => {
      const id = await product();
      await admitted(id);
      await ok(await api('PATCH', `/${id}`, { status: 'inactive' }));
      expect(await isMember(h, governed, id)).toBe(true); // not a reactivation
      await ok(await api('PATCH', `/${id}`, { status: 'active' }));
      await evicted(id);
      await admitted(id);
    });

    it('product.restore (un-archive) of an active product removes it and marks', async () => {
      const id = await product();
      await admitted(id);
      await ok(await api('POST', `/${id}/archive`));
      await ok(await api('POST', `/${id}/restore`));
      await evicted(id);
    });

    it('a bulk update to active refuses a governed-channel member, and updates the other product of the batch (owner 2026-11-30)', async () => {
      const id = await product();
      await admitted(id);
      await fx.sql(`update products set status = 'inactive' where id = ?`, [id]);
      // Not on the governed channel: the rule does not admit a blue product.
      const other = await fx.product({ attributeValues: { [colour]: 'blue' } });
      await fx.sql(`update products set status = 'inactive' where id = ?`, [other]);
      const res = await api('POST', '/bulk-update', { productIds: [id, other], fields: { status: 'active', returnable: true } });
      await ok(res);
      const data = (res.json() as { data: { summary: Record<string, number>; results: Array<Record<string, unknown>> } }).data;
      expect(data.summary).toMatchObject({ succeeded: 1, failed: 1, total: 2 });
      expect(data.results.find((r) => r.productId === id)).toMatchObject({
        status: 'failed',
        reason: 'governed_reactivation',
        details: { code: 'PRODUCT_REACTIVATION_GOVERNED' },
      });
      // The refused product wrote nothing: still inactive, not returnable, still a member, ledger unchanged.
      const [row] = await fx.sql<{ status: string; returnable: boolean }>(`select status, returnable from products where id = ?`, [id]);
      expect(row).toEqual({ status: 'inactive', returnable: false });
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: false });
      const [updated] = await fx.sql<{ status: string }>(`select status from products where id = ?`, [other]);
      expect(updated!.status).toBe('active');
    });

    it('a bulk update to active of an already active member is no reactivation and is not refused', async () => {
      const id = await product();
      await admitted(id);
      const res = await api('POST', '/bulk-update', { productIds: [id], fields: { status: 'active' } });
      await ok(res);
      expect((res.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: false });
    });

    it('a bulk restore (un-archive) refuses an active governed-channel member and restores a non-member (FR-059, FR-113)', async () => {
      const id = await product();
      await admitted(id);
      // Not on the governed channel: the rule does not admit a blue product.
      const other = await fx.product({ attributeValues: { [colour]: 'blue' } });
      await fx.sql(`update products set archived_at = now() where id = any(?::uuid[])`, [`{${id},${other}}`]);
      const res = await api('POST', '/bulk-update', { productIds: [id, other], fields: { archived: false } });
      await ok(res);
      const data = (res.json() as { data: { summary: Record<string, number>; results: Array<Record<string, unknown>> } }).data;
      expect(data.summary).toMatchObject({ succeeded: 1, failed: 1, total: 2 });
      expect(data.results.find((r) => r.productId === id)).toMatchObject({
        status: 'failed',
        reason: 'governed_reactivation',
        details: { code: 'PRODUCT_REACTIVATION_GOVERNED' },
      });
      // The refused product wrote nothing: still archived, still a member, its admission untouched.
      expect(await archivedAt(id)).not.toBeNull();
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: false });
      expect(await audits('product.bulk_update.restore', id)).toBe(0);
      // The other one is restored under the bulk edit's own action, never the hookable product.restore.
      expect(await archivedAt(other)).toBeNull();
      expect(await audits('product.bulk_update.restore', other)).toBe(1);
      expect(await audits('product.restore', other)).toBe(0);
    });

    it('a bulk restore of a product that stays off (global status inactive) is no reactivation and is not refused', async () => {
      const id = await product();
      await admitted(id);
      await fx.sql(`update products set status = 'inactive', archived_at = now() where id = ?`, [id]);
      const res = await api('POST', '/bulk-update', { productIds: [id], fields: { archived: false } });
      await ok(res);
      expect((res.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
      expect(await archivedAt(id)).toBeNull();
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: false });
    });

    it('a queued bulk restore and its undo leave no website-rule row behind (FR-113)', async () => {
      const { ops, run } = queued();
      const member = await product();
      await admitted(member);
      const other = await fx.product({ attributeValues: { [colour]: 'blue' } });
      await fx.sql(`update products set archived_at = now() where id = any(?::uuid[])`, [`{${member},${other}}`]);
      const op = await ops.create({ requestedByAdminUserId: randomUUID(), payload: { productIds: [member, other], fields: { archived: false } } });
      await run(() => ops.processById(op.id));
      const done = await ops.get(SYSTEM_PRODUCT_SCOPE, op.id);
      expect(done).toMatchObject({ status: 'completed', succeeded: 1, failed: 1 });
      expect(await archivedAt(member)).not.toBeNull();
      expect(await archivedAt(other)).toBeNull();

      const undone = await run(() => ops.undo(SYSTEM_PRODUCT_SCOPE, op.id));
      expect(undone.ok).toBe(true);
      // Back where it started: both archived, the member still on the channel with its admission.
      expect(await archivedAt(member)).not.toBeNull();
      expect(await archivedAt(other)).not.toBeNull();
      expect(await isMember(h, governed, member)).toBe(true);
      expect(await ledger(member)).toEqual({ seen: false });
      expect(await isMember(h, governed, other)).toBe(false);
      expect(await ledger(other)).toBeNull();
    });

    it('a product deactivated is never re-admitted while so (FR-079, N5)', async () => {
      const id = await product();
      await ok(await api('PATCH', `/${id}`, { status: 'inactive' }));
      await evaluate(id);
      expect(await isMember(h, governed, id)).toBe(false);
      await fx.sql(`update products set archived_at = now(), status = 'active' where id = ?`, [id]);
      await evaluate(id);
      expect(await isMember(h, governed, id)).toBe(false);
    });
  });

  describe('channel status (FR-092, FR-093 Q1 A, N2)', () => {
    it('the first channel-status write after admission is exempt, even inactive → active; the next one is not; re-admission exempts again', async () => {
      const id = await product();
      await channelStatus(id, 'inactive'); // stored pending admission (FR-093)
      await admitted(id);

      await channelStatus(id, 'active'); // first write after admission: exempt
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: true });

      await channelStatus(id, 'inactive'); // not to active: no reactivation
      expect(await isMember(h, governed, id)).toBe(true);

      await channelStatus(id, 'active'); // a reactivation
      await evicted(id);

      await channelStatus(id, 'inactive'); // pending again
      await admitted(id);
      await channelStatus(id, 'active'); // first after re-admission: exempt again
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: true });
    });

    it('a per-language status inactive → active through applyScopedValues never counts and leaves the flag unset (H2 A, N3)', async () => {
      const id = await product();
      await admitted(id);
      const write = (value: 'active' | 'inactive') =>
        port().applyScopedValues(
          id,
          { cells: [{ scope: { level: 'channel_language', channelId: governed, languageCode: PL }, field: 'status' as FieldPath, op: { op: 'set', value } }] },
          { source: 'pim_connector' },
        );
      expect((await write('inactive')).refused).toEqual([]);
      expect((await write('active')).refused).toEqual([]);
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: false });
    });

    it('a bulk channel status to active on the governed channel refuses a member — even the first write after admission (owner 2026-11-30)', async () => {
      const id = await product();
      await admitted(id);
      await channelStatus(id, 'inactive'); // a stored inactive cell, before the bulk edit
      await fx.sql(`update website_rule_admissions set post_admission_status_seen = false where product_id = ?`, [id]);
      const bulkScoped = (value: 'active' | 'inactive' | 'inherit') =>
        api('POST', '/bulk-update', { productIds: [id], fields: { scopedStatus: { channelId: governed, languageCode: null, value } } });
      for (const value of ['active', 'inherit'] as const) {
        const res = await bulkScoped(value); // inherit: the global status is active
        await ok(res);
        expect((res.json() as { data: { results: Array<Record<string, unknown>> } }).data.results[0]).toMatchObject({
          status: 'failed',
          reason: 'governed_reactivation',
          details: { code: 'PRODUCT_REACTIVATION_GOVERNED' },
        });
      }
      const [cell] = await fx.sql<{ status: string | null }>(
        `select status from product_channel_scopes where product_id = ? and sales_channel_id = ?`,
        [id, governed],
      );
      expect(cell!.status).toBe('inactive');
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: false });
      // Not to active: written as before — under the bulk edit's own action, which the hook never sees
      // (FR-113): the hook would have taken it as the first write after admission and set the flag.
      await fx.sql(`update product_channel_scopes set status = null where product_id = ? and sales_channel_id = ?`, [id, governed]);
      const res = await bulkScoped('inactive');
      await ok(res);
      expect((res.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
      expect(await ledger(id)).toEqual({ seen: false });
      expect(await audits('product.bulk_update.scoped_status', id)).toBe(1);
    });

    it('a queued bulk channel status is not hooked: the admission is left as it was (FR-113)', async () => {
      const { ops, run } = queued();
      const id = await product();
      await admitted(id);
      const before = await audits('product.scopes.update', id);
      const op = await ops.create({
        requestedByAdminUserId: randomUUID(),
        payload: { productIds: [id], fields: { scopedStatus: { channelId: governed, languageCode: null, value: 'inactive' } } },
      });
      await run(() => ops.processById(op.id));
      expect(await ops.get(SYSTEM_PRODUCT_SCOPE, op.id)).toMatchObject({ status: 'completed', succeeded: 1 });
      const [cell] = await fx.sql<{ status: string | null }>(
        `select status from product_channel_scopes where product_id = ? and sales_channel_id = ?`,
        [id, governed],
      );
      expect(cell!.status).toBe('inactive');
      // Not hooked: the flag the hook sets on the first write after admission is still unset.
      expect(await ledger(id)).toEqual({ seen: false });
      expect(await audits('product.bulk_update.scoped_status', id)).toBe(1);
      expect(await audits('product.scopes.update', id)).toBe(before);
      expect(await isMember(h, governed, id)).toBe(true);
    });

    it('a bulk channel status changed since admission: the next editor write to active is a reactivation, not the exempt first write (R-11)', async () => {
      const id = await product();
      await admitted(id);
      const res = await api('POST', '/bulk-update', {
        productIds: [id],
        fields: { scopedStatus: { channelId: governed, languageCode: null, value: 'inactive' } },
      });
      await ok(res);
      expect((res.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
      expect(await ledger(id)).toEqual({ seen: false }); // not hooked (FR-113)
      await channelStatus(id, 'active'); // before (inactive) is not what the admission recorded (active)
      await evicted(id);
      await admitted(id);
    });

    it('admission records the effective channel status: the inherited global status, or the stored cell (R-11)', async () => {
      const inherits = await product();
      await admitted(inherits);
      expect(await admittedStatus(inherits)).toBe('active');
      const stored = await product();
      await channelStatus(stored, 'inactive'); // pending (FR-093)
      await admitted(stored);
      expect(await admittedStatus(stored)).toBe('inactive');
    });

    it('a channel status stored pending admission, then the first write after admission to active stays exempt (FR-093 Q1 A, R-11)', async () => {
      const id = await product();
      await channelStatus(id, 'inactive'); // pending
      await admitted(id);
      await channelStatus(id, 'active');
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: true }); // every catalog write marks (T059): not asserted
    });

    it('an admission row with no recorded channel status (backfilled) is never exempt (R-11)', async () => {
      const id = await product();
      await admitted(id);
      await fx.sql(`update website_rule_admissions set admitted_channel_status = null where product_id = ?`, [id]);
      await channelStatus(id, 'inactive'); // not exempt, not to active: no removal, the flag is set
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: true });
      await channelStatus(id, 'active');
      await evicted(id);
    });

    it('a channel status to active through the connector (product.scoped_values.import) is a reactivation', async () => {
      const id = await product();
      await admitted(id);
      await channelStatus(id, 'inactive'); // first write: sets the flag
      const result = await port().applyScopedValues(
        id,
        { cells: [{ scope: { level: 'channel', channelId: governed }, field: 'status' as FieldPath, op: { op: 'set', value: 'active' } }] },
        { source: 'pim_connector' },
      );
      expect(result.refused).toEqual([]);
      await evicted(id);
    });

    it('a channel status to active through the products CSV import is a reactivation', async () => {
      const id = await product();
      await admitted(id);
      await channelStatus(id, 'inactive');
      const [{ sku }] = (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [id])) as [{ sku: string }];
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/import/products?profileId=${profileId}`,
        ...ADMIN,
        headers: { 'content-type': 'text/csv' },
        payload: [`sku,status,visibility,name,description,status@${governedCode}`, `${sku},,,,,active`].join('\n'),
      });
      expect(res.statusCode, res.body).toBe(200);
      await evicted(id);
    });

    it('a channel status to active through the admin save (product.scoped_values.save) is a reactivation', async () => {
      const id = await product();
      await admitted(id);
      await channelStatus(id, 'inactive');
      const res = await fx.put(id, { channelId: governed }, { status: 'active' }, { version: (await fx.read(id)).version });
      expect(res.statusCode, res.body).toBe(200);
      await evicted(id);
    });

    it('remove + re-admit keeps the channel-scoped values', async () => {
      const id = await product();
      await admitted(id);
      await fx.save(id, { channelId: governed, languageCode: PL }, { name: 'Kept' });
      await channelStatus(id, 'inactive');
      await channelStatus(id, 'active');
      await evicted(id);
      await admitted(id);
      expect((await fx.read(id, { channelId: governed, languageCode: PL })).fields.name.value).toBe('Kept');
    });
  });

  describe('inherit (FR-092 as worded at 35b32350d)', () => {
    it('(1) a stored inactive cleared to inherit while the global status is active is a reactivation', async () => {
      const id = await product();
      await admitted(id);
      await channelStatus(id, 'inactive'); // first write: exempt, sets the flag
      await channelStatus(id, { inherit: true });
      await evicted(id);
      await admitted(id);
    });

    it('(2) the same clear while the global status is inactive is not: nothing removed', async () => {
      const id = await product();
      await admitted(id);
      await channelStatus(id, 'inactive');
      await fx.sql(`update products set status = 'inactive' where id = ?`, [id]);
      await channelStatus(id, { inherit: true });
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: true });
    });

    it('(3) the first channel-status write after admission that writes inherit is still exempt (FR-093)', async () => {
      const id = await product();
      await channelStatus(id, 'inactive'); // pending
      await admitted(id);
      await channelStatus(id, { inherit: true });
      expect(await isMember(h, governed, id)).toBe(true);
      expect(await ledger(id)).toEqual({ seen: true });
    });
  });
});
