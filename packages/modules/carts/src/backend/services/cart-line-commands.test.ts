import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type LinePricesPort,
  type OrganizationDetailsPort,
  type OrganizationPermissionPort,
  type ProductDisplayModePort,
} from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import { SalesChannel, type RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { Cart } from '../entities/cart.entity.js';
import { CartAuditEntry } from '../entities/cart-audit-entry.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import { CartService, type CustomerContext } from './cart-service.js';

/**
 * Issue #2474 — a cart's line writes run as Commands:
 *
 *  - a line added (`cart.line_added`), one Command per line, by `addItem` and
 *    by every line of `addItems`;
 *  - a quantity changed (`cart.line_qty_changed`) or a line removed
 *    (`cart.line_removed`), by `updateItem` and `removeItem`;
 *  - the guest basket merged in at sign-in (`cart.cart_merged_from_anon`).
 *
 * The line, the cart's own history row and the approval re-arm are written on
 * the Command's transaction; the re-arm is a child Command
 * (`cart.approval_resubmission_required`) with its own entry, so the rows are
 * those the hand-written writer landed. `price_lists` and `catalog` are asked
 * before the transaction opens; the Command re-reads the cart and the line it
 * writes under a lock, and a line another request changed in between is planned
 * again with a fresh price rather than overwritten.
 */

const CHANNEL = 'channel-1';
const CUSTOMER: CustomerContext = { customerAccountId: 'cust-1', organizationId: 'org-1', salesChannelId: CHANNEL };
const ACTOR = { customer: CUSTOMER };
const P1 = 'prod-1';
const P2 = 'prod-2';

type Row = Record<string, unknown> & { id: string };

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => (row[key] ?? null) === (value ?? null));
}

function product(id: string): CatalogProductRecord {
  return {
    id,
    type: 'simple',
    status: 'active',
    name: `Name of ${id}`,
    visibility: 'public',
    allowedOrganizationIds: [],
    attributeValues: {},
    minOrderQuantity: null,
  } as unknown as CatalogProductRecord;
}

interface World {
  service: CartService;
  carts: Row[];
  items: Row[];
  history: Row[];
  entries: RecordAuditInput[];
  /** Every write, tagged with whether the Command's transaction was open. */
  writes: string[];
  /** Whether the transaction was open at each `price_lists` call. */
  pricedInTransaction: boolean[];
}

