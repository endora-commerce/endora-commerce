import {
  defineModuleManifest,
  defineModuleSettingsManifest,
  type ModuleUninstallHook,
} from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';

/**
 * Returns module — manifest (feature 046, Zwroty / Refunds / RMA).
 *
 * Owns return/complaint (RMA) case management: configurable workflow, RMA
 * numbering, comments, settlement (refunds / credit / replacement / repair),
 * return delivery methods, and the defaults the EU consumer rules set: the
 * 14-day withdrawal period of Directive 2011/83 art. 9, and the withdrawal
 * function its art. 11a (inserted by Directive (EU) 2023/2673, applicable from
 * 19 June 2026) requires. Scalar
 * settings are declared here and seeded by the module-lifecycle
 * ManifestReconciler on boot; they are Sales-Channel-scopable through the
 * standard settings scoping.
 */

export const RETURNS_SETTING_CODES = {
  /** Number of free-return days (0 = no free-return option); counted from the
   *  order's fulfilment-completing status. Default 14 = EU withdrawal period. */
  FREE_RETURN_DAYS: 'returns.free_return_days',
  /** Text prepended to the generated RMA number (e.g. "RMA-"). */
  RMA_NUMBER_PREFIX: 'returns.rma_number_prefix',
  /** Text appended to the generated RMA number. */
  RMA_NUMBER_SUFFIX: 'returns.rma_number_suffix',
  /**
   * Issue #3777 — where customers send the goods back to: a `returnAddressSnapshotSchema` value, or
   * `{}` (the default) or `null` for none. Validated when it is saved (`services/return-shipping.ts`).
   */
  RETURN_ADDRESS: 'returns.return_address',
  /**
   * Issue #3896 — who pays for sending the goods back, as the shop tells its customers:
   * `unstated`, `customer` or `shop`. It replaced `returns.default_cost_bearer_outside_window`.
   */
  RETURN_SHIPPING_COST_BEARER: 'returns.return_shipping_cost_bearer',
  /** The IANA zone the free-return window and the withdrawal period count calendar days in (issue #905). */
  TIME_ZONE: 'returns.time_zone',
  /**
   * `specs/180-off-platform-complaints/` FR-A01 — who receives the *new case*
   * e-mail. Validated when it is sent, not when it is saved (research R-4).
   */
  NEW_CASE_RECIPIENTS: 'returns.new_case_recipients',
  /** 180 FR-B01 — complaints without a platform order are accepted on the channel. */
  OFF_PLATFORM_COMPLAINTS_ENABLED: 'returns.off_platform_complaints_enabled',
  /** 180 FR-B21 — a complaint without a platform order needs a proof-of-purchase attachment. */
  PROOF_OF_PURCHASE_REQUIRED: 'returns.proof_of_purchase_required',
  /**
   * `specs/181-guest-complaints/` FR-001 — visitors without an account may file a no-order
   * complaint on the channel. In effect only with {@link OFF_PLATFORM_COMPLAINTS_ENABLED}.
   */
  GUEST_COMPLAINTS_ENABLED: 'returns.guest_complaints_enabled',
  /** 181 FR-070 — days after a guest case closes until its personal data is erased; read clamped to 30–3650. */
  GUEST_DATA_RETENTION_DAYS: 'returns.guest_data_retention_days',
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'returns',
  groups: [{ code: 'returns', name: 'Returns' }],
  settings: [
    {
      // Feature 073 — the operator's activation control. Platform-wide.
      code: 'returns.enabled',
      name: 'Returns enabled',
      description:
        'Switches the returns and complaints flow on or off: the customer-facing RMA request, the admin case list and the settlement paths that refund a payment, issue a corrective invoice or top up a credit limit. Nothing is dropped — open cases, their history and their refunds stay in the database and resume exactly where they were. While it is off the storefront has no function to withdraw from a contract, which the law requires of a shop that sells to consumers online: provide it another way.',
      groupCode: 'returns',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: RETURNS_SETTING_CODES.FREE_RETURN_DAYS,
      name: 'Free-return window (days)',
      description:
        'Number of days a Customer may open a free return, counted from the moment the Order entered its fulfilment-completing status. 0 = no free-return option. Default 14 reflects the EU consumer withdrawal period (Directive 2011/83/EU, art. 9). Sales-channel value overrides the global value.',
      groupCode: 'returns',
      valueType: 'number',
      defaultValue: 14,
    },
    {
      code: RETURNS_SETTING_CODES.RMA_NUMBER_PREFIX,
      name: 'RMA number prefix',
      description: 'Text prepended to the generated RMA number (e.g. "RMA-"). Empty = no prefix.',
      groupCode: 'returns',
      valueType: 'string',
      defaultValue: 'RMA-',
    },
    {
      code: RETURNS_SETTING_CODES.RMA_NUMBER_SUFFIX,
      name: 'RMA number suffix',
      description: 'Text appended to the generated RMA number. Empty = no suffix.',
      groupCode: 'returns',
      valueType: 'string',
      defaultValue: '',
    },
    {
      // Issue #3777. Read when it is shown, so a change reaches every open case. Empty is `{}`, not
      // `null`: a `null` default does not survive the reconciler's round trip (it reads back as
      // `undefined` and is refused as a changed default on the next boot).
      code: RETURNS_SETTING_CODES.RETURN_ADDRESS,
      name: 'Return address',
      description:
        'Where customers send the goods back to: name, company, street, postal code, city, two-letter country code and telephone. Shown in the confirmation of a withdrawal, the e-mail about an authorised return or complaint and the page of the case. Empty: no address is shown.',
      groupCode: 'returns',
      valueType: 'json',
      defaultValue: {},
    },
    {
      // Issue #3896 — `domain/return-cost.ts`. A case keeps what it stated when it was filed.
      code: RETURNS_SETTING_CODES.RETURN_SHIPPING_COST_BEARER,
      name: 'Who pays for sending the goods back',
      description:
        "For a consumer's withdrawal this setting decides who pays for sending the goods back; for ordinary returns the free-return window still applies.",
      groupCode: 'returns',
      valueType: 'string',
      defaultValue: 'unstated',
      enumOptions: ['unstated', 'customer', 'shop'],
    },
    {
      // Issue #905 (design D3.4); issue #2991 — an override. Empty, the
      // periods count in the sales channel's zone, `sales_channels.time_zone`.
      code: RETURNS_SETTING_CODES.TIME_ZONE,
      name: 'Time zone of the return windows',
      description:
        "The IANA time zone in which return periods count days. Empty: the sales channel's time zone.",
      groupCode: 'returns',
      valueType: 'string',
      defaultValue: '',
      // A shop installed before #2991 has the former default stored; naming it lets the
      // reconciler move that row instead of refusing to boot. `sales_channels.time_zone`
      // has the same default, so the periods count as before.
      previousDefaultValues: ['Europe/Warsaw'],
    },
    {
      // `specs/180-off-platform-complaints/` FR-A01, research R-4. The shape of
      // `orders.confirmation_recipients`; the settings store validates no list
      // item, so an invalid entry is skipped and reported at send time.
      code: RETURNS_SETTING_CODES.NEW_CASE_RECIPIENTS,
      name: 'New-case recipients',
      description:
        'Up to 10 addresses that receive an e-mail for every new return and complaint.',
      groupCode: 'returns',
      valueType: 'string_list',
      defaultValue: [],
    },
    {
      // `specs/180-off-platform-complaints/` FR-B01. Evaluated inside an active
      // module: the module's own off state always wins over it.
      code: RETURNS_SETTING_CODES.OFF_PLATFORM_COMPLAINTS_ENABLED,
      name: 'Complaints without a platform order',
      description:
        'Customers may complain about goods not bought here; settled by repair or replacement, never by a refund.',
      groupCode: 'returns',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      // `specs/180-off-platform-complaints/` FR-B21 (Clarifications).
      code: RETURNS_SETTING_CODES.PROOF_OF_PURCHASE_REQUIRED,
      name: 'Proof of purchase required',
      description:
        'A complaint without a platform order is accepted only with a proof-of-purchase attachment.',
      groupCode: 'returns',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      // `specs/181-guest-complaints/` FR-001, research R-12. Evaluated inside an active
      // module and only with the no-order setting of the same channel (fails closed).
      code: RETURNS_SETTING_CODES.GUEST_COMPLAINTS_ENABLED,
      name: 'Complaints from guests',
      description:
        'Visitors without an account may file a complaint after confirming their e-mail. Needs complaints without an order.',
      groupCode: 'returns',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      // `specs/181-guest-complaints/` FR-070, research R-9. The settings store validates
      // no range, so the reader clamps; the description states the range. Read with no
      // channel: retention is the controller's one decision.
      code: RETURNS_SETTING_CODES.GUEST_DATA_RETENTION_DAYS,
      name: 'Guest data retention (days)',
      description:
        'Days after a guest case closes before its contact data, address and files are erased (30–3650).',
      groupCode: 'returns',
      valueType: 'number',
      defaultValue: 90,
    },
  ],
});

