import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { CartApprovalService } from './cart-approval-service.js';
import { valuedCartContents, type CartApprovalValuation } from './cart-approval-valuation.js';
import type { Cart, CartApprovalStatus, CartStatus } from '../entities/cart.entity.js';

/**
 * Issues #649 and #2474 — a change of what a cart holds that has no Command of
 * its own (a coupon, the payer, a seeded basket, a refreshed price) moves a cart
 * in approval. Issue #3633 — a buyer's change takes it out of approval; a change
 * the system makes returns an approved cart to its approvers, who are asked again. The Command makes the change and the transition on
 * its own transaction, on the cart it locked; a cart that is in no approval under
 * the lock is written there and runs no Command, and a guest's basket is written
 * on the caller's manager. The HTTP behaviour is
 * `backend/test/integration/carts/cart-approval-pending-edit.test.ts`, the races
 * `backend/test/integration/carts/cart-change-locked.test.ts`.
 */

/** `stored` is the status the Command finds under its lock; `read` the one the caller holds. */
function harness(
  read: CartApprovalStatus,
  stored: CartApprovalStatus = read,
  status: CartStatus = 'active',
  limits?: { valuationOf: (cartId: string, change: { dropsCoupon: boolean }) => Promise<CartApprovalValuation> },
) {
  let transactions = 0;
  const history: Array<Record<string, unknown>> = [];
  const row = (approvalStatus: CartApprovalStatus) =>
    ({ id: 'cart-1', organizationId: 'org-1', approvalStatus, submittedForApprovalAt: new Date('2026-11-01T00:00:00Z') }) as unknown as Cart;
  const cart = row(read);
  const locked = Object.assign(row(stored), { status });
  const tx = {
    // `lockCart` reads and sets the transaction's `lock_timeout`.
    execute: async () => [],
    findOne: vi.fn(async () => locked),
    find: async () => [],
    create: (_entity: unknown, data: Record<string, unknown>) => data,
    persist: (data: Record<string, unknown>) => void history.push(data),
    flush: vi.fn(),
  } as unknown as EntityManager;
  const outcomes: Array<{ action: string; skipAudit?: boolean; before?: unknown; after?: unknown }> = [];
  const run = vi.fn(async (command: Command<unknown>) => {
    transactions += 1;
    const before = { ...locked };
    try {
      const { result, ...entry } = await command.run({ em: tx } as unknown as CommandContext);
      outcomes.push({ action: command.action, ...entry });
      return result;
    } catch (err) {
      Object.assign(locked, before);
      throw err;
    } finally {
      transactions -= 1;
    }
  });
  const asked = vi.fn(async () => undefined);
  const service = new CartApprovalService(
    ...([() => ({ transactional: (body: (em: EntityManager) => unknown) => body(tx) }), {}, {}, {}, {}, {}, {}, { run }, () => undefined, { onSubmittedForApproval: asked }, undefined, limits] as unknown as ConstructorParameters<typeof CartApprovalService>),
  );
  const em = { flush: vi.fn(), persist: vi.fn() } as unknown as EntityManager;
  const write = vi.fn((_em: EntityManager, target: Cart): void | false => {
    target.appliedPromotionCode = 'SPRING';
  });
  return { service, em, tx, cart, locked, write, run, history, outcomes, asked, inTransaction: () => transactions > 0 };
}

