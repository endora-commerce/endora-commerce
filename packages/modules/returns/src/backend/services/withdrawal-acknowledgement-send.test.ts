import { describe, expect, it, vi } from 'vitest';
import { LockMode } from '@mikro-orm/core';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import { RETURN_CASE_AUDIT_KEYS } from './return-audit-state.js';
import {
  RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION,
  acknowledgementTextForOperator,
  sendAcknowledgementByOperator,
} from './withdrawal-acknowledgement-send.js';
import type { AcknowledgementOutcome } from './notifications/dispatch.js';

/**
 * Issue #905 — the operator's *Send the confirmation again*: one try through the same send as the
 * hourly retry, outside any transaction, then one Command that records it, audited with names and
 * structure only — no address and nothing else of the consumer (`specs/conventions/audit-state.md`).
 */
const CASE_ID = '3f9a21c0-7b1e-4d2a-9c3b-0123456789ab';
const EMAIL = 's905-ack@example.test';
const NAME = 'S905-CONSUMER-NAME';

interface Recorded {
  action: string;
  objectType: string;
  objectId: string;
  before?: unknown;
  after?: unknown;
  skipAudit?: boolean;
}

function harness(
  opts: {
    statement?: Record<string, unknown> | null;
    rc?: object | null;
    outcome?: AcknowledgementOutcome;
    outcomes?: AcknowledgementOutcome[];
    recordFails?: boolean;
  } = {},
) {
  const statement =
    opts.statement === null
      ? null
      : {
          id: 's1',
          returnCaseId: CASE_ID,
          consumerName: NAME,
          confirmationEmail: EMAIL,
          acknowledgementSentAt: null,
          acknowledgementAttempts: 6,
          ...opts.statement,
        };
  const update = vi.fn(async () => 1);
  const locked: unknown[] = [];
  const em = {
    findOne: vi.fn(async (entity: unknown, _where: unknown, options?: { lockMode?: unknown }) => {
      if (entity === ReturnCase) return opts.rc === undefined ? { id: CASE_ID } : opts.rc;
      if (entity === ReturnWithdrawalStatement) {
        if (options?.lockMode !== undefined) locked.push(options.lockMode);
        return statement;
      }
      return null;
    }),
    nativeUpdate: update,
  };
  const recorded: Recorded[] = [];
  // Whether the Command's transaction is open: the send must never run inside it.
  let inTransaction = false;
  const commandBus = {
    run: vi.fn(async (command: { action: string; objectType: string; objectId: string; run: (ctx: unknown) => Promise<Record<string, unknown>> }) => {
      inTransaction = true;
      try {
        if (opts.recordFails) throw new Error('could not serialize access');
        const out = await command.run({ em, actor: {} });
        recorded.push({ action: command.action, objectType: command.objectType, objectId: command.objectId, ...out });
        return out['result'];
      } finally {
        inTransaction = false;
      }
    }),
  };
  const sentInTransaction: boolean[] = [];
  const queue = [...(opts.outcomes ?? [])];
  const acknowledge = vi.fn(async (): Promise<AcknowledgementOutcome> => {
    sentInTransaction.push(inTransaction);
    return queue.shift() ?? opts.outcome ?? { sent: false, reason: 'failed' };
  });
  const log = { warn: vi.fn() };
  const sleep = vi.fn(async () => undefined);
  const now = new Date('2026-12-03T12:00:00Z');
  const deps = { emFactory: () => em as never, commandBus: commandBus as never, acknowledge, log, sleep, now: () => now };
  return { deps, recorded, update, acknowledge, now, em, locked, sentInTransaction, log, sleep, commandBus };
}

