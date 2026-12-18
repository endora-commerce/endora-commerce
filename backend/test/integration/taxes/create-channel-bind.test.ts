import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { TaxService } from '../../../../packages/modules/taxes/src/backend/services/tax-service.js';

/**
 * Issue #2542 — the bind of a new tax rule to the system-default sales channel
 * is part of the `tax.upsert` Command, as the category create's is (#1970).
 *
 * The bind used to run after the Command committed. With no system-default
 * channel it answered 500 and left the rule and its `tax.upsert` entry behind,
 * bound to no channel. It runs on the Command's transactional manager now, so a
 * create whose bind fails leaves no rule, no membership row, no membership
 * entry and no `tax.upsert` entry, and a retry succeeds. A successful create
 * commits the rule, its membership and the membership's entry together. A
 * change to a stored rule binds nothing, as before.
 *
 * The no-default case is driven through the `taxService` the route resolves,
 * not over HTTP: with no system-default channel the request channel resolver
 * refuses every request with 500 before the route runs, so the admin route
 * never reaches the bind. A caller with no request around it — the service
 * called in process — does, and that is where a rule used to be left behind.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const CODES = ['c2542_nodefault', 'c2542_bound', 'c2542_failed', 'c2542_change'];

type BindArgs = [entityType: string, entityId: string, options?: { em?: unknown }];
type Bind = (...args: BindArgs) => Promise<unknown>;

describe('tax rule create — the default-channel bind is part of the create (#2542)', () => {
  let h: BackendServerHandle;
  const restores: Array<() => void | Promise<void>> = [];

  async function count(sql: string, params: unknown[]): Promise<number> {
    const rows = await h.em().fork().getConnection().execute<Array<{ n: string }>>(sql, params);
    return Number(rows[0]!.n);
  }

  const taxesWithCode = (code: string) => count('select count(*)::text as n from "taxes" where "code" = ?', [code]);
  const channelRows = (id: string) =>
    count('select count(*)::text as n from "sales_channel_taxes" where "tax_id" = ?', [id]);
  const membershipEntries = (id: string) =>
    count(
      `select count(*)::text as n from "audit_log_entries"
        where "object_type" = 'sales_channel_membership' and "object_id" like ?`,
      [`%:tax:${id}`],
    );
  const membershipEntriesBy = (id: string, actor: string) =>
    count(
      `select count(*)::text as n from "audit_log_entries"
        where "object_type" = 'sales_channel_membership' and "object_id" like ? and "actor_admin_user_id" = ?`,
      [`%:tax:${id}`, actor],
    );
  const upsertEntries = (id: string) =>
    count(
      `select count(*)::text as n from "audit_log_entries"
        where "object_type" = 'tax' and "action" = 'tax.upsert' and "object_id" = ?`,
      [id],
    );

  function put(code: string, body: Record<string, unknown>) {
    return h.app.inject({ method: 'PUT', url: `/api/v1/admin/taxes/${code}`, cookies: ADMIN, payload: { code, ...body } });
  }

  const cradle = (): Record<string, unknown> => h.container.cradle as unknown as Record<string, unknown>;
  const taxes = (): TaxService => h.container.resolve<TaxService>('taxService');
  const asAdmin = <T>(fn: () => Promise<T>): Promise<T> =>
    withSystemScopeActingFor(TEST_ADMIN_ID, 'test: tax rule create and its channel bind', fn);

  /**
   * Wraps the next default-channel bind of a tax rule, recording the id it was
   * asked for. `after` runs once the real bind returned.
   */
  function onNextBind(after: () => Promise<void>): { boundId: () => string | undefined } {
    const membership = cradle()['salesChannelMembershipPort'] as { bindToDefaultIfEmpty: Bind };
    const original = membership.bindToDefaultIfEmpty;
    let boundId: string | undefined;
    const restore = (): void => {
      membership.bindToDefaultIfEmpty = original;
    };
    membership.bindToDefaultIfEmpty = async (...args: BindArgs) => {
      if (args[0] !== 'tax') return original.apply(membership, args);
      restore();
      boundId = args[1];
      const result = await original.apply(membership, args);
      await after();
      return result;
    };
    restores.push(restore);
    return { boundId: () => boundId };
  }

  /** Every channel holding the system-default flag, demoted; answers the restore. */
  async function withoutSystemDefault(): Promise<() => Promise<void>> {
    const conn = h.em().getConnection();
    const held = await conn.execute<Array<{ id: string }>>(
      `update "sales_channels" set "system_default" = false where "system_default" = true returning "id"`,
      [],
      'all',
    );
    await h.salesChannels.cache.invalidateAll();
    const restore = async (): Promise<void> => {
      for (const row of held) {
        await conn.execute(`update "sales_channels" set "system_default" = true where "id" = ?`, [row.id], 'run');
      }
      await h.salesChannels.cache.invalidateAll();
    };
    restores.push(restore);
    return restore;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  beforeEach(async () => {
    await h.em().fork().getConnection().execute(`delete from "taxes" where "code" in (?, ?, ?, ?)`, CODES, 'run');
  });

  afterEach(async () => {
    for (const restore of restores.splice(0).reverse()) await restore();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('with no system-default channel, a create fails with 500 and leaves no rule, no membership and no entry', async () => {
    let boundId: string | undefined;
    const membership = cradle()['salesChannelMembershipPort'] as { bindToDefaultIfEmpty: Bind };
    const original = membership.bindToDefaultIfEmpty;
    membership.bindToDefaultIfEmpty = async (...args: BindArgs) => {
      if (args[0] === 'tax') boundId = args[1];
      return original.apply(membership, args);
    };
    restores.push(() => {
      membership.bindToDefaultIfEmpty = original;
    });
    const restoreDefault = await withoutSystemDefault();

    // The status and code the kernel's bind answers with no default channel.
    await expect(
      asAdmin(() => taxes().upsertByCode({ code: 'c2542_nodefault', name: 'No default', rate: 0.23 })),
    ).rejects.toMatchObject({ statusCode: 500, code: 'INTERNAL' });

    expect(boundId).toBeDefined();
    expect(await taxesWithCode('c2542_nodefault')).toBe(0);
    expect(await channelRows(boundId!)).toBe(0);
    expect(await membershipEntries(boundId!)).toBe(0);
    expect(await upsertEntries(boundId!)).toBe(0);

    // Over HTTP the request channel resolver refuses first: 500, and nothing written.
    const res = await put('c2542_nodefault', { name: 'No default', rate: 0.23 });
    expect(res.statusCode, res.body).toBe(500);
    expect(res.json().error.code).toBe('INTERNAL');
    expect(await taxesWithCode('c2542_nodefault')).toBe(0);

    // With the default back, the same create succeeds and is bound.
    await restoreDefault();
    const retry = await put('c2542_nodefault', { name: 'No default', rate: 0.23 });
    expect(retry.statusCode, retry.body).toBe(200);
    const id = retry.json().data.id as string;
    expect(await channelRows(id)).toBe(1);
  });

  it('a create commits the rule, its membership and the membership entry, naming the operator', async () => {
    const res = await put('c2542_bound', { name: 'Bound', rate: 0.23 });
    expect(res.statusCode, res.body).toBe(200);
    const id = res.json().data.id as string;

    expect(await taxesWithCode('c2542_bound')).toBe(1);
    expect(await channelRows(id)).toBe(1);
    expect(await membershipEntries(id)).toBe(1);
    expect(await membershipEntriesBy(id, TEST_ADMIN_ID)).toBe(1);
    expect(await upsertEntries(id)).toBe(1);
  });

  it('a create that fails after the bind leaves no rule, no membership and no entry; a retry succeeds', async () => {
    const probe = onNextBind(async () => {
      throw new Error('test: failure after the default-channel bind');
    });

    const res = await put('c2542_failed', { name: 'Failed', rate: 0.23 });
    expect(res.statusCode, res.body).toBe(500);

    const id = probe.boundId();
    expect(id).toBeDefined();
    expect(await taxesWithCode('c2542_failed')).toBe(0);
    expect(await channelRows(id!)).toBe(0);
    expect(await membershipEntries(id!)).toBe(0);
    expect(await upsertEntries(id!)).toBe(0);

    const retry = await put('c2542_failed', { name: 'Failed', rate: 0.23 });
    expect(retry.statusCode, retry.body).toBe(200);
    const retried = retry.json().data.id as string;
    expect(await channelRows(retried)).toBe(1);
    expect(await membershipEntries(retried)).toBe(1);
  });

  it('a change to a stored rule binds nothing, so it succeeds with no system-default channel', async () => {
    const created = await put('c2542_change', { name: 'Change', rate: 0.23 });
    expect(created.statusCode, created.body).toBe(200);
    const id = created.json().data.id as string;

    await withoutSystemDefault();
    const changed = await asAdmin(() => taxes().upsertByCode({ code: 'c2542_change', name: 'Change', rate: 0.08 }));
    expect(changed.id).toBe(id);
    expect(await count(`select count(*)::text as n from "taxes" where "id" = ? and "rate" = 0.08`, [id])).toBe(1);
    expect(await channelRows(id)).toBe(1);
    expect(await membershipEntries(id)).toBe(1);
    expect(await upsertEntries(id)).toBe(2);
  });
});
