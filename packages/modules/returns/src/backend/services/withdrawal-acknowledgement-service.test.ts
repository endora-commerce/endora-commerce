import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ACKNOWLEDGEMENT_MAX_ATTEMPTS,
  WithdrawalAcknowledgementService,
  type WithdrawalAcknowledgementDeps,
} from './withdrawal-acknowledgement-service.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { BellOutcome } from './notifications/admin-bell.js';

/** Issue #905 — the hourly retry of an acknowledgement, and who is told when it gives up. */
function harness(attempts: number, told: BellOutcome = { status: 'recorded', adminUserIds: ['a1'] }) {
  const update = vi.fn(async () => 1);
  const em = {
    execute: async () => [{ id: 's1' }],
    findOne: async (entity: unknown) =>
      entity === ReturnWithdrawalStatement
        ? { id: 's1', returnCaseId: 'c1', acknowledgementAttempts: attempts }
        : { id: 'c1', rmaNumber: 'RMA-1' },
    nativeUpdate: update,
  } as unknown as EntityManager;
  const bell = { announceUnsentAcknowledgement: vi.fn(async () => told) };
  const log = { warn: vi.fn() };
  const acknowledge = vi.fn<WithdrawalAcknowledgementDeps['acknowledge']>(async () => false);
  const service = new WithdrawalAcknowledgementService({ emFactory: () => em, acknowledge, bell, log });
  return { service, bell, log, update, acknowledge };
}

describe('the retry of an acknowledgement', () => {
  it('counts a failed attempt and tells nobody before the last one', async () => {
    const h = harness(0);
    await expect(h.service.resend(new Date())).resolves.toBe(0);
    expect(h.update).toHaveBeenCalledWith(ReturnWithdrawalStatement, { id: 's1' }, { acknowledgementAttempts: 1 });
    expect(h.bell.announceUnsentAcknowledgement).not.toHaveBeenCalled();
  });

  it('rings the bell at the last attempt', async () => {
    const h = harness(ACKNOWLEDGEMENT_MAX_ATTEMPTS - 1);
    await h.service.resend(new Date());
    expect(h.bell.announceUnsentAcknowledgement).toHaveBeenCalledTimes(1);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it.each<[string, BellOutcome]>([
    ['the notifications are switched off', { status: 'not_present' }],
    ['no administrator may read returns', { status: 'recorded', adminUserIds: [] }],
  ])('warns in the log when %s', async (_what, told) => {
    const h = harness(ACKNOWLEDGEMENT_MAX_ATTEMPTS - 1, told);
    await h.service.resend(new Date());
    expect(h.log.warn).toHaveBeenCalledWith({ returnCaseId: 'c1' }, expect.stringContaining('send it by hand'));
  });

  it('sent is not counted as an attempt', async () => {
    const h = harness(1);
    h.acknowledge.mockResolvedValue(true);
    await expect(h.service.resend(new Date())).resolves.toBe(1);
    expect(h.update).not.toHaveBeenCalled();
  });
});
