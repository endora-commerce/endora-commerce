import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — a promotion's removal, a named rule's create, edit and removal
 * and the bulk coupon (de)activation are the `promotion.delete`,
 * `promotion_rule.create`, `.update`, `.delete` and `coupon.set_active_bulk`
 * Commands (Constitution XIII). Over HTTP: each write leaves exactly one
 * audit-log entry, naming the operator and carrying the request's network
 * columns, and a refused write records nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const RULES_URL = '/api/v1/admin/promotion-rules';
const PROMOTIONS_URL = '/api/v1/admin/promotions';

describe('promotion writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own rows only. Nothing shared is wiped: every assertion below
  // reads audit entries by the id of a row this test created.
  const createdPromotions: string[] = [];
  const createdRules: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    const conn = h.em().getConnection();
    const placeholders = (ids: string[]) => ids.map(() => '?').join(', ');
    if (createdPromotions.length > 0) {
      await conn.execute(`delete from promotions where id in (${placeholders(createdPromotions)})`, createdPromotions);
    }
    if (createdRules.length > 0) {
      await conn.execute(`delete from promotion_rules where id in (${placeholders(createdRules)})`, createdRules);
    }
    await teardownBackendServer(h);
  });

  async function entries(objectType: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType, objectId }, { orderBy: { actedAt: 'asc' } });
  }

  function expectOperator(row: AuditLogEntry): void {
    expect(row.actorAdminUserId ?? null).toBe(TEST_ADMIN_ID);
    expect(row.ipAddress ?? null).not.toBeNull();
    expect(row.userAgent ?? null).not.toBeNull();
  }

  async function createRule(name: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: RULES_URL,
      cookies: ADMIN,
      payload: { name, definition: { kind: 'all' } },
    });
    expect(res.statusCode).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    createdRules.push(id);
    return id;
  }

  async function createPromotion(name: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: PROMOTIONS_URL,
      cookies: ADMIN,
      // A named rule and an inline one are exclusive: the inline default only
      // when the caller names no rule.
      payload: {
        name,
        action: { type: 'percentage_off_cart', percent: 10 },
        ...('ruleId' in extra ? {} : { rule: { kind: 'all' } }),
        ...extra,
      },
    });
    expect(res.statusCode).toBe(201);
    const id = (res.json() as { data: { id: string } }).data.id;
    createdPromotions.push(id);
    return id;
  }

  it('a rule create, edit and removal each record one entry naming the operator', async () => {
    const id = await createRule('c2474 rule write');

    const edited = await h.app.inject({
      method: 'PUT',
      url: `${RULES_URL}/${id}`,
      cookies: ADMIN,
      payload: { name: 'c2474 rule write, edited', definition: { kind: 'all' } },
    });
    expect(edited.statusCode).toBe(200);

    const removed = await h.app.inject({ method: 'DELETE', url: `${RULES_URL}/${id}`, cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const rows = await entries('promotion_rule', id);
    expect(rows.map((r) => r.action).sort()).toEqual([
      'promotion_rule.create',
      'promotion_rule.delete',
      'promotion_rule.update',
    ]);
    for (const row of rows) expectOperator(row);
    const state = (action: string) => {
      const row = rows.find((r) => r.action === action)!;
      return [row.stateBefore ?? null, row.stateAfter ?? null];
    };
    expect(state('promotion_rule.create')).toEqual([null, { name: 'c2474 rule write' }]);
    expect(state('promotion_rule.update')).toEqual([null, { name: 'c2474 rule write, edited' }]);
    expect(state('promotion_rule.delete')).toEqual([{ name: 'c2474 rule write, edited' }, null]);
  });

  it('removing a rule a promotion uses is refused, keeps the rule and records nothing more', async () => {
    const ruleId = await createRule('c2474 rule in use');
    await createPromotion('c2474 promotion using a rule', { ruleId });

    const refused = await h.app.inject({ method: 'DELETE', url: `${RULES_URL}/${ruleId}`, cookies: ADMIN });
    expect(refused.statusCode).toBe(409);

    const kept = await h.app.inject({ method: 'GET', url: `${RULES_URL}/${ruleId}`, cookies: ADMIN });
    expect(kept.statusCode).toBe(200);
    expect((await entries('promotion_rule', ruleId)).map((r) => r.action)).toEqual(['promotion_rule.create']);
  });

  it('a bulk coupon (de)activation records one entry about the promotion naming the operator', async () => {
    const id = await createPromotion('c2474 bulk coupons');
    const couponIds: string[] = [];
    for (const code of ['C2474-BULK-A', 'C2474-BULK-B']) {
      const res = await h.app.inject({
        method: 'POST',
        url: `${PROMOTIONS_URL}/${id}/coupons`,
        cookies: ADMIN,
        payload: { code },
      });
      expect(res.statusCode).toBe(201);
      couponIds.push((res.json() as { data: { id: string } }).data.id);
    }

    const res = await h.app.inject({
      method: 'POST',
      url: `${PROMOTIONS_URL}/${id}/coupons/bulk-active`,
      cookies: ADMIN,
      payload: { couponIds, isActive: false },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ data: { updated: 2 } });

    const bulk = (await entries('promotion', id)).filter((r) => r.action === 'coupon.set_active_bulk');
    expect(bulk).toHaveLength(1);
    expectOperator(bulk[0]!);
    expect(bulk[0]!.stateBefore ?? null).toBeNull();
    expect(bulk[0]!.stateAfter).toEqual({ isActive: false, count: 2 });
  });

  it('a promotion removal records one entry naming the operator', async () => {
    const id = await createPromotion('c2474 promotion removal', { code: 'C2474-REMOVE' });

    const removed = await h.app.inject({ method: 'DELETE', url: `${PROMOTIONS_URL}/${id}`, cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const deletes = (await entries('promotion', id)).filter((r) => r.action === 'promotion.delete');
    expect(deletes).toHaveLength(1);
    expectOperator(deletes[0]!);
    expect(deletes[0]!.stateBefore).toEqual({ name: 'c2474 promotion removal', code: 'C2474-REMOVE' });
    expect(deletes[0]!.stateAfter ?? null).toBeNull();

    const again = await h.app.inject({ method: 'DELETE', url: `${PROMOTIONS_URL}/${id}`, cookies: ADMIN });
    expect(again.statusCode).toBe(204);
    expect((await entries('promotion', id)).filter((r) => r.action === 'promotion.delete')).toHaveLength(1);
  });
});
