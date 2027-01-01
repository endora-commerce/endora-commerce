import { describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type { OrderStatusDefinitionRecord } from '@endora-commerce/contracts';
import { registerDeliveryMethodsAdminRoutes, type DeliveryMethodsAdminDeps } from './routes.js';

/**
 * Issue #3976 — the order statuses a delivery method names are the shop's own,
 * read from `orders` (`OrderReadPort.listStatusDefinitions`), not the seeded
 * enum this module used to carry a copy of. The twin of
 * `payment_methods/src/backend/routes.order-statuses.test.ts`, whose module
 * also serves the status list both forms read.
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
}

async function rig(statuses: OrderStatusDefinitionRecord[] | null, existing: typeof STORED | null = STORED): Promise<Rig> {
  let put: ((request: unknown) => Promise<unknown>) | undefined;
  const app = {
    get: () => undefined,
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
    requireAdmin: () => async () => undefined,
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
  };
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

describe('PUT /api/v1/admin/delivery-methods/:code — the order statuses it names (#3976)', () => {
  it('accepts a status the shop added', async () => {
    const r = await rig(STATUSES);
    await r.put({ ...BODY, statusOnSuccess: 'handed_to_carrier', statusOnFailure: 'processing' });
    expect(r.written()).toMatchObject({ statusOnSuccess: 'handed_to_carrier' });
  });

  it('refuses a deleted or unknown status with a 422 field error naming the field', async () => {
    const r = await rig(STATUSES);
    const error = await refusal(r.put({ ...BODY, statusOnSuccess: 'shipment_ready', statusOnFailure: 'processing' }));
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnSuccess' })]);
    expect(r.written()).toBeNull();
  });

  it('refuses a new method whose defaulted status the shop deleted', async () => {
    const r = await rig(STATUSES.filter((s) => s.code !== 'shipment_sent'), null);
    const error = await refusal(r.put(BODY));
    expect(error).toMatchObject({ statusCode: 422, code: 'VALIDATION_FAILED' });
    expect(error['details']).toEqual([expect.objectContaining({ path: 'statusOnSuccess' })]);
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
