import { randomUUID } from 'node:crypto';
import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import {
  QUOTE_REQUEST_HOOKABLE_ACTIONS,
  type HookableActionRef,
  type QuoteRequestAssignInWrite,
  type QuoteRequestCreateHookData,
  type QuoteRequestCreateOutbox,
  RFQ_RESUBMITTED_EVENT,
  type RfqResubmittedEvent,
  type QuoteRequestResubmitHookData,
  type QuoteRequestResubmitOutbox,
  type SalesRepAssignmentPort,
} from '@endora-commerce/contracts';
import {
  currentCommandHookOrigin,
  type Command,
  type CommandContext,
  type CommandEvent,
} from '@endora-commerce/platform/commands';
import type { EventBase } from '@endora-commerce/platform/events';
import { QuoteRequest, type QuoteRequestStatus } from '../entities/quote-request.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { assertDraftOpenForCustomer } from '../services/draft-guard.js';
import type { PlannedLineGroup } from '../services/line-grouping.js';
import { assertLineCurrencies } from '../services/line-currency.js';
import type { NegotiationPolicyService } from '../services/negotiation-policy-service.js';
import type { PartyCandidatesService } from '../services/party-candidates-service.js';
import { createPayer } from '../services/party-rules.js';
import { convertToOrderAuditState, type ConversionAuditFacts } from '../services/quote-request-audit-state.js';
import { loadQuoteSeparators, writeSeparators } from '../services/quote-separators.js';
import type { QuoteRequestItemDraft } from '../services/rfq-service.js';
import type { SeparatorPlan } from '../services/separator-placement.js';
import { lockUnchangedRow } from '../services/transition-lock.js';
import { rfqAssignedEvent } from './quote-request-admin-commands.js';
import type { QuoteRequestEventType } from '../entities/quote-request-event.entity.js';

/** A history entry's payload, as `RfqEventService.append` takes it. */
type QuoteRequestEventPayload = Record<string, unknown>;
import { assertAssigneeEligible, type AssigneeEligibility } from '../services/assignee-eligibility.js';
import { representativeKeptOnResubmit } from '../services/resubmit-representative.js';
import type { RfqEventService } from '../services/rfq-event-service.js';
import type { NotificationSides, RfqNotificationService } from '../services/rfq-notification-service.js';
import type { RfqRevisionService } from '../services/rfq-revision-service.js';
import { callerSourceOfHookModule } from './hook-caller-source.js';

/**
 * Issue #1906 — the buyer's create-and-submit as a Command (Principle XIII),
 * declared hookable as `QUOTE_REQUEST_HOOKABLE_ACTIONS.create`
 * (`specs/176-command-hooks-outbox/`).
 *
 * The create **is** the submission: one write raises the request `Pending`,
 * with its lines, revision 1, the `created` and `submitted` history entries and
 * the "new quote request" notification records — all on the Command's `em`,
 * committing together (`specs/179-rfq-and-customer-notifications/` FR-001).
 * `rfq.created.v1` is the Command's event, dispatched once on commit; the
 * delivery kick is the caller's, after `CommandBus.run` returned.
 *
 * `RfqService.createForCustomer` decides everything that may refuse the buyer
 * before it builds this Command — products, packaging, minimums, the
 * negotiation lock — and resolves the names, the currency and the reference
 * prices, so the Command only writes.
 *
 * The audit entry is the one the hand audit recorded — `quote_request.create`,
 * `stateAfter: { status, itemCount, salesChannelId }` — with the actor from the
 * ambient tenant context, as before (a customer for itself, or the administrator
 * impersonating them).
 *
 * *Submit again* is the same write over an earlier request's lines,
 * `quote_request.resubmit`, declared hookable with the same `assign`.
 *
 * The buyer's other writes are Commands too since issue #2474, not declared
 * hookable: the draft edit `quote_request.patch_draft`, the answer to an offer
 * `.respond_to_revision` and the conversion to a basket `.convert_to_order`
 * (below). Each records the state its hand-written entry recorded.
 */

/** A line as the buyer's create writes it: everything but the request it belongs to. */
export type QuoteRequestBuyerLine = Pick<
  QuoteRequestItem,
  'productId' | 'productName' | 'quantity' | 'lineCurrency' | 'position'
