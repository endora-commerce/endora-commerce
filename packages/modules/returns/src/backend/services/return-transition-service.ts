import { randomUUID } from 'crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape } from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnWithdrawalStatement } from '../entities/return-withdrawal-statement.entity.js';
import {
  RETURN_STATUS_AUTHORIZED,
  RETURN_STATUS_RECEIVED,
  RETURN_STATUS_CANCELLED,
  RETURN_STATUS_REJECTED,
  RETURN_STATUS_RESOLVED,
  type ReturnStatusGraph,
} from '../domain/return-status-graph.js';
import { nothingComesBack } from '../domain/reimbursement-deadline.js';
import { hasUnfinishedSettlement, settlementUnfinished } from '../domain/settlement-decision.js';
import { settlesWithoutReceipt } from '../domain/settlement-source.js';
import { customerOutsideOrganization } from './return-case-scope.js';
import type { ReturnStatusGraphService } from './return-status-graph-service.js';
import type { RmaNumberGenerator } from './rma-number-generator.js';
import type { ReturnEmailResult } from './return-email-notifier.js';
import type { ReturnsNotificationJob } from './notifications/dispatch.js';
import {
  emitReturnStatusAfter,
  returnStatusBeforeEventNames,
  ReturnTransitionVetoError,
  type ReturnStatusActor,
  type ReturnStatusEvent,
} from '../events/return-status-events.js';

type TransitionGuard = (e: ReturnStatusEvent) => void | Promise<void>;
interface GuardEntry {
  match: { from?: string; to?: string };
  guard: TransitionGuard;
}

/** Side-effects applied within the transition, before the after-events fire. */
export type ReturnTransitionSideEffects = (e: {
  returnCase: ReturnCase;
  from: string;
  to: string;
  em: EntityManager;
}) => Promise<void>;

/**
 * Best-effort customer notifications on authorize/reject (FR-017).
 *
 * Each answers whether the message went out and, when it did not, why (issue
 * #78). `Promise<void>` said nothing, and the transition is the caller that could
 * not tell a delivered notification from a deactivated template.
 */
export interface ReturnNotifier {
  authorized(rc: ReturnCase): Promise<ReturnEmailResult>;
  rejected(rc: ReturnCase): Promise<ReturnEmailResult>;
}

/**
 * What entering a status does beyond moving the case
 * (`specs/180-off-platform-complaints/` research R-7.3, repairing F3).
 *
 * Entering `authorized` assigns the RMA number, stamps `authorizedAt` and the
 * authorizing administrator, and sends the *authorized* e-mail; entering
 * `rejected` sends the *rejected* e-mail. These used to be
 * `ReturnAuthorizationService`'s, so the generic and the bulk transition moved a
 * case into `authorized` with no RMA, no time and no e-mail. They belong to the
 * status now, so every path into it has them.
 */
export interface ReturnStatusEntryEffects {
  rmaGenerator?: RmaNumberGenerator;
  notifier?: ReturnNotifier;
  /**
   * `specs/180-off-platform-complaints/` FR-A31 — hand `status_entered` to the
   * notification queue after the write. Never throws.
   */
  enqueueNotification?: (job: ReturnsNotificationJob) => Promise<void>;
}

/** What {@link ReturnTransitionService.apply} accepts beyond the case, the target and the actor. */
export interface ReturnTransitionOptions {
  reason?: string | null;
  mutate?: (rc: ReturnCase, em: EntityManager) => void | Promise<void>;
  sideEffects?: ReturnTransitionSideEffects;
  /**
   * `specs/180-off-platform-complaints/` research R-19 (D-5): a case without a
   * platform order settled outside the platform enters `resolved` from any open
   * status after authorization — the shipped graph has no `authorized → resolved`
   * edge, and adding one would let any case be resolved by a plain transition. Only
   * `ReturnSettlementService`'s outside settlement passes it, and only for
   * `resolved`; the before-guards, the events, the audit and the status effects
   * still run.
   */
  viaOutsideSettlement?: boolean;
  /**
   * Issue #2903 — this is the transition of the settlement itself. Any other is
   * refused while the case's settlement is started and not finished. Issue #3824 —
   * it also takes a withdrawal no goods are expected for from `authorized` to
   * `resolved`, which no plain transition does.
   */
  finishesSettlement?: boolean;
}

