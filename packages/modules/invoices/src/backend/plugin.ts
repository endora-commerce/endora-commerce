import type { ChannelUrlFacts } from '@endora-commerce/contracts';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AssetReadPort,
  AssetsLibraryPort,
  DocumentRenderPort,
  InvoiceAttachmentFetchPort,
  OrderReadPort,
  OrderRecord,
  OrganizationPermissionPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import {
  InvoiceService,
  type CapturedPaymentsLookup,
  type InvoiceCommandRunner,
  type InvoiceServiceLog,
  type ReturnRefundsLookup,
} from './services/invoice-service.js';
import type { LedgerNumberingLookup } from './services/vendor-number-hold.js';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { LoadAssetImage } from './pdf-components/embed-logo-images.js';
import { InvoiceNumberGenerator, createSettingsPatternResolver } from './services/invoice-number-generator.js';
import { DebitNoteService } from './services/debit-note-service.js';
import { createDocumentTimeZoneResolver } from './services/document-day.js';
import { renderDebitNotePdf } from './pdf-components/debit-note-pdf.js';
import { createInvoiceLanguagesResolver } from './services/invoice-languages.js';
import { OrderTransferDetailsService } from './services/order-transfer-details.js';
import { markInvoiceEmailed, ProformaOnOrder } from './services/proforma-on-order.js';
import { SellerSettingsResolver, type SettingsReader } from './services/seller-settings.js';
import { InvoiceEmailDispatcher, type PayerNotice } from './services/invoice-email-dispatch.js';
import { createAutoIssueReactor } from './services/auto-issue-reactor.js';
import { DeferredInvoices } from './services/deferred-invoices.js';
import { createOrderReturnsLock } from './services/order-returns-lock.js';
import { registerInvoicesAdminRoutes } from './routes.admin.js';
import { registerInvoicesCustomerRoutes } from './routes.customer.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { InvoicesTranslate } from './invoices-prose.js';

/**
 * The attach function this module hands its composition root.
 *
 * Typed on `fastify`'s own `FastifyInstance` rather than on the platform's
 * `ModulePlugin`, which `contracts/host-package.md` §1.4g classifies **A**: the
 * host does not publish it, so a packaged module cannot name it. The
 * already-packaged `quote_requests` types its attach function the same way.
 */
type ModuleAttach = (app: FastifyInstance) => Promise<void>;

/**
 * Minimal event-bus surface this module needs. Emission only: the FR-002
 * subscription moved to `backend.ts` and `ctx.subscribe` (issue #107), so this
 * no longer carries `on`.
 */
export interface InvoicesEventBus {
  /** Present on the real EventBus — used to emit invoice.issued/corrected.v1 (feature 059). */
  emit?(eventName: string, payload: { eventId: string; occurredAt: string }): void;
}

