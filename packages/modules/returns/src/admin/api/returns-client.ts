import { apiClient } from '@endora-commerce/admin-kit/lib';
import type {
  PaymentNotRecordedChoice,
  AdminEraseGuestDataResult,
  AdminReturnsListResponse,
  BulkTransitionResult,
  ReturnCaseCommentDto,
  ClosedCaseRefund,
  ReturnRefundPayout,
  ClosedCaseRefundStatementRequest,
  CorrectionReplacement,
  SettlementRequest,
  ReturnCaseCorrectiveInvoice,
  ReturnCaseDetail,
  ReturnDeliveryMethodDto,
  ReturnReasonDto,
  RecordAlternativeConsentRequest,
  MarkConsumerWithdrawalRequest,
  WithdrawalReceivedAtRequest,
  RecordRefundAccountRequest,
  RefundAccount,
  RefundAccountsKept,
  ReturnNotificationHealth,
  ReturnWithdrawalReadiness,
  ReturnCaseClauseDto,
  CreateReturnCaseClauseRequest,
  ReturnStatusGraphResponse,
  SalesChannelListResponse,
  SettlementPrefill,
  SettlementPreview,
  SettlementResult,
  SetDeliveryRefusedRequest,
  WithdrawalAcknowledgementSendResult,
  WithdrawalAcknowledgementText,
} from '@endora-commerce/contracts';

import type { DeliveryMethodOption } from '../labels.js';

type Wrap<T> = { data: T };

/** A clause as the clauses page sends it (180 admin-api.md §B5). */
export type ClauseBody = CreateReturnCaseClauseRequest;

/** A payment method as the refund field names it: the `payment_methods` admin list, read as is. */
export interface RefundPaymentMethodOption {
  id: string;
  code: string;
  name: Record<string, string>;
  kind?: string;
}
/** A return shipment as the case's shipments endpoint returns it. */
export interface ReturnShipmentRow {
  id: string;
  direction: string;
  status: string;
  externalReference: string | null;
}

const unwrap = <T>(p: Promise<Wrap<T>>): Promise<T> => p.then((r) => r.data);

/** What the settlement form sends. */
export interface SettlementBody {
  resolutionType: string;
  lines: Array<{ returnCaseItemId: string; approvedRefundAmount: number; deductionKind?: 'fee' | 'damages'; deductionReason?: string }>;
  refundPaymentMethodId?: string;
  createCorrectiveInvoice?: boolean;
  /** Issue #876 — the delivery and surcharge refunds of a consumer's completing withdrawal. */
  deliveryRefundAmount?: number;
  surchargeRefundAmount?: number;
  /** 180 FR-B33a — how an off-platform case was settled outside the platform. */
  resolutionNote?: string;
  /** Issue #2903 — what the operator checked themselves. */
  nothingDoneEarlier?: true;
  refundNotMade?: true;
  refundMade?: { reference: string; date: string } | undefined;
  /** Issue #3757 — what became of the money of an order with no recorded payment. */
  paymentNotRecorded?: PaymentNotRecordedChoice;
  /** Issue #3859 — the payout the page showed; the settlement refuses another. */
  payoutAmount?: number;
  /** Issue #3412 — finish a started settlement whose corrective invoice is refused now. */
  withoutCorrectiveInvoice?: SettlementRequest['withoutCorrectiveInvoice'];
}