describe('CartApprovalService.writeContents', () => {
  it.each([
    ['pending', 'not_required'],
    ['approved', 'not_required'],
  ] as const)('a cart %s goes to %s, with the change, on the Command manager', async (from, to) => {
    const h = harness(from);
    const written = await h.service.writeContents(h.em, h.cart, 'buyer-1', h.write);

    expect(written).toBe(h.locked);
    expect(h.write).toHaveBeenCalledExactlyOnceWith(h.tx, h.locked);
    expect(written).toMatchObject({ approvalStatus: to, appliedPromotionCode: 'SPRING' });
    expect(h.history).toEqual([
      expect.objectContaining({
        cartId: 'cart-1',
        actorType: 'customer',
        actorId: 'buyer-1',
        action: 'approval_resubmission_required',
        fromState: from,
        toState: to,
      }),
    ]);
    expect(h.outcomes).toEqual([
      { action: 'cart.approval_resubmission_required', before: { state: from }, after: { state: to } },
    ]);
    // The buyer sends the cart again when it is ready; nobody is asked before.
    expect(h.asked).not.toHaveBeenCalled();
    expect(written.submittedForApprovalAt).toBeNull();
    // The caller's manager writes nothing: a second transaction could keep half of it.
    expect(h.em.flush).not.toHaveBeenCalled();
    expect(h.cart).toMatchObject({ approvalStatus: from });
  });

  it.each(['not_required', 'rejected_by_org_admin'] as const)(
    'a cart %s is written on the one it locked in one flush, with no Command',
    async (status) => {
      const h = harness(status);
      const written = await h.service.writeContents(h.em, h.cart, 'buyer-1', h.write);
      expect(written).toBe(h.locked);
      expect(h.write).toHaveBeenCalledExactlyOnceWith(h.tx, h.locked);
      expect(written.approvalStatus).toBe(status);
      expect(h.run).not.toHaveBeenCalled();
      expect(h.tx.flush).toHaveBeenCalledTimes(1);
      expect(h.em.flush).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['pending', 'not_required'],
    ['approved', 'not_required'],
  ] as const)('a cart that became %s after it was read goes to %s, written once', async (stored, to) => {
    const h = harness('not_required', stored);
    const written = await h.service.writeContents(h.em, h.cart, 'buyer-1', h.write);
    expect(h.write).toHaveBeenCalledTimes(1);
    expect(written).toMatchObject({ approvalStatus: to, appliedPromotionCode: 'SPRING' });
    expect(h.outcomes).toEqual([
      { action: 'cart.approval_resubmission_required', before: { state: stored }, after: { state: to } },
    ]);
  });

  it.each([
    ['not_required', 'completed'],
    ['approved', 'completed'],
    ['pending', 'rejected'],
  ] as const)('a cart %s that was %s after it was read is refused, unwritten', async (approval, status) => {
    const h = harness(approval, approval, status);
    await expect(h.service.writeContents(h.em, h.cart, 'buyer-1', h.write)).rejects.toMatchObject({
      statusCode: 409,
      code: 'VERSION_CONFLICT',
    });
    expect(h.write).not.toHaveBeenCalled();
    expect(h.history).toEqual([]);
  });

  it('a guest basket is written on the caller manager, neither locked nor by a Command', async () => {
    const h = harness('not_required');
    const written = await h.service.writeContents(h.em, h.cart, null, h.write);
    expect(written).toBe(h.cart);
    expect(h.write).toHaveBeenCalledExactlyOnceWith(h.em, h.cart);
    expect(h.em.flush).toHaveBeenCalledTimes(1);
    expect(h.tx.findOne).not.toHaveBeenCalled();
    expect(h.run).not.toHaveBeenCalled();
  });

  it('a cart that left approval meanwhile is written and records nothing', async () => {
    const h = harness('pending', 'not_required');
    const written = await h.service.writeContents(h.em, h.cart, 'buyer-1', h.write);
    expect(written).toMatchObject({ approvalStatus: 'not_required', appliedPromotionCode: 'SPRING' });
    expect(h.history).toEqual([]);
    expect(h.outcomes).toEqual([{ action: 'cart.approval_resubmission_required', skipAudit: true }]);
  });

  it('a change that fails moves no approval and records nothing', async () => {
    const h = harness('approved');
    h.write.mockImplementation(() => {
      throw new Error('refused');
    });
    await expect(h.service.writeContents(h.em, h.cart, 'buyer-1', h.write)).rejects.toThrow('refused');
    expect(h.locked.approvalStatus).toBe('approved');
    expect(h.history).toEqual([]);
    expect(h.em.flush).not.toHaveBeenCalled();
  });
});

describe('CartApprovalService.writeSystemChange', () => {
  const PRICES = { cause: 'prices_updated' } as const;

  it('an approved cart returns to its approvers, who are asked again, and the history says why', async () => {
    const h = harness('approved');
    const written = await h.service.writeSystemChange(h.em, h.cart, 'buyer-1', PRICES, h.write);
    expect(written.approvalStatus).toBe('pending');
    expect(h.history).toEqual([
      expect.objectContaining({ actorType: 'system', metadata: PRICES, fromState: 'approved', toState: 'pending' }),
    ]);
    expect(h.asked).toHaveBeenCalledExactlyOnceWith({
      cart: h.locked,
      submitter: { customerAccountId: 'buyer-1', organizationId: 'org-1' },
    });
  });

  it('a cart still waiting is withdrawn, and nobody is asked', async () => {
    const h = harness('pending');
    const written = await h.service.writeSystemChange(h.em, h.cart, 'buyer-1', PRICES, h.write);
    expect(written.approvalStatus).toBe('not_required');
    expect(h.asked).not.toHaveBeenCalled();
  });

  it.each(['approved', 'pending'] as const)('a cart %s that already held the change stays as it is', async (status) => {
    const h = harness(status);
    h.write.mockReturnValue(false);
    const written = await h.service.writeSystemChange(h.em, h.cart, 'buyer-1', PRICES, h.write);
    expect(written.approvalStatus).toBe(status);
    expect(h.history).toEqual([]);
    expect(h.asked).not.toHaveBeenCalled();
  });
});

