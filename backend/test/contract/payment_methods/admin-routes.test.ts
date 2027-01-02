import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PaymentMethod } from '../../helpers/package-entities.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * T014 / T017a (US1) — adapter-aware payment-method admin CRUD.
 *   - PUT accepts adapter / additionalPrice / statusOn*; GET returns full config.
 *   - an unregistered adapter is rejected (400); an unknown statusOn* with a
 *     422 field error (issue #3976).
 *   - GET /admin/order-statuses answers the shop's configured statuses, named
 *     the way the shop names them, in lifecycle order (issue #3976).
 */
describe('Admin payment-methods (adapter-aware)', () => {
  let h: BackendServerHandle;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('upserts with adapter/additionalPrice/statusOn* and reads them back', async () => {
    const code = `cfg_${Date.now()}`;
    const put = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/payment-methods/${code}`,
      ...admin,
      payload: {
        name: { default: 'Configured', pl: 'Skonfigurowana' },
        kind: 'bank_transfer',
        adapter: 'bank_transfer',
        additionalPrice: 4.5,
        currency: 'PLN',
        statusOnPending: 'new',
        statusOnSuccess: 'paid',
        statusOnFailure: 'cancelled',
      },
    });
    expect(put.statusCode).toBe(200);
    const created = (put.json() as { data: Record<string, unknown> }).data;
    expect(created.adapter).toBe('bank_transfer');
    expect(created.additionalPrice).toBeCloseTo(4.5);
    expect(created.currency).toBe('PLN');
    expect(created.statusOnSuccess).toBe('paid');

    const list = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/payment-methods',
      ...admin,
    });
    const rows = (list.json() as { data: Array<{ code: string; additionalPrice: number; currency: string | null }> }).data;
    const mine = rows.find((r) => r.code === code);
    expect(mine?.additionalPrice).toBeCloseTo(4.5);
    expect(mine?.currency).toBe('PLN');
    const publicList = await h.app.inject({ method: 'GET', url: '/api/v1/payment-methods', ...admin });
    expect(publicList.statusCode, publicList.body).toBe(200);
    expect(publicList.json().data.find((row: { code: string }) => row.code === code))
      .toMatchObject({ additionalPrice: 4.5, currency: 'PLN' });
  });

  it.each([
    { additionalPrice: 10 },
    { additionalPrice: 10, currency: null },
    { additionalPrice: 0, currency: 'EUR' },
  ])('rejects an inconsistent surcharge pair %j (#2467)', async (pair) => {
    const res = await h.app.inject({
      method: 'PUT', url: '/api/v1/admin/payment-methods/surcharge_pair_probe', ...admin,
      payload: { name: { default: 'Pair probe' }, kind: 'bank_transfer', ...pair },
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
  });

  it('round-trips a positive surcharge denomination through configuration reads (#2467)', async () => {
    const res = await h.app.inject({
      method: 'PUT', url: '/api/v1/admin/payment-methods/surcharge_currency_probe', ...admin,
      payload: { name: { default: 'Currency probe' }, kind: 'bank_transfer', additionalPrice: 10, currency: 'EUR' },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect.soft(res.json().data).toMatchObject({ additionalPrice: 10, currency: 'EUR' });
    const list = await h.app.inject({ method: 'GET', url: '/api/v1/admin/payment-methods', ...admin });
    expect(list.statusCode, list.body).toBe(200);
    expect(list.json().data.find((row: { code: string }) => row.code === 'surcharge_currency_probe'))
      .toMatchObject({ additionalPrice: 10, currency: 'EUR' });
    const stored = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'surcharge_currency_probe' });
    expect(stored.currency).toBe('EUR');
    expect(Number(stored.additionalPrice)).toBe(10);
  });

  it('validates currency-only updates against the saved paid amount', async () => {
    const url = '/api/v1/admin/payment-methods/currency_only_probe';
    const base = { name: { default: 'Currency-only probe' }, kind: 'bank_transfer' };
    const create = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, additionalPrice: 10, currency: 'PLN' } });
    expect(create.statusCode, create.body).toBe(200);
    const update = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, currency: 'EUR' } });
    expect(update.statusCode, update.body).toBe(200);
    expect(update.json().data).toMatchObject({ additionalPrice: 10, currency: 'EUR' });
    const stored = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'currency_only_probe' });
    expect(Number(stored.additionalPrice)).toBe(10);
    expect(stored.currency).toBe('EUR');

    const unchanged = await h.app.inject({ method: 'PUT', url, ...admin, payload: base });
    expect(unchanged.statusCode, unchanged.body).toBe(200);
    expect(unchanged.json().data).toMatchObject({ additionalPrice: 10, currency: 'EUR' });

    await h.em().getConnection().execute('update "currencies" set "is_active" = false where "code" = ?', ['EUR']);
    try {
      const inactive = await h.app.inject({ method: 'PUT', url, ...admin, payload: base });
      expect(inactive.statusCode, inactive.body).toBe(200);
      expect(inactive.json().data).toMatchObject({ additionalPrice: 10, currency: 'EUR' });
    } finally {
      await h.em().getConnection().execute('update "currencies" set "is_active" = true where "code" = ?', ['EUR']);
    }

    const cleared = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, currency: null } });
    expect(cleared.statusCode, cleared.body).toBe(400);
    expect(cleared.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    const after = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'currency_only_probe' });
    expect(Number(after.additionalPrice)).toBe(10);
    expect(after.currency).toBe('EUR');
  });

  it('rejects unconfigured currencies on create and on a paid currency-only update', async () => {
    const url = '/api/v1/admin/payment-methods/unconfigured_currency_probe';
    const base = { name: { default: 'Unconfigured probe' }, kind: 'bank_transfer' };
    const create = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, additionalPrice: 10, currency: 'XYZ' } });
    expect(create.statusCode, create.body).toBe(400);
    expect(create.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect(await h.em().fork().findOne(PaymentMethod, { code: 'unconfigured_currency_probe' })).toBeNull();

    const paid = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, additionalPrice: 10, currency: 'PLN' } });
    expect(paid.statusCode, paid.body).toBe(200);
    const update = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, currency: 'XYZ' } });
    expect(update.statusCode, update.body).toBe(400);
    expect(update.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    const stored = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'unconfigured_currency_probe' });
    expect(Number(stored.additionalPrice)).toBe(10);
    expect(stored.currency).toBe('PLN');
  });

  it('rejects a currency-only update to a free method but accepts omitted surcharge fields', async () => {
    const url = '/api/v1/admin/payment-methods/free_currency_only_probe';
    const base = { name: { default: 'Free probe' }, kind: 'bank_transfer' };
    const created = await h.app.inject({ method: 'PUT', url, ...admin, payload: base });
    expect(created.statusCode, created.body).toBe(200);
    expect(created.json().data).toMatchObject({ additionalPrice: 0, currency: null });
    const invalid = await h.app.inject({ method: 'PUT', url, ...admin,
      payload: { ...base, currency: 'EUR' } });
    expect(invalid.statusCode, invalid.body).toBe(400);
    expect(invalid.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    const stored = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'free_currency_only_probe' });
    expect(Number(stored.additionalPrice)).toBe(0);
    expect(stored.currency ?? null).toBeNull();
  });

  it('persists NULL when a paid method becomes free, including legacy callers omitting currency', async () => {
    for (const currency of [null, undefined]) {
      const url = '/api/v1/admin/payment-methods/surcharge_zero_probe';
      const base = { name: { default: 'Zero probe' }, kind: 'bank_transfer' };
      const paid = await h.app.inject({ method: 'PUT', url, ...admin,
        payload: { ...base, additionalPrice: 10, currency: 'EUR' } });
      expect(paid.statusCode, paid.body).toBe(200);
      const paidStored = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'surcharge_zero_probe' });
      expect(paidStored.currency).toBe('EUR');
      expect(Number(paidStored.additionalPrice)).toBe(10);
      const free = await h.app.inject({ method: 'PUT', url, ...admin,
        payload: { ...base, additionalPrice: 0, currency } });
      expect(free.statusCode, free.body).toBe(200);
      expect(free.json().data).toMatchObject({ additionalPrice: 0, currency: null });
      const stored = await h.em().fork().findOneOrFail(PaymentMethod, { code: 'surcharge_zero_probe' });
      // MikroORM's forceUndefined hydrates a SQL NULL as undefined.
      expect(stored.currency ?? null).toBeNull();
      const databaseRows = await h.em().getConnection().execute<Array<{ currency: string | null }>>(
        'select "currency" from "payment_methods" where "code" = ?', ['surcharge_zero_probe'],
      );
      expect(databaseRows[0]?.currency).toBeNull();
      expect(Number(stored.additionalPrice)).toBe(0);
      // Subsequent requests use their own ORM reads, not the write response's
      // entity where the command has just assigned an explicit null.
      for (const path of ['/api/v1/admin/payment-methods', '/api/v1/payment-methods']) {
        const list = await h.app.inject({ method: 'GET', url: path, ...admin });
        expect(list.statusCode, list.body).toBe(200);
        const row = list.json().data.find((method: { code: string }) => method.code === 'surcharge_zero_probe');
        expect.soft(row, path).toMatchObject({ additionalPrice: 0, currency: null });
        expect.soft(Object.hasOwn(row, 'currency'), path).toBe(true);
      }
    }
  });

  it('rejects an unregistered adapter (400)', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/payment-methods/bad_${Date.now()}`,
      ...admin,
      payload: { name: { default: 'X' }, kind: 'gateway', adapter: 'does_not_exist' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('rejects an unknown order-status reference with a 422 field error (#3976)', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/payment-methods/bad2_${Date.now()}`,
      ...admin,
      payload: { name: { default: 'X' }, kind: 'bank_transfer', statusOnSuccess: 'totally_bogus' },
    });
    expect(res.statusCode, res.body).toBe(422);
    const error = (res.json() as { error: { code: string; details: Array<{ path: string }> } }).error;
    expect(error.code).toBe('VALIDATION_FAILED');
    expect(error.details.map((d) => d.path)).toEqual(['statusOnSuccess']);
  });

  it('answers the configured statuses with their names, in lifecycle order (#3976)', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/order-statuses',
      ...admin,
    });
    expect(res.statusCode).toBe(200);
    const data = (res.json() as { data: Array<Record<string, unknown>> }).data;
    const codes = data.map((o) => o.code);
    expect(codes).toContain('new');
    expect(codes).toContain('paid');
    expect(codes.indexOf('new')).toBeLessThan(codes.indexOf('paid'));
    expect(data.find((o) => o.code === 'new')).toEqual({
      code: 'new',
      name: { en: 'New', pl: 'Nowy' },
      defaultName: 'New',
      isTerminal: false,
    });
    expect(data.find((o) => o.code === 'completed')?.isTerminal).toBe(true);
    expect(data.every((o) => !('label' in o))).toBe(true);
  });

  it('offers and accepts a status the shop added, and refuses it once deleted — where it is a change (#3976)', async () => {
    const status = `shop_${Date.now()}`;
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders/statuses',
      ...admin,
      payload: { code: status, name: { en: 'Awaiting transfer', pl: 'Czeka na przelew' }, defaultName: 'Awaiting transfer', weight: 15 },
    });
    expect(created.statusCode, created.body).toBeLessThan(300);

    const listed = await h.app.inject({ method: 'GET', url: '/api/v1/admin/order-statuses', ...admin });
    expect((listed.json() as { data: Array<{ code: string }> }).data.map((o) => o.code)).toContain(status);

    const code = `shop_status_${Date.now()}`;
    const saved = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/payment-methods/${code}`,
      ...admin,
      payload: { name: { default: 'X' }, kind: 'bank_transfer', statusOnPending: status },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect((saved.json() as { data: { statusOnPending: string } }).data.statusOnPending).toBe(status);

    // The method holds the status against a delete (#3976, PR 2) — except while this
    // module is switched off, which is how a status still goes from under a method.
    const held = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/orders/statuses/${status}`, ...admin });
    expect(held.statusCode, held.body).toBe(409);
    expect((held.json() as { error: { code: string } }).error.code).toBe('ORDER_STATUS_IN_USE');
    const removed = await withModuleOff('payment_methods', 'deactivated', () =>
      h.app.inject({ method: 'DELETE', url: `/api/v1/admin/orders/statuses/${status}`, ...admin }),
    );
    expect(removed.statusCode, removed.body).toBeLessThan(300);
    // Review of #3976: the stored status blocks no unrelated change — sent back
    // unchanged, it is not refused — while a method newly naming it is.
    const kept = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/payment-methods/${code}`,
      ...admin,
      payload: { name: { default: 'Renamed' }, kind: 'bank_transfer', statusOnPending: status },
    });
    expect(kept.statusCode, kept.body).toBe(200);
    const refused = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/payment-methods/${code}_other`,
      ...admin,
      payload: { name: { default: 'X' }, kind: 'bank_transfer', statusOnPending: status },
    });
    expect(refused.statusCode, refused.body).toBe(422);
    await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/payment-methods/${(saved.json() as { data: { id: string } }).data.id}`, ...admin });
  });
});
