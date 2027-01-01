import { describe, expect, it, vi } from 'vitest';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { PRODUCT_REVIEW_AUDIT_KEYS } from '../commands/product-review-audit-state.js';
import { createReviewRequestScheduler } from './review-request-scheduler.js';

/**
 * `specs/215-product-reviews/` T095 — one scheduled request per order that reached the configured
 * status, and only for a customer who agreed to it (FR-060).
 */

const ORDER = 'a0000000-0000-4000-8000-000000000001';
const ACCOUNT = 'b0000000-0000-4000-8000-000000000001';
const ORGANIZATION = 'c0000000-0000-4000-8000-000000000001';
const CHANNEL = 'd0000000-0000-4000-8000-000000000001';
const NOW = new Date('2026-12-23T12:00:00.000Z');
const COMPLETED = { eventId: 'e', orderId: ORDER, organizationId: ORGANIZATION, salesChannelId: CHANNEL, from: 'shipped', to: 'completed' };

interface Options {
  triggerStatus?: string;
  offered?: boolean;
  delayDays?: number;
  order?: Record<string, unknown> | null;
  consented?: boolean;
  /** The order already has its request. */
  taken?: boolean;
}

function harness(options: Options = {}) {
  const calls: string[] = [];
  const inserted: unknown[][] = [];
  const audits: Array<{ action: string; before: unknown; after: unknown }> = [];
  const execute = vi.fn(async (sql: string, params: unknown[]) => {
    expect(sql).toMatch(/^\s*insert into "product_review_requests"/);
    expect(sql).toMatch(/on conflict \("order_id"\) do nothing/);
    if (options.taken) return [];
    inserted.push(params);
    return [{ id: params[0] }];
  });
  const em = { getConnection: () => ({ execute }), getTransactionContext: () => 'tx' };
  const activeAmong = vi.fn(async () => {
    calls.push(`consent in ${getTenantContext()?.mode ?? 'none'}`);
    return new Set(options.consented === false ? [] : [ACCOUNT]);
  });
  const findById = vi.fn(async () => {
    calls.push(`order in ${getTenantContext()?.mode ?? 'none'}`);
    return options.order === undefined
      ? { id: ORDER, placedByCustomerAccountId: ACCOUNT, organizationId: ORGANIZATION, salesChannelId: CHANNEL }
      : options.order;
  });
  const commandBus = {
    run: vi.fn(async (command: Command<unknown>) => {
      calls.push('write');
      const outcome = await command.run({ em } as unknown as CommandContext);
      if (!outcome.skipAudit) audits.push({ action: command.action, before: outcome.before, after: outcome.after });
      return outcome.result;
    }),
  };
  const scheduler = createReviewRequestScheduler({
    triggerStatus: async () => {
      calls.push('trigger');
      return options.triggerStatus ?? 'completed';
    },
    delayDays: async () => options.delayDays ?? 7,
    requestsOffered: async (channelId) => {
      calls.push(`offered ${channelId}`);
      return options.offered ?? true;
    },
    orders: () => ({ findById }) as never,
    consents: () => ({ activeAmong }) as never,
    commandBus: commandBus as never,
    now: () => NOW,
  });
  return { scheduler, calls, inserted, audits, activeAmong, commandBus };
}

describe('the review-request scheduler', () => {
  it('schedules one request, due after the delay, for the customer who placed the order', async () => {
    const h = harness();
    expect(await h.scheduler.onOrderStatusChanged(COMPLETED)).toBe('scheduled');
    expect(h.calls).toEqual(['trigger', `offered ${CHANNEL}`, 'order in system', 'consent in system', 'write']);
    expect(h.activeAmong).toHaveBeenCalledWith([ACCOUNT], 'product_reviews.review_requests', CHANNEL);
    expect(h.inserted).toEqual([
      [expect.any(String), ORDER, ACCOUNT, ORGANIZATION, CHANNEL, new Date('2026-12-30T12:00:00.000Z')],
    ]);
  });

  it('records ids and the status, and not whose order it is', async () => {
    const h = harness();
    await h.scheduler.onOrderStatusChanged(COMPLETED);
    expect(h.audits).toEqual([
      {
        action: 'product_review_request.schedule',
        before: null,
        after: { id: expect.any(String), salesChannelId: CHANNEL, status: 'scheduled' },
      },
    ]);
    expect(Object.keys(h.audits[0]!.after as object).every((key) => PRODUCT_REVIEW_AUDIT_KEYS.has(key))).toBe(true);
    expectNoAuditValues(h.audits as never, [ACCOUNT, ORGANIZATION, ORDER]);
  });

  it('another status is nothing to it, and nothing else is read', async () => {
    const h = harness();
    expect(await h.scheduler.onOrderStatusChanged({ ...COMPLETED, to: 'shipped' })).toBe('ignored');
    expect(h.calls).toEqual(['trigger']);
  });

  it('follows the configured status', async () => {
    const h = harness({ triggerStatus: 'delivered' });
    expect(await h.scheduler.onOrderStatusChanged(COMPLETED)).toBe('ignored');
    expect(await h.scheduler.onOrderStatusChanged({ ...COMPLETED, to: 'delivered' })).toBe('scheduled');
  });

  it('a channel that sends no requests schedules nothing and does not read the order', async () => {
    const h = harness({ offered: false });
    expect(await h.scheduler.onOrderStatusChanged(COMPLETED)).toBe('off');
    expect(h.calls).toEqual(['trigger', `offered ${CHANNEL}`]);
  });

  it('without an active consent nothing is written', async () => {
    const h = harness({ consented: false });
    expect(await h.scheduler.onOrderStatusChanged(COMPLETED)).toBe('no-consent');
    expect(h.commandBus.run).not.toHaveBeenCalled();
  });

  it('an order that is gone schedules nothing', async () => {
    const h = harness({ order: null });
    expect(await h.scheduler.onOrderStatusChanged(COMPLETED)).toBe('ignored');
    expect(h.commandBus.run).not.toHaveBeenCalled();
  });

  it('a second change of the same order schedules and records nothing', async () => {
    const h = harness({ taken: true });
    expect(await h.scheduler.onOrderStatusChanged(COMPLETED)).toBe('already-scheduled');
    expect(h.audits).toEqual([]);
  });

  it.each([
    [undefined],
    [null],
    ['completed'],
    [{ ...COMPLETED, orderId: 7 }],
    [{ ...COMPLETED, orderId: 'not-an-id' }],
    [{ ...COMPLETED, salesChannelId: undefined }],
    [{ ...COMPLETED, to: undefined }],
  ])('drops a malformed payload (%j)', async (payload) => {
    const h = harness();
    expect(await h.scheduler.onOrderStatusChanged(payload)).toBe('ignored');
    expect(h.commandBus.run).not.toHaveBeenCalled();
  });

  it.each([
    [-5, 0],
    [0, 0],
    [400, 90],
    [2.9, 2],
  ])('a delay of %s days is read as %s', async (configured, days) => {
    const h = harness({ delayDays: configured });
    await h.scheduler.onOrderStatusChanged(COMPLETED);
    expect(h.inserted[0]![5]).toEqual(new Date(NOW.getTime() + days * 86_400_000));
  });
});
