import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { FilterQuery } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  adminDebitNotesListQuerySchema,
  type AdminInvoiceListItem,
  type AdminInvoiceListResponse,
  type DeferredInvoiceResponse,
  type DocumentRenderPort,
  type InvoiceEmailOnIssueResponse,
  type ProformaOnOrderResponse,
  isUuidShape,
  issueInvoiceRequestSchema,
  sendInvoiceEmailRequestSchema,
  type IssueInvoiceEmailOutcome,
  type OrderReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { Invoice } from './entities/invoice.entity.js';
import { NOT_PROFORMA_PLACEHOLDER } from './services/proforma.js';
import type { DeferredInvoices } from './services/deferred-invoices.js';
import type { ProformaOnOrder } from './services/proforma-on-order.js';
import { orgInScope, withSystemScope } from '@endora-commerce/platform/tenancy';
import { invoiceOwnerOrganizationId } from './services/invoice-owner.js';
import type { InvoiceService } from './services/invoice-service.js';
import type { DebitNoteService } from './services/debit-note-service.js';
import { renderDebitNotePdf, type DebitNoteProse } from './pdf-components/debit-note-pdf.js';
import { renderInvoicePdf } from './document/render-invoice.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { InvoiceEmailDispatchResult } from './services/invoice-email-dispatch.js';
import {
  afterPosition,
  decodeInvoiceListCursor,
  encodeInvoiceListCursor,
  type InvoiceListPosition,
} from './admin-list-cursor.js';

/** Minimal email-dispatch seam — implemented by the US5 dispatcher. */
export interface InvoiceEmailDispatcher {
  dispatch(
    invoiceId: string,
    opts?: { mode?: 'attachment' | 'link'; resend?: boolean },
  ): Promise<InvoiceEmailDispatchResult>;
  sendOnIssueEnabled(salesChannelId: string | null): Promise<boolean>;
}

/**
 * Admin invoice routes (feature 047). Browse/list, view detail, download the
 * PDF (rendered on demand), issue an invoice/proforma for an order, regenerate
 * the PDF, and (re)send the invoice email.
 */
export interface InvoicesAdminDeps {
  emFactory: () => EntityManager;
  /** `orders`' published read model (feature 075, Phase C). */
  orderReadPort: OrderReadPort;
  requireAdmin: RequireAdminFactory;
  invoiceService: InvoiceService;
  /** Issue #2903 — the automatic invoices that wait for a return to be settled. */
  deferredInvoices: Pick<DeferredInvoices, 'find'>;
  proformaOnOrder: Pick<ProformaOnOrder, 'missingFor'>;
  /** `document_templates`' render port (`specs/152-compare-pdf-template/`). */
  documents: Pick<DocumentRenderPort, 'render'>;
  /**
   * T118c — required, both of them. Each was optional because the *bridge*
   * member behind it was, and a composition that omitted one got a route that
   * silently did less: no dispatcher meant every issue answered
   * `not_sent` / `no_sender`, and no resolver meant every invoice was recorded
   * as issued by nobody. The module resolves both itself now.
   */
  emailDispatcher: InvoiceEmailDispatcher;
  resolveAdminUserId: (req: FastifyRequest) => string | null;
  /** Issue #2787 (PR 3) — the debit notes damages withheld on returns are documented by. */
  debitNotes: Pick<DebitNoteService, 'list' | 'get' | 'issuedLabels'>;
  /** This module's bundle, which a note's PDF is printed from. */
  debitNoteProse: DebitNoteProse;
}

