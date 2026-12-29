import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ACKNOWLEDGEMENT_BATCH_SIZE,
  ACKNOWLEDGEMENT_BELL_ATTEMPTS,
  ACKNOWLEDGEMENT_GRACE_MS,
  acknowledgementDue,
  WithdrawalAcknowledgementService,
  type WithdrawalAcknowledgementDeps,
} from './withdrawal-acknowledgement-service.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { BellOutcome } from './notifications/admin-bell.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const RECEIVED = new Date('2026-12-01T10:00:00Z');

/** Issue #905 — the hourly retry of an acknowledgement, and who is told when it does not go out. */
function harness(attempts: number, told: BellOutcome = { status: 'recorded', adminUserIds: ['a1'] }) {
  const update = vi.fn(async () => 1);
  const execute = vi.fn(async (_sql: string, _params?: unknown[]) => [{ id: 's1' }]);
  const em = {
    execute,
    findOne: async (entity: unknown) =>
      entity === ReturnWithdrawalStatement
        ? {
            id: 's1',
            returnCaseId: 'c1',
            acknowledgementAttempts: attempts,
            acknowledgementSentAt: null,
            confirmationEmail: 'ewa@example.test',
          }
        : { id: 'c1', rmaNumber: 'RMA-1' },
    nativeUpdate: update,
  } as unknown as EntityManager;
  const bell = { announceUnsentAcknowledgement: vi.fn(async () => told) };
  const log = { warn: vi.fn() };
  const acknowledge = vi.fn<WithdrawalAcknowledgementDeps['acknowledge']>(async () => ({ sent: false, reason: 'failed' }));
  const service = new WithdrawalAcknowledgementService({ emFactory: () => em, acknowledge, bell, log });
  return { service, bell, log, update, acknowledge, execute };
}

describe('the retry of an acknowledgement', () => {
  it('counts a failed attempt, with when and why, and tells nobody before the fifth', async () => {
    const h = harness(0);
    const now = new Date(RECEIVED.getTime() + HOUR);
    await expect(h.service.resend(now)).resolves.toBe(0);
    expect(h.update).toHaveBeenCalledWith(
      ReturnWithdrawalStatement,
      { id: 's1' },
      { acknowledgementAttempts: 1, acknowledgementLastAttemptAt: now, acknowledgementLastFailure: 'failed' },
    );
    expect(h.bell.announceUnsentAcknowledgement).not.toHaveBeenCalled();
  });

  it('rings the bell at the fifth failure', async () => {
    const h = harness(ACKNOWLEDGEMENT_BELL_ATTEMPTS - 1);
    await h.service.resend(new Date());
    expect(h.bell.announceUnsentAcknowledgement).toHaveBeenCalledTimes(1);
    expect(h.log.warn).not.toHaveBeenCalled();
  });

  it('keeps trying after the fifth failure, and does not ring the bell again', async () => {
    for (const attempts of [ACKNOWLEDGEMENT_BELL_ATTEMPTS, ACKNOWLEDGEMENT_BELL_ATTEMPTS + 7]) {
      const h = harness(attempts);
      await h.service.resend(new Date());
      expect(h.acknowledge).toHaveBeenCalledWith('c1');
      expect(h.update).toHaveBeenCalledWith(
        ReturnWithdrawalStatement,
        { id: 's1' },
        expect.objectContaining({ acknowledgementAttempts: attempts + 1 }),
      );
      expect(h.bell.announceUnsentAcknowledgement).not.toHaveBeenCalled();
    }
  });

  it.each<[string, BellOutcome]>([
    ['the notifications are switched off', { status: 'not_present' }],
    ['no administrator may read returns', { status: 'recorded', adminUserIds: [] }],
  ])('warns in the log when %s', async (_what, told) => {
    const h = harness(ACKNOWLEDGEMENT_BELL_ATTEMPTS - 1, told);
    await h.service.resend(new Date());
    expect(h.log.warn).toHaveBeenCalledWith({ returnCaseId: 'c1' }, expect.stringContaining('send it by hand'));
  });

  it('sent is not counted as an attempt, and clears the last failure', async () => {
    const h = harness(1);
    h.acknowledge.mockResolvedValue({ sent: true });
    const now = new Date();
    await expect(h.service.resend(now)).resolves.toBe(1);
    expect(h.update).toHaveBeenCalledWith(
      ReturnWithdrawalStatement,
      { id: 's1' },
      { acknowledgementLastAttemptAt: now, acknowledgementLastFailure: null },
    );
  });

  it('leaves one another send has under way, counting nothing and recording nothing', async () => {
    const h = harness(2);
    h.acknowledge.mockResolvedValue({ sent: false, reason: 'busy' });
    await expect(h.service.resend(new Date())).resolves.toBe(0);
    expect(h.update).not.toHaveBeenCalled();
    expect(h.bell.announceUnsentAcknowledgement).not.toHaveBeenCalled();
  });

  it('takes the oldest statements first, by the time they were received, and no more than the batch', async () => {
    const h = harness(0);
    await h.service.resend(new Date());
    const [sql, params] = h.execute.mock.calls[0]!;
    expect(sql).toMatch(/order by s\."submitted_at" asc, s\."id" asc limit \?$/);
    expect(params!.at(-1)).toBe(ACKNOWLEDGEMENT_BATCH_SIZE);
    expect(ACKNOWLEDGEMENT_BATCH_SIZE).toBe(200);
  });
});

