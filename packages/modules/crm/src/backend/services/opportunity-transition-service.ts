import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  type OpportunityStageTransitionCause,
  type OpportunityStatusActor,
  type OrderStatusActor,
  type PropagationOutcome,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { getTenantContext } from '@endora-commerce/platform/tenancy';
import { CrmOpportunity } from '../entities/crm-opportunity.entity.js';
import { CrmOpportunityStatus } from '../entities/crm-opportunity-status.entity.js';
import { CrmOpportunityStatusHistory } from '../entities/crm-opportunity-status-history.entity.js';
import { CrmStatusPropagation } from '../entities/crm-status-propagation.entity.js';
import {
  buildOpportunityStatusEvent,
  emitOpportunityStatusAfter,
  emitOpportunityStatusBefore,
  type OpportunityEventSink,
} from '../events/opportunity-status-events.js';
import { effectiveOpportunityValue } from '../domain/effective-value.js';
import { withCallerOptions, type CallerOptions } from '../commands/caller-options.js';
import { loadOpportunity } from './opportunity-access.js';
import type { QuoteLedGuard } from './quote-led-guard.js';
import { isQuoteLedSystem, type QuoteLedSystem } from './quote-led-system.js';
import { QuoteTriggerAlreadySettled, writeQuoteTriggerOutcome } from './quote-trigger-outcomes.js';
import { recordValueChange } from './opportunity-audit-state.js';
import type { OpportunityTransitionGuardRegistry } from './opportunity-transition-guard-registry.js';
import type { OrderStatusPropagationService } from './order-status-propagation-service.js';
import type { WorkflowReadService } from './workflow-read-service.js';

export interface OpportunityTransitionServiceDeps {
  /**
   * `specs/209-quote-led-crm/` research R-10 — a quote's progress sets its Opportunity's closing
   * stages: any other move into or out of one is refused while the mode is on.
   */
  quoteLed?: Pick<QuoteLedGuard, 'refuseForQuote'>;
  emFactory: () => EntityManager;
  commandBus: CommandBus;
  /**
   * The event bus: `emit`, and `run` — the scope in which emitted events are
   * held back and then dispatched one after another, each to all of its
   * subscribers before the next.
   */
  events: OpportunityEventSink & { run<T>(fn: () => Promise<T>): Promise<T> };
  workflowRead: WorkflowReadService;
  guards: OpportunityTransitionGuardRegistry;
  propagation: OrderStatusPropagationService;
}

export interface OpportunityTransitionRequest {
  reason?: string | null | undefined;
  /** Why the Opportunity is moving. `manual` unless a subscriber says otherwise. */
  cause?: OpportunityStageTransitionCause | undefined;
  /** The Order whose status caused the move, when `cause` is `order_status`. */
  causeOrderId?: string | undefined;
  /**
   * `specs/209-quote-led-crm/` — set exactly when `cause` is `quote_trigger`. `reason` is then
   * what the events may carry; `storedReason` is what the history row keeps (SEC-1 = A: a
   * customer's rejection text stays in CRM).
   */
  quoteTrigger?: QuoteTriggerMove | undefined;
  /** Defaults to the ambient actor: the acting administrator, or the system. */
  actor?: OpportunityStatusActor | undefined;
  /** `opportunityCommandPort`'s `source` and `extensions` for the Command; absent on the route. */
  caller?: CallerOptions | undefined;
}

/** What a quote trigger's move writes beside the status (research R-06). */
export interface QuoteTriggerMove {
  quoteRequestId: string;
  trigger: string;
  storedReason: string | null;
  /** `storedReason` is the trigger's own sentence, which the history words in its reader's language. */
  storedReasonIsSentence?: boolean | undefined;
  reasonKind: 'customer_rejection' | 'operator_cancellation' | 'trigger';
}

export interface AppliedOpportunityTransition {
  opportunityId: string;
  from: string;
  to: string;
  /** `false` when the Opportunity was already at `to` — nothing was written or announced. */
  changed: boolean;
  /** One outcome per linked Order that was asked to follow. */
  propagation: PropagationOutcome[];
}

/**
 * How often a transition is evaluated again when the Opportunity moved between
 * the read and the locked write. Once: a second concurrent mover in the same
 * instant is refused rather than chased.
 */
const MAX_REEVALUATIONS = 1;

