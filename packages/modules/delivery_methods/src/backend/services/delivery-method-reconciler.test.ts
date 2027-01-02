import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { DeliveryMethod } from '../entities/delivery-method.entity.js';
import { DeliveryMethodReconciler } from './delivery-method-reconciler.js';

/**
 * Review of issue #3976 — a method an adapter installs is written without the
 * check a save goes through: the install hook has no container to ask `orders`
 * with. Whatever status the adapter names, the installation goes on, and the
 * status is kept as named — never swapped for another — so the list and the
 * form can say which one the shop does not have.
 */
function rig() {
  const flush = vi.fn(async () => undefined);
  const persist = vi.fn(() => ({ flush }));
  const create = vi.fn((_entity: unknown, data: object) => Object.assign(new DeliveryMethod(), data));
  const em = { findOne: async () => null, create, persist } as unknown as EntityManager;
  return { em };
}

describe('order statuses an adapter names (#3976)', () => {
  it('keeps a status the shop may not have exactly as the adapter named it', async () => {
    const { em } = rig();
    const result = await new DeliveryMethodReconciler().ensureMethodForAdapter(em, 'carrier_probe', {
      code: 'carrier_probe',
      name: { default: 'Carrier' },
      statusOnSuccess: 'handed_to_carrier',
    });
    expect(result.created).toBe(true);
    expect(result.row).toMatchObject({ statusOnSuccess: 'handed_to_carrier', statusOnFailure: 'processing' });
  });
});
