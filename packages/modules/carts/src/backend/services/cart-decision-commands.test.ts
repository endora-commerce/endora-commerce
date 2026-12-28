import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it, vi } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { Cart } from '../entities/cart.entity.js';
import { CartAuditEntry } from '../entities/cart-audit-entry.entity.js';
import { CartItem } from '../entities/cart-item.entity.js';
import { CARTS_AUDIT_KEYS } from './cart-audit-state.js';

/**
 * Issue #2474 — the four decisions taken on a cart as a whole run as Commands:
 *
 *  - a buyer sending the cart for approval (`cart.approval_submitted`);
 *  - an approver approving it (`cart.approval_approved`) or rejecting it
 *    (`cart.approval_rejected`);
 *  - a platform administrator rejecting it (`cart.admin_rejected`).
 *
 * The cart's write and its row on the cart's own history
 * (`cart_audit_entries`) are made on the Command's transaction, and the
 * Command Bus writes the one audit-log entry there, with the state codes the
 * hand-written entry carried. `CartAuditService` writes nothing for them. A
 * refusal writes nothing and records nothing. The approval e-mails go out
 * after the commit, as before.
 *
 * The entry carries the state codes only — never the rejection reason, the
 * cart's customer account or Organization (`specs/conventions/audit-state.md`).
 */

vi.mock('./cart-minimums.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('./cart-minimums.js')>();
  // The minimums read `catalog` and `orders`; their answer is not this test's subject.
  return { ...original, assertCartMeetsMinimums: vi.fn(async () => undefined) };
});

const { CartApprovalService } = await import('./cart-approval-service.js');
const { CartAdminService } = await import('./cart-admin-service.js');

const ORG = randomUUID();
const BUYER = randomUUID();
const APPROVER = randomUUID();
const ADMIN = randomUUID();
const CHANNEL = randomUUID();
const REASON = 'S470-REASON budget exceeded';
const SENTINELS = [ORG, BUYER, REASON, 'S470-REASON'];

type Row = Record<string, unknown>;

function matches(row: object, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual = (row as Row)[key] ?? null;
    if (value && typeof value === 'object' && '$ne' in value) return actual !== (value as { $ne: unknown }).$ne;
    return actual === value;
  });
}

function world(cartState: { status?: string; approvalStatus?: string } = {}) {
  const cart = Object.assign(new Cart(), {
    id: randomUUID(),
    organizationId: ORG,
    customerAccountId: BUYER,
    salesChannelId: CHANNEL,
    status: cartState.status ?? 'active',
    approvalStatus: cartState.approvalStatus ?? 'pending',
    sourceQuoteRequestId: null,
    lastActivityAt: new Date(),
    createdAt: new Date(),
  });
  const item = Object.assign(new CartItem(), {
    id: randomUUID(),
    cartId: cart.id,
    productId: randomUUID(),
    variantId: null,
    quantity: 470,
    unitPrice: '470470.47',
    currency: 'PLN',
  });
  const steps: string[] = [];
  const history: Row[] = [];
  let transactionOpen = false;
  const em = {
    // `lockCart` reads and sets the transaction's `lock_timeout`.
    execute: async () => [],
    findOne: async (entity: unknown, where: Row) => {
      if (entity === Cart) return matches(cart, where) ? cart : null;
      return null;
    },
    find: async (entity: unknown, where: Row) => (entity === CartItem && matches(item, where) ? [item] : []),
    create: (entity: unknown, data: Row) => {
      if (entity !== CartAuditEntry) throw new Error('test: only history rows are created');
      steps.push(transactionOpen ? 'history-in-transaction' : 'history-outside');
      const row = { id: randomUUID(), ...data };
      history.push(row);
      return row;
    },
    persist: () => em,
    flush: async () => {
      steps.push(transactionOpen ? 'flush-in-transaction' : 'flush-outside');
    },
  };
  const tx = {
    ...em,
    transactional: async <T>(fn: (inner: typeof em) => Promise<T>): Promise<T> => {
      transactionOpen = true;
      steps.push('begin');
      try {
        return await fn(em);
      } finally {
        transactionOpen = false;
        steps.push('end');
      }
    },
  };
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (onEm: unknown, input: RecordAuditInput) => {
      if (!transactionOpen || onEm !== em) throw new Error('test: the entry is written on the transaction');
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('test: no entry is written outside the transaction');
    },
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: () => undefined };
  const commandBus = new CommandBus({ em: { fork: () => tx } } as never, audit as never, events as never);
  // The hand-written writer is not used by these decisions any more.
  const cartAuditService = {
    record: async () => {
      throw new Error('test: CartAuditService.record is not called');
    },
    recordWithin: () => {
      throw new Error('test: CartAuditService.recordWithin is not called');
    },
  };
  const email = {
    onSubmittedForApproval: async () => void steps.push('email-submitted'),
    onApproved: async () => void steps.push('email-approved'),
    onRejected: async () => void steps.push('email-rejected'),
  };
  const emFactory = () => em as unknown as EntityManager;
  const approval = Reflect.construct(CartApprovalService, [
    emFactory,
    cartAuditService,
    { can: async () => false, rolesHolding: async () => [] },
    {},
    { findByIds: async () => [], listVariantsByProductIds: async () => [] },
    {},
    {},
    commandBus,
    () => undefined,
    email,
  ]) as InstanceType<typeof CartApprovalService>;
  const admin = Reflect.construct(CartAdminService, [
    emFactory,
    { findById: async () => null, findByIds: async () => [] },
    { findById: async () => null },
    { findByIds: async () => [] },
    commandBus,
  ]) as InstanceType<typeof CartAdminService>;
  return { cart, steps, history, entries, approval, admin };
}