> &
  Partial<
    Pick<
      QuoteRequestItem,
      | 'productSlug'
      | 'variantId'
      | 'variantLabel'
      | 'packagingUnitId'
      | 'packagingUnitName'
      | 'packagingUnitBaseQuantity'
      | 'desiredUnitPrice'
      | 'lineNote'
      | 'referenceUnitPrice'
      | 'referenceCurrency'
      | 'referenceCapturedAt'
    >
  >;

export interface QuoteRequestBuyerCreateInput {
  /** The account raising the request and its Organization — the request's owner. */
  readonly customer: { readonly customerAccountId: string; readonly organizationId: string };
  /** The channel it is raised on (`raisedOnChannelId()`), `null` outside a request scope. */
  readonly salesChannelId: string | null;
  /**
   * `specs/199-quote-request-parties/` (FR-020) — the document currency: the raised-on
   * channel's default for a new request, the source request's for a resubmit. Every line
   * carries it (data-model I-1).
   */
  readonly currency: string;
  /**
   * `specs/222-quote-request-visibility/` FR-013 — the administrator raising it the customer's way
   * (an order cloned to a quote, a quick order), whom the visibility rule would otherwise hide it from.
   */
  readonly createdByAdminUserId?: string | null;
  readonly headerNote: string | null;
  /** In the request's order: `position` is the index. */
  readonly lines: readonly QuoteRequestBuyerLine[];
}

/**
 * What the buyer's create asks of the world besides its own `em`. The Command runs
 * with its transaction open, so what these answer was read before (`RfqService`
 * prepares them): a read on a second connection, from more buyers at once than the
 * pool has connections, leaves every transaction waiting for one the others hold.
 */
export interface QuoteRequestBuyerCommandDeps {
  /** The next business Quote Request ID, or `undefined` (the entity's placeholder applies). */
  readonly generateBusinessId: (em: EntityManager) => Promise<string | undefined>;
  readonly revisionService: Pick<RfqRevisionService, 'record'>;
  readonly eventService: Pick<RfqEventService, 'append'>;
  readonly notificationService: Pick<RfqNotificationService, 'record' | 'rerecordOperatorSide'>;
  /** Who a command hook may make the assignee (`assignee-eligibility.ts`). */
  readonly assigneeEligibility: AssigneeEligibility;
  /** The Organization's own representatives, who come before the source request's (*Submit again*). */
  readonly salesRepAssignment: Pick<SalesRepAssignmentPort, 'listForOrganization'>;
  /**
   * `specs/199-quote-request-parties/` (FR-001, FR-012, US1-25) — the payer a new request
   * takes: the branch's preset on its channel now, or none with several payer links.
   */
  readonly partyCandidates: Pick<PartyCandidatesService, 'resolve'>;
  /**
   * The representative the new request keeps from the one submitted again
   * (`resubmit-representative.ts`); `null` for none. Absent, it is asked inside
   * the write, on another connection.
   */
  readonly keptRepresentative?: string | null;
  /** Who the submission tells, when the request keeps {@link keptRepresentative}. */
  readonly notificationSides?: NotificationSides;
}

const CREATE = QUOTE_REQUEST_HOOKABLE_ACTIONS.create;
const RESUBMIT = QUOTE_REQUEST_HOOKABLE_ACTIONS.resubmit;

/** The `afterCommit` row, and the ids of the hook data: list 1 only. */
function createdIds(rfq: QuoteRequest, itemCount: number): QuoteRequestCreateOutbox {
  return {
    quoteRequestId: rfq.id,
    organizationId: rfq.organizationId,
    customerAccountId: rfq.customerAccountId,
    salesChannelId: rfq.salesChannelId ?? null,
    assignedAdminUserId: rfq.assignedAdminUserId ?? null,
    itemCount,
  };
}

/**
 * `quote_request.create` — the buyer raises and submits a quote request.
 *
 * Its `beforeCommit` hooks get {@link QuoteRequestCreateHookData}: the ids, and
 * `assign`, through which a hook makes an administrator the request's assignee
 * inside this write — the owner's own `quote_request.assign` as a child
 * Command, then the operators' side of the `submitted` notifications recorded
 * again, for the assignee. No hook, no change: the write is the one it was.
 */
