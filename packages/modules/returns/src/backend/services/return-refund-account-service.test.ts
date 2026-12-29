import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { ReturnCase } from '../entities/return-case.entity.js';
import type { BellOutcome } from './notifications/admin-bell.js';
import { ReturnRefundAccountService } from './return-refund-account-service.js';

/**
 * Issue #905 (owner ruling of 2026-12-29) — an account number the hourly pass could not clear after
 * its 30 days is told to the administrators through the bell, not only the log, and once per case:
 * not at every pass that fails again.
 */
const CASE_ID = '3f9a21c0-7b1e-4d2a-9c3b-0123456789ab';

function harness(opts: { notifiedAt?: Date | null; told?: BellOutcome; fails?: unknown } = {}) {
  let notifiedAt = opts.notifiedAt ?? null;
  const update = vi.fn(async (_entity: unknown, _where: unknown, values: { refundAccountClearFailureNotifiedAt?: Date }) => {
    if (values.refundAccountClearFailureNotifiedAt) notifiedAt = values.refundAccountClearFailureNotifiedAt;
    return 1;
  });
  const em = {
    execute: vi.fn(async (_sql: string, params: unknown[]) => (params.at(-1) === 0 ? [{ id: CASE_ID }] : [])),
    findOne: vi.fn(async (entity: unknown) =>
      entity === ReturnCase ? { id: CASE_ID, rmaNumber: 'RMA-9', refundAccountClearFailureNotifiedAt: notifiedAt } : null,
    ),
    nativeUpdate: update,
  } as unknown as EntityManager;
  const commandBus = {
    run: vi.fn(async () => {
      throw opts.fails ?? new Error('deadlock detected');
    }),
  };
  const bell = { announceRefundAccountNotCleared: vi.fn(async (): Promise<BellOutcome> => opts.told ?? { status: 'recorded', adminUserIds: ['a1'] }) };
  const service = new ReturnRefundAccountService({
    emFactory: () => em,
    commandBus: commandBus as never,
    graphService: { loadGraph: async () => ({}) as never },
    bell,
  });
  const log = { warn: vi.fn() };
  return { service, bell, log, update, notified: () => notifiedAt };
}

describe('an account number that could not be cleared', () => {
  it('rings the bell for the case once, and records that it did', async () => {
    const h = harness();
    const now = new Date('2026-12-29T10:00:00Z');
    await expect(h.service.clearExpired(now, h.log)).resolves.toBe(0);
    expect(h.bell.announceRefundAccountNotCleared).toHaveBeenCalledWith({ id: CASE_ID, reference: 'RMA-9' });
    expect(h.update).toHaveBeenCalledWith(ReturnCase, { id: CASE_ID }, { refundAccountClearFailureNotifiedAt: now });
    expect(h.log.warn).toHaveBeenCalled();

    await h.service.clearExpired(new Date('2026-12-29T11:00:00Z'), h.log);
    await h.service.clearExpired(new Date('2026-12-29T12:00:00Z'), h.log);
    expect(h.bell.announceRefundAccountNotCleared, 'not at every pass').toHaveBeenCalledTimes(1);
  });

  it.each<[string, BellOutcome]>([
    ['the notifications are switched off', { status: 'not_present' }],
    ['no administrator may read returns', { status: 'recorded', adminUserIds: [] }],
  ])('tries the bell again at the next pass when %s', async (_what, told) => {
    const h = harness({ told });
    await h.service.clearExpired(new Date(), h.log);
    expect(h.notified()).toBeNull();
    await h.service.clearExpired(new Date(), h.log);
    expect(h.bell.announceRefundAccountNotCleared).toHaveBeenCalledTimes(2);
  });

  it('a bell that fails holds back no other case and is tried at the next pass', async () => {
    const h = harness();
    h.bell.announceRefundAccountNotCleared.mockRejectedValueOnce(new Error('bell down'));
    await expect(h.service.clearExpired(new Date(), h.log)).resolves.toBe(0);
    expect(h.notified()).toBeNull();
    await h.service.clearExpired(new Date(), h.log);
    expect(h.notified()).not.toBeNull();
  });

  it('a module switched off stops the pass, with no bell', async () => {
    const h = harness({ fails: new ModuleDisabledError('returns') });
    await expect(h.service.clearExpired(new Date(), h.log)).rejects.toBeInstanceOf(ModuleDisabledError);
    expect(h.bell.announceRefundAccountNotCleared).not.toHaveBeenCalled();
  });
});
