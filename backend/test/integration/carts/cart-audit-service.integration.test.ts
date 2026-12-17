import { Cart, CartAuditEntry } from '../../helpers/package-entities.js';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';

import { setupTestDb, type TestDb } from '../../helpers/test-db.js';

import { AuditLogEntry } from '@endora-commerce/platform/kernel';

import { AuditLogService } from '@endora-commerce/platform/composition';

import { CartAuditService } from '../../../../packages/modules/carts/src/backend/services/cart-audit-service.js';
import { CARTS_AUDIT_KEYS } from '../../../../packages/modules/carts/src/backend/services/cart-audit-state.js';
import { CART_AUDIT_ACTIONS } from '../../../../packages/modules/carts/src/backend/entities/cart-audit-entry.entity.js';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';


/**
 * T019 (feature 027) — Cart audit writer lands two rows per landing, on the
 * caller's manager, so they commit in the caller's one flush (partial commit is
 * structurally impossible). Tests against real PostgreSQL.
 *
 * Issue #2474 removed the flushing `record()`, whose callers all run as
 * Commands now; {@link record} below is `recordWithin` and the flush.
 */

describe('CartAuditService — dual-landing audit writer', () => {
  let db: TestDb;
  let auditLog: AuditLogService;
  let cartAudit: CartAuditService;
  let systemDefaultChannelId: string;

  beforeAll(async () => {
    db = await setupTestDb();
    systemDefaultChannelId = db.systemDefaultChannelId;
  }, 60_000);

  beforeEach(async () => {
    await db.beginTx();
    const em = db.em();
    const emFactory = () => em;
    auditLog = new AuditLogService(emFactory);
    cartAudit = new CartAuditService(auditLog);
  });

  afterEach(async () => {
    await db.rollbackTx();
  });

  async function record(input: Parameters<CartAuditService['recordWithin']>[1][number]): Promise<void> {
    const em = db.em();
    cartAudit.recordWithin(em, [input]);
    await em.flush();
  }

  afterAll(async () => {
    await db.close();
  });

  it('writes one cart_audit_entries row + one audit_log_entries row per call', async () => {
    const em = db.em();
    const cart = em.create(Cart, {
      anonymousCartToken: `anon-audit-${Date.now()}`,
      salesChannelId: systemDefaultChannelId,
    });
    await em.persist(cart).flush();

    await record({
      cartId: cart.id,
      actorType: 'customer',
      actorId: '00000000-0000-4000-8000-000000000c11',
      action: 'line_added',
      fromState: null,
      toState: 'active',
      metadata: { productId: '00000000-0000-4000-8000-000000000101', quantity: 2 },
    });

    const cartRows = await em.find(CartAuditEntry, { cartId: cart.id });
    expect(cartRows).toHaveLength(1);
    expect(cartRows[0]?.action).toBe('line_added');
    expect(cartRows[0]?.actorType).toBe('customer');
    expect((cartRows[0]?.metadata as { quantity: number }).quantity).toBe(2);

    const platformRows = await em.find(AuditLogEntry, { objectType: 'cart', objectId: cart.id });
    expect(platformRows).toHaveLength(1);
    expect(platformRows[0]?.action).toBe('cart.line_added');
    // Issue #2502 — with no ambient buyer context, a customer actor is the
    // entry's actor, never an impersonated customer.
    expect(platformRows[0]?.actorCustomerAccountId).toBe(
      '00000000-0000-4000-8000-000000000c11',
    );
    expect(platformRows[0]?.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(platformRows[0]?.actorAdminUserId ?? null).toBeNull();
  });

  it('routes platform_admin actors into audit_log_entries.actor_admin_user_id', async () => {
    const em = db.em();
    const cart = em.create(Cart, {
      anonymousCartToken: `anon-admin-audit-${Date.now()}`,
      salesChannelId: systemDefaultChannelId,
    });
    await em.persist(cart).flush();

    await record({
      cartId: cart.id,
      actorType: 'platform_admin',
      actorId: '00000000-0000-4000-8000-0000000000b1',
      action: 'admin_rejected',
      fromState: 'active',
      toState: 'rejected',
      reason: 'Out of budget',
    });

    const platformRow = await em.findOneOrFail(AuditLogEntry, {
      objectType: 'cart',
      objectId: cart.id,
    });
    expect(platformRow.actorAdminUserId).toBe('00000000-0000-4000-8000-0000000000b1');
    expect(platformRow.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(platformRow.action).toBe('cart.admin_rejected');
  });

  it('lands sweep / system actors with no admin or customer id (audit-only)', async () => {
    const em = db.em();
    const cart = em.create(Cart, {
      anonymousCartToken: `anon-sweep-audit-${Date.now()}`,
      salesChannelId: systemDefaultChannelId,
    });
    await em.persist(cart).flush();

    await record({
      cartId: cart.id,
      actorType: 'sweep',
      action: 'abandonment_swept',
      fromState: 'active',
      toState: 'abandoned',
    });

    const platformRow = await em.findOneOrFail(AuditLogEntry, {
      objectType: 'cart',
      objectId: cart.id,
    });
    expect(platformRow.actorAdminUserId ?? null).toBeNull();
    expect(platformRow.actorCustomerAccountId ?? null).toBeNull();
    expect(platformRow.impersonatedCustomerAccountId ?? null).toBeNull();
    expect(platformRow.action).toBe('cart.abandonment_swept');
  });

  it('lands every cart action in audit_log_entries with state codes only (#470)', async () => {
    const em = db.em();
    const cart = em.create(Cart, {
      anonymousCartToken: `anon-sentinel-audit-${Date.now()}`,
      salesChannelId: systemDefaultChannelId,
    });
    await em.persist(cart).flush();
    const customer = '00000000-0000-4000-8000-000000470c11';

    for (const action of CART_AUDIT_ACTIONS) {
      await record({
        cartId: cart.id,
        actorType: 'customer',
        actorId: customer,
        action,
        fromState: 'active',
        toState: 'rejected',
        reason: 'S470-REASON',
        metadata: { quantity: 470470.47, note: 'S470-NOTE', sourceAnonTokenHash: 'S470-TOKEN' },
      });
    }

    const rows = await em.find(AuditLogEntry, { objectType: 'cart', objectId: cart.id });
    expect(rows.map((row) => row.action).sort()).toEqual(CART_AUDIT_ACTIONS.map((action) => `cart.${action}`).sort());
    // The reason and the metadata stay on the cart-detail feed.
    expect(await em.count(CartAuditEntry, { cartId: cart.id, reason: 'S470-REASON' })).toBe(CART_AUDIT_ACTIONS.length);
    expectNoAuditValues(rows, [customer, 'S470-REASON', 'S470-NOTE', 'S470-TOKEN', 470470.47]);
    for (const row of rows) {
      expect(row.stateBefore).toEqual({ state: 'active' });
      expect(row.stateAfter).toEqual({ state: 'rejected' });
      for (const key of [...Object.keys(row.stateBefore ?? {}), ...Object.keys(row.stateAfter ?? {})]) {
        expect(CARTS_AUDIT_KEYS.has(key), key).toBe(true);
      }
    }
  });
});