export function makeBuyerCreateQuoteRequestCommand(
  deps: QuoteRequestBuyerCommandDeps,
  input: QuoteRequestBuyerCreateInput,
): Command<QuoteRequest> {
  return makeBuyerSubmissionCommand<QuoteRequestCreateHookData, QuoteRequestCreateOutbox>(deps, input, {
    ref: CREATE,
    ids: createdIds,
    createdPayload: { type: 'created' },
    submitted: (_rfq, itemCount) => ({ eventType: 'submitted', payload: { type: 'submitted', itemCount } }),
    change: 'submitted',
    event: (rfq) => ({
      eventName: 'rfq.created.v1',
      payload: {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        rfqId: rfq.id,
        organizationId: rfq.organizationId,
      } as EventBase,
    }),
  });
}

/**
 * `quote_request.resubmit` — the buyer's *Submit again*: a **new** request,
 * from the lines of `sourceQuoteRequestId` (copied by `RfqService.resubmit`,
 * which refuses before building this) and with the source's representative
 * (`resubmit-representative.ts`), with the `created` entry naming its
 * source, the `re-submitted` entry and the `resubmitted` notification records.
 * It announces `rfq.resubmitted.v1` after commit (`specs/209-quote-led-crm/` A-1, FR-010) —
 * not `rfq.created.v1`, which it never sent, so the classic auto-create still ignores it; not
 * offered to webhooks. Hookable as
 * `QUOTE_REQUEST_HOOKABLE_ACTIONS.resubmit`, with the same `assign` as the
 * create; the source request is not written.
 */
export function makeBuyerResubmitQuoteRequestCommand(
  deps: QuoteRequestBuyerCommandDeps,
  input: QuoteRequestBuyerCreateInput & { readonly sourceQuoteRequestId: string },
): Command<QuoteRequest> {
  const source = input.sourceQuoteRequestId;
  return makeBuyerSubmissionCommand<QuoteRequestResubmitHookData, QuoteRequestResubmitOutbox>(deps, input, {
    ref: RESUBMIT,
    ids: (rfq, itemCount) => ({ ...createdIds(rfq, itemCount), sourceQuoteRequestId: source }),
    createdPayload: { type: 'created', sourceRfqId: source },
    // `specs/219-quote-base-document/` T019 (FR-024) — the base-document link to the source.
    baseQuoteRequestId: source,
    submitted: (rfq) => ({
      eventType: 're-submitted',
      payload: { type: 're-submitted', sourceRfqId: source, newRfqId: rfq.id },
    }),
    change: 'resubmitted',
    event: (rfq) => {
      const payload: RfqResubmittedEvent = {
        eventId: randomUUID(),
        occurredAt: new Date().toISOString(),
        rfqId: rfq.id,
        sourceRfqId: source,
        organizationId: rfq.organizationId,
      };
      return { eventName: RFQ_RESUBMITTED_EVENT, payload: payload as EventBase };
    },
  });
}

/** What tells the buyer's two submissions apart. */
interface BuyerSubmission<TData, TOutbox extends QuoteRequestCreateOutbox> {
  readonly ref: HookableActionRef<TData, TOutbox>;
  /** The outbox row, and the ids of the hook data. */
  readonly ids: (rfq: QuoteRequest, itemCount: number) => TOutbox;
  readonly createdPayload: QuoteRequestEventPayload;
  /** The history entry the notifications announce. */
  readonly submitted: (
    rfq: QuoteRequest,
    itemCount: number,
  ) => { eventType: QuoteRequestEventType; payload: QuoteRequestEventPayload };
  readonly change: 'submitted' | 'resubmitted';
  readonly event: ((rfq: QuoteRequest) => CommandEvent) | null;
  /** `specs/219-quote-base-document/` — *Submit again*'s source, linked when still of this Organization. */
  readonly baseQuoteRequestId?: string;
}

/**
 * One buyer submission: the new request, its lines, revision 1, the `created`
 * entry and the entry the notifications announce, the records — and, for a
 * `beforeCommit` hook on `submission.ref`, `assign`.
 */
