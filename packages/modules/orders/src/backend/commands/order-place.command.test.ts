/**
 * Issue #1887 (`specs/186-aggregate-ports/` T099) — the placement as one
 * Command, on the **real** `CommandBus` with a recording audit port, a sealed
 * hook registry and an in-memory EntityManager: the audit action each origin
 * records, the one hook key all three share, the hook data a `beforeCommit`
 * hook is handed, the outbox row an `afterCommit` handler gets, and that a
 * refusal records nothing. The placement body itself — and the rollback of
 * its rows on a refusal — is measured against PostgreSQL by
 * `backend/test/integration/orders/order-place-command.test.ts`.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  defineModuleErrorCodes,
  ORDER_HOOKABLE_ACTIONS,
  toHookableActionDeclaration,
  type OrderPlaceHookData,
  type OrderPlaceOrigin,
} from '@endora-commerce/contracts';
import { CommandBus, CommandHookRefusal, type CommandHookEntry } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { getTenantContext, withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectHookableCommand, sealedCommandHookRegistry } from '@endora-commerce/test-kit/command-hooks';
import { systemTenant, tenantFor } from '@endora-commerce/test-kit/module';
import { Order } from '../entities/order.entity.js';
import {
  makeOrderPlaceCommand,
  ORDER_PLACE_AUDIT_ACTIONS,
  orderPlaceOrigin,
  type OrderPlaceResult,
} from './order-place.command.js';

const ORG = randomUUID();
const CHANNEL = randomUUID();
const BUYER = randomUUID();
const ADMIN = randomUUID();
const PROMO_AUTO = randomUUID();
const PROMO_COUPON = randomUUID();
const COUPON = randomUUID();
const PROBE_CODES = defineModuleErrorCodes(['ORDER_PROBE_REFUSED']);

/** What this file reads of a `command_outbox` row the bus persisted. */
interface OutboxRow {
  readonly action: string;
  readonly objectType: string;
  readonly objectId: string;
  readonly organizationId: string | null;
  readonly hookModule: string;
  readonly data: unknown;
}

/** Enough of an EntityManager for the bus: the outbox rows it persists. */
class FakeEm {
  readonly persisted: object[] = [];
  persist(row: object): this {
    this.persisted.push(row);
    return this;
  }
  async flush(): Promise<void> {}
  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }
  fork(): this {
    return this;
  }
}

function harness(hooks: readonly CommandHookEntry[] = []) {
  const em = new FakeEm();
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('a Command records through recordWithin');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const registry = sealedCommandHookRegistry({
    hookableActions: [{ moduleId: 'orders', ...toHookableActionDeclaration(ORDER_HOOKABLE_ACTIONS.place) }],
    moduleDependencies: { orders: [], order_probe: ['orders'] },
    hooks: hooks.length > 0 ? [{ moduleId: 'order_probe', entries: hooks }] : [],
  });
  const commandBus = new CommandBus({ em } as never, audit as never, events as never, { hooks: registry });
  // The bus persists nothing else on this em: every row is an outbox row.
  const outboxRows = (): OutboxRow[] => em.persisted.filter((row): row is OutboxRow => 'hookModule' in row);
  return { em, entries, commandBus, outboxRows };
}

function placedOrder(id: string): Order {
  return Object.assign(new Order(), {
    id,
    businessId: 'ORD-1887',
    organizationId: ORG,
    placedByCustomerAccountId: BUYER,
    salesChannelId: CHANNEL,
    status: 'new',
  } as Partial<Order>);
}

/** A placement Command whose write "creates" the order and answers two applied promotions. */
function placement(origin: OrderPlaceOrigin, orderId = randomUUID(), writeId = orderId) {
  return makeOrderPlaceCommand({
    origin,
    orderId,
    write: async () => ({
      placed: {
        order: placedOrder(writeId),
        organizationId: ORG,
        salesChannelId: CHANNEL,
        currency: 'PLN',
        appliedPromotions: [
          { promotionId: PROMO_AUTO, couponId: null },
          { promotionId: PROMO_COUPON, couponId: COUPON },
        ],
      },
      after: { status: 'new' },
    }),
  });
}

