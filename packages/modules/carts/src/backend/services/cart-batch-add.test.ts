import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  isProductVisibleTo,
  type CatalogPackagingUnitRecord,
  type CatalogProductAvailabilityPort,
  type ProductAvailabilityScope,
  type CatalogProductReadPort,
  type CatalogProductRecord,
  type LinePricePort,
  type LinePricesPort,
  type OrganizationDetailsPort,
  type ProductDisplayModePort,
} from '@endora-commerce/contracts';
import { ModuleDisabledError, SalesChannel } from '@endora-commerce/platform/kernel';
import type { Command } from '@endora-commerce/platform/commands';
import { Cart } from '../entities/cart.entity.js';
import { CartAuditEntry } from '../entities/cart-audit-entry.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import { CART_MAX_LINES, CartService, type CustomerContext } from './cart-service.js';

/**
 * The request channel `basketScopeLanguage` resolves against — none (outside a request)
 * unless a case sets one (feature 163, T138).
 */
const requestChannel = vi.hoisted(() => ({
  current: null as { id: string; languages: string[]; defaultLanguage: string } | null,
}));
vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  currentSalesChannel: () => requestChannel.current,
}));

/**
 * Feature 155, Phase 7 (T048) — `CartService.addItems`, the one batch every batch
 * path into a cart goes through (`specs/155-catalog-order-constraints/research.md`
 * R8, `contracts/cart-and-checkout-api.md` §4).
 *
 * 1. **Resolution first** (threat F1): every line meets exactly `addItem`'s
 *    preconditions; a line that fails gets the unknown-id answer, never a name or
 *    a minimum, and counts toward no total.
 * 2. **Two passes** with the cart (D1): unit minimums, then pieces minimums over
 *    the survivors. Existing cart lines are never rejected.
 * 3. The accepted lines are added through `addItem`'s own write.
 *
 * The `EntityManager` is an in-memory double holding this module's two tables and
 * answering the system-default channel; `catalog`, `price_lists` and the channel
 * bridge are port doubles.
 */

const CUSTOMER: CustomerContext = { customerAccountId: 'cust-1', organizationId: 'org-1', salesChannelId: 'channel-1' };
const ACTOR = { customer: CUSTOMER };
const DEFAULT_CHANNEL = { id: 'ch-default', systemDefault: true };

// ── products ────────────────────────────────────────────────────────────────

const A = 'prod-a'; // pieces minimum 10, two variants
const B = 'prod-b'; // no minimum
const C = 'prod-c'; // pieces minimum 10, Pallet of 64 with a minimum of 2 units
const H = 'prod-h'; // minimum 10, restricted to another organisation — hidden
const Q = 'prod-q'; // quote-only
const D = 'prod-d'; // a member switched off — feature 163: not acquirable
const UNKNOWN = 'prod-unknown';
const PALLET = 'unit-pallet';
const RED = 'var-red';
const BLUE = 'var-blue';

function product(
  id: string,
  overrides: Partial<CatalogProductRecord> = {},
): CatalogProductRecord {
  return {
    id,
    type: 'simple',
    status: 'active',
    name: { en: `Name of ${id}`, pl: `Nazwa ${id}` },
    visibility: 'public',
    allowedOrganizationIds: [],
    attributeValues: { defaultPrice: 10 },
    minOrderQuantity: null,
    ...overrides,
  } as unknown as CatalogProductRecord;
}

const PRODUCTS = new Map<string, CatalogProductRecord>([
  [A, product(A, { type: 'configurable', minOrderQuantity: 10, name: 'Anchor' })],
  [B, product(B)],
  [C, product(C, { minOrderQuantity: 10, name: 'Cement' })],
  [H, product(H, { minOrderQuantity: 10, allowedOrganizationIds: ['org-other'] })],
  [Q, product(Q)],
  [D, product(D, { status: 'inactive' })],
]);

const UNITS: CatalogPackagingUnitRecord[] = [
  {
    id: PALLET,
    productId: C,
    name: 'Pallet',
    // Feature 163 (FR-079) — the name per language; the line snapshots it in the basket language.
    baseQuantity: 64,
    minOrderUnits: 2,
    position: 0,
    isDefault: false,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  },
];

// ── the rig ─────────────────────────────────────────────────────────────────

type Row = Record<string, unknown> & { id: string };

function matches(row: Row, where: Record<string, unknown>): boolean {
  return Object.entries(where).every(([key, value]) => (row[key] ?? null) === (value ?? null));
}

interface Rig {
  service: CartService;
  carts: Row[];
  items: Row[];
  writes: { flushes: number; created: number };
  catalog: {
    findById: ReturnType<typeof vi.fn>;
    listPackagingUnitsByProductIds: ReturnType<typeof vi.fn>;
  };
  /** The Commands the line writes ran, by action (issue #2474). */
  audits: string[];
  availability: CatalogProductAvailabilityPort;
  channelReads: { getById: ReturnType<typeof vi.fn> };
}