/** `specs/225-cart-approval-limit/` — the system changes an approved cart of an Organization with a limit. */
describe.each([
  [
    'a price brought up to date',
    (h: ReturnType<typeof harness>) =>
      h.service.writeSystemChange(h.em, h.cart, 'buyer-1', { cause: 'prices_updated' }, () => undefined),
    { dropsCoupon: false },
  ],
  [
    'a coupon taken off',
    (h: ReturnType<typeof harness>) =>
      h.service.dropCoupon({ cartId: 'cart-1', customerAccountId: 'buyer-1', coupon: { code: 'SPRING', reason: 'expired' }, wait: true }),
    { dropsCoupon: true },
  ],
] as const)('the value of an approved cart against the limit: %s', (_what, change, effect) => {
  const automatic = { limit: '500.00', amount: '120.00', currency: 'PLN' };
  const contentsOf = (cart: Cart) =>
    valuedCartContents({ ...cart, appliedPromotionCode: effect.dropsCoupon ? null : (cart.appliedPromotionCode ?? null) }, []);
  const withLimit = (valuationOf: (h: ReturnType<typeof harness>) => Promise<CartApprovalValuation>) => {
    const valued = vi.fn(async (_cartId: string, _effect: { dropsCoupon: boolean }) => valuationOf(h));
    const h: ReturnType<typeof harness> = harness('approved', 'approved', 'active', { valuationOf: valued });
    h.locked.appliedPromotionCode = 'SPRING';
    return { h, valued };
  };

  it('is worked out before the transaction, and a cart within the limit needs no approval', async () => {
    const { h, valued } = withLimit(async (own) => {
      expect(own.inTransaction()).toBe(false);
      return { contents: contentsOf(own.locked), automatic };
    });
    await expect(change(h)).resolves.toMatchObject({ approvalStatus: 'not_required' });
    expect(valued).toHaveBeenCalledExactlyOnceWith('cart-1', effect);
    expect(h.history).toEqual([
      expect.objectContaining({ action: 'approval_policy_reset', metadata: expect.objectContaining(automatic) as unknown }),
    ]);
    expect(h.asked).not.toHaveBeenCalled();
  });

  it('a cart above the limit goes back to its approvers', async () => {
    const { h } = withLimit(async (own) => ({ contents: contentsOf(own.locked), automatic: null }));
    await expect(change(h)).resolves.toMatchObject({ approvalStatus: 'pending' });
    expect(h.asked).toHaveBeenCalledTimes(1);
  });

  it('is worked out again when the cart changed before it was locked', async () => {
    const answers = [
      { contents: 'another cart', automatic },
      { contents: null, automatic: null },
    ];
    const { h, valued } = withLimit(async (own) => answers.shift() ?? { contents: contentsOf(own.locked), automatic: null });
    await expect(change(h)).resolves.toMatchObject({ approvalStatus: 'pending' });
    expect(valued).toHaveBeenCalledTimes(3);
    expect(h.history).toHaveLength(1);
    expect(h.asked).toHaveBeenCalledTimes(1);
  });

  it('a cart that keeps changing is left as it is, and nobody is asked', async () => {
    const { h, valued } = withLimit(async () => ({ contents: 'another cart', automatic }));
    await expect(change(h)).rejects.toMatchObject({ statusCode: 409, code: 'VERSION_CONFLICT' });
    expect(valued).toHaveBeenCalledTimes(3);
    expect(h.locked).toMatchObject({ approvalStatus: 'approved', appliedPromotionCode: 'SPRING' });
    expect(h.history).toEqual([]);
    expect(h.asked).not.toHaveBeenCalled();
  });

  it('a cart that cannot be valued is left as it is with the failure, and nobody is asked', async () => {
    const { h } = withLimit(async () => Promise.reject(new Error('taxes do not answer')));
    await expect(change(h)).rejects.toThrow('taxes do not answer');
    expect(h.run).not.toHaveBeenCalled();
    expect(h.locked).toMatchObject({ approvalStatus: 'approved', appliedPromotionCode: 'SPRING' });
    expect(h.asked).not.toHaveBeenCalled();
  });
});

/** `specs/225-cart-approval-limit/` — the cart is read, although its value is not known. */
describe('a cart whose value cannot be read against the approval limit', () => {
  it('is shown as one to send, with the limit, and the failure is logged', async () => {
    const log = vi.fn();
    const failure = new Error('taxes do not answer');
    const limit = { amount: 500, currency: 'PLN' };
    const service = new CartApprovalService(
      ...([
        () => ({ findOne: async () => ({ id: 'cart-1' }) }), {}, { can: async () => false }, {}, {}, {}, {}, {}, log, undefined, undefined,
        { view: async () => ({ limit, updatedAt: null }), approvalWithin: async () => Promise.reject(failure) },
      ] as unknown as ConstructorParameters<typeof CartApprovalService>),
    );
    await expect(
      service.submissionRequired('cart-1', { customerAccountId: 'buyer-1', organizationId: 'org-1', organizationRoleId: 'role-1' }),
    ).resolves.toEqual({ required: true, limit });
    expect(log).toHaveBeenCalledWith(expect.any(String), { err: failure, cartId: 'cart-1' });
  });
});
