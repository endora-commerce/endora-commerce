import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationRecordPort, OrderReturnContextPort, RecordAdminNotificationInput } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import { caseReference } from '../domain/case-reference.js';
import {
  dueSoonUntil,
  reimbursementAlert,
  reimbursementDueAt,
  type ReimbursementAlert,
} from '../domain/reimbursement-deadline.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { bellRecipients, type AdminBellDeps } from './notifications/admin-bell.js';
import { payoutsPending, reimbursementOf } from './return-reimbursement-service.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';
import { isConsumerWithdrawal, type WithdrawalClassifierDeps } from './withdrawal-classifier.js';

export const REIMBURSEMENT_DEADLINES_SCOPE_REASON = 'returns: count the refund deadline of earlier consumer withdrawals';
export const REIMBURSEMENT_BELL_SCOPE_REASON = 'returns: tell administrators about refunds due to consumers';
export const REIMBURSEMENT_BELL_KIND = 'returns.reimbursement_due';
export const CLASSIFY_WITHDRAWAL_ACTION = 'return_case.consumer_withdrawal.classify';

const BATCH = 200;

interface Log {
  warn(context: Record<string, unknown>, message: string): void;
}

/** The ids of `rows`, page by page, and what `each` does with every one of them; one that fails is logged and left for the next tick. */
async function forEachCase(
  deps: { emFactory: () => EntityManager; log: Log },
  rows: WorkRows,
  each: (id: string) => Promise<boolean>,
): Promise<number> {
  let done = 0;
  let after = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const page = (await deps
      .emFactory()
      .getConnection()
      .execute(`select c."id" ${rows.from} and c."id" > ? order by c."id" limit ${BATCH}`, [...rows.params, after])) as Array<{ id: string }>;
    for (const { id } of page) {
      try {
        if (await each(id)) done += 1;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        deps.log.warn(
          { returnCaseId: id, error: error instanceof Error ? error.message : String(error) },
          'returns: the refund deadline of a case could not be handled; the next tick retries',
        );
      }
    }
    if (page.length < BATCH) return done;
    after = page[page.length - 1]!.id;
  }
}

const OPEN = `c."status_code" in (select s."code" from "return_statuses" s where not s."is_terminal")`;

export interface ReimbursementDeadlinesDeps extends WithdrawalClassifierDeps {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly graph: Pick<ReturnStatusGraphService, 'loadGraph'>;
  readonly orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
  readonly log: Log;
}

/**
 * Issue #905 — the open returns an older version left without a deadline: those
 * filed before a return was classified (`consumer_withdrawal is null`), and the
 * withdrawals filed before the due date was counted. What is found is written
 * without a word: the bell takes the case as told what it stands at, and rings
 * when that changes.
 */
export class ReimbursementDeadlines {
  constructor(private readonly deps: ReimbursementDeadlinesDeps) {}

  /** Asked outside every scope: is there such a return? */
  async hasUncounted(): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [this.#rows()]);
  }

  #rows(): WorkRows {
    return {
      from:
        `from "return_cases" c where c."kind" = 'return' and c."order_id" is not null and ${OPEN}` +
        ` and (c."consumer_withdrawal" is null or (c."consumer_withdrawal" and c."reimbursement_due_at" is null))`,
      params: [],
    };
  }

  async run(now: Date): Promise<number> {
    const graph = await this.deps.graph.loadGraph();
    const closed = new Set(graph.terminalCodes());
    return forEachCase(this.deps, this.#rows(), (id) => this.#count(id, closed, now));
  }

  async #count(id: string, closed: ReadonlySet<string>, now: Date): Promise<boolean> {
    return this.deps.commandBus.run<boolean>({
      action: CLASSIFY_WITHDRAWAL_ACTION,
      objectType: 'return_case',
      objectId: id,
      run: async ({ em }) => {
        const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        const before = { consumerWithdrawal: rc?.consumerWithdrawal ?? null };
        if (!rc || before.consumerWithdrawal === false || rc.reimbursementDueAt) return { result: false, skipAudit: true };
        if (before.consumerWithdrawal === null) {
          const ctx = await this.deps.orderContext.getReturnContext(rc.orderId!);
          rc.consumerWithdrawal = ctx !== null && (await isConsumerWithdrawal(this.deps, rc.kind, ctx, rc.submittedAt));
        }
        if (rc.consumerWithdrawal) {
          rc.withdrawalReceivedAt ??= rc.submittedAt;
          rc.reimbursementDueAt = reimbursementDueAt(rc.withdrawalReceivedAt, await this.deps.resolveTimeZone(rc.salesChannelId));
          rc.reimbursementNotifiedState = await alertOf(em, rc, closed, now);
        }
        await em.flush();
        return { result: true, before, after: { consumerWithdrawal: rc.consumerWithdrawal ?? false } };
      },
    });
  }
}