function rig(
  options: {
    carts?: Row[];
    items?: Row[];
    products?: Map<string, CatalogProductRecord>;
    findById?: (id: string) => Promise<CatalogProductRecord | null>;
    resolveLinePrice?: LinePricePort['resolveLinePrice'];
    /** Products each named channel publishes. */
    channels?: Record<string, string[]>;
    /** Feature 163 (FR-100) — channel id → product id → that channel's minimum. */
    channelMinimums?: Record<string, Record<string, number | null>>;
    /** Feature 163 (N2) — channel id → its default language, as the channel accessor answers. */
    channelDefaultLanguages?: Record<string, string>;
  } = {},
): Rig {
  const carts: Row[] = options.carts ?? [];
  const items: Row[] = options.items ?? [];
  const writes = { flushes: 0, created: 0 };
  const products = options.products ?? PRODUCTS;
  const history: Row[] = [];
  const entityOf = new WeakMap<Row, unknown>();
  const tableOf = (entity: unknown): Row[] => {
    if (entity === Cart) return carts;
    if (entity === CartItem) return items;
    if (entity === CartAuditEntry) return history;
    throw new Error(`carts queried an entity it does not own: ${String(entity)}`);
  };
  const em = {
    findOne: async (entity: unknown, where: Record<string, unknown>) => {
      if (entity === SalesChannel) return DEFAULT_CHANNEL;
      return tableOf(entity).find((row) => matches(row, where)) ?? null;
    },
    find: async (entity: unknown, where: Record<string, unknown>) =>
      tableOf(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Record<string, unknown>) =>
      tableOf(entity).filter((row) => matches(row, where)).length,
    create: (entity: unknown, data: Record<string, unknown>) => {
      writes.created += 1;
      const row: Row = { id: randomUUID(), ...data };
      if (entity === Cart) row['sourceQuoteRequestId'] ??= null;
      // The entity's own default, which the cart's history reads by.
      if (entity === CartAuditEntry) row['occurredAt'] ??= new Date();
      entityOf.set(row, entity);
      return row;
    },
    // Returns the manager, as MikroORM's does, so `persist(row).flush()` is
    // this `persist` and this `flush`.
    persist: (row: Row): EntityManager => {
      const table = tableOf(entityOf.get(row) ?? ('cartId' in row ? CartItem : Cart));
      if (!table.includes(row)) table.push(row);
      return em;
    },
    flush: async () => {
      writes.flushes += 1;
    },
    // Opening a basket (issue #3097), and `lockCart`'s `lock_timeout`.
    execute: async (statement: string, params: unknown[]) => {
      if (statement.includes('lock_timeout')) return [];
      if (!statement.includes('insert into "carts"')) throw new Error(`unexpected statement: ${statement}`);
      const [id, customerAccountId, organizationId, anonymousCartToken, salesChannelId] = params;
      writes.created += 1;
      carts.push({
        id: id as string,
        customerAccountId,
        organizationId,
        anonymousCartToken,
        salesChannelId,
        status: 'active',
        sourceQuoteRequestId: null,
      });
      return [{ id }];
    },
    findOneOrFail: async (entity: unknown, where: Record<string, unknown>) => {
      const row = tableOf(entity).find((candidate) => matches(candidate, where));
      if (!row) throw new Error('not found');
      return row;
    },
    remove: (row: Row) => {
      for (const table of [carts, items]) {
        const at = table.indexOf(row);
        if (at >= 0) table.splice(at, 1);
      }
    },
    nativeDelete: async (entity: unknown, where: Record<string, unknown>) => {
      const table = tableOf(entity);
      const kept = table.filter((row) => !matches(row, where));
      const deleted = table.length - kept.length;
      table.splice(0, table.length, ...kept);
      return deleted;
    },
  } as unknown as EntityManager;

  const catalog = {
    findById: vi.fn(options.findById ?? (async (id: string) => products.get(id) ?? null)),
    findPackagingUnitInProduct: async (productId: string, unitId: string) =>
      UNITS.find((u) => u.id === unitId && u.productId === productId) ?? null,
    listVariantsByProductIds: async (ids: readonly string[]) =>
      [RED, BLUE].filter(() => ids.includes(A)).map((id) => ({ id, parentProductId: A })),
    listPackagingUnitsByProductIds: vi.fn(async (ids: readonly string[]) =>
      UNITS.filter((u) => ids.includes(u.productId)),
    ),
  };
  const single: LinePricePort['resolveLinePrice'] =
    options.resolveLinePrice ??
    (async ({ product: p }) => ({
      amount: '10.00',
      currency: 'PLN',
      priceListId: 'pl-1',
      isSale: false,
      bracketStartQuantity: 1,
      displayMode: p.id === Q ? 'none' : 'gross_only',
    }));
  // D-287 P0 — the cart prices through the batched slice; each line is
  // answered by the single-line function a case supplies.
  const pricing: LinePricesPort = {
    resolveLinePrices: async ({ lines, context }) => {
      const out = new Map();
      for (const line of lines) {
        out.set(
          line.key,
          await single({
            product: line.product,
            variantId: line.variantId ?? null,
            context: { ...context, quantity: line.quantity },
          }),
        );
      }
      return out;
    },
  };
  const organizations = { findById: async () => null } as unknown as OrganizationDetailsPort;
  // Feature 163 — `catalog`'s availability answer, stubbed as the rule over the
  // fixture: a member of the channel, globally `active`, visible to the buyer.
  const availability = {
    filterAvailable: vi.fn(async (ids: readonly string[], scope: ProductAvailabilityScope) =>
      new Set(
        ids.filter((id) => {
          const p = products.get(id);
          return (
            p !== undefined &&
            p.status === 'active' &&
            isProductVisibleTo(p, scope.audience) &&
            // The basket's own channel publishes every fixture product unless a
            // case says otherwise.
            (options.channels?.[scope.channelId] ?? (scope.channelId === CUSTOMER.salesChannelId ? [...products.keys()] : [])).includes(id)
          );
        }),
      ),
    ),
    // No override in this rig: the caller's baseline pick names the product.
    effectiveTexts: vi.fn(async () => new Map<string, { name: string; description: string | null }>()),
    // Feature 174 — the unit's name at (C, L): the pallet has a Polish C×L name.
    effectivePackagingUnitNames: vi.fn(async (ids: readonly string[], scope: { languageCode: string | null }) =>
      new Map(ids.map((id) => [id, id === PALLET && scope.languageCode?.toLowerCase().startsWith('pl') ? 'Paleta' : null])),
    ),
    // Feature 163 (FR-100) — the channel's minimum where a case names one, else the record's.
    effectiveOrderRules: vi.fn(async (ids: readonly string[], channelId: string) => {
      const byProduct = options.channelMinimums?.[channelId] ?? {};
      return new Map(
        ids.flatMap((id) => {
          const p = products.get(id);
          if (!p) return [];
          const minOrderQuantity = id in byProduct ? (byProduct[id] ?? null) : p.minOrderQuantity;
          return [[id, { minOrderQuantity, returnable: p.returnable }] as const];
        }),
      );
    }),
  } as unknown as CatalogProductAvailabilityPort;
  // Asked only when no price list holds the product (issue #236).
  const displayModes: ProductDisplayModePort = { resolveDisplayMode: async () => 'gross_only' };
  // The Command Bus: runs each Command on the rig's manager, its children
  // through `ctx.run`, and records its action as the bus records its entry.
  const audits: string[] = [];
  const execute = async <T>(command: Command<T>): Promise<T> => {
    const outcome = await command.run({ em, actor: {} as never, run: execute });
    if (!outcome.skipAudit) audits.push(command.action);
    return outcome.result;
  };
  const commandBus = { run: execute };
  const channelReads = {
    getById: vi.fn(async (id: string) => {
      const defaultLanguage = options.channelDefaultLanguages?.[id];
      return defaultLanguage === undefined ? null : { id, defaultLanguage };
    }),
  };

  const service = new CartService(
    () => em,
    pricing,
    catalog as unknown as CatalogProductReadPort,
    organizations,
    displayModes,
    availability,
    commandBus,
    undefined,
    channelReads as never,
  );
  return { service, carts, items, writes, catalog, audits, availability, channelReads };
}

