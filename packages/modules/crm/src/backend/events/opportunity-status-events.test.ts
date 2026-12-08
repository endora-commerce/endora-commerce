import { describe, expect, it } from 'vitest';
import {
  CRM_EVENTS,
  OpportunityClosedEventV1Schema,
  OpportunityClosedEventV2Schema,
  OpportunityStatusChangedEventV1Schema,
  OpportunityStatusChangedEventV2Schema,
  type OpportunityStatusEvent,
} from '@endora-commerce/contracts';
import {
  buildOpportunityStatusEvent,
  emitOpportunityStatusAfter,
  emitOpportunityStatusBefore,
  opportunityStatusAfterEventNames,
  opportunityStatusBeforeEventNames,
} from './opportunity-status-events.js';

/** A bus that only records what it was asked to emit, in order. */
function recordingBus() {
  const emitted: Array<{ name: string; payload: Record<string, unknown> }> = [];
  return {
    emitted,
    emit(name: string, payload: unknown) {
      emitted.push({ name, payload: payload as Record<string, unknown> });
    },
  };
}

const INPUT = {
  opportunityId: '11111111-1111-4111-8111-111111111111',
  organizationId: '22222222-2222-4222-8222-222222222222',
  salesChannelId: null,
  from: 'negotiation',
  to: 'won',
  fromKind: 'open',
  toKind: 'won',
  actor: { kind: 'admin', adminUserId: '33333333-3333-4333-8333-333333333333' },
  cause: 'manual',
  reason: null,
} as const;