/** What the bell has to say about the case as it stands. */
async function alertOf(em: EntityManager, rc: ReturnCase, closed: ReadonlySet<string>, now: Date): Promise<ReimbursementAlert | null> {
  const shown = reimbursementOf(rc, {
    payoutPending: (await payoutsPending(em, [rc.id])).size > 0,
    closed: closed.has(rc.statusCode),
    now,
  });
  return reimbursementAlert(shown?.state ?? null, shown?.pastDue ?? false);
}

export interface ReimbursementBellDeps extends Pick<AdminBellDeps, 'isPresent' | 'adminUsers' | 'permissions'> {
  readonly emFactory: () => EntityManager;
  readonly graph: Pick<ReturnStatusGraphService, 'loadGraph'>;
  readonly notifications: Pick<AdminNotificationRecordPort<EntityManager>, 'recordWithin'>;
  readonly resolveTimeZone: (salesChannelId: string) => Promise<string>;
  readonly log: Log;
}

/**
 * Issue #905 — the bell of every administrator who may read returns: once when
 * a consumer's refund is due soon, once when its due date has passed. The
 * entries and what the case was told commit together, so a tick that is
 * repeated tells nobody twice. The entry names the case and the date, and no
 * customer, as `admin-bell.ts` explains.
 *
 * `admin_notifications` is asked for its presence first (`degrades-without`):
 * while it is off nothing is told and nothing is marked as told, so the bell
 * catches up once it is back.
 */
export class ReimbursementBell {
  constructor(private readonly deps: ReimbursementBellDeps) {}

  /** Asked outside every scope: is there something to tell? */
  async hasDue(now: Date): Promise<boolean> {
    return this.deps.isPresent() && anyRowExists(this.deps.emFactory(), [this.#rows(now)]);
  }

  /**
   * The cases a pass at `now` would tell about. The pass asks the domain again
   * under its lock; the test holds that the two agree, for a case listed here
   * and never told would be asked about every hour.
   */
  #rows(now: Date): WorkRows {
    const waits =
      `c."resolution_type" is null and c."settlement_decided_at" is null and ${OPEN}` +
      ` and (c."goods_received_at" is not null or c."return_proof_at" is not null)`;
    const unfinished = `c."resolution_type" is null and c."settlement_decided_at" is not null`;
    const payout =
      `c."resolution_type" is not null and exists (select 1 from "refunds" r` +
      ` where r."return_case_id" = c."id" and r."payout_due" and r."paid_out_at" is null)`;
    return {
      from:
        `from "return_cases" c where c."consumer_withdrawal" and c."reimbursement_excluded_at" is null and (` +
        `(c."reimbursement_due_at" < ? and c."reimbursement_notified_state" is distinct from 'overdue'` +
        ` and ((${waits}) or (${unfinished}) or (${payout})))` +
        ` or (c."reimbursement_due_at" >= ? and c."reimbursement_due_at" <= ? and c."reimbursement_notified_state" is null and ${waits}))`,
      params: [now, now, dueSoonUntil(now)],
    };
  }

  async run(now: Date): Promise<number> {
    if (!this.deps.isPresent()) return 0;
    const recipients = await bellRecipients(this.deps);
    if (recipients.length === 0) return 0;
    const closed = new Set((await this.deps.graph.loadGraph()).terminalCodes());
    return forEachCase(this.deps, this.#rows(now), (id) => this.#tell(id, recipients, closed, now));
  }

  async #tell(id: string, recipients: readonly string[], closed: ReadonlySet<string>, now: Date): Promise<boolean> {
    return this.deps.emFactory().transactional(async (em) => {
      const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      const alert = rc && (await alertOf(em, rc, closed, now));
      if (!rc || !alert || alert === rc.reimbursementNotifiedState) return false;
      const date = dayIn(rc.reimbursementDueAt!, await this.deps.resolveTimeZone(rc.salesChannelId));
      for (const adminUserId of recipients) this.deps.notifications.recordWithin(em, bellEntry(rc, alert, date, adminUserId));
      // command-coverage-ignore: what the bell last said, bookkeeping of the entries written beside it
      rc.reimbursementNotifiedState = alert;
      await em.flush();
      return true;
    });
  }
}

/** The day of `at` in the shop's zone, `YYYY-MM-DD`. */
const dayIn = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

function bellEntry(rc: ReturnCase, alert: ReimbursementAlert, date: string, adminUserId: string): RecordAdminNotificationInput {
  const reference = caseReference(rc);
  return {
    audience: 'admin_user',
    targetAdminUserId: adminUserId,
    kind: REIMBURSEMENT_BELL_KIND,
    subjectType: 'return_case',
    subjectId: rc.id,
    title: alert === 'overdue' ? `Refund overdue: return ${reference}` : `Refund due soon: return ${reference}`,
    body: alert === 'overdue' ? `The consumer had to be refunded by ${date}.` : `The consumer has to be refunded by ${date}.`,
    linkPath: `/returns/${rc.id}`,
    titleMessage: { scope: 'returns', key: `notifications.reimbursement.title.${alert}`, params: { reference } },
    bodyMessage: { scope: 'returns', key: `notifications.reimbursement.body.${alert}`, params: { date } },
  };
}
