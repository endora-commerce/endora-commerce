import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationRecordPort, OrderReturnContextPort, RecordAdminNotificationInput } from '@endora-commerce/contracts';
import { caseReference } from '../domain/case-reference.js';
import { dueSoonUntil, goodsUnknownUntil, type ReimbursementAlert } from '../domain/reimbursement-deadline.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { judgeOwed } from './money-owed.js';
import { runningDueAt } from './return-reimbursement-service.js';
import { bellRecipients, type AdminBellDeps } from './notifications/admin-bell.js';
import { forEachCase, OPEN_CASE, reimbursementAlertOf, type CaseSweepLog } from './reimbursement-sweep.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';

export const REIMBURSEMENT_BELL_SCOPE_REASON = 'returns: tell administrators about refunds due to consumers';
export const REIMBURSEMENT_BELL_KIND = 'returns.reimbursement_due';

export interface ReimbursementBellDeps extends Pick<AdminBellDeps, 'isPresent' | 'adminUsers' | 'permissions'> {
  readonly emFactory: () => EntityManager;
  readonly orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
  readonly graph: Pick<ReturnStatusGraphService, 'loadGraph'>;
  readonly notifications: Pick<AdminNotificationRecordPort<EntityManager>, 'recordWithin'>;
  readonly resolveTimeZone: (salesChannelId: string) => Promise<string>;
  readonly log: CaseSweepLog;
}

/**
 * Issue #905 — the bell of every administrator who may read returns: once when
 * a consumer's refund is due soon, once when its due date has passed, and once
 * near that date when nobody has said whether the goods come back. The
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
    if (!this.deps.isPresent()) return false;
    return anyRowExists(this.deps.emFactory(), [this.#rows(now)]);
  }

  /**
   * The cases a pass at `now` would tell about. The pass asks the domain again
   * under its lock; the test holds that the two agree, for a case listed here
   * and never told would be asked about every hour.
   */
  #rows(now: Date): WorkRows {
    const unsettled = `c."resolution_type" is null and c."settlement_decided_at" is null and not c."nothing_owed" and ${OPEN_CASE}`;
    // Issue #3887 — settled with nothing paid out, and a late payment left a difference owed: a refund still to make, by its own date.
    const owed = `c."resolution_type" is not null and c."difference_owed" is not null and c."difference_due_at" is not null`;
    const toMake = `((${unsettled}) or (${owed}))`;
    const due = `(case when ${owed} then c."difference_due_at" else c."reimbursement_due_at" end)`;
    const goodsIn = `(c."goods_received_at" is not null or c."return_proof_at" is not null or c."goods_not_expected")`;
    const waits = `${toMake} and ${goodsIn}`;
    const unfinished = `c."resolution_type" is null and c."settlement_decided_at" is not null`;
    const payout =
      `c."resolution_type" is not null and exists (select 1 from "refunds" r` +
      ` where r."return_case_id" = c."id" and r."payout_due" and r."paid_out_at" is null)`;
    return {
      from:
        `from "return_cases" c where c."consumer_withdrawal" and c."reimbursement_excluded_at" is null and (` +
        `(${due} < ? and c."reimbursement_notified_state" is distinct from 'overdue'` +
        ` and ((${waits}) or (${unfinished}) or (${payout})))` +
        ` or (${due} >= ? and ${due} <= ? and coalesce(c."reimbursement_notified_state", 'goods_unknown') = 'goods_unknown' and ${waits})` +
        ` or (${due} <= ? and c."reimbursement_notified_state" is null and c."goods_stated_at" is null` +
        ` and ${toMake} and not ${goodsIn}))`,
      params: [now, now, dueSoonUntil(now), goodsUnknownUntil(now)],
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
      // Nobody is told of a refund of money that never came. A settled case has its own facts.
      if (rc && !rc.resolutionType && !rc.settlementDecidedAt) await judgeOwed(em, rc, this.deps.orderContext);
      const alert = rc && (await reimbursementAlertOf(em, rc, closed, now));
      if (!rc || !alert || alert === rc.reimbursementNotifiedState) return false;
      // Asked at most once, and before anything else was said.
      if (alert === 'goods_unknown' && rc.reimbursementNotifiedState) return false;
      const date = dayIn(runningDueAt(rc)!, await this.deps.resolveTimeZone(rc.salesChannelId));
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

/** The English of each entry; the reader's language comes from the keys beside it. */
const BELL_TEXT: Record<ReimbursementAlert, (at: { reference: string; date: string }) => { title: string; body: string }> = {
  goods_unknown: ({ reference, date }) => ({
    title: `Are goods coming back? Return ${reference}`,
    body: `No goods are recorded as received. If none are coming back, say so in the case. The 14 days to refund end on ${date}.`,
  }),
  due_soon: ({ reference, date }) => ({ title: `Refund due soon: return ${reference}`, body: `The consumer has to be refunded by ${date}.` }),
  overdue: ({ reference, date }) => ({ title: `Refund overdue: return ${reference}`, body: `The consumer had to be refunded by ${date}.` }),
};

function bellEntry(rc: ReturnCase, alert: ReimbursementAlert, date: string, adminUserId: string): RecordAdminNotificationInput {
  const reference = caseReference(rc);
  return {
    audience: 'admin_user',
    targetAdminUserId: adminUserId,
    kind: REIMBURSEMENT_BELL_KIND,
    subjectType: 'return_case',
    subjectId: rc.id,
    sourceModuleId: 'returns',
    ...BELL_TEXT[alert]({ reference, date }),
    linkPath: `/returns/${rc.id}`,
    titleMessage: { scope: 'returns', key: `notifications.reimbursement.title.${alert}`, params: { reference } },
    bodyMessage: { scope: 'returns', key: `notifications.reimbursement.body.${alert}`, params: { date } },
  };
}
