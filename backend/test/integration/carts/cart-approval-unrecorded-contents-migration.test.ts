import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Migration20261207T023122CartsApprovedContentsFingerprint } from '@endora-commerce/mod-carts/migrations';
import { Cart } from '../../helpers/package-entities.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * A basket approved before its approval recorded what it covered has no
 * contents fingerprint, so nothing says which lines and payer were approved.
 * On upgrade, such a basket that can still be ordered — `active` or
 * `abandoned` — goes back to pending approval, with a line on its own history;
 * a completed or rejected basket and a basket whose approval recorded its
 * contents are left as they are, and a second run changes nothing.
 *
 * The column already exists in the test database, so only the migration's data
 * statement is run here; it comes from the migration class, so a change to the
 * rule shows up here.
 */
describe('carts — approved baskets with no recorded contents go back to pending approval', () => {
  let h: BackendServerHandle;
  let channelId: string;

  async function runDataStatement(): Promise<void> {
    const em = h.em();
    const migration = new Migration20261207T023122CartsApprovedContentsFingerprint(em.getDriver(), em.config);
    await migration.up();
    const statements = migration.getQueries().map((query) => String(query));
    const data = statements.filter((sql) => !/^\s*alter table/i.test(sql));
    expect(data).toHaveLength(1);
    for (const sql of data) await em.execute(sql);
    em.clear();
  }

  async function basket(input: {
    status?: 'active' | 'abandoned' | 'completed' | 'rejected';
    fingerprint?: string | null;
  }): Promise<string> {
    const em = h.em();
    const cart = em.create(Cart, {
      // A customer of its own, so no basket another file left behind is in the way.
      customerAccountId: randomUUID(),
      organizationId: TEST_ORGANIZATION_ID,
      salesChannelId: channelId,
      status: input.status ?? 'active',
      approvalStatus: 'approved',
      approvedAt: new Date(),
      approvedContentsFingerprint: input.fingerprint ?? null,
    });
    await em.persist(cart).flush();
    return cart.id;
  }

  async function approvalOf(cartId: string): Promise<{ approval_status: string; moves: number }> {
    const rows = await h.em().execute<Array<{ approval_status: string; moves: number }>>(
      `select c."approval_status",
              (select count(*)::int from "cart_audit_entries" e
                where e."cart_id" = c."id" and e."action" = 'approval_resubmission_required'
                  and e."actor_type" = 'system' and e."from_state" = 'approved' and e."to_state" = 'pending'
                  and e."metadata" ->> 'reason' = 'approved_contents_not_recorded') as "moves"
         from "carts" c where c."id" = ?`,
      [cartId],
    );
    return rows[0]!;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('sends an orderable basket approved with no recorded contents back to pending, once', async () => {
    const active = await basket({});
    const abandoned = await basket({ status: 'abandoned' });
    await runDataStatement();
    await runDataStatement();
    expect(await approvalOf(active)).toEqual({ approval_status: 'pending', moves: 1 });
    expect(await approvalOf(abandoned)).toEqual({ approval_status: 'pending', moves: 1 });
  });

  it('leaves a basket whose approval recorded its contents, and a closed basket, as they are', async () => {
    const recorded = await basket({ fingerprint: 'a'.repeat(64) });
    const completed = await basket({ status: 'completed' });
    const rejected = await basket({ status: 'rejected' });
    await runDataStatement();
    for (const cartId of [recorded, completed, rejected]) {
      expect(await approvalOf(cartId)).toEqual({ approval_status: 'approved', moves: 0 });
    }
  });
});