export async function registerInvoicesAdminRoutes(
  app: FastifyInstance,
  deps: InvoicesAdminDeps,
): Promise<void> {
  const { emFactory, orderReadPort, requireAdmin, invoiceService, documents } = deps;

  // List ------------------------------------------------------------------
  app.get(
    '/api/v1/admin/invoices',
    { preHandler: requireAdmin('invoices:read') },
    async (request): Promise<AdminInvoiceListResponse> => {
      const q = (request.query ?? {}) as Record<string, string | undefined>;
      // The page size asked for — what `pagination.limit` answers, an empty
      // page included (`paginationSchema`: 1–200; issue #599).
      const limit = Math.min(Math.max(Number.parseInt(q['limit'] ?? '50', 10) || 50, 1), 200);
      // Issue #1120 — decoded before any read, so a forged cursor is a 400 and
      // not an empty page.
      const after = q['cursor'] ? decodeInvoiceListCursor(q['cursor']) : null;
      const where: Record<string, unknown> = {};
      if (q['filter[status]']) where['status'] = q['filter[status]'];
      if (q['filter[orderId]']) where['orderId'] = q['filter[orderId]'];
      if (q['filter[kind]']) where['kind'] = q['filter[kind]'];
      if (q['filter[salesChannelId]']) where['salesChannelId'] = q['filter[salesChannelId]'];
      // `specs/182-related-payers/` RP-8 — the Organization an invoice belongs to (the order's
      // payer, else its buyer; an ERP row's own). Applied with the reach, after the read.
      const organizationFilter = q['filter[organizationId]']?.trim() || null;
      const issuedAt: Record<string, Date> = {};
      if (q['filter[issuedFrom]']) issuedAt['$gte'] = new Date(q['filter[issuedFrom]'] as string);
      if (q['filter[issuedTo]']) issuedAt['$lte'] = new Date(q['filter[issuedTo]'] as string);
      if (Object.keys(issuedAt).length) where['issuedAt'] = issuedAt;
      const total: Record<string, number> = {};
      if (q['filter[totalMin]'] && Number.isFinite(Number(q['filter[totalMin]'])))
        total['$gte'] = Number(q['filter[totalMin]']);
      if (q['filter[totalMax]'] && Number.isFinite(Number(q['filter[totalMax]'])))
        total['$lte'] = Number(q['filter[totalMax]']);
      if (Object.keys(total).length) where['total'] = total;

      const em = emFactory();

      // Filter by order number (business id): resolve matching orders first,
      // then constrain invoices to those order ids. A no-match short-circuits.
      //
      // Feature 080, T048 (D-169) — the lookup is `orders`' own search now. It
      // was `em.find(Order, { businessId: { $ilike } }, { limit: 500 })` here,
      // a plain read of that module's table, so it takes a read-port method and
      // not an `EntityManager`-taking apply port. The short-circuit is what
      // made it worth cutting: an absent `orders` used to answer "no invoice
      // for that order number" out of a table nobody was serving.
      const orderNumber = q['filter[orderNumber]']?.trim();
      if (orderNumber) {
        const matchingOrderIds = await orderReadPort.findIdsByBusinessIdLike(orderNumber, 500);
        if (matchingOrderIds.length === 0) {
          return { data: [], pagination: { cursor: null, hasMore: false, limit } };
        }
        where['orderId'] = { $in: matchingOrderIds };
      }

      // Issue #1120 — a page is `limit` rows the caller may see, newest first,
      // and `hasMore` says whether one more exists. The tenant scope below is
      // applied after the read (an invoice is scoped through its order's
      // organisation, which `orders` owns), so the read walks forward in
      // batches until it holds one visible row beyond the page or runs out: an
      // out-of-scope row never shortens a page, never ends the walk early, and
      // never becomes the cursor, which is always the last row answered.
      const batch = limit + 1;
      const listed: FilterQuery<Invoice>[] = [where, NOT_PROFORMA_PLACEHOLDER];
      const visible: Invoice[] = [];
      const businessIdByOrder = new Map<string, string>();
      let position: InvoiceListPosition | null = after;
      for (;;) {
        const rows: Invoice[] = await em.find(
          Invoice,
          { $and: position ? [...listed, afterPosition(position)] : listed },
          { orderBy: { issuedAt: 'desc', id: 'desc' }, limit: batch },
        );
        visible.push(...(await scoped(rows, businessIdByOrder, organizationFilter)));
        const last = rows[rows.length - 1];
        if (visible.length > limit || rows.length < batch || !last) break;
        position = { issuedAt: last.issuedAt, id: last.id };
      }
      const page = visible.slice(0, limit);
      const hasMore = visible.length > limit;
      const end = page[page.length - 1];
      return {
        data: page.map((i) => serialize(i, i.orderId ? (businessIdByOrder.get(i.orderId) ?? null) : null)),
        pagination: {
          cursor: hasMore && end ? encodeInvoiceListCursor({ issuedAt: end.issuedAt, id: end.id }) : null,
          hasMore,
          limit,
        },
      };
    },
  );

  /**
   * The rows of `rows` in the ambient tenant scope, in order. Records each
   * order's business id into `businessIdByOrder` for the serializer.
   */
  async function scoped(
    rows: Invoice[],
    businessIdByOrder: Map<string, string>,
    organizationFilter: string | null,
  ): Promise<Invoice[]> {
    const orderIds = [
      ...new Set(rows.map((r) => r.orderId).filter((id): id is string => id != null)),
    ];
    // Feature 075, Phase C — the order number and the owning organisation are
    // `orders`' fields, read over its port rather than out of its table.
    // `specs/182-related-payers/` — read under a system scope: whose invoice it is depends on
    // the order's payer, and a scoped administrator may reach the payer without reaching the
    // buyer whose order it is. Only the ids decide anything below; the reach check that
    // follows applies to the Organization billed, so nothing out of reach is answered.
    const orders =
      orderIds.length > 0
        ? await withSystemScope('invoices: the Organization an invoice bills', () => orderReadPort.findByIds(orderIds))
        : [];
    for (const o of orders) businessIdByOrder.set(o.id, o.businessId);
    const orderById = new Map(orders.map((o) => [o.id, o]));
    // Feature 050 — Invoice is transitively scoped via its Order's org; hide
    // invoices whose order is out of the ambient tenant scope. ERP-imported
    // rows without an order scope directly on `organizationId` (feature 119).
    // `specs/182-related-payers/` (FR-080, RP-8) — a paid order's invoice belongs to its
    // payer: reach and the organization filter both read the Organization billed.
    const owners = rows.map((i) => invoiceOwnerOrganizationId(i, orderById.get(i.orderId ?? '') ?? null));
    const inScope = await Promise.all(owners.map((owner) => orgInScope(owner)));
    return rows.filter((_, index) => inScope[index] && (organizationFilter === null || owners[index] === organizationFilter));
  }

  // Detail ----------------------------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/invoices/:id',
    { preHandler: requireAdmin('invoices:read') },
    async (request) => {
      return { data: await invoiceService.buildDetail(request.params.id) };
    },
  );

  // PDF (rendered on demand) ---------------------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/invoices/:id/pdf',
    { preHandler: requireAdmin('invoices:read'), config: { streamingResponse: true } },
    async (request, reply) => {
      const detail = await invoiceService.buildDetail(request.params.id);
      const pdf = await renderInvoicePdf(documents, detail);
      reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `attachment; filename="invoice-${detail.number.replace(/\W+/g, '_')}.pdf"`);
      return reply.send(pdf);
    },
  );

  // Whether issuing a document for the order sends the customer an e-mail: the panel says it before
  // it issues a proforma (issue #3448).
  app.get<{ Params: { orderId: string } }>(
    '/api/v1/admin/orders/:orderId/invoices/email-on-issue',
    { preHandler: requireAdmin('invoices:write') },
    async (request): Promise<InvoiceEmailOnIssueResponse> => {
      const order = isUuidShape(request.params.orderId) ? await orderReadPort.findById(request.params.orderId) : null;
      if (!order || !(await orgInScope(order.organizationId ?? ''))) {
        throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      }
      return { data: { enabled: await deps.emailDispatcher.sendOnIssueEnabled(order.salesChannelId ?? null) } };
    },
  );

  // Issue #3448 — why the shop, which issues proformas by itself, issued none for the order.
  app.get<{ Params: { orderId: string } }>(
    '/api/v1/admin/orders/:orderId/proforma-on-order',
    { preHandler: requireAdmin('invoices:read') },
    async (request): Promise<ProformaOnOrderResponse> => {
      const order = isUuidShape(request.params.orderId) ? await orderReadPort.findById(request.params.orderId) : null;
      if (!order || !(await orgInScope(order.organizationId ?? ''))) {
        throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      }
      const missing = await deps.proformaOnOrder.missingFor(order);
      return { data: missing.length > 0 ? { missing } : null };
    },
  );

  // Issue an invoice/proforma for an order -------------------------------
  app.post<{ Params: { orderId: string } }>(
    '/api/v1/admin/orders/:orderId/invoices',
    { preHandler: requireAdmin('invoices:write'), schema: { body: issueInvoiceRequestSchema } },
    async (request, reply) => {
      const body = issueInvoiceRequestSchema.parse(request.body ?? {});
      const issuedBy = deps.resolveAdminUserId(request) ?? undefined;
      const { detail, corrections } = await invoiceService.issueWithOutcome(request.params.orderId, body.kind, {
        ...(body.saleDate ? { saleDate: body.saleDate } : {}),
        ...(body.paymentDueDate ? { paymentDueDate: body.paymentDueDate } : {}),
        ...(issuedBy ? { issuedBy } : {}),
        // Issue #2602 — a refused duplicate number names its channel in the reader's language.
        language: await request.responseLanguage(),
      });
      const email = await sendOnIssue(deps, detail.id, detail.salesChannelId, detail.status);
      // Still a 201 whatever `email` says: the notification is best-effort
      // (FR-024) and a suppressed message must not undo an issued document.
      // Issue #2754 — so is a correction issued straight after a VAT invoice:
      // one that failed is named in `corrections.failed`, and the invoice stands.
      reply.status(201);
      return { data: detail, email, ...(corrections ? { corrections } : {}) };
    },
  );

  // Issue #2903 — the automatic invoice of an order that waits for a return ----
  app.get<{ Params: { orderId: string } }>(
    '/api/v1/admin/orders/:orderId/deferred-invoice',
    { preHandler: requireAdmin('invoices:read') },
    async (request): Promise<DeferredInvoiceResponse> => {
      const { orderId } = request.params;
      if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      const order = await orderReadPort.findById(orderId);
      if (!order || !(await orgInScope(order.organizationId ?? ''))) {
        throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      }
      const waiting = await deps.deferredInvoices.find(orderId);
      return {
        data: waiting
          ? {
              returnCaseId: waiting.returnCaseId ?? null,
              returnReference: waiting.returnReference ?? null,
              refusalCode: waiting.refusalCode ?? null,
              since: waiting.createdAt.toISOString(),
            }
          : null,
      };
    },
  );

  // Regenerate PDF — the PDF is rendered on demand, so "regenerate" actually
  // re-runs the full render pipeline (document template + pdfmake) to validate that
  // a fresh document can be produced and to surface any rendering error to the
  // operator instead of silently doing nothing. Returns the refreshed detail.
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/invoices/:id/regenerate-pdf',
    { preHandler: requireAdmin('invoices:write') },
    async (request) => {
      const detail = await invoiceService.buildDetail(request.params.id);
      await renderInvoicePdf(documents, detail);
      return { data: detail };
    },
  );

  // (Re)send the invoice email -------------------------------------------
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/invoices/:id/send-email',
    { preHandler: requireAdmin('invoices:write'), schema: { body: sendInvoiceEmailRequestSchema } },
    async (request) => {
      const body = sendInvoiceEmailRequestSchema.parse(request.body ?? {});
      // The `if (!deps.emailDispatcher)` arm that stood here is gone with T118c
      // and `no_sender` is not: a dispatcher always exists now, and it answers
      // that name itself when `transactional_emails` has announced no sender.
      // The reason word is unchanged — it was `email_not_configured` until
      // issue #149, an eighth word for one of the seven reasons a caller can
      // translate.
      // Issue #103 — the operator asked for this send explicitly, so the reason
      // it did not happen belongs in the answer rather than only in the log.
      const result = await deps.emailDispatcher.dispatch(request.params.id, {
        ...(body.mode ? { mode: body.mode } : {}),
        resend: true,
      });
      return {
        data: result.sent ? { ok: true } : { ok: false, reason: result.reason },
      };
    },
  );

  // Debit notes (issue #2787, PR 3) ----------------------------------------
  // Read-only: a note is issued by `returns` at settlement, over
  // `debitNotePort`, never from here. Its own list, not the invoice list —
  // a note is not a VAT document.
  app.get(
    '/api/v1/admin/debit-notes',
    { preHandler: requireAdmin('invoices:read') },
    async (request) => {
      const q = adminDebitNotesListQuerySchema.parse(request.query ?? {});
      return deps.debitNotes.list({
        orderId: q['filter[orderId]'],
        returnCaseId: q['filter[returnCaseId]'],
        cursor: q.cursor,
        limit: q.limit,
      });
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/debit-notes/:id',
    { preHandler: requireAdmin('invoices:read') },
    async (request) => ({ data: await deps.debitNotes.get(request.params.id) }),
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/debit-notes/:id/pdf',
    { preHandler: requireAdmin('invoices:read'), config: { streamingResponse: true } },
    async (request, reply) => {
      const note = await deps.debitNotes.get(request.params.id);
      const pdf = await renderDebitNotePdf(note, {
        ...deps.debitNoteProse,
        labels: await deps.debitNotes.issuedLabels(note.id),
      });
      reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `attachment; filename="debit-note-${note.number.replace(/\W+/g, '_')}.pdf"`);
      return reply.send(Buffer.from(pdf));
    },
  );

  // The invoice-template administration API (`/api/v1/admin/invoice-templates*`)
  // was withdrawn when invoice templates moved into *Document templates*
  // (`specs/152-compare-pdf-template/`, owner answer N4).
}

