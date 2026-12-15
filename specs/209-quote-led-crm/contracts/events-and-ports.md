# Contract: events, kinds, causes, records and ports

Tiers and directions: `specs/conventions/contract-surface.md`. Every change here is additive or a
new name; nothing published is removed or narrowed. Changesets: `@endora-commerce/contracts`
(minor), `@endora-commerce/mod-crm` and the quote-requests and projects module packages (names as in their
`package.json`).

## 1. `rfq.shared.v1` (owner `quote_requests`, in-process only — FR-050 – FR-052)

`CT/quote-requests.ts`:

```ts
export const RFQ_SHARED_EVENT = 'rfq.shared.v1' as const;

/** Payload of `rfq.shared.v1` — an operator shared an unshared quote (Share, Create and share). */
export const RfqSharedEventV1Schema = z.object({
  eventId: z.string().min(1),
  occurredAt: isoDateTimeSchema,
  rfqId: z.string().uuid(),
  organizationId: z.string().uuid(),
  /** The sharing administrator; `null` only if a future system path shares. */
  sharedByAdminUserId: z.string().uuid().nullable(),
  sharedAt: isoDateTimeSchema,
  expiresAt: isoDateTimeSchema.nullable(),
  currentRevisionNumber: z.number().int().min(1),
}).strict();
export type RfqSharedEvent = z.infer<typeof RfqSharedEventV1Schema>;
```

- Emitted by `makeShareQuoteRequestCommand` (`QR/commands/share-command.ts`) through the Command's
  `event:` property, so the bus dispatches it **after the commit** and drops it on rollback
  (`packages/platform/src/commands/command-bus.ts:632`) — a refused share (built-in or hook veto,
  FR-051) emits nothing. *Create and share* is the create call followed by this Command
  (`RfqCreatePage.tsx:748`), so it is covered.
- **Not** added to `QUOTE_REQUEST_WEBHOOK_EVENT_TYPES` (FR-052). Payload is ids and dates only.
- Emitted whatever CRM's presence and mode (FR-050).
- Domain-event rule: adding a field later is a reviewed change; removing one is `rfq.shared.v2`.

## 1a. Three more in-process quote events (owner `quote_requests`, analyze A-1)

Allowed by amended FR-003 (*Scope* 9): nothing consumes them while the mode is off, none is offered
to webhooks. Each is emitted through its Command's `event:` property (after commit, dropped on
rollback). Ids only; CRM re-reads the record (research R-07).

```ts
export const RFQ_PARTIES_CHANGED_EVENT = 'rfq.parties_changed.v1' as const;
export const RfqPartiesChangedEventV1Schema = z.object({
  eventId: z.string().min(1), occurredAt: isoDateTimeSchema,
  rfqId: z.string().uuid(),
  organizationId: z.string().uuid(),            // after the change
  previousOrganizationId: z.string().uuid(),    // equal when the branch did not change
  changed: z.array(z.enum(['contact', 'branch', 'payer'])).min(1),
}).strict();   // from quote_request.change_parties and quote_request.fill_parties

export const RFQ_ASSIGNED_EVENT = 'rfq.assigned.v1' as const;
export const RfqAssignedEventV1Schema = z.object({
  eventId: z.string().min(1), occurredAt: isoDateTimeSchema,
  rfqId: z.string().uuid(), organizationId: z.string().uuid(),
  assignedAdminUserId: z.string().uuid().nullable(),
  previousAdminUserId: z.string().uuid().nullable(),
}).strict();   // from quote_request.assign, also as a child of a buyer create

export const RFQ_RESUBMITTED_EVENT = 'rfq.resubmitted.v1' as const;
export const RfqResubmittedEventV1Schema = z.object({
  eventId: z.string().min(1), occurredAt: isoDateTimeSchema,
  rfqId: z.string().uuid(),                     // the new request
  sourceRfqId: z.string().uuid(),               // the one submitted again from
  organizationId: z.string().uuid(),
}).strict();   // from the buyer resubmit Command; rfq.created.v1 is still not emitted for it
```

A no-op write (same assignee, no party changed) emits nothing.

## 2. `QuoteRequestRecord` additions (read port, additive, read direction)

```ts
/** When an operator shared this quote (192); `null` for a customer request or an unshared draft. */
sharedAt?: string | null;
/** Who cancelled it, from the cancellation's history entry; `null` while not cancelled. */
canceledBy?: 'customer' | 'admin' | null;
```

Optional on the type (test doubles keep compiling, R-21.4 precedent); always filled by
`QR/services/quote-request-read-port.ts`. `canceledBy` is read from the `canceled` history row's
`canceledBy` (written today at `rfq-service.ts:1162` and `quote-request-admin-commands.ts:316`).
No event payload changes (FR-003).

