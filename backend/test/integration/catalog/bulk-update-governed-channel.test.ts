import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  attachRuleBySql,
  bridgeProduct,
  clearWebsiteRules,
  createChannel,
  createProduct,
  isMember,
} from '../product_visibility_rules/website-rule-fixtures.js';

/**
 * Spec 202 T067 (FR-055, FR-059, R-10, TM-10) — the bulk product update's sales-channel edit never
 * writes a membership a website rule governs: a request naming a governed channel is refused
 * before anything is applied or queued (`409 CHANNEL_MEMBERSHIP_GOVERNED`, the rule named, no
 * product named — FR-082), and each membership write passes `onGoverned: 'refuse'`, so a replace
 * that would take a product off a governed channel fails that product and leaves it there. With
 * `product_visibility_rules` off nothing is governed and the edit behaves as before (FR-073).
 * A status to active of a product on a governed channel — global, a Restore of an active product,
 * or its channel status there — fails that product (FR-059, owner 2026-11-30): the bulk writes
 * (`product.bulk_update.item`, `.restore`, `.scoped_status`) are not hookable (FR-113), so the
 * website rule could not act on them.
 */
describe('bulk update × governed sales channel (spec 202, T067)', () => {
  let h: BackendServerHandle;
  let governed: string;
  let free: string;
  const RULE = 'Bulk governed';
  const bulk = (productIds: string[], fields: object) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products/bulk-update',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { productIds, fields },
    });
  const statusOf = async (id: string) =>
    (await h.orm.em.fork().getConnection().execute<Array<{ status: string }>>(`select "status" from "products" where "id" = ?`, [id]))[0]!.status;
  const operations = async () =>
    (await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(`select count(*)::int as n from "catalog_bulk_operations"`))[0]!.n;

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearWebsiteRules(h);
    governed = await createChannel(h, 'bg-gov');
    free = await createChannel(h, 'bg-free');
    await attachRuleBySql(h, [governed], RULE);
  }, 5 * 60_000);

  afterAll(async () => {
    await clearWebsiteRules(h);
    await teardownBackendServer(h);
  });

  it('an add naming a governed channel is refused before anything is applied', async () => {
    const product = await createProduct(h, { color: 'red' }, { status: 'inactive' });
    const res = await bulk([product], { status: 'active', salesChannels: { mode: 'add', channelIds: [free, governed] } });
    expect(res.statusCode, res.body).toBe(409);
    const error = (res.json() as { error: { code: string; details: Record<string, unknown> } }).error;
    expect(error.code).toBe('CHANNEL_MEMBERSHIP_GOVERNED');
    expect(error.details).toEqual({ channelId: governed, rule: RULE });
    expect(res.body).not.toContain(product);
    expect(await isMember(h, free, product)).toBe(false);
    expect(await isMember(h, governed, product)).toBe(false);
    const [row] = await h.orm.em.fork().getConnection().execute<Array<{ status: string }>>(`select "status" from "products" where "id" = ?`, [product]);
    expect(row!.status).toBe('inactive');
  });

  it('a queued selection naming a governed channel is refused at enqueue time; nothing is queued', async () => {
    const before = await operations();
    const ids = [await createProduct(h, { color: 'red' }), ...Array.from({ length: 60 }, () => randomUUID())];
    const res = await bulk(ids, { salesChannels: { mode: 'replace', channelIds: [governed] } });
    expect(res.statusCode, res.body).toBe(409);
    expect(await operations()).toBe(before);
  });

  it('a replace that would take a product off a governed channel fails that product and leaves it there', async () => {
    const product = await createProduct(h, { color: 'red' });
    await bridgeProduct(h, governed, product);
    const res = await bulk([product], { salesChannels: { mode: 'replace', channelIds: [free] } });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: { summary: { failed: number } } }).data;
    expect(data.summary.failed).toBe(1);
    expect(await isMember(h, governed, product)).toBe(true);
  });

  it('an ungoverned channel is edited as before', async () => {
    const product = await createProduct(h, { color: 'red' });
    const res = await bulk([product], { salesChannels: { mode: 'add', channelIds: [free] } });
    expect(res.statusCode, res.body).toBe(200);
    expect(await isMember(h, free, product)).toBe(true);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)('while %s: nothing is governed and the add applies (FR-073)', async (axis) => {
    const product = await createProduct(h, { color: 'red' });
    await withModuleOff('product_visibility_rules', axis, async () => {
      const res = await bulk([product], { salesChannels: { mode: 'add', channelIds: [governed] } });
      expect(res.statusCode, res.body).toBe(200);
    });
    expect(await isMember(h, governed, product)).toBe(true);
  });

  it('a status to active of a product on a governed channel fails that product as governed_reactivation; the rest proceed (FR-059)', async () => {
    const member = await createProduct(h, { color: 'red' }, { status: 'inactive' });
    await bridgeProduct(h, governed, member);
    const other = await createProduct(h, { color: 'red' }, { status: 'inactive' });
    await bridgeProduct(h, free, other);
    const res = await bulk([member, other], { status: 'active' });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: { summary: Record<string, number>; results: Array<Record<string, unknown>> } }).data;
    expect(data.summary).toMatchObject({ succeeded: 1, failed: 1 });
    const refused = data.results.find((r) => r.productId === member) as { details: { code: string; message: string } };
    expect(refused).toMatchObject({ status: 'failed', reason: 'governed_reactivation' });
    expect(refused.details).toEqual({ code: 'PRODUCT_REACTIVATION_GOVERNED', message: expect.stringContaining('product editor') });
    expect(await statusOf(member)).toBe('inactive');
    expect(await statusOf(other)).toBe('active');
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'while %s: nothing is governed and a status to active of a governed-channel member applies (FR-073)',
    async (axis) => {
      const member = await createProduct(h, { color: 'red' }, { status: 'inactive' });
      await bridgeProduct(h, governed, member);
      await withModuleOff('product_visibility_rules', axis, async () => {
        const res = await bulk([member], { status: 'active' });
        expect(res.statusCode, res.body).toBe(200);
        expect((res.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
      });
      expect(await statusOf(member)).toBe('active');
    },
  );

  const cellOf = async (productId: string, channelId: string) =>
    (
      await h.orm.em
        .fork()
        .getConnection()
        .execute<Array<{ status: string | null }>>(
          `select "status" from "product_channel_scopes" where "product_id" = ? and "sales_channel_id" = ?`,
          [productId, channelId],
        )
    )[0]?.status;
  const archivedAtOf = async (id: string) =>
    (await h.orm.em.fork().getConnection().execute<Array<{ archived_at: Date | null }>>(`select "archived_at" from "products" where "id" = ?`, [id]))[0]!
      .archived_at;
  const audits = async (action: string, id: string) =>
    (await h.orm.em.fork().getConnection().execute<Array<{ n: number }>>(
      `select count(*)::int as n from "audit_log_entries" where "action" = ? and "object_id" = ?`,
      [action, id],
    ))[0]!.n;

  it('a channel status to active on the governed channel fails a member there; a restore of an active member fails too (FR-059, FR-113)', async () => {
    const member = await createProduct(h, { color: 'red' });
    await bridgeProduct(h, governed, member);
    await h.orm.em.fork().getConnection().execute(
      `insert into "product_channel_scopes" ("product_id", "sales_channel_id", "status", "created_at", "updated_at") values (?, ?, 'inactive', now(), now())`,
      [member, governed],
    );
    const scoped = await bulk([member], { scopedStatus: { channelId: governed, languageCode: null, value: 'active' } });
    expect(scoped.statusCode, scoped.body).toBe(200);
    expect((scoped.json() as { data: { results: Array<Record<string, unknown>> } }).data.results[0]).toMatchObject({
      status: 'failed',
      reason: 'governed_reactivation',
    });
    expect(await cellOf(member, governed)).toBe('inactive');

    await h.orm.em.fork().getConnection().execute(`update "products" set "archived_at" = now() where "id" = ?`, [member]);
    const restore = await bulk([member], { archived: false });
    expect(restore.statusCode, restore.body).toBe(200);
    expect((restore.json() as { data: { results: Array<Record<string, unknown>> } }).data.results[0]).toMatchObject({
      status: 'failed',
      reason: 'governed_reactivation',
      details: { code: 'PRODUCT_REACTIVATION_GOVERNED' },
    });
    expect(await archivedAtOf(member)).not.toBeNull();
    expect(await audits('product.bulk_update.restore', member)).toBe(0);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'while %s: a channel status to active and a restore of a governed-channel member apply, under the bulk actions (FR-073)',
    async (axis) => {
      const member = await createProduct(h, { color: 'red' });
      await bridgeProduct(h, governed, member);
      await h.orm.em.fork().getConnection().execute(
        `insert into "product_channel_scopes" ("product_id", "sales_channel_id", "status", "created_at", "updated_at") values (?, ?, 'inactive', now(), now())`,
        [member, governed],
      );
      await h.orm.em.fork().getConnection().execute(`update "products" set "archived_at" = now() where "id" = ?`, [member]);
      await withModuleOff('product_visibility_rules', axis, async () => {
        const scoped = await bulk([member], { scopedStatus: { channelId: governed, languageCode: null, value: 'active' } });
        expect(scoped.statusCode, scoped.body).toBe(200);
        expect((scoped.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
        const restore = await bulk([member], { archived: false });
        expect(restore.statusCode, restore.body).toBe(200);
        expect((restore.json() as { data: { summary: { succeeded: number } } }).data.summary.succeeded).toBe(1);
      });
      expect(await cellOf(member, governed)).toBe('active');
      expect(await archivedAtOf(member)).toBeNull();
      expect(await audits('product.bulk_update.scoped_status', member)).toBe(1);
      expect(await audits('product.bulk_update.restore', member)).toBe(1);
      expect(await audits('product.scopes.update', member)).toBe(0);
      expect(await audits('product.restore', member)).toBe(0);
    },
  );
});