export function ambientActor(): OpportunityStatusActor {
  const actor = getTenantContext()?.actor;
  return actor?.kind === 'admin' && actor.id ? { kind: 'admin', adminUserId: actor.id } : { kind: 'system' };
}


/**
 * The refusal of an Order-caused move of a closed Opportunity. `details.closed`
 * is what lets the reverse direction tell it from a missing edge: it is not a
 * skipped change to record, it is nothing to do.
 */
export function closedToOrderCausedMove(from: string, to: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CRM_INVALID_TRANSITION,
    `A closed opportunity is not moved from "${from}" to "${to}" by an order.`,
    { from, to, closed: true },
  );
}

/** A closed Opportunity is not moved by a quote's progress either (FR-046): `ignored_closed`. */
export function closedToQuoteTriggerMove(from: string, to: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CRM_INVALID_TRANSITION,
    `A closed opportunity is not moved from "${from}" to "${to}" by a quote.`,
    { from, to, closed: true },
  );
}

/** Whether `error` is {@link closedToOrderCausedMove}'s or {@link closedToQuoteTriggerMove}'s refusal. */
export function isClosedToOrderCausedMove(error: unknown): boolean {
  return (
    error instanceof HttpError &&
    error.code === ERROR_CODES.CRM_INVALID_TRANSITION &&
    (error.details as { closed?: unknown } | undefined)?.closed === true
  );
}

/**
 * Moves an Opportunity along its workflow
 * (`specs/143-crm-sales-opportunities/research.md` R-3).
 *
 * Five steps, in this order, and **every refusal happens before anything is
 * written**:
 *
 * 1. load the Opportunity through the tenant-scoped EntityManager — absent or
 *    out of scope is the same 404; already at the target answers unchanged;
 * 2. consult the workflow — an unknown status is 422, a missing edge is 409
 *    `CRM_INVALID_TRANSITION`;
 * 3. run the registered guards — a veto is 409 `CRM_TRANSITION_VETOED` carrying
 *    the guard's sentence — then announce the two passive `.before` events;
 * 4. one Command: lock the row, re-check the status that was read, write the
 *    new status with `closedAt` / `closedKind`, append the history row, bump
 *    the version, and plan what the linked Orders are owed;
 * 5. after the commit: ask the Orders, then announce.
 *
 * **Order matters at step 5.** The after-events are emitted once the Orders
 * have been asked, so a subscriber that reads a linked Order sees its new
 * status — and they are emitted from a `finally`, so a failure while asking
 * does not suppress the announcement of a transition that did commit.
 *
 * **And they are delivered in the order they are announced.** They are emitted
 * inside one bus scope, which dispatches them one after another, each to every
 * subscriber before the next. Emitted bare, each event would start a chain of
 * its own, and a subscriber of two of them would see them in whatever order
 * the *other* subscribers of each happened to finish — which stopped being
 * hypothetical the day the webhook bridge subscribed to the coarse event. The
 * transition therefore answers once its after-subscribers have run, as a
 * Command's own event already makes it.
 *
 * A transition caused by an Order's own status (`cause: 'order_status'`) asks
 * no Order to follow: a change that came from an Order never pushes others.
 */
export class OpportunityTransitionService {
  constructor(private readonly deps: OpportunityTransitionServiceDeps) {}

