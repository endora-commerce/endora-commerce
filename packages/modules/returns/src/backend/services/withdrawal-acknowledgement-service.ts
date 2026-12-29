import type { EntityManager } from '@mikro-orm/postgresql';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { caseReference } from '../domain/case-reference.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { AdminBell } from './notifications/admin-bell.js';
import type { AcknowledgementOutcome } from './notifications/dispatch.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

export type { AcknowledgementOutcome } from './notifications/dispatch.js';

export const RETURNS_ACKNOWLEDGEMENT_SCOPE_REASON = 'returns: send again the acknowledgements of withdrawals that did not go out';

/**
 * Sends again the acknowledgement of a withdrawal that did not go out (issue #905, design D4.4):
 * "without undue delay" has to survive a mail server's outage and a job lost between the commit
 * and the queue. One pass of the hourly `returns-housekeeping` clock.
 *
 * **It does not give up** (owner ruling of 2026-12-29). A statement is due once it is older than the
 * notification job's own attempts, while it has an address — an erased one has none — and:
 * - during the first day after the statement, at every hourly pass;
 * - after that, once a day, counted from the last try;
 * until it is sent. After the {@link ACKNOWLEDGEMENT_BELL_ATTEMPTS}th failed pass the administrators
 * are told, once; the retry goes on. A statement that gave up under the five-pass rule of 0.117 has
 * no time of a last try, and is due again at once. {@link acknowledgementDue} is the rule, as the
 * query below states it.
 *
 * A pass takes at most {@link ACKNOWLEDGEMENT_BATCH_SIZE} statements, the oldest by the time they
 * were received first, so the many that an upgrade picks up at once go out in the order they came.
 */

/** How long the `case_submitted` job has the statement to itself. */
export const ACKNOWLEDGEMENT_GRACE_MS = 5 * 60_000;
/** The failed pass after which the administrators are told: the fifth, as before. */
export const ACKNOWLEDGEMENT_BELL_ATTEMPTS = 5;
export const ACKNOWLEDGEMENT_BATCH_SIZE = 200;
/** How long after the statement every hourly pass tries it. */
export const ACKNOWLEDGEMENT_HOURLY_FOR_MS = 24 * 60 * 60_000;
/**
 * The least time between two tries in the first day, and after it. Ten minutes short of the hour
 * and of the day, so a pass that runs a little early still tries.
 */
export const ACKNOWLEDGEMENT_HOURLY_SPACING_MS = 50 * 60_000;
export const ACKNOWLEDGEMENT_DAILY_SPACING_MS = 24 * 60 * 60_000 - 10 * 60_000;

/** Whether a statement that is not sent and has an address is due for a try at `now`. */
export function acknowledgementDue(
  statement: { readonly submittedAt: Date; readonly createdAt: Date; readonly lastAttemptAt: Date | null },
  now: Date,
): boolean {
  const t = now.getTime();
  if (statement.createdAt.getTime() >= t - ACKNOWLEDGEMENT_GRACE_MS) return false;
  const last = statement.lastAttemptAt?.getTime();
  if (last === undefined) return true;
  if (last < t - ACKNOWLEDGEMENT_DAILY_SPACING_MS) return true;
  return statement.submittedAt.getTime() > t - ACKNOWLEDGEMENT_HOURLY_FOR_MS && last < t - ACKNOWLEDGEMENT_HOURLY_SPACING_MS;
}

export interface WithdrawalAcknowledgementDeps {
  readonly emFactory: () => EntityManager;
  /** `ReturnsNotificationDispatch.sendAcknowledgementNow`: one try, and why it did not go out. */
  readonly acknowledge: (returnCaseId: string) => Promise<AcknowledgementOutcome>;
  readonly bell: Pick<AdminBell, 'announceUnsentAcknowledgement'>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
  /** {@link ACKNOWLEDGEMENT_BATCH_SIZE} unless a test says otherwise. */
  readonly batchSize?: number;
}

