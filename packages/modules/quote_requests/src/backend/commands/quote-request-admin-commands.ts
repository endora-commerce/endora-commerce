import { randomUUID } from 'node:crypto';
import { LockMode, type EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  RFQ_ASSIGNED_EVENT,
  RFQ_CREATED_BY_ADMIN_EVENT,
  isCustomFieldValidationFailure,
  isUuidShape,
  type AdminCreateQuoteRequest,
  type AdminPatchQuoteRequest,
  type CatalogProductReadPort,
  type CustomerAccountReadPort,
  type CustomFieldMerge,
  type CustomFieldValuePort,
  type RfqAssignedEvent,
  type RfqCreatedByAdminEventPayload,
  type SalesRepAssignmentPort,
} from '@endora-commerce/contracts';
import type { Command, CommandEvent } from '@endora-commerce/platform/commands';
import type { EventBase } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { QuoteRequest, type QuoteRequestStatus } from '../entities/quote-request.entity.js';
import { QuoteRequestItem } from '../entities/quote-request-item.entity.js';
import { QuoteRequestItemGroup } from '../entities/quote-request-item-group.entity.js';
import { adminCanSeeOrganization, isPlatformWideScope } from '../services/admin-org-visibility.js';
import type { QuoteVisibility } from '../services/quote-visibility.js';
import { assertAssigneeEligible, type AssigneeEligibility } from '../services/assignee-eligibility.js';
import { operatorLineProducts } from '../services/operator-line-products.js';
import { hasUnpricedLine, quoteIncompleteError, unitPriceText } from '../services/agreed-price.js';
import {
  COMPLETABLE_STATUSES,
  assertLineVariants,
  missingVariantRefusal,
  quoteLineVariantCodes,
} from '../services/quote-line-variants.js';
import { AUTOMATIC_ADMIN_CREATION_NOTE } from '../services/history/constants.js';
import { assertLineCurrencies, channelCurrency } from '../services/line-currency.js';
import type { PartyCandidatesService } from '../services/party-candidates-service.js';
import { createPayer, payerFreezeRefusal, payerFreezes } from '../services/party-rules.js';
import { pairLines } from '../services/line-carry-over.js';
import { storedLineDescription } from '../services/line-description.js';
import { storedBaseQuoteOnShare } from '../services/base-quote-choice.js';
import { referenceColumns } from '../services/reference-price.js';
import { loadQuoteSeparators, writeSeparators } from '../services/quote-separators.js';
import { planSeparators, type SeparatorPlan } from '../services/separator-placement.js';
import { groupingShape, planLineGrouping, type GroupingShapeEntry, type LineGroupingPlan } from '../services/line-grouping.js';
import { LINE_STORAGE_ORDER, loadArrangedQuoteLines } from '../services/line-order.js';
import {
  cancelAuditState,
  lineContentAuditCounts,
  prepareBasketAuditState,
  type ConversionAuditFacts,
} from '../services/quote-request-audit-state.js';
import { raisedOnChannelId } from '../services/raised-on-channel.js';
import { storedReferenceColumns } from '../services/reference-price.js';
import type { RfqEventService } from '../services/rfq-event-service.js';
import type { RfqNotificationService } from '../services/rfq-notification-service.js';
import type { RfqRevisionService } from '../services/rfq-revision-service.js';
import type { RfqService } from '../services/rfq-service.js';
import { lockUnchangedRow, readRowUnderLock } from '../services/transition-lock.js';
import { assertNotSuperseded } from '../services/superseded-guard.js';
import { normaliseShareValidityDays, operatorQuoteStartsUnshared } from '../services/operator-quote-sharing.js';
import type { QuoteLineVisibility } from '../services/admin-product-visibility.js';

/**
 * Issue #1824 (`specs/186-aggregate-ports/` US5) — the operator's writes on a
 * Quote Request as Commands (Principle XIII). The admin routes
 * (`routes.admin.ts`, through `RfqAdminService`) and `quoteRequestCommandPort`
 * build their Command from these factories and run it on the Command Bus, so
 * command hooks and the audit trail see one write path. They replace the
 * service's hand-written `#audit` calls; each Command records the state those
 * calls recorded, and a port caller's `source` as the entry's `callerSource`
 * (issue #2672).
 *
 * **Everything the write announces commits with it** (`transition-lock.ts`,
 * `specs/179-rfq-and-customer-notifications/` FR-001): the history entries,
 * the revision and the notification records are written on the Command's
 * `em`; the domain event is the Command's `event`, dispatched once on commit.
 * What may not be inside is the delivery kick — the caller's, after
 * `CommandBus.run` returned.
 *
 * **The authority step is inside the Command**, as in
 * `negotiation-policy-commands.ts`: the request is read and refused as an
 * unknown id when the operator may not reach its Organization, before
 * anything else is asked or written. Then the route's own order of refusals:
 * status, the caller's expected version, and the row taken `for update` with
 * its version compared (`lockUnchangedRow`).
 *
 * The buyer's writes are not here. Their create-and-submit and submit-again,
 * `quote_request.create` and `.resubmit`, are Commands of their own since
 * issue #1906 (`quote-request-buyer-commands.ts`, declared hookable), and so
 * are `.patch_draft`, `.respond_to_revision` and `.convert_to_order` since
 * issue #2474 (same file, not hookable).
 */

/**
 * Who the write is done as, in the history the buyer and the team read: the
 * administrator (`null` for the system — a worker calling the port under
 * `withSystemScope`) and the label the history shows beside the entry. The
 * audit entry's actor is the Command Bus's, from the ambient tenant context.
 *
 * Spec 202 (security review 3a) — `kind` names the system: the operator's line
 * check reads the system scope only for `kind: 'system'`, never for an
 * administrator id that went missing on the way.
 */
export type QuoteRequestOperator = (
  | { readonly kind: 'admin'; readonly adminUserId: string }
  | { readonly kind: 'system'; readonly adminUserId: null }
) & {
  readonly roleLabel: string | null;
};

/** What every operator write takes besides its own input. */
export interface QuoteRequestWriteOptions {
  readonly operator: QuoteRequestOperator;
  /** The `version` the caller read (`If-Match`, `expectedVersion`); `null` = not compared. */
  readonly expectedVersion: number | null;
  /** The integration that called, recorded as the entry's `callerSource` (`aggregateCommandSourceSchema`, already checked). */
  readonly source?: string | undefined;
  /** Extension input for the command hooks on the action, keyed by module id. */
  readonly extensions?: Readonly<Record<string, unknown>> | undefined;
}

/** What the Commands ask of the world besides their own `em`. */
export interface QuoteRequestAdminCommandDeps {
  readonly salesRepAssignment: Pick<SalesRepAssignmentPort, 'canSeeOrganization'>;
  /** The module's visibility setting (`specs/222-quote-request-visibility/`), beside the reach. */
  readonly quoteVisibility: Pick<QuoteVisibility, 'sees'>;
  readonly rfqService: Pick<RfqService, 'generateBusinessId' | 'lineNames' | 'lineVariantLabels' | 'referencePricesFor'>;
  readonly eventService: Pick<RfqEventService, 'append'>;
  readonly revisionService: Pick<RfqRevisionService, 'record' | 'byNumber' | 'diffRevisions'>;
  readonly notificationService: Pick<RfqNotificationService, 'record'>;
  readonly catalogProducts: Pick<CatalogProductReadPort, 'findByIds' | 'listVariantsByProductIds'>;
  readonly channelMembership: Pick<SalesChannelMembershipPort, 'listChannelsForEntity'>;
  readonly customerAccounts: Pick<CustomerAccountReadPort, 'findById'>;
  /**
   * Issue #1906 — who may be named the request's assignee
   * (`services/assignee-eligibility.ts`); `quote_request.assign` asks it of its target.
   */
  readonly assigneeEligibility: AssigneeEligibility;
  /**
   * Spec 202 (T084, research R-23 decision 2) — `product_visibility_rules`' line check, behind its
   * presence probe: create checks every line, modify the new and variant-changed ones. Required —
   * the module's absence is decided inside it, never by leaving it out.
   */
  readonly productVisibility: Pick<QuoteLineVisibility, 'assertLinesInCategory'>;
  /** Feature 055 — validates and merges custom-field values; absent = values are not written. */
  readonly customFieldValues?: CustomFieldValuePort | undefined;
  /**
   * `specs/192-quote-request-draft-share/` (R-12) — the
   * `quote_requests.default_validity_days` setting; absent = `0`, no deadline.
   */
  readonly resolveDefaultValidityDays?: (() => Promise<number>) | undefined;
  /**
   * `specs/199-quote-request-parties/` (T022 – T025) — the branch's root, payer candidates and
   * preset: the create's membership and payer, and the payer check of the first response.
   */
  readonly partyCandidates: Pick<PartyCandidatesService, 'resolve' | 'contactFacts'>;
  /** Whether the ambient scope reaches every organization. Injectable for the unit test only. */
  readonly isPlatformAdmin?: () => boolean;
}

