import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  adminAddCommentRequestSchema,
  adminRejectRequestSchema,
  adminTransitionRequestSchema,
  adminReturnsListQuerySchema,
  bulkTransitionRequestSchema,
  createReturnSavedViewRequestSchema,
  createReturnShipmentRequestSchema,
  recordAlternativeConsentRequestSchema,
  recordRefundAccountRequestSchema,
  returnDeliveryMethodCreateSchema,
  returnDeliveryMethodUpdateSchema,
  returnReasonCreateSchema,
  returnReasonUpdateSchema,
  returnStatusCreateSchema,
  returnStatusUpdateSchema,
  returnTransitionsSetSchema,
  closedCaseRefundStatementRequestSchema,
  refundPayoutRequestSchema,
  markConsumerWithdrawalRequestSchema,
  goodsNotExpectedRequestSchema,
  reimbursementExclusionRequestSchema,
  withdrawalReceivedAtRequestSchema,
  settlementRequestSchema,
  setDeliveryRefusedRequestSchema,
  updateReturnSavedViewRequestSchema,
  createReturnCaseClauseRequestSchema,
  updateReturnCaseClauseRequestSchema,
  adminEraseGuestDataRequestSchema,
  type AdminEraseGuestDataResult,
  type RefundAccountsKept,
  type ReturnNotificationHealth,
  type ReturnWithdrawalReadiness,
  type WithdrawalAcknowledgementSendResult,
  type WithdrawalAcknowledgementText,
  correctionReplacementSchema,
} from '@endora-commerce/contracts';
import { savedViewActor } from './saved-view-actor.js';
import type { ReturnCaseService } from './services/return-case-service.js';
import type { ReturnAuthorizationService } from './services/return-authorization-service.js';
import type { ReturnCommentService } from './services/return-comment-service.js';
import type { ClosedCaseRefundService } from './services/closed-case-refund-service.js';
import type { ReturnRefundPayoutService } from './services/return-refund-payout-service.js';
import type { ReturnSettlementService } from './services/return-settlement-service.js';
import type { ConsumerWithdrawalMarkService } from './services/consumer-withdrawal-mark-service.js';
import type { ReturnReimbursementService } from './services/return-reimbursement-service.js';
import type { ReturnRefundAccountService } from './services/return-refund-account-service.js';
import type { ReturnConsentService } from './services/return-consent-service.js';
import type { ReturnDeliveryRefusedService } from './services/return-delivery-refused-service.js';
import type { ReturnCorrectiveInvoiceService } from './services/return-corrective-invoice-service.js';
import type { ReturnDebitNoteService } from './services/return-debit-note-service.js';
import type { ReturnDeliveryMethodService } from './services/return-delivery-method-service.js';
import type { ReturnShipmentService } from './services/return-shipment-service.js';
import type { ReturnReasonService } from './services/return-reason-service.js';
import type { ReturnListService } from './services/return-list-service.js';
import type { ReturnListViewService } from './services/return-list-view-service.js';
import type { ReturnExportService } from './services/return-export-service.js';
import type { ReturnTransitionService } from './services/return-transition-service.js';
import type { ReturnStatusGraphService } from './services/return-status-graph-service.js';
import type { ReturnAttachmentService } from './services/return-attachment-service.js';
import type { ReturnClauseService } from './services/return-clause-service.js';
import { sendAttachment } from './attachment-response.js';

type RequireAdmin = (permission?: string) => (req: FastifyRequest, reply: FastifyReply) => Promise<void>;

/**
 * Returns admin routes — feature 046 (US2 case authorization/rejection +
 * transitions; US3 configurable workflow). Read gates on `returns:read`,
 * mutations on `returns:write`.
 */
