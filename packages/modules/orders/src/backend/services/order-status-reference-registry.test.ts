import { describe, expect, it } from 'vitest';
import type { OrderStatusReferenceHit, OrderStatusReferenceSource } from '@endora-commerce/contracts';
import { OrderStatusReferenceRegistry } from './order-status-reference-registry.js';

/**
 * Issue #3976 — who still names an order status as the one an order is moved
 * to. `payment_methods` and `delivery_methods` contribute a source each; this
 * module asks before it deletes a status, and imports neither of them.
 */

function source(hits: Record<string, OrderStatusReferenceHit[]>): OrderStatusReferenceSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    async findReferences(statusCode: string) {
      calls.push(statusCode);
      return hits[statusCode] ?? [];
    },
  };
}

const TRANSFER: OrderStatusReferenceHit = {
  recordType: 'payment_method',
  id: '00000000-0000-4000-8000-000000000001',
  code: 'transfer',
  name: { en: 'Bank transfer', pl: 'Przelew' },
  field: 'statusOnSuccess',
};
const COURIER: OrderStatusReferenceHit = {
  recordType: 'delivery_method',
  id: '00000000-0000-4000-8000-000000000002',
  code: 'courier',
  name: { en: 'Courier' },
  field: 'statusOnFailure',
};

describe('OrderStatusReferenceRegistry', () => {
  it('answers every contributor’s references to a status, each attributed to its module, by module', async () => {
    const registry = new OrderStatusReferenceRegistry();
    registry.register(source({ packed: [TRANSFER] }), 'payment_methods');
    registry.register(source({ packed: [COURIER] }), 'delivery_methods');

    // Ordered by module, not by the order the modules booted in.
    expect(await registry.findReferences('packed')).toEqual([
      { moduleId: 'delivery_methods', ...COURIER },
      { moduleId: 'payment_methods', ...TRANSFER },
    ]);
    expect(await registry.findReferences('other')).toEqual([]);
  });

  it('counts a source registered twice once', async () => {
    const registry = new OrderStatusReferenceRegistry();
    const payments = source({ packed: [TRANSFER] });
    registry.register(payments, 'payment_methods');
    registry.register(payments, 'payment_methods');

    expect(await registry.findReferences('packed')).toHaveLength(1);
    expect(registry.owners()).toEqual(['payment_methods']);
  });

  // Constitution XVII — a module that is off behaves as if never installed, so
  // its methods do not hold a status: the save check and the automatic-status
  // note cover a method that comes back naming a deleted status.
  it('skips the source of a contributor that is not effectively present, and never asks it', async () => {
    const present = new Set(['delivery_methods']);
    const registry = new OrderStatusReferenceRegistry((moduleId) => present.has(moduleId));
    const payments = source({ packed: [TRANSFER] });
    registry.register(payments, 'payment_methods');
    registry.register(source({ packed: [COURIER] }), 'delivery_methods');

    expect(await registry.findReferences('packed')).toEqual([{ moduleId: 'delivery_methods', ...COURIER }]);
    expect(payments.calls).toEqual([]);

    present.add('payment_methods');
    expect(await registry.findReferences('packed')).toHaveLength(2);
  });
});
