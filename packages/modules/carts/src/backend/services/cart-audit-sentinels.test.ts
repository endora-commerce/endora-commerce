/**
 * The audit-state rule for `carts` (`specs/conventions/audit-state.md` §6, D-288, #470).
 * A `Cart` is `@CustomerScoped`, so what this module lands in the platform audit log —
 * every `cart.<action>` of `CartAuditService`, `cart.anonymized` and `cart.merge_reassign` —
 * carries state codes, booleans, ids and counts, never a rejection reason, a line's quantity,
 * a token, or the cart's own customer account or Organization.
 *
 * `CartAuditService` builds the platform entry of every cart action in one place, so each
 * action in `CART_AUDIT_ACTIONS` is landed through it with sentinels in the reason and the
 * metadata. The anonymisation step records directly; the merge batch runs through the real
 * `CommandBus`. Each records into a recording port over an in-memory entity manager.
 */
import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import { CommandBus } from '@endora-commerce/platform/commands';
import { EventBus } from '@endora-commerce/platform/events';
import type { AuditPort, RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues, type AuditStateCarrier } from '@endora-commerce/test-kit/audit';
import { makeCartApprovalLimitSetCommand } from '../commands/cart-approval-limit-set.command.js';
import { makeCartMergeReassignCommand } from '../commands/cart-merge-reassign.command.js';
import { Cart } from '../entities/cart.entity.js';
import {
  CART_AUDIT_ACTIONS,
  CartAuditEntry,
  type CartAuditAction,
} from '../entities/cart-audit-entry.entity.js';
import { CartAnonymizationService } from './cart-anonymization-service.js';
import { CARTS_AUDIT_KEYS } from './cart-audit-state.js';
import { CartAuditService } from './cart-audit-service.js';

const CUSTOMER = randomUUID();
const ORGANIZATION = randomUUID();
const SENTINELS = [CUSTOMER, ORGANIZATION, 'S470-REASON', 'S470-TOKEN', 'S470-NOTE', 470470.47];

/** The state codes each action's call site lands (`fromState` → `toState`); `null` where it lands none. */
const STATES: Record<CartAuditAction, readonly [string | null, string | null]> = {
  status_changed: ['active', 'converted'],
  approval_submitted: ['not_required', 'pending'],
  approval_approved: ['pending', 'approved'],
  approval_rejected: ['pending', 'rejected_by_org_admin'],
  approval_policy_reset: ['pending', 'not_required'],
  approval_auto_granted: [null, null],
  approval_resubmission_required: ['approved', 'pending'],
  coupon_applied: [null, null],
  coupon_dropped: [null, null],
  converted_to_qr: ['active', 'converted'],
  created_from_qr: [null, 'active'],
  created_from_shopping_list: [null, 'active'],
  admin_rejected: ['active', 'rejected'],
  abandonment_swept: ['active', 'abandoned'],
  abandonment_reactivated: ['abandoned', 'active'],
  line_added: [null, null],
  line_removed: [null, null],
  line_qty_changed: [null, null],
  cart_merged_from_anon: [null, null],
  lines_restored_from_rejection: [null, null],
  closed_organization_changed: ['active', 'abandoned'],
  lines_carried_over: [null, null],
};

function expectClassifiedKeys(entries: readonly AuditStateCarrier[]): void {
  const keys: string[] = [];
  for (const entry of entries) {
    for (const state of [entry.stateBefore, entry.stateAfter]) keys.push(...Object.keys(state ?? {}));
  }
  expect(keys.length).toBeGreaterThan(0);
  for (const key of keys) expect(CARTS_AUDIT_KEYS.has(key), key).toBe(true);
}

function recordingPort(): { port: AuditPort; entries: RecordAuditInput[] } {
  const entries: RecordAuditInput[] = [];
  const port = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
  } as unknown as AuditPort;
  return { port, entries };
}