## 3. Stage kind and cause (`CT/crm.ts`) — research R-01

```ts
/**
 * What a stage means for the Opportunity: still worked, or closed — won, lost, or closed
 * neither won nor lost (`specs/209-quote-led-crm/` FR-053).
 *
 * @extensible unknown values: treat it as closed, neither won nor lost.
 */
export const opportunityStageKindSchema = z.enum(['open', 'won', 'lost', 'closed']);
export type OpportunityStageKind = z.infer<typeof opportunityStageKindSchema>;

/** @extensible unknown values: treat it as system. */
export const opportunityStageTransitionCauseSchema = z.enum(['manual', 'order_status', 'system', 'quote_trigger']);
export type OpportunityStageTransitionCause = z.infer<typeof opportunityStageTransitionCauseSchema>;

/** The three-member reading a pre-209 consumer understands: `closed` reads as `lost`. */
export function legacyStatusKind(kind: OpportunityStageKind): OpportunityStatusKind;
/** `quote_trigger` reads as `system`. */
export function legacyTransitionCause(cause: OpportunityStageTransitionCause): OpportunityTransitionCause;
```

- `OpportunityStatusKind`, `opportunityClosedKindSchema`, `OpportunityTransitionCause` keep three
  members; their doc gains `@deprecated since <next>; use {@link OpportunityStageKind} instead.`
  (the grammar of `contract-surface.md` § *Deprecation*; `<next>` is the release after the base).
- Admin HTTP schemas that carried the old kind switch to `opportunityStageKindSchema`
  (`OpportunityStatusRefSchema`, `OpportunityWorkflowStatusSchema`, `opportunityStateSchema`,
  `OpportunitySummary.closedKind` → `'won'|'lost'|'closed'`).

## 4. Guard input (`OpportunityStatusEvent`, read by guards — additive fields)

```ts
fromKind: OpportunityStatusKind;          // legacy projection
toKind: OpportunityStatusKind;            // legacy projection
cause: OpportunityTransitionCause;        // legacy projection
fromStageKind: OpportunityStageKind;      // new
toStageKind: OpportunityStageKind;        // new
stageCause: OpportunityStageTransitionCause; // new
causeQuoteRequestId?: string;             // new, with cause quote_trigger
causeTrigger?: string;                    // new, with cause quote_trigger
```

Guards run for trigger moves as for any move; a veto is a `skipped` outcome (research R-06).

## 5. Webhook events (offered; payload = webhook payload)

v1 (`status_changed.v1`, `closed.v1`) are emitted **unchanged in shape**, with the legacy
projection, for every transition. The v2 events are emitted **for every transition too, whatever
the mode** (unconditional, Scope 7 — an FR-003 exception, research R-14 H-11). New, offered beside them and added to
`CRM_WEBHOOK_EVENT_TYPES` / `CRM_WEBHOOK_EVENT_SCHEMAS`:

```ts
CRM_EVENTS.STATUS_CHANGED_V2 = 'crm.opportunity.status_changed.v2';
CRM_EVENTS.CLOSED_V2 = 'crm.opportunity.closed.v2';

export const OpportunityStatusChangedEventV2Schema = OpportunityStatusChangedEventV1Schema
  .omit({ fromKind: true, toKind: true, cause: true })
  .extend({
    fromKind: opportunityStageKindSchema,
    toKind: opportunityStageKindSchema,
    cause: opportunityStageTransitionCauseSchema,
    causeQuoteRequestId: z.string().uuid().optional(),
    causeTrigger: z.string().min(1).max(64).optional(),
  }).strict();

export const OpportunityClosedEventV2Schema = OpportunityClosedEventV1Schema
  .omit({ outcome: true })
  .extend({ outcome: z.enum(['won', 'lost', 'closed']) })
  .strict();
```

**SEC-1 = A (owner, 2026-12-08).** For a `quote_trigger` move caused by the customer, v2 sends
`reason: null` and a code `reasonKind: 'customer_rejection' | 'operator_cancellation' | 'trigger'`
(an added optional field); the customer's text (FR-044) stays in CRM. **v1 too**: the same
transition's `status_changed.v1` sends `reason: null` (already nullable, no schema change; FR-044
as amended at re-analyze), or SEC-1 would protect nothing. `closed.v1`/`.v2` carry no reason.
Operator-entered reasons are sent on v1 and v2 as v1 sends them today.

**AQ-1 = A (owner, 2026-12-08).** `.v2` beside v1, as this section describes; v1 keeps its three
kinds with §3's legacy projection. No in-place widening.
Emitted from `CRM/backend/events/opportunity-status-events.ts` beside v1; the test that holds
every emitted payload to its schema covers both.

## 6. `OpportunityRecord` additions (`opportunityReadPort`, read direction)