describe('opportunity status events', () => {
  it('names the two before-events of a transition', () => {
    expect(opportunityStatusBeforeEventNames('new', 'qualified')).toEqual([
      'crm.opportunity.status.from_new_to_qualified.before',
      'crm.opportunity.status.from_new.before',
    ]);
  });

  it('names the two templated after-events of a transition', () => {
    expect(opportunityStatusAfterEventNames('negotiation', 'won')).toEqual([
      'crm.opportunity.status.from_negotiation_to_won.after',
      'crm.opportunity.status.to_won.after',
    ]);
  });

  it('builds a payload carrying the envelope and every field of the contract', () => {
    const event = buildOpportunityStatusEvent(INPUT);
    expect(event).toMatchObject(INPUT);
    expect(event.eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number.isNaN(Date.parse(event.occurredAt))).toBe(false);
    expect('causeOrderId' in event).toBe(false);
  });

  // `specs/203-quote-led-crm/` §4 — the true kinds and cause beside the legacy fields; until
  // the `closed` kind and the `quote_trigger` cause exist they are the same values.
  it('carries the stage kinds and the stage cause beside the legacy fields', () => {
    const event = buildOpportunityStatusEvent(INPUT);
    expect(event).toMatchObject({ fromStageKind: 'open', toStageKind: 'won', stageCause: 'manual' });
    expect('causeQuoteRequestId' in event).toBe(false);
    expect('causeTrigger' in event).toBe(false);
  });

  it('carries the cause Order only when there is one', () => {
    const event = buildOpportunityStatusEvent({
      ...INPUT,
      cause: 'order_status',
      causeOrderId: '44444444-4444-4444-8444-444444444444',
    });
    expect(event.causeOrderId).toBe('44444444-4444-4444-8444-444444444444');
  });

  it('emits the before pair, in the contract order, with one payload', () => {
    const bus = recordingBus();
    const event: OpportunityStatusEvent = buildOpportunityStatusEvent(INPUT);
    emitOpportunityStatusBefore(bus, event);
    expect(bus.emitted.map((e) => e.name)).toEqual([
      'crm.opportunity.status.from_negotiation_to_won.before',
      'crm.opportunity.status.from_negotiation.before',
    ]);
    expect(bus.emitted.every((e) => e.payload === (event as unknown))).toBe(true);
  });

  it('emits the coarse events v1 and v2 with the number, the two templated after-events, then closed v1 and v2', () => {
    const bus = recordingBus();
    const event = buildOpportunityStatusEvent(INPUT);
    emitOpportunityStatusAfter(bus, event, { number: 'OPP-000007', value: '120.00', currency: 'PLN' });
    expect(bus.emitted.map((e) => e.name)).toEqual([
      CRM_EVENTS.STATUS_CHANGED,
      CRM_EVENTS.STATUS_CHANGED_V2,
      'crm.opportunity.status.from_negotiation_to_won.after',
      'crm.opportunity.status.to_won.after',
      CRM_EVENTS.CLOSED,
      CRM_EVENTS.CLOSED_V2,
    ]);
    expect(bus.emitted[0]?.payload).toMatchObject({ ...INPUT, number: 'OPP-000007' });
    // The v1 payload is strict: the guard event's 203 stage fields stay out of it.
    expect(OpportunityStatusChangedEventV1Schema.safeParse(bus.emitted[0]?.payload).success).toBe(true);
    expect('fromStageKind' in (bus.emitted[0]?.payload ?? {})).toBe(false);
    expect(OpportunityStatusChangedEventV2Schema.safeParse(bus.emitted[1]?.payload).success).toBe(true);
    expect(bus.emitted[1]?.payload.eventId).not.toBe(bus.emitted[0]?.payload.eventId);
    expect('number' in (bus.emitted[2]?.payload ?? {})).toBe(false);
    expect(OpportunityClosedEventV2Schema.safeParse(bus.emitted[5]?.payload).success).toBe(true);
    expect(bus.emitted[4]?.payload).toMatchObject({
      opportunityId: INPUT.opportunityId,
      organizationId: INPUT.organizationId,
      outcome: 'won',
      value: '120.00',
      currency: 'PLN',
    });
  });

  // `specs/203-quote-led-crm/` — what a pre-203 consumer reads: `closed` as `lost`, `quote_trigger` as `system`.
  it('projects a closed stage and a quote-trigger cause onto the legacy fields; the v1 payloads still parse', () => {
    const bus = recordingBus();
    const event = buildOpportunityStatusEvent({
      ...INPUT,
      to: 'quote_closed',
      toKind: 'closed',
      actor: { kind: 'system' },
      cause: 'quote_trigger',
      causeQuoteRequestId: '44444444-4444-4444-8444-444444444444',
      causeTrigger: 'canceled',
    });
    expect(event).toMatchObject({
      toKind: 'lost',
      cause: 'system',
      toStageKind: 'closed',
      stageCause: 'quote_trigger',
      causeQuoteRequestId: '44444444-4444-4444-8444-444444444444',
      causeTrigger: 'canceled',
    });
    emitOpportunityStatusAfter(bus, event, { number: 'OPP-000008', value: null, currency: 'PLN' });
    const changed = bus.emitted.find((e) => e.name === CRM_EVENTS.STATUS_CHANGED)?.payload;
    expect(OpportunityStatusChangedEventV1Schema.safeParse(changed).success).toBe(true);
    expect(changed).toMatchObject({ toKind: 'lost', cause: 'system' });
    expect('causeTrigger' in (changed ?? {})).toBe(false);
    const closed = bus.emitted.find((e) => e.name === CRM_EVENTS.CLOSED)?.payload;
    expect(OpportunityClosedEventV1Schema.safeParse(closed).success).toBe(true);
    expect(closed).toMatchObject({ outcome: 'lost' });
  });

  // `specs/203-quote-led-crm/` T046 — v2 carries the true kind, cause and trigger.
  it('sends the true kind, cause and trigger on v2, and closed v2 says closed', () => {
    const bus = recordingBus();
    const event = buildOpportunityStatusEvent({
      ...INPUT,
      to: 'quote_closed',
      toKind: 'closed',
      actor: { kind: 'system' },
      cause: 'quote_trigger',
      causeQuoteRequestId: '44444444-4444-4444-8444-444444444444',
      causeTrigger: 'canceled',
      reason: 'The operator withdrew the offer',
    });
    emitOpportunityStatusAfter(bus, event, { number: 'OPP-000009', value: null, currency: 'PLN' }, 'operator_cancellation');
    const changed = bus.emitted.find((e) => e.name === CRM_EVENTS.STATUS_CHANGED_V2)?.payload;
    expect(OpportunityStatusChangedEventV2Schema.safeParse(changed).success).toBe(true);
    expect(changed).toMatchObject({
      toKind: 'closed',
      cause: 'quote_trigger',
      causeQuoteRequestId: '44444444-4444-4444-8444-444444444444',
      causeTrigger: 'canceled',
      reason: 'The operator withdrew the offer',
      reasonKind: 'operator_cancellation',
      number: 'OPP-000009',
    });
    const closed = bus.emitted.find((e) => e.name === CRM_EVENTS.CLOSED_V2)?.payload;
    expect(OpportunityClosedEventV2Schema.safeParse(closed).success).toBe(true);
    expect(closed).toMatchObject({ outcome: 'closed' });
  });

  it('sends no reasonKind for a move no quote trigger caused', () => {
    const bus = recordingBus();
    emitOpportunityStatusAfter(bus, buildOpportunityStatusEvent(INPUT), { number: 'OPP-000010', value: null, currency: 'PLN' });
    const changed = bus.emitted.find((e) => e.name === CRM_EVENTS.STATUS_CHANGED_V2)?.payload;
    expect(changed).toMatchObject({ cause: 'manual', fromKind: 'open', toKind: 'won' });
    expect('reasonKind' in (changed ?? {})).toBe(false);
    expect('causeTrigger' in (changed ?? {})).toBe(false);
  });

  it('announces no closing when the target status is open', () => {
    const bus = recordingBus();
    const event = buildOpportunityStatusEvent({ ...INPUT, from: 'lost', to: 'new', fromKind: 'lost', toKind: 'open' });
    emitOpportunityStatusAfter(bus, event, { number: 'OPP-000007', value: null, currency: 'PLN' });
    expect(bus.emitted.map((e) => e.name)).toEqual([
      CRM_EVENTS.STATUS_CHANGED,
      CRM_EVENTS.STATUS_CHANGED_V2,
      'crm.opportunity.status.from_lost_to_new.after',
      'crm.opportunity.status.to_new.after',
    ]);
  });
});
