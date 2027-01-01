import {
  defineModuleManifest,
  defineModuleSettingsManifest,
  OPPORTUNITY_FIELD_SET,
  OPPORTUNITY_FORMS,
  OPPORTUNITY_HOOKABLE_ACTIONS,
  toHookableActionDeclaration,
  type CustomFieldWriteDeclaration,
  type ModuleDemoManifest,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * CRM — Sales Opportunities and their configurable status workflow
 * (`specs/143-crm-sales-opportunities/`).
 *
 * The module is operator-toggleable (Constitution XVII): `crm.enabled` is its
 * activation control, and everything it contributes — routes, subscribers,
 * workers, admin surfaces — stops with it. Nothing is dropped while it is off.
 */

/**
 * The module's setting codes, for the code that reads them and the tests that
 * write them.
 */
export const CRM_SETTING_CODES = {
  ENABLED: 'crm.enabled',
  AUTO_CREATE_FROM_ORDERS: 'crm.auto_create_from_orders',
  AUTO_CREATE_FROM_QUOTE_REQUESTS: 'crm.auto_create_from_quote_requests',
  BOARD_CARD_FIELDS: 'crm.board_card_fields',
  QUOTE_LED_MODE: 'crm.quote_led_mode',
} as const;

const settings = defineModuleSettingsManifest({
  moduleCode: 'crm',
  groups: [
    {
      code: 'crm',
      name: 'CRM',
    },
  ],
  settings: [
    {
      // The operator's activation control. Platform-wide.
      code: CRM_SETTING_CODES.ENABLED,
      name: 'CRM enabled',
      description:
        'Switches the CRM on or off: the sales opportunity screens, the status workflow and its configuration, and the link between an opportunity and its orders. Nothing is dropped — every opportunity, its history and the workflow configuration stay in the database and resume where they were.',
      groupCode: 'crm',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      // What `backend/test/integration/crm/auto-create.test.ts` proves, and no
      // more: placed after it is switched on, read for the order's sales
      // channel, never a second opportunity for one document. An order created
      // from within an opportunity is linked to it first (`create-from-opportunity.test.ts`).
      code: CRM_SETTING_CODES.AUTO_CREATE_FROM_ORDERS,
      name: 'Create an opportunity for every new order',
      description:
        'When on, an order placed after this is switched on gets a sales opportunity of its own, linked to it: for the order\'s organization and sales channel, in the start status, assigned by the default rule, with a value calculated from the order. Never for an order that is already linked to an opportunity, and never for an order placed from a quote request that is linked to one — that order joins the same opportunity. Can be set per sales channel. Off by default.',
      groupCode: 'crm',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      code: CRM_SETTING_CODES.AUTO_CREATE_FROM_QUOTE_REQUESTS,
      name: 'Create an opportunity for every new quote request',
      description:
        'When on, a quote request created after this is switched on — submitted by a customer, or prepared by an administrator on a customer\'s behalf — gets a sales opportunity of its own, linked to it: for the quote request\'s organization, in the start status, assigned by the default rule, with a value calculated from the quote request. Never for a quote request that is already linked to an opportunity, which includes one created from within an opportunity. Needs the Quote Requests module to be on. Off by default.',
      groupCode: 'crm',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      // `specs/209-quote-led-crm/` FR-001, research R-02 — platform-wide, read per use through
      // `backend/domain/quote-led-mode.ts`, never cached.
      code: CRM_SETTING_CODES.QUOTE_LED_MODE,
      name: 'One opportunity per quote (quote-led mode)',
      description:
        "When on, every quote created after this is switched on gets its own sales opportunity, created and moved by the system: its stages follow the quote, its notes, messages, events and attachments are on the quote's page, and nobody creates or links an opportunity by hand. Quotes that already exist get none. Switching it off keeps every opportunity and its history. Off by default.",
      groupCode: 'crm',
      valueType: 'boolean',
      defaultValue: false,
      // R-11 — published to every admin session, so CRM's nav, palette and quote-page tabs
      // follow the mode (`whenSetting`). Declared before any `whenSetting` names it.
      surfaceFlag: true,
    },
    {
      // User Story 19. Written by the *Board card* section of the CRM
      // configuration (`PUT /board/card-fields`, `crm:configure`); the default
      // is the card as it was before it could be configured, and is
      // `OPPORTUNITY_BOARD_DEFAULT_CARD_FIELDS` of the contracts package —
      // `manifest.test.ts` holds the two to each other. Read forgivingly: this
      // screen can store anything here.
      code: CRM_SETTING_CODES.BOARD_CARD_FIELDS,
      // The owning module's codes, required by the generic Settings routes on top of
      // `settings:read` / `settings:write` — the same codes its own screen asks for.
      readPermission: 'crm:read',
      writePermission: 'crm:configure',
      name: 'Fields shown on a board card',
      description:
        'Which fields a card on the opportunity board shows, in order, as a JSON array of field references — for example ["builtin:organization","builtin:value","custom:lead_source"]. Change it on the CRM workflow screen, in the Board card section, which offers the fields that exist; a reference that names no field is skipped, and at most six are shown. One choice for the whole platform.',
      groupCode: 'crm',
      valueType: 'json',
      defaultValue: [
        'builtin:number',
        'builtin:organization',
        'builtin:value',
        'builtin:assignee',
        'builtin:tags',
      ],
    },
  ],
});

/**
 * The demo data this module owns (`specs/143-crm-sales-opportunities/research.md`
 * N-DD1): a few tags.
 *
 * A typed `const` rather than an inline object literal: declared inline the
 * parameter infers from the schema and is `never`, so the author loses
 * `context.ctx: ModuleContext`.
 *
 * Both bodies are reached by a **relative `await import()`**, in
 * `cliCommands.run`'s shape and for its reason: a manifest is loaded by every
 * process that composes the platform and by the check scripts that import the
 * generated index, so a demo body imported at the top of this file would be a
 * service graph pulled into all of them.
 *
 * **The demo pipeline is not here.** An Opportunity belongs to an Organization
 * and to an assignee, which are other modules' rows, so the Opportunities, their
 * history and their notes are a step of the instance's demo composition
 * (`@endora-commerce/demo-composition`). That step finds these tags by name. No
 * `after` is declared: the body reads nothing another module seeds.
 */
const demo: ModuleDemoManifest<ModuleContext> = {
  summary: 'The tags the demo sales pipeline is labelled with.',
  seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
  reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
};

/**
 * Feature 175 (`specs/175-buyer-input-custom-fields/` research R-11) — the
 * admin writes of this module's custom-field hosts, for `check:custom-field-writes`.
 * Read as a literal by the check: keep every entry a literal object.
 */
export const customFieldWrites = [
  {
    entityType: 'opportunity',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/crm/opportunities',
    body: 'AdminCreateOpportunityBodySchema',
  },
  {
    entityType: 'opportunity',
    kind: 'update',
    method: 'PATCH',
    path: '/api/v1/admin/crm/opportunities/:id',
    body: 'AdminUpdateOpportunityBodySchema',
  },
  // Issue #2005 — a note on an Opportunity: written with the note, and edited with its text.
  {
    entityType: 'opportunity_note',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/crm/opportunities/:id/comments',
    body: 'CreateOpportunityCommentRequestSchema',
  },
  {
    entityType: 'opportunity_note',
    kind: 'update',
    method: 'PATCH',
    path: '/api/v1/admin/crm/opportunities/:id/comments/:commentId',
    body: 'UpdateOpportunityCommentRequestSchema',
  },
] satisfies CustomFieldWriteDeclaration[];

export const manifest = defineModuleManifest({
  id: 'crm',
  name: 'CRM',
  description:
    'Sales opportunities with a configurable status workflow that linked orders follow.',
  version: '1.0.0',
  // Every owner named here is one the platform refuses to switch off, so none
  // of these edges can deaden an operator's switch.
  //
  // `auth` owns `requireAdmin`, which gates every route of this module;
  // `settings` owns the store the activation control and the module settings
  // live in.
  //
  // `organizations` and `sales_channels` are forced by the schema:
  // `crm_opportunities.organization_id` and `.sales_channel_id` are foreign
  // keys into their tables, and a cross-module foreign key is declared here or
  // the migration order is wrong.
  //
  // `orders`, `customer_accounts`, `catalog`, `admin_users` and
  // `assets_library` own the ports the module's services resolve: linked Orders
  // and their status, the contact person, referenced Products, assignees and
  // authors, and the media library an attachment lives in.
  //
  // `custom_fields` owns `customFieldValueService`, which validates and
  // projects an Opportunity's operator-defined fields (User Story 15).
  //
  // `audit_logs` owns `auditReferenceRegistry`, the registry this module pushes
  // its "what is this audit row called" resolver into (User Story 14). The
  // registry is ungated and its owner is non-deactivatable, so the declaration
  // buys install order rather than a flip-time refusal — as the registry's four
  // other contributors declare it.
  //
  // `transactional_emails` owns the sender the reminder of an Event goes out
  // through, and `emailDefaultsPort`, the registry this module pushes that
  // e-mail's default subject and body into (User Story 21). `auth`, already
  // here, also answers whether the reminder's recipient is in the Admin UI.
  //
  // `languages` (`specs/209-quote-led-crm/` FR-044) answers the platform default language a quote
  // trigger's reason sentence is written in, and `_i18n` the trigger labels of the mapping
  // screen, in the bundle of the module that offers each; both declare `nonDeactivatable`, so the
  // edges cost no operator an activation control.
  dependencies: [
    '_i18n',
    'admin_users',
    'assets_library',
    'audit_logs',
    'auth',
    'catalog',
    'custom_fields',
    'customer_accounts',
    'languages',
    'orders',
    'organizations',
    'sales_channels',
    'settings',
    'transactional_emails',
  ],
  /**
   * Edges that are real to the container and bind no operator.
   *
   * `admin_notifications` is operator-switchable, and telling somebody an
   * Opportunity is theirs is a courtesy: the notifier asks
   * `effectiveState.isPresent('admin_notifications')` before it resolves the
   * port, so with the bell off an assignment succeeds and nobody is told. A
   * `dependencies` entry would have stopped an operator switching the bell off
   * while CRM is on.
   */
  nonBindingDependencies: [
    {
      moduleId: 'admin_search',
      name: 'adminSearchProviderRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the Sales Opportunity provider ' +
        'for the admin global search, built over its own opportunity service. Nothing is read ' +
        'back: the registry enumerates only providers whose module is effectively present, so an ' +
        'absent contributor costs the host nothing and an absent host holds a table nobody walks. ' +
        'Not `dependencies`: that would make global search a reason this module cannot be switched off.',
    },
    {
      moduleId: 'admin_notifications',
      name: 'adminNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent:
        'CRM tells nobody about assignments, messages and stalled opportunities (never replayed); the rest works',
      reason:
        'The call into this owner is in `crm-notifier.ts`, which decides its presence in front ' +
        'of the gate and answers `not-present` in its return type; nothing in this module fails ' +
        'closed on it, and no table of that owner is referenced from this module\'s schema.',
    },
    {
      moduleId: 'admin_notifications',
      name: 'adminNotificationErasurePort',
      kind: 'degrades-without',
      whenAbsent: 'event names stay in reminders already sent after an anonymisation, until the next daily run',
      reason:
        'The anonymisation event asks for presence first and leaves the reminders to the daily erasure pass, which ' +
        'holds the port through `erasurePorts` (issue #3915), whatever the state of its owner.',
    },
    // CRM offers three of its events to outbound webhooks by pushing their
    // names into `webhooks`' registry from a contribution-only boot hook. A
    // push, and nothing read back: with `webhooks` off or absent nothing is
    // delivered and nothing in this module changes, so there is no
    // `whenAbsent` to state.
    {
      moduleId: 'webhooks',
      name: 'webhookEventRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module\'s contribution-only boot hook, of the three event names it ' +
        'offers for outbound delivery. Nothing is read back: the registry is a plain ' +
        'registration that leaves out every event type whose owner is not present when it is ' +
        'read, and `webhooks` bridges and delivers through its own gated subscription.',
    },
    // `quote_requests` is operator-switchable too. A shop that sells without
    // quotes still wants a pipeline, so the quote desk's switch must not be
    // held by this module (owner decision of 2026-10-05, research R-17).
    {
      moduleId: 'quote_requests',
      name: 'quoteRequestReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'Quote Requests linked to Opportunities show as unavailable, stop counting toward ' +
        'computed values, and can no longer be linked or created from one. ' +
        'Opportunities and their Orders keep working',
      reason:
        'Every call into this owner goes through `crm-quote-requests.ts`, whose callers ask ' +
        '`isPresent()` in front of the gate: a linked Quote Request is skipped when it renders ' +
        'and when a value is computed, and linking one answers 503 from that decision rather ' +
        'than from a caught refusal. A link holds the Quote Request by value, so no table of ' +
        'that owner is referenced from this module\'s schema.',
    },
    // `specs/163-projects-and-tasks/` FR-044 — one reference standard with
    // Projects: a Task referred to in an Opportunity's text is resolved, and
    // offered after `@@`, through `tasks`' read port. `tasks` is
    // operator-switchable and must stay so with CRM on.
    {
      moduleId: 'tasks',
      name: 'taskReadPort',
      kind: 'degrades-without',
      whenAbsent: 'References to Tasks show as unavailable and Tasks are not offered after @@.',
      reason:
        'Every call into this owner goes through `crm-tasks.ts`, whose callers — the reference ' +
        'service and the `@@` document list — ask `isPresent()` in front of the gate: a Task ' +
        'referred to resolves as unavailable and the Tasks group is left out, from that decision ' +
        'rather than from a caught refusal. A reference holds the Task by value, so no table of ' +
        'that owner is referenced from this module\'s schema.',
    },
    {
      // `specs/165-task-management/` R-5: Projects became a reference kind of
      // the shared grammar, which CRM's texts resolve and offer after `@@`.
      moduleId: 'projects',
      name: 'projectReadPort',
      kind: 'degrades-without',
      whenAbsent: 'References to Projects show as unavailable and Projects are not offered after @@.',
      reason:
        'Every call into this owner goes through `crm-projects.ts`, whose callers ask `isPresent()` ' +
        'in front of the gate: a referenced Project renders as unavailable and the `@@` list offers ' +
        'none. A reference holds its Project by value, so no table of that owner is referenced from ' +
        "this module's schema.",
    },
    // `specs/209-quote-led-crm/` research R-08 — in quote-led mode a quote's Opportunity joins
    // and leaves the quote's Project through `projects`' command port.
    {
      moduleId: 'projects',
      name: 'projectCommandPort',
      kind: 'degrades-without',
      whenAbsent: "A quote's Opportunity is not added to the quote's Project, nor removed from it.",
      reason:
        'Every call into this owner goes through `crm-project-links.ts`, whose callers ask ' +
        '`isPresent()` in front of the gate: with Projects off the link is not written, from that ' +
        'decision rather than from a caught refusal. A link is that owner\'s row; no table of it is ' +
        "referenced from this module's schema.",
    },
    // Issue #474 (owner ruling of 2026-10-27) — the reporting time zone CRM
    // analytics count days in, owned by `analytics` so no single reporting
    // module owns it. `analytics` is operator-switchable and must stay so.
    {
      moduleId: 'analytics',
      name: 'reportingTimeZonePort',
      kind: 'degrades-without',
      whenAbsent:
        'CRM analytics, the overdue mark and the date filters of the opportunity list and board count days ' +
        'in UTC instead of the reporting time zone.',
      reason:
        'The one call into this owner is `reporting-time-zone.ts`, which asks `analytics`’ presence in front ' +
        'of the gate and answers `UTC` without it; the figures are counted either way, and no table of that ' +
        "owner is referenced from this module's schema.",
    },
    // Feature 162 — an Opportunity's custom-field values pushed into a Quote
    // Request created from it (`specs/162-custom-fields-value-carry/`, R-16).
    {
      moduleId: 'quote_requests',
      name: 'quoteRequestCustomFieldCarryPort',
      kind: 'degrades-without',
      whenAbsent: 'Values of Sales Opportunities are not carried into Quote Requests created from them',
      reason:
        'The one caller, `opportunity-document-carry.ts`, asks `isPresent()` before it reaches the ' +
        'receiver, so a switched-off quote desk is never called and nothing is caught; there is ' +
        'no Quote Request to carry into while the module is off, and nothing is replayed after.',
    },
  ],
  settings,
  // Constitution XVII — the operator's activation control.
  // `specs/conventions/module-activation.md` — keepsPersonalDataWhileOff: the anonymisation
  // subscriber and the daily job are gated by presence, so while this module is off the platform
  // runs its two erasure passes once a day (`ctx.erasurePass`, issue #3915).
  activation: { settingCode: 'crm.enabled', default: true, keepsPersonalDataWhileOff: true },
  /**
   * `specs/189-command-middleware/` D-296.13 — the removal of texts after a customer's
   * anonymisation (issue #3914), run from `customer_account.anonymized.v1` and the daily pass.
   */
  erasureActions: ['crm.opportunity.erase_personal_texts', 'crm.opportunity.erase_decline_reasons'],
  // Issue #3915 — what the passes ask of other modules, whatever the state of the owner.
  erasurePorts: {
    uses: [
      'adminI18nService',
      'adminNotificationErasurePort',
      'customerAccountReadPort',
      'languageReadPort',
      'orderReadPort',
      'organizationDetailsPort',
      'personalOrganizationCheckPort',
      'quoteRequestReadPort',
    ],
  },
  /**
   * `requires` is advisory: the Opportunity screen shows the Orders linked to
   * it and searches Orders to link one, through `orders`' own admin endpoints,
   * which enforce `orders:read`. A role holding `crm:read` alone sees
   * Opportunities with their linked Orders unavailable.
   *
   * Only the codes a route of this module enforces today are declared. The
   * inventory sweeps both directions — a code granted before its gate lands
   * fails as loudly as a gate with no code — so each later code is declared by
   * the change that adds its first `requireAdmin`.
   *
   * `crm:configure` also gates deleting an Opportunity: removing a record with
   * its whole history is an administrator's act, not a step of daily work.
   */
  permissions: [
    {
      code: 'crm:read',
      label: 'View sales opportunities',
      module: 'crm',
      // `custom_fields:read`: the operator-defined fields of an Opportunity
      // are rendered from `custom_fields`' own definitions endpoint.
      requires: ['orders:read', 'custom_fields:read'],
    },
    {
      code: 'crm:write',
      label: 'Create and work sales opportunities',
      module: 'crm',
      requires: ['crm:read'],
    },
    {
      code: 'crm:configure',
      label: 'Configure the CRM workflow and tags',
      module: 'crm',
      requires: ['crm:read'],
    },
    // A code of its own: how the whole team is doing is not shown to everybody
    // who works an Opportunity. `crm:read` because the screen names statuses
    // and offers its Sales Channel and Sales Rep filters from `crm:read` reads.
    {
      code: 'crm:analytics',
      label: 'View CRM analytics',
      module: 'crm',
      requires: ['crm:read'],
    },
  ],
  /**
   * The refusals this module raises, each with its sentence under
   * `errors.<CODE>` in `i18n/{en,pl}.json`. Each code was declared by the
   * change that added its first raise site.
   *
   * `CRM_TRANSITION_VETOED` carries the guard's own sentence: the raise puts it
   * in `details.reason` and both bundle sentences are that placeholder alone,
   * so the Sales Rep reads what the guard's author wrote.
   */
  errorCodes: [
    { code: 'CRM_OPPORTUNITY_NOT_FOUND' },
    { code: 'CRM_INVALID_TRANSITION' },
    { code: 'CRM_TRANSITION_VETOED' },
    { code: 'CRM_TRANSITION_CONFLICT' },
    { code: 'CRM_DOCUMENT_NOT_FOUND' },
    { code: 'CRM_DOCUMENT_ALREADY_LINKED' },
    { code: 'CRM_LINK_ORGANIZATION_MISMATCH' },
    { code: 'CRM_STATUS_CODE_TAKEN' },
    { code: 'CRM_STATUS_IN_USE' },
    { code: 'CRM_STATUS_INITIAL_REQUIRED' },
    { code: 'CRM_ASSIGNEE_INVALID' },
    { code: 'CRM_ATTACHMENT_TOO_LARGE' },
    // Issue #639 (#86) — a public file attached; it was `422 VALIDATION_FAILED`
    // with an English literal the envelope never replaces. One refusal, so no
    // `tokens`; the asset travels as scalar `details`.
    { code: 'CRM_ATTACHMENT_NOT_PRIVATE' },
    { code: 'CRM_TAG_NAME_TAKEN' },
    // Issue #1734 — a saved view of the Opportunities page named as one its owner has.
    { code: 'CRM_SAVED_VIEW_NAME_TAKEN' },
    { code: 'CRM_MESSAGE_IMMUTABLE' },
    // `specs/209-quote-led-crm/` contracts/admin-api.md §4.
    { code: 'CRM_QUOTE_LED_MANAGED', tokens: ['create', 'link', 'owner', 'value', 'managed_field', 'closing_stage', 'shared_stage', 'delete'] },
    { code: 'CRM_QUOTE_LED_OFF' },
    { code: 'CRM_STATUS_IN_TRIGGER_MAPPING' },
    // One sentence per broken rule: the raise carries the rule as its refusal
    // token (`details.code`) beside `details.rule`, which the contract names.
    {
      code: 'CRM_WORKFLOW_INVALID',
      tokens: [
        'exactly_one_initial',
        'initial_must_be_open',
        'won_status_required',
        'lost_status_required',
        'transition_unknown_status',
        'mapping_unknown_status',
        'mapping_duplicate',
        'mapping_duplicate_order_status',
        // `specs/209-quote-led-crm/` — the quote trigger mapping, and the `closed` kind
        // offered only in quote-led mode (FR-056).
        'trigger_mapping_unknown_status',
        'trigger_mapping_unknown_trigger',
        'trigger_mapping_duplicate',
        'closed_kind_not_offered',
        // `specs/224-crm-stalled-opportunities/` — an idle threshold or a win probability on a
        // status that is not open.
        'stall_threshold_not_open',
      ],
    },
  ],
  /**
   * The command palette (Principle XVI): the landing surface, the one thing a
   * Sales Rep starts from it daily, the board, analytics — the one screen
   * that opens on a code of its own, so for a manager holding it the palette
   * would otherwise offer nothing of what that code is for — and the calendar,
   * opened daily by everybody who holds `crm:read` (User Story 22). The tags and
   * the workflow configuration joined them with issue #516: both are sidebar
   * screens, and a sidebar entry the palette cannot find is the gap Principle
   * XVI names. They open on `crm:configure`, so only the few who configure CRM
   * see them.
   *
   * Each `requiredPermission` is the code the target route itself enforces
   * (`src/admin/index.ts`), so the palette never advertises a screen the
   * operator cannot open.
   */
  actions: [
    {
      id: 'open-opportunities',
      labelKey: 'actions.openOpportunities.label',
      descriptionKey: 'actions.openOpportunities.description',
      icon: 'CircleDollarSign',
      targetRoute: '/crm/opportunities',
      requiredPermission: 'crm:read',
      keywords: ['crm', 'opportunity', 'opportunities', 'pipeline'],
      keywordsKey: 'actions.openOpportunities.keywords',
      weight: 320,
      // `specs/209-quote-led-crm/` FR-032 — in quote-led mode the work starts from the quotes board.
      whenSetting: { code: 'crm.quote_led_mode', equals: false },
    },
    {
      id: 'new-opportunity',
      labelKey: 'actions.newOpportunity.label',
      descriptionKey: 'actions.newOpportunity.description',
      icon: 'PlusCircle',
      targetRoute: '/crm/opportunities/new',
      requiredPermission: 'crm:write',
      keywords: ['crm', 'opportunity', 'new', 'create'],
      keywordsKey: 'actions.newOpportunity.keywords',
      weight: 321,
      // FR-030 — nobody creates an opportunity by hand in quote-led mode.
      whenSetting: { code: 'crm.quote_led_mode', equals: false },
    },
    {
      id: 'open-opportunity-board',
      labelKey: 'actions.openOpportunityBoard.label',
      descriptionKey: 'actions.openOpportunityBoard.description',
      icon: 'PanelLeft',
      targetRoute: '/crm/board',
      requiredPermission: 'crm:read',
      keywords: ['crm', 'opportunity', 'board', 'kanban', 'pipeline'],
      keywordsKey: 'actions.openOpportunityBoard.keywords',
      weight: 322,
      whenSetting: { code: 'crm.quote_led_mode', equals: false },
    },
    {
      // `specs/209-quote-led-crm/` FR-032 — the same board, named for what it holds in the mode.
      id: 'open-quotes-board',
      labelKey: 'actions.openQuotesBoard.label',
      descriptionKey: 'actions.openQuotesBoard.description',
      icon: 'PanelLeft',
      targetRoute: '/crm/board',
      requiredPermission: 'crm:read',
      keywords: ['crm', 'quote', 'quotes', 'board', 'kanban', 'pipeline'],
      keywordsKey: 'actions.openQuotesBoard.keywords',
      weight: 320,
      whenSetting: { code: 'crm.quote_led_mode', equals: true },
    },
    {
      id: 'open-crm-analytics',
      labelKey: 'actions.openCrmAnalytics.label',
      descriptionKey: 'actions.openCrmAnalytics.description',
      icon: 'LineChart',
      targetRoute: '/crm/analytics',
      requiredPermission: 'crm:analytics',
      keywords: ['crm', 'analytics', 'report', 'statistics', 'sales rep', 'stalled', 'stuck', 'stale', 'idle'],
      keywordsKey: 'actions.openCrmAnalytics.keywords',
      weight: 323,
    },
    {
      id: 'open-crm-calendar',
      labelKey: 'actions.openCrmCalendar.label',
      descriptionKey: 'actions.openCrmCalendar.description',
      icon: 'CalendarDays',
      targetRoute: '/crm/calendar',
      requiredPermission: 'crm:read',
      keywords: ['crm', 'calendar', 'events', 'reminder', 'schedule'],
      keywordsKey: 'actions.openCrmCalendar.keywords',
      weight: 324,
    },
    {
      id: 'open-crm-tags',
      labelKey: 'actions.openCrmTags.label',
      descriptionKey: 'actions.openCrmTags.description',
      icon: 'Tag',
      targetRoute: '/crm/workflow/tags',
      requiredPermission: 'crm:configure',
      keywords: ['crm', 'tag', 'tags', 'label', 'labels'],
      keywordsKey: 'actions.openCrmTags.keywords',
      weight: 325,
    },
    {
      id: 'open-crm-workflow',
      labelKey: 'actions.openCrmWorkflow.label',
      descriptionKey: 'actions.openCrmWorkflow.description',
      icon: 'ListChecks',
      targetRoute: '/crm/workflow',
      requiredPermission: 'crm:configure',
      keywords: ['crm', 'workflow', 'status', 'statuses', 'transitions', 'pipeline'],
      keywordsKey: 'actions.openCrmWorkflow.keywords',
      weight: 326,
    },
    {
      // `specs/224-crm-stalled-opportunities/` FR-034 — the stalled list. In quote-led mode the
      // list is withdrawn: the board's *Stalled only* toggle stands in (OQ-9, ruled).
      id: 'open-stalled-opportunities',
      labelKey: 'actions.openStalledOpportunities.label',
      descriptionKey: 'actions.openStalledOpportunities.description',
      icon: 'Hourglass',
      targetRoute: '/crm/opportunities/stalled',
      requiredPermission: 'crm:read',
      keywords: ['crm', 'opportunity', 'stalled', 'idle'],
      keywordsKey: 'actions.openStalledOpportunities.keywords',
      weight: 327,
      whenSetting: { code: 'crm.quote_led_mode', equals: false },
    },
  ],
  /**
   * The one e-mail this module sends: the reminder of an Event, to the
   * administrator the Opportunity is assigned to, when they are not in the
   * Admin UI to see the bell entry (User Story 21). Its default subject and
   * body, in English and Polish, are pushed from this module's boot hook
   * (`src/backend/email-templates/event-reminder-defaults.ts`); an operator
   * edits them, or switches the e-mail off, on the e-mail templates screen.
   *
   * The variables are what the bell entry says and no more.
   */
  transactionalEmails: [
    {
      code: 'crm_event_reminder',
      name: 'Event reminder',
      group: 'crm',
      description:
        'Sent to the person a sales opportunity is assigned to when the reminder of one of its events is due and they are not in the admin panel to see the notification.',
      variables: [
        { key: 'event.name', label: 'Event name', sampleValue: 'Demo at the warehouse' },
        { key: 'event.when', label: 'When the event starts', sampleValue: 'October 12, 2026, 10:00 AM (Europe/Warsaw)' },
        { key: 'opportunity.number', label: 'Opportunity number', sampleValue: 'OPP-000042' },
        {
          key: 'event.adminUrl',
          label: 'Link to the event in the admin panel (empty when ADMIN_BASE_URL is not set)',
          sampleValue:
            'https://admin.example.com/crm/opportunities/00000000-0000-4000-8000-000000000042?tab=events&event=00000000-0000-4000-8000-0000000000e1',
        },
      ],
    },
  ],
  /**
   * Command hooks (`specs/193-admin-form-extensions/` FR-111, issue #2006;
   * the mechanism is `specs/176-command-hooks-outbox/`): creating and editing
   * an Opportunity, the two writes of its editor's field set. Each Command
   * supplies `hookData` (the uncommitted record and the changed names) and
   * `outboxData` of ids and field names only;
   * `opportunity-hookable-actions.test.ts` holds each to its ref.
   */
  hookableActions: Object.values(OPPORTUNITY_HOOKABLE_ACTIONS).map(toHookableActionDeclaration),
  /**
   * `specs/193-admin-form-extensions/` WP-E4 (FR-001, FR-080) — the
   * opportunity field set, whose writers the backend registers with
   * `ctx.fieldSets`, and the two forms this module's screens render through the
   * admin kit's declared form: *New opportunity* and the fields the
   * Opportunity screen edits in place. A module may add a slot field to either
   * at an anchor, and a deployment may override what each field's `accepts`
   * invites (`OPPORTUNITY_FIELD_SET`).
   */
  fieldSets: [OPPORTUNITY_FIELD_SET],
  adminForms: [OPPORTUNITY_FORMS.create, OPPORTUNITY_FORMS.edit],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  demo,
  /**
   * `specs/192-organization-merge/` T062 (`contracts/participant-dispositions.md`
   * §A) — the loser's Opportunities follow the survivor of an Organization
   * merge, in the `records` phase, through `crm.opportunity.merge_reassign`.
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'organization-opportunities',
        // FR-047: the pairing row's Organization is also set in SQL (`quote-led-pairing-service.ts`,
        // `quote-led-reconcile-service.ts`), each site asking the freeze first.
        freeze: 'guarded',
        phase: 'records',
        // `specs/209-quote-led-crm/` T014 — the payer Organization and the quote-led pairings follow too.
        references: [
          { entity: 'CrmOpportunity', property: 'organizationId', disposition: 're_point' },
          { entity: 'CrmOpportunity', property: 'payerOrganizationId', disposition: 're_point' },
          { entity: 'CrmQuoteOpportunity', property: 'organizationId', disposition: 're_point' },
        ],
      },
      // US6, T085 — references naming a merged-away Project name the survivor
      // (`crm.opportunity_reference.merge_reassign`); the texts are not rewritten.
      {
        host: 'project',
        key: 'project-references',
        phase: 'records',
        references: [
          {
            entity: 'CrmOpportunityReference',
            property: 'targetId',
            polymorphic: { discriminator: 'targetType', value: 'project' },
            disposition: 're_point',
          },
        ],
      },
    ],
  },
});