function existingCart(overrides: Partial<Row> = {}): Row {
  return {
    id: 'cart-1',
    customerAccountId: CUSTOMER.customerAccountId,
    organizationId: CUSTOMER.organizationId,
    salesChannelId: CUSTOMER.salesChannelId,
    status: 'active',
    sourceQuoteRequestId: null,
    ...overrides,
  };
}

function cartLine(overrides: Partial<Row> & { productId: string; quantity: number }): Row {
  return {
    id: randomUUID(),
    cartId: 'cart-1',
    variantId: null,
    packagingUnitId: null,
    packagingUnitBaseQuantity: null,
    agreedQuantity: null,
    unitPrice: '10.00',
    currency: 'PLN',
    ...overrides,
  };
}

const NOT_FOUND = { status: 404, code: ERROR_CODES.PRODUCT_NOT_FOUND, message: 'Product not found.' };

// ── 1. resolution first ─────────────────────────────────────────────────────

describe('addItems — resolution first (F1, FR-035)', () => {
  it('a hidden, an out-of-channel and an unknown product each get the unknown-id 404, with no name or minimum', async () => {
    const r = rig({ carts: [existingCart()], channels: { 'ch-x': [B] } });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: H, quantity: 5 },
        { productId: UNKNOWN, quantity: 5 },
        { productId: A, quantity: 5, salesChannelId: 'ch-x' },
        { productId: B, quantity: 1 },
      ],
      { onLineError: 'report' },
    );

    expect(result.outcomes).toEqual([
      { index: 0, status: 'failed', error: NOT_FOUND },
      { index: 1, status: 'failed', error: NOT_FOUND },
      { index: 2, status: 'failed', error: NOT_FOUND },
      { index: 3, status: 'added' },
    ]);
    // A hidden product's outcome is the unknown id's, byte for byte, but for its index.
    const { index: _h, ...hidden } = result.outcomes[0]!;
    const { index: _u, ...unknown } = result.outcomes[1]!;
    expect(JSON.stringify(hidden)).toBe(JSON.stringify(unknown));
    // F12 — the unit read only ever sees vetted ids.
    for (const [ids] of r.catalog.listPackagingUnitsByProductIds.mock.calls as [string[]][]) {
      expect(ids).not.toContain(H);
      expect(ids).not.toContain(UNKNOWN);
      expect(ids).not.toContain(A);
    }
    expect(r.items.map((i) => i.productId)).toEqual([B]);
  });

  it('feature 163 (F1, FR-004) — a member product that is not available in the channel gets the same 404', async () => {
    const r = rig({
      carts: [existingCart()],
      channels: { 'ch-x': [B, D] },
    });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: D, quantity: 1, salesChannelId: 'ch-x' },
        { productId: B, quantity: 1, salesChannelId: 'ch-x' },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes).toEqual([
      { index: 0, status: 'failed', error: NOT_FOUND },
      { index: 1, status: 'added' },
    ]);
    // An operator naming the channel is answered in the channel's default language (N2).
    const scopes = (r.availability.filterAvailable as unknown as { mock: { calls: [string[], ProductAvailabilityScope][] } }).mock.calls.map(
      ([, scope]) => scope,
    );
    expect(scopes.every((scope) => scope.channelId === 'ch-x' && scope.languageCode === null)).toBe(true);
    expect(r.items.map((i) => i.productId)).toEqual([B]);
  });

  it('security review (checkpoint B) — a buyer add with no request scope is asked at the basket’s channel, never by audience alone', async () => {
    const r = rig({ carts: [existingCart()], channels: { [CUSTOMER.salesChannelId]: [B] } });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: D, quantity: 1 },
        { productId: B, quantity: 1 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes).toEqual([
      { index: 0, status: 'failed', error: NOT_FOUND },
      { index: 1, status: 'added' },
    ]);
    const scopes = (r.availability.filterAvailable as unknown as { mock: { calls: [string[], ProductAvailabilityScope][] } }).mock.calls.map(
      ([, scope]) => scope,
    );
    expect(scopes.length).toBeGreaterThan(0);
    expect(scopes.every((scope) => scope.channelId === CUSTOMER.salesChannelId)).toBe(true);
  });

  it('an unknown packaging unit is the unit 404 and its line counts toward no total', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: A, variantId: RED, quantity: 5, packagingUnitId: 'unit-gone' },
        { productId: A, variantId: BLUE, quantity: 5 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes[0]).toEqual({
      index: 0,
      status: 'failed',
      error: {
        status: 404,
        code: ERROR_CODES.PACKAGING_UNIT_NOT_FOUND,
        message: 'Packaging unit not found for this product.',
      },
    });
    // Had the unresolved line counted, A's total would be 10 and the line admitted.
    expect(result.outcomes[1]).toMatchObject({ index: 1, status: 'below_minimum', minimum: 10 });
    expect(r.items).toHaveLength(0);
  });

  it("'throw' throws the first resolution failure before anything is written", async () => {
    const r = rig();
    await expect(
      r.service.addItems(
        ACTOR,
        [
          { productId: B, quantity: 1 },
          { productId: H, quantity: 5 },
          { productId: UNKNOWN, quantity: 1 },
        ],
        { onLineError: 'throw' },
      ),
    ).rejects.toMatchObject({ statusCode: 404, code: ERROR_CODES.PRODUCT_NOT_FOUND });
    expect(r.carts).toHaveLength(0);
    expect(r.items).toHaveLength(0);
    expect(r.writes).toEqual({ flushes: 0, created: 0 });
  });

  it('a batch refused as a whole writes nothing for a line without a price, nor past the line cap', async () => {
    const unpriced = rig({
      carts: [existingCart()],
      resolveLinePrice: async ({ product: p }) =>
        p.id === B
          ? { amount: '10.00', currency: 'PLN', priceListId: 'pl-1', isSale: false, bracketStartQuantity: 1, displayMode: 'gross_only' }
          : null,
    });
    const whole = { onLineError: 'throw', onBelowMinimum: 'throw' } as const;
    const lines = [
      { productId: B, quantity: 1 },
      { productId: C, quantity: 10 },
    ];
    await expect(unpriced.service.addItems(ACTOR, lines, whole)).rejects.toMatchObject({ code: ERROR_CODES.CART_PRODUCT_UNPRICED });
    expect(unpriced.items).toHaveLength(0);

    const held = Array.from({ length: CART_MAX_LINES - 1 }, (_, at) => ({
      id: `held-${at}`, cartId: 'cart-1', productId: `other-${at}`, variantId: null, packagingUnitId: null, quantity: 1,
    }));
    const full = rig({ carts: [existingCart()], items: [...held] });
    await expect(full.service.addItems(ACTOR, lines, whole)).rejects.toMatchObject({ code: ERROR_CODES.CART_LINE_CAP_EXCEEDED });
    expect(full.items).toHaveLength(CART_MAX_LINES - 1);
  });

  it('a quantity below one is a resolution failure like addItem\'s', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(ACTOR, [{ productId: B, quantity: 0 }], { onLineError: 'report' });
    expect(result.outcomes).toEqual([
      {
        index: 0,
        status: 'failed',
        error: {
          status: 422,
          code: ERROR_CODES.CART_QUANTITY_INVALID,
          message: 'Quantity must be at least 1.',
          details: { quantity: 0, minimum: 1 },
        },
      },
    ]);
  });
});