export interface InvoicesModuleOptions {
  emFactory: () => EntityManager;
  /**
   * `orders`' published read model (feature 075, Phase C). Not optional: an
   * invoice is a document *about an order*, so a module that cannot read one
   * has nothing to issue. Every read of the order rows used to be
   * `em.findOne(Order, …)` from inside this module — a query no gate can see,
   * so an invoice went on being issued against a module an operator had
   * switched off.
   */
  orderReadPort: OrderReadPort;
  /**
   * `organizations`' permission port — whether a buyer holds
   * `orders.view_organization`, which widens the ERP-imported sale documents
   * they read from their own orders' to the Organization's.
   */
  organizationPermissions: OrganizationPermissionPort;
  /**
   * This module's bundle, for the names of the lines an invoice itemises
   * beside the products, written in the invoice's language when it is issued
   * (issue #95). Absent, they are written in English.
   */
  translate?: InvoicesTranslate;
  assetReadPort: AssetReadPort;
  assetsLibrary: AssetsLibraryPort;
  saleDocumentAttachments: InvoiceAttachmentFetchPort;
  requireAdmin: RequireAdminFactory;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  settingsService: SettingsReader;
  /**
   * The five that stopped being optional in
   * `specs/110-instance-repository/` T118c.
   *
   * Each was a member of the contributed `invoicesBridge` and each was declared
   * `?`, which was true of the *contribution* and never of the module: this
   * module resolves all five itself now — the platform's two actor resolvers,
   * `transactional_emails`' sender accessor, `customer_accounts`' record and a
   * read of the channel — so no composition can decline to supply one. An
   * option that is nonetheless typed as omittable is a branch no test can
   * drive, which is what `loadAssetImage` was until D-223 and what the
   * e-mail trio still is: `emailDispatcher` was built only when all three were
   * present, so a composition that dropped one silently stopped sending
   * invoices and answered `no_sender`.
   */
  resolveAdminUserId: (req: FastifyRequest) => string | null;
  resolveCustomerContext: (req: FastifyRequest) => { customerAccountId: string; organizationId: string };
  /** US5 — transactional email sender (late-bound). */
  getTransactionalEmailSender: () => TransactionalEmailSender | undefined;
  /** US5 — recipient email for an order (customer account email). */
  resolveRecipientEmail: (order: OrderRecord) => Promise<string | null>;
  /** Issue #3387 — the payer's people the e-mail also goes to; `null` when there is no payer to tell. */
  resolvePayerNotice?: (order: OrderRecord) => Promise<PayerNotice | null>;
  /** US5 — channel default language (BCP-47). */
  resolveLanguage: (order: OrderRecord) => Promise<string>;
  /** Feature 167 (OR-14) — a channel's URL-language facts, for the e-mail's order-page link. */
  channelUrlFactsFor?: (salesChannelId: string | null) => Promise<ChannelUrlFacts | null>;
  /** Feature 059 — emits `invoice.issued.v1` / `invoice.corrected.v1`. */
  eventBus?: InvoicesEventBus;
  /**
   * Runs issuance as the `invoice.issued` Command (issue #2474); the bus
   * records its one audit entry (FR-035).
   */
  commandBus: InvoiceCommandRunner;
  /** Reports a vendor's "paid" message that is not applied (issue #3306). */
  log: InvoiceServiceLog;
  /** Feature 054 — the full audit sink (co-transactional). */
  auditLog?: AuditPort;
  /**
   * Load image bytes for InvoiceLogo from the Assets Library (avoids pdfmake
   * self-fetching `/assets/file/:id`). Used by the invoice document type's logo
   * block; kept on the handle for the wiring test (D-223).
   */
  loadAssetImage: LoadAssetImage;
  /** Mode B wait. Absent ledger degrades to today's ready path. */
  ledgerRouting?: LedgerNumberingLookup;
  /** What was captured for an order — `null` when `payments` is absent (issue #417). */
  capturedPayments?: CapturedPaymentsLookup;
  /** What the order's settled returns refunded — empty when `returns` is absent (issue #428). */
  returnRefunds?: ReturnRefundsLookup;
  /**
   * `document_templates`' render port — every invoice PDF is produced through
   * it since `specs/152-compare-pdf-template/` (the download, the regenerate,
   * the customer download and the e-mail attachment). `invoices` binds the
   * facility (owner answer N2), so it is resolved without a presence probe.
   */
  documents: Pick<DocumentRenderPort, 'render'>;
}

export interface InvoicesModuleHandle {
  /** FR-002 reactor; `backend.ts` owns its subscription. */
  autoIssueReactor: ReturnType<typeof createAutoIssueReactor>;
  /** Issue #2903 — the automatic invoices that wait for a return; the sweep asks it whether any does. */
  deferredInvoices: DeferredInvoices;
  invoiceService: InvoiceService;
  numberGenerator: InvoiceNumberGenerator;
  emailDispatcher: InvoiceEmailDispatcher;
  /** Issue #2787 (PR 3) — the debit notes; published as `debitNotePort`. */
  debitNoteService: DebitNoteService;
  /** Issue #3302 — how a buyer pays by transfer; published as `orderTransferDetailsPort`. */
  transferDetails: OrderTransferDetailsService;
  /** Issue #3448 — issues the proforma of a placed order; `index.ts` registers its outbox handler. */
  proformaOnOrder: ProformaOnOrder;
  /**
   * The logo loader this module resolved for itself (T118c).
   *
   * On the handle because that is the only place the *composed* value is
   * observable: the renderer holds it privately, and a test asserting it
   * through a rendered PDF would be asserting pdfmake. D-223's survey found it
   * supplied by one root and omitted by the other, so what this exposes is the
   * exact thing that went unnoticed.
   */
  loadAssetImage: LoadAssetImage;
  /** The labels a document was issued with (issue #2556), for its document type. */
  issuedLabels: InvoiceService['issuedLabels'];
}

