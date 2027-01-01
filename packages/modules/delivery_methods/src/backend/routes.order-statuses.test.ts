import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { OrderStatusDefinitionRecord } from '@endora-commerce/contracts';
import { registerDeliveryMethodsAdminRoutes, type DeliveryMethodsAdminDeps } from './routes.js';

/**
 * Issue #3976 — the order statuses a delivery method names are the shop's own,
 * read from `orders` (`OrderReadPort.listStatusDefinitions`), not the seeded
 * enum this module used to carry a copy of. The twin of
 * `payment_methods/src/backend/routes.order-statuses.test.ts`.
 *
 * The delivery form's status list is this module's own route (review of
 * #3976): it used to be `payment_methods`' `GET /api/v1/admin/order-statuses`,
 * so switching `payment_methods` off left the delivery form with no statuses.
 */
const STATUSES: OrderStatusDefinitionRecord[] = [
  { code: 'new', name: { en: 'New', pl: 'Nowy' }, defaultName: 'New', isTerminal: false },
  { code: 'processing', name: { en: 'Processing', pl: 'Przetwarzanie' }, defaultName: 'Processing', isTerminal: false },
  { code: 'handed_to_carrier', name: { en: 'Handed to carrier', pl: 'Przekazane kurierowi' }, defaultName: 'Handed to carrier', isTerminal: false },
  { code: 'shipment_sent', name: { en: 'Shipment Sent', pl: 'Przesyłka wysłana' }, defaultName: 'Shipment Sent', isTerminal: false },
  { code: 'completed', name: { en: 'Completed', pl: 'Zakończone' }, defaultName: 'Completed', isTerminal: true },
];

/** A stored method still naming `shipment_ready`, which the shop has since deleted. */
const STORED = {
  id: '00000000-0000-4000-8000-00000000d00d',
  code: 'courier',
  name: { en: 'Courier' },
  adapter: 'manual_courier',
  status: 'active',
  cost: '0.00',
  currency: 'PLN',
  statusOnSuccess: 'shipment_ready',
  statusOnFailure: 'processing',
};

interface Rig {
  put(body: Record<string, unknown>): Promise<unknown>;
  written: () => Record<string, unknown> | null;
  /** The handler registered for `GET <path>`, or `undefined`. */
  get(path: string): ((request: unknown) => Promise<unknown>) | undefined;
  /** The permission codes the `GET <path>` gate was built from. */
  gateOf(path: string): unknown;
}