// ── a cart closed while the batch is written ────────────────────────────────

describe('addItems — a cart closed before a line is written', () => {
  /** The order of the cart closes it, which empties it, while the first line of `closesAt` is priced. */
  function closingRig(closesAt: string, atPricing = 1): Rig {
    let closed = false;
    let pricings = 0;
    const r: Rig = rig({
      carts: [existingCart()],
      items: [{ id: 'held', cartId: 'cart-1', productId: C, variantId: null, packagingUnitId: null, quantity: 5 }],
      resolveLinePrice: async ({ product: p }) => {
        if (p.id === closesAt) pricings += 1;
        if (pricings === atPricing && !closed) {
          closed = true;
          r.carts[0]!['status'] = 'completed';
          r.items.splice(0, r.items.length, ...r.items.filter((i) => i['cartId'] !== 'cart-1'));
        }
        return { amount: '10.00', currency: 'PLN', priceListId: 'pl-1', isSale: false, bracketStartQuantity: 1, displayMode: 'gross_only' };
      },
    });
    return r;
  }

  it('the rest of the batch goes into the next cart', async () => {
    const r = closingRig(A);
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 1 },
        { productId: A, variantId: RED, quantity: 10 },
      ],
      { onLineError: 'throw' },
    );
    expect(result.outcomes.map((o) => o.status)).toEqual(['added', 'added']);
    expect(r.carts).toHaveLength(2);
    const next = r.carts[1]!.id;
    expect(result.cart.id).toBe(next);
    expect(r.items.map((i) => [i['cartId'], i['productId']])).toEqual([[next, A]]);
  });

  it('the rest is judged against the minimums with the next cart', async () => {
    const r = closingRig(C);
    // 5 held + 5 reach the minimum of 10 in the first cart; 5 alone do not in the next.
    const result = await r.service.addItems(ACTOR, [{ productId: C, quantity: 5 }], { onLineError: 'report' });
    expect(result.outcomes).toMatchObject([{ index: 0, status: 'below_minimum', minimum: 10 }]);
    expect(r.items).toHaveLength(0);
  });

  it("'throw' reports a line below a minimum there once a line was written", async () => {
    // Its first pricing is the whole batch's, asked before anything is written.
    const r = closingRig(C, 2);
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 1 },
        { productId: C, quantity: 5 },
      ],
      { onLineError: 'throw', onBelowMinimum: 'throw' },
    );
    expect(result.outcomes).toMatchObject([
      { index: 0, status: 'added' },
      { index: 1, status: 'below_minimum', minimum: 10 },
    ]);
  });

  it("'throw' still refuses the batch there while nothing was written", async () => {
    const r = closingRig(C);
    await expect(
      r.service.addItems(ACTOR, [{ productId: C, quantity: 5 }], { onLineError: 'throw', onBelowMinimum: 'throw' }),
    ).rejects.toMatchObject({ statusCode: 422, code: ERROR_CODES.PRODUCT_BELOW_MINIMUM_QUANTITY });
    expect(r.items).toHaveLength(0);
  });
});

// ── 2. two passes with the cart ─────────────────────────────────────────────

describe('addItems — the basket channel’s minimum (spec 163, FR-100)', () => {
  it('a channel minimum of 1 lifts the global minimum; a channel minimum of 10 applies where the global has none', async () => {
    const lifted = rig({ carts: [existingCart()], channelMinimums: { [CUSTOMER.salesChannelId]: { [A]: 1 } } });
    const ok = await lifted.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 3 }], { onLineError: 'report' });
    expect(ok.outcomes).toEqual([{ index: 0, status: 'added' }]);

    const raised = rig({ carts: [existingCart()], channelMinimums: { [CUSTOMER.salesChannelId]: { [A]: 20 } } });
    const refused = await raised.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 12 }], {
      onLineError: 'report',
    });
    expect(refused.outcomes[0]).toMatchObject({ index: 0, status: 'below_minimum' });
    expect(raised.items).toEqual([]);
  });
});