export interface ReturnsAdminRoutesDeps {
  caseService: ReturnCaseService;
  authorizationService: ReturnAuthorizationService;
  commentService: ReturnCommentService;
  settlementService: ReturnSettlementService;
  /** Issue #3419 — the unconfirmed refund of a case that has ended. */
  closedCaseRefundService: ClosedCaseRefundService;
  refundPayoutService: ReturnRefundPayoutService;
  reimbursementService: ReturnReimbursementService;
  withdrawalMarkService: ConsumerWithdrawalMarkService;
  consentService: ReturnConsentService;
  refundAccountService: ReturnRefundAccountService;
  /** Issue #2787 — the refused-parcel mark, Command `return_case.delivery_refused.set`. */
  deliveryRefusedService: ReturnDeliveryRefusedService;
  /** Issue #2754 — the operator's *Issue corrective invoice* on a complaint whose correction waits or failed. */
  correctiveInvoiceService: ReturnCorrectiveInvoiceService;
  /** Issue #2787 (PR 3) — the operator's *Issue debit note* on a case whose note failed or was unavailable. */
  debitNoteService: Pick<ReturnDebitNoteService, 'issueForCase'>;
  deliveryMethodService: ReturnDeliveryMethodService;
  shipmentService: ReturnShipmentService;
  reasonService: ReturnReasonService;
  listService: ReturnListService;
  listViewService: ReturnListViewService;
  exportService: ReturnExportService;
  transitions: ReturnTransitionService;
  graphService: ReturnStatusGraphService;
  /** `specs/180-off-platform-complaints/` D-7 — where the new-case e-mail goes to nobody. */
  notificationHealth: () => Promise<ReturnNotificationHealth>;
  /** Issue #905 — whether private customers have nothing they could withdraw from. */
  withdrawalReadiness: () => Promise<ReturnWithdrawalReadiness>;
  attachmentService: ReturnAttachmentService;
  clauseService: ReturnClauseService;
  /** A sentence of this module's bundle in a language — the CSV export's wording. */
  translate: (key: string, language: string) => Promise<string>;
  /** `specs/181-guest-complaints/` A3 — Command `return_case.tracking_link.reissue`. */
  reissueTrackingLink: (caseId: string) => Promise<{ trackingVersion: number }>;
  /** Issue #905 — Command `return_case.withdrawal_acknowledgement.send`: the operator's *Send the confirmation again*. */
  sendAcknowledgementAgain: (caseId: string) => Promise<WithdrawalAcknowledgementSendResult>;
  /** Issue #905 — the acknowledgement as text, for the shop to send or print itself. */
  acknowledgementTextOf: (caseId: string) => Promise<WithdrawalAcknowledgementText>;
  /** `specs/181-guest-complaints/` A5 — Command `return_case.guest_data.erase` (trigger `request`). */
  eraseGuestData: (caseId: string) => Promise<AdminEraseGuestDataResult>;
  requireAdmin: RequireAdmin;
  resolveAdminUserId: (req: FastifyRequest) => string;
}

