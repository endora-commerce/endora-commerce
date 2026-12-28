import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import { HttpError } from '@endora-commerce/platform/http';
import {
  ERROR_CODES,
  type AssetsLibraryPort,
  type DocumentRenderPort,
  type ErpSaleDocumentListResponse,
  type InvoiceAttachmentFetchPort,
  type OrderInvoiceListResponse,
  type OrderReadPort,
  type OrderTransferDetailsPort,
  type OrderTransferDetailsResponse,
  orderAwaitsTransfer,
  type OrganizationPermissionPort,
  type OrderRecord,
  isUuidShape,
  documentDayOf,
} from '@endora-commerce/contracts';
import { InvoiceExternalAttachment } from './entities/invoice-external-attachment.entity.js';
import { Invoice } from './entities/invoice.entity.js';
import type { InvoiceService } from './services/invoice-service.js';
import type { DebitNoteService } from './services/debit-note-service.js';
import { renderInvoicePdf } from './document/render-invoice.js';
import { renderDebitNotePdf, type DebitNoteProse } from './pdf-components/debit-note-pdf.js';

export interface InvoicesCustomerDeps {
  emFactory: () => EntityManager;
  /** `orders`' published read model — the customer-scoped order read (issue #669). */
  orderReadPort: OrderReadPort;
  /** `assets_library` — resolves signed URLs for private attachment bytes. */
  assetsLibrary: AssetsLibraryPort;
  /**
   * This module's own attachment fetch registry (feature 134, T061): the
   * provider of the document's source system, or `null` when none is present.
   */
  saleDocumentAttachments: InvoiceAttachmentFetchPort;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => { customerAccountId: string; organizationId: string };
  /**
   * `organizations`' permission port: whether the buyer holds
   * `orders.view_organization`, which decides how many of the Organization's
   * ERP-imported sale documents they read.
   */
  organizationPermissions: OrganizationPermissionPort;
  invoiceService: InvoiceService;
  transferDetails: OrderTransferDetailsPort;
  /** Issue #3284 — the debit notes of the buyer's returns, and the language they are drawn in. */
  debitNotes: Pick<DebitNoteService, 'getOfOrder' | 'issuedLabels'>;
  debitNoteProse: DebitNoteProse;
  /** `document_templates`' render port (`specs/152-compare-pdf-template/`). */
  documents: Pick<DocumentRenderPort, 'render'>;
}

/**
 * The organization permission that widens a buyer's order scope from the
 * orders they placed to every order of their Organization — declared by
 * `orders` (`specs/170-organization-roles/` FR-049).
 */
const ORDERS_VIEW_ORGANIZATION = 'orders.view_organization';

/**
 * Storefront customer invoice routes (feature 047, US4). A customer lists and
 * downloads invoices for an order they may read under the order read scope
 * (issue #669). Only `ready` invoices are exposed.
 */
