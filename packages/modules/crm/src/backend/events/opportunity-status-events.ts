import { randomUUID } from 'crypto';
import {
  CRM_EVENTS,
  legacyStatusKind,
  legacyTransitionCause,
  opportunityStatusEventName,
  type OpportunityClosedEvent,
  type OpportunityClosedEventV2,
  type OpportunityStatusActor,
  type OpportunityStatusChangedEvent,
  type OpportunityStatusChangedEventV2,
  type OpportunityStageKind,
  type OpportunityStageTransitionCause,
  type OpportunityStatusEvent,
} from '@endora-commerce/contracts';

/**
 * The events an Opportunity status change announces
 * (`specs/143-crm-sales-opportunities/contracts/events-and-ports.md` §1.1).
 *
 * For a transition `x → y`, in this order:
 *
 *   crm.opportunity.status.from_<x>_to_<y>.before   before the write — passive
 *   crm.opportunity.status.from_<x>.before          before the write — passive
 *   — the write commits; Order propagation runs —
 *   crm.opportunity.status_changed.v1               after commit
 *   crm.opportunity.status_changed.v2               after commit (`specs/209-quote-led-crm/`)
 *   crm.opportunity.status.from_<x>_to_<y>.after    after commit
 *   crm.opportunity.status.to_<y>.after             after commit
 *   crm.opportunity.closed.v1                       after commit, when `y` closes
 *   crm.opportunity.closed.v2                       after commit, when `y` closes
 *
 * v1 carries the legacy projection (`closed` as `lost`, `quote_trigger` as `system`); v2 the true
 * kinds, cause and trigger (AQ-1 = A). Neither carries a customer's rejection text: the transition
 * hands in `reason: null` for it, and v2 names the withheld kind in `reasonKind` (SEC-1 = A).
 *
 * The names come from `opportunityStatusEventName` in the contracts package —
 * the one place the scheme is written. Statuses are configured at runtime, so
 * no name here is known at compile time.
 *
 * None of these can refuse a transition: the bus isolates a handler's failure.
 * Refusing is the guard registry's.
 */

/** The slice of the event bus this file needs — what `emit` is, and nothing else. */
export interface OpportunityEventSink {
  emit(eventName: string, payload: never): void;
}

export function opportunityStatusBeforeEventNames(from: string, to: string): string[] {
  return [
    opportunityStatusEventName('fromToBefore', { from, to }),
    opportunityStatusEventName('fromBefore', { from }),
  ];
}

export function opportunityStatusAfterEventNames(from: string, to: string): string[] {
  return [
    opportunityStatusEventName('fromToAfter', { from, to }),
    opportunityStatusEventName('toAfter', { to }),
  ];
}

export interface OpportunityStatusEventInput {
  opportunityId: string;
  organizationId: string;
  salesChannelId: string | null;
  from: string;
  to: string;
  /** The true stage kinds (`specs/209-quote-led-crm/`); the legacy fields are projected. */
  fromKind: OpportunityStageKind;
  toKind: OpportunityStageKind;
  actor: OpportunityStatusActor;
  cause: OpportunityStageTransitionCause;
  causeOrderId?: string | undefined;
  causeQuoteRequestId?: string | undefined;
  causeTrigger?: string | undefined;
  reason: string | null;
}

/** The payload of the four templated events, and what a guard is handed. */
export function buildOpportunityStatusEvent(input: OpportunityStatusEventInput): OpportunityStatusEvent {
  return {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    opportunityId: input.opportunityId,
    organizationId: input.organizationId,
    salesChannelId: input.salesChannelId,
    from: input.from,
    to: input.to,
    fromKind: legacyStatusKind(input.fromKind),
    toKind: legacyStatusKind(input.toKind),
    actor: input.actor,
    cause: legacyTransitionCause(input.cause),
    ...(input.causeOrderId ? { causeOrderId: input.causeOrderId } : {}),
    reason: input.reason,
    // `specs/209-quote-led-crm/` §4 — the true kinds and cause beside the legacy projection.
    fromStageKind: input.fromKind,
    toStageKind: input.toKind,
    stageCause: input.cause,
    ...(input.causeQuoteRequestId ? { causeQuoteRequestId: input.causeQuoteRequestId } : {}),
    ...(input.causeTrigger ? { causeTrigger: input.causeTrigger } : {}),
  };
}

function emit(events: OpportunityEventSink, name: string, payload: unknown): void {
  events.emit(name, payload as never);
}

/** The two passive before-events, once the guards have let the transition through. */
export function emitOpportunityStatusBefore(events: OpportunityEventSink, event: OpportunityStatusEvent): void {
  for (const name of opportunityStatusBeforeEventNames(event.from, event.to)) {
    emit(events, name, event);
  }
}

/** What a quote trigger's move says about its reason (`specs/209-quote-led-crm/` SEC-1 = A). */
export type OpportunityReasonKind = NonNullable<OpportunityStatusChangedEventV2['reasonKind']>;

/**
 * What follows a committed transition: the coarse events v1 and v2 (which also
 * carry the Opportunity's number), the two templated after-events, and — when
 * the new status closes the Opportunity — `crm.opportunity.closed.v1` and `.v2`.
 */
export function emitOpportunityStatusAfter(
  events: OpportunityEventSink,
  event: OpportunityStatusEvent,
  opportunity: { number: string; value: string | null; currency: string },
  reasonKind?: OpportunityReasonKind,
): void {
  // The v1 payload is strict and keeps its fields (`specs/209-quote-led-crm/` AQ-1 = A): the
  // guard event's stage fields are not part of it.
  const {
    fromStageKind: _fromStageKind,
    toStageKind: _toStageKind,
    stageCause: _stageCause,
    causeQuoteRequestId: _causeQuoteRequestId,
    causeTrigger: _causeTrigger,
    ...legacy
  } = event;
  const changed: OpportunityStatusChangedEvent = { ...legacy, number: opportunity.number };
  emit(events, CRM_EVENTS.STATUS_CHANGED, changed);
  const changedV2: OpportunityStatusChangedEventV2 = {
    ...changed,
    eventId: randomUUID(),
    fromKind: event.fromStageKind,
    toKind: event.toStageKind,
    cause: event.stageCause,
    ...(event.causeQuoteRequestId ? { causeQuoteRequestId: event.causeQuoteRequestId } : {}),
    ...(event.causeTrigger ? { causeTrigger: event.causeTrigger } : {}),
    ...(reasonKind ? { reasonKind } : {}),
  };
  emit(events, CRM_EVENTS.STATUS_CHANGED_V2, changedV2);
  for (const name of opportunityStatusAfterEventNames(event.from, event.to)) {
    emit(events, name, event);
  }
  if (event.toKind !== 'open') {
    const closed: OpportunityClosedEvent = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      opportunityId: event.opportunityId,
      organizationId: event.organizationId,
      outcome: event.toKind,
      value: opportunity.value,
      currency: opportunity.currency,
    };
    emit(events, CRM_EVENTS.CLOSED, closed);
  }
  if (event.toStageKind !== 'open') {
    const closedV2: OpportunityClosedEventV2 = {
      eventId: randomUUID(),
      occurredAt: new Date().toISOString(),
      opportunityId: event.opportunityId,
      organizationId: event.organizationId,
      outcome: event.toStageKind,
      value: opportunity.value,
      currency: opportunity.currency,
    };
    emit(events, CRM_EVENTS.CLOSED_V2, closedV2);
  }
}
