import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { OrderStatusDefinitionRecord } from '@endora-commerce/contracts';
import { registerPaymentMethodsAdminRoutes, type PaymentMethodsAdminDeps } from './routes.js';

/**
 * Issue #3976 — the order statuses a payment method names are the shop's own,
 * read from `orders` (`OrderReadPort.listStatusDefinitions`), not the seeded
 * enum `payment_methods` used to carry a copy of.
 *
 * Drives the registered handlers directly: the one state a real database cannot
 * be asked to produce on demand is `orders` not answering, and it is the state
 * half of these rules are about.
 */
const STATUSES: OrderStatusDefinitionRecord[] = [
  { code: 'new', name: { en: 'New', pl: 'Nowy' }, defaultName: 'New', isTerminal: false },
  { code: 'awaiting_transfer', name: { en: 'Awaiting transfer', pl: 'Czeka na przelew' }, defaultName: 'Awaiting transfer', isTerminal: false },
  { code: 'paid', name: { en: 'Paid', pl: 'Zapłacone' }, defaultName: 'Paid', isTerminal: false },
  { code: 'on_hold', name: { en: 'On Hold', pl: 'Wstrzymane' }, defaultName: 'On Hold', isTerminal: false },
  { code: 'cancelled', name: { en: 'Cancelled', pl: 'Anulowane' }, defaultName: 'Cancelled', isTerminal: true },
];

/** A stored method still naming `shipment_ready`, which the shop has since deleted. */
const STORED = {
  id: '00000000-0000-4000-8000-00000000f00d',
  code: 'transfer',
  name: { en: 'Transfer' },
  kind: 'bank_transfer',
  adapter: 'bank_transfer',
  status: 'active',
  additionalPrice: '0.00',
  currency: null,
  statusOnPending: 'new',
  statusOnSuccess: 'shipment_ready',
  statusOnFailure: 'on_hold',
};

interface Rig {
  get(): Promise<unknown>;
  put(body: Record<string, unknown>): Promise<unknown>;
  written: () => Record<string, unknown> | null;
}

async function rig(statuses: OrderStatusDefinitionRecord[] | null, existing: typeof STORED | null = STORED): Promise<Rig> {
  const handlers = new Map<string, (request: unknown) => Promise<unknown>>();
  const register = (method: string) => (path: string, _opts: unknown, h: (request: unknown) => Promise<unknown>) => {
    handlers.set(`${method} ${path}`, h);
  };
  const app = {
    get: register('GET'),
    put: register('PUT'),
    patch: register('PATCH'),
    delete: register('DELETE'),
  } as unknown as FastifyInstance;

  let row: Record<string, unknown> | null = existing ? { ...existing } : null;
  let written: Record<string, unknown> | null = null;
  const em = {
    findOne: async () => row,
    find: async () => [],
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    persist: (data: Record<string, unknown>) => {
      row = data;
    },
    flush: async () => {
      written = row ? { ...row } : null;
    },
  };
  const deps = {
    emFactory: () => em,
    listCurrencyOptions: async () => [],
    currencyExists: async () => true,
    requireAdmin: () => async () => undefined,
    requireAdminAny: () => async () => undefined,
    commandBus: {
      run: async (command: { run: (ctx: { em: typeof em }) => Promise<{ result: unknown }> }) =>
        (await command.run({ em })).result,
    },
    orderStatuses: async () => statuses,
    paymentRead: () => null,
  } as unknown as PaymentMethodsAdminDeps;

  await registerPaymentMethodsAdminRoutes(app, deps);
  const get = handlers.get('GET /api/v1/admin/order-statuses');
  const put = handlers.get('PUT /api/v1/admin/payment-methods/:code');
  if (!get || !put) throw new Error('the routes were not registered');
  return {
    get: () => get({}),
    put: (body) => put({ params: { code: 'transfer' }, body, log: { error: () => undefined } }),
    written: () => written,
  };
}

/**
 * The sentence mark `localizableError` puts on a refusal — a global symbol the
 * platform's error envelope reads; `@endora-commerce/platform/http` publishes
 * the setter, not the reader.
 */
function localizableMessageRef(error: unknown): unknown {
  return (error as Record<symbol, unknown>)[Symbol.for('endora-commerce.platform.localizable-detail')];
}

async function refusal(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  try {
    await promise;
  } catch (error) {
    return error as Record<string, unknown>;
  }
  throw new Error('expected a refusal');
}

const BODY = { name: { en: 'Transfer' }, kind: 'bank_transfer', adapter: 'bank_transfer' };

describe('GET /api/v1/admin/order-statuses (#3976)', () => {
  it('answers every configured status, in lifecycle order, with its names and terminality', async () => {
    const r = await rig(STATUSES);
    expect(await r.get()).toEqual({
      data: STATUSES.map(({ code, name, defaultName, isTerminal }) => ({ code, name, defaultName, isTerminal })),
    });
  });

  it('answers 503 ORDER_STATUSES_UNAVAILABLE while the statuses cannot be read', async () => {
    const r = await rig(null);
    expect(await refusal(r.get())).toMatchObject({ statusCode: 503, code: 'ORDER_STATUSES_UNAVAILABLE' });
  });
});