describe('addItems — two passes with the cart (D1, FR-006a)', () => {
  it('split variants A-red 5 + A-blue 5 against a minimum of 10 are both added', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: A, variantId: RED, quantity: 5 },
        { productId: A, variantId: BLUE, quantity: 5 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes).toEqual([
      { index: 0, status: 'added' },
      { index: 1, status: 'added' },
    ]);
    expect(r.items.map((i) => [i.variantId, i.quantity])).toEqual([
      [RED, 5],
      [BLUE, 5],
    ]);
    expect(result.items).toHaveLength(2);
  });

  it('A-red 5 + A-blue 3 are both below the minimum, named in the request language, and nothing is added', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: A, variantId: RED, quantity: 5 },
        { productId: A, variantId: BLUE, quantity: 3 },
      ],
      { onLineError: 'report', language: 'pl' },
    );
    expect(result.outcomes).toEqual([
      // Feature 174: the Global name, or the effective one at the basket's (C, L) where it has one.
      { index: 0, status: 'below_minimum', productId: A, productName: 'Anchor', kind: 'pieces', minimum: 10 },
      { index: 1, status: 'below_minimum', productId: A, productName: 'Anchor', kind: 'pieces', minimum: 10 },
    ]);
    expect(r.items).toHaveLength(0);
  });

  it('a rejected pallet line lowers the pieces total, and pass 2 rejects the piece line too', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: C, quantity: 1, packagingUnitId: PALLET },
        { productId: C, quantity: 3 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes).toEqual([
      {
        index: 0,
        status: 'below_minimum',
        productId: C,
        productName: 'Cement',
        kind: 'packaging_unit',
        minimum: 2,
        packagingUnitName: 'Pallet',
      },
      { index: 1, status: 'below_minimum', productId: C, productName: 'Cement', kind: 'pieces', minimum: 10 },
    ]);
    expect(r.items).toHaveLength(0);
  });

  it('two pallets and three pieces of the same product are both added', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: C, quantity: 2, packagingUnitId: PALLET },
        { productId: C, quantity: 3 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes.map((o) => o.status)).toEqual(['added', 'added']);
    expect(r.items.map((i) => i.quantity)).toEqual([128, 3]);
  });

  it('a line already in the cart below its minimum is never rejected; the batch is judged with it', async () => {
    const existingA = cartLine({ productId: A, quantity: 3 });
    const r = rig({ carts: [existingCart()], items: [existingA] });

    const unrelated = await r.service.addItems(ACTOR, [{ productId: B, quantity: 1 }], { onLineError: 'report' });
    expect(unrelated.outcomes).toEqual([{ index: 0, status: 'added' }]);

    const short = await r.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 4 }], {
      onLineError: 'report',
    });
    expect(short.outcomes[0]).toMatchObject({ status: 'below_minimum', kind: 'pieces', minimum: 10 });

    const enough = await r.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 7 }], {
      onLineError: 'report',
    });
    expect(enough.outcomes).toEqual([{ index: 0, status: 'added' }]);
    expect(existingA.quantity).toBe(3);
  });

  it('an exempt quote-seeded line counts toward its product total', async () => {
    const seeded = cartLine({ productId: A, quantity: 5, agreedQuantity: 5 });
    const r = rig({ carts: [existingCart({ sourceQuoteRequestId: 'qr-1' })], items: [seeded] });

    const short = await r.service.addItems(ACTOR, [{ productId: A, variantId: BLUE, quantity: 3 }], {
      onLineError: 'report',
    });
    expect(short.outcomes[0]).toMatchObject({ status: 'below_minimum', minimum: 10 });

    const enough = await r.service.addItems(ACTOR, [{ productId: A, variantId: BLUE, quantity: 5 }], {
      onLineError: 'report',
    });
    expect(enough.outcomes).toEqual([{ index: 0, status: 'added' }]);
  });

  it('outcomes are in input order across every status', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 1 },
        { productId: A, variantId: RED, quantity: 2 },
        { productId: UNKNOWN, quantity: 1 },
        { productId: B, quantity: 2 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes.map((o) => [o.index, o.status])).toEqual([
      [0, 'added'],
      [1, 'below_minimum'],
      [2, 'failed'],
      [3, 'added'],
    ]);
    // The two B lines share (product, variant, unit) and so one cart line, as addItem bumps.
    expect(r.items.map((i) => [i.productId, i.quantity])).toEqual([[B, 3]]);
    expect(r.audits).toEqual(['cart.line_added', 'cart.line_added']);
  });
});

// ── 3. adding, and the error modes ──────────────────────────────────────────

