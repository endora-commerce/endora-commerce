/**
 * Issue #2474 — the promotion writes that still recorded their audit entry by
 * hand run as Commands (Constitution XIII): a promotion's removal, a named
 * rule's create, edit and removal, and the bulk coupon (de)activation.
 *
 * Each runs through the **real** `CommandBus` here, with a recording audit port
 * and an in-memory EntityManager. The bus writes the one entry, naming the
 * operator, in the write's own transaction; the services write none by hand.
 *
 * `Promotion`, `PromotionRuleEntity` and `PromotionCoupon` are `@GlobalEntity`
 * and none of these entries is about a tenant-scoped record, so they may carry
 * values (`specs/conventions/audit-state.md` §5). The action names, the object
 * and the recorded state are the ones the services wrote by hand before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Promotion } from '../entities/promotion.entity.js';
import { PromotionCoupon } from '../entities/promotion-coupon.entity.js';
import { PromotionRuleEntity } from '../entities/promotion-rule.entity.js';
import { CouponService } from './coupon-service.js';
import { PromotionRuleStore } from './promotion-rule-store.js';
import { PromotionService } from './promotion-service.js';

const ADMIN_USER = randomUUID();
const RULE_DEFINITION = { kind: 'all' } as const;

type Row = Record<string, unknown>;
type EntityClass = new () => object;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value !== null && typeof value === 'object' && '$in' in value) {
      return (value as { $in: unknown[] }).$in.includes(row[key]);
    }
    return row[key] === value;
  });
}

/**
 * Two views of one store: the Command's transactional `em` (what the bus
 * forks) and the services' own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: object[]) {
  const rows: object[] = [...stored];
  const writesOutside: string[] = [];
  const of = (entity: EntityClass) => rows.filter((row) => row instanceof entity) as Row[];
  const findOne = async (entity: EntityClass, where: Row): Promise<Row | null> =>
    of(entity).find((row) => matches(row, where)) ?? null;
  const find = async (entity: EntityClass, where: Row) => of(entity).filter((row) => matches(row, where));
  const view = (outside: boolean) => {
    const note = (what: string): void => {
      if (outside) writesOutside.push(what);
    };
    const em: Record<string, unknown> = {
      findOne,
      find,
      count: async (entity: EntityClass, where: Row) => (await find(entity, where)).length,
      create: (entity: EntityClass, data: Row) => {
        note('create');
        return Object.assign(new entity(), data) as Row;
      },
      persist(row: object) {
        note('persist');
        if (!rows.includes(row)) rows.push(row);
        return em;
      },
      remove(row: object) {
        note('remove');
        const at = rows.indexOf(row);
        if (at >= 0) rows.splice(at, 1);
        return em;
      },
      flush: async () => {
        note('flush');
      },
      fork: () => em,
    };
    em['transactional'] = async <T>(fn: (inner: unknown) => Promise<T>): Promise<T> => fn(em);
    return em;
  };
  return { rows, tx: view(false), outside: view(true), writesOutside };
}

function harness(stored: object[] = []) {
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const busAudit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, busAudit as never, events as never);
  // It answers both shapes: the Command Bus's `run`, and the audit writer's
  // `record` / `recordWithin`, so a write that still records by hand is counted
  // in `handWritten` rather than failing on a missing method.
  const commandBus = {
    run: bus.run.bind(bus),
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
  };
  const emFactory = () => ems.outside as unknown as EntityManager;
  const rules = new PromotionRuleStore(emFactory, commandBus as never);
  const coupons = new CouponService(emFactory, commandBus as never);
  const refuse = () => {
    throw new Error('not reached by a removal');
  };
  // Built loosely: the removal reaches none of the ports, only the bus.
  const LoosePromotionService = PromotionService as unknown as new (...args: unknown[]) => PromotionService;
  const promotions = new LoosePromotionService(
    emFactory,
    refuse,
    refuse,
    refuse,
    refuse,
    refuse,
    commandBus,
  );
  return { rules, coupons, promotions, entries, handWritten, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'promotions command test', fn);
}

function storedRule(name: string): PromotionRuleEntity {
  return Object.assign(new PromotionRuleEntity(), {
    id: randomUUID(),
    name,
    description: null,
    definition: RULE_DEFINITION,
  });
}

function storedPromotion(extra: Partial<Promotion> = {}): Promotion {
  return Object.assign(new Promotion(), {
    id: randomUUID(),
    name: 'Spring sale',
    code: 'SPRING',
    isActive: true,
    ...extra,
  });
}

function storedCoupon(promotionId: string, code: string, isActive = true): PromotionCoupon {
  return Object.assign(new PromotionCoupon(), {
    id: randomUUID(),
    promotionId,
    batchId: null,
    code,
    limitScope: 'per_coupon' as const,
    isActive,
  });
}

describe('a named promotion rule write is a Command (#2474)', () => {
  it('a create records one `promotion_rule.create` entry naming the operator, on the transaction', async () => {
    const h = harness();

    const row = await asAdmin(() => h.rules.create({ name: 'Big carts', definition: RULE_DEFINITION }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'promotion_rule.create',
        objectType: 'promotion_rule',
        objectId: row.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { name: 'Big carts' },
      }),
    ]);
    expect(h.writesOutside).toEqual([]);
    expect(h.rows).toEqual([row]);
  });

  it('a create under a name another rule has is refused with 409 and records nothing', async () => {
    const h = harness([storedRule('Big carts')]);

    await expect(
      asAdmin(() => h.rules.create({ name: 'Big carts', definition: RULE_DEFINITION })),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(h.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('an edit records one `promotion_rule.update` entry naming the operator, on the transaction', async () => {
    const existing = storedRule('Big carts');
    const h = harness([existing]);

    const row = await asAdmin(() =>
      h.rules.update(existing.id, { name: 'Bigger carts', description: 'Over 500', definition: RULE_DEFINITION }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'promotion_rule.update',
        objectType: 'promotion_rule',
        objectId: existing.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { name: 'Bigger carts' },
      }),
    ]);
    expect(h.writesOutside).toEqual([]);
    expect(row).toMatchObject({ id: existing.id, name: 'Bigger carts', description: 'Over 500' });
  });

  it('an edit to a name another rule has is refused with 409, changes nothing and records nothing', async () => {
    const existing = storedRule('Big carts');
    const h = harness([existing, storedRule('Small carts')]);

    await expect(
      asAdmin(() => h.rules.update(existing.id, { name: 'Small carts', definition: RULE_DEFINITION })),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(existing.name).toBe('Big carts');
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('an edit to a rule that does not exist answers 404 and records nothing', async () => {
    const h = harness([storedRule('Big carts')]);

    await expect(
      asAdmin(() => h.rules.update(randomUUID(), { name: 'x', definition: RULE_DEFINITION })),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      asAdmin(() => h.rules.update('not-a-uuid', { name: 'x', definition: RULE_DEFINITION })),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a removal records one `promotion_rule.delete` entry naming the operator, on the transaction', async () => {
    const existing = storedRule('Big carts');
    const h = harness([existing]);

    await asAdmin(() => h.rules.remove(existing.id));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'promotion_rule.delete',
        objectType: 'promotion_rule',
        objectId: existing.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { name: 'Big carts' },
        stateAfter: null,
      }),
    ]);
    expect(h.rows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('removing a rule a promotion uses is refused with 409, keeps the rule and records nothing', async () => {
    const existing = storedRule('Big carts');
    const h = harness([existing, storedPromotion({ ruleId: existing.id })]);

    await expect(asAdmin(() => h.rules.remove(existing.id))).rejects.toMatchObject({ statusCode: 409 });

    expect(h.rows).toContain(existing);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('removing a rule that does not exist answers quietly, writes nothing and records nothing', async () => {
    const h = harness([storedRule('Big carts')]);

    await asAdmin(() => h.rules.remove(randomUUID()));
    await asAdmin(() => h.rules.remove('not-a-uuid'));

    expect(h.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });
});

describe('a promotion removal is a Command (#2474)', () => {
  it('records one `promotion.delete` entry naming the operator, on the transaction', async () => {
    const existing = storedPromotion();
    const h = harness([existing]);

    await asAdmin(() => h.promotions.remove(existing.id));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'promotion.delete',
        objectType: 'promotion',
        objectId: existing.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: { name: 'Spring sale', code: 'SPRING' },
        stateAfter: null,
      }),
    ]);
    expect(h.rows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('removing a promotion that does not exist answers quietly, writes nothing and records nothing', async () => {
    const h = harness([storedPromotion()]);

    await asAdmin(() => h.promotions.remove(randomUUID()));
    await asAdmin(() => h.promotions.remove('not-a-uuid'));

    expect(h.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });
});

describe('the bulk coupon (de)activation is one Command for the batch (#2474)', () => {
  it('records one `coupon.set_active_bulk` entry about the promotion, naming the operator, on the transaction', async () => {
    const promotion = storedPromotion();
    const other = storedPromotion({ code: 'OTHER' });
    const a = storedCoupon(promotion.id, 'A-1');
    const b = storedCoupon(promotion.id, 'A-2');
    const foreign = storedCoupon(other.id, 'B-1');
    const h = harness([promotion, other, a, b, foreign]);

    const updated = await asAdmin(() => h.coupons.setActiveBulk(promotion.id, [a.id, b.id, foreign.id], false));

    expect(updated).toBe(2);
    expect([a.isActive, b.isActive, foreign.isActive]).toEqual([false, false, true]);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'coupon.set_active_bulk',
        objectType: 'promotion',
        objectId: promotion.id,
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { isActive: false, count: 2 },
      }),
    ]);
    expect(h.writesOutside).toEqual([]);
  });

  it('an empty selection changes nothing and records nothing', async () => {
    const promotion = storedPromotion();
    const h = harness([promotion, storedCoupon(promotion.id, 'A-1')]);

    expect(await asAdmin(() => h.coupons.setActiveBulk(promotion.id, [], false))).toBe(0);

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});