function world(
  options: {
    carts?: Row[];
    items?: Row[];
    /** Runs at every `price_lists` call — a concurrent request's committed edit. */
    onPrice?: (call: number) => void;
  } = {},
): World {
  const carts: Row[] = options.carts ?? [];
  const items: Row[] = options.items ?? [];
  const history: Row[] = [];
  const writes: string[] = [];
  const pricedInTransaction: boolean[] = [];
  const entityOf = new WeakMap<object, unknown>();
  let open = false;
  const tag = (what: string): void => void writes.push(`${what}:${open ? 'in' : 'out'}`);
  const tableOf = (entity: unknown): Row[] => {
    if (entity === Cart) return carts;
    if (entity === CartItem) return items;
    if (entity === CartAuditEntry) return history;
    throw new Error(`carts queried an entity it does not own: ${String(entity)}`);
  };
  const em = {
    // `lockCart` reads and sets the transaction's `lock_timeout`.
    execute: async () => [],
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity === SalesChannel) return { id: CHANNEL, defaultCurrency: 'PLN' };
      return tableOf(entity).find((row) => matches(row, where)) ?? null;
    },
    find: async (entity: unknown, where: Record<string, unknown>) =>
      tableOf(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Record<string, unknown>) =>
      tableOf(entity).filter((row) => matches(row, where)).length,
    create: (entity: unknown, data: Record<string, unknown>) => {
      const row: Row = { id: randomUUID(), ...data };
      if (entity === Cart) row['sourceQuoteRequestId'] ??= null;
      // The entity's own default, which the cart's history reads by.
      if (entity === CartAuditEntry) row['occurredAt'] ??= new Date();
      entityOf.set(row, entity);
      return row;
    },
    persist: (row: Row) => {
      const entity = entityOf.get(row);
      const table = tableOf(entity);
      if (!table.includes(row)) {
        table.push(row);
        tag(entity === CartAuditEntry ? 'history' : entity === CartItem ? 'line' : 'cart');
      }
      return em;
    },
    flush: async () => undefined,
    refresh: async () => undefined,
    remove: (row: Row) => {
      const at = items.indexOf(row);
      if (at >= 0) {
        items.splice(at, 1);
        tag('line-removed');
      }
      return em;
    },
    nativeDelete: async (entity: unknown, where: Record<string, unknown>) => {
      const table = tableOf(entity);
      const kept = table.filter((row) => !matches(row, where));
      table.splice(0, table.length, ...kept);
      return 0;
    },
  };
  const tx = {
    ...em,
    transactional: async <T>(fn: (inner: typeof em) => Promise<T>): Promise<T> => {
      open = true;
      try {
        return await fn(em);
      } finally {
        open = false;
      }
    },
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      if (!open) throw new Error('test: the entry is written on the transaction');
      entries.push(structuredClone(input));
      return input as never;
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const commandBus = new CommandBus({ em: { fork: () => tx } } as never, audit as never, events as never);

  let priceCalls = 0;
  const pricing: LinePricesPort = {
    resolveLinePrices: async ({ lines }) => {
      pricedInTransaction.push(open);
      options.onPrice?.(priceCalls);
      priceCalls += 1;
      return new Map(
        lines.map((line) => [
          line.key,
          {
            // The price names the quantity it was resolved for.
            amount: `${line.quantity}.00`,
            currency: 'PLN',
            priceListId: 'pl-1',
            isSale: false,
            bracketStartQuantity: 1,
            displayMode: 'gross_only',
          },
        ]),
      );
    },
  } as LinePricesPort;
  const catalog = {
    findById: async (id: string) => product(id),
    findByIds: async (ids: readonly string[]) => ids.map(product),
    findPackagingUnitInProduct: async () => null,
    listPackagingUnitsByProductIds: async () => [],
  } as unknown as CatalogProductReadPort;
  const availability = {
    filterAvailable: async (ids: readonly string[]) => new Set(ids),
    effectiveTexts: async () => new Map(),
    effectivePackagingUnitNames: async () => new Map(),
    effectiveOrderRules: async (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, { minOrderQuantity: null, returnable: true }])),
  } as unknown as CatalogProductAvailabilityPort;
  const permissions: Pick<OrganizationPermissionPort, 'can'> = { can: async () => true };

  const service = new CartService(
    () => em as unknown as EntityManager,
    pricing,
    catalog,
    { findById: async () => null } as unknown as OrganizationDetailsPort,
    { resolveDisplayMode: async () => 'gross_only' } as ProductDisplayModePort,
    availability,
    commandBus,
    undefined,
    undefined,
    permissions,
  );
  return { service, carts, items, history, entries, writes, pricedInTransaction };
}

function basket(overrides: Partial<Row> = {}): Row {
  return {
    id: 'cart-1',
    customerAccountId: CUSTOMER.customerAccountId,
    organizationId: CUSTOMER.organizationId,
    salesChannelId: CHANNEL,
    status: 'active',
    approvalStatus: 'not_required',
    sourceQuoteRequestId: null,
    ...overrides,
  };
}

function line(overrides: Partial<Row> = {}): Row {
  return {
    id: randomUUID(),
    cartId: 'cart-1',
    productId: P1,
    variantId: null,
    packagingUnitId: null,
    quantity: 1,
    unitPrice: '1.00',
    currency: 'PLN',
    ...overrides,
  };
}

const asSystem = <T>(fn: () => Promise<T>) => withSystemScope('test: a cart line write', fn);
const actions = (w: World): string[] => w.entries.map((entry) => entry.action);