/** A transactional e-mail variable as the e-mail editor lists it. */
const variable = (key: string, label: string, sampleValue: string) => ({ key, label, sampleValue });

export const manifest = defineModuleManifest({
  id: 'returns',
  name: 'Returns',
  description: 'Return/complaint (RMA) case management, settlement, and refunds.',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port and the customer guard this module
  // resolves; feature 072 made both container resolutions.
  //
  // T118c adds `customer_accounts`, whose `customerAccountReadPort` answers where
  // the authorize / reject e-mail goes. It arrived through `returnsBridge` until
  // this feature — a closure each composition root wrote over that same port —
  // so the edge was real and declared nowhere. It belongs in `dependencies`
  // rather than below: that module declares `nonDeactivatable`, so it has no off
  // state for a consequence to describe and the bind costs no operator a control.
  //
  // `orders` was already here, which is why `orderReturnContextPort` needs no
  // line of its own — nor `orderReadPort`, which judges the order a buyer
  // starts a return from (`specs/170-organization-roles/` FR-054). The other
  // three settlement owners are deliberately **not** here — see
  // `nonBindingDependencies`.
  //
  // `organizations` arrives with the two organization permissions below
  // (`specs/170-organization-roles/` OR-11, research R-41 item 7): the buyer
  // routes ask `organizationPermissionPort` whether the caller may open a case
  // and whether they see the Organization's cases. `organizations` declares
  // `nonDeactivatable`, so the bind costs no operator a control.
  //
  // `admin_users` arrives with `specs/180-off-platform-complaints/` phase A: its
  // `adminUserReadPort` names the administrator who authorized a case (FR-A41) and
  // lists the administrators the new-case bell entry goes to (research R-3). It
  // declares `nonDeactivatable`, so the bind costs no operator a control. So does
  // `_i18n`, whose `adminI18nService` words the CSV export's *former administrator*
  // and *unknown* in the request's language (FR-A41).
  //
  // `specs/180-off-platform-complaints/` phase B adds `assets_library`, whose
  // `objectStoragePort` holds the attachments' bytes (research R-12), and `catalog`,
  // whose `catalogProductAvailabilityPort` judges a no-order line's product (R-17).
  // Both declare `nonDeactivatable`, so neither bind costs an operator a control. So does
  // `email`, whose `emailDeliveryAnonymizationPort` forgets the address a withdrawal
  // statement gave (issue #905).
  dependencies: [
    '_i18n',
    'admin_users',
    'assets_library',
    'auth',
    'catalog',
    'customer_accounts',
    'email',
    'orders',
    'organizations',
    'settings',
    'transactional_emails',
  ],
  /**
   * The three settlement owners an operator may switch off, and what stops when
   * they do (`specs/110-instance-repository/` T118c; D-44).
   *
   * All three are `refuses-without` rather than `dependencies`, and the reason is
   * the product's rather than the graph's. Settling a return is a **choice among
   * resolutions**: a refund goes through `payments`, a credit through
   * `credit_limits`, and the corrective document through `invoices` — and
   * `ReturnSettlementService` reaches each one only for the resolution it is
   * about. Binding them would make `payments.enabled`, `invoices.enabled` and
   * `credit_limits.enabled` refuse their flip for as long as `returns` is
   * present, which is a false coupling: a shop that offers no deferred-payment
   * credit switches `credit_limits` off and goes on refunding returns exactly as
   * before. Each is a `lazyPort` forward on a `di.providePort` name with no
   * fallback, so the seam refuses at the settlement and the rest of this module
   * keeps serving — which is what `refuses-without` says.
   *
   * Until T118c none of the three was declared anywhere: a composition root held
   * the forwarder and a root's resolution is nobody's dependency, so the
   * confirmation dialog for switching any of them off had nothing to say about
   * returns at all. Nothing about the behaviour changes here; what the entries
   * add is the sentence the operator reads.
   */
  nonBindingDependencies: [
    {
      moduleId: 'shipments',
      name: 'shipmentReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'whether the goods of a consumer’s withdrawal had left the shop is judged by the order’s status alone; ' +
        'an operator can correct it on the case',
      reason:
        'Issue #905 — a consumer who withdrew has goods to send back unless they never left the shop, and an order ' +
        "with a shipment has. Asked when a withdrawal is filed or marked, after `effectiveState.isPresent('shipments')`. " +
        'A `lazyPort` forward; no table of that owner is referenced.',
    },
    {
      // `specs/180-off-platform-complaints/` FR-A03, FR-A04, research R-3.
      moduleId: 'admin_notifications',
      name: 'adminNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent:
        'no bell entry is recorded for a new return or complaint, nor for a refund due to a consumer until the module is back; the case, its deadline and the e-mails are unaffected',
      reason:
        'Two jobs call into this owner: `returns-notifications` records the new-case bell ' +
        'entries after the case committed, and `returns-housekeeping` those about a refund due ' +
        'to a consumer (issue #905), in the transaction that marks the case as told. Each asks ' +
        "`effectiveState.isPresent('admin_notifications')` first; the first records `not_present` " +
        'rather than catching a refusal, so an operator who switches the bell off loses ' +
        'nothing else of the notification. No table of that owner is referenced.',
    },
    {
      moduleId: 'payments',
      name: 'paymentRefundPort',
      kind: 'refuses-without',
      whenAbsent:
        'a return cannot be settled as a refund — the money-back resolution refuses and the ' +
        'case stays where it was, retryable; every other resolution, and the rest of the ' +
        'returns flow, is unaffected',
      reason:
        'Only the `refund` resolution reaches this port, inside step 2 of the settlement, ' +
        'before anything is written — so an absent owner leaves the case in `received` with ' +
        'nothing half-applied, which is the same law the gateway`s own `failed` outcome ' +
        'obeys. A `lazyPort` forward with no fallback. The degrade this port does own is in ' +
        'its return type (`pending_manual`), and that is about a method that cannot refund ' +
        'automatically, not about an owner that is not there.',
    },
    {
      moduleId: 'payments',
      name: 'paymentStatementReasonErasurePort',
      kind: 'degrades-without',
      whenAbsent:
        'the reasons stated about the refunds of an anonymised customer stay until the daily erasure pass, which may clear them also while payments is off',
      reason:
        'The erasure of a customer reads presence first and leaves the reasons to its pass; the pass ' +
        'holds the port through `erasurePorts` (issue #3915), whatever the state of its owner.',
    },
    {
      moduleId: 'payments',
      name: 'paymentRefundRouteReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the withdrawal form asks every consumer for a bank account number and for the consent to a ' +
        'refund by transfer; both are optional, and the withdrawal goes through without them',
      reason:
        'Issue #905 — the form asks for them only where the payment cannot be given back the way it ' +
        "came. Asked only while `effectiveState.isPresent('payments')`; a failed read is logged and " +
        'answers as an absent owner does, because nothing about the refund may hold a withdrawal ' +
        'back. The settlement asks it too, whether the order was paid by bank transfer, and refuses ' +
        'without this owner as every refund does. A `lazyPort` forward; no table of that owner is referenced.',
    },
    {
      moduleId: 'payment_methods',
      name: 'paymentMethodReadPort',
      kind: 'refuses-without',
      whenAbsent:
        'a return cannot be settled as a refund by another payment method than the order’s own; ' +
        'every other resolution, and the rest of the returns flow, is unaffected',
      reason:
        'Issue #905 — the method a refund goes by has to exist, and a consumer’s refund by another ' +
        'means than the order was paid with needs their consent; what a method is, is this owner’s ' +
        'to say. A `lazyPort` forward, asked while the settlement is decided, before anything is ' +
        "written; the settlement form asks `effectiveState.isPresent('payment_methods')` first. No " +
        'table of that owner is referenced.',
    },
    {
      moduleId: 'payments',
      name: 'paymentRefundRecordReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'the case of an unfinished settlement cannot say whether its refund went out; settling ' +
        'as a refund refuses while payments is off, and every other resolution is unaffected',
      reason:
        'Issue #2903 — a settlement left unfinished asks what became of the refund it made, and a ' +
        'case an older version left unfinished is recognised by it. Asked only while ' +
        "`effectiveState.isPresent('payments')`. A `lazyPort` forward; no table of that owner is " +
        'referenced.',
    },
    {
      moduleId: 'payments',
      name: 'paymentReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'a consumer’s withdrawal settled with nothing paid out is not listed again when a later payment ' +
        'leaves a difference owed; the order still says what is owed',
      reason:
        'Issue #3887 — the deadline for such a difference runs from the day the payment was received, which ' +
        "this owner knows. Asked only while `effectiveState.isPresent('payments')`, by the case page and the " +
        'hourly `returns-housekeeping` pass. A `lazyPort` forward; no table of that owner is referenced.',
    },
    {
      moduleId: 'invoices',
      name: 'issuedCorrectionReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'a case whose settlement an older version left unfinished is not recognised by its ' +
        'corrective invoice; nothing else about the settlement changes',
      reason:
        'Issue #2903 — a case left unfinished before the settlement stored its decision is ' +
        'finished with the figures of the correction it issued. Asked only while ' +
        "`effectiveState.isPresent('invoices')`. A `lazyPort` forward; no table of that owner is " +
        'referenced.',
    },
    {
      moduleId: 'invoices',
      name: 'correctiveInvoicePort',
      kind: 'refuses-without',
      whenAbsent:
        'no return that moves money can be settled while a corrective invoice is requested — ' +
        'clearing that box on the settlement lets it through, and a replacement or a repair ' +
        'is unaffected either way',
      reason:
        'The correction is attempted for every money-moving settlement unless the caller ' +
        'passes `createCorrectiveInvoice: false`, so the refusal is wider than the other two ' +
        'and the sentence says so rather than naming refunds. A `lazyPort` forward with no ' +
        'fallback, called before any state is written, so the case stays retryable. ' +
        '`invoices` declares `orders` and not this module, so no cycle forces this ' +
        'classification — the operator`s control does.',
    },
    {
      moduleId: 'invoices',
      name: 'invoiceReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'a complaint settled with money before the order’s first VAT invoice may skip its ' +
        'corrective invoice like any other case; nothing else about the settlement changes',
      reason:
        'Issue #2754 — the settlement and its form ask whether the order has its VAT invoice, ' +
        'because a complaint settled before it must have its correction, issued straight after ' +
        'that invoice. The read is the published `listForOrder`, never the table, and it is ' +
        'asked only while `effectiveState.isPresent(\'invoices\')`: with the owner off the ' +
        'answer is "not invoiced, not required", so the operator`s choice stands. ' +
        '`invoices` declares `orders` and not this module, so no cycle forces this ' +
        'classification.',
    },
    {
      moduleId: 'invoices',
      name: 'debitNotePort',
      kind: 'degrades-without',
      whenAbsent:
        'damages withheld on a return are settled without their debit note, which the case ' +
        'records as not issued and an operator issues once invoices is back; a fee, and every ' +
        'other resolution, is unaffected',
      reason:
        'Issue #2787 (PR 3) — damages withheld on a return line are documented by a debit note ' +
        '`invoices` issues. The settlement asks `effectiveState.isPresent(\'invoices\')` first: ' +
        'present, the note is validated before any money moves and issued after the refund and ' +
        'the correction; absent, nothing is asked and the case records `unavailable`. The retry ' +
        'route answers `MODULE_DISABLED` while the owner is off. A `lazyPort` forward; no table ' +
        'of that owner is referenced.',
    },
    {
      moduleId: 'credit_limits',
      name: 'creditTopupReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'an unfinished settlement cannot say whether its credit was given, nor a form what is owed on ' +
        'a credit limit; a credit, and a refund of an order so owed, refuse; the rest is unaffected',
      reason:
        'Issue #2903 — the credit half of what `paymentRefundRecordReadPort` answers for a refund. ' +
        "Asked only while `effectiveState.isPresent('credit_limits')`: a shop that grants no " +
        'credit has it off for good and must go on refunding. A `lazyPort` forward; no table of ' +
        'that owner is referenced.',
    },
    {
      moduleId: 'credit_limits',
      name: 'creditTopupPort',
      kind: 'refuses-without',
      whenAbsent:
        'a return cannot be settled as store credit, nor refunded while its order is owed on a credit ' +
        'limit — both refuse; other refunds, replacements and repairs are unaffected',
      reason:
        'Only the `credit` resolution, and a refund of an order still owed on a credit limit ' +
        '(issues #3377, #3395), reach this port, and only for a case that carries an ' +
        'organisation — a case without one already answers `applied: false` without asking. A ' +
        '`lazyPort` forward with no fallback. Binding it would be the sharpest of the three ' +
        'false couplings: a shop that grants no deferred-payment credit has every reason to ' +
        'switch that module off and none to stop taking returns.',
    },
  ],
  settings,
  /**
   * The buyer actions this module gates by organization role
   * (`specs/170-organization-roles/` FR-022, OR-11, research R-41). One code
   * covers returns and complaints alike: they are one form and one route.
   *
   * - `returns.create` gates `POST /api/v1/returns` only (FR-052). Reading an
   *   order's returnable lines, one's own cases, and the follow-up actions on a
   *   case one filed stay open — they continue a case rather than open one.
   * - `returns.view_organization` widens the buyer's case list and case read
   *   from the cases they filed to every case of the Organization, as
   *   `orders.view_organization` widens orders (FR-053). It opens none of a
   *   colleague's case's follow-up actions (Q-R2 = A).
   *
   * Labels and descriptions are `organizationPermissions.<code>.{label,description}`
   * in this module's `i18n/{en,pl}.json`.
   */
  organizationPermissions: [
    {
      code: 'returns.create',
      label: 'Create returns and complaints',
      description:
        "Open a return or a complaint for an order you can see: your own, or a colleague's if you may view the organization's orders.",
      memberDefault: true,
    },
    {
      code: 'returns.view_organization',
      label: "View the organization's returns and complaints",
      description:
        'See every return and complaint filed in the organization, not only your own. Commenting, attaching files, choosing the return delivery method and cancelling stay with the member who filed the case.',
      memberDefault: false,
    },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  // Feature 047 — admin-editable transactional emails owned by this module.
  transactionalEmails: [
    {
      code: 'return_authorized',
      name: 'Return or complaint authorized (to the customer)',
      group: 'returns',
      variables: [
        { key: 'rmaNumber', label: 'RMA number', sampleValue: 'RMA-1042' },
        { key: 'returnCaseId', label: 'Return case ID', sampleValue: '…' },
        variable('isReturn', 'The case is a return ("yes" or empty)', 'yes'),
        variable('isComplaint', 'The case is a complaint ("yes" or empty)', ''),
        variable('goodsExpected', 'The goods are to be sent back ("yes" or empty)', 'yes'),
        variable('goodsNotExpected', 'The customer has nothing to send back ("yes" or empty)', ''),
        variable('returnAddress', 'Where to send the goods back, on one line; empty when no address is set, no goods come back or a return delivery method fetches them', 'Returns desk, Magazynowa 1, 00-001 Warszawa, Poland'),
        variable('costByShop', 'The shop pays for sending the goods back ("yes" or empty)', ''),
        variable('costByCustomer', 'The customer pays for sending the goods back ("yes" or empty)', 'yes'),
      ],
    },
    {
      code: 'return_rejected',
      name: 'Return or complaint rejected (to the customer)',
      group: 'returns',
      variables: [
        { key: 'reason', label: 'Rejection reason', sampleValue: 'Item used beyond inspection' },
        { key: 'returnCaseId', label: 'Return case ID', sampleValue: '…' },
        variable('isReturn', 'The case is a return ("yes" or empty)', 'yes'),
        variable('isComplaint', 'The case is a complaint ("yes" or empty)', ''),
      ],
    },
    // `specs/180-off-platform-complaints/` phase A (contracts/settings-emails-events.md
    // §2): `caseReference` is the RMA number, else the derived `#XXXXXXXX` (FR-A44).
    {
      code: 'return_new_case',
      name: 'New return or complaint (to the shop)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('kindLabel', 'Kind', 'Complaint'),
        variable('customerName', 'Customer', 'Ewa Nowak'),
        variable('organizationName', 'Organization', 'Acme Sp. z o.o.'),
        variable('productList', 'Products', '1 × Cordless drill'),
        variable('offPlatform', 'Bought elsewhere ("yes" or empty)', ''),
        variable('submittedAt', 'Filed at', '13 Nov 2026, 10:30'),
        variable('adminCaseUrl', 'Link to the case in the admin panel', 'https://admin.example.com/returns/…'),
      ],
    },
    {
      code: 'return_submitted',
      name: 'Return or complaint received (to the customer)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('kindLabel', 'Kind', 'Complaint'),
        variable('productList', 'Products', '1 × Cordless drill'),
        variable('submittedAt', 'Filed at', '13 Nov 2026, 10:30'),
        variable('caseUrl', 'Link to the case in the customer account', 'https://shop.example.com/returns/…'),
      ],
    },
    // Issue #905 — in place of `return_submitted` for a consumer's withdrawal. It cannot be
    // switched off: its default declares `nonDeactivatable`.
    {
      code: 'return_withdrawal_acknowledgement',
      name: 'Withdrawal from the contract received (to the customer)',
      group: 'returns',
      variables: [
        variable('consumerName', 'Name on the statement', 'Ewa Nowak'),
        variable('orderNumber', 'Order number', 'ORD-1042'),
        variable('submittedAt', 'Received at, with the time zone', '13 Nov 2026, 10:30 CET'),
        variable('wholeOrder', 'The whole order ("yes" or empty)', 'yes'),
        variable('partOfOrder', 'A part of the order ("yes" or empty)', ''),
        variable('withdrawnItems', 'Products', '1 × Cordless drill'),
        variable('notIncludedItems', 'Products of the order that cannot be returned; empty when there are none', '1 × Gift card'),
        variable('refundAccountRejected', 'The bank account number sent was not valid and was not kept ("yes" or empty)', ''),
        variable('goodsExpected', 'The goods are expected back, so the refund may wait for them ("yes" or empty)', 'yes'),
        variable('confirmationEmail', 'E-mail address on the statement', 'ewa@example.com'),
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('caseUrl', 'Link to the case in the customer account', 'https://shop.example.com/returns/…'),
        variable('shopContact', 'The shop’s e-mail address and telephone for customers (Settings → Shop); empty when not set', 'help@example.com, +48 22 000 00 00'),
        variable('returnAddress', 'Where to send the goods back, on one line; empty when no address is set, no goods come back or a return delivery method fetches them', 'Returns desk, Magazynowa 1, 00-001 Warszawa, Poland'),
        variable('costByShop', 'The shop pays for sending the goods back ("yes" or empty)', ''),
        variable('costByCustomer', 'The customer pays for sending the goods back ("yes" or empty)', 'yes'),
      ],
    },
    {
      code: 'return_withdrawal_cancelled',
      name: 'Withdrawal from the contract cancelled (to the customer)',
      group: 'returns',
      variables: [
        variable('byCustomer', 'The customer cancelled it ("yes" or empty)', 'yes'),
        variable('byShop', 'The shop cancelled it ("yes" or empty)', ''),
        variable('orderNumber', 'Order number', 'ORD-1042'),
        variable('submittedAt', 'Received at, with the time zone', '13 Nov 2026, 10:30 CET'),
        variable('withdrawnItems', 'Products', '1 × Cordless drill'),
        variable('withdrawUntil', 'Last day to withdraw again (or empty)', '27 Nov 2026'),
        variable('orderUrl', 'Link to the order in the customer account', 'https://shop.example.com/orders/…'),
        variable('shopContact', 'The shop’s e-mail address and telephone for customers (Settings → Shop); empty when not set', 'help@example.com, +48 22 000 00 00'),
      ],
    },
    {
      code: 'return_comment_added',
      name: 'Message on a return or complaint (to the customer)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', 'RMA-1042'),
        variable('commentBody', 'Message', 'We received your parcel and are checking the goods.'),
        variable('caseUrl', 'Link to the case in the customer account', 'https://shop.example.com/returns/…'),
      ],
    },
    {
      code: 'return_status_entered',
      name: 'Return or complaint status changed (to the customer)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', 'RMA-1042'),
        variable('statusName', 'New status', 'Received'),
        variable('caseUrl', 'Link to the case in the customer account', 'https://shop.example.com/returns/…'),
      ],
    },
    // Issue #3284 — sent once, when the case is settled, instead of the status e-mail.
    {
      code: 'return_settled',
      name: 'Return or complaint settled (to the customer)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', 'RMA-1042'),
        variable('refundAmount', 'Refund, when nothing of it lowered a debt', 'PLN 12.13'),
        variable('creditAmount', 'Credit, when nothing of it lowered a debt', ''),
        variable('debtLowered', 'What lowered the debt of the order on a credit limit', ''),
        variable('amountDueLowered', 'What lowered the amount to pay for an order that is not paid', ''),
        variable('payoutAmount', 'What is left of the refund to pay out', ''),
        variable('remainingCredit', 'What is left of the credit for future orders', ''),
        variable('outstandingCredit', 'Credit no limit was raised by, which the shop settles by hand', ''),
        variable('withheldAmount', 'What was withheld in total', 'PLN 2.00'),
        variable('isReplacement', 'Settled with a replacement ("yes" or empty)', ''),
        variable('isRepair', 'Settled with a repair ("yes" or empty)', ''),
        variable('isSettledOutside', 'Settled outside the shop ("yes" or empty)', ''),
        variable('caseUrl', 'Link to the case in the customer account', 'https://shop.example.com/returns/…'),
      ],
    },
    // `specs/181-guest-complaints/` (contracts/settings-emails-events.md §2). It cannot
    // be switched off: its default declares `nonDeactivatable` (the only way in, FR-025).
    {
      code: 'return_guest_verification',
      name: 'Confirm the e-mail address of a guest complaint (to the guest)',
      group: 'returns',
      variables: [
        variable('verifyUrl', 'One-time confirmation link', 'https://shop.example.com/returns/guest/verify?token=…'),
        variable('linkValidMinutes', 'Minutes the link stays valid', '60'),
        variable('hasAccount', 'The address belongs to a customer account ("yes" or empty)', ''),
        variable('signInUrl', 'Sign-in page', 'https://shop.example.com/login'),
        variable('accountSignInUrl', 'Sign-in page, only when the address belongs to a customer account', ''),
      ],
    },
    // The guest twins of the account e-mails (research R-7): each carries the private
    // tracking link where the account e-mail links the account. The confirmation cannot
    // be switched off — its default declares `nonDeactivatable` (FR-045).
    {
      code: 'return_guest_submitted',
      name: 'Complaint received (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('productList', 'Products', '1 × Cordless drill'),
        variable('submittedAt', 'Filed at', '13 Nov 2026, 10:30'),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
      ],
    },
    {
      code: 'return_guest_comment_added',
      name: 'Message on a complaint (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('commentBody', 'Message', 'We received your parcel and are checking the goods.'),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
      ],
    },
    {
      code: 'return_guest_status_entered',
      name: 'Complaint status changed (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('statusName', 'New status', 'Received'),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
      ],
    },
    {
      code: 'return_guest_settled',
      name: 'Complaint settled (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('isReplacement', 'Settled with a replacement ("yes" or empty)', ''),
        variable('isRepair', 'Settled with a repair ("yes" or empty)', 'yes'),
        variable('isSettledOutside', 'Settled outside the shop ("yes" or empty)', ''),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
      ],
    },
    {
      code: 'return_guest_authorized',
      name: 'Complaint authorized (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', 'RMA-1042'),
        variable('rmaNumber', 'RMA number', 'RMA-1042'),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
        variable('returnAddress', 'Where to send the goods back, on one line; empty when no address is set', 'Returns desk, Magazynowa 1, 00-001 Warszawa, Poland'),
      ],
    },
    {
      code: 'return_guest_rejected',
      name: 'Complaint rejected (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('rejectionReason', 'Rejection reason', 'The damage was caused by use'),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
      ],
    },
    {
      code: 'return_guest_link_reissued',
      name: 'New tracking link for a complaint (to a guest)',
      group: 'returns',
      variables: [
        variable('caseReference', 'Case reference', '#3F9A21C0'),
        variable('trackingUrl', 'Private link to follow the case', 'https://shop.example.com/returns/track/…'),
      ],
    },
  ],
  permissions: [
    { code: 'returns:read', label: 'View returns / RMA cases' },
    { code: 'returns:write', label: 'Manage returns / RMA cases, settlement, and configuration' },
    // `specs/181-guest-complaints/` FR-072, research R-10 — irreversible and a GDPR action,
    // so a role is granted it apart from case handling.
    {
      code: 'returns:erase_personal_data',
      label: 'Erase personal data of guest returns and complaints',
      requires: ['returns:read'],
    },
  ],
  actions: [
    {
      id: 'open-returns',
      labelKey: 'actions.openReturns.label',
      descriptionKey: 'actions.openReturns.description',
      icon: 'Package',
      targetRoute: '/returns',
      requiredPermission: 'returns:read',
      keywords: ['returns', 'refunds', 'rma'],
      keywordsKey: 'actions.openReturns.keywords',
      weight: 230,
    },
    {
      // Issue #3412 — the settled cases whose corrective invoice was refused.
      id: 'corrections-to-issue',
      labelKey: 'actions.correctionsToIssue.label',
      descriptionKey: 'actions.correctionsToIssue.description',
      icon: 'Receipt',
      // A `targetRoute` takes no query string: this route opens the list on the filter.
      targetRoute: '/returns/corrections-to-issue',
      requiredPermission: 'returns:read',
      keywords: ['corrective invoice', 'correction', 'returns'],
      keywordsKey: 'actions.correctionsToIssue.keywords',
      weight: 229,
    },
    {
      // Issue #905 — the consumer withdrawals whose refund an operator has to see to.
      id: 'returns-refund-due',
      labelKey: 'actions.returnsRefundDue.label',
      descriptionKey: 'actions.returnsRefundDue.description',
      icon: 'CalendarDays',
      // A `targetRoute` takes no query string: this route opens the list on the filter.
      targetRoute: '/returns/refund-due',
      requiredPermission: 'returns:read',
      keywords: ['refund deadline', 'withdrawal', 'overdue'],
      keywordsKey: 'actions.returnsRefundDue.keywords',
      weight: 228,
    },
    {
      id: 'return-statuses',
      labelKey: 'actions.returnStatusConfig.label',
      descriptionKey: 'actions.returnStatusConfig.description',
      icon: 'Settings',
      targetRoute: '/returns/statuses',
      // `returns:read`, for the same reason as `orders:order-statuses`: the GET
      // that renders the screen is read-gated, so the write code hid a screen
      // read-only operators can open (issue #232).
      requiredPermission: 'returns:read',
      keywords: ['return status', 'rma workflow'],
      keywordsKey: 'actions.returnStatusConfig.keywords',
      weight: 235,
    },
    {
      // `specs/180-off-platform-complaints/` contracts/settings-emails-events.md §8:
      // read-gated like `return-statuses` (issue #232's reasoning).
      id: 'return-clauses',
      labelKey: 'actions.returnClauses.label',
      descriptionKey: 'actions.returnClauses.description',
      icon: 'FileCheck',
      targetRoute: '/returns/clauses',
      requiredPermission: 'returns:read',
      keywords: ['return terms', 'complaint clauses'],
      keywordsKey: 'actions.returnClauses.keywords',
      weight: 236,
    },
  ],
  // `specs/conventions/module-activation.md` — keepsPersonalDataWhileOff: the anonymisation
  // subscriber and the daily job are gated by presence, so while this module is off the platform
  // runs its erasure pass once a day (`ctx.erasurePass`, issue #3915).
  activation: {
    settingCode: 'returns.enabled',
    default: true,
    keepsPersonalDataWhileOff: true,
  },
  /**
   * `specs/189-command-middleware/` D-296.13 (T102) — the erasure of an anonymised account's
   * return-case data (`specs/180-off-platform-complaints/` FR-B43), run from
   * `customer_account.anonymized.v1` and the daily sweep, with no field set behind it. Declared,
   * it carries the kernel's erasure grant, and only an `admit` that names it exactly may refuse it.
   */
  // and (#2189) the guest-data erasure of FR-070 – FR-073 (`specs/181-guest-complaints/`), run by the
  // daily `returns-maintenance` sweep and an operator's request, with no field set behind it either.
  erasureActions: ['return_case.erase_personal_data', 'return_case.guest_data.erase'],
  // Issue #3915 — what the erasure passes use: the log of the mail to a stated address, the files' bytes,
  // and the reasons `payments` keeps of refund statements.
  erasurePorts: { uses: ['emailDeliveryErasurePort', 'paymentStatementReasonErasurePort', 'storedObjectErasurePort'] },
  /**
   * The error codes this module owns. The first, minted by feature 155
   * (`specs/155-catalog-order-constraints/contracts/error-codes.md`):
   * `RETURN_LINE_NOT_RETURNABLE`, the refusal of a `return`-kind case naming an
   * order line recorded as not returnable at purchase. The policy is this
   * module's — `orders` only reports the stamp through `OrderReturnContextPort`
   * — and `createCase` is the one raise site. Its sentence is `errors.<CODE>`
   * in this module's own `i18n/{en,pl}.json`. No token: its `details` carry
   * `{ productName, orderItemIds, lines }`, no `code`.
   *
   * `RETURN_SAVED_VIEW_NAME_TAKEN` (#312) is the 409 a saved view on the return
   * list earns when its owner already holds one whose name differs only by case
   * or surrounding spaces; `return-list-view-service.ts` is the one raise site.
   *
   * `RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED` (#905, design D1) is the 422
   * a consumer withdrawal's settlement as a credit, a replacement or a repair
   * earns while the consumer's consent to that resolution is not on record;
   * `return-settlement-service.ts` is the one raise site. Its `details` carry
   * `{ resolution }`, no `code`.
   */
  errorCodes: [
    { code: 'RETURN_LINE_NOT_RETURNABLE' },
    // Issue #905 — `details.reason` says why; the sentence is one.
    { code: 'RETURN_WITHDRAWAL_UNAVAILABLE' },
    { code: 'RETURN_WITHDRAWAL_CANCELLED' },
    { code: 'RETURN_WITHDRAWAL_SUBMISSION_ID_USED' },
    { code: 'RETURN_WITHDRAWAL_CUSTOMER_ONLY' },
    { code: 'RETURN_WITHDRAWAL_RATE_LIMITED' },
    { code: 'RETURN_SAVED_VIEW_NAME_TAKEN' },
    { code: 'RETURN_ALTERNATIVE_RESOLUTION_CONSENT_REQUIRED' },
    // Issue #905 — the payment method of a refund; `refund-method-consent.ts` raises all three.
    { code: 'RETURN_REFUND_METHOD_CONSENT_REQUIRED' },
    { code: 'RETURN_REFUND_METHOD_UNKNOWN' },
    { code: 'RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE' },
    // Issue #625 (#86) — business-state refusals that were `VALIDATION_FAILED`.
    // A token picks the sentence where one code has several raise sites: a
    // charge's refund (`delivery`, `surcharge`; a line's has none) and the two
    // terminal-status sites. The status-graph family mirrors `ORDER_STATUS_*`.
    { code: 'RETURN_ORDER_NOT_ELIGIBLE' },
    { code: 'RETURN_QUANTITY_EXCEEDS_RETURNABLE' },
    { code: 'RETURN_REASON_INACTIVE' },
    { code: 'RETURN_COMMENTS_CLOSED' },
    { code: 'RETURN_CASE_CLOSED' },
    { code: 'RETURN_DELIVERY_METHOD_UNAVAILABLE' },
    { code: 'RETURN_SETTLEMENT_IN_PROGRESS' },
    // Issue #2903 — a settlement decided and not finished.
    { code: 'RETURN_SETTLEMENT_DECIDED', tokens: ['refund', 'credit', 'correction'] },
    { code: 'RETURN_SETTLEMENT_UNFINISHED' },
    { code: 'RETURN_SETTLEMENT_DECISION_UNREADABLE' },
    { code: 'RETURN_EARLIER_ATTEMPT_UNKNOWN', tokens: ['payments', 'credit_limits', 'invoices'] },
    {
      code: 'RETURN_REFUND_STATEMENT_REFUSED',
      tokens: [
        'partly_reported',
        'corrected',
        'invoices_off',
        'none_unconfirmed',
        'future_date',
        'case_open',
        'before_request',
        'already_stated',
        'no_payout_due',
        'gateway_asked',
        'reported_after_statement',
      ],
    },
    {
      code: 'RETURN_CORRECTION_WAIVER_REFUSED',
      tokens: ['not_started', 'correction_possible', 'money_not_moved', 'future_date', 'not_to_issue'],
    },
    { code: 'RETURN_PAYOUT_MISMATCH' },
    { code: 'RETURN_PAYMENT_NOT_RECORDED', tokens: ['refund', 'credit'] },
    { code: 'RETURN_PAYMENT_RECORDED' },
    { code: 'RETURN_PAYMENT_STATED_RECEIVED' },
    { code: 'RETURN_DAMAGES_WITHOUT_PAYOUT' },
    { code: 'RETURN_CORRECTION_MANUAL_REQUIRED' },
    { code: 'RETURN_CORRECTION_NO_LINES' },
    { code: 'RETURN_REFUND_EXCEEDS_PAID', tokens: ['delivery', 'surcharge'] },
    { code: 'RETURN_REFUND_GATEWAY_FAILED' },
    { code: 'RETURN_STATUS_CODE_TAKEN' },
    { code: 'RETURN_STATUS_TERMINAL_HAS_TRANSITIONS', tokens: ['mark_terminal', 'add_transition'] },
    { code: 'RETURN_STATUS_NOT_DELETABLE', tokens: ['initial'] },
    { code: 'RETURN_STATUS_IN_USE' },
    // `specs/180-off-platform-complaints/` contracts/settings-emails-events.md §4.
    { code: 'RETURN_OFF_PLATFORM_DISABLED' },
    { code: 'RETURN_PROOF_OF_PURCHASE_REQUIRED' },
    { code: 'RETURN_CLAUSES_NOT_ACCEPTED' },
    // The refusal travels in `details.reason` (too_large, type_not_accepted,
    // unknown_upload, too_many, submission_too_large), never in `details.code`:
    // one sentence, the reason beside it.
    { code: 'RETURN_ATTACHMENT_REJECTED', tokens: [] },
    { code: 'RETURN_RESOLUTION_UNAVAILABLE_OFF_PLATFORM' },
    // `specs/181-guest-complaints/` contracts/settings-emails-events.md §4.
    { code: 'RETURN_GUEST_COMPLAINTS_DISABLED' },
    { code: 'RETURN_GUEST_SESSION_REQUIRED' },
    { code: 'RETURN_GUEST_LINK_INVALID' },
    { code: 'RETURN_TRACKING_LINK_INVALID' },
    // `details.limit`: cases_per_session, cases_per_address or comments_per_case.
    { code: 'RETURN_GUEST_LIMIT_REACHED', tokens: [] },
    { code: 'RETURN_GUEST_DATA_ERASED' },
  ],
  /**
   * `specs/192-organization-merge/` T050 — an Organization merge re-points the
   * loser's return cases, attachments and withdrawal statements to the
   * survivor in the `records` phase (`contracts/participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'returns',
        phase: 'records',
        references: [
          { entity: 'ReturnCase', property: 'organizationId', disposition: 're_point' },
          { entity: 'ReturnCaseAttachment', property: 'organizationId', disposition: 're_point' },
          { entity: 'ReturnWithdrawalStatement', property: 'organizationId', disposition: 're_point' },
        ],
      },
    ],
  },
});

/** How many keys of each backend the hard-uninstall report quotes. */
const UNINSTALL_REPORT_SAMPLE_SIZE = 3;

