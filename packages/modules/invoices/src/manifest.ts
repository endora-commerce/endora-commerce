import { defineModuleManifest, defineModuleSettingsManifest } from '@endora-commerce/contracts';

/**
 * Invoices module — manifest (feature 047-invoices-module).
 *
 * Owns invoice generation (proforma / VAT invoice / correction), the per-channel
 * numbering engine, the WYSIWYG PDF templates, seller company settings, and
 * email delivery (through the transactional_emails module). Scalar settings are
 * declared here and seeded by the module-lifecycle ManifestReconciler on boot;
 * all are Sales-Channel-scopable through the standard settings scoping.
 */

export const INVOICES_SETTING_CODES = {
  SELLER_TAX_ID: 'invoices.seller.tax_id',
  SELLER_COMPANY_DATA: 'invoices.seller.company_data',
  AUTO_ISSUE_TRIGGER_STATUS: 'invoices.auto_issue.trigger_status',
  /** Issue #2556 — the language a document is issued in first; the buyer's is printed beside it. */
  PRIMARY_LANGUAGE: 'invoices.primary_language',
  /** Issue #3448 — whether placing an order to be paid by transfer issues its proforma. */
  PROFORMA_ISSUE_ON_ORDER: 'invoices.proforma.issue_on_order',
  EMAIL_SEND_ON_ISSUE: 'invoices.email.send_on_issue',
  EMAIL_DELIVERY_MODE: 'invoices.email.delivery_mode',
  NUMBERING_INVOICE_PATTERN: 'invoices.numbering.invoice.pattern',
  NUMBERING_PROFORMA_PATTERN: 'invoices.numbering.proforma.pattern',
  NUMBERING_CORRECTION_PATTERN: 'invoices.numbering.correction.pattern',
  /** Issue #2787 (PR 3) — the debit notes' series. */
  NUMBERING_DEBIT_NOTE_PATTERN: 'invoices.numbering.debit_note.pattern',
  STOREFRONT_BASE_URL: 'invoices.storefront_base_url',
} as const;

