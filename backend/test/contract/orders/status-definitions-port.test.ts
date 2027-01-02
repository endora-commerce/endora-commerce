import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OrderReadPort } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #3976 — `OrderReadPort.listStatusDefinitions()`: every configured order
 * status, in lifecycle order, as the shop names it. `payment_methods` and
 * `delivery_methods` offer and check their `statusOn…` settings against it;
 * they carried an enum-backed copy of the seeded set before, which knew no
 * status a shop added and kept every seeded status a shop deleted.
 */
const admin = { cookies: { b2b_session: 'stub-admin-session' } };
const RUN = randomUUID().slice(0, 8);

describe('orderReadPort.listStatusDefinitions (#3976)', () => {
  let h: BackendServerHandle;
  const orders = () => h.container.resolve<OrderReadPort>('orderReadPort');

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers the seeded lifecycle in weight order, with names and terminality', async () => {
    const list = await orders().listStatusDefinitions();
    const codes = list.map((s) => s.code);
    for (const code of ['new', 'paid', 'processing', 'shipment_sent', 'completed', 'on_hold', 'cancelled']) {
      expect(codes).toContain(code);
    }
    expect(codes.indexOf('new')).toBeLessThan(codes.indexOf('paid'));
    expect(codes.indexOf('paid')).toBeLessThan(codes.indexOf('completed'));
    expect(list.find((s) => s.code === 'new')).toMatchObject({ name: { en: 'New', pl: 'Nowy' }, defaultName: 'New', isTerminal: false });
    expect(list.find((s) => s.code === 'completed')?.isTerminal).toBe(true);
    expect(list.find((s) => s.code === 'cancelled')?.isTerminal).toBe(true);
  });

  it('answers a status the shop added, in its place, and forgets one the shop deleted', async () => {
    const code = `shop_${RUN}`;
    const create = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders/statuses',
      ...admin,
      payload: { code, name: { en: 'Awaiting pickup', pl: 'Czeka na odbiór' }, defaultName: 'Awaiting pickup', weight: 35 },
    });
    expect(create.statusCode, create.body).toBeLessThan(300);

    const withIt = await orders().listStatusDefinitions();
    const codes = withIt.map((s) => s.code);
    expect(withIt.find((s) => s.code === code)).toEqual({
      code,
      name: { en: 'Awaiting pickup', pl: 'Czeka na odbiór' },
      defaultName: 'Awaiting pickup',
      isTerminal: false,
    });
    // weight 35 sits between `paid` (30) and `processing` (40).
    expect(codes.indexOf('paid')).toBeLessThan(codes.indexOf(code));
    expect(codes.indexOf(code)).toBeLessThan(codes.indexOf('processing'));

    const del = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/orders/statuses/${code}`, ...admin });
    expect(del.statusCode, del.body).toBeLessThan(300);
    expect((await orders().listStatusDefinitions()).map((s) => s.code)).not.toContain(code);
  });

  it('answers the terminality findStatusDefinition answers too', async () => {
    expect(await orders().findStatusDefinition('completed')).toMatchObject({ code: 'completed', isTerminal: true });
    expect(await orders().findStatusDefinition('new')).toMatchObject({ code: 'new', isTerminal: false });
  });
});