/** Typed admin client for the returns module (feature 046). */
export const returnsClient = {
  list: (qs: string): Promise<AdminReturnsListResponse> =>
    unwrap(apiClient.get<Wrap<AdminReturnsListResponse>>(`/api/v1/admin/returns${qs}`)),

  get: (id: string): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.get<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}`)),

  authorize: (id: string): Promise<{ rmaNumber: string; statusCode: string }> =>
    unwrap(apiClient.post<Wrap<{ rmaNumber: string; statusCode: string }>>(`/api/v1/admin/returns/${id}/authorize`, {})),

  reject: (id: string, reason: string): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.post<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/reject`, { reason })),

  transition: (id: string, to: string, reason?: string): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.post<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/transition`, { to, ...(reason ? { reason } : {}) })),

  // A guest's case (`specs/181-guest-complaints/` admin-api.md A3, A5)
  reissueTrackingLink: (id: string): Promise<{ trackingVersion: number }> =>
    unwrap(apiClient.post<Wrap<{ trackingVersion: number }>>(`/api/v1/admin/returns/${id}/guest/tracking-link`, {})),
  eraseGuestData: (id: string): Promise<AdminEraseGuestDataResult> =>
    unwrap(apiClient.post<Wrap<AdminEraseGuestDataResult>>(`/api/v1/admin/returns/${id}/guest/erase`, { confirm: true })),

  bulkTransition: (ids: string[], to: string): Promise<BulkTransitionResult> =>
    unwrap(apiClient.post<Wrap<BulkTransitionResult>>('/api/v1/admin/returns/bulk-transition', { ids, to })),

  // Comments
  comments: (id: string): Promise<ReturnCaseCommentDto[]> =>
    unwrap(apiClient.get<Wrap<ReturnCaseCommentDto[]>>(`/api/v1/admin/returns/${id}/comments`)),
  addComment: (id: string, body: string, isCustomerVisible: boolean, notifyCustomer: boolean): Promise<ReturnCaseCommentDto> =>
    unwrap(apiClient.post<Wrap<ReturnCaseCommentDto>>(`/api/v1/admin/returns/${id}/comments`, { body, isCustomerVisible, notifyCustomer })),

  // Settlement
  settlementPrefill: (id: string): Promise<SettlementPrefill> =>
    unwrap(apiClient.get<Wrap<SettlementPrefill>>(`/api/v1/admin/returns/${id}/settlement`)),
  settle: (id: string, body: SettlementBody): Promise<SettlementResult> =>
    unwrap(apiClient.post<Wrap<SettlementResult>>(`/api/v1/admin/returns/${id}/settlement`, body)),
  /** Issue #3859 — what settling the case so would come to; nothing is written. */
  previewSettlement: (id: string, body: SettlementBody): Promise<SettlementPreview> =>
    unwrap(apiClient.post<Wrap<SettlementPreview>>(`/api/v1/admin/returns/${id}/settlement/preview`, body)),
  /** Issue #905 — `paidOut: false` takes the confirmation back. */
  recordRefundPayout: (id: string, paidOut: boolean): Promise<ReturnRefundPayout> =>
    unwrap(apiClient.put<Wrap<ReturnRefundPayout>>(`/api/v1/admin/returns/${id}/refund-payout`, { paidOut })),
  /** Issue #905 — *Send the confirmation again*: one try of the withdrawal's acknowledgement. */
  sendWithdrawalAcknowledgement: (id: string): Promise<WithdrawalAcknowledgementSendResult> =>
    unwrap(apiClient.post<Wrap<WithdrawalAcknowledgementSendResult>>(`/api/v1/admin/returns/${id}/withdrawal-acknowledgement/send`, {})),
  /** Issue #905 — the acknowledgement as text, for the shop to send or print itself. */
  withdrawalAcknowledgementText: (id: string): Promise<WithdrawalAcknowledgementText> =>
    unwrap(apiClient.get<Wrap<WithdrawalAcknowledgementText>>(`/api/v1/admin/returns/${id}/withdrawal-acknowledgement/text`)),
  /** Issue #3419 — the unconfirmed refund of a case that has ended; `null` when there is nothing to say. */
  closedCaseRefund: (id: string): Promise<ClosedCaseRefund | null> =>
    unwrap(apiClient.get<Wrap<ClosedCaseRefund | null>>(`/api/v1/admin/returns/${id}/refund-statement`)),
  stateClosedCaseRefund: (id: string, body: ClosedCaseRefundStatementRequest): Promise<ClosedCaseRefund> =>
    unwrap(apiClient.post<Wrap<ClosedCaseRefund>>(`/api/v1/admin/returns/${id}/refund-statement`, body)),
  /** Issue #2754 — issue a complaint's corrective invoice that failed after the order's VAT invoice. */
  issueCorrectiveInvoice: (id: string): Promise<ReturnCaseCorrectiveInvoice> =>
    unwrap(apiClient.post<Wrap<ReturnCaseCorrectiveInvoice>>(`/api/v1/admin/returns/${id}/corrective-invoice`, {})),
  /** Issue #3412 — the document that replaces a corrective invoice still to be issued. */
  replaceCorrectiveInvoice: (id: string, body: CorrectionReplacement): Promise<ReturnCaseCorrectiveInvoice> =>
    unwrap(apiClient.put<Wrap<ReturnCaseCorrectiveInvoice>>(`/api/v1/admin/returns/${id}/corrective-invoice/replacement`, body)),
  /** Issue #2787 (PR 3) — issue a debit note the settlement could not: it failed, or invoices was off. */
  issueDebitNote: (id: string): Promise<NonNullable<ReturnCaseDetail['debitNote']>> =>
    unwrap(apiClient.post<Wrap<NonNullable<ReturnCaseDetail['debitNote']>>>(`/api/v1/admin/returns/${id}/debit-note`, {})),

  /** Issue #2787 — mark a return's parcel refused and never delivered, or clear the mark, before settlement. */
  setDeliveryRefused: (id: string, deliveryRefused: boolean): Promise<ReturnCaseDetail> =>
    unwrap(
      apiClient.put<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/delivery-refused`, {
        deliveryRefused,
      } satisfies SetDeliveryRefusedRequest),
    ),

  // The consumer's consent to another resolution (issue #905)
  recordAlternativeConsent: (id: string, body: RecordAlternativeConsentRequest): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.post<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/alternative-consent`, body)),
  revokeAlternativeConsent: (id: string): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.delete<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/alternative-consent`)),

  // The deadline to reimburse a consumer's withdrawal (issue #905)
  setWithdrawalReceivedAt: (id: string, body: WithdrawalReceivedAtRequest): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.put<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/withdrawal-received-at`, body)),
  /** `null` puts the case back into the deadline. */
  setReimbursementExclusion: (id: string, reason: string | null): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.put<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/reimbursement-exclusion`, { reason })),
  setGoodsNotExpected: (id: string, reason: string | null): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.put<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/goods-not-expected`, { reason })),
  // A return marked as a consumer's withdrawal (issue #3722); sent again, it corrects the mark.
  markConsumerWithdrawal: (id: string, body: MarkConsumerWithdrawalRequest): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.put<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/consumer-withdrawal-mark`, body)),
  unmarkConsumerWithdrawal: (id: string): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.delete<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/consumer-withdrawal-mark`)),
  // The account a consumer's refund goes to (issue #905). Reading the whole number is recorded.
  // Issue #905 — how many of a customer's cases would keep their refund account number if the account were erased now.
  refundAccountsKept: (customerAccountId: string): Promise<RefundAccountsKept> =>
    unwrap(apiClient.get<Wrap<RefundAccountsKept>>(`/api/v1/admin/returns/customer-accounts/${customerAccountId}/refund-accounts-kept`)),
  refundAccount: (id: string): Promise<RefundAccount> =>
    unwrap(apiClient.get<Wrap<RefundAccount>>(`/api/v1/admin/returns/${id}/refund-account`)),
  recordRefundAccount: (id: string, body: RecordRefundAccountRequest): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.put<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/refund-account`, body)),
  clearRefundAccount: (id: string): Promise<ReturnCaseDetail> =>
    unwrap(apiClient.delete<Wrap<ReturnCaseDetail>>(`/api/v1/admin/returns/${id}/refund-account`)),

  /**
   * The payment methods a refund can name, so the settlement form offers names
   * instead of an id to type (issue #905). The list belongs to `payment_methods`:
   * when that module is off or the operator may not read it, the call fails and
   * the form keeps the id field, as `orders`' list filters do.
   */
  refundPaymentMethods: (): Promise<RefundPaymentMethodOption[]> =>
    unwrap(apiClient.get<Wrap<RefundPaymentMethodOption[]>>('/api/v1/admin/payment-methods?pageSize=200')),

  /**
   * The order's business ID, so the case links its order by number rather than
   * by UUID (issue #1472). The order belongs to `orders`: when that module is off
   * or the operator may not read orders, the call fails and the link keeps a
   * generic name, as `refundPaymentMethods` does.
   */
  orderBusinessId: (orderId: string): Promise<string> =>
    unwrap(apiClient.get<Wrap<{ businessId: string }>>(`/api/v1/admin/orders/${orderId}`)).then((o) => o.businessId),

  /**
   * The delivery methods, so a return delivery method is chosen and shown by
   * name rather than by UUID (issue #1472). The list belongs to
   * `delivery_methods`; when it cannot be read the screen falls back to an id field.
   */
  shippingMethods: (): Promise<DeliveryMethodOption[]> =>
    unwrap(apiClient.get<Wrap<DeliveryMethodOption[]>>('/api/v1/admin/delivery-methods')),

  // Shipments
  shipments: (id: string): Promise<ReturnShipmentRow[]> =>
    unwrap(apiClient.get<Wrap<ReturnShipmentRow[]>>(`/api/v1/admin/returns/${id}/shipments`)),
  createShipment: (id: string, direction: string, externalReference?: string): Promise<{ id: string }> =>
    unwrap(apiClient.post<Wrap<{ id: string }>>(`/api/v1/admin/returns/${id}/shipments`, { direction, ...(externalReference ? { externalReference } : {}) })),
  receiveShipment: (id: string, shipmentId: string): Promise<{ status: string }> =>
    unwrap(apiClient.post<Wrap<{ status: string }>>(`/api/v1/admin/returns/${id}/shipments/${shipmentId}/receive`, {})),

  // Status graph config
  statuses: (): Promise<ReturnStatusGraphResponse> =>
    unwrap(apiClient.get<Wrap<ReturnStatusGraphResponse>>('/api/v1/admin/returns/statuses')),
  createStatus: (body: { code: string; name: Record<string, string>; defaultName: string; isTerminal?: boolean; weight?: number }): Promise<ReturnStatusGraphResponse> =>
    unwrap(apiClient.post<Wrap<ReturnStatusGraphResponse>>('/api/v1/admin/returns/statuses', body)),
  updateStatus: (
    code: string,
    patch: { name?: Record<string, string>; defaultName?: string; notifyCustomerOnEntry?: boolean },
  ): Promise<ReturnStatusGraphResponse> =>
    unwrap(apiClient.patch<Wrap<ReturnStatusGraphResponse>>(`/api/v1/admin/returns/statuses/${code}`, patch)),
  deleteStatus: (code: string): Promise<ReturnStatusGraphResponse> =>
    unwrap(apiClient.delete<Wrap<ReturnStatusGraphResponse>>(`/api/v1/admin/returns/statuses/${code}`)),
  setTransitions: (transitions: Array<{ fromStatusCode: string; toStatusCode: string }>): Promise<ReturnStatusGraphResponse> =>
    unwrap(apiClient.put<Wrap<ReturnStatusGraphResponse>>('/api/v1/admin/returns/transitions', { transitions })),

  /** Where the new-case e-mail goes to nobody (`specs/180-off-platform-complaints/` D-7). */
  notificationHealth: (): Promise<ReturnNotificationHealth> =>
    unwrap(apiClient.get<Wrap<ReturnNotificationHealth>>('/api/v1/admin/returns/notification-health')),

  /** Whether private customers have nothing they could withdraw from (issue #905). */
  withdrawalReadiness: (): Promise<ReturnWithdrawalReadiness> =>
    unwrap(apiClient.get<Wrap<ReturnWithdrawalReadiness>>('/api/v1/admin/returns/withdrawal-readiness')),

  /**
   * The channels' names, for the "no recipient" alert. The list belongs to
   * `sales_channels`: an operator who may not read it gets the channel codes'
   * fallback (the alert still says something is missing).
   */
  salesChannels: (): Promise<SalesChannelListResponse> =>
    apiClient.get<SalesChannelListResponse>('/api/v1/admin/sales-channels?pageSize=100'),

  // Clauses (180 US7)
  clauses: (): Promise<ReturnCaseClauseDto[]> =>
    unwrap(apiClient.get<Wrap<ReturnCaseClauseDto[]>>('/api/v1/admin/returns/clauses')),
  createClause: (body: ClauseBody): Promise<ReturnCaseClauseDto> =>
    unwrap(apiClient.post<Wrap<ReturnCaseClauseDto>>('/api/v1/admin/returns/clauses', body)),
  updateClause: (id: string, body: Partial<ClauseBody>): Promise<ReturnCaseClauseDto> =>
    unwrap(apiClient.patch<Wrap<ReturnCaseClauseDto>>(`/api/v1/admin/returns/clauses/${id}`, body)),
  deleteClause: (id: string): Promise<unknown> => apiClient.delete(`/api/v1/admin/returns/clauses/${id}`),

  // Reasons
  reasons: (): Promise<ReturnReasonDto[]> =>
    unwrap(apiClient.get<Wrap<ReturnReasonDto[]>>('/api/v1/admin/returns/reasons')),
  createReason: (body: { label: Record<string, string>; appliesTo: string; weight?: number }): Promise<ReturnReasonDto> =>
    unwrap(apiClient.post<Wrap<ReturnReasonDto>>('/api/v1/admin/returns/reasons', body)),
  updateReason: (
    id: string,
    patch: { label?: Record<string, string>; appliesTo?: string; isActive?: boolean; weight?: number },
  ): Promise<ReturnReasonDto> =>
    unwrap(apiClient.patch<Wrap<ReturnReasonDto>>(`/api/v1/admin/returns/reasons/${id}`, patch)),
  deleteReason: (id: string): Promise<unknown> => apiClient.delete(`/api/v1/admin/returns/reasons/${id}`),

  // Return delivery methods
  deliveryMethods: (): Promise<ReturnDeliveryMethodDto[]> =>
    unwrap(apiClient.get<Wrap<ReturnDeliveryMethodDto[]>>('/api/v1/admin/returns/delivery-methods')),
  createDeliveryMethod: (body: { deliveryMethodId: string; returnCost: number; currency: string }): Promise<ReturnDeliveryMethodDto> =>
    unwrap(apiClient.post<Wrap<ReturnDeliveryMethodDto>>('/api/v1/admin/returns/delivery-methods', body)),
  updateDeliveryMethod: (id: string, patch: { isActive?: boolean }): Promise<ReturnDeliveryMethodDto> =>
    unwrap(apiClient.patch<Wrap<ReturnDeliveryMethodDto>>(`/api/v1/admin/returns/delivery-methods/${id}`, patch)),
  deleteDeliveryMethod: (id: string): Promise<unknown> => apiClient.delete(`/api/v1/admin/returns/delivery-methods/${id}`),
};