export const invoicesSettingsManifest = defineModuleSettingsManifest({
  moduleCode: 'invoices',
  groups: [{ code: 'invoices', name: 'Invoices' }],
  settings: [
    {
      // Feature 073 — the operator's activation control. Platform-wide.
      code: 'invoices.enabled',
      name: 'Invoices enabled',
      description:
        'Switches invoice issuance, corrections, the PDF renderer and the customer-facing invoice list on or off. Nothing is dropped: issued invoices, their numbering sequence and their templates stay in the database, and issuance resumes from the same sequence when you switch it back on.',
      groupCode: 'invoices',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: INVOICES_SETTING_CODES.SELLER_TAX_ID,
      name: 'Seller VAT / NIP',
      description:
        'Your company VAT/NIP number printed on every invoice as the seller. Sales-channel value overrides the global value.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: INVOICES_SETTING_CODES.SELLER_COMPANY_DATA,
      name: 'Seller company data',
      description:
        'Seller (your company) data printed on invoices: { legalName, addressLine1, addressLine2, postalCode, city, country, bankName, bankAccount, swift, email, phone }. JSON object.',
      groupCode: 'invoices',
      valueType: 'json',
      defaultValue: {},
    },
    {
      code: INVOICES_SETTING_CODES.AUTO_ISSUE_TRIGGER_STATUS,
      name: 'Auto-issue on order status',
      description:
        'Order status code that automatically issues a VAT invoice when reached (e.g. "paid"). Empty = manual issuance only.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: INVOICES_SETTING_CODES.PROFORMA_ISSUE_ON_ORDER,
      name: 'Proforma for bank transfer orders',
      description: "Placing an order to be paid by transfer issues its proforma and uses a number. Fill in the seller's account first.",
      groupCode: 'invoices',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      code: INVOICES_SETTING_CODES.PRIMARY_LANGUAGE,
      name: 'Primary language of invoices',
      description:
        "The language of your accounting and KSeF. The order's language is printed beside it when that is another one.",
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: 'pl-PL',
      enumOptions: ['pl-PL', 'en-US'],
    },
    {
      code: INVOICES_SETTING_CODES.EMAIL_SEND_ON_ISSUE,
      name: 'Email invoice on issue',
      description:
        'When enabled, an invoice, a correction or a debit note is emailed to the customer automatically once issued.',
      groupCode: 'invoices',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      code: INVOICES_SETTING_CODES.EMAIL_DELIVERY_MODE,
      name: 'Invoice email delivery mode',
      description:
        'Whether the invoice email carries the PDF as an attachment or a link to the storefront customer panel download.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: 'attachment',
      enumOptions: ['attachment', 'link'],
    },
    // Feature 078, D-95.3 — the three numbering defaults carry `{channel}`.
    //
    // Every channel used to resolve one and the same default, so *creating a
    // sales channel* armed a duplicate: two channels drew sequence 1 in the
    // same year, rendered one string, and the second issuance died on
    // `invoices_number_unique`. The operator never had to open this screen for
    // that to happen, which is why the fix is in the default rather than only
    // in the write refusal.
    //
    // `previousDefaultValues` names the pre-D-95 string so `ManifestReconciler`
    // migrates a deployment that never overrode it instead of refusing to boot.
    // The system-default channel is pinned back to the old pattern by this
    // module's boot hook, so no existing series changes shape.
    {
      code: INVOICES_SETTING_CODES.NUMBERING_INVOICE_PATTERN,
      name: 'Invoice numbering pattern',
      description:
        'Format for VAT invoice numbers. Tokens: {seq}, {seq:N} (zero-padded), {channel} (the sales channel code), {YYYY}, {YY}, {MM}. The sequence resets yearly, per channel, while the number itself must be unique across the whole platform — so a pattern shared by two channels needs {channel} in it.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: 'FV {seq}/{channel}/{YYYY}',
      previousDefaultValues: ['FV {seq}/{YYYY}'],
    },
    {
      code: INVOICES_SETTING_CODES.NUMBERING_PROFORMA_PATTERN,
      name: 'Proforma numbering pattern',
      description:
        'Format for proforma numbers. Tokens: {seq}, {seq:N} (zero-padded), {channel} (the sales channel code), {YYYY}, {YY}, {MM}. The sequence resets yearly, per channel, while the number itself must be unique across the whole platform — so a pattern shared by two channels needs {channel} in it.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: 'PRO {seq}/{channel}/{YYYY}',
      previousDefaultValues: ['PRO {seq}/{YYYY}'],
    },
    {
      code: INVOICES_SETTING_CODES.NUMBERING_CORRECTION_PATTERN,
      name: 'Correction numbering pattern',
      description:
        'Format for corrective-invoice numbers. Tokens: {seq}, {seq:N} (zero-padded), {channel} (the sales channel code), {YYYY}, {YY}, {MM}. The sequence resets yearly, per channel, while the number itself must be unique across the whole platform — so a pattern shared by two channels needs {channel} in it.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: 'KOR {seq}/{channel}/{YYYY}',
      previousDefaultValues: ['KOR {seq}/{YYYY}'],
    },
    {
      // Issue #2787 (PR 3) — debit notes for damages withheld on returns are
      // numbered in a series of their own. New, so it has no previous default;
      // the system-default channel is pinned to `NK {seq}/{YYYY}` like the others.
      code: INVOICES_SETTING_CODES.NUMBERING_DEBIT_NOTE_PATTERN,
      name: 'Debit note numbering pattern',
      description:
        'Format for debit-note numbers (damages withheld on returns). Tokens: {seq}, {seq:N} (zero-padded), {channel} (the sales channel code), {YYYY}, {YY}, {MM}. The sequence resets yearly, per channel, while the number itself must be unique across the whole platform — so a pattern shared by two channels needs {channel} in it.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: 'NK {seq}/{channel}/{YYYY}',
    },
    {
      code: INVOICES_SETTING_CODES.STOREFRONT_BASE_URL,
      name: 'Storefront base URL (for invoice email links)',
      description:
        'Base URL used to build the customer-panel invoice download link in link-mode emails (e.g. https://shop.example.com). Empty = links disabled.',
      groupCode: 'invoices',
      valueType: 'string',
      defaultValue: '',
    },
    {
      // `specs/152-compare-pdf-template/` (owner answers N3, P2) — whether the
      // one-time grant of the document-template permissions to the roles that
      // hold the invoice permissions has run. Written once, by the module's own
      // boot hook; hidden because it is bookkeeping, not a control.
      code: 'invoices.document_templates_grant_done',
      name: 'Document template access granted',
      description:
        'Set by the platform once roles allowed to view or edit invoices have also been given the document template permissions, after invoice templates moved to Document templates. Not meant to be changed.',
      groupCode: 'invoices',
      valueType: 'boolean',
      defaultValue: false,
      hidden: true,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'invoices',
  name: 'Invoices',
  description: 'Invoice generation, numbering, corrections, and email delivery; invoice PDF layouts are designed in Document templates.',
  version: '2.0.0',
  // `auth` owns the `requireAdmin` port and the customer guard this module
  // resolves; feature 072 made both container resolutions.
  // `ksef` is deliberately absent: it reads `invoiceService`, so declaring it
  // here would close a cycle. The KSeF verification block reaches this module
  // as a contribution a root fills, not as a port this module resolves.
  //
  // `assets_library` and `customer_accounts` joined in
  // `specs/110-instance-repository/` T118c, when `invoicesBridge` was retired:
  // the operator's logo is `assetReadPort` and the invoice e-mail's recipient
  // is `customerAccountReadPort`, both resolved by this module now and both
  // reached through a composition root's closure before. Binding edges, and
  // **neither costs an operator a control** — derived and not waived: both
  // owners declare `activation.nonDeactivatable`, so there is no switchable
  // owner for a `refuses-without` sentence to describe. That is the same answer
  // `mfa` and `product_feeds` came to and a different one from `returns`, and
  // the difference is the owners', not the consumer's.
  //
  // `document_templates` and `admin_roles` joined in
  // `specs/152-compare-pdf-template/`. Every invoice PDF is produced by the
  // document-template facility, and an invoice that cannot be printed is not
  // a degrade worth offering, so the edge binds: the lifecycle refuses to
  // switch document templates off while invoicing is on (owner answer N2).
  // `admin_roles` is where the one-time grant of the document-template
  // permissions writes (N3); it is non-deactivatable.
  dependencies: [
    // `_i18n` owns `adminI18nService`, from which an invoice's PDF labels and
    // non-product line names are taken in the invoice's language (issue #95).
    // It declares `activation.nonDeactivatable`, so the edge costs no operator
    // an activation control.
    '_i18n',
    'admin_roles',
    'assets_library',
    'auth',
    'customer_accounts',
    'document_templates',
    'orders',
    'organizations',
    'settings',
    'transactional_emails',
  ],
  nonBindingDependencies: [
    {
      moduleId: 'invoice_ledger',
      name: 'invoiceLedgerRoutingPort',
      kind: 'degrades-without',
      whenAbsent: 'Issuance stays Endora-numbered and ready; mode B wait is ignored.',
      reason:
        'InvoiceService.issue holds pending only when the ledger module is present and numbering is vendor.',
    },
    {
      moduleId: 'payments',
      name: 'paymentReadPort',
      kind: 'degrades-without',
      whenAbsent:
        "An issued invoice records as paid the order's stored total when the order is paid, and nothing otherwise.",
      reason:
        'InvoiceService.issue records as paid what was captured for the order (issue #417), which the payments module knows.',
    },
    {
      moduleId: 'returns',
      name: 'returnRefundReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'An issued invoice deducts from what was paid only the refunds the payments module recorded; a return refunded by hand or credited to the credit limit is not deducted.',
      reason:
        'InvoiceService.issue deducts the refunds a settled return made outside payments (issue #428), which the returns module records.',
    },
    {
      moduleId: 'returns',
      name: 'returnCaseCommandPort',
      kind: 'degrades-without',
      whenAbsent: 'An issued VAT invoice is followed by no corrective invoice: no complaint can be waiting for one.',
      reason:
        'InvoiceService.issue issues, straight after an order\'s first VAT invoice, the corrective invoices of the complaints settled before it (issue #2754), through the returns module.',
    },
    {
      moduleId: 'returns',
      name: 'unfinishedSettlementReadPort',
      kind: 'degrades-without',
      whenAbsent: 'A VAT invoice is issued without asking whether a return of the order is still being settled: no return can be.',
      reason:
        'InvoiceService.issue refuses, and automatic issuing defers, the first VAT invoice of an order with a return whose settlement was started and not finished (issue #2903), which the returns module knows.',
    },
    {
      moduleId: 'related_payers',
      name: 'paidOrderRecipientsPort',
      kind: 'degrades-without',
      whenAbsent: 'The invoice e-mail of an order another organization pays for goes to the buyer alone.',
      reason:
        'InvoiceEmailDispatcher sends the invoice also to the payer\'s members who see the orders it pays for (issue #3387), which the related_payers module knows.',
    },
  ],
  settings: invoicesSettingsManifest,
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  // Feature 047 — admin-editable transactional email owned by this module.
  transactionalEmails: [
    {
      code: 'invoice_issued',
      name: 'Invoice issued',
      group: 'invoices',
      variables: [
        { key: 'invoice.number', label: 'Invoice number', sampleValue: 'FV 26/2026' },
        { key: 'invoice.total', label: 'Invoice total', sampleValue: '6 648,15' },
        { key: 'invoice.currency', label: 'Currency', sampleValue: 'PLN' },
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        { key: 'invoice.downloadUrl', label: 'Download link', sampleValue: 'https://shop.example.com/orders/…' },
      ],
    },
    // Issue #3284 — sent under the same setting as the invoice.
    {
      code: 'invoice_correction_issued',
      name: 'Corrective invoice issued',
      group: 'invoices',
      variables: [
        { key: 'invoice.number', label: 'Corrective invoice number', sampleValue: 'FK 3/2026' },
        { key: 'invoice.total', label: 'Corrected amount', sampleValue: '14.13' },
        { key: 'invoice.currency', label: 'Currency', sampleValue: 'PLN' },
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        { key: 'invoice.downloadUrl', label: 'Download link', sampleValue: 'https://shop.example.com/orders/…' },
      ],
    },
    {
      code: 'debit_note_issued',
      name: 'Debit note issued',
      group: 'invoices',
      variables: [
        { key: 'debitNote.number', label: 'Debit note number', sampleValue: 'NK 1/2026' },
        { key: 'debitNote.total', label: 'Debit note total', sampleValue: '2.00' },
        { key: 'debitNote.currency', label: 'Currency', sampleValue: 'PLN' },
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        { key: 'debitNote.downloadUrl', label: 'Link to the return', sampleValue: 'https://shop.example.com/returns/…' },
      ],
    },
    // Issue #3459 — a proforma is a request for payment and has a template of its own.
    {
      code: 'proforma_issued',
      name: 'Proforma issued',
      group: 'invoices',
      variables: [
        { key: 'proforma.number', label: 'Proforma number', sampleValue: 'PF 26/2026' },
        { key: 'proforma.total', label: 'Proforma total', sampleValue: '6648.15' },
        { key: 'proforma.currency', label: 'Currency', sampleValue: 'PLN' },
        { key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' },
        { key: 'proforma.orderUrl', label: 'Order page link', sampleValue: 'https://shop.example.com/orders/…' },
      ],
    },
  ],
  permissions: [
    // Issue #177 (advisory, D-175) — the list filters by organization with the
    // shared organization picker, which lists through `customers:read`.
    {
      code: 'invoices:read',
      label: 'View invoices and download invoice PDFs',
      requires: ['customers:read'],
    },
    { code: 'invoices:write', label: 'Issue/correct invoices and configure invoicing' },
  ],
  /**
   * The error codes this module owns — feature 090 Phase 3
   * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md`
   * §1.1). This is where each sentence is looked up from: `errors.<CODE>` in this
   * module's own `i18n/{en,pl}.json`, which holds all of them in both
   * languages. The first three came from the routing capture described below;
   * `INVOICE_ORDER_REFUNDED` was minted later (issue #417) and is recorded in
   * `MINTED_ERROR_CODES` instead.
   *
   * The list is answer-preserving, not a judgement (§6.2 and §6.5): it is exactly
   * what the prefix chain in `@endora-commerce/mod-i18n` routes here today,
   * copied from the frozen capture at
   * `backend/test/fixtures/error-code-routing/chain-answers.ts` rather than
   * re-derived. Re-routing a code to a better owner is
   * `specs/082-error-code-ownership/rulings.md` §9's remaining work and is
   * deliberately not done here.
   *
   * **This module's list and this module's `throw`s are two different sets, in
   * both directions**, because ownership follows the domain noun and never the
   * thrower (D-95.2). `INVOICE_NOT_READY` is declared here and raised **only** by
   * `orders`, at both ends of its invoice-download path — `GET
   * /api/v1/orders/:id/invoice` and `POST /api/v1/admin/orders/bulk/print-invoices`,
   * both in that module's `routes.ts`. Going the other way, five
   * codes this module does raise belong elsewhere and are absent below:
   * `ORDER_NOT_FOUND` is `orders`', and `NOT_FOUND`, `VALIDATION_FAILED`,
   * `VERSION_CONFLICT` and `INTERNAL` are the platform's.
   *
   * **One more code a reader will look for here and not find.**
   * `PDF_GENERATION_FAILED` reads like this module's — it renders every invoice
   * PDF — and is `comparisons`', by the chain's own `code ===
   * ERROR_CODES.PDF_GENERATION_FAILED` rule. Nothing here raises it: this
   * module's PDF path throws no `HttpError` at all.
   *
   * **The tokens come off the raise sites, not off the bundle.** The envelope's
   * `refusalToken` (`packages/platform/src/http/error-envelope.ts`) reads exactly
   * one member of `details` — `code` — as the tail of `errors.<CODE>.<token>`, so
   * the token set is the set of values this module's raise sites can put there.
   * Unlike `carts` there is no enum and no named type here: every value is a bare
   * string literal, so the set is complete once the raise sites are enumerated,
   * and enumerating them completely is the whole of the work. Each token list
   * below is in raise-site order.
   *
   * - `INVOICE_NUMBER_ALREADY_ISSUED` — `duplicate-number-refusal.ts` throws it
   *   twice. The second throw writes `code: sameChannel ? 'same_channel' :
   *   'other_channel'`; the first, taken when the row holding the number has been
   *   deleted between the constraint violation and the read, deliberately passes
   *   no `code` and so answers the tokenless base sentence.
   * - `INVOICE_NUMBER_PATTERN_COLLIDES` — `numbering-write-validator.ts` throws it
   *   twice too, `{ code: 'no_sequence_token' }` for the self-collision and
   *   `code: 'other_channel'` for the pairwise one. Two separate throws in one
   *   file: an author who stopped at the first grep hit would declare one token
   *   and lose the other.
   * - `INVOICE_NOT_READY` — neither raise site passes `details` at all, so it
   *   carries no token.
   * - `INVOICE_ORDER_REFUNDED` — `invoice-service.ts` raises it without
   *   `details`, so it carries no token.
   *
   * The bundle holds a sentence for each of these keys and for no other, and
   * `backend/test/unit/invoices/error-sentences.test.ts` enumerates the same
   * sixteen keys by hand (eight before issue #633). Both agree with the raise
   * sites; neither is the authority, because a token nobody has written a
   * sentence for is still a token
   * (`specs/090-module-owned-error-codes/migration-runbook.md` §5).
   */
  errorCodes: [
    { code: 'INVOICE_NOT_READY' },
    { code: 'INVOICE_NUMBER_ALREADY_ISSUED', tokens: ['same_channel', 'other_channel'] },
    {
      code: 'INVOICE_NUMBER_PATTERN_COLLIDES',
      tokens: ['no_sequence_token', 'other_channel'],
    },
    // Minted by issue #417 (owner ruling of 2026-10-24): `invoice-service.ts`
    // refuses to invoice an order refunded in full before it was invoiced. No
    // `details`, so no token.
    { code: 'INVOICE_ORDER_REFUNDED' },
    // Minted by issue #2903 — the first VAT invoice of an order waits for a
    // return whose settlement was started and not finished. One reason, so no
    // token; `details.reference` names the return.
    { code: 'INVOICE_RETURN_UNFINISHED' },
    // Issue #633 (#86) — business refusals of issuance and correction that were
    // `VALIDATION_FAILED` with an English sentence. `seller-settings.ts` raises
    // the first; `corrective-invoice.ts` the four correction refusals, which
    // reach an operator settling a return. The two `details.code` tokens the
    // currency and lines-total refusals used to carry are gone: each code has
    // one reason, except the two tokens declared below.
    // One missing field is named; more than one leaves the general sentence (issue #3838).
    {
      code: 'INVOICE_SELLER_DATA_MISSING',
      tokens: ['tax_id', 'legal_name', 'address_line1', 'postal_code', 'city', 'country'],
    },
    { code: 'INVOICE_CORRECTION_CURRENCY_MISMATCH' },
    { code: 'INVOICE_CORRECTION_TOTAL_EXCEEDS_LINES', tokens: ['below_charges'] },
    { code: 'INVOICE_CORRECTION_EXCEEDS_RATE_REMAINING' },
    {
      code: 'INVOICE_CORRECTION_EXCEEDS_CHARGE_REMAINING',
      tokens: ['delivery', 'payment_surcharge'],
    },
    { code: 'INVOICE_CORRECTION_EMPTY' },
    // Issue #2787 (PR 3) — `debit-note-service.ts` refuses a debit note with
    // no line or no amount. Its `details` carry `returnCaseId`, no token.
    { code: 'DEBIT_NOTE_EMPTY' },
    // Issue #2903 — the same service refuses a note asked again for a case
    // with other amounts than the note issued for it states. No token.
    { code: 'DEBIT_NOTE_AMOUNT_CHANGED' },
    // Issue #3448 — `invoice-service.ts` refuses a second proforma, naming the
    // issued one's number, and a proforma for a cancelled order. No token.
    { code: 'PROFORMA_ALREADY_ISSUED' },
    { code: 'PROFORMA_ORDER_CANCELLED' },
  ],
  actions: [
    {
      id: 'open-invoices',
      labelKey: 'actions.openInvoices.label',
      descriptionKey: 'actions.openInvoices.description',
      icon: 'FileText',
      targetRoute: '/invoices',
      requiredPermission: 'invoices:read',
      keywords: ['invoices', 'vat', 'billing'],
      keywordsKey: 'actions.openInvoices.keywords',
      weight: 240,
    },
    {
      // Issue #2787 (PR 3) — the debit notes damages withheld on returns are
      // documented by: a tab of Invoices, reached under ⌘K too.
      id: 'open-debit-notes',
      labelKey: 'actions.openDebitNotes.label',
      descriptionKey: 'actions.openDebitNotes.description',
      icon: 'FileText',
      targetRoute: '/invoices/debit-notes',
      entryApiRoute: '/api/v1/admin/debit-notes',
      requiredPermission: 'invoices:read',
      keywords: ['debit notes', 'damages'],
      keywordsKey: 'actions.openDebitNotes.keywords',
      weight: 238,
    },
  ],
  activation: { settingCode: 'invoices.enabled', default: true },
  /**
   * The 10 invoice-template blocks this module owns, and the Invoice sections
   * section they populate (feature 096, §7.3 and §2.1).
   *
   * The eleventh block in that palette, `InvoiceKsef`, is **`ksef`'s** —
   * `ksef.InvoiceSection`, by the owner ruling of 2026-09-02 — which is why
   * weight 70 is left unused here.
   *
   * The category declaration carries a **`weight`** deliberately. `ksef`
   * declares the same section, joining it with no `weight` and no `visible`, so
   * under `contracts/block-definition.md` §1.1's total order this declaration
   * wins on weight and names the section. Leaving the weight off would put the
   * pair on the module-id tie-break, which happens to give the same answer
   * today and gives it for no stated reason.
   */
  blocks: [
    {
      name: 'invoices.InvoiceHeader',
      labelKey: 'blocks.invoiceHeader.label',
      descriptionKey: 'blocks.invoiceHeader.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 10,
    },
    {
      name: 'invoices.InvoiceParties',
      labelKey: 'blocks.invoiceParties.label',
      descriptionKey: 'blocks.invoiceParties.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 20,
    },
    {
      name: 'invoices.InvoiceLineItems',
      labelKey: 'blocks.invoiceLineItems.label',
      descriptionKey: 'blocks.invoiceLineItems.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 30,
    },
    {
      name: 'invoices.InvoiceVatSummary',
      labelKey: 'blocks.invoiceVatSummary.label',
      descriptionKey: 'blocks.invoiceVatSummary.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 40,
    },
    {
      name: 'invoices.InvoiceTotals',
      labelKey: 'blocks.invoiceTotals.label',
      descriptionKey: 'blocks.invoiceTotals.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 50,
    },
    {
      name: 'invoices.InvoiceNotes',
      labelKey: 'blocks.invoiceNotes.label',
      descriptionKey: 'blocks.invoiceNotes.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 60,
    },
    {
      name: 'invoices.InvoiceSpacer',
      labelKey: 'blocks.invoiceSpacer.label',
      descriptionKey: 'blocks.invoiceSpacer.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 80,
    },
    {
      name: 'invoices.InvoiceDivider',
      labelKey: 'blocks.invoiceDivider.label',
      descriptionKey: 'blocks.invoiceDivider.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 90,
    },
    {
      name: 'invoices.InvoiceLogo',
      labelKey: 'blocks.invoiceLogo.label',
      descriptionKey: 'blocks.invoiceLogo.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 100,
    },
    {
      name: 'invoices.InvoiceFooter',
      labelKey: 'blocks.invoiceFooter.label',
      descriptionKey: 'blocks.invoiceFooter.description',
      category: 'invoice',
      contexts: ['invoice'],
      fields: {},
      weight: 110,
    },
  ],
  blockCategories: [
    { key: 'invoice', titleKey: 'blocks.category.invoice', contexts: ['invoice'], weight: 10 },
  ],
  /**
   * `specs/192-organization-merge/` T044 — an Organization merge re-points the
   * loser's invoices to the survivor in the `records` phase; the printed
   * document is unchanged (FR-043, `contracts/participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'invoices',
        phase: 'records',
        references: [{ entity: 'Invoice', property: 'organizationId', disposition: 're_point' }],
      },
    ],
  },
});