/**
 * The schedule (owner ruling on #905, 2026-12-29): every hourly pass during the first day after the
 * statement, then once a day, until it is sent or the address is erased. `acknowledgementDue` is the
 * rule the database query states; the clock is the pass's own.
 */
describe('the schedule of the retries', () => {
  const CREATED = new Date(RECEIVED.getTime() + 1_000);

  /** Hourly passes from `from` for `days`, every one failing: the moments it was tried. */
  function attemptsOver(days: number, lastAttemptAt: Date | null = null, from = RECEIVED): Date[] {
    const tried: Date[] = [];
    let last = lastAttemptAt;
    // A pass a few seconds late or early, as a repeatable job runs.
    for (let pass = 1; pass <= days * 24; pass += 1) {
      const now = new Date(from.getTime() + pass * HOUR + (pass % 3) * 7_000 - 5_000);
      if (acknowledgementDue({ submittedAt: RECEIVED, createdAt: CREATED, lastAttemptAt: last }, now)) {
        tried.push(now);
        last = now;
      }
    }
    return tried;
  }

  it('waits for the notification job first', () => {
    const due = (ms: number) => acknowledgementDue({ submittedAt: RECEIVED, createdAt: CREATED, lastAttemptAt: null }, new Date(CREATED.getTime() + ms));
    expect(due(ACKNOWLEDGEMENT_GRACE_MS - 1)).toBe(false);
    expect(due(ACKNOWLEDGEMENT_GRACE_MS + 1)).toBe(true);
  });

  it('tries every hour during the first day', () => {
    expect(attemptsOver(1)).toHaveLength(24);
  });

  it('then once a day, for as long as it takes', () => {
    const after = attemptsOver(10).filter((at) => at.getTime() - RECEIVED.getTime() > DAY + HOUR);
    expect(after.length).toBeGreaterThanOrEqual(8);
    expect(after.length).toBeLessThanOrEqual(9);
    for (let i = 1; i < after.length; i += 1) {
      const gap = after[i]!.getTime() - after[i - 1]!.getTime();
      expect(gap).toBeGreaterThan(23 * HOUR);
      expect(gap).toBeLessThanOrEqual(DAY + HOUR);
    }
  });

  it('picks a statement that gave up before the upgrade again at once, then once a day', () => {
    // Attempts ≥ 5 and no time recorded: what the five-pass rule left behind.
    const from = new Date(RECEIVED.getTime() + 20 * DAY);
    const tried = attemptsOver(3, null, from);
    expect(tried[0]!.getTime() - from.getTime()).toBeLessThan(HOUR + MIN);
    expect(tried).toHaveLength(3);
  });

  it('does not try again within the hour of an operator’s attempt', () => {
    const operator = new Date(RECEIVED.getTime() + 2 * HOUR + 10 * MIN);
    const due = (ms: number) => acknowledgementDue({ submittedAt: RECEIVED, createdAt: CREATED, lastAttemptAt: operator }, new Date(operator.getTime() + ms));
    expect(due(30 * MIN)).toBe(false);
    expect(due(55 * MIN)).toBe(true);
  });
});
