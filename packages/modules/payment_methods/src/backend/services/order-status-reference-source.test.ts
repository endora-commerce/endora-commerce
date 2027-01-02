import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { PaymentMethod } from '../entities/payment-method.entity.js';
import { paymentMethodOrderStatusReferences } from './order-status-reference-source.js';

/**
 * Issue #3976 — this module's answer to `orders`' question *"who moves orders
 * to this status?"*, contributed to `orderStatusReferenceRegistry`: one hit per
 * field of a method naming the status, inactive methods included (switching a
 * method back on must not bring back a status that was deleted under it).
 */

const ROWS = [
  {
    id: '00000000-0000-4000-8000-000000000001',
    code: 'transfer',
    name: { en: 'Bank transfer', pl: 'Przelew' },
    status: 'inactive',
    statusOnPending: 'packed',
    statusOnSuccess: 'paid',
    statusOnFailure: 'packed',
  },
  {
    id: '00000000-0000-4000-8000-000000000002',
    code: 'card',
    name: { en: 'Card' },
    status: 'active',
    statusOnPending: 'new',
    statusOnSuccess: 'packed',
    statusOnFailure: 'on_hold',
  },
];

function rig() {
  const queries: Array<{ entity: unknown; where: unknown }> = [];
  const em = {
    find: async (entity: unknown, where: unknown) => {
      queries.push({ entity, where });
      return ROWS;
    },
  } as unknown as EntityManager;
  return { source: paymentMethodOrderStatusReferences(() => em), queries };
}

describe('paymentMethodOrderStatusReferences', () => {
  it('asks for the methods naming the status in any of the three fields', async () => {
    const { source, queries } = rig();
    await source.findReferences('packed');
    expect(queries).toEqual([
      {
        entity: PaymentMethod,
        where: { $or: [{ statusOnPending: 'packed' }, { statusOnSuccess: 'packed' }, { statusOnFailure: 'packed' }] },
      },
    ]);
  });

  it('answers one hit per field naming the status', async () => {
    const { source } = rig();
    expect(await source.findReferences('packed')).toEqual([
      {
        recordType: 'payment_method',
        id: ROWS[0]!.id,
        code: 'transfer',
        name: { en: 'Bank transfer', pl: 'Przelew' },
        field: 'statusOnPending',
      },
      {
        recordType: 'payment_method',
        id: ROWS[0]!.id,
        code: 'transfer',
        name: { en: 'Bank transfer', pl: 'Przelew' },
        field: 'statusOnFailure',
      },
      { recordType: 'payment_method', id: ROWS[1]!.id, code: 'card', name: { en: 'Card' }, field: 'statusOnSuccess' },
    ]);
  });
});