/**
 * The bus resolves the actor from the ambient context; a module test enters
 * one through the sanctioned escape hatches. An administrator for the
 * on-behalf placement, the system otherwise — the buyer's and the API key's
 * own contexts are the composed platform's, measured over HTTP by
 * `backend/test/contract/orders/order-place-command.contract.test.ts`.
 */
const as = <T>(origin: OrderPlaceOrigin, fn: () => Promise<T>): Promise<T> =>
  origin === 'on_behalf'
    ? withSystemScopeActingFor(ADMIN, 'order.place command test', fn)
    : withSystemScope('order.place command test', fn);

const ORIGINS: readonly OrderPlaceOrigin[] = ['storefront', 'on_behalf', 'api_key', 'integration'];

describe('order.place (issue #1887)', () => {
  it.each([
    ['storefront', 'order.place'],
    ['on_behalf', 'order.place_on_behalf'],
    ['api_key', 'order.place_via_api_key'],
    ['integration', 'order.place'],
  ] as const)('a %s placement records %s and runs as the hook action order.place', async (origin, action) => {
    const command = placement(origin);
    expect(command.action).toBe(action);
    expect(command.hookAction).toBe('order.place');
    expect(ORDER_PLACE_AUDIT_ACTIONS[origin]).toBe(action);

    const h = harness();
    const placed = await as(origin, () => h.commandBus.run(command));

    expect(placed.origin).toBe(origin);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action,
      objectType: 'order',
      objectId: command.objectId,
      stateBefore: null,
      stateAfter: { status: 'new' },
    });
  });

  describe('the origin, decided by the ambient actor — never by the entry point', () => {
    const customerActor = tenantFor({ kind: 'customer', customerAccountId: BUYER, organizationId: ORG }).actor;
    const API_KEY = randomUUID();

    it('a buyer acting as themself places a storefront order', () => {
      expect(orderPlaceOrigin({ actor: customerActor })).toBe('storefront');
    });

    it('an impersonated buyer session places an on_behalf order', () => {
      expect(orderPlaceOrigin({ actor: customerActor, impersonatorAdminUserId: ADMIN })).toBe('on_behalf');
    });

    it('reads the impersonation off the ambient context when the caller drops it (one-click builds a bare ctx)', () => {
      expect(
        orderPlaceOrigin({
          actor: customerActor,
          impersonation: { realAdminUserId: ADMIN, impersonatedCustomerAccountId: 'buyer-1' },
        }),
      ).toBe('on_behalf');
    });

    it('an api_key actor is an api_key order even when the caller named no key', () => {
      expect(orderPlaceOrigin({ actor: { kind: 'api_key', id: API_KEY } })).toBe('api_key');
    });

    it('a placement naming the API key it was made with is an api_key order, whatever the actor', () => {
      expect(orderPlaceOrigin({ actor: customerActor, apiKeyId: API_KEY })).toBe('api_key');
      expect(orderPlaceOrigin({ actor: systemTenant().actor, apiKeyId: API_KEY, impersonatorAdminUserId: ADMIN })).toBe(
        'api_key',
      );
    });

    it('a system actor places an integration order, recorded as order.place', async () => {
      const origin = await withSystemScope('order.place origin test', async () =>
        orderPlaceOrigin({ actor: getTenantContext()?.actor }),
      );
      expect(origin).toBe('integration');
      expect(ORDER_PLACE_AUDIT_ACTIONS[origin]).toBe('order.place');
    });

    it('a worker acting for an administrator, with no impersonation, places an integration order', async () => {
      const origin = await withSystemScopeActingFor(ADMIN, 'order.place origin test', async () =>
        orderPlaceOrigin({ actor: getTenantContext()?.actor }),
      );
      expect(origin).toBe('integration');
    });

    it('no ambient actor at all is an integration order, never a storefront one', () => {
      expect(orderPlaceOrigin({ actor: undefined })).toBe('integration');
    });
  });

  it('records the actor of the ambient context', async () => {
    const h = harness();
    await as('on_behalf', () => h.commandBus.run(placement('on_behalf')));
    await as('storefront', () => h.commandBus.run(placement('storefront')));
    expect(h.entries.map((entry) => entry.actorAdminUserId)).toEqual([ADMIN, null]);
  });

  it('is held to ORDER_HOOKABLE_ACTIONS.place, with outbox data that is ids and codes only', () => {
    for (const origin of ORIGINS) {
      const orderId = randomUUID();
      const result: OrderPlaceResult = {
        order: placedOrder(orderId),
        origin,
        organizationId: ORG,
        salesChannelId: CHANNEL,
        currency: 'S1887CUR',
        appliedPromotions: [{ promotionId: PROMO_COUPON, couponId: COUPON }],
      };
      expectHookableCommand(placement(origin, orderId), ORDER_HOOKABLE_ACTIONS.place, {
        result,
        // No amounts, no currency and nothing of the buyer in a stored row.
        sentinels: ['S1887CUR', 'ORD-1887', BUYER],
      });
    }
  });

  it('hands a beforeCommit hook the origin, the ids and the applied promotions in application order', async () => {
    const seen: OrderPlaceHookData[] = [];
    const h = harness([
      {
        id: 'see',
        on: ORDER_HOOKABLE_ACTIONS.place,
        phase: 'beforeCommit',
        handler: async (ctx) => void seen.push(ctx.data),
      },
    ]);
    const orderId = randomUUID();

    await as('on_behalf', () => h.commandBus.run(placement('on_behalf', orderId)));

    expect(seen).toEqual([
      {
        origin: 'on_behalf',
        orderId,
        organizationId: ORG,
        salesChannelId: CHANNEL,
        currency: 'PLN',
        appliedPromotions: [
          { promotionId: PROMO_AUTO, couponId: null },
          { promotionId: PROMO_COUPON, couponId: COUPON },
        ],
      },
    ]);
  });

  it('records nothing when a beforeCommit hook refuses the placement, and the caller gets the refusal', async () => {
    const h = harness([
      {
        id: 'veto',
        on: ORDER_HOOKABLE_ACTIONS.place,
        phase: 'beforeCommit',
        handler: async () => {
          throw new CommandHookRefusal(409, PROBE_CODES.ORDER_PROBE_REFUSED, 'Refused by the probe.');
        },
      },
    ]);

    await expect(as('storefront', () => h.commandBus.run(placement('storefront')))).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORDER_PROBE_REFUSED',
    });
    expect(h.entries).toHaveLength(0);
  });

  it.each(ORIGINS)('writes one order.place outbox row for a %s placement, routed to the Organization', async (origin) => {
    const h = harness([
      { id: 'after', on: ORDER_HOOKABLE_ACTIONS.place, phase: 'afterCommit', handler: async () => undefined },
    ]);
    const orderId = randomUUID();

    await as(origin, () => h.commandBus.run(placement(origin, orderId)));

    const rows = h.outboxRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'order.place', objectType: 'order', objectId: orderId, organizationId: ORG });
    expect(rows[0]!.data).toEqual({
      origin,
      orderId,
      organizationId: ORG,
      salesChannelId: CHANNEL,
      promotionIds: [PROMO_AUTO, PROMO_COUPON],
      couponIds: [null, COUPON],
    });
  });

  it('refuses a write that created another order than the one the Command names', async () => {
    const h = harness();
    await expect(
      as('storefront', () => h.commandBus.run(placement('storefront', randomUUID(), randomUUID()))),
    ).rejects.toThrow(/the write created order/);
    expect(h.entries).toHaveLength(0);
  });
});