describe('addItems — the add step and the error modes', () => {
  it("'throw' rethrows a step-3 refusal with the earlier lines added", async () => {
    const r = rig({ carts: [existingCart()] });
    await expect(
      r.service.addItems(
        ACTOR,
        [
          { productId: B, quantity: 1 },
          { productId: Q, quantity: 1 },
          { productId: A, quantity: 10, variantId: RED },
        ],
        { onLineError: 'throw' },
      ),
    ).rejects.toMatchObject({ statusCode: 400, code: ERROR_CODES.CART_PRODUCT_QUOTE_ONLY });
    expect(r.items.map((i) => i.productId)).toEqual([B]);
  });

  it("'report' returns a step-3 refusal as failed and goes on", async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 1 },
        { productId: Q, quantity: 1 },
        { productId: A, quantity: 10, variantId: RED },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes).toEqual([
      { index: 0, status: 'added' },
      {
        index: 1,
        status: 'failed',
        error: {
          status: 400,
          code: ERROR_CODES.CART_PRODUCT_QUOTE_ONLY,
          message: 'This product is sold on request only and cannot be added to the cart.',
          // The refusal's own details travel with it, so a caller re-raising it
          // answers exactly what `addItem` would have.
          details: { productId: Q },
        },
      },
      { index: 2, status: 'added' },
    ]);
  });

  it('a product sold in variants is refused without one, and so is a variant of another product (#3558)', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: A, quantity: 10 },
        { productId: B, quantity: 1, variantId: RED },
        { productId: B, quantity: 1 },
      ],
      { onLineError: 'report' },
    );
    expect(result.outcomes).toMatchObject([
      { index: 0, status: 'failed', error: { status: 422, code: ERROR_CODES.PRODUCT_VARIANT_REQUIRED, details: { productId: A } } },
      { index: 1, status: 'failed', error: { status: 422, code: ERROR_CODES.PRODUCT_VARIANT_NOT_FOUND, details: { variantId: RED } } },
      { index: 2, status: 'added' },
    ]);
    expect(r.items.map((i) => i.productId)).toEqual([B]);
  });

  it('a switched-off catalogue is rethrown in either mode, never reported as a line', async () => {
    for (const onLineError of ['report', 'throw'] as const) {
      const r = rig({
        carts: [existingCart()],
        findById: async () => {
          throw new ModuleDisabledError('catalog');
        },
      });
      await expect(
        r.service.addItems(ACTOR, [{ productId: B, quantity: 1 }], { onLineError }),
      ).rejects.toMatchObject({ statusCode: 503, code: ERROR_CODES.MODULE_DISABLED });
    }
  });

  it('a switched-off pricing engine in the add step is rethrown in report mode', async () => {
    const r = rig({
      carts: [existingCart()],
      resolveLinePrice: async () => {
        throw new ModuleDisabledError('price_lists');
      },
    });
    await expect(
      r.service.addItems(ACTOR, [{ productId: B, quantity: 1 }], { onLineError: 'report' }),
    ).rejects.toMatchObject({ statusCode: 503, code: ERROR_CODES.MODULE_DISABLED });
  });

  it(`refuses more than CART_MAX_LINES lines before resolving any`, async () => {
    const r = rig({ carts: [existingCart()] });
    const lines = Array.from({ length: CART_MAX_LINES + 1 }, () => ({ productId: B, quantity: 1 }));
    await expect(r.service.addItems(ACTOR, lines, { onLineError: 'report' })).rejects.toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.CART_LINE_CAP_EXCEEDED,
    });
    expect(r.catalog.findById).not.toHaveBeenCalled();
  });

  it('an empty batch answers the cart with no outcomes', async () => {
    const r = rig({ carts: [existingCart()] });
    const result = await r.service.addItems(ACTOR, [], { onLineError: 'throw' });
    expect(result.outcomes).toEqual([]);
    expect(result.cart.id).toBe('cart-1');
  });

  it('refuses a batch with neither a customer nor an anonymous token', async () => {
    const r = rig();
    await expect(
      r.service.addItems({}, [{ productId: B, quantity: 1 }], { onLineError: 'report' }),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(r.catalog.findById).not.toHaveBeenCalled();
  });
});

// ── a whole-request refusal (D1, admin create and API intake) ──────────────

describe("addItems — onBelowMinimum: 'throw' writes nothing (D1)", () => {
  it('refuses the whole batch with the minimum code, every offending line keyed by its index, the product named in the language', async () => {
    const r = rig({ carts: [existingCart()], items: [cartLine({ productId: B, quantity: 3 })] });
    const before = r.items.map((row) => ({ ...row }));
    const error = await r.service
      .addItems(
        ACTOR,
        [
          { productId: B, quantity: 2 },
          { productId: A, variantId: RED, quantity: 3 },
          { productId: A, variantId: BLUE, quantity: 4 },
        ],
        { onLineError: 'throw', onBelowMinimum: 'throw', language: 'pl' },
      )
      .catch((err: unknown) => err);
    expect(error).toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.PRODUCT_BELOW_MINIMUM_QUANTITY,
      details: {
        productId: A,
        productName: 'Anchor',
        minimum: 10,
        total: 7,
        lines: [
          { index: 1, productId: A, productName: 'Anchor', kind: 'pieces', minimum: 10 },
          { index: 2, productId: A, productName: 'Anchor', kind: 'pieces', minimum: 10 },
        ],
      },
    });
    expect(r.items).toEqual(before);
    expect(r.audits).toEqual([]);
  });

  it('a packaging-unit refusal carries the unit and the units the batch holds', async () => {
    const r = rig();
    const error = await r.service
      .addItems(ACTOR, [{ productId: C, packagingUnitId: PALLET, quantity: 1 }], {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        language: 'en',
      })
      .catch((err: unknown) => err);
    expect(error).toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY,
      details: { productId: C, productName: 'Cement', packagingUnitId: PALLET, minimum: 2, units: 1 },
    });
    expect(r.items).toEqual([]);
  });

  it("'report' stays the default: the same batch adds what passes and reports the rest", async () => {
    const r = rig();
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 2 },
        { productId: A, variantId: RED, quantity: 3 },
      ],
      { onLineError: 'throw' },
    );
    expect(result.outcomes.map((o) => o.status)).toEqual(['added', 'below_minimum']);
  });
});

/**
 * Issue #169 (owner ruling) — admin order creation, one-click buy and the
 * external order intake place an order from a **working basket**: a fresh cart
 * of the customer's, in status `working`, that the request's lines are written
 * into. The customer's active basket — a quote-seeded one included — is never
 * read, cleared or completed by it. These used to be `replaceExisting`, which
 * emptied the active basket and closed it as `completed` with no order.
 */
