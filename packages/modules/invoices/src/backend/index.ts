import type { EntityManager } from '@mikro-orm/postgresql';
import type { Redis } from 'ioredis';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { EventBus } from '@endora-commerce/platform/events';
import type {
  AdminI18nTranslatePort,
  AdminRolePort,
  AssetReadPort,
  AssetsLibraryPort,
  DocumentRenderPort,
  DocumentTypeRegistryPort,
  CorrectiveInvoicePort,
  DebitNotePort,
  CustomerAccountReadPort,
  EmailDefaultsRegistryPort,
  ErpSaleDocumentWritePort,
  InvoiceCopyHostPort,
  InvoiceKsefAssignmentPort,
  InvoiceNumberingHostPort,
  InvoicePaidHostPort,
  InvoiceLedgerRoutingPort,
  InvoicePdfPort,
  OrderTransferDetailsPort,
  InvoiceReadPort,
  IssuedCorrectionReadPort,
  OrderEmailLanguagePort,
  OrderAmountDueReadPort,
  OrderReadPort,
  OrganizationPermissionPort,
  PaymentAttemptStatus,
  PaidOrderRecipientsPort,
  PaymentReadPort,
  ReturnCaseCommandPort,
  ReturnRefundSettledEventV1,
  UnfinishedSettlementReadPort,
  ReturnRefundReadPort,
  SettingNoticeRegistryPort,
  SettingWriteValidatorRegistryPort,
  SettingsAdminPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import { ORDER_HOOKABLE_ACTIONS, RETURN_REFUND_SETTLED_EVENT, moneySum } from '@endora-commerce/contracts';

/**
 * A payment attempt whose amount was captured: paid, or paid and since
 * refunded in part or in full (a refund is the return's to record, not the
 * invoice's).
 */
const CAPTURED: ReadonlySet<PaymentAttemptStatus> = new Set(['paid', 'partially_refunded', 'refunded']);
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  effectiveState,
  lazyPort,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import { z } from 'zod';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { FastifyRequest } from 'fastify';
import type { InvoicePlacementApplyPort } from '../ports/index.js';
import { invoicesModule, type InvoicesModuleOptions, type InvoicesModuleHandle } from './plugin.js';
import { startDeferredInvoiceSweep } from './workers/deferred-invoice-sweep-worker.js';
import { createInvoiceEmailProducer, startInvoiceEmails, type InvoiceEmailProducer } from './workers/invoice-email-worker.js';
import { CorrectiveInvoiceProvider } from './services/corrective-invoice.js';
import { ErpSaleDocumentWritePortService } from './services/erp-sale-document-write-port.js';
import { InvoicePdfBlockRegistry } from './services/invoice-pdf-block-registry.js';
import { InvoiceAttachmentFetchRegistry } from './services/invoice-attachment-fetch-registry.js';
import { InvoicePlacementApplyService } from './services/invoice-placement-apply-port.js';
import { InvoiceCopyHostService } from './services/invoice-copy-host.service.js';
import { IssuedCorrectionReadService } from './services/issued-correction-read-port.js';
import { InvoiceReadService, createInvoicePdfPort } from './services/invoice-read-port.js';
import type { InvoiceNumberGenerator } from './services/invoice-number-generator.js';
import { createDocumentTimeZoneResolver } from './services/document-day.js';
import { NumberingConfigurationService } from './services/numbering-configuration.js';
import { createNumberingPatternValidator } from './services/numbering-write-validator.js';
import { createProformaOnOrderNotice } from './services/proforma-on-order.js';
import {
  createAssetImageLoader,
  createChannelUrlFactsResolver,
  createPayerNoticeResolver,
  createRecipientEmailResolver,
  createReturnRefundsLookup,
} from './services/cross-module-context.js';
import { INVOICE_ISSUED_DEFAULT } from './email-templates/invoice-issued.default.js';
import { DEBIT_NOTE_ISSUED_DEFAULT, INVOICE_CORRECTION_ISSUED_DEFAULT } from './email-templates/return-documents.default.js';
import { PROFORMA_ISSUED_DEFAULT } from './email-templates/proforma-issued.default.js';
import { InvoiceExternalAttachment } from './entities/invoice-external-attachment.entity.js';
import { InvoiceLine } from './entities/invoice-line.entity.js';
import { InvoiceDeferredIssue } from './entities/invoice-deferred-issue.entity.js';
import { InvoiceNumberCounter } from './entities/invoice-number-counter.entity.js';
import { DebitNote } from './entities/debit-note.entity.js';
import { DebitNoteLine } from './entities/debit-note-line.entity.js';
import { createInvoiceDocumentType } from './document/invoice-document-type.js';
import type { InvoicesTranslate } from './invoices-prose.js';
import { GRANT_DONE_SETTING, grantDocumentTemplatesAccess } from './document/document-templates-grant.js';
import { Invoice } from './entities/invoice.entity.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  INVOICES_MERGE_PARTICIPATION_KEY,
  InvoiceOrganizationMergeParticipant,
} from './merge/organization-merge-participant.js';