/**
 * `specs/199-quote-request-parties/` T025 (research R-03, R3-R4) — the operator's first
 * response to a shared request whose payer is not fixed yet (`modify` or `approve`) checks the
 * payer against the branch's candidates now and fixes it. An unshared draft is left to the
 * share; a fixed payer is never checked again.
 */
async function freezePayerOnFirstResponse(deps: QuoteRequestAdminCommandDeps, rfq: QuoteRequest, now: Date): Promise<void> {
  if (!payerFreezes(rfq)) return;
  const parties = await deps.partyCandidates.resolve(rfq.organizationId, rfq.salesChannelId ?? null);
  const refusal = payerFreezeRefusal(
    rfq.payerOrganizationId ?? null,
    parties?.candidates.map((candidate) => candidate.organizationId) ?? [],
  );
  if (refusal) throw refusal;
  rfq.payerFixedAt = now;
}

const notFound = (): HttpError => new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request not found.');

/** Two ids naming the same row: absent and `null` alike, case aside (a UUID reads in either case). */
function sameId(a: string | null, b: string | null): boolean {
  return (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
}

/** What `modify` will store for one body line, decided once for the visibility check and the write. */
export interface PlannedModifiedLine<R> {
  /** The stored row it carries over from: its pair, else the row it is split from, else none. */
  readonly row: R | null;
  /** The variant it is stored with: the body's key, else the row's, else none. */
  readonly variantId: string | null;
  /**
   * Spec 202 (FR-041, FR-042; owner answers 2026-12-02 Q2, Q4) — whether the line is judged
   * against the operator's visibility category: a new line (unpaired — a split-off line or a
   * changed product included) or a paired line whose variant changes. A paired line keeping its
   * variant is not: its quantity and price stay editable and it can be removed.
   */
  readonly checked: boolean;
}

/**
 * Feature 159 (research N-33) and spec 202 (research R-23 decision 2) — each body line of a
 * `modify` against the pairing: the row it carries over from (a paired line's own, or for a line
 * split off a stored line of the same product, that line), the variant it will be stored with,
 * and whether it is checked. `productIds[i]` is the product the line is stored with.
 */
export function planModifiedLines<R extends { id: string; productId: string; variantId?: string | null }>(
  items: ReadonlyArray<{ productId: string; variantId?: string | undefined; splitFromId?: string | undefined }>,
  productIds: readonly string[],
  paired: ReadonlyArray<R | null>,
  existing: readonly R[],
): Array<PlannedModifiedLine<R>> {
  return items.map((line, index) => {
    const pair = paired[index] ?? null;
    const row =
      pair ??
      (line.splitFromId !== undefined
        ? (existing.find((stored) => stored.id === line.splitFromId && stored.productId === productIds[index]) ?? null)
        : null);
    const variantId = line.variantId !== undefined ? line.variantId : (row?.variantId ?? null);
    return { row, variantId, checked: pair === null || !sameId(variantId, pair.variantId ?? null) };
  });
}

/**
 * The caller's options on the Command: the extension input, and `source` as
 * `callerSource`, which the Command Bus records as the entry's own column and
 * never inside the after-state (issue #2672).
 */
function callerOptionsOf(
  options: Pick<QuoteRequestWriteOptions, 'extensions' | 'source'>,
): { extensions?: Readonly<Record<string, unknown>>; callerSource?: string } {
  return {
    ...(options.extensions ? { extensions: options.extensions } : {}),
    ...(options.source !== undefined ? { callerSource: options.source } : {}),
  };
}

function event(eventName: string, payload: Record<string, unknown>): CommandEvent {
  return {
    eventName,
    payload: { eventId: randomUUID(), occurredAt: new Date().toISOString(), ...payload } as EventBase,
  };
}

/**
 * The request the operator may reach and see, on the Command's `em` (threat model C1,
 * Constitution XI): a request outside the operator's organizations, or one the visibility
 * setting hides, answers exactly as an unknown id does, so its existence does not leak.
 */
async function findVisible(
  em: EntityManager,
  deps: Pick<QuoteRequestAdminCommandDeps, 'salesRepAssignment' | 'quoteVisibility' | 'isPlatformAdmin'>,
  operator: QuoteRequestOperator,
  quoteRequestId: string,
): Promise<QuoteRequest> {
  if (!isUuidShape(quoteRequestId)) throw notFound();
  const rfq = await em.findOne(QuoteRequest, { id: quoteRequestId });
  if (!rfq) throw notFound();
  const reach = await adminCanSeeOrganization(
    deps.salesRepAssignment,
    operator.adminUserId,
    rfq.organizationId,
    deps.isPlatformAdmin ?? isPlatformWideScope,
  );
  if (!reach || !(await deps.quoteVisibility.sees(rfq))) throw notFound();
  return rfq;
}

function assertVersion(rfq: QuoteRequest, expectedVersion: number | null): void {
  if (expectedVersion !== null && rfq.version !== expectedVersion) {
    throw new HttpError(409, ERROR_CODES.VERSION_CONFLICT, 'Quote Request was updated concurrently.');
  }
}

/** The 422 every admin custom-field write answers, from `custom_fields`' validation failure. */
function customFieldRefusal(err: unknown): unknown {
  if (isCustomFieldValidationFailure(err)) {
    return new HttpError(
      422,
      ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
      'One or more custom fields are invalid.',
      err.errors.map((e) => ({ path: e.field, issue: e.message })),
    );
  }
  return err;
}

// ---------------------------------------------------------------------------
// quote_request.approve
// ---------------------------------------------------------------------------

/**
 * `quote_request.approve` — a `Pending` request whose every line is priced.
 * Approving is what lets the buyer order, at the agreed prices, so an unpriced
 * line is refused (`409 QUOTE_INCOMPLETE`): which price it would be sold at is
 * a commercial decision the operator makes by pricing the line (`modify`).
 */
export function makeApproveQuoteRequestCommand(
  deps: QuoteRequestAdminCommandDeps,
  input: QuoteRequestWriteOptions & { quoteRequestId: string; note?: string | undefined },
): Command<QuoteRequest> {
  return {
    action: 'quote_request.approve',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...callerOptionsOf(input),
    event: (rfq) => event('rfq.approved.v1', { rfqId: rfq.id }),
    run: async ({ em }) => {
      const { operator } = input;
      const rfq = await findVisible(em, deps, operator, input.quoteRequestId);
      // `specs/219-quote-base-document/` (FR-054) — after visibility, before the status.
      assertNotSuperseded(rfq);
      if (rfq.status !== 'Pending') {
        throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request is not pending approval.');
      }
      assertVersion(rfq, input.expectedVersion);
      const lines = await em.find(QuoteRequestItem, { quoteRequestId: rfq.id }, { orderBy: LINE_STORAGE_ORDER });
      if (hasUnpricedLine(lines)) throw quoteIncompleteError();
      const variantMissing = await missingVariantRefusal(deps.catalogProducts, { lines });
      if (variantMissing) throw variantMissing;
      await lockUnchangedRow(em, rfq, { refuseSuperseded: true });
      await freezePayerOnFirstResponse(deps, rfq, new Date());

      rfq.status = 'Approved';
      rfq.approvedAt = new Date();
      rfq.awaitingCustomerRevisionAcceptance = false;
      // The operator who approved handles it; the system keeps the assignee.
      rfq.assignedAdminUserId = operator.adminUserId ?? rfq.assignedAdminUserId ?? null;
      rfq.version += 1;
      await em.flush();

      const actor = { adminUserId: operator.adminUserId, roleLabel: operator.roleLabel };
      const note = input.note;
      if (note && note.trim().length > 0) {
        await deps.eventService.append(
          { quoteRequestId: rfq.id, eventType: 'note-added', actor, payload: { type: 'note-added', note } },
          em,
        );
      }
      const evt = await deps.eventService.append(
        { quoteRequestId: rfq.id, eventType: 'approved', actor, payload: { type: 'approved', approvedBy: 'admin' } },
        em,
      );
      await deps.notificationService.record(em, { change: 'approved', sourceEvent: evt, rfq, actor: null });

      return {
        result: rfq,
        before: { status: 'Pending' },
        after: { status: 'Approved' },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// quote_request.cancel
// ---------------------------------------------------------------------------

/**
 * `quote_request.cancel` — a `Pending` or `Created from admin` request. The
 * reason is stored on the request and its `canceled` history entry; the audit
 * entry says only whether one was given (D-288).
 */
export function makeCancelQuoteRequestCommand(
  deps: QuoteRequestAdminCommandDeps,
  input: QuoteRequestWriteOptions & { quoteRequestId: string; reason?: string | undefined },
): Command<QuoteRequest> {
  const reason = input.reason;
  return {
    action: 'quote_request.cancel',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...callerOptionsOf(input),
    event: (rfq) => event('rfq.canceled.v1', { rfqId: rfq.id, reason: reason ?? null }),
    run: async ({ em }) => {
      const { operator } = input;
      const rfq = await findVisible(em, deps, operator, input.quoteRequestId);
      assertNotSuperseded(rfq);
      if (rfq.status !== 'Pending' && rfq.status !== 'Created from admin') {
        throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request cannot be canceled in its current state.');
      }
      assertVersion(rfq, input.expectedVersion);
      await lockUnchangedRow(em, rfq, { refuseSuperseded: true });

      rfq.status = 'Canceled';
      rfq.canceledAt = new Date();
      rfq.awaitingCustomerRevisionAcceptance = false;
      if (reason) rfq.cancellationReason = reason;
      rfq.assignedAdminUserId = operator.adminUserId ?? rfq.assignedAdminUserId ?? null;
      rfq.version += 1;
      await em.flush();

      const evt = await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: 'canceled',
          actor: { adminUserId: operator.adminUserId, roleLabel: operator.roleLabel },
          payload: { type: 'canceled', canceledBy: 'admin', reason: reason ?? null },
        },
        em,
      );
      // `specs/192-quote-request-draft-share/` (FR-005, amendment R-A1) — a
      // quote the customer cannot see is cancelled without telling them. The
      // event is emitted for unshared quotes too — a customer-facing subscriber
      // must check `sharedWithCustomer`.
      if (rfq.sharedWithCustomer) {
        await deps.notificationService.record(em, { change: 'canceled', sourceEvent: evt, rfq, actor: null });
      }

      return { result: rfq, before: null, after: cancelAuditState(reason) };
    },
  };
}

// ---------------------------------------------------------------------------
// quote_request.assign
// ---------------------------------------------------------------------------

/**
 * `quote_request.assign` — the request's handling administrator; `null`
 * clears it (a port caller only: the route's body requires an id). An
 * internal-side claim, informational: who sees a request is decided per
 * Organization, never by this. Notifies nobody.
 *
 * Issue #1906 — a named target must pass the one assignee rule (active, holds
 * `rfqs:handle`, reaches the request's Organization), else
 * `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` before the row is taken or anything written.
 * Clearing is always allowed.
 */
/**
 * `rfq.assigned.v1` (`specs/209-quote-led-crm/` A-1, FR-017) — ids only, in-process, not offered
 * to webhooks; `undefined` for a no-op (the assignee did not change), so nothing is sent.
 */
export function rfqAssignedEvent(rfq: QuoteRequest, previousAdminUserId: string | null): CommandEvent | undefined {
  const assignedAdminUserId = rfq.assignedAdminUserId ?? null;
  if (assignedAdminUserId === previousAdminUserId) return undefined;
  const payload: RfqAssignedEvent = {
    eventId: randomUUID(),
    occurredAt: new Date().toISOString(),
    rfqId: rfq.id,
    organizationId: rfq.organizationId,
    assignedAdminUserId,
    previousAdminUserId,
  };
  return { eventName: RFQ_ASSIGNED_EVENT, payload: payload as EventBase };
}

export function makeAssignQuoteRequestCommand(
  deps: QuoteRequestAdminCommandDeps,
  input: QuoteRequestWriteOptions & { quoteRequestId: string; adminUserId: string | null },
): Command<QuoteRequest> {
  let previous: string | null = null;
  return {
    action: 'quote_request.assign',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...callerOptionsOf(input),
    event: (rfq) => rfqAssignedEvent(rfq, previous),
    run: async ({ em }) => {
      const rfq = await findVisible(em, deps, input.operator, input.quoteRequestId);
      assertVersion(rfq, input.expectedVersion);
      if (input.adminUserId !== null) {
        await assertAssigneeEligible(deps.assigneeEligibility, input.adminUserId, rfq.organizationId);
      }
      await lockUnchangedRow(em, rfq);
      const previousAssignee = rfq.assignedAdminUserId ?? null;
      previous = previousAssignee;
      rfq.assignedAdminUserId = input.adminUserId;
      rfq.version += 1;
      await em.flush();
      return {
        result: rfq,
        before: { assignedAdminUserId: previousAssignee },
        after: { assignedAdminUserId: input.adminUserId },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// quote_request.complete_line_variant
// ---------------------------------------------------------------------------

/**
 * `quote_request.complete_line_variant` (issue #3558) — sets the variant of one line that has none,
 * or whose variant is gone. It is not a renegotiation: the agreed price, the quantity, the status
 * and the revision stay, and the customer is not asked again. A line whose variant can still be
 * ordered is refused (`409 QUOTE_LINE_HAS_VARIANT`): changing it goes through `quote_request.modify`.
 *
 * `expiresInDays` may move the deadline to a later date with it, never to an earlier one. The customer
 * is told once, when the last missing variant is set, and only if they were waiting and can go on.
 */
export function makeCompleteLineVariantCommand(
  deps: QuoteRequestAdminCommandDeps,
  input: QuoteRequestWriteOptions & { quoteRequestId: string; itemId: string; variantId: string; expiresInDays?: number },
): Command<QuoteRequest> {
  return {
    action: 'quote_request.complete_line_variant',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...callerOptionsOf(input),
    run: async ({ em }) => {
      const { operator } = input;
      const rfq = await findVisible(em, deps, operator, input.quoteRequestId);
      // The expiry sweep may have run since the operator opened the quote: the locked row's status
      // answers before its version, so they read why, not that something changed.
      const locked = await readRowUnderLock(em, rfq.id, 'update');
      if (locked?.status === 'Expired') {
        throw new HttpError(
          410,
          ERROR_CODES.RFQ_EXPIRED,
          'The quote has expired and can no longer be completed. The customer can submit the request again.',
          { code: 'operator' },
        );
      }
      assertNotSuperseded(rfq);
      if (!COMPLETABLE_STATUSES.has(rfq.status)) {
        throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request is closed.');
      }
      assertVersion(rfq, input.expectedVersion);
      await lockUnchangedRow(em, rfq, { refuseSuperseded: true });
      const line = isUuidShape(input.itemId)
        ? await em.findOne(QuoteRequestItem, { id: input.itemId, quoteRequestId: rfq.id })
        : null;
      if (!line) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Quote Request line not found.');
      if (!(await quoteLineVariantCodes(deps.catalogProducts, [line])).has(line.id)) {
        throw new HttpError(409, ERROR_CODES.QUOTE_LINE_HAS_VARIANT, 'The line needs no variant. Change it by revising the quote.');
      }
      await deps.productVisibility.assertLinesInCategory(operator, [
        { productId: line.productId, variantId: input.variantId, path: 'variantId' },
      ]);
      const [product] = await deps.catalogProducts.findByIds([line.productId]);
      await assertLineVariants(deps.catalogProducts, [{ product: product!, variantId: input.variantId }]);

      const now = Date.now();
      const auditState = () => ({
        itemId: line.id,
        productId: line.productId,
        productName: line.productName,
        variantId: line.variantId ?? null,
        expiresAt: rfq.expiresAt?.toISOString() ?? null,
      });
      const before = auditState();
      line.variantId = input.variantId;
      line.variantLabel =
        (await deps.rfqService.lineVariantLabels([input.variantId], rfq.salesChannelId ?? null, null)).get(input.variantId) ?? null;
      if (input.expiresInDays !== undefined) {
        const next = new Date(now + input.expiresInDays * 86_400_000);
        if (!rfq.expiresAt || next.getTime() <= rfq.expiresAt.getTime()) {
          throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, 'The validity date can only be moved to a later date.', {
            field: 'expiresInDays',
          });
        }
        rfq.expiresAt = next;
      }
      rfq.version += 1;
      await em.flush();
      const after = auditState();
      const completed = await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: 'variant-completed',
          actor: { adminUserId: operator.adminUserId, roleLabel: operator.roleLabel },
          payload: {
            type: 'variant-completed',
            productName: line.productName,
            ...(before.expiresAt !== after.expiresAt ? { validity: { before: before.expiresAt, after: after.expiresAt } } : {}),
          },
        },
        em,
      );
      // One message for the whole quote, to a customer who was told to wait and can now go on: a
      // quote past its date still cannot be ordered, so it announces nothing.
      const waiting = rfq.sharedWithCustomer && (rfq.status === 'Approved' || rfq.awaitingCustomerRevisionAcceptance);
      if (waiting && (!rfq.expiresAt || rfq.expiresAt.getTime() > now)) {
        const lines = await em.find(QuoteRequestItem, { quoteRequestId: rfq.id });
        if ((await quoteLineVariantCodes(deps.catalogProducts, lines)).size === 0) {
          await deps.notificationService.record(em, { change: 'variant_completed', sourceEvent: completed, rfq, actor: null });
        }
      }
      return { result: rfq, before, after };
    },
  };
}

// ---------------------------------------------------------------------------
// quote_request.custom_fields.update
// ---------------------------------------------------------------------------

/**
 * `quote_request.custom_fields.update` — the request's custom-field values
 * alone (`quoteRequestCommandPort.setCustomFieldValues`). The admin route
 * carries values on `quote_request.modify`, which also records a revision and
 * asks the buyer to accept it; a server-side caller setting a value does
 * neither, hence an action of its own.
 *
 * The caller's `merge` runs on a **copy** of the bag between this Command's
 * load and its write, under the row lock; the owner does not validate (the
 * caller calls `validateAndMerge` inside it). A throwing merge writes nothing.
 * A merge that changes nothing is not a write: no version bump, no entry.
 */
export function makeSetQuoteRequestCustomFieldValuesCommand(
  input: QuoteRequestWriteOptions &
    Pick<QuoteRequestAdminCommandDeps, 'salesRepAssignment' | 'quoteVisibility' | 'isPlatformAdmin'> & {
      quoteRequestId: string;
      merge: CustomFieldMerge;
    },
): Command<QuoteRequest> {
  return {
    action: 'quote_request.custom_fields.update',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...callerOptionsOf(input),
    run: async ({ em }) => {
      const rfq = await findVisible(em, input, input.operator, input.quoteRequestId);
      assertVersion(rfq, input.expectedVersion);
      await lockUnchangedRow(em, rfq);
      const current = { ...(rfq.customFieldValues ?? {}) };
      const next = await input.merge({ ...current });
      const changed = changedKeys(current, next);
      if (changed.length === 0) return { result: rfq, skipAudit: true };
      rfq.customFieldValues = next;
      rfq.version += 1;
      await em.flush();
      return { result: rfq, before: null, after: { changedCustomFields: changed } };
    },
  };
}

/** The keys whose value differs between two bags (added, removed or changed), sorted. */
function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])).sort();
}

