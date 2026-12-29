import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { symbols as pinoSymbols } from 'pino';
import { CommandHookPlanResponseSchema, ERROR_CODES, StorefrontModulePresenceResponseSchema } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Cart, CartItem } from '../../helpers/package-entities.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  seedCartForStubCustomer,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * Issue #2681 — the storefront checkout's extension point, on its backend half: `POST
 * /api/v1/orders` takes `extensions` and hands it to the `order.place` Command's extension input,
 * where each present hook module receives its own slice inside the placement's transaction.
 *
 * The hook module is the `example` deployment's `checkout_section_fixture`. Its `beforeCommit`
 * hook on `order.place` claims `extensions.checkout_section_fixture`, parses it, refuses a note
 * carrying its veto word, and records — as the audit entry of a Command of its own — the origin and
 * the local names it was handed, never the value.
 */

const FIXTURE = 'checkout_section_fixture';
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const SENTINEL = 'SENTINEL-2681-delivery-note';
const BODY = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};

describe('POST /api/v1/orders — extensions (#2681) [contract]', () => {
  let h: BackendServerHandle;
  let started: Date;

  const place = (payload: Record<string, unknown>) =>
    h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload });

  /** The stub customer's basket, as a refused placement must leave it. */
  async function activeBasket(): Promise<{ status: string; quantities: number[] } | null> {
    const em = h.em().fork();
    const cart = await em.findOne(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' });
    if (!cart) return null;
    const items = await em.find(CartItem, { cartId: cart.id });
    return { status: cart.status, quantities: items.map((item) => item.quantity) };
  }

  const fixtureEntries = (orderId: string) =>
    h.em().fork().find(AuditLogEntry, { objectType: 'order', objectId: orderId, action: `${FIXTURE}.observe` });

  async function withFixture<T>(enabled: boolean, run: () => Promise<T>): Promise<T> {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(
      enabled ? [...new Set([...before, FIXTURE])] : before.filter((id) => id !== FIXTURE),
    );
    try {
      return await run();
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  }

  /** Everything the server logged while `run` ran, at every level. */
  async function logged<T>(run: () => Promise<T>): Promise<{ result: T; lines: string }> {
    const chunks: string[] = [];
    const logger = h.app.log as unknown as Record<symbol, { write(chunk: string): void }>;
    const original = logger[pinoSymbols.streamSym];
    const level = h.app.log.level;
    h.app.log.level = 'trace';
    logger[pinoSymbols.streamSym] = { write: (chunk) => void chunks.push(chunk) };
    try {
      return { result: await run(), lines: chunks.join('') };
    } finally {
      h.app.log.level = level;
      logger[pinoSymbols.streamSym] = original as { write(chunk: string): void };
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    started = new Date();
  });

  beforeEach(async () => {
    await seedCartForStubCustomer(h.em());
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('places a body without `extensions` exactly as before — an unchanged 0.117.0 checkout', async () => {
    const res = await place(BODY);
    expect(res.statusCode, res.body).toBe(201);
    const orderId = (res.json() as { data: { id: string } }).data.id;
    expect(await fixtureEntries(orderId)).toEqual([]);
    expect(await activeBasket()).toBeNull();
  });

  it('hands the claiming hook its own slice, in the placement’s transaction, with the origin the request’s actor decides', async () => {
    const res = await place({
      ...BODY,
      // Nothing a body says decides who placed the order.
      origin: 'api_key',
      source: 'erp',
      apiKeyId: '00000000-0000-4000-8000-00000000abcd',
      impersonatorAdminUserId: '00000000-0000-4000-8000-00000000abce',
      extensions: { [FIXTURE]: { deliveryNote: SENTINEL } },
    });
    expect(res.statusCode, res.body).toBe(201);
    const orderId = (res.json() as { data: { id: string } }).data.id;
    const entries = await fixtureEntries(orderId);
    expect(entries.map((entry) => entry.stateAfter)).toEqual([{ origin: 'storefront', localNames: ['deliveryNote'] }]);
    const core = await h.em().fork().find(AuditLogEntry, { objectType: 'order', objectId: orderId, action: 'order.place' });
    expect(core.map((entry) => [entry.callerSource ?? null, entry.actorCustomerAccountId])).toEqual([[null, TEST_CUSTOMER_ID]]);
  });

  it('a hook that refuses rolls the whole placement back: its own code, the basket intact', async () => {
    const before = await activeBasket();
    const res = await place({ ...BODY, extensions: { [FIXTURE]: { deliveryNote: 'Leave it with the VETO neighbour' } } });
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { code: string } }).error.code).toBe('CHECKOUT_SECTION_FIXTURE_REFUSED');
    expect(await activeBasket()).toEqual(before);
  });

  it('a slice the hook cannot parse is its refusal, never a value it acts on', async () => {
    const before = await activeBasket();
    for (const slice of [{ deliveryNote: '' }, { deliveryNote: 'x', total: '0.01' }, { deliveryNote: 42 }]) {
      const res = await place({ ...BODY, extensions: { [FIXTURE]: slice } });
      expect(res.statusCode, JSON.stringify(slice)).toBe(422);
      expect((res.json() as { error: { code: string } }).error.code).toBe('CHECKOUT_SECTION_FIXTURE_REFUSED');
    }
    expect(await activeBasket()).toEqual(before);
  });

  it('refuses a key no present hook module claims before anything is written, naming the key', async () => {
    const before = await activeBasket();
    const res = await place({ ...BODY, extensions: { [FIXTURE]: { deliveryNote: 'ok' }, nobody_hooks_this: { x: 1 } } });
    expect(res.statusCode, res.body).toBe(422);
    const { error } = res.json() as { error: { code: string; details: { path: string }[] } };
    expect(error.code).toBe(ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED);
    expect(error.details.map((detail) => detail.path)).toEqual(['extensions.nobody_hooks_this']);
    expect(await activeBasket()).toEqual(before);
  });

  it('with the hook module off its key is unclaimed — the module behaves as if never installed', async () => {
    const before = await activeBasket();
    const res = await withFixture(false, () => place({ ...BODY, extensions: { [FIXTURE]: { deliveryNote: 'ok' } } }));
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED);
    expect(await activeBasket()).toEqual(before);
    // Back on, the same body is placed.
    const again = await withFixture(true, () => place({ ...BODY, extensions: { [FIXTURE]: { deliveryNote: 'ok' } } }));
    expect(again.statusCode, again.body).toBe(201);
  });

  it.each([
    ['a key that is not a module id', { 'Not-A-Module': { x: 1 } }],
    ['a slice that is not an object', { [FIXTURE]: 'note' }],
    ['more than 16 KiB as JSON', { [FIXTURE]: { deliveryNote: 'a'.repeat(16 * 1024) } }],
  ])('refuses %s as a body outside the schema, 400 before the placement, the basket intact', async (_name, extensions) => {
    const before = await activeBasket();
    const res = await place({ ...BODY, extensions });
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(await activeBasket()).toEqual(before);
  });

  it('never logs `extensions` and never records it in an audit entry', async () => {
    const extensions = { [FIXTURE]: { deliveryNote: SENTINEL } };
    const { lines } = await logged(async () => {
      expect((await place({ ...BODY, extensions })).statusCode).toBe(201);
      await seedCartForStubCustomer(h.em());
      expect((await place({ ...BODY, extensions: { [FIXTURE]: { deliveryNote: `${SENTINEL} VETO` } } })).statusCode).toBe(422);
      expect((await place({ ...BODY, extensions: { ...extensions, nobody_hooks_this: { note: SENTINEL } } })).statusCode).toBe(422);
      expect((await place({ ...BODY, extensions: { [FIXTURE]: { deliveryNote: `${SENTINEL}${'a'.repeat(16 * 1024)}` } } })).statusCode).toBe(400);
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines).not.toContain(SENTINEL);
    const entries = await h.em().fork().find(AuditLogEntry, { actedAt: { $gte: started } });
    expect(entries.length).toBeGreaterThan(0);
    expect(JSON.stringify(entries)).not.toContain(SENTINEL);
  });

  it('module presence lists an overlay module, so the storefront can gate a shop’s own section on it', async () => {
    const read = async () =>
      StorefrontModulePresenceResponseSchema.parse(
        (await h.app.inject({ method: 'GET', url: '/api/v1/storefront/module-presence' })).json(),
      ).modules.find((module) => module.id === FIXTURE);
    expect(await withFixture(true, read)).toEqual({ id: FIXTURE, present: true });
    expect(await withFixture(false, read)).toEqual({ id: FIXTURE, present: false });
  });
});

/**
 * Issue #2681 — with `extensions` on the buyer route, a buyer can write into the `extension` of
 * every `order.place` hook in the core. Each was read for what it takes from its slice: none reads
 * one. A core hook added on `order.place` changes this list and has to be read the same way before
 * it may stand here — it parses its slice and trusts nothing in it, or the buyer route refuses its key.
 */
describe('the core’s own hooks on order.place (#2681) [contract]', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('are the ones read for what they take from a buyer’s slice', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/command-hooks', cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const plan = CommandHookPlanResponseSchema.parse(res.json());
    expect(plan.actions.find((action) => action.action === 'order.place')?.owner).toBe('orders');
    const hooks = plan.items.filter((item) => item.action === 'order.place');
    // `invoices#proforma-on-order` — an afterCommit handler: it is handed the outbox row (ids and
    // codes `orders` wrote), never an `extension`, and reads `orderId` and `salesChannelId` alone.
    expect(hooks.map(({ module, id, phase }) => ({ module, id, phase }))).toEqual([
      { module: 'invoices', id: 'proforma-on-order', phase: 'afterCommit' },
    ]);
  });
});