describe('carts audit state carries names, never values (#470)', () => {
  it('every cart action records its state codes only, whatever the reason and the metadata say', () => {
    const { port, entries } = recordingPort();
    const em = {
      create: (_entity: unknown, data: Record<string, unknown>) => ({ id: randomUUID(), ...data }),
      persist: () => undefined,
    } as unknown as EntityManager;
    const service = new CartAuditService(port);
    const cartId = randomUUID();

    service.recordWithin(
      em,
      CART_AUDIT_ACTIONS.map((action) => {
        const [fromState, toState] = STATES[action];
        return {
          cartId,
          actorType: 'system' as const,
          action,
          fromState,
          toState,
          reason: 'S470-REASON',
          metadata: {
            organizationId: ORGANIZATION,
            quantity: 470470.47,
            sourceAnonTokenHash: 'S470-TOKEN',
            note: 'S470-NOTE',
          },
        };
      }),
    );

    expect(entries.map((e) => e.action)).toEqual(CART_AUDIT_ACTIONS.map((action) => `cart.${action}`));
    expectNoAuditValues(entries, SENTINELS);
    expectClassifiedKeys(entries);
    entries.forEach((entry, index) => {
      const [fromState, toState] = STATES[CART_AUDIT_ACTIONS[index]!];
      expect(entry.stateBefore ?? null).toEqual(fromState ? { state: fromState } : null);
      expect(entry.stateAfter ?? null).toEqual(toState ? { state: toState } : null);
    });
  });

  it('cart.anonymized records that a reason was cleared, never the reason', async () => {
    const { port, entries } = recordingPort();
    const carts = [
      { id: randomUUID(), customerAccountId: CUSTOMER, organizationId: ORGANIZATION, rejectedReason: 'S470-REASON' },
      { id: randomUUID(), customerAccountId: CUSTOMER, organizationId: ORGANIZATION, rejectedReason: null },
    ];
    const history = [{ id: randomUUID(), cartId: carts[1]!.id, reason: 'S470-NOTE' }];
    const em = {
      find: async (entity: unknown) => (entity === Cart ? carts : entity === CartAuditEntry ? history : []),
      flush: async () => undefined,
    };
    const tx = { ...em, transactional: async <T>(fn: (scoped: unknown) => Promise<T>) => fn(em) };
    const service = new CartAnonymizationService(() => tx as unknown as EntityManager, port);

    expect(await service.anonymizeForCustomerAccount(CUSTOMER)).toBe(2);

    expectNoAuditValues(entries, SENTINELS);
    expectClassifiedKeys(entries);
    expect(entries.map((e) => [e.action, e.stateBefore, e.stateAfter ?? null])).toEqual([
      ['cart.anonymized', { hadRejectedReason: true }, null],
      ['cart.anonymized', { hadRejectedReason: false }, null],
    ]);
  });

  it('cart.merge_reassign records the merge and the moved ids only', async () => {
    const { port, entries } = recordingPort();
    const moved = [randomUUID(), randomUUID()];
    const em = {
      fork: () => em,
      transactional: async <T>(fn: (scoped: unknown) => Promise<T>) => fn(em),
      execute: async () => moved.map((id) => ({ id })),
    };
    const bus = new CommandBus({ em } as never, port, new EventBus());

    await withSystemScope('carts audit sentinel test', () =>
      bus.run(
        makeCartMergeReassignCommand({
          hostType: 'organization',
          mergeId: randomUUID(),
          survivorId: randomUUID(),
          loserId: randomUUID(),
          hostContext: {},
          batchSize: 100,
        }),
      ),
    );

    expectNoAuditValues(entries, SENTINELS);
    expectClassifiedKeys(entries);
    expect(entries.map((e) => e.action)).toEqual(['cart.merge_reassign']);
    expect(entries[0]?.stateAfter).toMatchObject({ moved: 2, ids: moved });
  });

  it('cart.approval_limit_set records that there is a limit and what changed, never the amount', async () => {
    const { port, entries } = recordingPort();
    const row = { organizationId: ORGANIZATION, amount: '1.00', currency: 'PLN' };
    const em = {
      fork: () => em,
      transactional: async <T>(fn: (scoped: unknown) => Promise<T>) => fn(em),
      execute: async () => [],
      findOne: async () => row,
      assign: (target: object, values: object) => Object.assign(target, values),
      persist: () => undefined,
      flush: async () => undefined,
    };
    const bus = new CommandBus({ em } as never, port, new EventBus());

    await withSystemScope('carts audit sentinel test', () =>
      bus.run(
        makeCartApprovalLimitSetCommand({
          organizationId: ORGANIZATION,
          limit: { amount: 470470.47, currency: 'PLN' },
          by: { customerAccountId: CUSTOMER },
        }),
      ),
    );

    expect(row.amount).toBe('470470.47');
    expectNoAuditValues(entries, SENTINELS);
    expectClassifiedKeys(entries);
    expect(entries.map((e) => [e.action, e.stateBefore, e.stateAfter])).toEqual([
      ['cart.approval_limit_set', { isSet: true }, { isSet: true, changedFields: ['amount'] }],
    ]);
  });

  it('CARTS_AUDIT_KEYS holds codes, booleans, ids and counts only', () => {
    for (const forbidden of ['reason', 'rejectedReason', 'metadata', 'customerAccountId', 'organizationId', 'quantity', 'total']) {
      expect(CARTS_AUDIT_KEYS.has(forbidden), forbidden).toBe(false);
    }
  });
});
