import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  isUuidShape,
  type WithdrawalAcknowledgementSendResult,
  type WithdrawalAcknowledgementText,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { AcknowledgementOutcome } from './notifications/dispatch.js';

/**
 * The operator's side of a withdrawal's acknowledgement (issue #905, owner ruling of 2026-12-29).
 *
 * *Send the confirmation again* is the Command {@link RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION}: one try
 * through the same send as the hourly retry — the same message and message id, so a mail server that
 * took it once does not get it twice — and the time and the answer recorded on the statement. It does
 * not count as one of the retry's attempts, so it neither rings the bell nor moves it, and the next
 * pass of the retry waits its hour, or its day, from it. The entry records whether it went out and the
 * answer by code: never the address, the name or anything else the consumer stated
 * (`specs/conventions/audit-state.md`).
 *
 * The case is read in the administrator's tenant scope, so one out of reach is not found, as is one
 * without a statement. One already sent is answered as sent, and nothing is sent or recorded.
 */
export const RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION = 'return_case.withdrawal_acknowledgement.send';

export interface AcknowledgementSendDeps {
  readonly commandBus: Pick<CommandBus, 'run'>;
  /** `ReturnsNotificationDispatch.sendAcknowledgementNow`. */
  readonly acknowledge: (returnCaseId: string) => Promise<AcknowledgementOutcome>;
  readonly now?: () => Date;
}

export async function sendAcknowledgementByOperator(
  deps: AcknowledgementSendDeps,
  caseId: string,
): Promise<WithdrawalAcknowledgementSendResult> {
  if (!isUuidShape(caseId)) throw notFound();
  return deps.commandBus.run<WithdrawalAcknowledgementSendResult>({
    action: RETURN_CASE_ACKNOWLEDGEMENT_SEND_ACTION,
    objectType: 'return_case',
    objectId: caseId,
    run: async ({ em }) => {
      const statement = await reachableStatement(em, caseId);
      if (statement.acknowledgementSentAt) return { result: { sent: true, reason: null }, skipAudit: true };
      const before = { acknowledged: false, acknowledgementAttempts: statement.acknowledgementAttempts };
      const outcome = await deps.acknowledge(caseId);
      await em.nativeUpdate(
        ReturnWithdrawalStatement,
        { id: statement.id },
        {
          acknowledgementLastAttemptAt: deps.now ? deps.now() : new Date(),
          acknowledgementLastFailure: outcome.sent ? null : outcome.reason,
        },
      );
      return {
        result: { sent: outcome.sent, reason: outcome.sent ? null : outcome.reason },
        before,
        after: { acknowledged: outcome.sent, acknowledgementOutcome: outcome.sent ? 'sent' : outcome.reason },
      };
    },
  });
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
