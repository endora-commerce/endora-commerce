import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { CartPlacementApplyService } from './cart-placement-apply-port.js';
import { CartApprovalService } from './cart-approval-service.js';
import type { CartLinePricing } from './cart-line-pricing.js';
import type { CartApprovalStatus } from '../entities/cart.entity.js';

/**
 * A placement refused for a price that moved stores the new price on the
 * buyer's basket (`refreshLinePrices`). The price is part of what an
 * approval covers, so an approved basket whose price is brought up to date
 * returns to pending approval, in the Command that writes the price; a basket
 * whose prices did not move keeps its approval.
 */
function harness(opts: { approvalStatus: CartApprovalStatus; currentUnitPrice: string }) {
  const cart = {
    id: 'cart-1',
    customerAccountId: 'buyer-1',
    salesChannelId: 'ch-1',
    buyingForOrganizationId: null,
    buyingForTerms: null,
    approvalStatus: opts.approvalStatus,
    submittedForApprovalAt: null as Date | null,
  };
  const items = [
    {
      id: 'i1',
      cartId: 'cart-1',
      productId: 'p1',
      variantId: null,
      quantity: 2,
      unitPrice: '10.0000',
      currency: 'PLN',
      priceSource: 'catalogue',
    },
  ];
  let flushed = 0;
  const em = {
    find: async () => items,
    // `lockCart` reads and sets the transaction's `lock_timeout`.
    execute: async () => [],
    findOne: async () => cart,
    findOneOrFail: async () => cart,
    flush: async () => {
      flushed += 1;
    },
    transactional: async (body: (em: unknown) => Promise<unknown>) => body(tx),
  };
  const recorded: Array<Record<string, unknown>> = [];
  const tx = {
    // `lockCart` reads and sets the transaction's `lock_timeout`.
    execute: async () => [],
    findOne: async () => cart,
    find: async () => items,
    create: (_entity: unknown, data: Record<string, unknown>) => data,
    persist: (row: Record<string, unknown>) => void recorded.push(row),
    flush: em.flush,
  };
  const run = async (command: Command<unknown>) => (await command.run({ em: tx } as unknown as CommandContext)).result;
  const approval = new CartApprovalService(
    ...([() => em, {}, {}, {}, {}, {}, {}, { run }] as unknown as ConstructorParameters<typeof CartApprovalService>),
  );
  const linePricing = {
    contextFor: async () => ({}),
    orderablePrices: async () =>
      new Map([['i1', { ok: true, unitPrice: opts.currentUnitPrice, currency: 'PLN', priceSource: 'catalogue' }]]),
  } as unknown as CartLinePricing;
  const service = new CartPlacementApplyService(
    (() => em) as unknown as () => EntityManager,
    linePricing,
    { findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id })) } as never,
    { permissions: { can: async () => false } },
    approval,
  );
  return { service, cart, items, recorded, flushed: () => flushed };
}

describe('CartPlacementApplyService.refreshLinePrices and approval', () => {
  it('an approved basket returns to pending approval when a moved price is stored on it', async () => {
    const { service, cart, items, recorded, flushed } = harness({ approvalStatus: 'approved', currentUnitPrice: '12.0000' });
    await service.refreshLinePrices({ cartId: 'cart-1', organizationId: 'org-1' });
    expect(items[0]!.unitPrice).toBe('12.0000');
    expect(cart.approvalStatus).toBe('pending');
    expect(recorded).toEqual([
      expect.objectContaining({
        cartId: 'cart-1',
        actorType: 'system',
        metadata: { cause: 'prices_updated' },
        action: 'approval_resubmission_required',
        fromState: 'approved',
        toState: 'pending',
      }),
    ]);
    expect(flushed()).toBe(0);
  });

  it('a basket outside approval stores the moved price in one flush and records nothing', async () => {
    const { service, cart, items, recorded, flushed } = harness({ approvalStatus: 'not_required', currentUnitPrice: '12.0000' });
    await service.refreshLinePrices({ cartId: 'cart-1', organizationId: 'org-1' });
    expect(items[0]!.unitPrice).toBe('12.0000');
    expect(cart.approvalStatus).toBe('not_required');
    expect(recorded).toEqual([]);
    expect(flushed()).toBe(1);
  });

  it('an approved basket whose prices did not move keeps its approval', async () => {
    const { service, cart, recorded, flushed } = harness({ approvalStatus: 'approved', currentUnitPrice: '10.0000' });
    await service.refreshLinePrices({ cartId: 'cart-1', organizationId: 'org-1' });
    expect(cart.approvalStatus).toBe('approved');
    expect(recorded).toEqual([]);
    expect(flushed()).toBe(0);
  });
});