describe('PUT /api/v1/admin/payment-methods/:code — the order statuses it names (#3976)', () => {
  it('accepts a status the shop added', async () => {
    const r = await rig(STATUSES);
    await r.put({ ...BODY, statusOnPending: 'awaiting_transfer', statusOnSuccess: 'paid', statusOnFailure: 'on_hold' });
    expect(r.written()).toMatchObject({ statusOnPending: 'awaiting_transfer', statusOnSuccess: 'paid' });
  });

  it('refuses a deleted or unknown status it is sent, with a 422 field error naming the field', async () => {
    const r = await rig(STATUSES);
    const error = await refusal(r.put({ ...BODY, statusOnPending: 'new', statusOnSuccess: 'shipment_dispatched' }));
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnSuccess' })]);
    expect(localizableMessageRef(error)).toMatchObject({
      moduleId: 'payment_methods',
      key: 'orderStatusRefusals.unknown',
      params: { code: 'shipment_dispatched' },
    });
    expect(r.written()).toBeNull();
  });

  it('refuses a new method whose defaulted status the shop deleted, naming the default', async () => {
    const r = await rig(STATUSES.filter((s) => s.code !== 'paid'), null);
    const error = await refusal(r.put(BODY));
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnSuccess' })]);
    expect(String(error['message'])).toMatch(/default/);
    expect(String(error['message'])).toContain('"paid"');
    expect(localizableMessageRef(error)).toMatchObject({
      moduleId: 'payment_methods',
      key: 'orderStatusRefusals.unknownDefault',
      params: { code: 'paid' },
    });
  });

  describe('a stored status the shop deleted refuses only what changes (review of #3976)', () => {
    it('does not block a rename that sends no status', async () => {
      const r = await rig(STATUSES);
      await r.put({ ...BODY, name: { en: 'Renamed' } });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready' });
    });

    it('does not block a save that sends the stored status back unchanged', async () => {
      const r = await rig(STATUSES);
      await r.put({ ...BODY, name: { en: 'Renamed' }, statusOnPending: 'new', statusOnSuccess: 'shipment_ready', statusOnFailure: 'on_hold' });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready' });
    });

    it('lets another status be changed beside it', async () => {
      const r = await rig(STATUSES);
      await r.put({ ...BODY, statusOnPending: 'awaiting_transfer', statusOnSuccess: 'shipment_ready' });
      expect(r.written()).toMatchObject({ statusOnPending: 'awaiting_transfer', statusOnSuccess: 'shipment_ready' });
    });
  });

  describe('a terminal status as the pending one (review of #3976)', () => {
    it('refuses a terminal pending status newly set, with a localized sentence', async () => {
      const r = await rig(STATUSES);
      const error = await refusal(r.put({ ...BODY, statusOnPending: 'cancelled' }));
      expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnPending' })]);
      expect(localizableMessageRef(error)).toMatchObject({
        moduleId: 'payment_methods',
        key: 'orderStatusRefusals.terminalPending',
        params: { code: 'cancelled' },
      });
      expect(r.written()).toBeNull();
    });

    it('refuses a new method whose default pending status the shop made terminal', async () => {
      const terminalNew = STATUSES.map((s) => (s.code === 'new' ? { ...s, isTerminal: true } : s));
      const r = await rig(terminalNew, null);
      const error = await refusal(r.put(BODY));
      expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
      expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnPending' })]);
      expect(localizableMessageRef(error)).toMatchObject({ key: 'orderStatusRefusals.terminalPending' });
    });

    it('does not block an unrelated change to a method whose stored pending status is terminal', async () => {
      const r = await rig(STATUSES, { ...STORED, statusOnSuccess: 'paid', statusOnPending: 'cancelled' });
      await r.put({ ...BODY, name: { en: 'Renamed' }, statusOnPending: 'cancelled' });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnPending: 'cancelled' });
    });

    it('accepts a terminal status as the success or failure one', async () => {
      const r = await rig(STATUSES);
      await r.put({ ...BODY, statusOnSuccess: 'paid', statusOnFailure: 'cancelled' });
      expect(r.written()).toMatchObject({ statusOnFailure: 'cancelled' });
    });
  });

  it('carries every refusal sentence in English and Polish', () => {
    for (const language of ['en', 'pl']) {
      const bundle = JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
      for (const key of ['unknown', 'unknownDefault', 'terminalPending', 'several']) {
        expect(bundle[`orderStatusRefusals.${key}`], `${language}: orderStatusRefusals.${key}`).toBeTruthy();
      }
    }
  });

  describe('while the statuses cannot be read', () => {
    it('passes a save that keeps every stored status as it is — a deleted one included', async () => {
      const r = await rig(null);
      await r.put({ ...BODY, name: { en: 'Renamed' }, statusOnPending: 'new', statusOnSuccess: 'shipment_ready', statusOnFailure: 'on_hold' });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready' });
    });

    it('passes a save that sends no status at all', async () => {
      const r = await rig(null);
      await r.put({ ...BODY, name: { en: 'Renamed' } });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready' });
    });

    it('refuses a save that changes a status, with a sentence saying why', async () => {
      const r = await rig(null);
      const error = await refusal(r.put({ ...BODY, statusOnSuccess: 'paid' }));
      expect(error).toMatchObject({ statusCode: 503, code: 'ORDER_STATUSES_UNAVAILABLE' });
      expect(String(error['message'])).toMatch(/cannot be changed/);
      expect(error['details']).toMatchObject({ code: 'change_status' });
      expect(r.written()).toBeNull();
    });
  });
});
