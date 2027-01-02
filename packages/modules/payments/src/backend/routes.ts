import type { FastifyInstance } from 'fastify';
import {
  checkRefundAnomalyRequestSchema,
  receivePaymentRequestSchema,
  refundAnomaliesOf,
  settlementMismatchesOf,
  type OrderAmountDueReadPort,
  type PaymentMethodReadPort,
} from '@endora-commerce/contracts';
import { SETTLEMENT_MISMATCH_KEY, type ReceivePaymentHandler } from './services/receive-payment-handler.js';
import { assertAmountNotLowered } from './services/payment-retry-service.js';
import type { RefundAnomalyCheckService } from './services/refund-anomaly-check.js';
import type { PaymentService } from './services/payment-service.js';
import type { PaymentAttemptCloseService } from './services/payment-attempt-close-service.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Payments routes (feature 034).
 *
 *   POST /api/v1/payments/receive            — receive_payment ingress (FR-022)
 *   POST /api/v1/admin/orders/:id/payments/retry — open a retry Payment (FR-024)
 *   POST /api/v1/admin/orders/:id/payments/:paymentId/close — close an attempt with no result (#3807)
 *   GET  /api/v1/admin/orders/:id/payments   — full payment history (FR-026)
 *   POST /api/v1/admin/orders/:id/payments/:paymentId/refund-anomalies/:anomalyId/check
 *                                            — staff compared it with the provider (issue #4036)
 *
 * The buyer's own retry is a separate file (`routes.customer.ts`, issue #264):
 * it authorises differently, guards the Organization's ability to transact, and
 * starts the gateway session this one deliberately does not.
 *
 * The ingress is admin-guarded for the MVP; a signed PSP-webhook auth path is a
 * follow-up (the offline reference adapters are settled by an admin anyway).
 *
 * All of them gate on this module's own codes. They used to gate on `catalog:read`
 * and `catalog:write`, which meant an operator who could edit a product could
 * read every payment's provider payload and declare an arbitrary payment
 * settled. The reasoning for the pair, and for there being no third code for the
 * ingress, is in `manifest.ts` beside the declaration.
 *
 * The ingress body is `receivePaymentRequestSchema` rather than
 * `receivePaymentSchema`: the two differ only in `providerDetails`, which is
 * bounded for the operator-supplied path and left open for the gateway modules
 * that build the payload in code.
 */
export interface PaymentsRoutesDeps {
  requireAdmin: RequireAdminFactory;
  receiveHandler: ReceivePaymentHandler;
  paymentService: PaymentService;
  refundAnomalyCheck: RefundAnomalyCheckService;
  attemptClose: PaymentAttemptCloseService;
  paymentMethodRead: PaymentMethodReadPort;
  /** Issue #3757 — what settled returns left to pay. */
  orderAmountDue: OrderAmountDueReadPort;
}

export async function registerPaymentsRoutes(
  app: FastifyInstance,
  deps: PaymentsRoutesDeps,
): Promise<void> {
  app.post(
    '/api/v1/payments/receive',
    {
      preHandler: deps.requireAdmin('payments:write'),
      schema: { body: receivePaymentRequestSchema },
    },
    async (request) => {
      const body = receivePaymentRequestSchema.parse(request.body);
      const result = await deps.receiveHandler.receive(body);
      return { data: result };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/payments/retry',
    { preHandler: deps.requireAdmin('payments:write') },
    async (request, reply) => {
      // `opened` is discarded here on purpose: the operator asked for the next
      // attempt and gets it, whether it had to be created or was already open.
      // The buyer-facing twin routes on that difference — see
      // `routes.customer.ts` — because only it starts a provider session.
      await assertAmountNotLowered(deps.orderAmountDue, request.params.id);
      const { payment } = await deps.paymentService.openRetry(request.params.id);
      reply.status(201);
      return { data: serializePayment(payment) };
    },
  );

  app.post<{ Params: { id: string; paymentId: string; anomalyId: string } }>(
    '/api/v1/admin/orders/:id/payments/:paymentId/refund-anomalies/:anomalyId/check',
    { preHandler: deps.requireAdmin('payments:write'), config: { request: { body: checkRefundAnomalyRequestSchema } } },
    async (request) => {
      const { id, paymentId, anomalyId } = request.params;
      const { seenCount } = checkRefundAnomalyRequestSchema.parse(request.body ?? {});
      return { data: serializePayment(await deps.refundAnomalyCheck.check(id, paymentId, anomalyId, seenCount)) };
    },
  );

  app.post<{ Params: { id: string; paymentId: string } }>(
    '/api/v1/admin/orders/:id/payments/:paymentId/close',
    { preHandler: deps.requireAdmin('payments:write') },
    async (request) => ({
      data: serializePayment(await deps.attemptClose.close(request.params.id, request.params.paymentId)),
    }),
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/payments',
    { preHandler: deps.requireAdmin('payments:read') },
    async (request) => {
      const payments = await deps.paymentService.listForOrder(request.params.id);
      const order = await deps.paymentService.orderPaymentState(request.params.id);
      // Only a payment at a gateway has a page to be stuck on: a bank transfer simply waits.
      const methods = await deps.paymentMethodRead.findByIds([...new Set(payments.map((p) => p.paymentMethodId))]);
      const atGateway = new Set(methods.filter((method) => method.kind === 'gateway').map((method) => method.id));
      const secondPayment = payments.length > 0 ? await deps.orderAmountDue.findSecondPayment(request.params.id) : null;
      return {
        data: payments.map((p) => ({
          ...serializePayment(p),
          closable: p.status === 'awaiting_payment' && atGateway.has(p.paymentMethodId),
        })),
        order: { paymentStatus: order.paymentStatus, changedAt: order.changedAt?.toISOString() ?? null },
        // Issue #3807 — what was received and what is still owed to the customer.
        ...(secondPayment?.owed ? { secondPayment: { paid: secondPayment.paid, due: secondPayment.due, owed: secondPayment.owed, ...(secondPayment.receivedAfter ? { receivedAfter: secondPayment.receivedAfter } : {}) } } : {}),
      };
    },
  );
}

function serializePayment(p: {
  id: string;
  orderId: string;
  paymentMethodId: string;
  status: string;
  amount: string;
  refundedAmount?: string;
  currency: string;
  paidAt?: Date | null;
  externalReference?: string | null;
  providerDetails?: Record<string, unknown> | null;
  failureReason?: string | null;
  attemptNo: number;
  closedAt?: Date | null;
  updatedAt?: Date | null;
}) {
  return {
    id: p.id,
    orderId: p.orderId,
    paymentMethodId: p.paymentMethodId,
    status: p.status,
    amount: Number(p.amount),
    refundedAmount: Number(p.refundedAmount ?? '0'),
    refundedAt: (p.providerDetails?.['refundedAt'] as string | undefined) ?? null,
    refundReference: (p.providerDetails?.['refundReference'] as string | undefined) ?? null,
    // A settlement that was not applied because its amount or currency differs
    // from what the attempt was owed (`ReceivePaymentHandler.receive`).
    settlementMismatch: p.providerDetails?.[SETTLEMENT_MISMATCH_KEY] ?? null,
    // Issue #3765 — every one of them, oldest first; the field above is the latest.
    settlementMismatches: settlementMismatchesOf(p.providerDetails),
    // Issue #4036 — refunds that were reported and could not simply be booked, oldest first, the checked ones included.
    refundAnomalies: refundAnomaliesOf(p.providerDetails),
    updatedAt: p.updatedAt ? p.updatedAt.toISOString() : null,
    currency: p.currency,
    paidAt: p.paidAt ? p.paidAt.toISOString() : null,
    externalReference: p.externalReference ?? null,
    providerDetails: p.providerDetails ?? null,
    failureReason: p.failureReason ?? null,
    attemptNo: p.attemptNo,
    // Issue #3807 — an operator closed the attempt then, before it had a result.
    closedAt: p.closedAt ? p.closedAt.toISOString() : null,
  };
}