describe('cart line writes run as Commands (issue #2474)', () => {
  it('addItem writes the line and its history row on one Command, priced before it opens', async () => {
    const w = world({ carts: [basket()] });
    await asSystem(() => w.service.addItem(ACTOR, { productId: P1, quantity: 2 }));

    expect(actions(w)).toEqual(['cart.line_added']);
    expect(w.entries[0]).toMatchObject({ objectType: 'cart', objectId: 'cart-1', stateBefore: null, stateAfter: null });
    expect(w.writes).toEqual(['line:in', 'history:in']);
    expect(w.history).toEqual([
      expect.objectContaining({ action: 'line_added', actorType: 'customer', actorId: CUSTOMER.customerAccountId, metadata: { productId: P1, quantity: 2 } }),
    ]);
    expect(w.pricedInTransaction).toEqual([false]);
    expect(w.items).toEqual([expect.objectContaining({ productId: P1, quantity: 2, unitPrice: '2.0000' })]);
  });

  it('the approval re-arm of an approved basket is a child Command, recorded before the line', async () => {
    const w = world({ carts: [basket({ approvalStatus: 'approved' })] });
    const started = Date.now();
    await asSystem(() => w.service.addItem(ACTOR, { productId: P1, quantity: 1 }));

    expect(actions(w)).toEqual(['cart.approval_resubmission_required', 'cart.line_added']);
    expect(w.entries[0]).toMatchObject({ stateBefore: { state: 'approved' }, stateAfter: { state: 'pending' } });
    expect(w.history.map((row) => row['action'])).toEqual(['approval_resubmission_required', 'line_added']);
    // The history reads by time: the line's row is never before the re-arm's.
    const [reArmRow, lineRow] = w.history as unknown as Array<{ occurredAt: Date }>;
    expect(lineRow!.occurredAt.getTime()).toBeGreaterThan(reArmRow!.occurredAt.getTime());
    // …and never stamped before the clock it was written at.
    expect(lineRow!.occurredAt.getTime()).toBeGreaterThanOrEqual(started);
    expect(w.carts[0]).toMatchObject({ approvalStatus: 'pending' });
  });

  it('addItems runs one Command per line, the row count the hand-written writer landed', async () => {
    const w = world({ carts: [basket({ approvalStatus: 'approved' })] });
    await asSystem(() =>
      w.service.addItems(ACTOR, [{ productId: P1, quantity: 1 }, { productId: P2, quantity: 3 }], { onLineError: 'throw' }),
    );

    // Each line re-arms the basket as each line always did: the first takes it
    // from `approved` to `pending`, the second withdraws that submission.
    expect(actions(w)).toEqual([
      'cart.approval_resubmission_required',
      'cart.line_added',
      'cart.approval_resubmission_required',
      'cart.line_added',
    ]);
    expect(w.entries.filter((e) => e.action === 'cart.approval_resubmission_required').map((e) => [e.stateBefore, e.stateAfter])).toEqual([
      [{ state: 'approved' }, { state: 'pending' }],
      [{ state: 'pending' }, { state: 'not_required' }],
    ]);
    expect(w.history).toHaveLength(4);
    expect(w.writes.every((write) => write.endsWith(':in'))).toBe(true);
    expect(w.pricedInTransaction.every((open) => !open)).toBe(true);
  });

  it('updateItem changes the quantity on a Command; a quantity of 0 removes the line on one', async () => {
    const item = line({ quantity: 2 });
    const w = world({ carts: [basket()], items: [item] });
    await asSystem(() => w.service.updateItem(ACTOR, item.id, 5));
    await asSystem(() => w.service.updateItem(ACTOR, item.id, 0));

    expect(actions(w)).toEqual(['cart.line_qty_changed', 'cart.line_removed']);
    expect(w.history.map((row) => [row['action'], row['metadata']])).toEqual([
      ['line_qty_changed', { productId: P1, oldQuantity: 2, newQuantity: 5 }],
      ['line_removed', { productId: P1, oldQuantity: 5, newQuantity: 0 }],
    ]);
    expect(w.writes).toEqual(['history:in', 'line-removed:in', 'history:in']);
    expect(w.pricedInTransaction).toEqual([false]);
    expect(w.items).toEqual([]);
  });

  it('removeItem removes the line on a Command', async () => {
    const item = line({ quantity: 4 });
    const w = world({ carts: [basket()], items: [item] });
    await asSystem(() => w.service.removeItem(ACTOR, item.id));

    expect(actions(w)).toEqual(['cart.line_removed']);
    expect(w.history[0]).toMatchObject({ action: 'line_removed', metadata: { productId: P1, quantity: 4 } });
    expect(w.writes).toEqual(['line-removed:in', 'history:in']);
  });

  it('the sign-in merge moves the guest lines on a Command, repriced before it opens', async () => {
    const guest = basket({ id: 'anon-1', customerAccountId: null, organizationId: null, anonymousCartToken: 'tok-1' });
    const moved = line({ cartId: 'anon-1', productId: P2, quantity: 3 });
    const w = world({ carts: [basket({ approvalStatus: 'approved' }), guest], items: [moved] });
    const outcome = await asSystem(() => w.service.mergeAnonymousIntoCustomer('tok-1', CUSTOMER));

    expect(outcome).toMatchObject({ outcome: 'merged', movedLineCount: 1, summedLineCount: 0 });
    expect(actions(w)).toEqual(['cart.approval_resubmission_required', 'cart.cart_merged_from_anon']);
    expect(w.history.at(-1)).toMatchObject({ action: 'cart_merged_from_anon', actorType: 'system' });
    expect(moved).toMatchObject({ cartId: 'cart-1', unitPrice: '3.0000' });
    expect(guest).toMatchObject({ status: 'completed', anonymousCartToken: null });
    expect(w.pricedInTransaction).toEqual([false]);
  });
});