```ts
/** The stage's true kind (`statusKind` is its legacy projection). Always filled by `crm`. */
stageKind?: OpportunityStageKind;
/**
 * The quote this Opportunity belongs to in quote-led mode (`specs/209-quote-led-crm/` FR-032a):
 * set only while the mode is on and the Opportunity was created for that quote; `null` otherwise.
 * A consumer listing records beside the quote shows the quote only.
 */
quoteRequestId?: string | null;
/** The payer Organization (FR-016); `null` for every Opportunity not created in quote-led mode. */
payerOrganizationId?: string | null;
```

## 7. `OpportunityCommandPort` — one new method (FR-047)

```ts
/**
 * Fire quote trigger `trigger` for the quote's Opportunity: runs `crm.opportunity.transition`
 * with cause `quote_trigger` when the trigger is mapped, the mode is on, the Opportunity was
 * created for the quote and is open; otherwise records the outcome and moves nothing.
 * Never refused for an unknown pairing: answers `{ outcome: 'no_pairing' }`.
 * `trigger` must be a code a module registered; a built-in (BUILT_IN_QUOTE_TRIGGERS) or an
 * unknown code is refused 422 VALIDATION_FAILED before anything is read — the built-ins fire
 * only from CRM's own quote-event handlers and catch-up.
 * Security: `reason` is stored, shown in the history and published on the status events and
 * webhooks. A caller MUST NOT pass customer-authored text (a rejection's or a message's words).
 * Owner off: the seam fails closed (503 MODULE_DISABLED).
 */
applyQuoteTrigger(
  quoteRequestId: string,
  trigger: string,
  options?: AggregateCommandOptions & { reason?: string | null },
): Promise<QuoteTriggerOutcome>;

export type QuoteTriggerOutcome =
  | { outcome: 'applied'; opportunityId: string; to: string }
  | { outcome: 'unmapped' | 'ignored_closed' | 'mode_off' | 'no_pairing' }
  | { outcome: 'skipped'; opportunityId: string; code: string };
```

A port method is `stable`/`call`; adding one is compatible. The ambient actor is recorded; the
quote-led refusals do not apply (a trigger is the system path).

## 8. Quote trigger registry (contribution seam, FR-047)

```ts
/** Container name: `quoteTriggerRegistry`. Owner: `crm`. Ungated contribution seam. */
export interface QuoteTriggerRegistryPort {
  register(trigger: { ownerModuleId: string; code: string; labelKey: string; descriptionKey?: string }): void;
  list(): readonly RegisteredQuoteTrigger[];   // skips owners not effectively present
}
export const BUILT_IN_QUOTE_TRIGGERS = [
  'shared', 'accepted', 'converted', 'rejected', 'canceled', 'draft_discarded', 'expired',
] as const;
```

A trigger code is a string (`/^[a-z][a-z0-9_]{0,63}$/`), not an enum, so another module mints one
without a contracts change (the capability-key precedent, `CT/capabilities.ts`). A registered
trigger whose owner is absent is not listed in the mapping screen and its stored row is kept.

## 9. `ProjectReadPort.findLinkByRecord` (owner `projects`, additive method — research R-08)

```ts
/** The link holding record `kind`/`id`, if the caller may see its Project. */
findLinkByRecord(kind: ProjectRecordKind, id: string): Promise<{ projectId: string; linkId: string } | null>;
```

## 10. Events CRM consumes (new subscriptions, all `ctx.subscribe`, so off with the module)

| Event | Owner | Use |
|---|---|---|
| `rfq.shared.v1` | quote_requests | `shared` trigger |
| `rfq.approved.v1`, `rfq.canceled.v1`, `rfq.modified.v1`, `rfq.expired.v1` | quote_requests | already subscribed for the value; now also reconcile + trigger (one handler, value first, as the order-status handler) |
| `rfq.created.v1`, `rfq.created_by_admin.v1` | quote_requests | already subscribed; mode branch (research R-04) |
| `rfq.resubmitted.v1` | quote_requests | mode on only: the creation path (A-1) |
| `rfq.parties_changed.v1`, `rfq.assigned.v1` | quote_requests | mode on only: reconcile at once (FR-019, FR-017) |
| `order.created.v1` | orders | already subscribed; `joined` branch fires `converted` |
| `projects.record.linked.v1`, `.unlinked.v1` | projects | project follow (R-08) |
| `settings.value_changed` | settings | seed on switch-on (R-05) |

Manifest edges: `projectCommandPort` (`degrades-without`), `settingNoticeRegistry`
(`contributes-to`), `quoteTriggerRegistry` is CRM-owned. Subscribing to an event needs no edge
beyond what `check:port-dependencies` asks; the builder adds whatever it reports.
