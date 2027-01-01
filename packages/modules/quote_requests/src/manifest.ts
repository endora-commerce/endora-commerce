import {
  QUOTE_REQUEST_HOOKABLE_ACTIONS,
  QUOTE_REQUEST_VISIBILITY_SETTING_CODE,
  defineModuleManifest,
  defineModuleSettingsManifest,
  toHookableActionDeclaration,
  type CustomFieldWriteDeclaration,
  type ModuleCliCommand,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * Settings manifest for the Quote Requests module — feature 008.
 *
 * Settings keys:
 *   - quote_requests.expiryDays      (integer, default 0 = never)
 *   - quote_requests.showAddToQuoteOnCard (boolean, default true)
 *   - quote_requests.showAddToQuoteOnPdp  (boolean, default true)
 *   - quote_requests.business_id.prefix   (string, default '')
 *   - quote_requests.business_id.suffix   (string, default '')
 *   - quote_requests.default_validity_days (number, default 0, 0…3650)
 *   - quote_requests.consolidate_lines_on_conversion (boolean, default false, per sales channel)
 *   - quote_requests.line_attribute_columns (string_list of catalog.attribute keys, default [], all channels)
 *   - quote_requests.kind_attribute (string, one single-select catalog.attribute key, default '', all channels)
 *   - quote_requests.visibility (string enum everyone | own, default everyone, all channels)
 */

export const QUOTE_REQUESTS_SETTING_CODES = {
  EXPIRY_DAYS: 'quote_requests.expiry_days',
  SHOW_ADD_TO_QUOTE_ON_CARD: 'quote_requests.show_add_to_quote_on_card',
  SHOW_ADD_TO_QUOTE_ON_PDP: 'quote_requests.show_add_to_quote_on_pdp',
  BUSINESS_ID_PREFIX: 'quote_requests.business_id.prefix',
  BUSINESS_ID_SUFFIX: 'quote_requests.business_id.suffix',
  DEFAULT_VALIDITY_DAYS: 'quote_requests.default_validity_days',
  CONSOLIDATE_LINES_ON_CONVERSION: 'quote_requests.consolidate_lines_on_conversion',
  LINE_ATTRIBUTE_COLUMNS: 'quote_requests.line_attribute_columns',
  KIND_ATTRIBUTE: 'quote_requests.kind_attribute',
  VISIBILITY: QUOTE_REQUEST_VISIBILITY_SETTING_CODE,
} as const;

export const DEFAULT_QUOTE_REQUESTS_EXPIRY_DAYS = 0;

const settings = defineModuleSettingsManifest({
  moduleCode: 'quote_requests',
  groups: [
    {
      code: 'quote_requests',
      name: 'Quote requests',
    },
  ],
  settings: [
    {
      // Feature 073 — the operator's activation control. Platform-wide.
      code: 'quote_requests.enabled',
      name: 'Quote requests enabled',
      description:
        'Switches the RFQ flow on or off: the customer request surfaces, the add-to-quote controls on the product card and PDP, the admin quote desk, and the worker that expires pending requests. Nothing is dropped — every request, its revisions and its messages stay in the database and resume where they were.',
      groupCode: 'quote_requests',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      // `specs/222-quote-request-visibility/` — read by `services/quote-visibility.ts`, platform-wide.
      code: QUOTE_REQUESTS_SETTING_CODES.VISIBILITY,
      name: 'Who sees a quote request',
      description:
        'Which quote requests an administrator sees: "everyone" — every administrator who handles quote requests sees all of them; "own" — only those they created, those assigned to them and those of the organizations they are assigned to. Holders of "See every quote request" see all of them either way. A sales representative never sees more than the organizations they reach.',
      groupCode: 'quote_requests',
      valueType: 'string',
      enumOptions: ['everyone', 'own'],
      defaultValue: 'everyone',
    },
    {
      code: QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS,
      name: 'Auto-expire pending after (days)',
      description:
        'Number of days without activity after which a Pending or Created from admin Quote Request is moved to Expired. 0 disables auto-expiry entirely. A request carrying an offer whose validity date is still ahead is never expired by this rule. Turning this on, or lowering it, expires every open request that has already been inactive that long, on the next runs of the expiry sweep (every 30 minutes). Each request is held to the value of its own sales channel: a channel set to 0 is exempt, and a request with no channel follows the default channel.',
      groupCode: 'quote_requests',
      valueType: 'number',
      defaultValue: DEFAULT_QUOTE_REQUESTS_EXPIRY_DAYS,
    },
    {
      code: QUOTE_REQUESTS_SETTING_CODES.SHOW_ADD_TO_QUOTE_ON_CARD,
      name: 'Show "Add to quote" on product card',
      description: 'Toggles the "Add to quote" button on storefront product card listings.',
      groupCode: 'quote_requests',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: QUOTE_REQUESTS_SETTING_CODES.SHOW_ADD_TO_QUOTE_ON_PDP,
      name: 'Show "Add to quote" on product detail',
      description: 'Toggles the "Add to quote" button on storefront product detail pages.',
      groupCode: 'quote_requests',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: QUOTE_REQUESTS_SETTING_CODES.BUSINESS_ID_PREFIX,
      name: 'Business Quote Request ID prefix',
      description:
        'Text prepended to the generated business Quote Request ID shown to the Customer (e.g. "QR-"). Empty = no prefix.',
      groupCode: 'quote_requests',
      valueType: 'string',
      defaultValue: '',
    },
    {
      code: QUOTE_REQUESTS_SETTING_CODES.BUSINESS_ID_SUFFIX,
      name: 'Business Quote Request ID suffix',
      description:
        'Text appended to the generated business Quote Request ID shown to the Customer (e.g. "-2026"). Empty = no suffix.',
      groupCode: 'quote_requests',
      valueType: 'string',
      defaultValue: '',
    },
    {
      // `specs/192-quote-request-draft-share/` (FR-030 – FR-033, research R-12).
      code: QUOTE_REQUESTS_SETTING_CODES.DEFAULT_VALIDITY_DAYS,
      name: 'Default validity of operator quotes (days)',
      description:
        'Number of days a quote an operator creates for a customer stays valid, counted from the moment it is shared with the customer. Each new quote takes this value unless the operator changes it for that quote; changing it does not change quotes already created. 0 = no deadline. At most 3650 days; a larger value is read as 0.',
      groupCode: 'quote_requests',
      valueType: 'number',
      defaultValue: 0,
    },
    {
      // `specs/205-quote-conversion-line-consolidation/` (FR-001 – FR-003). Read for the
      // basket's sales channel at every conversion (`RfqService.seedBasketFromApproved`).
      code: QUOTE_REQUESTS_SETTING_CODES.CONSOLIDATE_LINES_ON_CONVERSION,
      name: 'Consolidate matching lines when a quote converts to a basket',
      description:
        'Quote lines with the same product, variant, unit price and currency become one basket line with summed quantity.',
      groupCode: 'quote_requests',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      // `specs/208-quote-line-editing/` (Q-11, Q-14, Q-17; data-model §1.5) — the attribute
      // columns of quote lines, as catalogue attribute keys in the chosen order. Edited through
      // `catalog`'s attribute picker; judged by `line-settings-validator.ts`; read platform-wide.
      code: QUOTE_REQUESTS_SETTING_CODES.LINE_ATTRIBUTE_COLUMNS,
      name: 'Attribute columns on quote lines',
      description:
        'In this order; over 4 columns scroll. Every admin who handles quotes sees them, even without catalogue access.',
      groupCode: 'quote_requests',
      valueType: 'string_list',
      referenceSource: 'catalog.attribute',
      defaultValue: [],
      // Hidden until the quote line table that reads it ships: with no consumer, an operator
      // would set a value that changes nothing. Un-hidden by the line-table work (plan H1/D2).
      hidden: true,
    },
    {
      // `specs/208-quote-line-editing/` (FR-027; data-model §1.5) — the single-select attribute
      // whose options are the kinds of the admin per-kind summary; `''` shows no summary.
      code: QUOTE_REQUESTS_SETTING_CODES.KIND_ATTRIBUTE,
      name: 'Product kind attribute for the quote summary',
      description:
        'A single-select attribute whose options group quote lines in the per-kind summary. Empty hides the summary.',
      groupCode: 'quote_requests',
      valueType: 'string',
      referenceSource: 'catalog.attribute',
      referenceFilter: 'single_select',
      defaultValue: '',
      // Hidden until the per-kind summary that reads it ships (plan H1/D2), as the columns above.
      hidden: true,
    },
  ],
});

/** Module-lifecycle manifest (feature 018). */
/**
 * Feature 175 (`specs/175-buyer-input-custom-fields/` research R-11) — the
 * admin writes of this module's custom-field host, for
 * `check:custom-field-writes`: the create on behalf and the update. Read as a
 * literal by the check: keep every entry a literal object.
 */
export const customFieldWrites = [
  {
    entityType: 'quote_request',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/quote-requests',
    body: 'adminCreateQuoteRequestSchema',
  },
  {
    entityType: 'quote_request',
    kind: 'update',
    method: 'PATCH',
    path: '/api/v1/admin/quote-requests/:id',
    body: 'adminPatchQuoteRequestSchema',
  },
] satisfies CustomFieldWriteDeclaration[];

/**
 * The variables every quote request notification e-mail is sent with
 * (`specs/179-rfq-and-customer-notifications/contracts/notification-matrix.md` §3).
 */
const NOTIFICATION_EMAIL_VARIABLES = {
  number: { key: 'quote.number', label: 'Quote request number', sampleValue: 'QR-000153' },
  url: {
    key: 'quote.url',
    label: 'Link to the quote request',
    sampleValue: 'https://shop.example.com/quote-requests/2f1c0d1e-0000-4000-8000-000000000153',
    description: 'Empty when the sales channel has no storefront address; the button is then left out.',
  },
  adminUrl: {
    key: 'quote.adminUrl',
    label: 'Link to the quote request in the admin panel',
    sampleValue: 'https://admin.example.com/quote-requests/2f1c0d1e-0000-4000-8000-000000000153',
    description: 'Empty when ADMIN_BASE_URL is not set; the button is then left out.',
  },
  customer: { key: 'customer.name', label: 'Recipient name', sampleValue: 'Anna Example' },
  organization: { key: 'organization.name', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
  channel: { key: 'channel.name', label: 'Sales channel', sampleValue: 'B2B store' },
  actor: { key: 'actor.name', label: 'Name of the buyer who acted', sampleValue: 'Jan Sample' },
  previousNumber: { key: 'quote.previousNumber', label: 'Number of the re-submitted quote request', sampleValue: 'QR-000150' },
  validUntil: { key: 'quote.validUntil', label: 'Valid until', sampleValue: 'December 1, 2026' },
  revisionNumber: { key: 'quote.revisionNumber', label: 'Offer revision number', sampleValue: '2' },
  lineCount: { key: 'quote.lineCount', label: 'Number of lines', sampleValue: '4' },
  reason: { key: 'reason', label: 'Reason given', sampleValue: 'The delivery date does not work for us.' },
} as const;

const V = NOTIFICATION_EMAIL_VARIABLES;
const CUSTOMER_COMMON = [V.number, V.url, V.customer, V.organization, V.channel];
// The operator e-mails link into the admin panel when ADMIN_BASE_URL is set (spec 179 OQ-1, #1204).
const OPERATOR_COMMON = [V.number, V.adminUrl, V.customer, V.organization, V.channel];

/** The eleven notification e-mails — {@link manifest}'s `transactionalEmails`, after `quote_request_pdf`. */
const QUOTE_NOTIFICATION_EMAILS = [
  {
    code: 'quote_request_customer_submitted',
    name: 'Quote request received (customer)',
    group: 'quote_requests',
    description: 'Sent to the buyer and to the members who see every quote request of the Organization when a quote request is submitted.',
    variables: [...CUSTOMER_COMMON, V.actor],
  },
  {
    code: 'quote_request_customer_resubmitted',
    name: 'Quote request re-submitted (customer)',
    group: 'quote_requests',
    description: 'Sent to the buyer and to the members who see every quote request of the Organization when a quote request is re-submitted as a new one.',
    variables: [...CUSTOMER_COMMON, V.actor, V.previousNumber],
  },
  {
    code: 'quote_request_customer_offer_accepted',
    name: 'Offer accepted (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a buyer accepts the offer on a quote request.',
    variables: [...CUSTOMER_COMMON, V.actor],
  },
  {
    code: 'quote_request_customer_offer_rejected',
    name: 'Offer rejected (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a buyer rejects the offer on a quote request, which cancels it.',
    variables: [...CUSTOMER_COMMON, V.actor, V.reason],
  },
  {
    code: 'quote_request_customer_expired',
    name: 'Quote request expired (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a quote request expires after the configured period without activity.',
    variables: [...CUSTOMER_COMMON],
  },
  {
    code: 'quote_request_customer_prepared',
    name: 'Quote prepared for the customer',
    group: 'quote_requests',
    description: 'Sent to the customer side when a sales representative creates a quote request on the buyer’s behalf.',
    variables: [...CUSTOMER_COMMON, V.validUntil],
  },
  {
    code: 'quote_request_customer_revised',
    name: 'Offer ready (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a sales representative saves an offer revision awaiting the buyer’s answer.',
    variables: [...CUSTOMER_COMMON, V.validUntil, V.revisionNumber],
  },
  {
    code: 'quote_request_customer_approved',
    name: 'Quote request approved (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a sales representative approves a quote request. It carries a link, never the quote PDF.',
    variables: [...CUSTOMER_COMMON, V.validUntil],
  },
  {
    code: 'quote_request_customer_canceled',
    name: 'Quote request canceled (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a sales representative cancels a quote request.',
    variables: [...CUSTOMER_COMMON, V.reason],
  },
  {
    code: 'quote_request_customer_variant_completed',
    name: 'Quote completed by the seller (customer)',
    group: 'quote_requests',
    description: 'Sent to the customer side when a sales representative sets the last missing variant of a quote the customer was waiting for.',
    variables: [...CUSTOMER_COMMON, V.validUntil],
  },
  {
    code: 'quote_request_operator_submitted',
    name: 'New quote request (operator)',
    group: 'quote_requests',
    description: 'Sent to the operators who handle the Organization’s quote requests when a buyer submits a quote request.',
    variables: [...OPERATOR_COMMON, V.actor, V.lineCount],
  },
  {
    code: 'quote_request_operator_resubmitted',
    name: 'Quote request re-submitted (operator)',
    group: 'quote_requests',
    description: 'Sent to the operators who handle the Organization’s quote requests when a buyer re-submits a quote request.',
    variables: [...OPERATOR_COMMON, V.actor, V.lineCount, V.previousNumber],
  },
];

export const manifest = defineModuleManifest({
  id: 'quote_requests',
  name: 'Quote requests',
  description:
    'Customer-initiated RFQ workflow with admin pricing, approvals, and expiry.',
  version: '1.0.0',
  // `admin_roles` since feature 072 (T138): the sales-rep roll-up scope reads
  // `permissionService` directly now, rather than through a root-built bundle.
  // It was already satisfied transitively via `auth`; the edge is declared
  // because a manifest is what an operator reads.
  // Feature 075, Phase C — `admin_users` and `customer_accounts` join the seven
  // that were already here. Both are ordinary declarations: neither reaches
  // back to this module, so the edges close no cycle. `carts` and `orders` do
  // reach back and are acknowledged below.
  //
  // `sales_channels` owns `salesChannelAttributionRegistry`, the registry this
  // module pushes its own "how many of my rows are attributed to this channel?"
  // counter into (feature 075, D-87). The registry is ungated and its owner is
  // non-deactivatable, so the declaration buys install and migration order
  // rather than a flip-time refusal.
  //
  // `price_lists` since feature 146: every customer write stores each line's
  // reference price, resolved through `buyerLinePricePort`
  // (`specs/146-quote-request-pricing-history/research.md` R2). `price_lists`
  // is `nonDeactivatable` and does not reach back to this module, so the edge
  // closes no cycle and makes no activation control a dead switch.
  dependencies: [
    // `_i18n` owns `adminI18nService`, through which global search's Quote
    // Request provider labels a status in the admin's language
    // (`specs/150-admin-global-search/`).
    '_i18n',
    'admin_roles',
    'admin_users',
    // `specs/199-quote-request-parties/` (FR-006) — the payer's billing address on the
    // quote is read through `addressReadPort`. `addresses` is `nonDeactivatable` and
    // reaches back to nothing here.
    'addresses',
    'auth',
    'catalog',
    'custom_fields',
    'customer_accounts',
    'organizations',
    'price_lists',
    'sales_channels',
    'settings',
    'taxes',
    // Feature 153 (owner answer Q4) — `transactional_emails` owns the sender the
    // *Quote request PDF* e-mail goes out through and `emailDefaultsPort`, the
    // registry its default subject and body are pushed into. It is
    // `nonDeactivatable` and does not reach back to this module, so the edge
    // closes no cycle and makes no activation control a dead switch (the `crm`
    // precedent). The operator's "off" for this one e-mail is the per-e-mail
    // switch, which refuses the send.
    'transactional_emails',
  ],
  /**
   * Feature 075, Phase C — the two edges this module genuinely has and cannot
   * declare above, because `carts/manifest.ts` declares **this** module and
   * `orders` declares `carts`. An ordinary declaration would close a cycle,
   * which `backend/test/unit/db/module-graph.test.ts` fails the build on.
   *
   * Neither is a schema edge, so nothing is lost by keeping them out of the
   * install and migration order: `cartWritePort` is the quote-to-cart
   * conversion (the write that used to be `em.create(Cart, …)` from inside this
   * module), and `orderReadPort` is the `order.created.v1` reactor reading the
   * order that names the quote request it completes, and the VAT rates of an
   * ordered quote (issue #3166), which are asked for only while `orders` is
   * present. The conversion and the reactor fail closed, and both
   * owners are the ones that would have to be off for the path to be reachable
   * at all — a conversion with no cart module has nowhere to convert to.
   */
  acknowledgedDependencies: [
    {
      moduleId: 'carts',
      port: 'cartWritePort',
      reason:
        'Converting an approved quote seeds the customer’s active cart at the agreed unit ' +
        'prices, which is a write into carts’ own tables and belongs to carts. Declaring it ' +
        'as a dependency closes a cycle, because carts declares this module for the ' +
        '"add to quote" surface. The seam fails closed: a conversion that cannot reach the ' +
        'cart must refuse rather than report a checkout URL for a cart nobody wrote.',
    },
    {
      moduleId: 'orders',
      port: 'orderReadPort',
      reason:
        'The order.created.v1 reactor reads the order that names the quote request it ' +
        'completes. Declaring it closes a cycle through carts. The seam fails closed, and ' +
        'the event that triggers it cannot be emitted by an absent orders module, so the ' +
        'acknowledged edge adds no refusal that was reachable before. The detail, the lists and ' +
        'the PDF of a quote that became an order read the VAT rates of its order lines as well ' +
        '(issue #3166), and ask only while orders is present: without it the quote shows its net ' +
        'amounts and says its VAT is not known.',
    },
    {
      moduleId: 'orders',
      port: 'orderQuoteSourcePort',
      reason:
        'specs/219-quote-base-document/ (research R-06): sharing a quote based on another one closes the ' +
        'base under the lock order placement takes before it relies on a quote, so the share asks orders ' +
        'for that lock on its own transaction. Declaring it closes a cycle through carts, as for ' +
        'orderReadPort. The seam fails closed: with orders absent, a share that would close its base ' +
        'fails and writes nothing rather than closing it without the lock; a share that keeps it open never asks.',
    },
  ],
  // This module offers two of its events to outbound webhooks by pushing their
  // names into `webhooks`' registry from a contribution-only boot hook. A push,
  // and nothing read back: with `webhooks` off or absent nothing is delivered
  // and nothing in this module changes, so there is no `whenAbsent` to state.
  nonBindingDependencies: [
    // `specs/199-quote-request-parties/` research R-02, contracts/payer-candidates.md §3.
    {
      moduleId: 'related_payers',
      name: 'relatedPayerLinkReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'A quote request has no linked payer: its only payer candidate is the branch itself. An order placed from a quote naming another payer is stopped.',
      reason:
        'Not `dependencies`: related_payers depends on orders → carts → quote_requests, so the edge would close a ' +
        'cycle, and the payer module would become a dead switch. Every read asks `effectiveState.isPresent` in ' +
        'front of the port and uses no linked payers without it.',
    },
    {
      moduleId: 'admin_search',
      name: 'adminSearchProviderRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the Quote Request provider for ' +
        'the admin global search, built over its own admin service. Nothing is read back: the ' +
        'registry enumerates only providers whose module is effectively present, so an absent ' +
        'contributor costs the host nothing and an absent host holds a table nobody walks. Not ' +
        '`dependencies`: that would make global search a reason this module cannot be switched off.',
    },
    {
      moduleId: 'webhooks',
      name: 'webhookEventRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module\'s contribution-only boot hook, of the two event names it ' +
        'offers for outbound delivery — `rfq.created.v1` and `rfq.expired.v1`. Nothing is read ' +
        'back: the registry is a plain registration that leaves out every event type whose ' +
        'owner is not present when it is read, and `webhooks` bridges and delivers through its ' +
        'own gated subscription.',
    },
    // Feature 153 — the quote request PDF (`specs/153-quote-request-pdf-template/`).
    {
      moduleId: 'document_templates',
      name: 'documentTypeRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module\'s contribution-only boot hook, of the Quote request document ' +
        'type — its four blocks, its line collection, built-in layout and sample. Nothing is read ' +
        'back at push time: the registry answers a type only while its module is present, so an ' +
        'absent contributor costs the host nothing and its templates stay stored.',
    },
    {
      moduleId: 'document_templates',
      name: 'documentRenderPort',
      kind: 'refuses-without',
      whenAbsent: 'quote requests cannot be exported to PDF and no PDF template can be chosen',
      reason:
        'The quote PDF routes — the template choices, the remembered template, the download and ' +
        'the e-mail — resolve the port per request and never probe it, so while document ' +
        'templates are off each answers 503 MODULE_DISABLED and the admin hides both actions. ' +
        'Not `dependencies`: a PDF is optional for a quote, and binding would make the document ' +
        'templates switch dead while quote requests are on.',
    },
    {
      moduleId: 'admin_notifications',
      name: 'adminNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent: 'Operators get no bell entry about quote requests; each delivery record closes as skipped (module off).',
      reason:
        'The one call into this owner is the notification delivery worker’s bell channel, which decides the ' +
        'owner’s presence in front of the port and closes the record `skipped_module_off` when it is off ' +
        '(`specs/179-rfq-and-customer-notifications/` FR-012). Nothing in this module fails closed on it, and no ' +
        'table of that owner is referenced from this module’s schema.',
    },
    {
      moduleId: 'customer_notifications',
      name: 'customerNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent:
        'Buyers get no entry about their quote requests in the storefront notification centre; each delivery record closes as skipped (module off).',
      reason:
        'The one call into this owner is the notification delivery worker’s centre channel, which decides the ' +
        'owner’s presence in front of the port and closes the record `skipped_module_off` when it is off ' +
        '(`specs/179-rfq-and-customer-notifications/` FR-012, FR-048). Nothing in this module fails closed on it, ' +
        'and no table of that owner is referenced from this module’s schema.',
    },
    {
      moduleId: 'pwa',
      name: 'customerPushPort',
      kind: 'degrades-without',
      whenAbsent:
        'Buyers get no push notification about their quote requests on their devices; each delivery record closes as skipped (module off).',
      reason:
        'The one call into this owner is the notification delivery worker’s push channel, which decides the ' +
        'owner’s presence in front of the port and closes the record `skipped_module_off` when it is off ' +
        '(`specs/179-rfq-and-customer-notifications/` FR-012, FR-060). Nothing in this module fails closed on it, ' +
        'and no table of that owner is referenced from this module’s schema.',
    },
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent:
        'quote lines are not checked against a visibility category, and the line catalogue and accessory suggestions are not narrowed',
      reason:
        'Spec 202 (T084, FR-041, FR-042; research R-23 decision 2). The operator create and modify ' +
        'Commands ask the port whether the administrator may quote each new or variant-changed line, ' +
        'and the port raises the refusal. Spec 208 (R-7): the two line-catalogue routes ask the same ' +
        'port (`checkLines`) which lines the administrator may see and answer a neutral entry for the ' +
        'others; accessory suggestions (R-10) ask it which requested products and which accessories the ' +
        'administrator may see. `product_visibility_rules` is deactivatable and off by ' +
        'default: presence is probed in front of the port (`index.ts`), absent reads as the system ' +
        'scope, and a call made while present is never caught. No command hook is involved.',
    },
  ],
  settings,
  // Feature 073 (Constitution XVII) — the operator's activation control.
  // `specs/conventions/module-activation.md` — keepsPersonalDataWhileOff: the anonymisation
  // subscriber and the daily job are gated by presence, so while this module is off the platform
  // runs its erasure pass once a day (`ctx.erasurePass`, issue #3915).
  activation: { settingCode: 'quote_requests.enabled', default: true, keepsPersonalDataWhileOff: true },
  /**
   * `specs/189-command-middleware/` D-296.13 — the removal of an anonymised customer's own texts
   * (issue #3914), run from `customer_account.anonymized.v1` and the daily pass, with no field set
   * behind it.
   */
  erasureActions: ['quote_request.erase_customer_texts'],
  // Issue #3915 — the erasure pass asks whether the account still has a record; the Sales CRM's
  // asks who declined a quote.
  erasurePorts: { uses: ['customerAccountReadPort'], grants: ['quoteRequestReadPort'] },
  /**
   * The error codes this module owns — feature 090 Phase 3
   * (`specs/090-module-owned-error-codes/contracts/error-code-declaration.md`
   * §1.1). This is where the sentence for each is looked up from: `errors.<CODE>`
   * in this module's own `i18n/{en,pl}.json`, which holds all twenty-three in
   * both languages, with a sentence per declared token. None of them is a
   * `check-error-translations.ts` `UNTRANSLATED_ERROR_CODES` entry.
   *
   * **Nine came from the capture and fourteen were minted.** The first minted,
   * `RFQ_PRICE_PROPOSAL_NOT_ALLOWED`, is described here; the rest (features 147,
   * 153, 163, `specs/192-quote-request-draft-share/`, issue #1906 and
   * `specs/199-quote-request-parties/`) each carry their owner and reason in
   * `MINTED_ERROR_CODES` and a comment at their entry.
   * `RFQ_PRICE_PROPOSAL_NOT_ALLOWED` was created by feature 146
   * (`specs/146-quote-request-pricing-history/`, FR-022) after the prefix chain
   * was deleted, so the capture below cannot hold it; its owner and reason are
   * recorded in `backend/test/fixtures/error-code-routing/reference-ledgers.ts`
   * `MINTED_ERROR_CODES` instead. Everything said below about "the nine" is
   * about the captured ones.
   *
   * The captured list is answer-preserving, not a judgement (§6.2 and §6.5), and it was
   * not written by hand: it is the verbatim output of the runbook's step-1
   * derivation over the frozen capture at
   * `backend/test/fixtures/error-code-routing/chain-answers.ts`, which records
   * what the prefix chain in `@endora-commerce/mod-i18n` answered at
   * `49f3c6817`. Re-routing a code to a better owner is
   * `specs/082-error-code-ownership/rulings.md` §9's remaining work and is
   * deliberately not done here.
   *
   * **No code here is a shadow, and none of this module's is shadowed away.**
   * Trap T1 exists because the chain is an ordered `if`: an earlier rule can
   * claim a code a later one names, which cost `inventory` two codes and gave
   * `catalog` four. This module has a single rule — `RFQ_` or `QUOTE_`, no misc
   * set — and the three rules above it (`SETTING_`, the generic set, `catalog`'s
   * prefixes and misc set) name no `RFQ_` or `QUOTE_` code, so the nine the
   * chain answers with are exactly the nine `RFQ_`/`QUOTE_`-prefixed members of
   * `ERROR_CODES`. The derivation was still run from the answer, because "no
   * shadow reaches me" is a conclusion of reading the whole chain and not a
   * premise a migrating author is entitled to.
   *
   * **Three of the nine are raised by nothing** — `RFQ_ALREADY_CLAIMED`,
   * `RFQ_NOT_ACCEPTED` and `RFQ_NOT_NEW`. Each is a
   * member of `ERROR_CODES` with a sentence in both languages that no `throw`
   * in `backend/src` or `packages` can produce. They are declared anyway,
   * because ownership follows the capture and not the raise sites (trap T10):
   * dropping one reds the progress test as `[undeclared]` and moves an answer
   * the migrating merge request was not allowed to move. Whether a code nothing
   * raises should exist is a separate question, filed in
   * `specs/deferred-defects.md` § *Roughly 29 error codes have translated
   * sentences no client can ever receive*, and measured for this module in that
   * merge request's description.
   *
   * **It said six until 2026-08-29, and the two it lost are the reason that
   * register entry is worth keeping.** `RFQ_EXPIRED` and
   * `QUOTE_VALIDITY_ENDED` were unraised because a rule had been *removed*, not
   * because nobody ever wrote one: the feature-008 workflow rewrite
   * (`4f24dc948`) dropped `accept()`'s live `expiresAt` check and nothing
   * replaced it, so the per-request validity deadline an operator sets with
   * `expiresInDays` bound nothing while both parties were shown its date. Both
   * are raised now — `RFQ_EXPIRED` on `accept-revision`,
   * `QUOTE_VALIDITY_ENDED` on `convert-to-order`, in
   * `services/rfq-service.ts` — which is the split
   * `specs/001-b2b-platform-foundation/contracts/quote_requests.contract.md`
   * assigned them. That is T11's distinction reaching its conclusion: for these
   * two the sentences were the last surviving evidence of the rule, and the
   * repair was to restore the rule rather than to retire the codes.
   *
   * **And four until 2026-10-08**, when `QUOTE_INCOMPLETE` gained the rule its
   * name describes: a line with no agreed unit price is refused on
   * `accept-revision`, on the admin `approve` and on `convert-to-order`
   * (`services/agreed-price.ts`). The remaining three have no such history,
   * and the count here is a fact about the tree that moves with it — re-derive
   * it, never carry it forward.
   *
   * The inverse is also true and is T2's shape: this module raises five codes it
   * does not own — `CUSTOM_FIELD_VALUE_INVALID`, `FORBIDDEN`, `NOT_FOUND` and
   * `VERSION_CONFLICT`, which the chain routes to `core`, and
   * `PRODUCT_NOT_FOUND`, which is `catalog`'s and is declared there. None is
   * declared here and every one of those sentences stays where it is.
   *
   * **One code carries `tokens`, and it is raised by another module.**
   * `QUOTE_VALIDITY_ENDED` is also `orders`' refusal at placement of a basket
   * still priced at a quote that no longer binds (issue #167): it puts the
   * reason in `details.code`, and the three members below are
   * `quoteCommitmentRefusalSchema`'s in `packages/contracts/src/orders.ts`, in
   * its order — the enum is the authority, as for `carts`' coupon reasons.
   * The code stays this module's: the sentence is about this module's quote,
   * and ownership follows the code, not the raise site.
   *
   * **No other `tokens`, and it is derived rather than assumed.** The envelope's
   * `refusalToken` (`packages/platform/src/http/error-envelope.ts`) reads
   * exactly one member of `details` — `code`, and only when `details` is an
   * object — as the tail of `errors.<CODE>.<token>`. Every raise of these
   * codes was enumerated over `packages` and `backend/src` rather than over
   * this package alone (runbook §5), and not one passes a fourth argument at
   * all; the codes nothing raises reach no token by construction. The
   * bundle agrees from the other direction: ten `errors.<CODE>` keys in each
   * language and not one `errors.<CODE>.<token>`.
   */
  errorCodes: [
    // `specs/192-quote-request-draft-share/` (research R-8) — `share`: a share
    // refused while a line has no agreed price; `details.lines` names them.
    { code: 'QUOTE_INCOMPLETE', tokens: ['share'] },
    { code: 'QUOTE_VALIDITY_ENDED', tokens: ['lapsed', 'withdrawn', 'unavailable', 'superseded'] },
    // Issue #3309 — raised by `orders` at placement; a quote is what it is about.
    { code: 'QUOTE_PAYER_NOT_USABLE', tokens: ['not_usable', 'not_permitted', 'choose_in_cart', 'mismatch'] },
    { code: 'RFQ_ALREADY_CLAIMED' },
    { code: 'RFQ_EMPTY' },
    { code: 'RFQ_EXPIRED' },
    { code: 'RFQ_NOT_ACCEPTED' },
    { code: 'RFQ_NOT_DRAFT' },
    { code: 'RFQ_NOT_NEW' },
    { code: 'RFQ_NOT_QUOTED' },
    { code: 'RFQ_PRICE_PROPOSAL_NOT_ALLOWED' },
    { code: 'RFQ_SAVED_VIEW_NAME_TAKEN' },
    // Feature 163 (security review M1) — an operator's on-behalf request on a channel,
    // named or resolved (owner decision 2026-10-29 "A"), that is not one of the
    // Organization's active channels. Minted by this feature;
    // owner and reason in `MINTED_ERROR_CODES`.
    { code: 'RFQ_SALES_CHANNEL_NOT_ALLOWED' },
    // Feature 153 (owner answer Q4) — sending the quote PDF by e-mail. Minted
    // by this feature; owner and reason in `MINTED_ERROR_CODES`.
    { code: 'QUOTE_REQUEST_PDF_TOO_LARGE' },
    { code: 'QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE', tokens: ['deactivated', 'no_transport', 'no_definition'] },
    { code: 'QUOTE_REQUEST_PDF_SEND_FAILED' },
    // `specs/192-quote-request-draft-share/` — sharing an operator's quote with its
    // customer, and the PDF send refused before it. Minted by this feature; owner and
    // reason in `MINTED_ERROR_CODES`.
    { code: 'RFQ_ALREADY_SHARED' },
    // `specs/199-quote-request-parties/` (FR-004b) added `no_rollup`: a head-office
    // contact without roll-up visibility of the branch's quotes.
    { code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', tokens: ['not_member', 'inactive', 'blocked', 'no_rollup'] },
    { code: 'RFQ_NOT_SHARED' },
    // Issue #1906 — an assignee who may not handle the request: named on the
    // admin assign route or the port (the plain sentence), or by a command hook
    // inside a buyer's submission (`submission`, worded for the buyer). Minted
    // by this issue; owner and reason in `MINTED_ERROR_CODES`.
    { code: 'RFQ_ASSIGNEE_NOT_ELIGIBLE', tokens: ['submission'] },
    // `specs/199-quote-request-parties/` — payer, branch and contact on a quote, and
    // the conversion on the quote's own channel. Minted by this feature; owner and
    // reason in `MINTED_ERROR_CODES`.
    { code: 'RFQ_PAYER_REQUIRED' },
    { code: 'RFQ_PAYER_NOT_CANDIDATE', tokens: ['not_candidate', 'different_customer', 'stored_payer_valid', 'stale'] },
    {
      code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED',
      tokens: ['status', 'shared', 'payer_fixed', 'channel', 'head_office_contact', 'head_office_contact_basket'],
    },
    { code: 'RFQ_CHANNEL_MISMATCH', tokens: ['unnamed'] },
    // `specs/219-quote-base-document/` — the base-document chain. Minted by this feature;
    // owner and reason in `MINTED_ERROR_CODES`.
    { code: 'RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH' },
    { code: 'RFQ_BASE_QUOTE_ORGANIZATION_FIXED' },
    { code: 'RFQ_SUPERSEDED' },
    { code: 'RFQ_BASE_QUOTE_ACCEPTED' },
    { code: 'RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE' },
    // Issue #3558 — a quote line of a product sold in variants that names none. Minted by this
    // issue; owner and reason in `MINTED_ERROR_CODES`.
    { code: 'QUOTE_LINE_VARIANT_MISSING' },
    { code: 'QUOTE_LINE_HAS_VARIANT' },
    { code: 'QUOTE_AWAITING_SELLER' },
    // Issue #943 — a quote request write that carries lines past its body limit (413). Minted by
    // this issue; owner and reason in `MINTED_ERROR_CODES`.
    { code: 'QUOTE_REQUEST_TOO_LARGE' },
  ],
  /**
   * `rfqs:handle` is declared in the core `PERMISSION_CATALOGUE`, which carries
   * its label and names this module as its owner. Re-declaring it here adds no
   * owner and no label — it adds the one thing only this module can state
   * (D-175, feature 080 T057).
   *
   * `RfqCreatePage` prefills an agreed price from
   * `POST /api/v1/admin/price-books/resolve` (feature 160; it was the per-product
   * resolved-price probe), which `price_lists` gates
   * with `price_lists:read`. D-173 made that gate deliberately: the route used
   * to enforce `rfqs:handle`, a code its own switchable owner could take off
   * `/admin-roles` while `price_lists` — `nonDeactivatable` — went on demanding
   * it, and !956's repair was for the consumer to gate on a code it owns. The
   * ruling recorded the operator-visible consequence in the same breath: *"a
   * role holding only `rfqs:handle` loses the RFQ create screen's price prefill
   * until granted it; the screen degrades to manual entry rather than
   * erroring"*, and the dev seed gives `sales_representative` both codes for
   * that reason.
   *
   * That sentence was in a ruling, a route comment and a seed, and in nothing
   * an operator could read. It is here now. It is advisory only: the screen's
   * fallback stays and no upsert is refused.
   *
   * Feature 146 made `price_lists` a real lifecycle dependency of this module,
   * for a different reason: the server-side reference price every customer
   * write stores per line comes from its `buyerLinePricePort` (research R2).
   * That edge is about the port, read in-process with no permission at all; it
   * does not change this entry, which stays about the admin UI probe and stays
   * advisory.
   */
  permissions: [
    {
      code: 'rfqs:handle',
      label: 'Handle quote requests',
      // Issue #177 — the list's organization and customer filters list through
      // `customers:read`, and the product pickers on the create and detail
      // screens through `catalog:read`.
      requires: ['price_lists:read', 'customers:read', 'catalog:read'],
    },
    {
      // Issue #3238 — the reads alone: every admin `GET` that writes nothing answers either this
      // code or `rfqs:handle`; the writes, the create screen and the PDF stay on `rfqs:handle`.
      // The list's organization and contact filters list through `customers:read`, and the
      // quote screen reads the customer's current price of a line with no stored reference
      // through `price_lists:read` (it shows none without it). The product pickers that need
      // `catalog:read` are on the create screen and under Modify, which this code does not open.
      code: 'rfqs:read',
      label: 'View quote requests',
      requires: ['price_lists:read', 'customers:read'],
    },
    {
      // `specs/222-quote-request-visibility/` — lifts the module setting `quote_requests.visibility`,
      // never the Organization reach. No route asks for it: `services/quote-visibility.ts` reads it.
      // Issue #3238 — it widens what either code reads, so a read-only role holds it beside
      // `rfqs:read` and a handling role beside `rfqs:handle`; the read code is advised first.
      code: 'rfqs:see_all',
      label: 'See every quote request regardless of the visibility setting',
      requiresAnyOf: [['rfqs:read', 'rfqs:handle']],
    },
  ],
  /**
   * The buyer action this module gates for an Organization's members
   * (`specs/170-organization-roles/`, FR-040; `contracts/organization-permissions-manifest.md`
   * §3). Enforced on every route that creates a quote request here — from
   * scratch and by resubmitting — and by the modules that create one on the
   * buyer's behalf (a cart, a shopping list, a quick-order build).
   * Translations: `organizationPermissions.<code>.*` in
   * `i18n/{en,pl}.json`.
   *
   * Seeing every quote request of the Organization is **not** a code until P3
   * declares `quote_requests.approve` (research R-30): it is reserved to the
   * *Administrator* role kind, judged in `rfq-service.ts`.
   */
  organizationPermissions: [
    {
      code: 'quote_requests.create',
      label: 'Create quote requests',
      description:
        'Ask for a quote from scratch or by resubmitting one, and turn a cart, a shopping list or a quick order into a quote request.',
      memberDefault: true,
    },
  ],
  /**
   * Feature 153 — the four quote blocks of the document-template editor
   * (`contracts/quote-request-document.md` §2). Declared for the `document`
   * context only; the *Quote request* document type offers them. A label left
   * empty prints in the PDF's language, so no English default is stored.
   */
  blocks: [
    {
      name: 'quote_requests.QuoteHeader',
      labelKey: 'blocks.quoteHeader.label',
      descriptionKey: 'blocks.quoteHeader.description',
      category: 'quote',
      contexts: ['document'],
      fields: {
        title: { type: 'text', label: 'Title' },
        titleSize: { type: 'number', label: 'Title size' },
        align: {
          type: 'select',
          label: 'Alignment',
          options: [
            { label: 'Left', value: 'left' },
            { label: 'Centre', value: 'center' },
            { label: 'Right', value: 'right' },
          ],
        },
        showNumber: { type: 'radio', label: 'Show the quote number', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        numberLabel: { type: 'text', label: 'Quote number label' },
        showIssueDate: { type: 'radio', label: 'Show the date', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        issueDateLabel: { type: 'text', label: 'Date label' },
        showValidUntil: { type: 'radio', label: 'Show the validity date', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        validUntilLabel: { type: 'text', label: 'Validity date label' },
        showRevision: { type: 'radio', label: 'Show the revision number', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        revisionLabel: { type: 'text', label: 'Revision label' },
        marginBottom: { type: 'number', label: 'Space below (pt)' },
      },
      defaultProps: {
        titleSize: 18,
        align: 'left',
        showNumber: 'true',
        showIssueDate: 'true',
        showValidUntil: 'true',
        showRevision: 'true',
        marginBottom: 12,
      },
      weight: 10,
    },
    {
      name: 'quote_requests.QuoteParties',
      labelKey: 'blocks.quoteParties.label',
      descriptionKey: 'blocks.quoteParties.description',
      category: 'quote',
      contexts: ['document'],
      fields: {
        showPayer: { type: 'radio', label: 'Show the payer', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        payerHeading: { type: 'text', label: 'Payer heading' },
        buyerHeading: { type: 'text', label: 'Buyer heading' },
        showLegalName: { type: 'radio', label: 'Show the legal name', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        showTaxId: { type: 'radio', label: 'Show the tax ID', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        taxIdLabel: { type: 'text', label: 'Tax ID label' },
        showAddress: { type: 'radio', label: 'Show the address', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        showCustomer: { type: 'radio', label: 'Show the contact person', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        customerHeading: { type: 'text', label: 'Contact heading' },
        showSalesRep: { type: 'radio', label: 'Show the sales representative', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        salesRepHeading: { type: 'text', label: 'Sales representative heading' },
        layout: {
          type: 'select',
          label: 'Layout',
          options: [
            { label: 'Side by side', value: 'columns' },
            { label: 'One under another', value: 'stacked' },
          ],
        },
        marginBottom: { type: 'number', label: 'Space below (pt)' },
      },
      defaultProps: {
        showPayer: 'true',
        showLegalName: 'true',
        showTaxId: 'true',
        showAddress: 'true',
        showCustomer: 'true',
        showSalesRep: 'true',
        layout: 'columns',
        marginBottom: 12,
      },
      weight: 20,
    },
    {
      name: 'quote_requests.QuoteNotes',
      labelKey: 'blocks.quoteNotes.label',
      descriptionKey: 'blocks.quoteNotes.description',
      category: 'quote',
      contexts: ['document'],
      fields: {
        label: { type: 'text', label: 'Label' },
        showWhenEmpty: { type: 'radio', label: 'Show the label when there is no note', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        italics: { type: 'radio', label: 'Italics', options: [{ label: 'Yes', value: 'true' }, { label: 'No', value: 'false' }] },
        marginBottom: { type: 'number', label: 'Space below (pt)' },
      },
      defaultProps: { showWhenEmpty: 'false', italics: 'false', marginBottom: 12 },
      weight: 30,
    },
    {
      name: 'quote_requests.QuoteDetails',
      labelKey: 'blocks.quoteDetails.label',
      descriptionKey: 'blocks.quoteDetails.description',
      category: 'quote',
      contexts: ['document'],
      fields: {
        heading: { type: 'text', label: 'Heading' },
        layout: {
          type: 'select',
          label: 'Layout',
          options: [
            { label: 'Table', value: 'table' },
            { label: 'List', value: 'list' },
          ],
        },
        marginBottom: { type: 'number', label: 'Space below (pt)' },
      },
      defaultProps: { layout: 'table', marginBottom: 12 },
      weight: 40,
    },
  ],
  blockCategories: [{ key: 'quote', titleKey: 'blocks.category.quote', contexts: ['document'], weight: 20 }],
  /**
   * Feature 153 (owner answer Q4) — the e-mail *Send PDF to customer* sends,
   * the quote PDF attached by the sender. Its default subject and body, in
   * Polish and English, are pushed from this module's contribution-only boot
   * hook (`src/backend/email-templates/quote-pdf-defaults.ts`); an operator
   * edits them, or switches the e-mail off, on the e-mail templates screen.
   */
  transactionalEmails: [
    {
      code: 'quote_request_pdf',
      name: 'Quote request PDF',
      group: 'quote_requests',
      description:
        'Sent when a sales representative uses Send PDF to customer on a quote request: the quote as a PDF attachment, with an optional personal message.',
      variables: [
        { key: 'quote.number', label: 'Quote number', sampleValue: 'QR-000153' },
        { key: 'quote.validUntil', label: 'Valid until', sampleValue: 'November 16, 2026' },
        { key: 'customer.name', label: 'Customer name', sampleValue: 'Anna Example' },
        { key: 'salesRep.name', label: 'Sales representative name', sampleValue: 'Jan Sample' },
        { key: 'salesRep.email', label: 'Sales representative e-mail', sampleValue: 'jan.sample@example.com' },
        { key: 'channel.name', label: 'Sales channel', sampleValue: 'B2B store' },
        { key: 'message', label: 'Personal message', sampleValue: 'As agreed on the phone, here is our offer.' },
      ],
    },
    // `specs/179-rfq-and-customer-notifications/` FR-020 — one e-mail per change
    // and side (`contracts/notification-matrix.md` §3), so an operator edits and
    // switches each on its own. Defaults (en, pl) in
    // `backend/email-templates/quote-notification-defaults.ts`.
    ...QUOTE_NOTIFICATION_EMAILS,
  ],
  /**
   * Command hooks (`specs/176-command-hooks-outbox/`): the buyer's
   * create-and-submit, `quote_request.create`, and submit-again,
   * `quote_request.resubmit`, for both phases (issue #1906) — so a deployment's
   * module may veto either, or set the new request's assignee inside the write
   * through the hook data's `assign`, before the operators' notifications are
   * fixed. `quote-request-create-hooks.test.ts` holds each Command to its ref.
   * And the operator's share of an unshared quote with its customer,
   * `quote_request.share`, `beforeCommit` only (`specs/192-quote-request-draft-share/`,
   * `contracts/share-hook.md`) — another module may refuse it, say an approval
   * still pending; `share-command.ts` supplies the hook data.
   */
  hookableActions: Object.values(QUOTE_REQUEST_HOOKABLE_ACTIONS).map(toHookableActionDeclaration),
  /**
   * The two negotiation-policy side tables (feature 146), and the record of the accounts whose
   * texts were removed (issue #3914), declared so the
   * platform verifies their shape at `migrate` and at boot
   * (`specs/187-side-table-extensions/` FR-032): each primary key is a
   * cascading foreign key to its host's, and each entity follows its host's
   * tenancy — `QuoteRequestOrgPolicy` is `@OrgScoped` keyed by the
   * organization itself, `QuoteRequestAccountPolicy` is transitively scoped to
   * its customer account, whose organization can move.
   */
  extends: [
    { entity: 'organizations.Organization', table: 'quote_request_org_policies' },
    { entity: 'customer_accounts.CustomerAccount', table: 'quote_request_account_policies' },
    { entity: 'customer_accounts.CustomerAccount', table: 'quote_request_customer_erasures' },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  actions: [
    {
      id: 'open-rfq-inbox',
      labelKey: 'actions.openInbox.label',
      descriptionKey: 'actions.openInbox.description',
      icon: 'Inbox',
      targetRoute: '/quote-requests',
      // Issue #3451 — offered to a reader as well as a handler, the two codes
      // the list's `GET` accepts (`requireAdminAny`) and its sidebar entry names.
      requiredPermission: ['rfqs:read', 'rfqs:handle'],
      keywords: ['rfq', 'quote', 'inbox'],
      keywordsKey: 'actions.openInbox.keywords',
      weight: 310,
    },
  ],
  /**
   * `specs/192-organization-merge/` T060 (`contracts/participant-dispositions.md`
   * §A) — what this module's rows naming an Organization do when it is merged
   * away, through `quote_request.merge_reassign`: the negotiation policy is the
   * survivor's, filled from the loser's only when the survivor has none
   * (`configuration` phase); quote requests and their notification rows follow
   * the survivor (`records` phase).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'organization-policy',
        phase: 'configuration',
        references: [{ entity: 'QuoteRequestOrgPolicy', property: 'organizationId', disposition: 'survivor_wins_fill_gaps' }],
      },
      {
        host: 'organization',
        key: 'organization-records',
        phase: 'records',
        references: [
          { entity: 'QuoteRequest', property: 'organizationId', disposition: 're_point' },
          { entity: 'QuoteRequestNotification', property: 'organizationId', disposition: 're_point' },
          // `specs/199-quote-request-parties/` (FR-015) — the payer follows the
          // survivor as the branch does.
          { entity: 'QuoteRequest', property: 'payerOrganizationId', disposition: 're_point' },
        ],
      },
    ],
  },
});

/** Legacy export retained for backward compatibility. */
export const quoteRequestsManifest = settings;

/**
 * Operator commands (`pnpm run cli quote_requests <name>`). `specs/199-quote-request-parties/`
 * T041 (FR-013, research R-14): the one-time payer fill of the quotes that exist at the upgrade.
 */
export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'parties-fill',
    summary: 'List quotes with an empty payer and the payer each would get; with --apply, fill them (once, no notification).',
    run: async (context) => (await import('./backend/cli/parties-fill.js')).partiesFill(context),
  },
];