const approver = { customerAccountId: APPROVER, organizationId: ORG };
const asSystem = <T>(fn: () => Promise<T>) => withSystemScope('test: a cart decision', fn);

function expectNamesOnly(entries: readonly RecordAuditInput[]): void {
  expectNoAuditValues(entries, SENTINELS);
  const keys = entries.flatMap((e) => [...Object.keys(e.stateBefore ?? {}), ...Object.keys(e.stateAfter ?? {})]);
  expect(keys.length).toBeGreaterThan(0);
  expect(keys.filter((key) => !CARTS_AUDIT_KEYS.has(key))).toEqual([]);
}

describe('cart decisions run as Commands (#2474)', () => {
  it('submitForApproval writes the transition and its history row on the Command, with one entry from the bus', async () => {
    const w = world({ approvalStatus: 'not_required' });

    const submitted = await asSystem(() => w.approval.submitForApproval(w.cart, { ...approver, customerAccountId: BUYER }));

    expect(submitted.approvalStatus).toBe('pending');
    expect(w.entries).toHaveLength(1);
    expect(w.entries[0]).toMatchObject({
      action: 'cart.approval_submitted',
      objectType: 'cart',
      objectId: w.cart.id,
      stateBefore: { state: 'not_required' },
      stateAfter: { state: 'pending' },
    });
    expect(w.history).toEqual([
      expect.objectContaining({
        cartId: w.cart.id,
        actorType: 'customer',
        actorId: BUYER,
        action: 'approval_submitted',
        fromState: 'not_required',
        toState: 'pending',
      }),
    ]);
    expect(w.steps).toEqual(['begin', 'history-in-transaction', 'flush-in-transaction', 'end', 'email-submitted']);
    expectNamesOnly(w.entries);
  });

  it('approve writes the decision and its history row on the Command, with one entry from the bus', async () => {
    const w = world();

    const approved = await asSystem(() => w.approval.approve(w.cart.id, approver));

    expect(approved.approvalStatus).toBe('approved');
    expect(approved.approvedByCustomerAccountId).toBe(APPROVER);
    expect(w.entries.map((e) => [e.action, e.objectType, e.objectId, e.stateBefore, e.stateAfter])).toEqual([
      ['cart.approval_approved', 'cart', w.cart.id, { state: 'pending' }, { state: 'approved' }],
    ]);
    expect(w.history).toEqual([
      expect.objectContaining({ actorType: 'org_admin', actorId: APPROVER, action: 'approval_approved' }),
    ]);
    expect(w.steps).toEqual(['begin', 'history-in-transaction', 'flush-in-transaction', 'end', 'email-approved']);
    expectNamesOnly(w.entries);
  });

  it('reject keeps the reason on the cart and its history row, never in the entry', async () => {
    const w = world();

    const rejected = await asSystem(() => w.approval.reject(w.cart.id, approver, REASON));

    expect(rejected.status).toBe('rejected');
    expect(rejected.rejectedReason).toBe(REASON);
    expect(w.entries.map((e) => [e.action, e.stateBefore, e.stateAfter])).toEqual([
      ['cart.approval_rejected', { state: 'pending' }, { state: 'rejected_by_org_admin' }],
    ]);
    expect(w.history).toEqual([
      expect.objectContaining({ actorType: 'org_admin', action: 'approval_rejected', reason: REASON }),
    ]);
    expect(w.steps).toEqual(['begin', 'history-in-transaction', 'flush-in-transaction', 'end', 'email-rejected']);
    expectNamesOnly(w.entries);
  });

  it('an administrator reject writes the cart and its history row on the Command, naming the administrator', async () => {
    const w = world({ approvalStatus: 'not_required' });

    await withSystemScopeActingFor(ADMIN, 'test: an administrator rejects a cart', () =>
      w.admin.reject(w.cart.id, ADMIN, REASON),
    );

    expect(w.cart.status).toBe('rejected');
    expect(w.cart.rejectedReason).toBe(REASON);
    expect(w.entries).toHaveLength(1);
    expect(w.entries[0]).toMatchObject({
      action: 'cart.admin_rejected',
      objectType: 'cart',
      objectId: w.cart.id,
      actorAdminUserId: ADMIN,
      stateBefore: { state: 'active' },
      stateAfter: { state: 'rejected' },
    });
    expect(w.history).toEqual([
      expect.objectContaining({ actorType: 'platform_admin', actorId: ADMIN, action: 'admin_rejected', reason: REASON }),
    ]);
    expect(w.steps).toEqual(['begin', 'history-in-transaction', 'flush-in-transaction', 'end']);
    expectNamesOnly(w.entries);
  });

  it.each([
    ['approve a cart that is not pending', (w: ReturnType<typeof world>): Promise<unknown> => w.approval.approve(w.cart.id, approver), 'CART_APPROVAL_NOT_PENDING', { approvalStatus: 'approved' }],
    ['reject a cart that is not pending', (w: ReturnType<typeof world>): Promise<unknown> => w.approval.reject(w.cart.id, approver, REASON), 'CART_APPROVAL_NOT_PENDING', { approvalStatus: 'not_required' }],
    ['approve one’s own cart', (w: ReturnType<typeof world>): Promise<unknown> => w.approval.approve(w.cart.id, { ...approver, customerAccountId: BUYER }), 'CART_APPROVAL_SELF_APPROVE', {}],
    ['submit a cart already submitted', (w: ReturnType<typeof world>): Promise<unknown> => w.approval.submitForApproval(w.cart, { ...approver, customerAccountId: BUYER }), 'CART_APPROVAL_ALREADY_SUBMITTED', {}],
    ['reject a completed cart as an administrator', (w: ReturnType<typeof world>): Promise<unknown> => w.admin.reject(w.cart.id, ADMIN, REASON), 'CART_ALREADY_TERMINAL', { status: 'completed' }],
  ] as const)('a refusal to %s writes and records nothing', async (_label, act, code, state) => {
    const w = world(state);
    const before = { status: w.cart.status, approvalStatus: w.cart.approvalStatus };

    await expect(asSystem(() => act(w))).rejects.toMatchObject({ statusCode: 422, code });

    expect({ status: w.cart.status, approvalStatus: w.cart.approvalStatus }).toEqual(before);
    expect(w.entries).toEqual([]);
    expect(w.history).toEqual([]);
    expect(w.steps.filter((step) => step.startsWith('flush') || step.startsWith('email'))).toEqual([]);
  });
});
