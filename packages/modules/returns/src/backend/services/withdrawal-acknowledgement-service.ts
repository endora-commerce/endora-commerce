import type { EntityManager } from '@mikro-orm/postgresql';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { caseReference } from '../domain/case-reference.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import type { AdminBell } from './notifications/admin-bell.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

export const RETURNS_ACKNOWLEDGEMENT_SCOPE_REASON = 'returns: send again the acknowledgements of withdrawals that did not go out';

/**
 * Sends again the acknowledgement of a withdrawal that did not go out (issue #905, design D4.4):
 * "without undue delay" has to survive a mail server's outage and a job lost between the commit
 * and the queue. One pass of the hourly `returns-housekeeping` clock.
 *
 * A statement is due once it is older than the notification job's own attempts and while it has an
 * address: an erased one has none. After {@link ACKNOWLEDGEMENT_MAX_ATTEMPTS} failed passes the
 * administrators are told and it is left to them.
 */

/** How long the `case_submitted` job has the statement to itself. */
export const ACKNOWLEDGEMENT_GRACE_MS = 5 * 60_000;
export const ACKNOWLEDGEMENT_MAX_ATTEMPTS = 5;
export const ACKNOWLEDGEMENT_BATCH_SIZE = 200;

export interface WithdrawalAcknowledgementDeps {
  readonly emFactory: () => EntityManager;
  /** `ReturnsNotificationDispatch.acknowledge`: whether the acknowledgement is out now. */
  readonly acknowledge: (returnCaseId: string) => Promise<boolean>;
  readonly bell: Pick<AdminBell, 'announceUnsentAcknowledgement'>;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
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
        `select s."id" ${rows.from} order by s."created_at" asc, s."id" asc limit ?`,
        [...rows.params, ACKNOWLEDGEMENT_BATCH_SIZE],
      );
    let sent = 0;
    for (const { id } of due) {
      try {
        if (await this.one(id)) sent += 1;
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

  private async one(id: string): Promise<boolean> {
    const em = this.deps.emFactory();
    const statement = await em.findOne(ReturnWithdrawalStatement, { id });
    if (!statement) return false;
    if (await this.deps.acknowledge(statement.returnCaseId)) return true;
    const attempts = statement.acknowledgementAttempts + 1;
    if (attempts >= ACKNOWLEDGEMENT_MAX_ATTEMPTS) {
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
    // command-coverage-ignore: how often the worker tried is a delivery record, not a change
    // anybody made.
    await em.nativeUpdate(ReturnWithdrawalStatement, { id }, { acknowledgementAttempts: attempts });
    return false;
  }

  private due(now: Date): WorkRows {
    return {
      from: `from "return_withdrawal_statements" s
        where s."acknowledgement_sent_at" is null
          and s."acknowledgement_attempts" < ?
          and s."confirmation_email" is not null
          and s."created_at" < ?`,
      params: [ACKNOWLEDGEMENT_MAX_ATTEMPTS, new Date(now.getTime() - ACKNOWLEDGEMENT_GRACE_MS)],
    };
  }
}
