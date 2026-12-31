import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderReturnContextPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { reimbursementDueAt } from '../domain/reimbursement-deadline.js';
import { Refund } from '../entities/refund.entity.js';
import { ReturnCase } from '../entities/return-case.entity.js';
import { forEachCase, OPEN_CASE, reimbursementAlertOf, type CaseSweepLog } from './reimbursement-sweep.js';
import { judgeOwed, nothingIsOwed, nothingIsOwedFor } from './money-owed.js';
import { lateDifferenceOf, type LateDifferenceDeps } from './late-difference.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import { anyRowExists, type WorkRows } from './scheduled-work-probe.js';
import { isConsumerWithdrawal, withdrawalBasisOf, type WithdrawalClassifierDeps } from './withdrawal-classifier.js';

export const REIMBURSEMENT_DEADLINES_SCOPE_REASON = 'returns: count the refund deadline of earlier consumer withdrawals';
export const CLASSIFY_WITHDRAWAL_ACTION = 'return_case.consumer_withdrawal.classify';

export interface ReimbursementDeadlinesDeps extends WithdrawalClassifierDeps, Pick<LateDifferenceDeps, 'orderAmountDue' | 'payments'> {
  readonly emFactory: () => EntityManager;
  readonly commandBus: Pick<CommandBus, 'run'>;
  readonly graph: Pick<ReturnStatusGraphService, 'loadGraph'>;
  readonly orderContext: Pick<OrderReturnContextPort, 'getReturnContext'>;
  readonly log: CaseSweepLog;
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

  /** Asked outside every scope: is there such a return, or one whose money may have come? */
  async hasWork(): Promise<boolean> {
    return anyRowExists(this.deps.emFactory(), [this.#rows(), this.#unpaid(), this.#late()]);
  }

  /**
   * Issue #3887 — the withdrawals settled with nothing paid out (#3757) a late payment left a
   * difference owed on: judged again every hour, so a case leaves the list and the bell once the
   * return of the difference is recorded on the order. A payment that leaves one is judged when
   * `payments` announces it ({@link judgeOrder}).
   */
  #late(): WorkRows {
    return {
      from: `from "return_cases" c where c."consumer_withdrawal" and c."resolution_type" is not null and c."difference_owed" is not null`,
      params: [],
    };
  }

  /**
   * Issue #3887 — a payment of the order was received: its withdrawals settled with nothing paid out
   * are judged for a difference it left owed. Asked inside a system scope; answers how many changed.
   */
  async judgeOrder(orderId: string): Promise<number> {
    const em = this.deps.emFactory();
    const cases = await em.find(ReturnCase, { orderId, consumerWithdrawal: true, resolutionType: { $ne: null } }, { fields: ['id'] });
    if (cases.length === 0) return 0;
    const lowered = await em.find(
      Refund,
      { returnCaseId: { $in: cases.map((c) => c.id) }, amountDueLowered: { $ne: null } },
      { fields: ['returnCaseId'] },
    );
    let changed = 0;
    for (const id of new Set(lowered.map((r) => r.returnCaseId))) if (await this.#judgeLate(id)) changed += 1;
    return changed;
  }

  /** The open withdrawals from orders the shop had received nothing for. */
  #unpaid(): WorkRows {
    return {
      from:
        `from "return_cases" c where c."nothing_owed" and c."resolution_type" is null` +
        ` and c."settlement_decided_at" is null and ${OPEN_CASE}`,
      params: [],
    };
  }

  #rows(): WorkRows {
    return {
      from:
        `from "return_cases" c where c."kind" = 'return' and c."order_id" is not null and ${OPEN_CASE}` +
        ` and (c."consumer_withdrawal" is null or (c."consumer_withdrawal" and c."reimbursement_due_at" is null))`,
      params: [],
    };
  }

  async run(now: Date): Promise<number> {
    const graph = await this.deps.graph.loadGraph();
    const closed = new Set(graph.terminalCodes());
    const counted = await forEachCase(this.deps, this.#rows(), (id) => this.#count(id, closed, now));
    const paid = await forEachCase(this.deps, this.#unpaid(), (id) =>
      this.deps.emFactory().transactional(async (em) => {
        const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        return rc !== null && rc.nothingOwed && !(await judgeOwed(em, rc, this.deps.orderContext));
      }),
    );
    const late = await forEachCase(this.deps, this.#late(), (id) => this.#judgeLate(id));
    return counted + paid + late;
  }

  /** Judges a settled withdrawal's difference again under its lock, and answers whether anything changed. */
  async #judgeLate(id: string): Promise<boolean> {
    return this.deps.emFactory().transactional(async (em) => {
      const rc = await em.findOne(ReturnCase, { id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!rc) return false;
      const late = await lateDifferenceOf(em, rc, this.deps);
      const owed = late ? late.owed.toFixed(2) : null;
      const before = [rc.differenceOwed ?? null, rc.differenceDueAt?.getTime() ?? null, rc.nothingOwed] as const;
      // command-coverage-ignore: read from the order's payments and its recorded returns, each audited by its own Command
      if (late && (before[0] === null || before[1] !== late.dueAt.getTime())) {
        // Another deadline: the bell may announce it anew.
        rc.reimbursementNotifiedState = null;
        rc.differenceDueAt = late.dueAt;
      }
      rc.differenceOwed = owed;
      // The money came: what is owed is no longer judged by an order nothing was received for.
      rc.nothingOwed = await nothingIsOwedFor(em, rc, this.deps.orderContext);
      const changed = before[0] !== rc.differenceOwed || before[1] !== (rc.differenceDueAt?.getTime() ?? null) || before[2] !== rc.nothingOwed;
      if (changed) await em.flush();
      return changed;
    });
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
        const ctx = await this.deps.orderContext.getReturnContext(rc.orderId!);
        if (before.consumerWithdrawal === null) {
          rc.consumerWithdrawal = ctx !== null && isConsumerWithdrawal(rc.kind, await withdrawalBasisOf(this.deps, ctx), rc.submittedAt);
        }
        if (rc.consumerWithdrawal) {
          rc.nothingOwed = await nothingIsOwed(em, rc.orderId!, ctx);
          rc.withdrawalReceivedAt ??= rc.submittedAt;
          rc.reimbursementDueAt = reimbursementDueAt(rc.withdrawalReceivedAt, await this.deps.resolveTimeZone(rc.salesChannelId));
          rc.reimbursementNotifiedState = await reimbursementAlertOf(em, rc, closed, now);
        }
        await em.flush();
        return { result: true, before, after: { consumerWithdrawal: rc.consumerWithdrawal ?? false } };
      },
    });
  }
}
