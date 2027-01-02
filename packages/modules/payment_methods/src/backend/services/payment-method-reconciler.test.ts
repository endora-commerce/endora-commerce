import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PaymentMethod } from '../entities/payment-method.entity.js';
import { PaymentMethodReconciler } from './payment-method-reconciler.js';

const defaults = { code: 'seed_probe', name: { default: 'Transfer' }, type: 'bank_transfer' as const };

function rig(existing: PaymentMethod | null) {
  const flush = vi.fn(async () => undefined);
  const persist = vi.fn(() => ({ flush }));
  const create = vi.fn((_entity: unknown, data: object) => Object.assign(new PaymentMethod(), data));
  const em = { findOne: async () => existing, create, persist } as unknown as EntityManager;
  return { em, create, persist };
}

describe('payment adapter seed compatibility (#2467)', () => {
  it('still creates a free adapter method without a currency argument', async () => {
    const { em } = rig(null);
    const result = await new PaymentMethodReconciler().ensureMethodForAdapter(em, 'bank_transfer', defaults);
    expect(result.created).toBe(true);
    expect(result.row.additionalPrice).toBe('0');
  });

  it('does not overwrite operator-edited surcharge, name, status or currency', async () => {
    const existing = Object.assign(new PaymentMethod(), {
      ...defaults, kind: 'bank_transfer', adapter: 'bank_transfer',
      name: { default: 'Operator name' }, additionalPrice: '12.50', currency: 'EUR', status: 'inactive',
    });
    const { em, create, persist } = rig(existing);
    const result = await new PaymentMethodReconciler().ensureMethodForAdapter(em, 'bank_transfer', defaults);
    expect(result.created).toBe(false);
    // Compare configuration rather than MikroORM's symbol-keyed entity metadata.
    expect(existing).toMatchObject({
      code: defaults.code, name: { default: 'Operator name' }, kind: 'bank_transfer',
      adapter: 'bank_transfer', additionalPrice: '12.50', currency: 'EUR', status: 'inactive',
    });
    expect(create).not.toHaveBeenCalled();
    expect(persist).not.toHaveBeenCalled();
  });
});

/**
 * Review of issue #3976 — a method an adapter installs is written without the
 * check a save goes through: the install hook has no container to ask `orders`
 * with. Whatever status the adapter names, the installation goes on, and the
 * status is kept as named — never swapped for another — so the list and the
 * form can say which one the shop does not have.
 */
describe('order statuses an adapter names (#3976)', () => {
  it('keeps a status the shop may not have exactly as the adapter named it', async () => {
    const { em } = rig(null);
    const result = await new PaymentMethodReconciler().ensureMethodForAdapter(em, 'bank_transfer', {
      ...defaults,
      statusOnPending: 'awaiting_gateway',
      statusOnSuccess: 'gateway_paid',
    });
    expect(result.created).toBe(true);
    expect(result.row).toMatchObject({ statusOnPending: 'awaiting_gateway', statusOnSuccess: 'gateway_paid', statusOnFailure: 'on_hold' });
  });
});