// ---------------------------------------------------------------------------
// quote_request.modify (US3) — also edits a `Created from admin` request (US4)
// ---------------------------------------------------------------------------

/**
 * `quote_request.modify` — the operator's revision of a `Pending` or
 * `Created from admin` request: one new revision, which the buyer is asked to
 * accept, its `modified` history entry and the buyer's notification records.
 */
export function makeModifyQuoteRequestCommand(
  deps: QuoteRequestAdminCommandDeps,
  input: QuoteRequestWriteOptions & { quoteRequestId: string; body: AdminPatchQuoteRequest },
): Command<QuoteRequest> {
  const { body } = input;
  return {
    action: 'quote_request.modify',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    ...callerOptionsOf(input),
    event: (rfq) => event('rfq.modified.v1', { rfqId: rfq.id, revisionNumber: rfq.currentRevisionNumber }),
    run: async ({ em }) => {
      const { operator } = input;
      const rfq = await findVisible(em, deps, operator, input.quoteRequestId);
      assertNotSuperseded(rfq);
      if (rfq.status !== 'Pending' && rfq.status !== 'Created from admin') {
        throw new HttpError(409, ERROR_CODES.RFQ_NOT_QUOTED, 'Quote Request is not editable.');
      }
      assertVersion(rfq, input.expectedVersion);
      await lockUnchangedRow(em, rfq, { refuseSuperseded: true });
      await freezePayerOnFirstResponse(deps, rfq, new Date());

      // Research R7 — a validity change is recorded on the event, since no
      // revision snapshot carries `expiresAt`.
      const recorded: {
        validity?: { before: string | null; after: string | null };
        validityDays?: { before: number | null; after: number | null };
      } = {};
      // Feature 159 — the grouping's shape before and after, for the audit entry
      // (FR-081); set only when the body rewrites the lines.
      let groupingAudit: { before: GroupingShapeEntry[]; after: GroupingShapeEntry[] } | null = null;
      // Spec 208 (data-model §1.6) — counts only: no title or description enters the audit state.
      const storedSeparators = await loadQuoteSeparators(em, rfq.id);
      const countsBefore = lineContentAuditCounts(
        storedSeparators,
        await em.find(QuoteRequestItem, { quoteRequestId: rfq.id }),
      );

      if (body.headerNote !== undefined) rfq.headerNote = body.headerNote ?? null;

      // Feature 055 — validate + merge custom-field values (host owns the write).
      if (body.customFieldValues !== undefined && deps.customFieldValues) {
        try {
          rfq.customFieldValues = await deps.customFieldValues.validateAndMerge(
            'quote_request',
            rfq.customFieldValues ?? {},
            body.customFieldValues,
          );
        } catch (err) {
          throw customFieldRefusal(err);
        }
      }

      if (body.items) {
        // In display order — the order the operator saw, which the pairing's
        // last rule (by order) relies on — with the stored groups.
        const { lines: existing, groups: storedGroups } = await loadArrangedQuoteLines(em, rfq.id);
        // Feature 146, FR-034 (research R5.1, R5.2) — a body line is the stored
        // row its `id` names (same product only), else the row the R6 rule
        // pairs it with. A paired line keeps what the rep did not change:
        // packaging unit, product name snapshot, the customer's proposal and the
        // stored reference; variant and note too, unless the body carries the
        // key (`lineNote: null` clears). A new line has no packaging unit and no
        // reference — `modify` never prices a line.
        // Feature 159 (research N-32) — a line without an id pairs with a row
        // of the group it names (an existing group, by its id) and of its
        // quantity first: one product may sit on several lines.
        const storedIdOfKey = new Map((body.groups ?? []).flatMap((group) => (group.id ? [[group.key, group.id]] : [])));
        const { paired } = pairLines(
          existing,
          body.items.map((line) => ({
            id: line.id,
            productId: line.productId,
            variantId: line.variantId,
            quantity: line.quantity,
            groupId:
              body.groups === undefined
                ? undefined
                : line.groupKey == null
                  ? null
                  : storedIdOfKey.get(line.groupKey),
          })),
          'admin',
        );
        // Spec 202 (FR-041, FR-042, FR-088; Q2, Q4; research R-23 decision 2) — after the
        // pairing, before the catalogue is read and before anything is removed: a new line, or a
        // paired line whose variant changes, is refused when the variant it will be stored with is
        // outside the operator's visibility category. Before the catalogue, so a missing or archived
        // product the operator may not see answers as a hidden one does, never 404/409 naming it.
        // The body's ids are the stored spelling (lower-cased at parse, `canonicalUuidSchema`).
        const productIds = body.items.map((line) => line.productId);
        const planned = planModifiedLines(body.items, productIds, paired, existing);
        await deps.productVisibility.assertLinesInCategory(
          operator,
          planned.flatMap((line, index) =>
            line.checked ? [{ productId: productIds[index]!, variantId: line.variantId, path: `items.${index}` }] : [],
          ),
        );
        // Feature 163, P-3 = A / P-3b = A — an archived product is refused,
        // and the operator is told why (`409 PRODUCT_ARCHIVED`): a line the
        // check above let through, or a stored line it does not judge.
        const productById = operatorLineProducts(await deps.catalogProducts.findByIds(productIds), productIds);
        // Issue #3558 — a variant this body names must be the product's. A line without one is
        // stored and completed on the quote; the share, the approval and the order refuse it.
        await assertLineVariants(
          deps.catalogProducts,
          planned.flatMap((line, index) =>
            line.checked ? [{ product: productById.get(productIds[index]!)!, variantId: line.variantId }] : [],
          ),
          { allowMissing: true },
        );
        // Feature 159 (research R-8, R-14) — the grouping travels with the line
        // rewrite: planned before anything is written (a foreign group id is
        // refused here), then written under this lock and flush.
        const plan = planLineGrouping({
          storedGroups,
          body: { groups: body.groups, items: body.items },
          pairedRows: paired,
        });
        // Spec 208 (research R-3) — the separators are planned before anything
        // is written, so a refused one (`400` at `separators.<i>.<field>`)
        // stores nothing; a body without `separators` re-anchors the stored
        // ones, a group it deletes sending its separators to the ungrouped end.
        const separatorPlan: SeparatorPlan = planSeparators({
          storedGroups,
          storedLines: existing,
          storedSeparators,
          pairedRows: paired,
          grouping: plan,
          body: { groups: body.groups, separators: body.separators },
        });
        groupingAudit = { before: groupingShape(storedGroups, existing.map((row) => row.groupId)), after: plan.after };
        await em.remove(existing).flush();
        const groupIds = await writeLineGroups(em, rfq.id, storedGroups, plan);
        const items: QuoteRequestItem[] = [];
        // Issue #303, `specs/199-quote-request-parties/` FR-020 — every line, a new one
        // too, takes the request's stored document currency.
        const lineCurrency = rfq.currency;
        // Feature 163 (FR-017 d, N2) — a line the operator adds is named at the
        // request channel's default language; a stored line keeps its snapshot.
        const lineNames = await deps.rfqService.lineNames([...productById.values()], rfq.salesChannelId ?? null, null);
        const variantLabels = await deps.rfqService.lineVariantLabels(
          planned.map((line) => line.variantId),
          rfq.salesChannelId ?? null,
          null,
        );
        for (const [index, lineInput] of body.items.entries()) {
          const product = productById.get(lineInput.productId)!;
          // Feature 159 (research N-33) — a new line split off a stored line of
          // this quote takes what that line carries beyond the body (variant,
          // packaging unit, proposal, note, currency, reference); the stored
          // line itself stays paired with the line it still is. Planned once,
          // above, so the line is stored with the variant it was checked on.
          const { row, variantId } = planned[index]!;
          items.push(
            em.create(QuoteRequestItem, {
              quoteRequestId: rfq.id,
              productId: product.id,
              productName: row?.productName ?? (lineNames.get(product.id) || product.name),
              productSlug: product.slug,
              variantId,
              variantLabel:
                (row !== null && (row.variantId ?? null) === variantId ? row.variantLabel : null) ??
                (variantId !== null ? variantLabels.get(variantId) : null) ??
                null,
              quantity: lineInput.quantity,
              packagingUnitName: row?.packagingUnitName ?? null,
              packagingUnitBaseQuantity: row?.packagingUnitBaseQuantity ?? null,
              // Feature 155 (analyze F14) — the resolved unit travels with its
              // snapshot; an operator never sends one, a new line has none.
              packagingUnitId: row?.packagingUnitId ?? null,
              desiredUnitPrice: row?.desiredUnitPrice ?? null,
              agreedUnitPrice:
                lineInput.agreedUnitPrice !== undefined && lineInput.agreedUnitPrice !== null
                  ? unitPriceText(lineInput.agreedUnitPrice)
                  : null,
              lineNote: lineInput.lineNote !== undefined ? lineInput.lineNote : (row?.lineNote ?? null),
              // Spec 208 (FR-001, R-1) — as `lineNote`: an absent key keeps the
              // paired (or split-from) line's description.
              lineDescription:
                lineInput.lineDescription !== undefined
                  ? (storedLineDescription(lineInput.lineDescription) ?? null)
                  : (row?.lineDescription ?? null),
              lineCurrency,
              ...(row !== null
                ? storedReferenceColumns(row)
                : { referenceUnitPrice: null, referenceCurrency: null, referenceCapturedAt: null }),
              groupId: groupIds(plan.lines[index]!.group),
              position: plan.lines[index]!.position,
            }),
          );
        }
        // `specs/199-quote-request-parties/` data-model I-1 — must never fire.
        assertLineCurrencies(rfq.currency, items);
        await em.persist(items).flush();
        await writeSeparators(em, rfq.id, storedSeparators, separatorPlan, groupIds);
      }

      rfq.currentRevisionNumber += 1;
      rfq.awaitingCustomerRevisionAcceptance = true;
      rfq.assignedAdminUserId = operator.adminUserId ?? rfq.assignedAdminUserId ?? null;
      if (body.expiresInDays !== undefined && !rfq.sharedWithCustomer) {
        // `specs/192-quote-request-draft-share/` (research R-10) — the days are
        // applied when the quote is shared; no date is written before that.
        const before = rfq.shareValidityDays ?? null;
        rfq.shareValidityDays = normaliseShareValidityDays(body.expiresInDays);
        if (before !== rfq.shareValidityDays) recorded.validityDays = { before, after: rfq.shareValidityDays };
      } else if (body.expiresInDays !== undefined) {
        // Owner decision of 2026-11-24 (`specs/192-quote-request-draft-share/`):
        // `0` or empty means no deadline on a shared quote too — never
        // "expires now". An operator closes an offer by cancelling it.
        const days = normaliseShareValidityDays(body.expiresInDays);
        const before = rfq.expiresAt?.toISOString() ?? null;
        rfq.expiresAt = days === null ? null : new Date(Date.now() + days * 86_400_000);
        const after = rfq.expiresAt?.toISOString() ?? null;
        if (before !== after) recorded.validity = { before, after };
      }
      rfq.version += 1;
      await em.flush();

      // FR-001 — the revision, the `modified` entry naming it and the records
      // naming that entry commit with the lines they describe.
      // Feature 159 — the revision records the lines in display order.
      const items = (await loadArrangedQuoteLines(em, rfq.id)).lines;
      const previousRevision = await deps.revisionService.byNumber(rfq.id, rfq.currentRevisionNumber - 1);
      const revision = await deps.revisionService.record(
        {
          rfq,
          items,
          actor: { adminUserId: operator.adminUserId },
          previousRevisionId: previousRevision?.id ?? null,
        },
        em,
      );
      const diff = previousRevision
        ? deps.revisionService.diffRevisions({
            beforeHeaderNote: previousRevision.headerNoteSnapshot ?? null,
            afterHeaderNote: rfq.headerNote ?? null,
            beforeItems: previousRevision.itemsSnapshot,
            afterItems: revision.itemsSnapshot,
          })
        : [];
      const evt = await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: 'modified',
          actor: { adminUserId: operator.adminUserId, roleLabel: operator.roleLabel },
          payload: { type: 'modified', diff, ...recorded },
          revisionId: revision.id,
        },
        em,
      );
      // `specs/192-quote-request-draft-share/` (FR-005, amendment R-A1) — an
      // edit of a quote the customer cannot see is the operators' alone. The
      // event is emitted for unshared quotes too — a customer-facing subscriber
      // must check `sharedWithCustomer`.
      if (rfq.sharedWithCustomer) {
        await deps.notificationService.record(em, { change: 'revised', sourceEvent: evt, rfq, actor: null });
      }

      return {
        result: rfq,
        before: { ...(groupingAudit ? { groups: groupingAudit.before } : {}), ...countsBefore },
        after: {
          currentRevisionNumber: rfq.currentRevisionNumber,
          status: rfq.status,
          ...(groupingAudit ? { groups: groupingAudit.after } : {}),
          ...lineContentAuditCounts(await loadQuoteSeparators(em, rfq.id), items),
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// quote_request.prepare_customer_basket (issue #170)
// ---------------------------------------------------------------------------

/**
 * `quote_request.prepare_customer_basket` — the operator puts an `Approved`
 * request's lines into the basket of its contact, at the agreed prices, for
 * them to check out (issue #2474: a Command, not hookable). Every refusal —
 * reach, status, the contact being a member of the branch — is
 * `RfqAdminService.prepareCustomerBasket`'s, before this runs.
 *
 * As the buyer's `quote_request.convert_to_order`: the request is not written,
 * and the basket is `carts`', seeded by `seed` through its port, which commits
 * on a connection of its own: not part of this Command's transaction, which
 * holds the entry alone.
 * The entry states the basket, its size, the quote lines it was seeded from and
 * whether they were consolidated — never the customer, the request's tenant
 * anchor (D-288).
 */
export function makePrepareCustomerBasketCommand(input: {
  readonly quoteRequestId: string;
  readonly customerAccountId: string;
  readonly seed: (em: EntityManager) => Promise<ConversionAuditFacts>;
}): Command<ConversionAuditFacts> {
  return {
    action: 'quote_request.prepare_customer_basket',
    objectType: 'quote_request',
    objectId: input.quoteRequestId,
    run: async ({ em }) => {
      const seeded = await input.seed(em);
      return {
        result: seeded,
        before: null,
        after: prepareBasketAuditState({ ...seeded, customerAccountId: input.customerAccountId }),
      };
    },
  };
}

// ---------------------------------------------------------------------------
// quote_request.create_on_behalf (US4)
// ---------------------------------------------------------------------------

/**
 * Feature 163 (T155 §1.5c, owner decision 2026-10-29 "A") — the channel an
 * operator's on-behalf request is raised on: the one the body names, else the
 * one the admin request resolved (the resolver's step-4 system default, or
 * `X-Sales-Channel`); `null` outside a request scope. One answer for the check,
 * the stored row and the warnings, so they cannot speak about two channels.
 */
export function onBehalfChannelId(body: Pick<AdminCreateQuoteRequest, 'salesChannelId'>): string | null {
  return body.salesChannelId ?? raisedOnChannelId();
}

/**
 * `quote_request.create_on_behalf` — a request an operator prepares for a
 * customer of an Organization: status `Created from admin`, revision 1, its
 * `created` entry and the automatic note. It starts unshared
 * (`specs/192-quote-request-draft-share/`, FR-001): the buyer's `prepared`
 * notification belongs to the share, not here. Every refusal comes before anything is numbered or written.
 * Announces `rfq.created_by_admin.v1` — never `rfq.created.v1`, which is the
 * customer's own submission.
 */
export function makeCreateOnBehalfCommand(
  deps: QuoteRequestAdminCommandDeps,
  input: Omit<QuoteRequestWriteOptions, 'expectedVersion'> & {
    body: AdminCreateQuoteRequest;
    /**
     * `specs/199-quote-request-parties/` FR-016 (PQ-2 = B) — set by `quoteRequestCommandPort`
     * only: a branch with several payer links and no payer named gets a draft with an empty
     * payer instead of `422 RFQ_PAYER_REQUIRED`. The admin route never sets it.
     */
    allowEmptyPayer?: boolean;
  },
): Command<QuoteRequest> {
  const { body, operator } = input;
  // The new request's id, drawn here so the Command names its object up front.
  const quoteRequestId = randomUUID();
  return {
    action: 'quote_request.create_on_behalf',
    objectType: 'quote_request',
    objectId: quoteRequestId,
    ...callerOptionsOf(input),
    event: (rfq) =>
      event(RFQ_CREATED_BY_ADMIN_EVENT, {
        rfqId: rfq.id,
        organizationId: rfq.organizationId,
        adminUserId: operator.adminUserId,
        // Handed on as it came: this module validates its shape and reads nothing in it.
        origin: body.origin ?? null,
        // `specs/219-quote-base-document/` FR-042 — the base, as stored; absent without one.
        ...(rfq.baseQuoteRequestId ? { baseQuoteRequestId: rfq.baseQuoteRequestId } : {}),
      } satisfies RfqCreatedByAdminEventPayload),
    run: async ({ em }) => {
      // Visibility on the target organization: only a sales representative is
      // narrowed (issue #957).
      const reach = await adminCanSeeOrganization(
        deps.salesRepAssignment,
        operator.adminUserId,
        body.organizationId,
        deps.isPlatformAdmin ?? isPlatformWideScope,
      );
      if (!reach) throw new HttpError(403, ERROR_CODES.FORBIDDEN, 'Not authorized for this organization.');

      // `specs/219-quote-base-document/` T018 (FR-003, FR-009, research R-08) — a quote based on
      // another: the base read under `for share`, so a branch change of it waits for this write
      // and sees the link; every check before anything is written.
      const derivation = body.baseQuoteRequestId === undefined ? null : await readDerivationBase(em, deps, operator, body);

      // `specs/199-quote-request-parties/` FR-004 (contracts/admin-api.md §1, research R-07) —
      // the contact is a live account of the branch, or of the root of its tree: one without
      // roll-up too, which the share refuses later (FR-004b). Anything else — an account of an
      // Organization between them, of another branch, a deleted or blocked one, an unknown id
      // or an unknown branch — answers one 404, so the reply tells nothing about which.
      // The account is read under the system scope (`contactFacts`): a representative who reaches
      // the branch only must still find its head office's accounts (fix round, blocker 1).
      const parties = await deps.partyCandidates.resolve(body.organizationId, onBehalfChannelId(body));
      const eligibility =
        parties === null
          ? 'not_member'
          : (await deps.partyCandidates.contactFacts(body.customerAccountId, body.organizationId)).eligibility;
      if (parties === null || (eligibility !== 'eligible' && eligibility !== 'no_rollup')) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer does not belong to the organization or its head office.');
      }

      // Feature 163 (T155 §1.5c, security review M1, owner decision 2026-10-29 "A")
      // — the request is raised on the channel the operator names, else on the one
      // the admin's own request resolved (the resolver's step-4 system default, or
      // `X-Sales-Channel`), and **either way** that channel must be one of the
      // Organization's active channels: the ones its members may shop on, and the
      // set the create screen offers. The server is the sole enforcer, so omitting
      // the id is not a way around the check. Exactly that channel — a stale,
      // foreign or inactive id is refused, never replaced by another. No channel at
      // all (no request scope: a worker calling the port) is refused as well:
      // there is no "no-channel" quote request (Constitution XII), and on the HTTP
      // route the resolver always answers one.
      const channelId = onBehalfChannelId(body);
      if (channelId === null) {
        throw new HttpError(
          422,
          ERROR_CODES.RFQ_SALES_CHANNEL_NOT_ALLOWED,
          'No sales channel to raise this quote request on: name salesChannelId.',
          { code: 'no_channel' },
        );
      }
      const channels = await deps.channelMembership.listChannelsForEntity('organization', body.organizationId);
      if (!channels.some((c) => c.id === channelId && c.active)) {
        throw new HttpError(
          422,
          ERROR_CODES.RFQ_SALES_CHANNEL_NOT_ALLOWED,
          "This sales channel is not one of the organization's active sales channels.",
        );
      }

      // `specs/199-quote-request-parties/` FR-001, FR-016 (research R-07) — a named payer must be
      // a current candidate; none named takes the preset. With several payer links there is no
      // preset: the route refuses, the command port stores an empty payer (PQ-2 = B).
      const payer = createPayer(body.payerOrganizationId, parties, { allowEmpty: input.allowEmptyPayer === true });
      if ('refusal' in payer) throw payer.refusal;

      // **Neither scoping axis is applied to these lines, and that is the
      // decision rather than the gap.** `RfqService.createForCustomer` filters by
      // `isProductVisibleTo` (issue #227) and by the request's channel assortment
      // (issue #259); this path filters by neither. It is an operator surface:
      // the operator names the organisation, the customer and the lines, having
      // chosen them from an admin catalogue that shows the whole assortment, so
      // there is no buyer whose audience could answer. The caller's gate —
      // `quote_requests:write` on the route, the caller's own on the port — is
      // the enforcement, exactly as `quick_order`'s `'unrestricted'` import arm
      // says of itself. One exception, by owner decisions P-3 = A and P-3b = A
      // (feature 163): an archived product is refused, with `409 PRODUCT_ARCHIVED`.
      //
      // Spec 202 (FR-041, FR-088; research R-23 decision 2) — the exception to the paragraph
      // above: an operator restricted to a visibility category may not quote a product or variant
      // outside it. Every line is new, so every line is checked, before anything is numbered or
      // written — and before the catalogue is read, so a missing or archived product the operator
      // may not see answers as a hidden one does, never 404/409 naming it. The body's ids are the
      // stored spelling (lower-cased at parse, `canonicalUuidSchema`).
      const productIds = body.items.map((line) => line.productId);
      await deps.productVisibility.assertLinesInCategory(
        operator,
        body.items.map((line, index) => ({
          productId: line.productId,
          variantId: line.variantId ?? derivation?.lines[index]?.variantId ?? null,
          path: `items.${index}`,
        })),
      );
      const productById = operatorLineProducts(await deps.catalogProducts.findByIds(productIds), productIds);
      // Issue #3558 — as on a revision: a named variant must be the product's, a missing one waits
      // until the share. A line carried from the base quote is judged at the share too.
      await assertLineVariants(
        deps.catalogProducts,
        body.items.flatMap((line, index) =>
          line.variantId !== undefined && !sameId(line.variantId, derivation?.lines[index]?.variantId ?? null)
            ? [{ product: productById.get(productIds[index]!)!, variantId: line.variantId }]
            : [],
        ),
        { allowMissing: true },
      );

      // Feature 175 (FR-015, FR-019) — the request's custom-field values,
      // validated as a merge onto an empty bag before anything is numbered or
      // written: a refusal creates nothing, a `required` definition is refused
      // even when no value is sent, and the creation's audit entry names what
      // was stored.
      let customFieldValues: Record<string, unknown> = {};
      if (deps.customFieldValues) {
        try {
          customFieldValues = await deps.customFieldValues.validateAndMerge('quote_request', {}, body.customFieldValues ?? {});
        } catch (err) {
          throw customFieldRefusal(err);
        }
      }

      // `specs/192-quote-request-draft-share/` (FR-001, R-2) — the one place that
      // decides whether the new quote starts unshared. It does, always, today;
      // a line may then have no price yet (FR-013, R-19), since sharing is
      // refused until every line has one.
      const startsUnshared = operatorQuoteStartsUnshared();
      // FR-031, FR-033 — the default is snapshotted into the new quote, so a later
      // change of the setting moves no quote already created.
      const defaultValidityDays =
        body.expiresInDays === undefined ? ((await deps.resolveDefaultValidityDays?.()) ?? 0) : 0;

      // Issue #303 — decided here, once: the raised-on channel's currency. It is
      // the quote's document currency (`specs/199-quote-request-parties/`
      // FR-020) and every line's.
      const businessId = await deps.rfqService.generateBusinessId(em);
      // `specs/219-quote-base-document/` (research R-08) — a quote based on another keeps its
      // currency while it stays on the base's channel; on another channel it takes that one's.
      const lineCurrency =
        derivation !== null && derivation.base.salesChannelId === channelId
          ? derivation.base.currency
          : await channelCurrency(em, channelId);
      const rfq = em.create(QuoteRequest, {
        id: quoteRequestId,
        ...(derivation
          ? {
              baseQuoteRequestId: derivation.base.id,
              baseQuoteOnShare: storedBaseQuoteOnShare(derivation.base.status, body.baseQuoteOnShare),
            }
          : {}),
        ...(businessId ? { businessId } : {}),
        organizationId: body.organizationId,
        customerAccountId: body.customerAccountId,
        payerOrganizationId: payer.payerOrganizationId,
        // The channel checked above — the honest answer for "where was this
        // raised", not a channel this module picked.
        salesChannelId: channelId,
        currency: lineCurrency,
        createdByAdminUserId: operator.adminUserId,
        assignedAdminUserId: operator.adminUserId,
        status: 'Created from admin' satisfies QuoteRequestStatus,
        headerNote: body.headerNote ?? null,
        currentRevisionNumber: 1,
        lastCustomerSeenRevisionNumber: 0,
        // The customer must accept or reject the quote the operator prepared, so
        // it surfaces the Accept/Reject controls on the storefront (the same flag
        // the operator's later revisions set).
        awaitingCustomerRevisionAcceptance: true,
        // `specs/192-quote-request-draft-share/` (R-10) — invisible to the
        // customer until shared; the validity is kept as days and becomes a
        // date at the share, so no date is written here.
        sharedWithCustomer: !startsUnshared,
        shareValidityDays: normaliseShareValidityDays(
          body.expiresInDays === undefined ? defaultValidityDays : body.expiresInDays,
        ),
        expiresAt: null,
        customFieldValues,
      });
      await em.persist(rfq).flush();

      // Feature 159 — the new quote's groups, written before its lines (FR-009).
      const plan = planLineGrouping({
        storedGroups: [],
        body: { groups: body.groups, items: body.items },
        pairedRows: body.items.map(() => null),
      });
      // Spec 208 (research R-3) — the new quote's separators, placed against
      // the body's own groups and lines; a refusal rolls the whole create back.
      const separatorPlan = planSeparators({
        storedGroups: [],
        storedLines: [],
        storedSeparators: [],
        pairedRows: body.items.map(() => null),
        grouping: plan,
        body: { groups: body.groups ?? [], separators: body.separators ?? [] },
      });
      const groupIds = await writeLineGroups(em, rfq.id, [], plan);
      const items: QuoteRequestItem[] = [];
      // Feature 163 (FR-017 d, N2) — an operator's lines are named at the
      // request channel's default language.
      const lineNames = await deps.rfqService.lineNames([...productById.values()], rfq.salesChannelId ?? null, null);
      // `specs/219-quote-base-document/` (FR-006, Q-C) — a quote based on another captures its
      // lines' reference prices, as a customer's request does; the agreed price is the screen's.
      const references = derivation
        ? await deps.rfqService.referencePricesFor({
            owner: { customerAccountId: body.customerAccountId, organizationId: body.organizationId },
            salesChannelId: channelId,
            // Review round 4 — in the lines' currency: on the base's channel that is the base's,
            // which the channel's default may no longer be.
            currencyCode: lineCurrency,
            lines: body.items.map((line, index) => ({
              productId: line.productId,
              variantId: line.variantId ?? derivation.lines[index]?.variantId ?? null,
              quantity: line.quantity,
              packagingUnitId: derivation.lines[index]?.packagingUnitId ?? null,
            })),
          })
        : null;
      const capturedAt = new Date();
      const variantLabels = await deps.rfqService.lineVariantLabels(
        body.items.map((line, index) => line.variantId ?? derivation?.lines[index]?.variantId),
        rfq.salesChannelId ?? null,
        null,
      );
      for (const [index, lineInput] of body.items.entries()) {
        const product = productById.get(lineInput.productId)!;
        // The base line it was carried from, whose variant, label and packaging the screen never sends.
        const carried = derivation?.lines[index] ?? null;
        const variantId = lineInput.variantId ?? carried?.variantId ?? null;
        items.push(
          em.create(QuoteRequestItem, {
            quoteRequestId: rfq.id,
            productId: product.id,
            productName: carried?.productName ?? (lineNames.get(product.id) || product.name),
            productSlug: product.slug,
            variantId,
            variantLabel:
              (carried !== null && (carried.variantId ?? null) === variantId ? carried.variantLabel : null) ??
              (variantId !== null ? variantLabels.get(variantId) : null) ??
              null,
            ...(carried
              ? {
                  packagingUnitId: carried.packagingUnitId ?? null,
                  packagingUnitName: carried.packagingUnitName ?? null,
                  packagingUnitBaseQuantity: carried.packagingUnitBaseQuantity ?? null,
                }
              : {}),
            ...(references ? referenceColumns(references[index] ?? null, capturedAt) : {}),
            quantity: lineInput.quantity,
            // FR-013 — a line the operator has not priced yet stays unpriced.
            agreedUnitPrice: lineInput.agreedUnitPrice == null ? null : unitPriceText(lineInput.agreedUnitPrice),
            lineNote: lineInput.lineNote ?? null,
            lineDescription: storedLineDescription(lineInput.lineDescription) ?? null,
            lineCurrency,
            groupId: groupIds(plan.lines[index]!.group),
            position: plan.lines[index]!.position,
          }),
        );
      }
      // `specs/199-quote-request-parties/` data-model I-1 — must never fire.
      assertLineCurrencies(rfq.currency, items);
      await em.persist(items).flush();
      await writeSeparators(em, rfq.id, [], separatorPlan, groupIds);

      // FR-001 — the request, its groups and lines, revision 1 and its history
      // entries commit together.
      const actor = { adminUserId: operator.adminUserId, roleLabel: operator.roleLabel };
      const revision = await deps.revisionService.record(
        {
          rfq,
          // Feature 159 — revision 1 records the lines in display order.
          items: (await loadArrangedQuoteLines(em, rfq.id)).lines,
          actor: { adminUserId: operator.adminUserId },
        },
        em,
      );
      await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: 'created',
          actor,
          payload: derivation ? { type: 'created', baseRfqId: derivation.base.id } : { type: 'created' },
          revisionId: revision.id,
        },
        em,
      );
      await deps.eventService.append(
        {
          quoteRequestId: rfq.id,
          eventType: 'note-added',
          actor,
          payload: { type: 'note-added', note: AUTOMATIC_ADMIN_CREATION_NOTE },
          revisionId: revision.id,
        },
        em,
      );
      // `specs/192-quote-request-draft-share/` (FR-005) — nothing is recorded for
      // the customer here: the quote is unshared, and `prepared` announces the
      // share (`contracts/notification-matrix-amendment.md`). The `created`
      // entry and the automatic note are the operators' history.

      return {
        result: rfq,
        before: null,
        after: {
          status: rfq.status,
          itemCount: items.length,
          salesChannelId: rfq.salesChannelId ?? null,
          groups: plan.after,
          // Spec 208 (data-model §1.6) — counts, never titles or descriptions.
          ...lineContentAuditCounts(separatorPlan.create, items),
          // `specs/192-quote-request-draft-share/` (data-model §5). The validity in days is a
          // value: a quote that has one names it, never the number (#470, owner ruling).
          sharedWithCustomer: rfq.sharedWithCustomer,
          ...((rfq.shareValidityDays ?? null) !== null ? { changedFields: ['shareValidityDays'] } : {}),
          // `specs/219-quote-base-document/` (FR-040) — ids and codes only.
          ...(rfq.baseQuoteRequestId
            ? { baseQuoteRequestId: rfq.baseQuoteRequestId, baseQuoteOnShare: rfq.baseQuoteOnShare ?? null }
            : {}),
          // Feature 175 (FR-021) — the keys stored, never their values
          // (`specs/conventions/audit-state.md`, D-288).
          ...(Object.keys(rfq.customFieldValues ?? {}).length > 0
            ? { changedCustomFields: Object.keys(rfq.customFieldValues ?? {}).sort() }
            : {}),
        },
      };
    },
  };
}