describe('addItems — workingBasket writes the request into a fresh working basket and leaves the active one alone (#169)', () => {
  const activeBasket = () => ({
    carts: [existingCart({ sourceQuoteRequestId: 'qr-1' })],
    items: [cartLine({ productId: B, quantity: 3 })],
  });

  it('a request that passes leaves the active basket exactly as it was and returns a working basket holding the request', async () => {
    const r = rig(activeBasket());
    const cartBefore = { ...r.carts[0]! };
    const itemsBefore = r.items.map((row) => ({ ...row }));
    const result = await r.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 10 }], {
      onLineError: 'throw',
      onBelowMinimum: 'throw',
      workingBasket: true,
    });
    expect(r.carts.find((c) => c.id === 'cart-1')).toEqual(cartBefore);
    expect(r.items.filter((i) => i.cartId === 'cart-1')).toEqual(itemsBefore);
    expect(result.cart.id).not.toBe('cart-1');
    expect(result.cart).toMatchObject({
      status: 'working',
      customerAccountId: CUSTOMER.customerAccountId,
      organizationId: CUSTOMER.organizationId,
      salesChannelId: CUSTOMER.salesChannelId,
      sourceQuoteRequestId: null,
    });
    expect(result.items.map((i) => [i.cartId, i.productId, i.quantity])).toEqual([[result.cart.id, A, 10]]);
  });

  it('a second working basket is a new one each time — never the active basket, never the previous working one', async () => {
    const r = rig(activeBasket());
    const first = await r.service.addItems(ACTOR, [{ productId: B, quantity: 1 }], { onLineError: 'throw', workingBasket: true });
    const second = await r.service.addItems(ACTOR, [{ productId: B, quantity: 2 }], { onLineError: 'throw', workingBasket: true });
    expect(new Set(['cart-1', first.cart.id, second.cart.id]).size).toBe(3);
    expect(second.items.map((i) => i.quantity)).toEqual([2]);
    expect(r.carts.find((c) => c.id === 'cart-1')).toMatchObject({ status: 'active' });
  });

  it('a refused request leaves the active basket as it was and creates no working basket', async () => {
    const r = rig(activeBasket());
    const cartsBefore = r.carts.map((row) => ({ ...row }));
    const itemsBefore = r.items.map((row) => ({ ...row }));
    await expect(
      r.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 5 }], {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        workingBasket: true,
      }),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(r.carts).toEqual(cartsBefore);
    expect(r.items).toEqual(itemsBefore);
  });

  it('a line that fails resolution leaves the active basket as it was and creates no working basket', async () => {
    const r = rig(activeBasket());
    const cartsBefore = r.carts.map((row) => ({ ...row }));
    const itemsBefore = r.items.map((row) => ({ ...row }));
    await expect(
      r.service.addItems(ACTOR, [{ productId: UNKNOWN, quantity: 5 }], {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        workingBasket: true,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
    expect(r.carts).toEqual(cartsBefore);
    expect(r.items).toEqual(itemsBefore);
  });

  it('a write-step refusal after the working basket exists removes it again, lines included', async () => {
    let calls = 0;
    const r = rig({
      ...activeBasket(),
      // Priced when the batch is judged, refused at the second line's write.
      resolveLinePrice: async () => {
        calls += 1;
        return calls <= 2
          ? { amount: '10.00', currency: 'PLN', priceListId: 'pl-1', isSale: false, bracketStartQuantity: 1, displayMode: 'gross_only' }
          : { amount: '10.00', currency: 'PLN', priceListId: 'pl-1', isSale: false, bracketStartQuantity: 1, displayMode: calls === 3 ? 'gross_only' : 'none' };
      },
    });
    const cartsBefore = r.carts.map((row) => ({ ...row }));
    const itemsBefore = r.items.map((row) => ({ ...row }));
    await expect(
      r.service.addItems(
        ACTOR,
        [
          { productId: B, quantity: 1 },
          { productId: C, quantity: 10 },
        ],
        { onLineError: 'throw', workingBasket: true },
      ),
      // The quote-only refusal the second line's write meets.
    ).rejects.toMatchObject({ statusCode: 400 });
    expect(r.carts).toEqual(cartsBefore);
    expect(r.items).toEqual(itemsBefore);
  });

  it('the active basket does not count toward the request: A × 7 in it does not carry A × 5', async () => {
    const r = rig({ carts: [existingCart()], items: [cartLine({ productId: A, variantId: RED, quantity: 7 })] });
    await expect(
      r.service.addItems(ACTOR, [{ productId: A, variantId: RED, quantity: 5 }], {
        onLineError: 'throw',
        onBelowMinimum: 'throw',
        workingBasket: true,
      }),
    ).rejects.toMatchObject({ statusCode: 422, details: { total: 5 } });
    expect(r.items).toHaveLength(1);
  });

  /**
   * Feature 159 (research N-31) — the admin order creation places one product on
   * lines of several groups, so its seed keeps a repeated line a line of its own,
   * in request order, each priced at its own quantity.
   */
  it('keepRepeatedLines: a repeated product stays two lines, in request order, each priced at its own quantity', async () => {
    const r = rig({
      carts: [existingCart()],
      items: [cartLine({ productId: B, quantity: 3 })],
      // From 8 pieces a cheaper bracket: a merged B × 8 would reach it.
      resolveLinePrice: async ({ context }) => ({
        amount: context.quantity >= 8 ? '8.00' : '10.00',
        currency: 'PLN',
        priceListId: 'pl-1',
        isSale: false,
        bracketStartQuantity: 1,
        displayMode: 'gross_only',
      }),
    });
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 5 },
        { productId: C, quantity: 10 },
        { productId: B, quantity: 3 },
      ],
      { onLineError: 'throw', onBelowMinimum: 'throw', workingBasket: true, keepRepeatedLines: true },
    );
    const lines = result.items.filter((item) => item.cartId === result.cart.id);
    expect(lines.map((item) => [item.productId, item.quantity, item.unitPrice])).toEqual([
      [B, 5, '10.0000'],
      [C, 10, '8.0000'],
      [B, 3, '10.0000'],
    ]);
    // Distinct, increasing creation times: the basket reads back in request order.
    const times = lines.map((item) => (item.createdAt as Date).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set(times).size).toBe(3);
  });

  it('keepRepeatedLines still judges a minimum on the product total across its lines (feature 155, D1)', async () => {
    const r = rig();
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: A, variantId: RED, quantity: 5 },
        { productId: A, variantId: RED, quantity: 5 },
      ],
      { onLineError: 'throw', onBelowMinimum: 'throw', workingBasket: true, keepRepeatedLines: true },
    );
    expect(result.items.map((item) => item.quantity)).toEqual([5, 5]);
  });

  it('without keepRepeatedLines a repeated product is merged into one line, as before', async () => {
    const r = rig();
    const result = await r.service.addItems(
      ACTOR,
      [
        { productId: B, quantity: 5 },
        { productId: B, quantity: 3 },
      ],
      { onLineError: 'throw', workingBasket: true },
    );
    expect(result.items.map((item) => [item.productId, item.quantity])).toEqual([[B, 8]]);
  });

  it('keepRepeatedLines is refused without workingBasket — it describes a fresh basket', async () => {
    const r = rig();
    await expect(
      r.service.addItems(ACTOR, [{ productId: B, quantity: 1 }], { onLineError: 'throw', keepRepeatedLines: true }),
    ).rejects.toThrow(/keepRepeatedLines/);
  });

  it('is refused for an anonymous actor — only a customer places an order from a working basket', async () => {
    const r = rig();
    await expect(
      r.service.addItems({ anonymousToken: 'anon-1' }, [{ productId: B, quantity: 1 }], {
        onLineError: 'throw',
        workingBasket: true,
      }),
    ).rejects.toThrow(/workingBasket/);
  });

  /**
   * Round C (item 2) — with `'report'` a line the write step refuses is an
   * outcome rather than a refusal, so the request would be placed as part of
   * itself: the combination is refused before anything is read or written.
   */
  it("is refused with onLineError 'report' — a reported failure would leave a partly written working basket", async () => {
    const r = rig({ carts: [existingCart()], items: [cartLine({ productId: B, quantity: 3 })] });
    const cartsBefore = r.carts.map((row) => ({ ...row }));
    const itemsBefore = r.items.map((row) => ({ ...row }));
    await expect(
      r.service.addItems(ACTOR, [{ productId: B, quantity: 1 }], {
        onLineError: 'report',
        workingBasket: true,
      }),
    ).rejects.toThrow(/workingBasket.*'throw'/);
    expect(r.carts).toEqual(cartsBefore);
    expect(r.items).toEqual(itemsBefore);
  });
});