/**
 * `invoices` — a document module with a late-bound verifier (feature 072,
 * wave 2, T113).
 *
 * **`InvoicesBridge` is gone** (`specs/110-instance-repository/` T118c). Six
 * options used to be one contributed object — naming the acting admin,
 * resolving the calling customer, finding the transactional e-mail sender and a
 * recipient address, picking the e-mail's language, and loading logo bytes from
 * `assets_library` — written as closures in `backend/src/composition.ts` and
 * again in `backend/test/helpers/test-server.ts`. Re-derived member by member,
 * none was a composition's answer to give:
 *
 *  - the acting admin and the calling customer are the platform's own
 *    `adminContextResolver` and `customerContextResolver`, read from the
 *    cradle, which is what every other module that takes a request actor does;
 *  - the transactional sender is `transactional_emails`' published
 *    `transactionalEmailSenderAccessor`, an accessor because that module
 *    announces its sender later than this one composes;
 *  - the recipient address is `customer_accounts`' published record, the
 *    order's language `orders`' `orderEmailLanguagePort`, and the logo bytes
 *    `assets_library`' `assetReadPort` — the first and the last in
 *    `services/cross-module-context.ts`, so the mappings are testable with
 *    nothing composed.
 *
 * Five of the six were **optional** options, and the harness omitted one of
 * them entirely (D-223). They are required now: an option no composition may
 * decline to supply is not an option, and typing one as omittable leaves a
 * branch no test can drive.
 *
 * **Blocks another module renders are a contribution registry, not an
 * option.** `invoicePdfBlockRegistry` is this module's own; a module that
 * declares an invoice template block registers its renderer, its description
 * and the per-render data it needs from its own composition root, and a
 * deployment without that module simply has no such section on the PDF. It
 * replaced the `ksefVerificationResolver` contribution point a root had to
 * fill (`specs/134-paid-module-extraction/` T063, T126): only this repository's
 * reference root filled it, so an instance composed through the platform
 * rendered no KSeF verification block with `ksef` installed and on, and this
 * module's cradle carried a name belonging to a module that may be absent.
 * Same distinction `pwa`'s auto-trigger resolvers drew — absence removes a
 * feature, it does not weaken a check.
 *
 * `commandBus` and `auditLog` are both required: issuance and correction run
 * as the `invoice.issued` and `invoice.corrected` Commands, whose bus records
 * their one entry in the document's own transaction (FR-035, issue #2474), and
 * the second is the co-transactional sink for template writes. An invoice is a
 * legal document, so "issued but unrecorded" is the wrong failure to leave
 * reachable by omission.
 */

export interface InvoicesCradle {
  /** Whether this process consumes queues, and the connection to build a consumer on (issue #2903). */
  readonly processRunsWorkers: boolean;
  readonly moduleQueueRedis: Redis | undefined;
  /** Issue #3513 — the producing side of the e-mails about an issued document. */
  readonly invoiceEmailProducer: InvoiceEmailProducer;
  readonly commandBus: CommandBus;
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  readonly auditLogService: AuditPort;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  readonly settingsReadPort: InvoicesModuleOptions['settingsService'];
  /** Platform-owned name — how this composition names the acting admin. */
  readonly adminContextResolver: (req: FastifyRequest) => { adminUserId: string };
  /** Platform-owned name — how this composition names the calling customer. */
  readonly customerContextResolver: (
    req: FastifyRequest,
  ) => { customerAccountId: string; organizationId: string };
  /**
   * `transactional_emails`' late-bound sender, read per send. It answers
   * `undefined` until that module announces it, which is later than this module
   * composes — the reason it is an accessor rather than the sender itself.
   */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  /** The blocks other modules render onto the PDF (T063/T126). */
  readonly invoicePdfBlockRegistry: InvoicePdfBlockRegistry;
  readonly invoiceAttachmentFetchRegistry: InvoiceAttachmentFetchRegistry;
  readonly invoices: { handle: InvoicesModuleHandle; plugin: unknown };
  readonly invoiceService: InvoicesModuleHandle['invoiceService'];
  readonly invoiceNumberGenerator: InvoicesModuleHandle['numberGenerator'];
  readonly invoicesNumberingConfiguration: NumberingConfigurationService;
}

