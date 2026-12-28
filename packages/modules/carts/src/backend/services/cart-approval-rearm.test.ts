import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { CartApprovalService } from './cart-approval-service.js';
import type { Cart, CartApprovalStatus, CartStatus } from '../entities/cart.entity.js';

/**
 * Issues #649 and #2474 — a change of what a cart holds that has no Command of
 * its own (a coupon, the payer, a seeded basket, a refreshed price) moves a cart
 * in approval back one step. The Command makes the change and the transition on
 * its own transaction, on the cart it locked; a cart that is in no approval under
 * the lock is written there and runs no Command, and a guest's basket is written
 * on the caller's manager. The HTTP behaviour is
 * `backend/test/integration/carts/cart-approval-pending-edit.test.ts`, the races
 * `backend/test/integration/carts/cart-change-locked.test.ts`.
 */

/** `stored` is the status the Command finds under its lock; `read` the one the caller holds. */
function harness(read: CartApprovalStatus, stored: CartApprovalStatus = read, status: CartStatus = 'active', emailDispatch?: object) {
  const history: Array<Record<string, unknown>> = [];
  const row = (approvalStatus: CartApprovalStatus) =>
    ({ id: 'cart-1', organizationId: 'org-1', approvalStatus, submittedForApprovalAt: new Date('2026-11-01T00:00:00Z') }) as unknown as Cart;
  const cart = row(read);
  const locked = Object.assign(row(stored), { status });
  const tx = {
    // `lockCart` reads and sets the transaction's `lock_timeout`.
    execute: async () => [],
    findOne: vi.fn(async () => locked),
    create: (_entity: unknown, data: Record<string, unknown>) => data,
    persist: (data: Record<string, unknown>) => void history.push(data),
    flush: vi.fn(),
  } as unknown as EntityManager;
  const outcomes: Array<{ action: string; skipAudit?: boolean; before?: unknown; after?: unknown }> = [];
  const run = vi.fn(async (command: Command<unknown>) => {
    const { result, ...entry } = await command.run({ em: tx } as unknown as CommandContext);
    outcomes.push({ action: command.action, ...entry });
    return result;
  });
  const service = new CartApprovalService(
    ...([() => ({ transactional: (body: (em: EntityManager) => unknown) => body(tx) }), {}, {}, {}, {}, {}, {}, { run }, () => undefined, emailDispatch] as unknown as ConstructorParameters<typeof CartApprovalService>),
  );
  const em = { flush: vi.fn(), persist: vi.fn() } as unknown as EntityManager;
  const write = vi.fn((_em: EntityManager, target: Cart) => {
    target.appliedPromotionCode = 'SPRING';
  });
  return { service, em, tx, cart, locked, write, run, history, outcomes };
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

  it("the system's change of an approved cart asks the approvers again, once", async () => {
    const onSubmittedForApproval = vi.fn(async () => undefined);
    const h = harness('approved', 'approved', 'active', { onSubmittedForApproval });
    const written = await h.service.writeContents(h.em, h.cart, 'buyer-1', h.write, { cause: 'prices_updated' });
    expect(written).toMatchObject({ approvalStatus: 'pending', approvedContentsFingerprint: null });
    expect(h.history).toEqual([
      expect.objectContaining({ actorType: 'system', metadata: { cause: 'prices_updated' }, fromState: 'approved', toState: 'pending' }),
    ]);
    expect(onSubmittedForApproval).toHaveBeenCalledExactlyOnceWith({
      cart: written,
      submitter: { customerAccountId: 'buyer-1', organizationId: 'org-1' },
    });
  });

  it("a buyer's change sends no e-mail, nor does a system change of a cart still waiting", async () => {
    const onSubmittedForApproval = vi.fn(async () => undefined);
    const bought = harness('approved', 'approved', 'active', { onSubmittedForApproval });
    await bought.service.writeContents(bought.em, bought.cart, 'buyer-1', bought.write);
    const waiting = harness('pending', 'pending', 'active', { onSubmittedForApproval });
    const written = await waiting.service.writeContents(waiting.em, waiting.cart, 'buyer-1', waiting.write, { cause: 'prices_updated' });
    expect(written.approvalStatus).toBe('not_required');
    expect(onSubmittedForApproval).not.toHaveBeenCalled();
  });

  it('a write that finds the change made already moves no approval and tells nobody', async () => {
    const onSubmittedForApproval = vi.fn(async () => undefined);
    const h = harness('approved', 'pending', 'active', { onSubmittedForApproval });
    const written = await h.service.writeContents(h.em, h.cart, 'buyer-1', () => false, { cause: 'prices_updated' });
    expect(written.approvalStatus).toBe('pending');
    expect(h.history).toEqual([]);
    expect(h.outcomes).toEqual([{ action: 'cart.approval_resubmission_required', skipAudit: true }]);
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