async function rig(statuses: OrderStatusDefinitionRecord[] | null, existing: typeof STORED | null = STORED): Promise<Rig> {
  let put: ((request: unknown) => Promise<unknown>) | undefined;
  const gets = new Map<string, { gate: unknown; handler: (request: unknown) => Promise<unknown> }>();
  const app = {
    get: (path: string, opts: { preHandler?: unknown }, h: (request: unknown) => Promise<unknown>) => {
      gets.set(path, { gate: opts.preHandler, handler: h });
    },
    delete: () => undefined,
    put: (_path: string, _opts: unknown, h: (request: unknown) => Promise<unknown>) => {
      put = h;
    },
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
    requireAdmin: (code: string) => ({ requireAdmin: code }),
    commandBus: {
      run: async (command: { run: (ctx: { em: typeof em }) => Promise<{ result: unknown }> }) =>
        (await command.run({ em })).result,
    },
    orderStatuses: async () => statuses,
    countShipmentsForMethod: async () => 0,
  } as unknown as DeliveryMethodsAdminDeps;

  await registerDeliveryMethodsAdminRoutes(app, deps);
  if (!put) throw new Error('the PUT route was not registered');
  const registered = put;
  return {
    put: (body) => registered({ params: { code: 'courier' }, body, log: { error: () => undefined } }),
    written: () => written,
    get: (path) => gets.get(path)?.handler,
    gateOf: (path) => gets.get(path)?.gate,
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

const BODY = { name: { en: 'Courier' }, cost: 0, currency: 'PLN', adapter: 'manual_courier' };

const LIST = '/api/v1/admin/delivery-methods/order-statuses';

describe('GET /api/v1/admin/delivery-methods/order-statuses — the form\'s own status list (#3976)', () => {
  it('is registered by this module, gated on its own read code', async () => {
    const r = await rig(STATUSES);
    expect(r.get(LIST)).toBeDefined();
    expect(r.gateOf(LIST)).toEqual({ requireAdmin: 'delivery_methods:read' });
  });

  it('answers every configured status, in lifecycle order, with its names and terminality', async () => {
    const r = await rig(STATUSES);
    expect(await r.get(LIST)!({})).toEqual({
      data: STATUSES.map(({ code, name, defaultName, isTerminal }) => ({ code, name, defaultName, isTerminal })),
    });
  });

  it('answers 503 ORDER_STATUSES_UNAVAILABLE while the statuses cannot be read', async () => {
    const r = await rig(null);
    expect(await refusal(r.get(LIST)!({}))).toMatchObject({ statusCode: 503, code: 'ORDER_STATUSES_UNAVAILABLE' });
  });
});

describe('PUT /api/v1/admin/delivery-methods/:code — the order statuses it names (#3976)', () => {
  it('accepts a status the shop added', async () => {
    const r = await rig(STATUSES);
    await r.put({ ...BODY, statusOnSuccess: 'handed_to_carrier', statusOnFailure: 'processing' });
    expect(r.written()).toMatchObject({ statusOnSuccess: 'handed_to_carrier' });
  });

  it('refuses a deleted or unknown status it is sent, with a 422 field error naming the field', async () => {
    const r = await rig(STATUSES);
    const error = await refusal(r.put({ ...BODY, statusOnSuccess: 'shipment_dispatched', statusOnFailure: 'processing' }));
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnSuccess' })]);
    expect(localizableMessageRef(error)).toMatchObject({
      moduleId: 'delivery_methods',
      key: 'orderStatusRefusals.unknown',
      params: { code: 'shipment_dispatched' },
    });
    expect(r.written()).toBeNull();
  });

  it('refuses a new method whose defaulted status the shop deleted, naming the default', async () => {
    const r = await rig(STATUSES.filter((s) => s.code !== 'shipment_sent'), null);
    const error = await refusal(r.put(BODY));
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnSuccess' })]);
    expect(String(error['message'])).toMatch(/default/);
    expect(String(error['message'])).toContain('"shipment_sent"');
    expect(localizableMessageRef(error)).toMatchObject({
      moduleId: 'delivery_methods',
      key: 'orderStatusRefusals.unknownDefault',
      params: { code: 'shipment_sent' },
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
      await r.put({ ...BODY, name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready', statusOnFailure: 'processing' });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready' });
    });

    it('lets another status be changed beside it', async () => {
      const r = await rig(STATUSES);
      await r.put({ ...BODY, statusOnSuccess: 'shipment_ready', statusOnFailure: 'handed_to_carrier' });
      expect(r.written()).toMatchObject({ statusOnSuccess: 'shipment_ready', statusOnFailure: 'handed_to_carrier' });
    });
  });

  it('carries every refusal sentence in English and Polish', () => {
    for (const language of ['en', 'pl']) {
      const bundle = JSON.parse(readFileSync(new URL(`../../i18n/${language}.json`, import.meta.url), 'utf8')) as Record<string, string>;
      for (const key of ['unknown', 'unknownDefault', 'several']) {
        expect(bundle[`orderStatusRefusals.${key}`], `${language}: orderStatusRefusals.${key}`).toBeTruthy();
      }
    }
  });

  describe('while the statuses cannot be read', () => {
    it('passes a save that keeps every stored status as it is — a deleted one included', async () => {
      const r = await rig(null);
      await r.put({ ...BODY, name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready', statusOnFailure: 'processing' });
      expect(r.written()).toMatchObject({ name: { en: 'Renamed' }, statusOnSuccess: 'shipment_ready' });
    });

    it('refuses a save that changes a status, with a sentence saying why', async () => {
      const r = await rig(null);
      const error = await refusal(r.put({ ...BODY, statusOnFailure: 'new' }));
      expect(error).toMatchObject({ statusCode: 503, code: 'ORDER_STATUSES_UNAVAILABLE' });
      expect(String(error['message'])).toMatch(/cannot be changed/);
      expect(error['details']).toMatchObject({ code: 'change_status' });
      expect(r.written()).toBeNull();
    });
  });
});