export async function registerInvoicesCustomerRoutes(
  app: FastifyInstance,
  deps: InvoicesCustomerDeps,
): Promise<void> {
  const {
    emFactory,
    orderReadPort,
    assetsLibrary,
    saleDocumentAttachments,
    requireCustomer,
    resolveCustomerContext,
    organizationPermissions,
    invoiceService,
    transferDetails,
    documents,
  } = deps;

  /**
   * The order, if the caller may read it — decided by `orders` itself, so these
   * routes and `GET /api/v1/orders/:id` share one rule: a regular member reaches
   * only the orders they placed, a holder of `orders.view_organization` every
   * order of the Organization (issue #669, `specs/170-organization-roles/` FR-049). Anything else answers 404.
   */
  async function ownedOrderOr404(req: FastifyRequest, orderId: string): Promise<OrderRecord> {
    const order = await orderReadPort.findByIdForCustomer(orderId, resolveCustomerContext(req));
    if (!order) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
    return order;
  }

  /**
   * The ERP-imported sale documents of `rows` the caller may read, under the
   * rule an order's invoices follow: a holder of `orders.view_organization`
   * (the *Administrator* implicitly) reads every document of the Organization;
   * anyone else reads only a document of an order they may read — decided by
   * `orders` itself through {@link ownedOrderOr404}'s port, so the two lists
   * cannot disagree. A document tied to no order is the Organization's, and only
   * a holder reads it.
   */
  async function readableSaleDocuments(
    ctx: { customerAccountId: string; organizationId: string },
    rows: readonly Invoice[],
  ): Promise<Invoice[]> {
    if (rows.length === 0) return [];
    const subject = { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId };
    if (await organizationPermissions.can(subject, ORDERS_VIEW_ORGANIZATION)) return [...rows];
    const readableOrders = new Set<string>();
    for (const orderId of new Set(rows.map((row) => row.orderId).filter((id): id is string => !!id))) {
      if (await orderReadPort.findByIdForCustomer(orderId, subject)) readableOrders.add(orderId);
    }
    return rows.filter((row) => !!row.orderId && readableOrders.has(row.orderId));
  }

  app.get<{ Params: { id: string } }>(
    '/api/v1/orders/:id/invoices',
    { preHandler: requireCustomer },
    async (request): Promise<OrderInvoiceListResponse> => {
      await ownedOrderOr404(request, request.params.id);
      const em = emFactory();
      const rows = await em.find(
        Invoice,
        { orderId: request.params.id, status: 'ready' },
        { orderBy: { issuedAt: 'desc' } },
      );
      return {
        data: rows.map((i) => ({
          id: i.id,
          kind: i.kind,
          number: i.number,
          issuedAt: i.issuedAt.toISOString(),
          issuedOn: documentDayOf(i),
          currency: i.currency,
          total: Number(i.total),
          downloadHref: `/api/v1/orders/${request.params.id}/invoices/${i.id}/pdf`,
        })),
      };
    },
  );

  /**
   * Issue #3291 — how the buyer pays an order they placed with a bank transfer. The seller's
   * account is given only to the member who placed the order, only while the order awaits the
   * transfer, and with nothing else of the seller's data. A colleague who may read the order
   * gets `null`, as does an order paid another way, settled or cancelled.
   */
  app.get<{ Params: { id: string } }>(
    '/api/v1/orders/:id/transfer-details',
    { preHandler: requireCustomer },
    async (request): Promise<OrderTransferDetailsResponse> => {
      const order = await ownedOrderOr404(request, request.params.id);
      if (
        order.placedByCustomerAccountId !== resolveCustomerContext(request).customerAccountId ||
        !orderAwaitsTransfer(order)
      ) {
        return { data: null };
      }
      return { data: await transferDetails.forOrder(order) };
    },
  );

  app.get<{ Params: { id: string; invoiceId: string } }>(
    '/api/v1/orders/:id/invoices/:invoiceId/pdf',
    { preHandler: requireCustomer, config: { streamingResponse: true } },
    async (request, reply) => {
      await ownedOrderOr404(request, request.params.id);
      const em = emFactory();
      const inv = await em.findOne(Invoice, {
        id: request.params.invoiceId,
        orderId: request.params.id,
        status: 'ready',
      });
      if (!inv) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Invoice not found.');
      const detail = await invoiceService.buildDetail(inv.id);
      const pdf = await renderInvoicePdf(documents, detail);
      reply
        .header('content-type', 'application/pdf')
        .header('content-disposition', `attachment; filename="invoice-${detail.number.replace(/\W+/g, '_')}.pdf"`);
      return reply.send(pdf);
    },
  );

  /** Issue #3284 — the debit note of a return, to whoever may read the return's order. */
  app.get<{ Params: { id: string; noteId: string } }>(
    '/api/v1/orders/:id/debit-notes/:noteId/pdf',
    { preHandler: requireCustomer, config: { streamingResponse: true } },
    async (request, reply) => {
      await ownedOrderOr404(request, request.params.id);
      const note = await deps.debitNotes.getOfOrder(request.params.id, request.params.noteId);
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

  app.get(
    '/api/v1/account/organization/invoices',
    { preHandler: requireCustomer },
    async (request): Promise<ErpSaleDocumentListResponse> => {
      const ctx = resolveCustomerContext(request);
      const em = emFactory();
      const rows = await readableSaleDocuments(
        ctx,
        await em.find(
          Invoice,
          { origin: 'erp_import', organizationId: ctx.organizationId, status: 'ready' },
          { orderBy: { issuedAt: 'desc' } },
        ),
      );
      const attachmentsByInvoice = new Map<string, InvoiceExternalAttachment[]>();
      if (rows.length > 0) {
        const attachments = await em.find(InvoiceExternalAttachment, {
          invoiceId: { $in: rows.map((row) => row.id) },
        });
        for (const attachment of attachments) {
          const bucket = attachmentsByInvoice.get(attachment.invoiceId) ?? [];
          bucket.push(attachment);
          attachmentsByInvoice.set(attachment.invoiceId, bucket);
        }
      }
      return {
        data: rows.map((row) => ({
          id: row.id,
          kind: row.kind,
          number: row.number,
          documentKind: row.externalDocumentRef?.documentKind ?? 'invoice',
          issuedAt: row.issuedAt.toISOString(),
          issuedOn: documentDayOf(row),
          currency: row.currency,
          total: Number(row.total),
          orderId: row.orderId ?? null,
          attachments: (attachmentsByInvoice.get(row.id) ?? []).map((attachment) => ({
            id: attachment.id,
            fileName: attachment.fileName,
            contentType: attachment.contentType ?? null,
            downloadHref: `/api/v1/account/organization/invoices/${row.id}/attachments/${attachment.id}`,
          })),
        })),
      };
    },
  );

  app.get<{ Params: { invoiceId: string; attachmentId: string } }>(
    '/api/v1/account/organization/invoices/:invoiceId/attachments/:attachmentId',
    { preHandler: requireCustomer, config: { streamingResponse: true } },
    async (request, reply) => {
      const ctx = resolveCustomerContext(request);
      const em = emFactory();
      if (!isUuidShape(request.params.invoiceId)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sale document not found.');
      }
      const invoice = await em.findOne(Invoice, {
        id: request.params.invoiceId,
        origin: 'erp_import',
        organizationId: ctx.organizationId,
        status: 'ready',
      });
      // A document the caller may not read is answered as one that does not
      // exist, as an order invoice outside their reach is.
      if (!invoice || (await readableSaleDocuments(ctx, [invoice])).length === 0) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sale document not found.');
      }
      if (!isUuidShape(request.params.attachmentId)) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
      }
      const attachment = await em.findOne(InvoiceExternalAttachment, {
        id: request.params.attachmentId,
        invoiceId: invoice.id,
      });
      if (!attachment) {
        throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
      }
      if (!attachment.assetId) {
        const ensured = await saleDocumentAttachments.ensureAttachmentBytes({
          invoiceId: invoice.id,
          attachmentId: attachment.id,
          organizationId: ctx.organizationId,
        });
        if (!ensured) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Attachment not found.');
        }
        attachment.assetId = ensured.assetId;
      }
      const asset = await assetsLibrary.getAsset(attachment.assetId);
      return reply.redirect(asset.url);
    },
  );
}