// ── performance (F4) ────────────────────────────────────────────────────────

describe('addItems — bounded work (F4, R20)', () => {
  it('200 batch lines against a 200-line cart read the packaging units once', async () => {
    const ids = Array.from({ length: CART_MAX_LINES }, (_, i) => `perf-${i}`);
    const products = new Map(ids.map((id) => [id, product(id, { minOrderQuantity: 10 })]));
    const r = rig({
      carts: [existingCart()],
      items: ids.map((id) => cartLine({ productId: id, quantity: 10 })),
      products,
    });
    const result = await r.service.addItems(
      ACTOR,
      ids.map((id) => ({ productId: id, quantity: 1 })),
      { onLineError: 'report' },
    );
    expect(result.outcomes.every((o) => o.status === 'added')).toBe(true);
    // One unit read for the whole batch, not one per line.
    expect(r.catalog.listPackagingUnitsByProductIds).toHaveBeenCalledTimes(1);
  });
});

/**
 * Feature 163 (FR-079, T138; owner decision 2026-10-26) — a line ordered by a packaging
 * unit snapshots the unit's name in the basket's scope language (the request tag resolved
 * against the basket's channel), else the global name. The minimum refusal keeps naming
 * the global unit (feature 155's sentence, unchanged here).
 */
describe('CartService — the packaging-unit name snapshot in the basket language', () => {
  const pallets = [{ productId: C, quantity: 2, packagingUnitId: PALLET }];

  it('takes the translation at the request language on the basket channel', async () => {
    requestChannel.current = { id: CUSTOMER.salesChannelId!, languages: ['en-US', 'pl-PL'], defaultLanguage: 'en-US' };
    try {
      const r = rig({ carts: [existingCart()] });
      const result = await r.service.addItems({ ...ACTOR, languageTag: 'pl' }, pallets, { onLineError: 'report' });
      expect(result.outcomes.map((o) => o.status)).toEqual(['added']);
      expect(r.items.map((i) => i['packagingUnitName'])).toEqual(['Paleta']);
    } finally {
      requestChannel.current = null;
    }
  });

  it('takes the global name in a language with no translation', async () => {
    requestChannel.current = { id: CUSTOMER.salesChannelId!, languages: ['en-US', 'pl-PL'], defaultLanguage: 'en-US' };
    try {
      const r = rig({ carts: [existingCart()] });
      await r.service.addItems({ ...ACTOR, languageTag: 'en-US' }, pallets, { onLineError: 'report' });
      expect(r.items.map((i) => i['packagingUnitName'])).toEqual(['Pallet']);
    } finally {
      requestChannel.current = null;
    }
  });

  it('takes the global name outside a request (no scope language)', async () => {
    const r = rig({ carts: [existingCart()] });
    await r.service.addItems({ ...ACTOR, languageTag: 'pl' }, pallets, { onLineError: 'report' });
    expect(r.items.map((i) => i['packagingUnitName'])).toEqual(['Pallet']);
  });
});

/**
 * Feature 163, owner decision N2 = B (2026-10-26) — an operator naming the channel (the
 * order-on-behalf and quote-seeded basket paths) has no request language: the unit name
 * is snapshotted at that channel's default language, as the product name beside it is.
 * The channel is read only when a packaging unit is named.
 */
describe('CartService — the packaging-unit name when an operator names the channel (N2)', () => {
  const onBehalf = (channel: string) => [{ productId: C, quantity: 2, packagingUnitId: PALLET, salesChannelId: channel }];

  it("takes the translation at the named channel's default language", async () => {
    const r = rig({ carts: [existingCart()], channels: { 'ch-pl': [C] }, channelDefaultLanguages: { 'ch-pl': 'pl-PL' } });
    const result = await r.service.addItems(ACTOR, onBehalf('ch-pl'), { onLineError: 'report' });
    expect(result.outcomes.map((o) => o.status)).toEqual(['added']);
    expect(r.items.map((i) => i['packagingUnitName'])).toEqual(['Paleta']);
  });

  it('takes the global name when the default language has no translation', async () => {
    const r = rig({ carts: [existingCart()], channels: { 'ch-en': [C] }, channelDefaultLanguages: { 'ch-en': 'en-US' } });
    await r.service.addItems(ACTOR, onBehalf('ch-en'), { onLineError: 'report' });
    expect(r.items.map((i) => i['packagingUnitName'])).toEqual(['Pallet']);
  });

  it('does not read the channel for a line with no packaging unit', async () => {
    const r = rig({ carts: [existingCart()], channels: { 'ch-pl': [A] }, channelDefaultLanguages: { 'ch-pl': 'pl-PL' } });
    await r.service.addItems(ACTOR, [{ productId: A, quantity: 1, salesChannelId: 'ch-pl' }], { onLineError: 'report' });
    expect(r.channelReads.getById).not.toHaveBeenCalled();
  });
});