function makeBuyerSubmissionCommand<TData extends TOutbox & QuoteRequestAssignInWrite, TOutbox extends QuoteRequestCreateOutbox>(
  deps: QuoteRequestBuyerCommandDeps,
  input: QuoteRequestBuyerCreateInput,
  submission: BuyerSubmission<TData, TOutbox>,
): Command<QuoteRequest> {
  const { customer } = input;
  const action = submission.ref.action;
  // The new request's id, drawn here so the Command names its object up front.
  const quoteRequestId = randomUUID();
  const itemCount = input.lines.length;
  // Set by `run`: what `assign` writes through, once the request exists.
  let assign: ((adminUserId: string) => Promise<void>) | null = null;

  return {
    action,
    objectType: submission.ref.objectType,
    objectId: quoteRequestId,
    ...(submission.event ? { event: submission.event } : {}),
    hookData: (rfq): TData => {
      const ids = submission.ids(rfq, itemCount);
      return {
        ...ids,
        // Read when asked: a hook ordered after one that assigned sees its choice.
        get assignedAdminUserId() {
          return rfq.assignedAdminUserId ?? null;
        },
        assign: (adminUserId: string) => {
          if (!assign) throw new Error(`[quote_requests] ${action} has not written the request yet.`);
          return assign(adminUserId);
        },
      } as TData;
    },
    // Called after the hooks, so it names the assignee they chose.
    outboxData: (rfq) => submission.ids(rfq, itemCount),
    run: async (ctx) => {
      const { em } = ctx;
      // `specs/199-quote-request-parties/` (FR-001, FR-012) — the submitter is the contact and
      // the preset the payer, chosen anew for a resubmit (US1-25); with several payer links
      // there is none, and an operator picks it before the first response (US1-13, US1-14).
      const parties = await deps.partyCandidates.resolve(customer.organizationId, input.salesChannelId);
      const payer = parties === null ? { payerOrganizationId: null } : createPayer(undefined, parties, { allowEmpty: true });
      // No payer is named and an empty one is allowed, so this cannot refuse; were it to, it fails loudly.
      if ('refusal' in payer) throw payer.refusal;
      // `specs/219-quote-base-document/` T019 (FR-024, research R-08) — *Submit again* links the new
      // request to its source: read here, under `for share`, so a branch change of the source waits
      // for this write and sees the link. Linked only while the source is of the new request's
      // Organization; otherwise the request is created as before, without a link (DR-12).
      let baseQuoteRequestId: string | null = null;
      // Set before the notifications are recorded, so the one who keeps the customer is told; a
      // `beforeCommit` hook runs later and its `assign` still decides.
      let keptAdminUserId: string | null = null;
      if (submission.baseQuoteRequestId !== undefined) {
        const source = await em.findOne(QuoteRequest, { id: submission.baseQuoteRequestId }, { lockMode: LockMode.PESSIMISTIC_READ });
        if (source?.organizationId === customer.organizationId) {
          baseQuoteRequestId = source.id;
          keptAdminUserId =
            deps.keptRepresentative === undefined ? await representativeKeptOnResubmit(deps, source) : deps.keptRepresentative;
        }
      }
      const businessId = await deps.generateBusinessId(em);
      const rfq = em.create(QuoteRequest, {
        id: quoteRequestId,
        ...(baseQuoteRequestId !== null ? { baseQuoteRequestId } : {}),
        ...(keptAdminUserId !== null ? { assignedAdminUserId: keptAdminUserId } : {}),
        ...(businessId ? { businessId } : {}),
        organizationId: customer.organizationId,
        customerAccountId: customer.customerAccountId,
        salesChannelId: input.salesChannelId,
        currency: input.currency,
        payerOrganizationId: payer.payerOrganizationId,
        status: 'Pending' satisfies QuoteRequestStatus,
        headerNote: input.headerNote,
        createdByAdminUserId: input.createdByAdminUserId ?? null,
        submittedAt: new Date(),
        currentRevisionNumber: 1,
        lastCustomerSeenRevisionNumber: 1,
      });
      await em.persist(rfq).flush();

      const items = input.lines.map((line) => em.create(QuoteRequestItem, { ...line, quoteRequestId: rfq.id }));
      // `specs/199-quote-request-parties/` data-model I-1 — must never fire.
      assertLineCurrencies(rfq.currency, items);
      await em.persist(items).flush();

      const revision = await deps.revisionService.record(
        { rfq, items, actor: { customerAccountId: customer.customerAccountId } },
        em,
      );
      const actor = { customerAccountId: customer.customerAccountId, roleLabel: 'Customer' };
      await deps.eventService.append(
        { quoteRequestId: rfq.id, eventType: 'created', actor, payload: submission.createdPayload, revisionId: revision.id },
        em,
      );
      const announced = submission.submitted(rfq, itemCount);
      const submitted = await deps.eventService.append(
        { quoteRequestId: rfq.id, ...announced, actor, revisionId: revision.id },
        em,
      );
      const notified = {
        change: submission.change,
        sourceEvent: submitted,
        rfq,
        actor: { customerAccountId: customer.customerAccountId },
        // Resolved for the representative kept; a source that left the Organization meanwhile keeps none.
        ...(deps.notificationSides && keptAdminUserId === (deps.keptRepresentative ?? null)
          ? { sides: deps.notificationSides }
          : {}),
      };
      await deps.notificationService.record(em, notified);

      assign = async (adminUserId) => {
        const origin = currentCommandHookOrigin();
        if (origin?.action !== action) {
          throw new Error(
            `[quote_requests] assign is callable only from a beforeCommit hook on '${action}', while it runs: ` +
              'the write it sets the assignee in is committed or not open.',
          );
        }
        await assertAssigneeEligible(deps.assigneeEligibility, adminUserId, rfq.organizationId, 'submission');
        if ((rfq.assignedAdminUserId ?? null) === adminUserId) return;
        await runChild(ctx, makeAssignWithinCreateCommand(rfq, adminUserId, callerSourceOfHookModule(origin.moduleId)));
        // The operator side is the assignee and the representatives (research
        // R-5): fixed when the change is saved, which is now.
        await deps.notificationService.rerecordOperatorSide(em, notified);
      };

      return {
        result: rfq,
        before: null,
        after: {
          status: rfq.status,
          itemCount,
          salesChannelId: rfq.salesChannelId ?? null,
          // `specs/219-quote-base-document/` (FR-040) — the linked source, by id.
          ...(baseQuoteRequestId !== null ? { baseQuoteRequestId } : {}),
          ...(keptAdminUserId !== null ? { assignedAdminUserId: keptAdminUserId } : {}),
        },
      };
    },
  };
}