  async apply(
    opportunityId: string,
    to: string,
    request: OpportunityTransitionRequest = {},
    /**
     * CRM's capability (research R-10): a quote trigger's or an order status's move carries it
     * and is never refused by quote-led mode; without it every move is an operator's.
     */
    system?: QuoteLedSystem,
  ): Promise<AppliedOpportunityTransition> {
    const actor = request.actor ?? ambientActor();
    const cause = request.cause ?? 'manual';
    if (cause === 'quote_trigger' && !isQuoteLedSystem(system)) {
      throw new Error('A quote_trigger transition is CRM’s own: it carries the quoteLedSystem capability.');
    }
    const reason = request.reason?.trim() ? request.reason.trim() : null;
    const quoteTrigger = cause === 'quote_trigger' ? request.quoteTrigger : undefined;
    if (cause === 'quote_trigger' && !quoteTrigger) {
      throw new Error('A quote_trigger transition names its quote and trigger.');
    }
    // What the history row keeps: for a quote trigger, the text the events may not carry.
    const storedReason = quoteTrigger ? (quoteTrigger.storedReason?.trim() || null) : reason;

    for (let evaluation = 0; ; evaluation += 1) {
      // --- 1. the Opportunity, as the caller may see it -----------------------
      const opportunity = await loadOpportunity(this.deps.emFactory(), opportunityId);
      const from = opportunity.statusCode;
      if (from === to) {
        return { opportunityId: opportunity.id, from, to, changed: false, propagation: [] };
      }

      // --- 2. the workflow ----------------------------------------------------
      const graph = await this.deps.workflowRead.loadGraph();
      const toKind = graph.kindOf(to);
      if (toKind === undefined) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, `Unknown opportunity status "${to}".`);
      }
      // A closed Opportunity is never reopened on an Order's behalf — asked on
      // every evaluation, so it also holds for one that was closed between the
      // caller's own look and the lock below (which sends the request back here).
      if (cause === 'order_status' && (graph.kindOf(from) ?? 'open') !== 'open') {
        throw closedToOrderCausedMove(from, to);
      }
      if (cause === 'quote_trigger' && ((graph.kindOf(from) ?? 'open') !== 'open' || opportunity.closedAt)) {
        throw closedToQuoteTriggerMove(from, to);
      }
      if (!graph.canTransition(from, to)) {
        throw new HttpError(
          409,
          ERROR_CODES.CRM_INVALID_TRANSITION,
          `Cannot move an opportunity from "${from}" to "${to}".`,
          { from, to },
        );
      }

      const operatorMove = !isQuoteLedSystem(system) || (cause !== 'quote_trigger' && cause !== 'order_status');
      const closingMove = (graph.kindOf(from) ?? 'open') !== 'open' || toKind !== 'open';
      if (operatorMove && closingMove) {
        await this.deps.quoteLed?.refuseForQuote(this.deps.emFactory(), opportunity.id, 'closing_stage');
      }

      const event = buildOpportunityStatusEvent({
        opportunityId: opportunity.id,
        organizationId: opportunity.organizationId,
        salesChannelId: opportunity.salesChannelId ?? null,
        from,
        to,
        // A status an Opportunity is in but the workflow no longer holds cannot
        // be created through the configuration endpoints; `open` is the reading
        // that closes nothing.
        fromKind: graph.kindOf(from) ?? 'open',
        toKind,
        actor,
        cause,
        causeOrderId: request.causeOrderId,
        causeQuoteRequestId: quoteTrigger?.quoteRequestId,
        causeTrigger: quoteTrigger?.trigger,
        reason,
      });

      // --- 3. guards may refuse; the before-events may only observe -----------
      await this.deps.guards.run(event);
      emitOpportunityStatusBefore(this.deps.events, event);