/**
 * A transition judged and announced, not yet written
 * ({@link ReturnTransitionService.prepare}): `command` is the write, and
 * `afterCommit` what follows it once committed — the `.after` events and the
 * entered status's e-mail. A caller that writes more in the same unit of work
 * (the settlement) runs `command` as a child of its own Command.
 */
export type PreparedReturnTransition =
  | { readonly kind: 'unchanged'; readonly returnCase: ReturnCase }
  | {
      readonly kind: 'transition';
      readonly command: Command<ReturnCase>;
      readonly afterCommit: (rc: ReturnCase) => Promise<void>;
    };

/**
 * ReturnTransitionService — feature 046 (US3).
 *
 * Applies a status transition against the configurable graph and emits the four
 * templated business events. The `.before` events run through a veto-capable
 * guard registry; the `.after` events fire on the EventBus once the write has
 * committed. Mirrors `OrderTransitionService`.
 *
 * The write is the Command `return.status_changed` (issue #2474, Constitution
 * XIII): the case's new status, what entering it does, the caller's `mutate` and
 * `sideEffects`, and the one audit entry commit together, and the Command Bus
 * names the actor from the request — an administrator, or the customer
 * withdrawing their own case (`specs/conventions/audit-state.md` §7).
 */
export class ReturnTransitionService {
  private readonly guards: GuardEntry[] = [];

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly events: EventBus,
    private readonly graphService: ReturnStatusGraphService,
    private readonly commandBus: Pick<CommandBus, 'run'>,
    private readonly entryEffects: ReturnStatusEntryEffects = {},
  ) {}

  onReturnTransitionGuard(match: { from?: string; to?: string }, guard: TransitionGuard): () => void {
    const entry: GuardEntry = { match, guard };
    this.guards.push(entry);
    return () => {
      const idx = this.guards.indexOf(entry);
      if (idx >= 0) this.guards.splice(idx, 1);
    };
  }

  /**
   * Transition `returnCaseId` to status code `to`. Throws 404 if the case is
   * missing, 422 for an unknown target, 409 if the transition is not permitted
   * by the graph or a guard vetoes it. `mutate` runs after the graph check and
   * before the status flush (e.g. assign RMA number, set rejection reason).
   */
  async apply(
    returnCaseId: string,
    to: string,
    actor: ReturnStatusActor,
    opts?: ReturnTransitionOptions,
  ): Promise<ReturnCase> {
    const prepared = await this.prepare(returnCaseId, to, actor, opts);
    if (prepared.kind === 'unchanged') return prepared.returnCase;
    const rc = await this.commandBus.run(prepared.command);
    await prepared.afterCommit(rc);
    return rc;
  }

  /**
   * Issue #905 — whether {@link apply} would take the case to `to` now, judged by the same rule:
   * no settlement under way and an edge in the status graph. A case already in `to` is not: there
   * is nothing left to do. The before-guards are not asked — none is registered by the platform,
   * and asking one is the announcement of a transition, not a question about it.
   */
  async permits(rc: ReturnCase, to: string): Promise<boolean> {
    if (rc.statusCode === to) return false;
    return refusalOf(rc, to, await this.graphService.loadGraph()) === null;
  }

  /**
   * Judge the transition and announce it — the graph check, the before-guards and
   * the `.before` events, as {@link apply} does first — and hand back the write as
   * a Command that has not run. A case already in `to` is `unchanged`: there is
   * nothing to write and nothing is recorded.
   */
  async prepare(
    returnCaseId: string,
    to: string,
    actor: ReturnStatusActor,
    opts?: ReturnTransitionOptions,
  ): Promise<PreparedReturnTransition> {
    const em = this.emFactory();
    if (!isUuidShape(returnCaseId)) throw caseNotFound();
    const rc = await em.findOne(ReturnCase, { id: returnCaseId });
    if (!rc) throw caseNotFound();

    const from = rc.statusCode;
    if (from === to) return { kind: 'unchanged', returnCase: rc };

    const graph = await this.graphService.loadGraph();
    const refusal = refusalOf(rc, to, graph, opts);
    if (refusal) throw refusal;

    const reason = opts?.reason ?? null;
    const event: ReturnStatusEvent = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      returnCaseId: rc.id,
      orderId: rc.orderId ?? null,
      organizationId: rc.organizationId ?? null,
      salesChannelId: rc.salesChannelId,
      from,
      to,
      actor,
      reason,
    };

    await this.runBeforeGuards(event);
    for (const name of returnStatusBeforeEventNames(from, to)) {
      this.events.emit(name, event);
    }

    const command: Command<ReturnCase> = {
      action: 'return.status_changed',
      objectType: 'return_case',
      objectId: rc.id,
      run: async ({ em: tx }) => {
        // Read again on the Command's transaction: the case this writes is the one
        // the transaction holds, still in the status the transition was judged from.
        // Locked, so a settlement deciding the case at the same moment is seen.
        const target = await tx.findOne(ReturnCase, { id: rc.id }, { lockMode: LockMode.PESSIMISTIC_WRITE });
        if (!target) throw caseNotFound();
        if (opts?.finishesSettlement !== true && hasUnfinishedSettlement(target)) throw settlementUnfinished(target);
        if (target.statusCode !== from) throw cannotTransition(target.statusCode, to);
        // Issue #3824 — judged again on the locked case: *Goods are coming back* may have closed the way meanwhile.
        const refusedNow = refusalOf(target, to, graph, opts);
        if (refusedNow) throw refusedNow;
        if (opts?.mutate) await opts.mutate(target, tx);
        await this.enter(target, to, actor, tx, reason);
        target.statusCode = to;
        // `specs/181-guest-complaints/` research R-9 (owner ruling 3): a case *closes* when
        // it enters a terminal status, recorded in this flush. A terminal status has no exit,
        // so this is written once; the guest link's expiry and data retention count from it.
        if (graph.isTerminal(to)) target.closedAt = new Date();
        await tx.flush();
        if (opts?.sideEffects) await opts.sideEffects({ returnCase: target, from, to, em: tx });
        return {
          result: target,
          before: { statusCode: from },
          // That there was a reason, never its text (#470, D-288): free text is the
          // Organization's, and the audit log is read without its reach.
          after: { statusCode: to, hasReason: Boolean(reason), ...(actor.kind === 'customer' ? customerOutsideOrganization() : {}) },
        };
      },
    };

    return { kind: 'transition', command, afterCommit: (target) => this.afterCommit(target, event, graph, actor) };
  }

  /**
   * What follows a committed transition: the `.after` events, then the dedicated
   * e-mail of the entered status (FR-A32: the only e-mail of this transition).
   * Never undoes the write.
   */
  private async afterCommit(
    rc: ReturnCase,
    event: ReturnStatusEvent,
    graph: ReturnStatusGraph,
    actor: ReturnStatusActor,
  ): Promise<void> {
    emitReturnStatusAfter(this.events, event);

    const to = event.to;
    if (to === RETURN_STATUS_AUTHORIZED) {
      await this.notifySafely(rc, 'return_authorized', () => this.entryEffects.notifier?.authorized(rc));
    } else if (to === RETURN_STATUS_REJECTED) {
      await this.notifySafely(rc, 'return_rejected', () => this.entryEffects.notifier?.rejected(rc));
    } else if (to === RETURN_STATUS_CANCELLED && (await this.hasStatement(rc))) {
      // Issue #905 — a cancelled withdrawal has its own e-mail, whoever cancelled it.
      await this.entryEffects.enqueueNotification?.({
        kind: 'withdrawal_cancelled',
        returnCaseId: rc.id,
        by: actor.kind === 'customer' ? 'customer' : 'shop',
      });
    } else if (actor.source === 'settlement') {
      // Issue #3284 — how the case was settled, instead of the status it entered.
      await this.entryEffects.enqueueNotification?.({ kind: 'case_settled', returnCaseId: rc.id });
    } else if (to === RETURN_STATUS_RECEIVED && nothingComesBack(rc)) {
      // Issue #905 — nothing ever left the shop, so the consumer is not told that it arrived.
    } else if (graph.get(to)?.notifyCustomerOnEntry && actor.kind !== 'customer') {
      // FR-A31 — the status e-mail, for an entry an operator or the platform made;
      // never for the customer's own transition (D-13). Filing creates a case in the
      // initial status without coming through here, so it never sends this (D-2).
      await this.entryEffects.enqueueNotification?.({
        kind: 'status_entered',
        returnCaseId: rc.id,
        statusCode: to,
        eventId: event.eventId,
      });
    }
  }

  /** Whether the case was filed with a withdrawal statement (issue #905). */
  private async hasStatement(rc: ReturnCase): Promise<boolean> {
    if (rc.consumerWithdrawal !== true) return false;
    return (await this.emFactory().count(ReturnWithdrawalStatement, { returnCaseId: rc.id })) > 0;
  }

  /**
   * The mutation of entering `to`, in the same flush as the status
   * (research R-7.3). The authorizer is the acting administrator — `null` for a
   * customer or the system, which no graph lets authorize today.
   */
  private async enter(
    rc: ReturnCase,
    to: string,
    actor: ReturnStatusActor,
    em: EntityManager,
    reason: string | null,
  ): Promise<void> {
    // Issue #905 — the goods came back; the trader may no longer withhold a withdrawal's refund for them.
    // Of goods that never left, the status is only the way to the settlement: nothing was received.
    if (to === RETURN_STATUS_RECEIVED && !nothingComesBack(rc)) rc.goodsReceivedAt ??= new Date();
    if (to === RETURN_STATUS_AUTHORIZED) {
      if (!rc.rmaNumber && this.entryEffects.rmaGenerator) {
        rc.rmaNumber = await this.entryEffects.rmaGenerator.generate(em, rc.salesChannelId);
      }
      rc.authorizedAt = new Date();
      rc.authorizedByAdminUserId = actor.kind === 'admin' ? (actor.adminUserId ?? null) : null;
    } else if (to === RETURN_STATUS_REJECTED && reason && !rc.rejectionReason) {
      // The generic transition's reason is the rejection's: the e-mail names it.
      rc.rejectionReason = reason;
    }
  }

  /**
   * The outer net for a notification that must not undo the transition it
   * announces.
   *
   * The notifier itself names every non-sent path in its result and writes it to
   * the log (issue #78), so what reaches here is the residue: a throw the
   * notifier deliberately let travel. That includes a `ModuleDisabledError`,
   * which this `catch` still absorbs — re-throwing it would answer 503 to a
   * transition that has already committed. What it no longer does is absorb it
   * in silence.
   */
  private async notifySafely(
    rc: ReturnCase,
    kind: string,
    fn: () => Promise<ReturnEmailResult> | undefined,
  ): Promise<void> {
    try {
      await fn();
    } catch (error) {
      // Notifications are best-effort; never block the workflow transition.
      console.warn('[returns] the return e-mail was not sent', {
        returnCaseId: rc.id,
        kind,
        reason: 'failed',
        error: error instanceof Error ? error.message : error,
      });
    }
  }

  private async runBeforeGuards(event: ReturnStatusEvent): Promise<void> {
    for (const entry of this.guards) {
      if (entry.match.from !== undefined && entry.match.from !== event.from) continue;
      if (entry.match.to !== undefined && entry.match.to !== event.to) continue;
      try {
        await entry.guard(event);
      } catch (err) {
        if (err instanceof ReturnTransitionVetoError) {
          throw new HttpError(409, ERROR_CODES.INVALID_TRANSITION, err.message);
        }
        throw err;
      }
    }
  }
}