/** A child Command on the write's transaction; the bus always supplies `run` (never skipped). */
function runChild<T>(ctx: CommandContext, child: Command<T>): Promise<T> {
  if (!ctx.run) throw new Error('[quote_requests] quote_request.create runs on the Command Bus, which supplies ctx.run.');
  return ctx.run(child);
}

/**
 * `quote_request.assign`, inside the buyer's create — the same action and the
 * same state as the operator's assign (`quote-request-admin-commands.ts`), its
 * own audit entry, with the hook's module id as its `callerSource`, as a port
 * caller's code is recorded (issue #2672) — mapped to a valid caller code by
 * {@link callerSourceOfHookModule}, so a module id the bus would refuse does
 * not roll the buyer's submission back. The request is the one this write
 * created, on its `em`: there is no other reader to refuse it to, no version to
 * compare, and its version stays the creation's.
 */
function makeAssignWithinCreateCommand(rfq: QuoteRequest, adminUserId: string, source: string): Command<QuoteRequest> {
  let before: string | null = null;
  return {
    action: 'quote_request.assign',
    objectType: 'quote_request',
    objectId: rfq.id,
    callerSource: source,
    // Buffered with the parent's events: sent once, on the create's commit.
    event: (assigned) => rfqAssignedEvent(assigned, before),
    run: async ({ em }) => {
      const previous = rfq.assignedAdminUserId ?? null;
      before = previous;
      rfq.assignedAdminUserId = adminUserId;
      await em.flush();
      return {
        result: rfq,
        before: { assignedAdminUserId: previous },
        after: { assignedAdminUserId: adminUserId },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// The buyer's other writes (issue #2474)
// ---------------------------------------------------------------------------

/**
 * The request as the buyer's service read it, before any refusal: the row the
 * Command locks is refused with `VERSION_CONFLICT` unless its `version` is
 * still this one (`lockUnchangedRow`), so what the service validated is what
 * the Command writes.
 */
export type QuoteRequestAsRead = Pick<QuoteRequest, 'id' | 'version'>;

/** What the draft edit asks of the world besides its own `em`. */
export interface QuoteRequestDraftEditDeps {
  readonly negotiationPolicy: Pick<NegotiationPolicyService, 'assertProposalsAllowed'>;
}

/** The line rewrite of a draft edit, priced and planned by `RfqService.patchDraft` before the Command runs. */
export interface QuoteRequestDraftRewrite {
  /** The stored lines the rewrite replaces, as read. */
  readonly existingLineIds: readonly string[];
  /** The lines written in their place, in the order the buyer sent them. */
  readonly lines: readonly QuoteRequestItemDraft[];
  /** The stored separators re-anchored to the lines they preceded (a customer body carries none). */
  readonly separatorPlan: SeparatorPlan;
  /** The group a planned separator lands in; a customer rewrite keeps stored groups only. */
  readonly groupIdOf: (group: PlannedLineGroup) => string | null;
}

export interface QuoteRequestDraftEditInput {
  readonly quoteRequest: QuoteRequestAsRead;
  /** The request's owner, whose negotiation lock applies (FR-022, FR-037) — not whoever edits. */
  readonly ownerCustomerAccountId: string;
  /** The body's lines as sent: the proposals the owner's lock is asked about. */
  readonly proposals: Parameters<NegotiationPolicyService['assertProposalsAllowed']>[1];
  /** `undefined` leaves the header note as it is. */
  readonly headerNote: string | null | undefined;
  /** `null` when the body carries no lines. */
  readonly rewrite: QuoteRequestDraftRewrite | null;
}

/**
 * `quote_request.patch_draft` — the buyer's edit of a `Pending` draft no
 * administrator has revised yet (FR-038): the header note and the lines,
 * one revision number further. The entry records that number, as the
 * hand-written one did.
 *
 * Inside the Command, in the order the row lock held them: the row taken
 * `for update` at the version read, the draft guard asked again of what is
 * committed now (threat model T3 — an admin `modify` commits its revision and
 * lines before it appends its event), the owner's negotiation lock asked of
 * the body as sent (T4), then the write. The revision and the `modified`
 * history entry are recorded by `RfqService.patchDraft` after the commit, as
 * before; the edit notifies nobody.
 */
export function makeBuyerPatchDraftCommand(
  deps: QuoteRequestDraftEditDeps,
  input: QuoteRequestDraftEditInput,
): Command<QuoteRequest> {
  const quoteRequestId = input.quoteRequest.id;
  return {
    action: 'quote_request.patch_draft',
    objectType: 'quote_request',
    objectId: quoteRequestId,
    run: async ({ em }) => {
      await lockUnchangedRow(em, input.quoteRequest, { refuseSuperseded: true });
      const rfq = await em.findOneOrFail(QuoteRequest, { id: quoteRequestId });
      const [current] = await em.execute<Array<{ awaiting: boolean }>>(
        `select "awaiting_customer_revision_acceptance" as "awaiting" from "quote_requests" where "id" = ?`,
        [quoteRequestId],
      );
      await assertDraftOpenForCustomer(em, quoteRequestId, current?.awaiting === true);
      await deps.negotiationPolicy.assertProposalsAllowed(input.ownerCustomerAccountId, input.proposals, em);

      if (input.headerNote !== undefined) rfq.headerNote = input.headerNote ?? null;

      const { rewrite } = input;
      if (rewrite) {
        const existing =
          rewrite.existingLineIds.length > 0
            ? await em.find(QuoteRequestItem, { id: { $in: [...rewrite.existingLineIds] } })
            : [];
        await em.remove(existing).flush();
        const items = rewrite.lines.map((line) => em.create(QuoteRequestItem, line));
        // `specs/199-quote-request-parties/` data-model I-1 — must never fire.
        assertLineCurrencies(rfq.currency, items);
        await em.persist(items).flush();
        await writeSeparators(em, quoteRequestId, await loadQuoteSeparators(em, quoteRequestId), rewrite.separatorPlan, rewrite.groupIdOf);
      }

      rfq.currentRevisionNumber += 1;
      rfq.lastCustomerSeenRevisionNumber = rfq.currentRevisionNumber;
      rfq.version += 1;
      await em.flush();

      return { result: rfq, before: null, after: { currentRevisionNumber: rfq.currentRevisionNumber } };
    },
  };
}

/** What the answer to an offer writes through besides its own `em`. */
export interface QuoteRequestAnswerDeps {
  readonly eventService: Pick<RfqEventService, 'append'>;
  readonly notificationService: Pick<RfqNotificationService, 'record'>;
}

export interface QuoteRequestAnswerInput {
  readonly quoteRequest: QuoteRequestAsRead;
  /** The account answering: the request's owner, a colleague who sees it, or its contact across the subtree. */
  readonly customerAccountId: string;
  readonly decision: 'accept' | 'reject';
  readonly reason?: string | undefined;
  /** The revision answered — the one the buyer was shown, checked by `RfqService` before this runs. */
  readonly revisionNumber: number;
  readonly now: Date;
}

/**
 * `quote_request.respond_to_revision` — the buyer accepts the offer (`Approved`)
 * or declines it (`Canceled`), with its two history entries and the records
 * naming the terminal one: they commit together (FR-001). Every refusal is
 * `RfqService.respondToRevision`'s, before this runs; the row is taken `for
 * update` at the version it read. The entry records the decision, the status
 * and the revision answered, as the hand-written one did — never the reason,
 * which the request and its `canceled` entry hold. `rfq.approved.v1` /
 * `rfq.canceled.v1` stay the service's, after the commit.
 */
export function makeBuyerRespondToRevisionCommand(
  deps: QuoteRequestAnswerDeps,
  input: QuoteRequestAnswerInput,
): Command<QuoteRequest> {
  const { decision, reason, now } = input;
  return {
    action: 'quote_request.respond_to_revision',
    objectType: 'quote_request',
    objectId: input.quoteRequest.id,
    run: async ({ em }) => {
      await lockUnchangedRow(em, input.quoteRequest, { refuseSuperseded: true });
      const rfq = await em.findOneOrFail(QuoteRequest, { id: input.quoteRequest.id });
      if (decision === 'accept') {
        rfq.status = 'Approved';
        rfq.approvedAt = now;
      } else {
        rfq.status = 'Canceled';
        rfq.canceledAt = now;
        if (reason) rfq.cancellationReason = reason;
      }
      rfq.awaitingCustomerRevisionAcceptance = false;
      rfq.lastCustomerSeenRevisionNumber = rfq.currentRevisionNumber;
      rfq.version += 1;
      await em.flush();

      const actor = { customerAccountId: input.customerAccountId, roleLabel: 'Customer' };
      const eventType: QuoteRequestEventType =
        decision === 'accept' ? 'customer-accepted-revision' : 'customer-rejected-revision';
      const eventPayload: QuoteRequestEventPayload = { type: eventType, revisionNumber: input.revisionNumber };
      if (decision === 'reject' && reason) eventPayload['reason'] = reason;
      await deps.eventService.append({ quoteRequestId: rfq.id, eventType, actor, payload: eventPayload }, em);
      const terminal = await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: decision === 'accept' ? 'approved' : 'canceled',
          actor,
          payload:
            decision === 'accept'
              ? { type: 'approved', approvedBy: 'customer' }
              : { type: 'canceled', canceledBy: 'customer', reason: reason ?? null },
        },
        em,
      );
      await deps.notificationService.record(em, {
        change: decision === 'accept' ? 'offer_accepted' : 'offer_rejected',
        sourceEvent: terminal,
        rfq,
        actor: { customerAccountId: input.customerAccountId },
      });

      return {
        result: rfq,
        before: null,
        after: { decision, status: rfq.status, revisionNumber: rfq.currentRevisionNumber },
      };
    },
  };
}

/**
 * `quote_request.convert_to_order` — the buyer's basket seeded from an
 * `Approved` request at the agreed prices, for them to check out. Every
 * refusal is `RfqService.convertToOrder`'s, before this runs.
 *
 * The request itself is not written. The basket is `carts`', seeded through
 * its `replaceItemsForCustomer` port by `seed`, which commits on a connection
 * of its own: it is not part of this Command's transaction, which holds the
 * entry alone. `carts` records nothing for the seed — its port says the quote's
 * entry is the record of it — so this is the one entry the conversion has,
 * stating the basket, its size, the quote lines it was seeded from and whether
 * they were consolidated, as the hand-written one did.
 */
export function makeBuyerConvertToOrderCommand(input: {
  readonly quoteRequestId: string;
  readonly seed: (em: EntityManager) => Promise<ConversionAuditFacts>;
}): Command<ConversionAuditFacts> {
  return {
    action: 'quote_request.convert_to_order',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    run: async ({ em }) => {
      const seeded = await input.seed(em);
      return { result: seeded, before: null, after: convertToOrderAuditState(seeded) };
    },
  };
}