describe('a line another request changed between the price and the write (issue #2474)', () => {
  it('is planned again at its new quantity and priced afresh, never overwritten', async () => {
    const item = line({ quantity: 1 });
    const w = world({
      carts: [basket()],
      items: [item],
      // The first price is asked while another request takes the line to 4.
      onPrice: (call) => {
        if (call === 0) item['quantity'] = 4;
      },
    });
    await asSystem(() => w.service.addItem(ACTOR, { productId: P1, quantity: 2 }));

    expect(item).toMatchObject({ quantity: 6, unitPrice: '6.0000' });
    expect(w.pricedInTransaction).toEqual([false, false]);
    expect(actions(w)).toEqual(['cart.line_added']);
  });

  it('a quantity edit is planned again when the line moved under it', async () => {
    const item = line({ quantity: 2 });
    const w = world({
      carts: [basket()],
      items: [item],
      onPrice: (call) => {
        if (call === 0) item['quantity'] = 7;
      },
    });
    await asSystem(() => w.service.updateItem(ACTOR, item.id, 5));

    expect(item).toMatchObject({ quantity: 5, unitPrice: '5.0000' });
    expect(w.history[0]).toMatchObject({ metadata: { productId: P1, oldQuantity: 7, newQuantity: 5 } });
    expect(actions(w)).toEqual(['cart.line_qty_changed']);
  });

  it('a line that keeps moving is refused with 409 VERSION_CONFLICT, and nothing is written', async () => {
    const item = line({ quantity: 1 });
    const w = world({
      carts: [basket()],
      items: [item],
      onPrice: () => {
        item['quantity'] = (item['quantity'] as number) + 10;
      },
    });
    await expect(asSystem(() => w.service.addItem(ACTOR, { productId: P1, quantity: 2 }))).rejects.toMatchObject({
      statusCode: 409,
      code: ERROR_CODES.VERSION_CONFLICT,
    });
    expect(w.entries).toEqual([]);
    expect(w.history).toEqual([]);
  });

  it('a line removed under a quantity edit answers 404, and nothing is written', async () => {
    const item = line({ quantity: 2 });
    const w = world({
      carts: [basket()],
      items: [item],
      onPrice: () => {
        w.items.splice(w.items.indexOf(item), 1);
      },
    });
    await expect(asSystem(() => w.service.updateItem(ACTOR, item.id, 5))).rejects.toMatchObject({
      statusCode: 404,
      code: ERROR_CODES.NOT_FOUND,
    });
    expect(w.entries).toEqual([]);
    expect(w.history).toEqual([]);
  });
});