interface LeftFilesRow {
  backend: string;
  files: number;
  unclaimed: number;
  sample: string[];
}

/**
 * Hard-uninstall report of the attachment files left in object storage (issue #2701).
 *
 * The files of `return_case_attachments` live in the deployment's object store under
 * `returns/<organizationId>/<attachmentId>` and `returns/guest/<attachmentId>`, written
 * through `assets_library`'s `objectStoragePort`. A hard uninstall reverts this module's
 * migrations, which drops the table, and nothing then refers to those files.
 *
 * **It reports and deletes nothing.** The hook context is `{ em, redis, log, module, hard }`
 * and carries no services (`specs/conventions/module-composition.md` item 9), so the object
 * store is out of its reach; the operator removes the files by hand, as the module's
 * documentation describes. The orchestrator runs this before the migrations' `down()`, so the
 * rows are still there to count. A soft uninstall keeps the rows and their files, and reports
 * nothing. Pending (unclaimed) uploads are counted with the rest: they have files of their own.
 */
export const uninstallHook: ModuleUninstallHook = async (ctx) => {
  if (!ctx.hard) return;
  const em = ctx.em as EntityManager;
  // A registration whose migrations never created the table has nothing to report, and a
  // failing hook would refuse the whole uninstall.
  const table = await em.execute<{ present: boolean }[]>(
    `select to_regclass('return_case_attachments') is not null as "present"`,
  );
  if (table[0]?.present !== true) return;

  const rows = await em.execute<LeftFilesRow[]>(
    `select "storage_backend" as "backend",
            count(*)::int as "files",
            (count(*) filter (where "return_case_id" is null))::int as "unclaimed",
            (array_agg("storage_locator" order by "storage_locator"))[1:${UNINSTALL_REPORT_SAMPLE_SIZE}] as "sample"
       from "return_case_attachments"
      where "storage_backend" is not null and "storage_locator" is not null
      group by "storage_backend"
      order by "storage_backend"`,
  );
  if (rows.length === 0) {
    ctx.log.info('returns: hard uninstall — no attachment files are stored, nothing is left in object storage.');
    return;
  }

  const total = rows.reduce((sum, row) => sum + row.files, 0);
  ctx.log.warn(
    `returns: hard uninstall leaves ${total} attachment file(s) in object storage. Nothing refers to them ` +
      `once the returns tables are dropped, and this uninstall deletes none of them. Remove them by hand ` +
      `as the returns module documentation describes (Uninstalling).`,
  );
  for (const row of rows) {
    ctx.log.warn(
      `returns: storage backend '${row.backend}', key prefix 'returns/': ${row.files} file(s), ` +
        `${row.unclaimed} unclaimed upload(s) among them, stored as returns/<organizationId>/<attachmentId> ` +
        `and returns/guest/<attachmentId>; for example ${row.sample.join(', ')}`,
    );
  }
};
