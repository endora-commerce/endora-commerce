import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { DeliveryMethod } from '../entities/delivery-method.entity.js';
import { deliveryMethodOrderStatusReferences } from './order-status-reference-source.js';

/**
 * Issue #3976 — this module's answer to `orders`' question *"who moves orders
 * to this status?"*, contributed to `orderStatusReferenceRegistry`: one hit per
 * field of a method naming the status, inactive methods included.
 */

const ROWS = [
  {
    id: '00000000-0000-4000-8000-000000000003',
    code: 'courier',
    name: { en: 'Courier', pl: 'Kurier' },
    status: 'inactive',
    statusOnSuccess: 'packed',
    statusOnFailure: 'packed',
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
  return { source: deliveryMethodOrderStatusReferences(() => em), queries };
}

describe('deliveryMethodOrderStatusReferences', () => {
  it('asks for the methods naming the status in either field', async () => {
    const { source, queries } = rig();
    await source.findReferences('packed');
    expect(queries).toEqual([
      { entity: DeliveryMethod, where: { $or: [{ statusOnSuccess: 'packed' }, { statusOnFailure: 'packed' }] } },
    ]);
  });

  it('answers one hit per field naming the status', async () => {
    const { source } = rig();
    const hit = { recordType: 'delivery_method', id: ROWS[0]!.id, code: 'courier', name: { en: 'Courier', pl: 'Kurier' } };
    expect(await source.findReferences('packed')).toEqual([
      { ...hit, field: 'statusOnSuccess' },
      { ...hit, field: 'statusOnFailure' },
    ]);
  });
});