      // --- 4. the write --------------------------------------------------------
      const applied = await this.deps.commandBus.run(withCallerOptions({
        action: 'crm.opportunity.transition',
        objectType: 'crm_opportunity',
        objectId: opportunity.id,
        run: async ({ em }) => {
          const locked = await loadOpportunity(em, opportunity.id, {
            lockMode: LockMode.PESSIMISTIC_WRITE,
          });
          // Somebody moved the Opportunity between the read above and this
          // lock. Nothing is written; the caller is evaluated again from the top.
          if (locked.statusCode !== from) return { result: null, skipAudit: true };
          // The target, as it is now, held until this commits: a configuration
          // write that deletes the status or changes what it means takes the
          // row for itself first, so it either waits for this and finds the
          // status in use, or has finished — and then the workflow read above
          // is stale and the caller is evaluated again (research N-R12).
          const target = await em.findOne(
            CrmOpportunityStatus,
            { code: to },
            { lockMode: LockMode.PESSIMISTIC_READ },
          );
          if (!target || target.kind !== toKind) return { result: null, skipAudit: true };
          // Under the lock, by the row's own account of itself.
          if (cause === 'order_status' && (locked.closedKind || locked.closedAt)) {
            throw closedToOrderCausedMove(from, to);
          }
          // Asked again under the lock: a pairing or the mode that appeared meanwhile.
          if (operatorMove && closingMove) await this.deps.quoteLed?.refuseForQuote(em, locked.id, 'closing_stage');
          if (quoteTrigger) {
            if (locked.closedKind || locked.closedAt) throw closedToQuoteTriggerMove(from, to);
            // Settled with the move or not at all: a trigger handled meanwhile moves nothing.
            const settled = await writeQuoteTriggerOutcome(em, {
              opportunityId: locked.id,
              quoteRequestId: quoteTrigger.quoteRequestId,
              triggerCode: quoteTrigger.trigger,
              outcome: 'applied',
              targetStatusCode: to,
            });
            if (!settled) throw new QuoteTriggerAlreadySettled(quoteTrigger.trigger);
          }

          locked.statusCode = to;
          locked.closedAt = toKind === 'open' ? null : new Date();
          locked.closedKind = toKind === 'open' ? null : toKind;
          locked.version += 1;
          const history = em.create(CrmOpportunityStatusHistory, {
            opportunityId: locked.id,
            fromStatusCode: from,
            toStatusCode: to,
            actorAdminUserId: actor.kind === 'admin' ? (actor.adminUserId ?? null) : null,
            cause,
            causeOrderId: request.causeOrderId ?? null,
            causeQuoteRequestId: quoteTrigger?.quoteRequestId ?? null,
            causeTrigger: quoteTrigger?.trigger ?? null,
            reason: storedReason,
          });
          // What the linked Orders are owed, written `pending` here so it
          // commits with the status change or not at all. A change that came
          // from an Order pushes no Order.
          const targets =
            cause === 'order_status'
              ? []
              : await this.deps.propagation.forwardTargets(em, {
                  opportunityId: locked.id,
                  opportunityStatusCode: to,
                });
          const pending = targets.map(
            (target) =>
              em.create(CrmStatusPropagation, {
                opportunityId: locked.id,
                orderId: target.orderId,
                direction: 'opportunity_to_order',
                opportunityStatusCode: to,
                orderStatusCode: target.orderStatusCode,
                outcome: 'pending',
                statusHistoryId: history.id,
              }).id,
          );
          const reasonKeys = storedReason
            ? recordValueChange(em, locked.id, { before: null, after: { reason: storedReason } })
            : {};
          return {
            result: {
              number: locked.number,
              value: effectiveOpportunityValue(locked),
              currency: locked.currency,
              pending,
            },
            before: { status: from },
            // The Order that caused the move is named in the audit entry too:
            // the Opportunity's change history is read from the audit trail.
            // The reason is free text, so it goes to the Opportunity's own
            // store and the entry names it (#470).
            after: {
              status: to,
              cause,
              ...(request.causeOrderId ? { causeOrderId: request.causeOrderId } : {}),
              ...(quoteTrigger
                ? { causeQuoteRequestId: quoteTrigger.quoteRequestId, causeTrigger: quoteTrigger.trigger }
                : {}),
              // The stored reason is the trigger's sentence, not somebody's words: the history
              // says it in the reader's language and keeps the stored one as the fallback.
              ...(quoteTrigger?.storedReasonIsSentence && storedReason ? { reasonIsTriggerSentence: true } : {}),
              ...reasonKeys,
            },
          };
        },
      }, request.caller ?? {}));

      if (applied === null) {
        if (evaluation < MAX_REEVALUATIONS) continue;
        throw new HttpError(
          409,
          ERROR_CODES.CRM_TRANSITION_CONFLICT,
          'The opportunity changed status while this transition was being applied. Retry.',
        );
      }

      // --- 5. after the commit: ask the Orders, then announce ------------------
      let propagation: PropagationOutcome[] = [];
      try {
        const orderActor: OrderStatusActor =
          actor.kind === 'admin' && actor.adminUserId
            ? { kind: 'admin', adminUserId: actor.adminUserId }
            : { kind: 'system' };
        propagation = await this.deps.propagation.resolve(opportunity.id, applied.pending, {
          actor: orderActor,
          reason,
        });
      } finally {
        // What the Opportunity is worth is read now, after the commit and after
        // the Orders were asked — not taken from the row the Command held: a
        // linked Order's status may have changed the figure on either side of
        // the write, and `crm.opportunity.closed.v1` is a public payload
        // (research N-S2). A read that fails leaves the figure the Command saw.
        const committed = await this.deps
          .emFactory()
          .findOne(CrmOpportunity, { id: opportunity.id })
          .catch(() => null);
        const announced = committed ? { ...applied, value: effectiveOpportunityValue(committed) } : applied;
        await this.deps.events.run(async () => {
          emitOpportunityStatusAfter(this.deps.events, event, announced, quoteTrigger?.reasonKind);
        });
      }

      return { opportunityId: opportunity.id, from, to, changed: true, propagation };
    }
  }
}
