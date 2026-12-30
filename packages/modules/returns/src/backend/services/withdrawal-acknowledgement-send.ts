import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type WithdrawalAcknowledgementFailure,
  type WithdrawalAcknowledgementSendResult,
  type WithdrawalAcknowledgementText,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { AcknowledgementOutcome } from './notifications/dispatch.js';

/**
 * The operator's side of a withdrawal's acknowledgement (issue #905).
 *
 * *Send the confirmation again* is one try through the same send as the hourly retry — the same
 * message and message id — recorded by the Command {@link RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION}. In
 * this order, so that no transaction waits on a mail server:
 *
 *  1. the case is read in the administrator's tenant scope, outside any transaction: one out of reach
 *     is not found, as is one without a statement; one already sent is answered as sent, and nothing
 *     is sent or recorded;
 *  2. the send, `ReturnsNotificationDispatch.sendAcknowledgementNow`, which claims the statement for
 *     its one try and stamps `acknowledgement_sent_at` itself when the message goes out. A try another
 *     press or the hourly pass holds right now is waited for, and then this one finds it sent, or tries
 *     again: two presses at once send one message;
 *  3. the Command reads the statement again under a row lock and records the time and the answer, and
 *     the audit entry. If that fails after the message went out, the operator is still told it was
 *     sent — the statement says so already — and the failure is logged, by case only.
 *
 * It does not count as one of the retry's attempts, so it neither rings the bell nor moves it, and the
 * next pass of the retry waits its hour, or its day, from it. The entry records whether it went out
 * and the answer by code: never the address, the name or anything else the consumer stated
 * (`specs/conventions/audit-state.md`).
 */
export const RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION = 'return_case.withdrawal_acknowledgement.send';

/** How long a press waits for a try already under way, and how often it looks. */
const BUSY_WAIT_MS = 30_000;
const BUSY_POLL_MS = 250;

export interface AcknowledgementSendDeps {
  /** The request's EntityManager factory: the case is read in the administrator's tenant scope. */
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** `ReturnsNotificationDispatch.sendAcknowledgementNow`. */
  readonly acknowledge: (returnCaseId: string) => Promise<AcknowledgementOutcome>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
  readonly now?: () => Date;
  /** Injected by tests. */
  readonly sleep?: (ms: number) => Promise<void>;
}

export async function sendAcknowledgementByOperator(
  deps: AcknowledgementSendDeps,
  caseId: string,
): Promise<WithdrawalAcknowledgementSendResult> {
  if (!isUuidShape(caseId)) throw notFound();
  // 1. Outside any transaction.
  const statement = await reachableStatement(deps.emFactory(), caseId);
  if (statement.acknowledgementSentAt) return { sent: true, reason: null };
  const before = { acknowledged: false, acknowledgementAttempts: statement.acknowledgementAttempts };

  // 2. The send, with no transaction open.
  const outcome = await sendWaitingForAnother(deps, caseId);
  const result: WithdrawalAcknowledgementSendResult = { sent: outcome.sent, reason: outcome.sent ? null : outcome.reason };

  // 3. The record of it.
  try {
    return await deps.commandBus.run<WithdrawalAcknowledgementSendResult>({
      action: RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION,
      objectType: 'return_case',
      objectId: caseId,
      run: async ({ em }) => {
        const row = await em.findOne(ReturnWithdrawalStatement, { id: statement.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!row) throw notFound();
        await em.nativeUpdate(
          ReturnWithdrawalStatement,
          { id: row.id },
          {
            acknowledgementLastAttemptAt: deps.now ? deps.now() : new Date(),
            acknowledgementLastFailure: outcome.sent ? null : outcome.reason,
          },
        );
        return {
          result,
          before,
          after: { acknowledged: outcome.sent, acknowledgementOutcome: outcome.sent ? 'sent' : outcome.reason },
        };
      },
    });
  } catch (error) {
    if (!outcome.sent) throw error;
    deps.log.warn(
      { returnCaseId: caseId, error: error instanceof Error ? error.name : 'unknown' },
      'returns: an acknowledgement an operator sent went out, but the try could not be recorded',
    );
    return result;
  }
}

/** What a try came to, once no other held it. */
type SettledOutcome = { readonly sent: true } | { readonly sent: false; readonly reason: WithdrawalAcknowledgementFailure };

/** One try, waiting while another holds the statement; a press never sends beside another. */
async function sendWaitingForAnother(
  deps: AcknowledgementSendDeps,
  caseId: string,
): Promise<SettledOutcome> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  for (let waited = 0; ; waited += BUSY_POLL_MS) {
    const outcome = await deps.acknowledge(caseId);
    if (outcome.sent) return outcome;
    if (outcome.reason !== 'busy') return { sent: false, reason: outcome.reason };
    if (waited >= BUSY_WAIT_MS) {
      throw new HttpError(409, ERROR_CODES.TRANSACTION_CONFLICT, 'The confirmation is being sent right now. Try again in a moment.');
    }
    await sleep(BUSY_POLL_MS);
  }
}

export interface AcknowledgementTextDeps {
  readonly emFactory: () => EntityManager;
  /** `ReturnsNotificationDispatch.acknowledgementText`. */
  readonly text: (returnCaseId: string) => Promise<WithdrawalAcknowledgementText | null>;
}

/** The acknowledgement's text for the operator to send or print, of a case they reach. A read: nothing is recorded. */
export async function acknowledgementTextForOperator(
  deps: AcknowledgementTextDeps,
  caseId: string,
): Promise<WithdrawalAcknowledgementText> {
  if (!isUuidShape(caseId)) throw notFound();
  await reachableStatement(deps.emFactory(), caseId);
  const text = await deps.text(caseId);
  if (!text) throw notFound();
  return text;
}

async function reachableStatement(em: Pick<EntityManager, 'findOne'>, caseId: string): Promise<ReturnWithdrawalStatement> {
  const rc = await em.findOne(ReturnCase, { id: caseId });
  if (!rc) throw notFound();
  const statement = await em.findOne(ReturnWithdrawalStatement, { returnCaseId: caseId });
  if (!statement) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This case has no withdrawal statement.');
  return statement;
}

function notFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}