export function invoicesModule(options: InvoicesModuleOptions): {
  handle: InvoicesModuleHandle;
  plugin: ModuleAttach;
} {
  const numberGenerator = new InvoiceNumberGenerator(
    createSettingsPatternResolver(options.settingsService),
  );
  const sellerSettings = new SellerSettingsResolver(options.settingsService);
  const emailOnReadyHolder: { dispatch?: (invoiceId: string) => Promise<void> } = {};
  const documentTimeZone = createDocumentTimeZoneResolver(options.settingsService);
  const documentLanguages = createInvoiceLanguagesResolver(options.settingsService, options.resolveLanguage);
  const invoiceService = new InvoiceService(
    options.emFactory,
    options.orderReadPort,
    numberGenerator,
    sellerSettings,
    options.commandBus,
    options.eventBus?.emit
      ? {
          emit: (eventName: string, payload: Record<string, unknown>) =>
            options.eventBus!.emit!(eventName, payload as { eventId: string; occurredAt: string }),
        }
      : undefined,
    async (invoiceId) => {
      await emailOnReadyHolder.dispatch?.(invoiceId);
    },
    options.ledgerRouting,
    options.capturedPayments,
    options.returnRefunds,
    { translate: options.translate },
    createOrderReturnsLock(options.emFactory),
    documentLanguages,
    documentTimeZone,
    options.log,
  );
  // T118c — built unconditionally. The three inputs used to be optional bridge
  // members, so a composition that supplied two of the three got no dispatcher
  // at all and every issued invoice answered `not_sent` / `no_sender` — a
  // plausible-looking outcome rather than a visible failure. The module
  // resolves all three itself now and there is nothing left to be absent.
  const emailDispatcher = new InvoiceEmailDispatcher({
    recordSent: (invoiceId) => markInvoiceEmailed(options.emFactory, invoiceId),
    orderReadPort: options.orderReadPort,
    invoiceService,
    documents: options.documents,
    renderDebitNote: async (note) =>
      Buffer.from(await renderDebitNotePdf(note, { translate: options.translate, labels: await debitNoteService.issuedLabels(note.id) })),
    settingsService: options.settingsService,
    getSender: options.getTransactionalEmailSender,
    resolveRecipientEmail: options.resolveRecipientEmail,
    ...(options.resolvePayerNotice ? { resolvePayerNotice: options.resolvePayerNotice } : {}),
    resolveLanguage: options.resolveLanguage,
    ...(options.channelUrlFactsFor ? { channelUrlFactsFor: options.channelUrlFactsFor } : {}),
  });
  emailOnReadyHolder.dispatch = (invoiceId) => emailDispatcher.issued(invoiceId);

  // FR-002 — the auto-issue reactor. `backend.ts` registers it through
  // `ctx.subscribe`, so a switched-off module issues nothing.
  const deferredInvoices = new DeferredInvoices({ emFactory: options.emFactory, commandBus: options.commandBus });
  const autoIssueReactor = createAutoIssueReactor({
    emFactory: options.emFactory,
    invoiceService,
    deferred: deferredInvoices,
    settingsService: options.settingsService,
    emailDispatcher,
  });

  // Issue #2787 (PR 3) — the debit notes damages withheld on returns are
  // documented by: numbered by the same generator, in the languages of the
  // order's invoice (issue #3389).
  const debitNoteService = new DebitNoteService({
    emFactory: options.emFactory,
    orders: options.orderReadPort,
    numbers: () => numberGenerator,
    sellerSettings,
    commandBus: options.commandBus,
    lineProse: { translate: options.translate },
    languages: documentLanguages,
    timeZone: documentTimeZone,
    // Issue #3284 — not awaited: a settlement does not wait for a mail server.
    email: (note, to) => {
      emailDispatcher.debitNoteIssued(note, to).catch((error: unknown) => {
        console.warn('[invoices] the debit note e-mail was not sent', {
          debitNoteId: note.id,
          error: error instanceof Error ? error.message : error,
        });
      });
    },
  });

  const proformaOnOrder = new ProformaOnOrder({
    emFactory: options.emFactory,
    orders: options.orderReadPort,
    invoices: invoiceService,
    settings: options.settingsService,
    seller: sellerSettings,
    email: emailDispatcher,
  });
  const transferDetails = new OrderTransferDetailsService(options.emFactory, sellerSettings, proformaOnOrder);

  const handle: InvoicesModuleHandle = {
    autoIssueReactor,
    deferredInvoices,
    invoiceService,
    numberGenerator,
    emailDispatcher,
    debitNoteService,
    transferDetails,
    proformaOnOrder,
    loadAssetImage: options.loadAssetImage,
    issuedLabels: (invoiceId) => invoiceService.issuedLabels(invoiceId),
  };

  const plugin: ModuleAttach = async (app: FastifyInstance) => {
    await registerInvoicesAdminRoutes(app, {
      emFactory: options.emFactory,
      orderReadPort: options.orderReadPort,
      requireAdmin: options.requireAdmin,
      invoiceService,
      deferredInvoices,
      proformaOnOrder,
      documents: options.documents,
      emailDispatcher,
      resolveAdminUserId: options.resolveAdminUserId,
      debitNotes: debitNoteService,
      debitNoteProse: { translate: options.translate },
    });
    await registerInvoicesCustomerRoutes(app, {
      emFactory: options.emFactory,
      orderReadPort: options.orderReadPort,
      assetsLibrary: options.assetsLibrary,
      saleDocumentAttachments: options.saleDocumentAttachments,
      requireCustomer: options.requireCustomer,
      resolveCustomerContext: options.resolveCustomerContext,
      organizationPermissions: options.organizationPermissions,
      invoiceService,
      transferDetails,
      debitNotes: debitNoteService,
      debitNoteProse: { translate: options.translate },
      documents: options.documents,
    });
  };

  return { handle, plugin };
}