describe('return_case.withdrawal_acknowledgement.send', () => {
  it('tries through the same send as the retry and records when and why, never the address', async () => {
    const h = harness();
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).resolves.toEqual({ sent: false, reason: 'failed' });
    expect(h.acknowledge).toHaveBeenCalledWith(CASE_ID);
    expect(h.update).toHaveBeenCalledWith(
      ReturnWithdrawalStatement,
      { id: 's1' },
      { acknowledgementLastAttemptAt: h.now, acknowledgementLastFailure: 'failed' },
    );
    const [entry] = h.recorded;
    expect(entry).toMatchObject({ action: RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION, objectType: 'return_case', objectId: CASE_ID });
    expect(entry!.before).toEqual({ acknowledged: false, acknowledgementAttempts: 6 });
    expect(entry!.after).toEqual({ acknowledged: false, acknowledgementOutcome: 'failed' });
    const keys = [...Object.keys(entry!.before as object), ...Object.keys(entry!.after as object)];
    expect(keys.filter((key) => !RETURN_CASE_AUDIT_KEYS.has(key))).toEqual([]);
    expectNoAuditValues([{ stateBefore: entry!.before as never, stateAfter: entry!.after as never }], [EMAIL, NAME, 's905-ack']);
  });

  it('answers sent when it went out', async () => {
    const h = harness({ outcome: { sent: true } });
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).resolves.toEqual({ sent: true, reason: null });
    expect(h.recorded[0]!.after).toEqual({ acknowledged: true, acknowledgementOutcome: 'sent' });
    expect(h.update).toHaveBeenCalledWith(ReturnWithdrawalStatement, { id: 's1' }, { acknowledgementLastAttemptAt: h.now, acknowledgementLastFailure: null });
  });

  it('sends nothing and records nothing for one already sent', async () => {
    const h = harness({ statement: { acknowledgementSentAt: new Date() } });
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).resolves.toEqual({ sent: true, reason: null });
    expect(h.acknowledge).not.toHaveBeenCalled();
    expect(h.commandBus.run).not.toHaveBeenCalled();
  });

  it('sends with no transaction open, then records under a lock of the statement', async () => {
    const h = harness({ outcome: { sent: true } });
    await sendAcknowledgementByOperator(h.deps, CASE_ID);
    expect(h.sentInTransaction).toEqual([false]);
    expect(h.locked).toEqual([LockMode.PESSIMISTIC_WRITE]);
    expect(h.recorded).toHaveLength(1);
  });

  it('answers sent when the recording fails after the message went out, and logs it without the address', async () => {
    const h = harness({ outcome: { sent: true }, recordFails: true });
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).resolves.toEqual({ sent: true, reason: null });
    expect(h.log.warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(h.log.warn.mock.calls)).not.toContain(EMAIL);
    expect(JSON.stringify(h.log.warn.mock.calls)).not.toContain(NAME);
  });

  it('passes on a recording that fails when nothing went out', async () => {
    const h = harness({ recordFails: true });
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).rejects.toThrow('could not serialize access');
  });

  it('waits for a send already under way and answers what it came to, sending nothing twice', async () => {
    const h = harness({ outcomes: [{ sent: false, reason: 'busy' }, { sent: false, reason: 'busy' }, { sent: true }] });
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).resolves.toEqual({ sent: true, reason: null });
    expect(h.acknowledge).toHaveBeenCalledTimes(3);
    expect(h.sleep).toHaveBeenCalledTimes(2);
    expect(h.recorded).toHaveLength(1);
  });

  it('refuses as a conflict when the send under way does not end in time, recording nothing', async () => {
    const h = harness({ outcome: { sent: false, reason: 'busy' } });
    await expect(sendAcknowledgementByOperator(h.deps, CASE_ID)).rejects.toMatchObject({ statusCode: 409 });
    expect(h.commandBus.run).not.toHaveBeenCalled();
  });

  it('refuses a case out of reach or without a statement as not found', async () => {
    await expect(sendAcknowledgementByOperator(harness({ rc: null }).deps, CASE_ID)).rejects.toMatchObject({ statusCode: 404 });
    await expect(sendAcknowledgementByOperator(harness({ statement: null }).deps, CASE_ID)).rejects.toMatchObject({ statusCode: 404 });
    await expect(sendAcknowledgementByOperator(harness().deps, 'not-a-uuid')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('the text of the acknowledgement for the operator', () => {
  const text = { language: 'pl-PL', subject: 'S', text: 'T' };

  it('is read for a case the operator reaches', async () => {
    const h = harness();
    await expect(acknowledgementTextForOperator({ emFactory: () => h.em as never, text: async () => text }, CASE_ID)).resolves.toEqual(text);
  });

  it('is not found for a case out of reach, or without a statement', async () => {
    const out = harness({ rc: null });
    await expect(acknowledgementTextForOperator({ emFactory: () => out.em as never, text: async () => text }, CASE_ID)).rejects.toMatchObject({ statusCode: 404 });
    const none = harness();
    await expect(acknowledgementTextForOperator({ emFactory: () => none.em as never, text: async () => null }, CASE_ID)).rejects.toMatchObject({ statusCode: 404 });
  });
});
