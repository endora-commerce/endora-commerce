import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PROMOTION_HOOKABLE_ACTIONS as PROMO, toHookableActionDeclaration } from '@endora-commerce/contracts';
import { recordingCommandHooks, sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { CouponService } from '../../../../packages/modules/promotions/dist/backend/services/coupon-service.js';
import { PromotionService } from '../../../../packages/modules/promotions/dist/backend/services/promotion-service.js';
import { CommandBus } from '../../../src/commands/index.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #1886 — `promotion.delete` and `coupon.set_active_bulk` on a real
 * Command Bus and Postgres: what a hook sees on the write's transaction, what a
 * refusal puts back, and that two removals at once report one.
 */
describe('promotions — hooks on a removal and on a bulk coupon switch (issue #1886)', () => {
  let h: BackendServerHandle;
  let promotions: PromotionService;
  let coupons: CouponService;
  let onCall: (ctx: { em: { getConnection(): unknown } }) => Promise<void> = async () => undefined;
  const recorder = recordingCommandHooks();
  const created: string[] = [];
  const sql = <T>(text: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(text, params);
  const system = <T>(fn: () => Promise<T>) => withSystemScope('issue 1886 test', fn);
  const count = async (table: string, column: string, id: string): Promise<number> =>
    (await sql<{ n: number }>(`select count(*)::int as n from "${table}" where "${column}" = ?`, [id]))[0]!.n;

  beforeAll(async () => {
    h = await setupBackendServer();
    const refs = [PROMO.delete, PROMO.setCouponsActive];
    const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus, {
      hooks: sealedCommandHookRegistry({
        hookableActions: refs.map((ref) => ({ moduleId: 'promotions', ...toHookableActionDeclaration(ref) })),
        moduleDependencies: { probe: ['promotions'] },
        hooks: [
          {
            moduleId: 'probe',
            entries: [
              recorder.on(PROMO.delete, { then: (ctx) => onCall(ctx as never) }),
              recorder.on(PROMO.setCouponsActive, { then: (ctx) => onCall(ctx as never) }),
            ],
          },
        ],
        isPresent: () => true,
      }),
    });
    // A removal reaches the EM and the bus and no other port.
    const Loose = PromotionService as unknown as new (...args: unknown[]) => PromotionService;
    promotions = new Loose(h.em, null, null, null, null, null, bus);
    coupons = new CouponService(h.em, bus);
  });

  afterEach(() => {
    recorder.calls.length = 0;
    onCall = async () => undefined;
  });

  afterAll(async () => {
    for (const id of created) await sql('delete from "promotions" where "id" = ?', [id]);
    await teardownBackendServer(h);
  });

  /** An active promotion with a batch of three coupons. */
  async function promotionWithCoupons(): Promise<{ id: string; couponIds: string[] }> {
    const id = randomUUID();
    created.push(id);
    await sql(
      `insert into "promotions" ("id", "name", "action_type", "action_config", "is_active", "created_at", "updated_at")
       values (?, 'T1886', 'percentage_off_cart', '{"percent": 10}', true, now(), now())`,
      [id],
    );
    const batch = await system(() =>
      coupons.generateBatch(id, { count: 3, length: 12, format: 'alnum', limitScope: 'per_coupon' }),
    );
    const rows = await sql<{ id: string }>('select "id" from "promotion_coupons" where "batch_id" = ?', [batch.batch.id]);
    return { id, couponIds: rows.map((row) => row.id) };
  }

  it('a removal reports its coupons, which are already gone for the hook', async () => {
    const { id } = await promotionWithCoupons();
    const seen: unknown[] = [];
    onCall = async (ctx) => {
      const em = ctx.em as unknown as { execute(text: string, params: unknown[]): Promise<Array<{ n: number }>> };
      seen.push((await em.execute('select count(*)::int as n from "promotion_coupons" where "promotion_id" = ?', [id]))[0]!.n);
    };

    await system(() => promotions.remove(id));

    expect(recorder.calls.map((call) => call.data)).toEqual([
      { promotionId: id, kind: null, actionType: 'percentage_off_cart', couponCount: 3 },
    ]);
    expect(seen).toEqual([0]);
    expect(await count('promotions', 'id', id)).toBe(0);
  });

  it('a refusal keeps the promotion, its batch and its coupons', async () => {
    const { id } = await promotionWithCoupons();
    const refused = Object.assign(new Error('still referenced'), { statusCode: 409, code: 'PROBE_REFUSED' });
    onCall = async () => {
      throw refused;
    };

    await expect(system(() => promotions.remove(id))).rejects.toBe(refused);

    expect(await count('promotions', 'id', id)).toBe(1);
    expect(await count('coupon_batches', 'promotion_id', id)).toBe(1);
    expect(await count('promotion_coupons', 'promotion_id', id)).toBe(3);
    expect(await count('audit_log_entries', 'object_id', id)).toBe(1); // the batch, not a removal
  });

  it('two removals at once: one is reported and recorded, the other answers quietly', async () => {
    const { id } = await promotionWithCoupons();

    await Promise.all([system(() => promotions.remove(id)), system(() => promotions.remove(id))]);

    expect(recorder.calls).toHaveLength(1);
    expect(await count('audit_log_entries', 'object_id', id)).toBe(2); // the batch and one removal
  });

  it('a bulk switch names the promotion’s own coupons only, and a refusal leaves them as they were', async () => {
    const { id, couponIds } = await promotionWithCoupons();
    const other = await promotionWithCoupons();
    const selection = [...couponIds, other.couponIds[0]!];
    const active = async () =>
      (await sql<{ n: number }>('select count(*)::int as n from "promotion_coupons" where "promotion_id" = ? and "is_active"', [id]))[0]!.n;

    onCall = async () => {
      throw new Error('refused');
    };
    await expect(system(() => coupons.setActiveBulk(id, selection, false))).rejects.toThrow('refused');
    expect(await active()).toBe(3);

    onCall = async () => undefined;
    recorder.calls.length = 0;
    expect(await system(() => coupons.setActiveBulk(id, selection, false))).toBe(3);

    const data = recorder.calls[0]!.data as { couponIds: string[] };
    expect({ ...data, couponIds: [...data.couponIds].sort() }).toEqual({
      promotionId: id,
      isActive: false,
      count: 3,
      couponIds: [...couponIds].sort(),
    });
    expect(await active()).toBe(0);
  });
});