/**
 * Send-on-issue, and what became of it (issue #149).
 *
 * The dispatch result used to be awaited and dropped, so an operator who
 * clicked "issue and send" was told "issued" whether the e-mail went out or was
 * suppressed for one of seven named reasons — the last site of the #67/#78/#115
 * family. Nothing catches here: `dispatch` contains its own failures and names
 * them in the result (FR-029), and the one thing it re-throws is a presence
 * answer that must reach the caller as a 503.
 */
async function sendOnIssue(
  deps: InvoicesAdminDeps,
  invoiceId: string,
  salesChannelId: string | null,
  invoiceStatus: string,
): Promise<IssueInvoiceEmailOutcome> {
  const dispatcher = deps.emailDispatcher;
  // The `if (!dispatcher)` arm that stood here is gone with T118c: the
  // dispatcher is built unconditionally, so "this composition has no e-mail
  // surface" is no longer a state. `no_sender` is still reachable and is still
  // the honest answer — it is the dispatcher's own, for a
  // `transactional_emails` that has not announced its sender.
  if (invoiceStatus === 'pending') return { status: 'not_requested' };
  if (!(await dispatcher.sendOnIssueEnabled(salesChannelId))) return { status: 'not_requested' };
  const result = await dispatcher.dispatch(invoiceId);
  return result.sent ? { status: 'sent' } : { status: 'not_sent', reason: result.reason };
}

function serialize(i: Invoice, orderBusinessId: string | null): AdminInvoiceListItem {
  return {
    id: i.id,
    // An ERP-imported sale document may have no order: `null`, never an absent key (issue #599).
    orderId: i.orderId ?? null,
    orderBusinessId,
    salesChannelId: i.salesChannelId ?? null,
    kind: i.kind,
    number: i.number,
    issuedAt: i.issuedAt.toISOString(),
    currency: i.currency,
    total: Number(i.total),
    status: i.status,
    pdfReady: i.status === 'ready',
    createdAt: i.createdAt.toISOString(),
    updatedAt: i.updatedAt.toISOString(),
  };
}