export class WithdrawalAcknowledgementService {
  constructor(private readonly deps: WithdrawalAcknowledgementDeps) {}

  /** Asked outside any tenant scope: whether an acknowledgement is due, and nothing else. */
  async hasUnsent(now: Date): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [this.due(now)]);
  }

  /** One pass, inside the system scope the worker opened. Answers how many went out. */
  async resend(now: Date): Promise<number> {
    const rows = this.due(now);
    const due = await this.deps
      .emFactory()
      .execute<Array<{ id: string }>>(
        `select s."id" ${rows.from} order by s."submitted_at" asc, s."id" asc limit ?`,
        [...rows.params, this.deps.batchSize ?? ACKNOWLEDGEMENT_BATCH_SIZE],
      );
    let sent = 0;
    for (const { id } of due) {
      try {
        if (await this.one(id, now)) sent += 1;
      } catch (error) {
        // One statement's failure never holds back the next; a module switched off does.
        rethrowIfModuleDisabled(error);
        this.deps.log.warn(
          { statementId: id, error: error instanceof Error ? error.message : String(error) },
          'returns: an acknowledgement could not be sent again; the next pass retries',
        );
      }
    }
    return sent;
  }

  private async one(id: string, now: Date): Promise<boolean> {
    const em = this.deps.emFactory();
    const statement = await em.findOne(ReturnWithdrawalStatement, { id });
    if (!statement || statement.acknowledgementSentAt || !statement.confirmationEmail) return false;
    const outcome = await this.deps.acknowledge(statement.returnCaseId);
    // An operator's try holds it right now: theirs is the attempt, and the next pass sees what it came to.
    if (!outcome.sent && outcome.reason === 'busy') return false;
    if (outcome.sent) {
      // command-coverage-ignore: when the worker tried is a delivery record, not a change anybody made.
      await em.nativeUpdate(ReturnWithdrawalStatement, { id }, { acknowledgementLastAttemptAt: now, acknowledgementLastFailure: null });
      return true;
    }
    const attempts = statement.acknowledgementAttempts + 1;
    if (attempts === ACKNOWLEDGEMENT_BELL_ATTEMPTS) {
      // Before the count: a bell that fails is rung by the next pass.
      const rc = await em.findOne(ReturnCase, { id: statement.returnCaseId });
      if (rc) {
        const told = await this.deps.bell.announceUnsentAcknowledgement({ id: rc.id, reference: caseReference(rc) });
        if (told.status === 'not_present' || told.adminUserIds.length === 0) {
          this.deps.log.warn(
            { returnCaseId: rc.id },
            'returns: an acknowledgement of a withdrawal could not be sent and no administrator could be told; send it by hand',
          );
        }
      }
    }
    // command-coverage-ignore: how often and when the worker tried, and the sender's answer, are a
    // delivery record, not a change anybody made.
    await em.nativeUpdate(
      ReturnWithdrawalStatement,
      { id },
      { acknowledgementAttempts: attempts, acknowledgementLastAttemptAt: now, acknowledgementLastFailure: outcome.reason },
    );
    return false;
  }

  /** {@link acknowledgementDue}, as a query over the statements that are not sent and have an address. */
  private due(now: Date): WorkRows {
    const t = now.getTime();
    return {
      from: `from "return_withdrawal_statements" s
        where s."acknowledgement_sent_at" is null
          and s."confirmation_email" is not null
          and s."created_at" < ?
          and (
            s."acknowledgement_last_attempt_at" is null
            or s."acknowledgement_last_attempt_at" < ?
            or (s."submitted_at" > ? and s."acknowledgement_last_attempt_at" < ?)
          )`,
      params: [
        new Date(t - ACKNOWLEDGEMENT_GRACE_MS),
        new Date(t - ACKNOWLEDGEMENT_DAILY_SPACING_MS),
        new Date(t - ACKNOWLEDGEMENT_HOURLY_FOR_MS),
        new Date(t - ACKNOWLEDGEMENT_HOURLY_SPACING_MS),
      ],
    };
  }
}