/**
 * Feature 159 — write a grouping plan's groups (deletes, renames, creates) and
 * flush, so a line inserted next can name a group created here; answers the id
 * each planned line group resolves to. The quote's old lines are already gone
 * when this runs, so a deleted group has no line left to set to null.
 */
async function writeLineGroups(
  em: EntityManager,
  quoteRequestId: string,
  storedGroups: readonly QuoteRequestItemGroup[],
  plan: LineGroupingPlan,
): Promise<(group: LineGroupingPlan['lines'][number]['group']) => string | null> {
  const storedById = new Map(storedGroups.map((group) => [group.id, group]));
  for (const id of plan.deleteGroupIds) {
    const row = storedById.get(id);
    if (row) em.remove(row);
  }
  const createdByKey = new Map<string, string>();
  for (const group of plan.groups) {
    if (group.kind === 'create') {
      const row = em.create(QuoteRequestItemGroup, { quoteRequestId, name: group.name, position: group.position });
      em.persist(row);
      createdByKey.set(group.key, row.id);
    } else {
      const row = storedById.get(group.id);
      if (row) {
        row.name = group.name;
        row.position = group.position;
      }
    }
  }
  await em.flush();
  return (group) => (group === null ? null : group.kind === 'existing' ? group.id : (createdByKey.get(group.key) ?? null));
}