export function registerModule(ctx: ModuleContext): void {
  // This module's bundle, for the invoice labels and line names it writes in
  // the invoice's language (issue #95). Resolved per call, so the gate stays live.
  const translate: InvoicesTranslate = (key, language, params, options) =>
    lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
      'invoices',
      key,
      language,
      params,
      options,
    );
  ctx.di.register({
    /**
     * Feature 078, D-95.3 / D-95.4 — the boot-time numbering configuration.
     *
     * The `settingsAdminService` port is resolved here, inside the factory,
     * rather than from the boot hook: `settings` is non-deactivatable, so the
     * gate has no state in which it says no, but keeping the resolution at the
     * point of use is the rule the rest of the tree follows.
     */
    invoicesNumberingConfiguration: ctx
      .asFunction(({ emFactory }: InvoicesCradle) => {
        const settingsAdmin = lazyPort<SettingsAdminPort>(ctx, 'settingsAdminService');
        return new NumberingConfigurationService(emFactory, () => settingsAdmin, ctx.log);
      })
      .singleton(),

    /**
     * `specs/134-paid-module-extraction/` T063 / T126 — the contributed PDF
     * block seam, a **contribution registry** and a plain `di.register` on
     * purpose. A contributor pushes its block from `ctx.onBoot`, which runs
     * whatever this module's effective state is, so a `providePort` gate here
     * would stop the backend from starting for an operator who switched
     * invoicing off. Presence is answered per render and per descriptor read,
     * keyed on the contributor recorded with each block; the policy is stated
     * at the class.
     */
    invoicePdfBlockRegistry: ctx
      .asFunction(
        () => new InvoicePdfBlockRegistry((moduleId) => effectiveState.isPresent(moduleId)),
      )
      .singleton(),

    /**
     * Feature 134, T061 (`research.md` D12) — the ERP attachment fetch seam, a
     * **contribution registry** and a plain `di.register` on purpose. A
     * connector pushes its provider from `ctx.onBoot`, which runs whatever this
     * module's effective state is, so a `providePort` gate here would stop the
     * backend from starting for an operator who switched invoicing off. The
     * presence question is answered per download, keyed on the contributor
     * recorded with each provider; the policy is stated at the class.
     */
    invoiceAttachmentFetchRegistry: ctx
      .asFunction(({ emFactory }: InvoicesCradle) => {
        const context = new ErpSaleDocumentWritePortService(emFactory);
        return new InvoiceAttachmentFetchRegistry(
          (input) => context.resolveAttachmentContext(input),
          (moduleId) => effectiveState.isPresent(moduleId),
        );
      })
      .singleton(),

    invoiceEmailProducer: ctx
      .asFunction(({ moduleQueueRedis }: InvoicesCradle) => createInvoiceEmailProducer(moduleQueueRedis))
      .singleton(),

    invoices: ctx
      .asFunction(({ emFactory, eventBus, auditLogService, commandBus }: InvoicesCradle) => {
        const cradle = (): InvoicesCradle => ctx.cradle<InvoicesCradle>();
        const result = invoicesModule({
          emFactory,
          // Feature 075, Phase C — `orders`' published read model, resolved per
          // call. The five reads it replaces were `em.findOne(Order, …)` /
          // `em.find(OrderItem, …)` in this module's own services and routes:
          // deactivation drops no tables, so they kept answering out of an
          // `orders` an operator had switched off. `orders` is already a
          // binding dependency of this manifest and the edge stays fail-closed.
          orderReadPort: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
          // Which of the Organization's ERP-imported sale documents a buyer
          // reads: the order-invoice rule (`orders.view_organization`).
          // `organizations` is already a binding dependency of this manifest
          // and is non-deactivatable, so the edge adds no off-state.
          organizationPermissions: lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
          translate,
          assetReadPort: lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
          assetsLibrary: lazyPort<AssetsLibraryPort>(ctx, 'assetsLibraryPort'),
          // Feature 134, T061 — this module's own registry, not a connector's
          // port: it dispatches on the document's source system and answers
          // `null` for a provider that is absent, off or unknown.
          saleDocumentAttachments: cradle().invoiceAttachmentFetchRegistry,
          eventBus,
          enqueueIssuedEmail: (invoiceId) => cradle().invoiceEmailProducer.enqueue(invoiceId),
          commandBus,
          log: ctx.log,
          auditLog: auditLogService,
          settingsService: lazyPort<InvoicesModuleOptions['settingsService']>(
            ctx,
            'settingsReadPort',
          ),
          requireAdmin: deferRequireAdmin(() => ctx.cradle<InvoicesCradle>().requireAdmin),
          requireCustomer: (req, reply) =>
            ctx.cradle<InvoicesCradle>().requireCustomer(req, reply),
          // T118c — the platform's own actor resolvers, read per request. Both
          // were `invoicesBridge` members spelling the identical closure in two
          // roots: `resolveAdminUserId` was `adminContextResolver(req).adminUserId`
          // in `composition.ts` verbatim, and `resolveCustomerContext` was
          // `customerContextResolver(req)` minus the impersonator field this
          // module does not read. That is the shape `mfa` found in two of its
          // six members and `pwa` in one of its eight.
          resolveAdminUserId: (req) => cradle().adminContextResolver(req).adminUserId,
          resolveCustomerContext: (req) => cradle().customerContextResolver(req),
          // Read per send: `transactional_emails` announces its sender after
          // this module composes, so the accessor is the value and the sender
          // is whatever it answers at the moment the e-mail goes out.
          getTransactionalEmailSender: () => cradle().transactionalEmailSenderAccessor(),
          resolveRecipientEmail: createRecipientEmailResolver(
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          ),
          // Issue #3387 — the payer's people, from `related_payers` when it is present.
          resolvePayerNotice: createPayerNoticeResolver(
            (moduleId) => effectiveState.isPresent(moduleId),
            () => lazyPort<PaidOrderRecipientsPort>(ctx, 'paidOrderRecipientsPort'),
          ),
          resolveLanguage: (order) => lazyPort<OrderEmailLanguagePort>(ctx, 'orderEmailLanguagePort').languageOf(order),
          channelUrlFactsFor: createChannelUrlFactsResolver(emFactory),
          loadAssetImage: createAssetImageLoader(lazyPort<AssetReadPort>(ctx, 'assetReadPort')),
          // `specs/152-compare-pdf-template/` — every invoice PDF is produced
          // by `document_templates`, which this manifest binds (owner answer N2).
          documents: lazyPort<DocumentRenderPort>(ctx, 'documentRenderPort'),
          // Issue #417 — what was captured for an order, from `payments` when
          // it is present (a `degrades-without` dependency of this manifest).
          capturedPayments: {
            capturedFor: async (orderId) => {
              if (!effectiveState.isPresent('payments')) return null;
              const captured = (await lazyPort<PaymentReadPort>(ctx, 'paymentReadPort').listByOrderId(orderId)).filter(
                (p) => CAPTURED.has(p.status),
              );
              if (captured.length === 0) return null;
              const due = lazyPort<OrderAmountDueReadPort>(ctx, 'orderAmountDueReadPort');
              const [amountDue, second] = [await due.findByOrderId(orderId), await due.findSecondPayment(orderId)];
              // Each captured attempt once, and what was refunded from it (review of PR #423).
              return {
                captured: moneySum(captured.map((p) => p.amount)),
                refunded: moneySum(captured.map((p) => p.refundedAmount)),
                reportedOfPaidByHand: moneySum(captured.map((p) => p.reportedOfPaidByHand ?? '0.00')),
                returnedOutside: moneySum([amountDue?.overpaymentReturned ?? 0, second?.returnedOutside ?? 0]),
              };
            },
          },
          // What the order's settled return cases refunded, took back and
          // reduced (issues #428, #435, #876, #1364), from `returns` when it
          // is present (a `degrades-without` dependency of this manifest).
          returnRefunds: createReturnRefundsLookup(
            (moduleId) => effectiveState.isPresent(moduleId),
            () => lazyPort<ReturnRefundReadPort>(ctx, 'returnRefundReadPort'),
            // Issue #2754 — the corrections a complaint settled before the
            // order's first VAT invoice waits for, issued straight after it.
            () => lazyPort<ReturnCaseCommandPort>(ctx, 'returnCaseCommandPort'),
            // Issue #2903 — a return being settled, which that invoice waits for.
            () => lazyPort<UnfinishedSettlementReadPort>(ctx, 'unfinishedSettlementReadPort'),
          ),
          ledgerRouting: {
            numberingModeFor: async (salesChannelId) => {
              if (!effectiveState.isPresent('invoice_ledger')) return 'endora';
              return lazyPort<InvoiceLedgerRoutingPort>(
                ctx,
                'invoiceLedgerRoutingPort',
              ).numberingModeFor(salesChannelId);
            },
            activeVendorModuleId: async () => {
              if (!effectiveState.isPresent('invoice_ledger')) return null;
              return lazyPort<InvoiceLedgerRoutingPort>(
                ctx,
                'invoiceLedgerRoutingPort',
              ).activeVendorModuleId();
            },
          },
        });
        return result;
      })
      .singleton(),
  });

  ctx.di.providePort(
    'invoiceService',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.invoiceService).singleton(),
  );
  ctx.di.providePort<InvoiceNumberingHostPort>(
    'invoiceNumberingHostPort',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.invoiceService).singleton(),
  );
  ctx.di.providePort<InvoicePaidHostPort>(
    'invoicePaidHostPort',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.invoiceService).singleton(),
  );
  ctx.di.providePort<InvoiceKsefAssignmentPort>(
    'invoiceKsefAssignmentPort',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.invoiceService).singleton(),
  );
  ctx.di.providePort<InvoiceCopyHostPort>(
    'invoiceCopyHostPort',
    ctx
      .asFunction(({ emFactory }: InvoicesCradle) => {
        const orders = lazyPort<OrderReadPort>(ctx, 'orderReadPort');
        return new InvoiceCopyHostService(emFactory, orders);
      })
      .singleton(),
  );
  /**
   * Issue #2787 (PR 3) — the debit note a return's damages are documented by.
   * Gated like every name here: with `invoices` off, resolving it answers
   * `MODULE_DISABLED`, and `returns` (a `degrades-without` edge) records the
   * note `unavailable` instead of asking.
   */
  ctx.di.providePort<DebitNotePort>(
    'debitNotePort',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.debitNoteService).singleton(),
  );
  ctx.di.providePort(
    'invoiceNumberGenerator',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.numberGenerator).singleton(),
  );
  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // Four inbound sites read the `Invoice` entity — `orders` twice, `ksef`
  // twice. `invoiceReadPort` is that read; `invoicePdfPort` is the document
  // surface `orders` renders from, and it is a port rather than a relocation
  // even though the two builders behind it are pure. See its note: the
  // question a document asks is Constitution XVII's, not FR-013's.
  // ---------------------------------------------------------------------------

  ctx.di.providePort<InvoiceReadPort>(
    'invoiceReadPort',
    ctx.asFunction(({ emFactory }: InvoicesCradle) => new InvoiceReadService(emFactory)).singleton(),
  );

  // Issue #2903 — what the correction issued under a key credits, line by line.
  ctx.di.providePort<IssuedCorrectionReadPort>(
    'issuedCorrectionReadPort',
    ctx.asFunction(({ emFactory }: InvoicesCradle) => new IssuedCorrectionReadService(emFactory)).singleton(),
  );

  ctx.di.providePort<ErpSaleDocumentWritePort>(
    'erpSaleDocumentWritePort',
    ctx
      .asFunction(({ emFactory }: InvoicesCradle) => new ErpSaleDocumentWritePortService(emFactory))
      .singleton(),
  );

  // Issue #3302 — how a buyer pays by bank transfer, for `orders`' confirmation e-mail.
  ctx.di.providePort<OrderTransferDetailsPort>(
    'orderTransferDetailsPort',
    ctx.asFunction(({ invoices }: InvoicesCradle) => invoices.handle.transferDetails).singleton(),
  );

  ctx.di.providePort<InvoicePdfPort>(
    'invoicePdfPort',
    ctx
      .asFunction(({ invoices }: InvoicesCradle) =>
        createInvoicePdfPort({
          invoiceService: invoices.handle.invoiceService,
          documents: lazyPort<DocumentRenderPort>(ctx, 'documentRenderPort'),
        }),
      )
      .singleton(),
  );

  /**
   * The empty proforma order placement opened until 0.118.0, on the **caller's** `EntityManager`
   * (feature 080, T048; D-169).
   *
   * `orders` imported this module's `Invoice` class for it until T048 — a
   * co-transactional seam D-78 point 2 ruled permanent, held by
   * `invoices_order_fk` (`on delete restrict`): the row cannot exist before its
   * order does, and the order does not commit until placement returns. The
   * constraint and the transaction are unchanged; what moved is the statement,
   * to the module that owns the table. `InvoicePlacementApplyPort` is declared
   * in this module's `ports/` directory rather than in
   * `@endora-commerce/contracts`, because it takes a MikroORM `EntityManager`
   * and FR-034 keeps that package free of them.
   *
   * It is a **gated** registration like every other name here, which is the
   * half `orders` writing the row itself could never have: an operator who has
   * switched invoicing off gets no row in a switched-off module's table.
   *
   * No core module calls it since issue #3448: placement writes no document. It
   * stays registered while the port is deprecated.
   */
  ctx.di.providePort<InvoicePlacementApplyPort>(
    'invoicePlacementApplyPort',
    ctx.asFunction(() => new InvoicePlacementApplyService()).singleton(),
  );

  /**
   * The corrective invoice a return settlement issues (feature 046 / 047 US3),
   * as this module's port instead of a class both roots constructed (T143c).
   *
   * This is the entry the ledger was worth building for: the two roots built it
   * with **different** number generators. Production passed an accessor onto
   * `invoiceNumberGenerator`, the module's one instance; the harness built a
   * second `InvoiceNumberGenerator` over a second pattern resolver, so every
   * corrective number a test drew came out of a counter the module could not
   * see. One instance now, in both compositions, and it stops answering when
   * `invoices` is switched off — which a root's copy never did, correction
   * numbers and all.
   *
   * The generator is still reached through an accessor rather than
   * destructured: it is this module's own gated port, so resolving it while
   * this registration is built asks the gate at composition time, which is what
   * took the backend down for an operator who had switched the module off.
   */
  const numberGenerator = lazyPort<InvoiceNumberGenerator>(ctx, 'invoiceNumberGenerator');
  ctx.di.providePort<CorrectiveInvoicePort>(
    'correctiveInvoicePort',
    ctx
      .asFunction(
        ({ emFactory, eventBus, commandBus }: InvoicesCradle) =>
          new CorrectiveInvoiceProvider(
            emFactory,
            () => numberGenerator,
            commandBus,
            eventBus,
            {
              numberingModeFor: async (salesChannelId) => {
                if (!effectiveState.isPresent('invoice_ledger')) return 'endora';
                return lazyPort<InvoiceLedgerRoutingPort>(
                  ctx,
                  'invoiceLedgerRoutingPort',
                ).numberingModeFor(salesChannelId);
              },
              activeVendorModuleId: async () => {
                if (!effectiveState.isPresent('invoice_ledger')) return null;
                return lazyPort<InvoiceLedgerRoutingPort>(
                  ctx,
                  'invoiceLedgerRoutingPort',
                ).activeVendorModuleId();
              },
            },
            // A line is named in the languages of the invoice it corrects (issues #885, #2556).
            { translate },
            lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            // A document is dated in its channel's zone (issue #3424).
            createDocumentTimeZoneResolver(lazyPort<InvoicesModuleOptions['settingsService']>(ctx, 'settingsReadPort')),
          ),
      )
      .singleton(),
  );

  /**
   * FR-002 — auto-issue on an order status change (issue #107).
   *
   * A bare `eventBus.on` here meant the heaviest write in the sweep that found
   * this: a switched-off `invoices` still issued a numbered legal document, took
   * a number out of the sequence and e-mailed the PDF, with no surface an
   * operator could see it on. `ctx.subscribe` gates it on the effective state.
   */
  ctx.subscribe('order.status_changed.v1', async (payload) => {
    await ctx
      .cradle<InvoicesCradle>()
      .invoices.handle.autoIssueReactor.onOrderStatusChanged(payload);
  });

  // Issue #3448 — the proforma of an order placed with a bank transfer, where the channel asks for
  // it. An outbox row, written with the order and delivered after it commits, at least once.
  ctx.commandHooks([
    {
      id: 'proforma-on-order',
      on: ORDER_HOOKABLE_ACTIONS.place,
      phase: 'afterCommit',
      handler: ({ data }) =>
        ctx
          .cradle<InvoicesCradle>()
          .invoices.handle.proformaOnOrder.afterPlacement({ id: data.orderId, salesChannelId: data.salesChannelId }),
    },
  ] as const);

  /**
   * Issue #2903 — a return finished: the order's automatic invoice that waited
   * for it is issued. A settlement whose decision was dropped finishes nothing
   * and emits nothing, and an event can be lost; the sweep below covers both.
   */
  ctx.subscribe(RETURN_REFUND_SETTLED_EVENT, async (payload) => {
    const { orderId } = payload as unknown as ReturnRefundSettledEventV1;
    if (orderId) await ctx.cradle<InvoicesCradle>().invoices.handle.autoIssueReactor.resume(orderId);
  });

  /**
   * Issue #3284 — a correction just issued is e-mailed to the buyer, as an
   * invoice is, when `invoices.email.send_on_issue` is on.
   */
  ctx.subscribe('invoice.corrected.v1', async (payload) => {
    const { invoiceId } = payload as unknown as { invoiceId: string };
    await ctx.cradle<InvoicesCradle>().invoices.handle.emailDispatcher.issued(invoiceId);
  });

  // The clock of the waiting invoices (issue #2903): a Job Scheduler and its
  // consumer, attached in a routes body as every worker in the tree is —
  // see `workers/deferred-invoice-sweep-worker.ts`.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<InvoicesCradle>();
    const { deferredInvoices, autoIssueReactor } = cradle.invoices.handle;
    await startDeferredInvoiceSweep({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      hasWaiting: () => deferredInvoices.hasWaiting(),
      resumeAll: () => autoIssueReactor.resumeAll(),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  // The e-mails about an issued document (issue #3513): `workers/invoice-email-worker.ts`.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<InvoicesCradle>();
    app.addHook('onClose', () => cradle.invoiceEmailProducer.close());
    startInvoiceEmails({
      dispatcher: cradle.invoices.handle.emailDispatcher,
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });

  ctx.routes(async (app) => {
    const plugin = ctx.cradle<InvoicesCradle>().invoices.plugin as (
      a: typeof app,
    ) => Promise<void>;
    await plugin(app);
  });

  /**
   * The default subject and content for the 1 transactional email this
   * module declares in its manifest (T143a).
   *
   * These were fourteen `emailDefaultsRegistry.register(...)` calls in
   * `composition.ts`, each importing a template constant out of the module that
   * owns it — a root reaching into seven modules to hand their own content to
   * an eighth. Each module registers its own now.
   *
   * `ctx.onBoot` rather than a registration: the registry is *read* once, by
   * `transactional_emails`' boot reconciler inside its plugin body. Boot hooks
   * run during composition and plugin bodies only when the Fastify app is
   * built, so this always lands first — by construction, not by ordering luck.
   */
  ctx.onBoot(async () => {
    // Feature 075, Phase C — the registry's published shape. Still a
    // **contribution**, not a call: the classification in the
    // deactivation-consequence ledger is unchanged, and must be — the host
    // filters by contributor at enumeration, so this must not become an edge
    // that fails closed.
    const defaults = lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort');
    defaults.register('invoice_issued', INVOICE_ISSUED_DEFAULT, 'invoices');
    defaults.register('invoice_correction_issued', INVOICE_CORRECTION_ISSUED_DEFAULT, 'invoices');
    defaults.register('debit_note_issued', DEBIT_NOTE_ISSUED_DEFAULT, 'invoices');
    defaults.register('proforma_issued', PROFORMA_ISSUED_DEFAULT, 'invoices');
  });

  // Issue #3448 — the setting that issues proformas says when it cannot. What it asks runs when the
  // Settings screen is read, never at boot; the registry filters it by contributor, as below.
  const proformaOnOrderNotice = createProformaOnOrderNotice({
    channels: (language) => ctx.cradle<InvoicesCradle>().invoices.handle.proformaOnOrder.channels(language),
    missingIn: (channelId) => ctx.cradle<InvoicesCradle>().invoices.handle.proformaOnOrder.missingIn(channelId),
  });

  /**
   * Feature 078, D-95.2 — the settings-write validator, a **contribution**.
   *
   * Deliberately its own hook, and deliberately without a presence probe. The
   * host filters by contributor at enumeration (`SettingWriteValidatorRegistry`
   * states the policy at the class), so probing here would make switching
   * `invoices` back on require a restart before its numbering rule applied
   * again. It is kept separate from the numbering-configuration hook below
   * because a hook that both works and contributes is a `mixed-boot-hook`, and
   * its remedy is to split it — never to probe the top of it.
   */
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(
      ctx,
      'settingWriteValidatorRegistry',
    );
    validators.register(createNumberingPatternValidator());
    lazyPort<SettingNoticeRegistryPort>(ctx, 'settingNoticeRegistry').register(proformaOnOrderNotice);
  });

  /**
   * Feature 078, D-95.3 / D-95.4 — the grandfather write and the collision
   * report. A **working** hook, and it deliberately does not probe presence.
   *
   * The write is a one-time migration of this module's own configuration.
   * Activation is reversible and a migration is not, so gating it on an
   * operator's activation choice means a deployment that happened to have
   * `invoices` off during the upgrade gets the new `{channel}` default applied
   * to its first channel and its invoice numbers change shape. The entry in
   * `BOOT_HOOKS_WITHOUT_PRESENCE` says the same thing where the ledger is read.
   * The hook writes at most three rows, once, and does nothing on every later
   * boot.
   */
  ctx.onBoot(async () => {
    await ctx.cradle<InvoicesCradle>().invoicesNumberingConfiguration.reconcile();
  });

  /**
   * The *Invoice* document type (`specs/152-compare-pdf-template/`), pushed into
   * `document_templates`' registry. A **contribution-only** hook and
   * deliberately without a presence probe: the registry answers a type only
   * while its module is present, so a probe that returned early would leave
   * invoices without a document type after an operator switched them back on,
   * until the next restart.
   */
  ctx.onBoot(() => {
    const { invoicePdfBlockRegistry, invoices } = ctx.cradle<InvoicesCradle>();
    lazyPort<DocumentTypeRegistryPort>(ctx, 'documentTypeRegistry').register(
      createInvoiceDocumentType({
        contributed: invoicePdfBlockRegistry,
        loadAssetImage: invoices.handle.loadAssetImage,
        translate,
        issuedLabels: invoices.handle.issuedLabels,
      }),
    );
  });

  /**
   * Owner answers N3 and P2 — the one-time grant that keeps invoice editors
   * able to edit invoice templates in *Document templates*. A **working** hook,
   * so it decides presence first and outside anything that could catch it
   * (D-68): with invoicing off nothing is written, and the grant runs the first
   * boot invoicing is present again. Once it has run, a hidden setting says so
   * and it never runs again.
   *
   * It opens no scope of its own. The platform runs every boot hook inside the
   * system scope it enters for that module (`boot: invoices`, entry point
   * `boot`), so the hook already crosses organisations and that access is
   * already recorded. `enterSystemScope` is for starting a detached execution
   * — a worker, a timer — and calling it here recorded a second widening on
   * every boot, labelled `worker` although nothing but the boot ran it.
   */
  ctx.onBoot(async () => {
    if (!effectiveState.isPresent('invoices')) return;
    const settings = lazyPort<InvoicesModuleOptions['settingsService']>(ctx, 'settingsReadPort');
    const settingsAdmin = lazyPort<SettingsAdminPort>(ctx, 'settingsAdminService');
    const outcome = await grantDocumentTemplatesAccess({
      roles: lazyPort<AdminRolePort>(ctx, 'adminRolePort'),
      isDone: () => settings.get(GRANT_DONE_SETTING, null, z.boolean()),
      markDone: async () => {
        await settingsAdmin.setValueForAllChannels(GRANT_DONE_SETTING, true, null, { actorAdminUserId: null });
      },
    });
    if (outcome.status === 'granted' && outcome.roleCodes.length > 0) {
      ctx.log.info({ roleCodes: outcome.roleCodes }, '[invoices] granted document template access to roles');
    }
  });

  /**
   * `specs/192-organization-merge/` T044 — this module's part of an
   * Organization merge: the loser's invoices move to the survivor in the
   * `records` phase, through `invoice.merge_reassign`; the issued documents are
   * not touched (FR-043). Registration only; the platform's runner calls it.
   */
  ctx.merge.participate(
    'organization',
    INVOICES_MERGE_PARTICIPATION_KEY,
    new InvoiceOrganizationMergeParticipant({
      emFactory: () => ctx.cradle<InvoicesCradle>().emFactory(),
      commandBus: () => ctx.cradle<InvoicesCradle>().commandBus,
    }),
  );
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  InvoiceLine,
  InvoiceNumberCounter,
  InvoiceDeferredIssue,
  DebitNote,
  DebitNoteLine,
  InvoiceExternalAttachment,
  Invoice,
];