/** Why `rc` cannot go to `to`, or `null` when it can — the judgement {@link ReturnTransitionService.prepare} and `permits` share. */
function refusalOf(rc: ReturnCase, to: string, graph: ReturnStatusGraph, opts?: ReturnTransitionOptions): HttpError | null {
  // Issue #2903 — its money may have moved, so the case can only be finished.
  if (opts?.finishesSettlement !== true && hasUnfinishedSettlement(rc)) return settlementUnfinished(rc);
  if (!graph.has(to)) return new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `Unknown return status "${to}".`);
  const from = rc.statusCode;
  const outside = opts?.viaOutsideSettlement === true && to === RETURN_STATUS_RESOLVED && !graph.isTerminal(from);
  // Issue #3824 — nothing is to be received, so the settlement does not pass through `received`.
  const withoutReceipt = opts?.finishesSettlement === true && to === RETURN_STATUS_RESOLVED && settlesWithoutReceipt(rc, graph);
  return !outside && !withoutReceipt && !graph.canTransition(from, to) ? cannotTransition(from, to) : null;
}

function caseNotFound(): HttpError {
  return new HttpError(404, ERROR_CODES.NOT_FOUND, 'Return case not found.');
}

function cannotTransition(from: string, to: string): HttpError {
  return new HttpError(409, ERROR_CODES.INVALID_TRANSITION, `Cannot transition from "${from}" to "${to}".`);
}