/**
 * `specs/219-quote-base-document/` T018 (FR-009, research R-08, contracts/admin-api.md §2) — the base
 * of a quote being created, read under `for share` on this transaction, and the base line each body
 * line was carried from. Answers, before anything is written:
 *
 *  - `404 NOT_FOUND` for a base that does not exist or that the administrator may not read — the
 *    answer to an unknown quote. `quoteRequestCommandPort` as the system checks no reader;
 *  - `422 RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH` for a base of another Organization: a link never
 *    crosses Organizations;
 *  - `400 VALIDATION_FAILED`, one sentence for all, for a base line that is not a line of that base,
 *    is of another product, is named twice, or whose variant the body contradicts.
 */
async function readDerivationBase(
  em: EntityManager,
  deps: QuoteRequestAdminCommandDeps,
  operator: QuoteRequestOperator,
  body: AdminCreateQuoteRequest,
): Promise<{ base: QuoteRequest; lines: Array<QuoteRequestItem | null> }> {
  const base = await em.findOne(QuoteRequest, { id: body.baseQuoteRequestId! }, { lockMode: LockMode.PESSIMISTIC_READ });
  // A base out of the administrator's reach, or hidden from them by `quote_requests.visibility`
  // (`specs/222-quote-request-visibility/`), is the unknown id's `404` — asked before the
  // Organization check below, whose `422` would tell that the id names a quote.
  if (
    !base ||
    (operator.kind === 'admin' &&
      (!(await adminCanSeeOrganization(
        deps.salesRepAssignment,
        operator.adminUserId,
        base.organizationId,
        deps.isPlatformAdmin ?? isPlatformWideScope,
      )) ||
        !(await deps.quoteVisibility.sees(base))))
  ) {
    throw notFound();
  }
  if (base.organizationId !== body.organizationId) {
    // The system operator (an API key, a worker) is gated by nobody's reach, so for it "a base of
    // another Organization" would tell that the id names a quote at all. It gets the unknown id's
    // `404`; only an administrator who may open the base is told why it cannot be used.
    if (operator.kind === 'system') throw notFound();
    throw new HttpError(
      422,
      ERROR_CODES.RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH,
      'The buyer of a quote based on another one cannot be changed. Start a new quote instead.',
    );
  }
  const rows = new Map((await em.find(QuoteRequestItem, { quoteRequestId: base.id })).map((row) => [row.id, row]));
  const used = new Set<string>();
  const lines = body.items.map((line, index) => {
    if (line.baseLineId === undefined) return null;
    const row = rows.get(line.baseLineId);
    if (
      !row ||
      row.productId !== line.productId ||
      used.has(line.baseLineId) ||
      (line.variantId !== undefined && line.variantId !== (row.variantId ?? null))
    ) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'A base line must be a line of the base quote, of the same product, named once.',
        [{ path: `items.${index}.baseLineId` }],
      );
    }
    used.add(line.baseLineId);
    return row;
  });
  return { base, lines };
}