export async function registerReturnsAdminRoutes(
  app: FastifyInstance,
  deps: ReturnsAdminRoutesDeps,
): Promise<void> {
  const {
    caseService,
    authorizationService,
    commentService,
    settlementService,
    closedCaseRefundService,
    consentService,
    refundAccountService,
    deliveryRefusedService,
    correctiveInvoiceService,
    deliveryMethodService,
    shipmentService,
    reasonService,
    listService,
    listViewService,
    exportService,
    transitions,
    graphService,
    notificationHealth,
    withdrawalReadiness,
    attachmentService,
    clauseService,
    translate,
    requireAdmin,
    resolveAdminUserId,
  } = deps;

  // --- List, bulk actions, saved views, export (US8) ----------------------
  app.get(
    '/api/v1/admin/returns',
    { preHandler: requireAdmin('returns:read'), schema: { querystring: adminReturnsListQuerySchema } },
    async (request) => {
      const query = adminReturnsListQuerySchema.parse(request.query);
      return { data: await listService.list(query) };
    },
  );

  app.get(
    '/api/v1/admin/returns/export',
    {
      preHandler: requireAdmin('returns:read'),
      schema: { querystring: adminReturnsListQuerySchema },
      config: { streamingResponse: true },
    },
    async (request, reply) => {
      const query = adminReturnsListQuerySchema.parse(request.query);
      // The file is worded in the request's language (180 FR-A41).
      const language = await request.responseLanguage();
      const { csv, rowCount, truncated } = await exportService.exportCsv(query, (key) => translate(key, language));
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('x-export-row-count', String(rowCount));
      reply.header('x-export-truncated', String(truncated));
      return csv;
    },
  );

  app.post(
    '/api/v1/admin/returns/bulk-transition',
    { preHandler: requireAdmin('returns:write'), schema: { body: bulkTransitionRequestSchema } },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      const body = bulkTransitionRequestSchema.parse(request.body);
      const data = await listService.bulkTransition(body.ids, body.to, adminUserId, body.reason);
      return { data };
    },
  );

  // --- Saved list views (US8; the rules of `specs/147-saved-views/` since #312)
  // The actor comes from the request's tenant context (`./saved-view-actor.ts`),
  // derived exactly as the order, product and quote request lists derive
  // theirs. It is read on every route, the list included, because
  // `isPlatformAdmin` decides `canModify`.
  const VIEWS = '/api/v1/admin/returns/list-views';

  app.get(VIEWS, { preHandler: requireAdmin('returns:read') }, async () => {
    return { data: await listViewService.listFor(savedViewActor()) };
  });

  app.post(
    VIEWS,
    { preHandler: requireAdmin('returns:read'), schema: { body: createReturnSavedViewRequestSchema } },
    async (request, reply) => {
      const actor = savedViewActor();
      const body = createReturnSavedViewRequestSchema.parse(request.body);
      const data = await listViewService.create(actor, body);
      reply.status(201);
      return { data };
    },
  );

  app.patch<{ Params: { id: string } }>(
    `${VIEWS}/:id`,
    { preHandler: requireAdmin('returns:read'), schema: { body: updateReturnSavedViewRequestSchema } },
    async (request) => {
      const actor = savedViewActor();
      const body = updateReturnSavedViewRequestSchema.parse(request.body);
      return { data: await listViewService.update(request.params.id, actor, body) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    `${VIEWS}/:id`,
    { preHandler: requireAdmin('returns:read') },
    async (request) => {
      await listViewService.remove(request.params.id, savedViewActor());
      return { data: { deleted: request.params.id } };
    },
  );

  // --- Notification health (`specs/180-off-platform-complaints/` D-7) -------
  // Read by the status configuration screen's "no recipient" alert (research
  // R-22). A static segment, so the router prefers it to `/:id`.
  app.get('/api/v1/admin/returns/notification-health', { preHandler: requireAdmin('returns:read') }, async () => {
    return { data: await notificationHealth() };
  });
  // Issue #905 — read by the warning of the list and of the status configuration screen.
  app.get('/api/v1/admin/returns/withdrawal-readiness', { preHandler: requireAdmin('returns:read') }, async () => {
    return { data: await withdrawalReadiness() };
  });

  // --- Clauses (`specs/180-off-platform-complaints/` admin-api.md §B5) --------
  // Static segments, preferred by the router to `/:id`.
  const CLAUSES = '/api/v1/admin/returns/clauses';
  app.get(CLAUSES, { preHandler: requireAdmin('returns:read') }, async () => ({ data: await clauseService.list() }));
  app.post(
    CLAUSES,
    { preHandler: requireAdmin('returns:write'), schema: { body: createReturnCaseClauseRequestSchema } },
    async (request, reply) => {
      const data = await clauseService.create(createReturnCaseClauseRequestSchema.parse(request.body));
      reply.status(201);
      return { data };
    },
  );
  app.patch<{ Params: { id: string } }>(
    `${CLAUSES}/:id`,
    { preHandler: requireAdmin('returns:write'), schema: { body: updateReturnCaseClauseRequestSchema } },
    async (request) => ({
      data: await clauseService.update(request.params.id, updateReturnCaseClauseRequestSchema.parse(request.body)),
    }),
  );
  app.delete<{ Params: { id: string } }>(`${CLAUSES}/:id`, { preHandler: requireAdmin('returns:write') }, async (request) => {
    await clauseService.remove(request.params.id);
    return { data: { ok: true } };
  });

  // --- Workflow configuration (US3) ---------------------------------------
  // Registered before `/:id` so the static `statuses` segment is unambiguous.
  app.get('/api/v1/admin/returns/statuses', { preHandler: requireAdmin('returns:read') }, async () => {
    const data = await graphService.listGraph();
    return { data };
  });

  app.post(
    '/api/v1/admin/returns/statuses',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnStatusCreateSchema } },
    async (request, reply) => {
      const body = returnStatusCreateSchema.parse(request.body);
      await graphService.createStatus({
        code: body.code,
        name: body.name,
        defaultName: body.defaultName,
        isTerminal: body.isTerminal,
        weight: body.weight,
        color: body.color,
        notifyCustomerOnEntry: body.notifyCustomerOnEntry,
      });
      reply.status(201);
      return { data: await graphService.listGraph() };
    },
  );

  app.patch<{ Params: { code: string } }>(
    '/api/v1/admin/returns/statuses/:code',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnStatusUpdateSchema } },
    async (request) => {
      const body = returnStatusUpdateSchema.parse(request.body);
      await graphService.updateStatus(request.params.code, body);
      return { data: await graphService.listGraph() };
    },
  );

  app.delete<{ Params: { code: string } }>(
    '/api/v1/admin/returns/statuses/:code',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      await graphService.deleteStatus(request.params.code);
      return { data: await graphService.listGraph() };
    },
  );

  app.put(
    '/api/v1/admin/returns/transitions',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnTransitionsSetSchema } },
    async (request) => {
      const body = returnTransitionsSetSchema.parse(request.body);
      await graphService.replaceTransitions(body.transitions);
      return { data: await graphService.listGraph() };
    },
  );

  // --- Return delivery methods (US6) --------------------------------------
  app.get('/api/v1/admin/returns/delivery-methods', { preHandler: requireAdmin('returns:read') }, async () => {
    return { data: await deliveryMethodService.list() };
  });

  app.post(
    '/api/v1/admin/returns/delivery-methods',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnDeliveryMethodCreateSchema } },
    async (request, reply) => {
      const body = returnDeliveryMethodCreateSchema.parse(request.body);
      const data = await deliveryMethodService.create(body);
      reply.status(201);
      return { data };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/returns/delivery-methods/:id',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnDeliveryMethodUpdateSchema } },
    async (request) => {
      const body = returnDeliveryMethodUpdateSchema.parse(request.body);
      const data = await deliveryMethodService.update(request.params.id, body);
      return { data };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/returns/delivery-methods/:id',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      await deliveryMethodService.remove(request.params.id);
      return { data: { ok: true } };
    },
  );

  // --- Case detail + transitions (US2) ------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id',
    { preHandler: requireAdmin('returns:read') },
    async (request) => {
      const data = await caseService.getByIdForAdmin(request.params.id);
      return { data };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/authorize',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      const data = await authorizationService.authorize(request.params.id, adminUserId);
      return { data };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/reject',
    { preHandler: requireAdmin('returns:write'), schema: { body: adminRejectRequestSchema } },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      const body = adminRejectRequestSchema.parse(request.body);
      await authorizationService.reject(request.params.id, adminUserId, body.reason);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/transition',
    { preHandler: requireAdmin('returns:write'), schema: { body: adminTransitionRequestSchema } },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      const body = adminTransitionRequestSchema.parse(request.body);
      await transitions.apply(
        request.params.id,
        body.to,
        { kind: 'admin', adminUserId },
        body.reason !== undefined ? { reason: body.reason } : undefined,
      );
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  // --- The acknowledgement of a withdrawal (issue #905) ----
  // Sending it again is a case action, so `returns:write`; the body is `{}`. Its text is what the case
  // detail already shows to `returns:read`, put as the e-mail puts it.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/withdrawal-acknowledgement/send',
    { preHandler: requireAdmin('returns:write') },
    async (request) => ({ data: await deps.sendAcknowledgementAgain(request.params.id) }),
  );
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/withdrawal-acknowledgement/text',
    { preHandler: requireAdmin('returns:read') },
    async (request) => ({ data: await deps.acknowledgementTextOf(request.params.id) }),
  );

  // --- A guest's case (`specs/181-guest-complaints/` admin-api.md A3) ----------
  // A case action like any other, so `returns:write` (research R-10). The body is `{}`.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/guest/tracking-link',
    { preHandler: requireAdmin('returns:write') },
    async (request) => ({ data: await deps.reissueTrackingLink(request.params.id) }),
  );

  // A5 — irreversible and a GDPR action, so its own code rather than `returns:write`
  // (research R-10). The body is an explicit `{ confirm: true }`; any status; idempotent.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/guest/erase',
    { preHandler: requireAdmin('returns:erase_personal_data'), schema: { body: adminEraseGuestDataRequestSchema } },
    async (request) => {
      adminEraseGuestDataRequestSchema.parse(request.body);
      return { data: await deps.eraseGuestData(request.params.id) };
    },
  );

  // --- Attachments (`specs/180-off-platform-complaints/` admin-api.md §B3) ----
  app.get<{ Params: { id: string; attachmentId: string } }>(
    '/api/v1/admin/returns/:id/attachments/:attachmentId/file',
    { preHandler: requireAdmin('returns:read') },
    async (request, reply) => {
      const served = await attachmentService.openForAdmin(request.params.id, request.params.attachmentId);
      return sendAttachment(reply, served, { inlineImages: true });
    },
  );

  // --- Settlement (US5) ----------------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/settlement',
    { preHandler: requireAdmin('returns:read') },
    async (request) => {
      const data = await settlementService.getPrefill(request.params.id);
      return { data };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/settlement',
    { preHandler: requireAdmin('returns:write'), schema: { body: settlementRequestSchema } },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      const body = settlementRequestSchema.parse(request.body);
      const data = await settlementService.settle(request.params.id, adminUserId, body);
      return { data };
    },
  );

  // Issue #3859 — what the settlement would come to. It writes nothing, and asks for the settlement's
  // permission because it takes the settlement's body.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/settlement/preview',
    { preHandler: requireAdmin('returns:write'), schema: { body: settlementRequestSchema } },
    async (request) => {
      const data = await settlementService.preview(request.params.id, settlementRequestSchema.parse(request.body));
      return { data };
    },
  );

  // Issue #3419 — a refund nothing confirms, on a case that has ended since: what
  // is known of it, and the operator's one statement of its outcome. The write is
  // `payments`' Command, `payment.refund_stated_made` or `…_not_made`.
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/refund-statement',
    { preHandler: requireAdmin('returns:read') },
    async (request) => ({ data: await closedCaseRefundService.read(request.params.id) }),
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/refund-statement',
    { preHandler: requireAdmin('returns:write'), schema: { body: closedCaseRefundStatementRequestSchema } },
    async (request) => ({
      data: await closedCaseRefundService.state(request.params.id, closedCaseRefundStatementRequestSchema.parse(request.body)),
    }),
  );

  // Issue #905 — an operator confirms that they sent the refund's money, or takes
  // that back. The Command `return_case.refund_payout.record`.
  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/refund-payout',
    { preHandler: requireAdmin('returns:write'), schema: { body: refundPayoutRequestSchema } },
    async (request) => ({
      data: await deps.refundPayoutService.record(request.params.id, refundPayoutRequestSchema.parse(request.body).paidOut),
    }),
  );

  // Issue #2754 — a complaint's correction that waits for the order's first
  // VAT invoice, failed after it, or was left `not_due` by 0.115.0: issued
  // through the Command `return_case.corrective_invoice.record`. An issued one
  // answers as it is; one with no invoice to correct yet answers its outcome.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/corrective-invoice',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      const data = await correctiveInvoiceService.issueForCase(request.params.id);
      return { data };
    },
  );

  // Issue #3412 — the document that stands in for a correction still to be
  // issued, entered under the permission that issues it.
  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/corrective-invoice/replacement',
    { preHandler: requireAdmin('returns:write'), schema: { body: correctionReplacementSchema } },
    async (request) => {
      const body = correctionReplacementSchema.parse(request.body);
      const data = await correctiveInvoiceService.replaceForCase(request.params.id, body);
      return { data };
    },
  );

  // Issue #2787 (PR 3) — a debit note the settlement could not issue: it
  // failed, or `invoices` was off. Issued through `invoices`' debit notes and
  // recorded by the Command `return_case.debit_note.record`.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/debit-note',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      const data = await deps.debitNoteService.issueForCase(request.params.id);
      return { data };
    },
  );

  // --- The consumer's consent to another resolution (issue #905, design D1)
  // Both are Commands; the route answers the case detail, as the other case
  // actions do.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/alternative-consent',
    { preHandler: requireAdmin('returns:write'), schema: { body: recordAlternativeConsentRequestSchema } },
    async (request) => {
      const body = recordAlternativeConsentRequestSchema.parse(request.body);
      await consentService.record(request.params.id, body);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/alternative-consent',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      await consentService.revoke(request.params.id);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  // --- The deadline to reimburse a consumer's withdrawal (issue #905, design D2)
  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/withdrawal-received-at',
    { preHandler: requireAdmin('returns:write'), schema: { body: withdrawalReceivedAtRequestSchema } },
    async (request) => {
      await deps.reimbursementService.setReceivedAt(request.params.id, withdrawalReceivedAtRequestSchema.parse(request.body));
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/reimbursement-exclusion',
    { preHandler: requireAdmin('returns:write'), schema: { body: reimbursementExclusionRequestSchema } },
    async (request) => {
      await deps.reimbursementService.setExclusion(request.params.id, reimbursementExclusionRequestSchema.parse(request.body).reason);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/goods-not-expected',
    { preHandler: requireAdmin('returns:write'), schema: { body: goodsNotExpectedRequestSchema } },
    async (request) => {
      await deps.reimbursementService.setGoodsNotExpected(request.params.id, goodsNotExpectedRequestSchema.parse(request.body).reason);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  // --- A return marked as a consumer's withdrawal (issue #3722)
  const WITHDRAWAL_MARK = '/api/v1/admin/returns/:id/consumer-withdrawal-mark';
  app.put<{ Params: { id: string } }>(
    WITHDRAWAL_MARK,
    { preHandler: requireAdmin('returns:write'), schema: { body: markConsumerWithdrawalRequestSchema } },
    async (request) => {
      await deps.withdrawalMarkService.mark(request.params.id, markConsumerWithdrawalRequestSchema.parse(request.body));
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );
  app.delete<{ Params: { id: string } }>(
    WITHDRAWAL_MARK,
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      await deps.withdrawalMarkService.unmark(request.params.id);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  // --- The account a consumer's refund goes to (issue #905) ------------------
  // The case detail shows the number masked. The whole one is read here, by those who settle, and
  // each read leaves an audit entry.
  const REFUND_ACCOUNT = '/api/v1/admin/returns/:id/refund-account';
  app.get<{ Params: { id: string } }>(
    REFUND_ACCOUNT,
    { preHandler: requireAdmin('returns:write') },
    async (request, reply) => {
      const data = await refundAccountService.read(request.params.id);
      reply.header('cache-control', 'no-store');
      return { data };
    },
  );
  app.put<{ Params: { id: string } }>(
    REFUND_ACCOUNT,
    { preHandler: requireAdmin('returns:write'), schema: { body: recordRefundAccountRequestSchema } },
    async (request) => {
      await refundAccountService.record(request.params.id, recordRefundAccountRequestSchema.parse(request.body));
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );
  // Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept
  // until 30 days after payout) — what the dialog that deletes a customer says of it.
  app.get<{ Params: { customerAccountId: string } }>(
    '/api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept',
    { preHandler: requireAdmin('returns:read') },
    async (request): Promise<{ data: RefundAccountsKept }> => ({
      data: { count: await refundAccountService.keptOnErasure(request.params.customerAccountId) },
    }),
  );
  app.delete<{ Params: { id: string } }>(
    REFUND_ACCOUNT,
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      await refundAccountService.clear(request.params.id);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  // --- The refused parcel (issue #2787) -------------------------------------
  // *Parcel refused — never delivered*, set or cleared until the case is
  // settled; a case action like any other, so `returns:write`. Answers the
  // case detail.
  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/delivery-refused',
    { preHandler: requireAdmin('returns:write'), schema: { body: setDeliveryRefusedRequestSchema } },
    async (request) => {
      const body = setDeliveryRefusedRequestSchema.parse(request.body);
      await deliveryRefusedService.set(request.params.id, body.deliveryRefused);
      return { data: await caseService.getByIdForAdmin(request.params.id) };
    },
  );

  // --- Reasons (US7) -------------------------------------------------------
  app.get('/api/v1/admin/returns/reasons', { preHandler: requireAdmin('returns:read') }, async () => {
    return { data: await reasonService.listAll() };
  });

  app.post(
    '/api/v1/admin/returns/reasons',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnReasonCreateSchema } },
    async (request, reply) => {
      const body = returnReasonCreateSchema.parse(request.body);
      const data = await reasonService.create(body);
      reply.status(201);
      return { data };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/returns/reasons/:id',
    { preHandler: requireAdmin('returns:write'), schema: { body: returnReasonUpdateSchema } },
    async (request) => {
      const body = returnReasonUpdateSchema.parse(request.body);
      const data = await reasonService.update(request.params.id, body);
      return { data };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/returns/reasons/:id',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      await reasonService.remove(request.params.id);
      return { data: { ok: true } };
    },
  );

  // --- Return shipments (US6) ---------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/shipments',
    { preHandler: requireAdmin('returns:read') },
    async (request) => {
      return { data: await shipmentService.listForCase(request.params.id) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/shipments',
    { preHandler: requireAdmin('returns:write'), schema: { body: createReturnShipmentRequestSchema } },
    async (request, reply) => {
      const body = createReturnShipmentRequestSchema.parse(request.body);
      const data = await shipmentService.create(request.params.id, body);
      reply.status(201);
      return { data };
    },
  );

  app.post<{ Params: { id: string; shipmentId: string } }>(
    '/api/v1/admin/returns/:id/shipments/:shipmentId/receive',
    { preHandler: requireAdmin('returns:write') },
    async (request) => {
      const adminUserId = resolveAdminUserId(request);
      const data = await shipmentService.receive(request.params.id, request.params.shipmentId, adminUserId);
      return { data };
    },
  );

  // --- Comments (US4) ------------------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/comments',
    { preHandler: requireAdmin('returns:read') },
    async (request) => {
      const data = await commentService.listForAdmin(request.params.id);
      return { data };
    },
  );

  // The body is validated for its shape only: the contract's refinement — no
  // `notifyCustomer` on an internal comment — is the service's 422
  // `notify_requires_customer_visible` (`specs/180-off-platform-complaints/`
  // contracts/admin-api.md §A1), which a schema refusal would answer as a 400.
  const adminAddCommentBodySchema = z.object(adminAddCommentRequestSchema.shape);
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/returns/:id/comments',
    { preHandler: requireAdmin('returns:write'), schema: { body: adminAddCommentBodySchema } },
    async (request, reply) => {
      const adminUserId = resolveAdminUserId(request);
      const body = adminAddCommentBodySchema.parse(request.body);
      const data = await commentService.addByAdmin(request.params.id, adminUserId, body);
      reply.status(201);
      return { data };
    },
  );
}
