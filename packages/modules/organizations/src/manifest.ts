import {
  ORGANIZATION_FIELD_SET,
  ORGANIZATION_FORMS,
  ORGANIZATION_HOOKABLE_ACTIONS,
  ORGANIZATION_POLICY_POINTS,
  REGISTRATION_CONFLICT_POLICY_POINT,
  defineModuleManifest,
  defineModuleSettingsManifest,
  toHookableActionDeclaration,
  toPolicyPointDeclaration,
  type CustomFieldWriteDeclaration,
  type ModuleDemoManifest,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The demo data this module owns (feature 113, T222 — contract §1.3).
 *
 * A typed `const` rather than an inline object literal: declared inline the
 * parameter infers from the schema and is `never`, so the author loses
 * `context.ctx: ModuleContext`.
 *
 * Both bodies are reached by a **relative `await import()`** (§1.4), in
 * `cliCommands.run`'s shape and for `cliCommands`' reason: a manifest is loaded
 * by every process that composes the platform and by the check scripts that
 * import the generated index, so a demo body imported at the top of this file
 * would be a service graph pulled into all of them. It needs no `exports`
 * subpath and no `files` entry (§1.5).
 *
 * **The buyer who belongs to this organisation and the credit limit granted to
 * it are not here.** Each is another module's row against this one's, so each is
 * a composition step (§5.1) and belongs to whoever owns the instance.
 */
const demo: ModuleDemoManifest<ModuleContext> = {
  summary: 'The buying organisation the demo shop trades with.',
  seed: async (context) => (await import('./backend/demo/seed.js')).seedDemo(context),
  reset: async (context) => (await import('./backend/demo/reset.js')).resetDemo(context),
};

/**
 * Organization-owned setting codes (feature 026 consolidation).
 *
 * Both keys are platform-wide policies (no per-channel override).
 */
export const ORGANIZATIONS_SETTING_CODES = {
  MODERATION_MODE: 'organizations.moderation.mode',
  NEW_REGISTRATION_RECIPIENTS: 'organizations.notifications.new_registration_recipients',
  // Feature 056 — platform-wide factory default for credit inheritance across the
  // organization tree; a per-org `credit_inheritance_mode` column overrides it.
  CREDIT_INHERITANCE_MODE: 'organizations.hierarchy.credit_inheritance_mode',
  // Feature 173 — the company registry lookup at storefront registration
  // (`specs/173-registration-registry-lookup/`, data-model §4).
  REGISTRY_LOOKUP_ENABLED: 'organizations.registration.registry_lookup_enabled',
  GUS_CREDENTIALS: 'organizations.registration.gus_credentials',
  REGISTRY_LOOKUP_PL_SOURCES: 'organizations.registration.registry_lookup_pl_sources',
  // `specs/191-membership-join-requests/` data-model §2 — the join requests'
  // platform-wide settings. The conflict policy is the default participant of
  // the policy point `organizations.registrationConflict` (research R-9).
  REGISTRATION_CONFLICT_POLICY: 'organizations.registration.conflict_policy',
  JOIN_REQUESTS_DECIDED_BY: 'organizations.join_requests.decided_by',
  JOIN_REQUESTS_EXPIRY_DAYS: 'organizations.join_requests.expiry_days',
  JOIN_REQUESTS_DAILY_LIMIT: 'organizations.join_requests.daily_limit_per_organization',
  // Research R-15, FR-081 — the zone whose midnight starts the daily limit's
  // day. There is no platform-wide store time zone, so the module holds one,
  // as `related_payers.time_zone`, `tasks.time_zone` and `returns.time_zone` do.
  JOIN_REQUESTS_TIME_ZONE: 'organizations.join_requests.time_zone',
} as const;

/** `organizations.join_requests.time_zone`'s default, and what a zone the runtime does not know reads as. */
export const ORGANIZATIONS_JOIN_REQUESTS_DEFAULT_TIME_ZONE = 'Europe/Warsaw';

const settings = defineModuleSettingsManifest({
  moduleCode: 'organizations',
  groups: [{ code: 'organizations', name: 'Organizations' }],
  settings: [
    {
      code: ORGANIZATIONS_SETTING_CODES.MODERATION_MODE,
      name: 'Moderation default rule for new Organizations',
      // `specs/188-policy-points/` FR-043 — the setting is the default rule of
      // the `organizations.moderation` policy: contributed rules are evaluated
      // beside it, and any hold wins, so `manual` never approves (D-295 item 6).
      description:
        'The default rule of the moderation policy: auto approves a newly registered Organization, manual holds it in pending_verification. Rules a deployment contributes are evaluated beside it, and any hold wins. One of: manual | auto.',
      groupCode: 'organizations',
      valueType: 'string',
      defaultValue: 'manual',
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.NEW_REGISTRATION_RECIPIENTS,
      name: 'New Organization registration — email recipients',
      description:
        'List of email addresses receiving a notification on every new Organization registration. Validated syntactically; max 50 entries; case-insensitive dedup. Empty list ⇒ no emails sent (in-app admin notification still fires).',
      groupCode: 'organizations',
      valueType: 'json',
      defaultValue: [],
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.CREDIT_INHERITANCE_MODE,
      name: 'Credit inheritance mode (organization hierarchy)',
      description:
        'Factory default for how a parent organization\'s credit limit is consumed by sub-organizations that have no own limit. One of: shared_pool (branches draw against one shared pool; concurrent draws never exceed it) | independent_default (each branch draws its own full copy of the inherited amount). A per-organization override may be set by a platform administrator.',
      groupCode: 'organizations',
      valueType: 'string',
      defaultValue: 'shared_pool',
    },
    // Feature 173 (`contracts/admin-surfaces.md` §2). Platform-wide: the
    // registries a business is looked up in are the deployment's choice, not a
    // storefront's (owner decision OD-2). Off by default (OD-6), so merging
    // sends no tax ID to a public registry before an operator decides to.
    {
      code: ORGANIZATIONS_SETTING_CODES.REGISTRY_LOOKUP_ENABLED,
      name: 'Registration — company registry lookup',
      description:
        'Lets a business registering on the storefront pre-fill its company data from public registries by tax ID.',
      groupCode: 'organizations',
      valueType: 'boolean',
      defaultValue: false,
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.GUS_CREDENTIALS,
      name: 'Registration — GUS REGON credentials',
      description:
        'Optional GUS REGON key (Credentials screen) for Polish NIPs. Without it, only the VAT White List is asked.',
      groupCode: 'organizations',
      valueType: 'credential_ref',
      configurationType: 'organizations_gus_bir',
      defaultValue: '',
      // Which key the registry lookup runs on is this module's configuration:
      // the generic Settings routes ask for these on top of `settings:*`.
      readPermission: 'customers:read',
      writePermission: 'customers:manage',
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.REGISTRY_LOOKUP_PL_SOURCES,
      name: 'Registration — registries for Polish NIPs',
      description:
        'Which public registries the lookup asks for a Polish NIP. Other EU VAT numbers always use VIES.',
      groupCode: 'organizations',
      valueType: 'string',
      enumOptions: ['gus_mf', 'gus', 'mf'],
      defaultValue: 'gus_mf',
    },
    // `specs/191-membership-join-requests/` research R-9 — the default of the
    // policy point `organizations.registrationConflict`; contributed
    // participants refine it. `refuse` keeps today's registration (SC-001).
    {
      code: ORGANIZATIONS_SETTING_CODES.REGISTRATION_CONFLICT_POLICY,
      name: 'Registration — a tax ID that already exists',
      description:
        'What a storefront registration with a tax ID a company already holds does. One of: refuse (the registration is refused, as before) | join_request (the person\'s account is created and the company is asked to accept them). A deployment may refine it per channel through the policy point organizations.registrationConflict.',
      groupCode: 'organizations',
      valueType: 'string',
      enumOptions: ['refuse', 'join_request'],
      defaultValue: 'refuse',
    },
    // `specs/191-membership-join-requests/` data-model §2 (OQ-4 confirmed:
    // company administrators decide, 14 days, 20 per target per day). A value
    // outside its range reads as the default.
    {
      code: ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_DECIDED_BY,
      name: 'Join requests — who decides',
      description:
        'Who decides a request to join a company that already holds the registrant\'s tax ID. One of: organization_administrators (the company\'s administrators; the operator when the company has none or is not active) | operator. The operator may decide any request.',
      groupCode: 'organizations',
      valueType: 'string',
      enumOptions: ['organization_administrators', 'operator'],
      defaultValue: 'organization_administrators',
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_EXPIRY_DAYS,
      name: 'Join requests — days until a request expires',
      description: 'How many days an undecided request to join a company stays open (1 to 90).',
      groupCode: 'organizations',
      valueType: 'number',
      defaultValue: 14,
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_DAILY_LIMIT,
      name: 'Join requests — daily limit per company',
      description: 'How many requests to join one company may be made per day (1 to 1000). Further requests that day are refused.',
      groupCode: 'organizations',
      valueType: 'number',
      defaultValue: 20,
    },
    {
      code: ORGANIZATIONS_SETTING_CODES.JOIN_REQUESTS_TIME_ZONE,
      name: 'Join requests — time zone of the daily limit',
      description:
        'The time zone, as an IANA name such as Europe/Warsaw, in which the daily limit of requests to join a company counts a day: it starts again at midnight there.',
      groupCode: 'organizations',
      valueType: 'string',
      defaultValue: ORGANIZATIONS_JOIN_REQUESTS_DEFAULT_TIME_ZONE,
    },
  ],
});

/**
 * Organizations module — manifest backfill (Module Lifecycle, feature 018)
 * extended by feature 026 with two settings keys (moderation mode + new
 * registration email recipients).
 */
/**
 * Feature 175 (`specs/175-buyer-input-custom-fields/` research R-11) — every
 * write of this module's two custom-field hosts, for `check:custom-field-writes`:
 * the Organization create and update, the member direct-create (the `customer`
 * create; its values are `customers`' values patch), the member profile update
 * (a `customer` update without values, which that values patch covers), the
 * invitation exemption, the buyer input surface `organization.register` for
 * both groups, and `organization.account` — the buyer's company page, where a
 * member holding `organizations.edit_custom_fields` edits the Organization's
 * open values. Read as a literal by the check: keep every entry a literal object.
 */
export const customFieldWrites = [
  {
    entityType: 'organization',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/organizations',
    body: 'AdminOrganizationCreateBodySchema',
  },
  {
    entityType: 'organization',
    kind: 'update',
    method: 'PATCH',
    path: '/api/v1/admin/organizations/:id',
    body: 'adminPatchOrganizationRequestSchema',
  },
  {
    entityType: 'customer',
    kind: 'create',
    method: 'POST',
    path: '/api/v1/admin/organizations/:id/members',
    body: 'adminDirectMemberToRoleRequestSchema',
  },
  {
    entityType: 'customer',
    kind: 'update',
    method: 'PATCH',
    path: '/api/v1/admin/organizations/:id/members/:customerAccountId',
    body: 'adminPatchMemberProfileRequestSchema',
  },
  {
    entityType: 'customer',
    kind: 'create',
    exempt:
      'POST /api/v1/admin/organizations/:id/members/invite creates no account; the invited person creates it on acceptance, a buyer action.',
  },
  {
    entityType: 'organization',
    kind: 'buyer-input',
    surface: 'organization.register',
    method: 'POST',
    path: '/api/v1/organizations/register',
    body: 'registerOrganizationRequestSchema',
    at: 'organization.customFieldValues',
    test: 'backend/test/contract/organizations/register-custom-fields.contract.test.ts',
  },
  {
    entityType: 'customer',
    kind: 'buyer-input',
    surface: 'organization.register',
    method: 'POST',
    path: '/api/v1/organizations/register',
    body: 'registerOrganizationRequestSchema',
    at: 'firstUser.customFieldValues',
    test: 'backend/test/contract/organizations/register-custom-fields.contract.test.ts',
  },
  {
    entityType: 'organization',
    kind: 'buyer-input',
    surface: 'organization.account',
    method: 'PATCH',
    path: '/api/v1/organizations/mine/custom-fields',
    body: 'customerCustomFieldValuesRequestSchema',
    at: 'values',
    test: 'backend/test/contract/organizations/account-custom-fields.contract.test.ts',
  },
] satisfies CustomFieldWriteDeclaration[];

export const manifest = defineModuleManifest({
  id: 'organizations',
  name: 'Organizations',
  description:
    'B2B organization records, members, addresses, sales-rep assignment, moderation lifecycle, and per-org commercial scoping.',
  version: '1.1.0',
  // Rule 3 (tenancy root) — specs/065-manifest-aware-migrations/research.md §R9.
  // `organizations` is the single unit of tenancy (Principle XI) and must stay
  // installable first, so it declares no tenant-owned domain module. Five
  // cross-module foreign keys are therefore deliberately NOT declared here —
  // each is a late additive column, not an install-time necessity:
  //   → customer_accounts  (email_verification_tokens.customer_account_id)
  //                        would cycle: organizations → customer_accounts →
  //                        organizations
  //   → inventory          (organization_warehouses.warehouse_id)
  //                        cycles as soon as the sales_channels bridge edge is
  //                        also declared: organizations → inventory →
  //                        sales_channels → organizations
  //   → delivery_methods   (organization_delivery_methods.delivery_method_id)
  //   → payment_methods    (organization_payment_methods.payment_method_id)
  // The last two close no cycle on their own; they are dropped because a
  // tenancy root that cannot install before an optional module is
  // not a root. All four are recorded in
  // test/unit/db/acknowledged-fk-edges.ts, which asserts each is still real and
  // still an exception.
  // `dictionaries` since feature 072 (T138): registration validates the
  // Organization's country code against the dictionary. `RegistrationService`
  // has always taken the validator and neither root ever passed one, so the
  // check was dead and the edge undeclared.
  // `email` since feature 072 (T138): the invitation, verification and
  // new-registration mails. The in-app admin notification that accompanies the
  // last of them was declared in the same task and has moved to
  // `nonBindingDependencies` below (D-179.3). `admin_users` comes back with it:
  // the sales-rep endpoints resolve `adminUserReadPort`, and the edge was
  // satisfied transitively through `admin_notifications` until now. It closes no
  // cycle — `admin_users` depends on `admin_roles` and `auth`, neither of which
  // declares this module. `addresses` is deliberately absent for
  // the same reason the five FK edges above are — it declares this module, so
  // the edge is mutual and declaring it back closes the cycle; it is recorded
  // in `acknowledgedDependencies` below instead.
  // `transactional_emails` since T120: verification, invitation and
  // new-registration mail routes through that module's `templateEmailPort`.
  // `admin_roles` since T143a: the sales-rep visibility scope asks
  // `permissionService` whether the rep holds `organizations:rollup` before it
  // expands an assignment to its subtree. Declarable rather than acknowledged —
  // `admin_roles` depends on nothing, so the edge closes no cycle.
  dependencies: [
    // `_i18n` owns `adminI18nService`, through which global search's
    // Organization provider labels a status in the admin's language
    // (`specs/150-admin-global-search/`).
    '_i18n',
    'admin_roles',
    'admin_users',
    'custom_fields',
    'dictionaries',
    'email',
    'settings',
    'transactional_emails',
  ],
  // Feature 073, Amendment A1 — the five port edges this module genuinely has
  // and cannot declare above, moved here from `ACKNOWLEDGED_PORT_EDGES` in
  // `backend/scripts/check-port-dependencies.ts` so that one declaration feeds
  // both the CI check and the flip-time refusal. They are ignored by the
  // install and migration order, which is the only reason they were withheld.
  acknowledgedDependencies: [
    {
      moduleId: 'addresses',
      port: 'addressServicePort',
      reason:
        'Mutual by nature. `addresses` declares this module because every stored ' +
        'address is organization-scoped, and it must install after the tenancy root. ' +
        'This module resolves the published `AddressServicePort` because its customer ' +
        'routes expose address CRUD — it named the `addressService` class registration ' +
        'until issue #195, which is how the entity crossed the boundary behind a ' +
        'record-shaped type. Declaring the second direction closes the cycle and makes ' +
        'the tenancy root uninstallable first, which Rule 3 forbids — the same trade the ' +
        "manifest's five acknowledged FK edges record. It goes when the address routes " +
        'move to the module that owns the table.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerAuthPort',
      reason:
        'The same mutual pair, five names over. `customer_accounts` declares this ' +
        'module — every account belongs to one, and feature 051 made that the tenancy ' +
        "direction — while this module's public registration, login and password-reset " +
        'routes are served by those services. The manifest already ' +
        'records the mirror of this as an acknowledged FK edge ' +
        '(`email_verification_tokens.customer_account_id`). Feature 075 Phase C ' +
        'renamed two of the five: `customerAuthService` and `customerRoleService` hand ' +
        "back that module's entity, and this module resolves the record-returning " +
        '`customerAuthPort` / `customerRolePort` beside them instead.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'passwordResetService',
      reason: 'See the `customerAuthPort` edge above — same mutual pair.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerRolePort',
      reason: 'See the `customerAuthPort` edge above — same mutual pair.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerAccountReadPort',
      reason:
        'Feature 075 Phase C. Every route file and three services in this module read ' +
        "that module's `CustomerAccount` entity directly — the member panel, the " +
        'Org-Admin gate, `GET /me`, registration, invitation and the personal-organization ' +
        'provisioner. D-87 adds a fourth service: the moderation notifier resolved its ' +
        'recipient in raw SQL against that table, which named no specifier and so was ' +
        'invisible to the import predicate. Same mutual pair as `customerAuthPort` above, ' +
        'so the same trade.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerAccountMemberWritePort',
      reason:
        'Feature 075 Phase C, the write half of the edge above: this module created and ' +
        "mutated that module's entity in seven places. The writes moved to the owner and " +
        'the audit rows stayed here. Same mutual pair, same trade.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerAccountMemberCommandPort',
      reason:
        '`specs/176-command-hooks-outbox/` FR-002: a registration creates its first account ' +
        "as a child `customer_account.create` Command of this module's `organization.register`, " +
        'so the Organization and its administrator commit in one transaction; the Command and ' +
        "the table are that module's. Same mutual pair, same trade.",
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerAccountCommandPort',
      reason:
        '`specs/186-aggregate-ports/` US3 (issue #1822): the operator member panel — create, role, ' +
        'roll-up, profile, removal and the break-glass recovery — writes through the CustomerAccount ' +
        "aggregate port, so a server-side caller and an operator run that module's one Command per " +
        'operation. Same mutual pair, same trade.',
    },
    {
      moduleId: 'customer_accounts',
      port: 'customerAccountRoleCommandPort',
      reason:
        '`specs/170-organization-roles/` WP-02b: deleting a role its members hold moves ' +
        "each holder as a child `customer_account.change_role` Command of this module's " +
        '`organization_role.delete`, in one transaction (research R-22); the Command and ' +
        "the column are that module's. Same mutual pair, same trade.",
    },
    {
      moduleId: 'customer_accounts',
      port: 'membershipPort',
      reason:
        '`specs/191-membership-join-requests/` (#1831, #1832): the repair arm of ' +
        '`ensureForCustomerAccount` binds an account to its personal Organization through ' +
        "the membership Command, and approving a join request runs that Command as a child " +
        "of `organization.join_request.approve`; the Command and the column are that " +
        "module's. Same mutual pair, same trade.",
    },
    {
      moduleId: 'price_lists',
      port: 'priceListReadPort',
      reason:
        'Feature 075 Phase C. The applicable-price-lists panel ran ' +
        "`em.find(PriceList, { status: 'active' })` against that module's table and spelled " +
        "the status filter itself; it asks `price_lists` now. `price_lists` declares this " +
        'module (every price rule is organization-scoped), so declaring the second direction ' +
        'closes the cycle and makes the tenancy root uninstallable first, which Rule 3 ' +
        'forbids — the same trade the four FK edges above record. It goes when the panel ' +
        'moves to the module that owns the table.',
    },
  ],
  /**
   * D-44 — real to the container, binding on no operator.
   *
   * D-179.1 moves the `credit_limits` edge here. It described its own refusal
   * in prose before the spelling for it existed, and the spelling is what makes
   * the owner's control work.
   *
   * D-179.3 moves `admin_notifications` here for the same reason and with the
   * same kind. `catalog` reaches that owner too and takes `degrades-without`,
   * because its recorder decides absence in front of the gate; the kind belongs
   * to the **edge**, not to the owner, and the two consumers answer differently.
   */
  nonBindingDependencies: [
    {
      moduleId: 'newsletter',
      name: 'newsletterAccountSubscriptionPort',
      kind: 'degrades-without',
      whenAbsent: 'the e-mail to a removed member says nothing about the newsletter',
      reason:
        'Issue #3115. The worker that tells a removed member asks whether `newsletter` is present, then whether ' +
        'the account has a running subscription and where it ends. Not `dependencies`: this module is the ' +
        'non-deactivatable tenancy root, so the edge would make `newsletter.enabled` a dead switch.',
    },
    {
      moduleId: 'credentials',
      name: 'configurationTypeRegistry',
      kind: 'contributes-to',
      reason:
        'Feature 173. A push, from a contribution-only boot hook, of the GUS REGON credential type ' +
        'this module owns. The registry enumerates only types whose owner is present; nothing is read back. ' +
        'Not `dependencies`: this module is the non-deactivatable tenancy root, so the edge would make ' +
        '`credentials.enabled` a dead switch.',
    },
    {
      moduleId: 'credentials',
      name: 'credentialsService',
      kind: 'degrades-without',
      whenAbsent:
        'the registration company lookup cannot use GUS; Polish lookups use the Ministry of Finance VAT White List alone',
      reason:
        'Feature 173 (research R-12). The lookup asks whether `credentials` is present, then resolves ' +
        'the GUS credential through this port per lookup; an absent owner or an unresolvable credential ' +
        'is the documented "GUS not configured" path (owner decision OD-1). The `cms` translation precedent.',
    },
    {
      moduleId: 'webhooks',
      name: 'webhookEventRegistry',
      kind: 'contributes-to',
      reason:
        '`specs/192-organization-merge/` — a push, from a contribution-only boot hook, of ' +
        '`organization.merged.v1`, the first Organization event offered for outbound delivery. Nothing ' +
        'is read back: the registry leaves out every event type whose owner is not present, and ' +
        '`webhooks` bridges and delivers through its own gated subscription. Not `dependencies`: this ' +
        'module is non-deactivatable, so that would make `webhooks.enabled` a dead switch.',
    },
    {
      moduleId: 'admin_search',
      name: 'adminSearchProviderRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the Organization provider ' +
        'for the admin global search, built over its own organization read. Nothing is read ' +
        'back: the registry enumerates only providers whose module is effectively present, so ' +
        'an absent contributor costs the host nothing and an absent host holds a table nobody ' +
        'walks. Not `dependencies`: this module is non-deactivatable, so that would make ' +
        '`admin_search.enabled` a dead switch.',
    },
    {
      moduleId: 'admin_notifications',
      name: 'adminNotificationRecordPort',
      kind: 'refuses-without',
      whenAbsent:
        'nobody is told a new organisation has registered: the bell entry refuses, and that ' +
        'refusal stops the new-registration e-mails too — the registration itself still ' +
        'completes',
      reason:
        'D-179.3. The registration notifier writes one bell entry and then mails the ' +
        'recipient list, and its `catch` calls `rethrowIfModuleDisabled` first under D-88: a ' +
        'registration nobody was told about is not a degrade this module may choose on the ' +
        'owner’s behalf, so the refusal surfaces instead of being absorbed by the ' +
        'best-effort tolerance around it. That is what `refuses-without` spells, and ' +
        'declaring `degrades-without` here would reverse D-88 in a manifest field. It was ' +
        '`dependencies`, which bought no schema order — nothing this module owns references ' +
        'either `admin_notification` table — and only the flip-time refusal that made ' +
        '`admin_notifications.enabled` a control an operator could move with nothing ' +
        'happening.',
    },
    {
      moduleId: 'customer_notifications',
      name: 'customerNotificationRecordPort',
      kind: 'degrades-without',
      whenAbsent:
        'a registrant gets no entry about their join request\'s decision in the storefront notification centre; the e-mail still goes out',
      reason:
        '`specs/191-membership-join-requests/` R-17, FR-053 — the outbox handlers of the approve, reject ' +
        'and expire Commands write one centre entry for the registrant. They ask `effectiveState.isPresent` ' +
        'in front of the port and skip the entry without it; nothing in this module fails closed on it.',
    },
    {
      moduleId: 'credit_limits',
      name: 'creditLimitReadPort',
      kind: 'refuses-without',
      whenAbsent:
        'the ancestor-chain lookup for who holds a credit limit refuses — no screen reaches ' +
        "it, because its only caller is that module's own service",
      reason:
        'Feature 077, D-87. `creditOwner` walks an ancestor chain and has to know which of ' +
        "those organisations hold a credit limit. It selected from that module's table — a " +
        'statement naming no import specifier, so the boundary compiled and returned rows ' +
        'whatever state the owner was in. It asks `creditLimitReadPort` now, through a ' +
        '`lazyPort` call on a `di.providePort` name, with no fallback and no `catch`: an ' +
        'empty set would read as "nobody here holds a limit", which on a credit check is the ' +
        'difference between refusing an order and quoting unlimited credit. D-179.1 spells ' +
        'that `refuses-without`. It was `acknowledgedDependencies`, which described the same ' +
        'behaviour and carried a bind as well, and the bind is what made the owner\'s ' +
        'activation control answer 409 forever.',
    },
  ],
  // Feature 072/073 (Constitution XVII). The Organization is the single unit of
  // tenancy (Principle XI): every transacting customer has one, every
  // tenant-scoped entity carries its id, and the global-filter guard in
  // `src/tenancy/` resolves against this module's table. Principle XI states
  // outright that a design with a "no-organization" path is invalid, so there is
  // no coherent deployment with this switched off — it is not a smaller platform
  // but one with no tenant.
  //
  // The declaration is also forced from above: `customer_accounts` is itself
  // non-deactivatable and depends on this module, and dependencies fail closed.
  // Without it, switching `organizations` off would break a module the operator
  // was promised could not be broken.
  demo,
  // Issue #3915 — what an erasure pass of another module may ask, also while this one is off.
  erasurePorts: {
    grants: {
      organizationDetailsPort: { reads: ['findByIds'] },
      personalOrganizationCheckPort: { reads: ['isPersonalWithin'] },
    },
  },
  activation: {
    nonDeactivatable: true,
    reason:
      'The single unit of tenancy — every organization-scoped entity, membership and ' +
      'transacting customer resolves through it; switched off, the platform has no tenant.',
  },
  // D-166 — the code gating the three `/organizations/:id/sales-reps`
  // endpoints, which this module registers from its own `backend.ts`.
  //
  // It is the name this module's own route file proposed in feature 008: those
  // endpoints were gated `rfqs:handle` "for now, because that's the existing
  // admin permission slot for RFQ-adjacent work", with a comment saying a
  // dedicated `organizations:assign-sales-rep` should follow. It has to, and
  // for a reason sharper than tidiness — `rfqs:handle` is declared
  // `module: 'quote_requests'`, so an operator switching quote requests off
  // removes that code from `/admin-roles` while these endpoints, owned by a
  // module that cannot be switched off, keep answering. The screen would sit
  // there behind a permission nobody could be granted.
  //
  // `organizations:rollup` stays in the core `PERMISSION_CATALOGUE`: it is read
  // by `admin_roles`' capability check on behalf of three modules, and moving it
  // is a data migration on every admin role that holds it.
  //
  // D-173 — the two `customers:*` codes are the same finding, one route file
  // over. Every admin organization endpoint here is gated on `customers:manage`
  // (or on `customers:read` OR `customers:manage`), and both codes' core
  // `PERMISSION_CATALOGUE` rows name `customers`, which an operator can switch
  // off while this module cannot be. Declaring them here makes this module a
  // second *owner*, in the shape issue #213 gave `integrations:manage`, so the
  // presence filter keeps them grantable while these screens are on. The
  // labels are why they are shared rather than replaced by codes of this
  // module's own: *"Manage customer organizations"* and *"View customers"*
  // read as sentences about this module's screens, which is what the
  // paragraph above had to invent a new code for and these do not.
  permissions: [
    {
      code: 'organizations:assign-sales-rep',
      label: 'Assign sales representatives to organizations',
    },
    { code: 'customers:read', label: 'View customers' },
    { code: 'customers:manage', label: 'Manage customer organizations' },
    // Feature 170 (`specs/170-organization-roles/` `contracts/operator-api.md`
    // §1, owner ruling OR-7) — an Organization's roles on the operator's
    // *Roles* tab. Assigning a role to a member stays `customers:manage`
    // (FR-062). No palette action: the tab lives on `/organizations/:id`, a
    // detail screen no action can target.
    { code: 'organizations:read-roles', label: 'View organization roles' },
    {
      code: 'organizations:manage-roles',
      label: 'Manage organization roles',
      requires: ['organizations:read-roles'],
    },
    // `specs/177-tax-id-scope/` FR-017 — the installation's tax-ID scope. The
    // routes also refuse a scoped administrator holding it (D-260).
    {
      code: 'organizations:manage-tax-id-scope',
      label: 'Manage the tax-ID scope',
      requires: ['customers:read'],
    },
    // `specs/177-tax-id-scope/` FR-031 — the personal → company conversion,
    // an operator's action only (admin route, its screen and the detail button).
    {
      code: 'organizations:convert-to-company',
      label: 'Convert personal organizations to companies',
      requires: ['customers:read'],
    },
    // Issue #1040 — correcting a live company's tax ID (admin route, its screen
    // and the detail button); an operator's action only.
    {
      code: 'organizations:change-tax-id',
      label: "Change a company organization's tax ID",
      requires: ['customers:read'],
    },
    // `specs/192-organization-merge/` FR-050 — irreversible, so its own grant
    // (not `customers:manage`), and not in the predefined sales-representative
    // role. The reach rule still applies to both Organizations.
    {
      code: 'organizations:merge',
      label: 'Merge duplicate organizations',
      requires: ['customers:read'],
    },
    // `specs/191-membership-join-requests/` (`contracts/admin-api.md` §1) — the
    // operator's queue of requests to join a company: reading it shows the
    // registrant's name, e-mail and note, so it is its own grant; deciding moves
    // an account into an Organization.
    {
      code: 'organizations:read-join-requests',
      label: 'View organization join requests',
      requires: ['customers:read'],
    },
    {
      code: 'organizations:decide-join-requests',
      label: 'Approve and reject organization join requests',
      requires: ['organizations:read-join-requests'],
    },
  ],
  settings,
  /**
   * The module's landing surface in the command palette (Principle XVI) — its
   * first action, declared by feature 091's Phase 4 batch 14.
   *
   * `AppShell.tsx` carried a hand-written *Navigate* row for `/organizations`
   * until that batch. A hand-written palette row is a copy the server was never
   * asked about, so it went on advertising the screen whatever the effective
   * enabled-set said; a manifest action is the one surface that set filters.
   * The destination and the keywords are the row's, and the label and
   * description are the two strings it rendered
   * (`appShell.nav.organizations`, `appShell.palette.sub.customerAccounts`),
   * moved into this module's own bundle.
   *
   * **Both codes, as the row carried them** (issue #3603). Either code alone
   * opens `/organizations` — the gate is
   * `requireAdminAny(['customers:read', 'customers:manage'])`, which is the
   * sufficiency `check:action-route-permissions` reads — and since issue #3451
   * an action may list several codes, any one of which offers it. A role
   * holding only `customers:manage` finds the entry, as it finds the sidebar's.
   */
  actions: [
    {
      id: 'open-organizations',
      labelKey: 'actions.openOrganizations.label',
      descriptionKey: 'actions.openOrganizations.description',
      icon: 'Building2',
      targetRoute: '/organizations',
      requiredPermission: ['customers:read', 'customers:manage'],
      keywords: ['org', 'orgs', 'customer', 'organization'],
      keywordsKey: 'actions.openOrganizations.keywords',
      weight: 220,
    },
    // `specs/188-policy-points/` FR-042 (Principle XVI) — the moderation queue:
    // the list filtered to pending, which says why each Organization waits,
    // under the code the list enforces.
    {
      id: 'open-moderation-queue',
      labelKey: 'actions.openModerationQueue.label',
      descriptionKey: 'actions.openModerationQueue.description',
      icon: 'Building2',
      targetRoute: '/organizations/moderation',
      // Issue #3603 — the list's own pair, as `open-organizations`.
      requiredPermission: ['customers:read', 'customers:manage'],
      keywords: ['moderation', 'pending', 'verification', 'approve', 'queue'],
      keywordsKey: 'actions.openModerationQueue.keywords',
      weight: 215,
    },
    // `specs/191-membership-join-requests/` (`contracts/admin-api.md` §3,
    // Principle XVI) — the operator's join-request queue, under the code its
    // route and its list enforce.
    {
      id: 'open-organization-join-requests',
      labelKey: 'actions.openOrganizationJoinRequests.label',
      descriptionKey: 'actions.openOrganizationJoinRequests.description',
      icon: 'UserPlus',
      targetRoute: '/organizations/join-requests',
      // The screen opens on the queue's own list, not on the roster the
      // `/organizations` prefix would suggest (issue #1088).
      entryApiRoute: '/api/v1/admin/organization-join-requests',
      requiredPermission: 'organizations:read-join-requests',
      keywords: ['join', 'request', 'membership', 'registration', 'company', 'tax'],
      keywordsKey: 'actions.openOrganizationJoinRequests.keywords',
      weight: 170,
    },
    // Feature 154 — the deep link to *New organization*, gated on the code its
    // route and its write enforce.
    {
      id: 'new-organization',
      labelKey: 'actions.newOrganization.label',
      descriptionKey: 'actions.newOrganization.description',
      icon: 'Building2',
      targetRoute: '/organizations/new',
      requiredPermission: 'customers:manage',
      keywords: ['organization', 'new', 'create'],
      keywordsKey: 'actions.newOrganization.keywords',
      weight: 210,
    },
    // `specs/177-tax-id-scope/` (`contracts/admin-surfaces.md` §2, Principle XVI) —
    // the Tax-ID scope screen, gated on the code its route and its API enforce.
    {
      id: 'open-tax-id-scope',
      labelKey: 'actions.openTaxIdScope.label',
      descriptionKey: 'actions.openTaxIdScope.description',
      icon: 'Settings',
      targetRoute: '/organizations/tax-id-scope',
      requiredPermission: 'organizations:manage-tax-id-scope',
      keywords: ['tax', 'nip', 'vat', 'scope', 'unique', 'branch'],
      keywordsKey: 'actions.openTaxIdScope.keywords',
      weight: 190,
    },
    // `specs/177-tax-id-scope/` (`contracts/admin-surfaces.md` §2) — the
    // personal → company conversion screen, gated on the code its route and API enforce.
    {
      id: 'convert-personal-organization',
      labelKey: 'actions.convertPersonalOrganization.label',
      descriptionKey: 'actions.convertPersonalOrganization.description',
      icon: 'Building2',
      targetRoute: '/organizations/convert-to-company',
      requiredPermission: 'organizations:convert-to-company',
      keywords: ['convert', 'personal', 'company', 'b2c', 'b2b'],
      keywordsKey: 'actions.convertPersonalOrganization.keywords',
      weight: 185,
    },
    // Issue #1040 (Principle XVI) — the tax-ID correction screen, gated on the
    // code its route and API enforce.
    {
      id: 'change-organization-tax-id',
      labelKey: 'actions.changeOrganizationTaxId.label',
      descriptionKey: 'actions.changeOrganizationTaxId.description',
      icon: 'Edit',
      targetRoute: '/organizations/change-tax-id',
      requiredPermission: 'organizations:change-tax-id',
      keywords: ['tax', 'nip', 'vat', 'change', 'correct', 'fix', 'company'],
      keywordsKey: 'actions.changeOrganizationTaxId.keywords',
      weight: 180,
    },
    // `specs/192-organization-merge/` FR-082 (Principle XVI) — the merge flow's
    // screen and the merges list, both under `organizations:merge`. Each names
    // the list route as its entry API: the flow's screen reads organizations
    // through the picker, whose route is `customers:read`, and gates every
    // merge call on `organizations:merge`.
    {
      id: 'merge-organizations',
      labelKey: 'actions.mergeOrganizations.label',
      descriptionKey: 'actions.mergeOrganizations.description',
      icon: 'Building2',
      targetRoute: '/organizations/merge',
      entryApiRoute: '/api/v1/admin/organization-merges',
      requiredPermission: 'organizations:merge',
      keywords: ['merge', 'duplicate', 'organization', 'combine'],
      keywordsKey: 'actions.mergeOrganizations.keywords',
      weight: 175,
    },
    {
      id: 'open-record-merges',
      labelKey: 'actions.openRecordMerges.label',
      descriptionKey: 'actions.openRecordMerges.description',
      icon: 'Building2',
      targetRoute: '/organizations/merges',
      entryApiRoute: '/api/v1/admin/organization-merges',
      requiredPermission: 'organizations:merge',
      keywords: ['merge', 'merges', 'attention', 'resume', 'duplicate'],
      keywordsKey: 'actions.openRecordMerges.keywords',
      weight: 170,
    },
    // Feature 173 (`contracts/admin-surfaces.md` §5, Principle XVI) — the three
    // registration-lookup settings. The generic Settings screen has no
    // per-group address (the cms / google_tag_manager precedent), so the action
    // opens `/settings`, under the code that screen enforces.
    {
      id: 'open-registration-registry-lookup-settings',
      labelKey: 'actions.openRegistrationRegistryLookupSettings.label',
      descriptionKey: 'actions.openRegistrationRegistryLookupSettings.description',
      icon: 'Settings',
      targetRoute: '/settings',
      requiredPermission: 'settings:read',
      keywords: ['registration', 'registry', 'lookup', 'vat', 'vies', 'company', 'tax'],
      keywordsKey: 'actions.openRegistrationRegistryLookupSettings.keywords',
      weight: 200,
    },
  ],
  // Feature 047 — admin-editable transactional emails owned by this module.
  transactionalEmails: [
    {
      code: 'email_verification',
      name: 'Email verification',
      group: 'organizations',
      variables: [
        { key: 'organizationName', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'verifyUrl', label: 'Verification link', sampleValue: 'https://shop.example/verify?token=…' },
      ],
    },
    // Issue #3174 — a private customer's address, after registration, on *Send again* and after a change.
    {
      code: 'customer_email_verification',
      name: 'Email verification (customer)',
      group: 'organizations',
      variables: [{ key: 'verifyUrl', label: 'Verification link', sampleValue: 'https://shop.example/verify?token=…' }],
    },
    {
      code: 'organization_invitation',
      name: 'Organization invitation',
      group: 'organizations',
      variables: [
        { key: 'organizationName', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'inviterName', label: 'Inviter name', sampleValue: 'Anna Nowak' },
        { key: 'roleLabel', label: 'Role', sampleValue: 'Member' },
        { key: 'acceptUrl', label: 'Accept link', sampleValue: 'https://shop.example/invitations/…/accept' },
        { key: 'expiresOn', label: 'Expiry date', sampleValue: 'July 15, 2026' },
      ],
    },
    // Issue #1371 — the self-service reset (`POST /api/v1/auth/password-reset/request`)
    // minted a token and mailed nothing. `customers` owns the operator-started
    // twin, `customer_password_reset_by_admin`.
    {
      code: 'customer_password_reset',
      name: 'Password reset (customer)',
      group: 'organizations',
      variables: [
        {
          key: 'resetUrl',
          label: 'Set-password link',
          sampleValue: 'https://shop.example/password-reset/confirm?token=…',
        },
      ],
    },
    {
      code: 'new_org_registration',
      name: 'New organization registration (admin)',
      group: 'organizations',
      variables: [
        { key: 'organizationName', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'taxId', label: 'Tax ID', sampleValue: 'PL1234567890' },
        {
          key: 'statusLabel',
          label: 'Status',
          sampleValue: 'Awaiting verification',
          sampleValueKey: 'emails.newOrgRegistration.sample.statusLabel',
        },
        {
          key: 'adminUrl',
          label: 'Link to the organization in the admin panel (empty when ADMIN_BASE_URL is not set)',
          sampleValue: 'https://admin.example.com/organizations/…',
        },
        { key: 'linkPath', label: 'Path of the organization in the admin panel', sampleValue: '/organizations/…' },
      ],
    },
    // The two moderation outcomes a buyer is told about. Both reached the
    // transport as hard-coded Polish prose with no code and no language until
    // the seam-B carve-out in `specs/093-backend-delivered-prose/`; declaring
    // them here is what gives them a language at all, and an operator a place
    // to edit them.
    {
      code: 'organization_approved',
      name: 'Organization verified (customer)',
      group: 'organizations',
      variables: [
        { key: 'organizationName', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
      ],
    },
    {
      code: 'organization_rejected',
      name: 'Organization registration rejected (customer)',
      group: 'organizations',
      variables: [
        { key: 'organizationName', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'reason', label: 'Rejection reason', sampleValue: 'Tax ID could not be verified.' },
      ],
    },
    // `specs/191-membership-join-requests/` `contracts/join-requests.md` §4 — the
    // registrant on the join path confirms their address; the route sends it
    // after the registration commits, because it carries the raw token.
    {
      code: 'organization_join_request_email_confirmation',
      name: 'Join request — confirm your email (customer)',
      group: 'organizations',
      variables: [
        { key: 'requestedName', label: 'Company name as typed', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'taxId', label: 'Tax ID', sampleValue: 'PL5260001246' },
        { key: 'confirmUrl', label: 'Confirmation link', sampleValue: 'https://shop.example/verify?token=…' },
      ],
    },
    // The notices of `contracts/join-requests.md` §4, sent from the outbox rows.
    {
      code: 'organization_join_request_received',
      name: 'Join request received (company administrators)',
      group: 'organizations',
      variables: [
        { key: 'requestedName', label: 'Company name as typed', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'taxId', label: 'Tax ID', sampleValue: 'PL5260001246' },
        { key: 'registrantName', label: 'Registrant name', sampleValue: 'Jan Kowalski' },
        { key: 'registrantEmail', label: 'Registrant e-mail', sampleValue: 'jan@example.com' },
        { key: 'reviewUrl', label: 'Review link', sampleValue: 'https://shop.example/organization/members' },
        { key: 'expiresOn', label: 'Expiry date', sampleValue: 'December 15, 2026' },
      ],
    },
    {
      code: 'organization_join_request_approved',
      name: 'Join request approved (customer)',
      group: 'organizations',
      variables: [
        { key: 'organizationName', label: 'Organization joined', sampleValue: 'Acme North Branch' },
        { key: 'companyName', label: 'Company it is part of (branch only)', sampleValue: 'Acme Sp. z o.o.' },
      ],
    },
    {
      code: 'organization_join_request_rejected',
      name: 'Join request rejected (customer)',
      group: 'organizations',
      variables: [
        { key: 'requestedName', label: 'Company name as typed', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'reason', label: 'Rejection reason', sampleValue: 'We could not confirm you work here.' },
      ],
    },
    {
      code: 'organization_join_request_expired',
      name: 'Join request expired (customer)',
      group: 'organizations',
      variables: [
        { key: 'requestedName', label: 'Company name as typed', sampleValue: 'Acme Sp. z o.o.' },
      ],
    },
    // Issue #3115 — to the person an administrator or an operator removed from the company.
    {
      code: 'organization_member_removed',
      name: 'Member removed (customer)',
      group: 'organizations',
      offAfterUpgrade: true,
      variables: [
        { key: 'organizationName', label: 'Organization name', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'accountClosed', label: 'Set when the customer account was closed too', sampleValue: 'true' },
        { key: 'newsletterEmail', label: 'Address of a newsletter subscription that goes on', sampleValue: 'anna@example.com' },
        { key: 'unsubscribeUrl', label: 'Newsletter unsubscribe link', sampleValue: 'https://shop.example/newsletter/unsubscribe?token=…' },
      ],
    },
    // The registration reply is the same for every tax ID; a tax ID that
    // already has a business account the registrant cannot ask to join is
    // told by this e-mail, and nothing is written.
    {
      code: 'organization_registration_tax_id_registered',
      name: 'Registration — business already has an account (customer)',
      group: 'organizations',
      variables: [
        { key: 'requestedName', label: 'Company name as typed', sampleValue: 'Acme Sp. z o.o.' },
        { key: 'taxId', label: 'Tax ID', sampleValue: 'PL5260001246' },
      ],
    },
  ],
  /**
   * What a member's organization role may do with the Organization itself.
   * The buyer vocabulary, granted by an Organization's administrator on the
   * storefront, never an operator code.
   *
   * - `organizations.edit_custom_fields` gates the buyer's edit of the
   *   Organization's custom fields open on `organization.account`
   *   (`PATCH /api/v1/organizations/mine/custom-fields`,
   *   `routes.custom-fields.ts`). Reading them stays open to every member. Not
   *   a member default: the administrators hold it.
   */
  organizationPermissions: [
    {
      code: 'organizations.edit_custom_fields',
      label: "Edit the organization's additional fields",
      description: 'Change the values of the additional company fields the store lets buyers edit on their account.',
      memberDefault: false,
    },
  ],
  /**
   * This module's first i18n bundle — D-129's remaining sweep, MR 7.
   *
   * It exists because a **declaring** module that contributes no bundle file is
   * `check:error-translations` exit 2 for the whole tree rather than a finding
   * (`specs/090-module-owned-error-codes/contracts/error-translation-population.md`
   * §2.1, §2.3; `d129-sweep.md` §3.4). The bundle lives at the **package
   * root**, not under `dist`: `manifest-locations.ts` resolves a packaged
   * module's `manifestPath` to its `package.json`, so `dirname` is the package
   * directory. The file is a **flat** `{"a.b.c": "text"}` map, because a nested
   * object fails `TranslationBundleEntriesSchema` and the boot reconciler logs
   * and skips it — silently.
   */
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  /**
   * The eight codes whose noun is an organization — D-129's remaining sweep,
   * **Tier C** (`specs/090-module-owned-error-codes/d129-sweep.md` §5.2,
   * Appendix A; MR 7, the largest batch in the sweep).
   *
   * They were declared by `_i18n` until this merge request, not because anybody
   * judged them the platform's but because the deleted prefix chain had no rule
   * for them and its last line was `return 'core'`. **D-121 T1 puts all eight
   * here**: the noun in each is this module's `organizations` row, its
   * invitation, its administrator or its tree.
   *
   * **Two of the eight are raised by a module that does not own them**, which is
   * the shape D-95.2 already ruled for `INVOICE_NOT_READY` and D-186 §1 re-took
   * for `CUSTOMER_*`: the owner of a noun is not required to be the module that
   * throws about it. `ORG_OWNER_DEPLETION` is raised three times in `customers`
   * — deleting, blocking and unassigning the last organization administrator —
   * and the invariant it protects is this module's, not that module's: an
   * organization is the unit of tenancy and may not be left with nobody able to
   * manage it. `ORGANIZATION_SUSPENDED` is raised once in `orders`, at
   * placement, and is a statement about the organization's `status` column,
   * which this module owns and moderates. Homing either with its thrower would
   * split the sentence from the rule it describes and put it in a bundle that
   * says nothing else about organizations.
   *
   * **Two are always tokened, and their token sets were measured rather than
   * read off the bundle** (runbook §5): the arguments of every `HttpError` call
   * naming them were extracted by balancing the call's own parentheses,
   * resolving `ERROR_CODES.<CODE>` and the bare literal alike, and `details`
   * read as the **positional fourth argument** it is — the correction MR 6
   * recorded, because looking for a named `details:` property reports `(none)`
   * for a raise that plainly carries a token. `ORGANIZATION_HAS_CHILDREN` has
   * one raise and it passes `has_children`; `ORGANIZATION_TREE_INVALID` has
   * three and they pass `cycle`, `max_depth_exceeded` and `path_unreadable` —
   * the last added later, for a move involving an organization whose stored
   * path the tree service cannot read, and the only one answered 409. The other six carry no
   * `details` at all, at any raise site, which is why they declare no tokens.
   *
   * **So all four sentences these two codes had were unreachable, and this
   * change is the first time either renders anything.**
   * `localizeErrorEnvelope` composes `` `${target.key}.${token}` `` whenever
   * `details.code` is present and has **no** fall-back to the base key
   * (`packages/platform/src/http/error-envelope.ts`), so `_i18n`'s two prose
   * pairs were read by nobody. The three sub-keys are written here for the
   * first time and are the ones an operator meets.
   *
   * **The base pairs move anyway, and D-190 is why.** They are unreachable for
   * the operator and load-bearing for the instrument at the same time:
   * `findUntranslatedErrorCodes` asks its question at
   * `read(target.moduleId, language)[target.key]` and at **no other key**, so a
   * bundle without them reports both codes as untranslated and exits 1 — MR 6
   * measured exactly that when it tried. `UNTRANSLATED_ERROR_CODES` would be a
   * false entry for a code with five written sentences, and widening P1 to
   * accept "every declared token answered" is a tree-wide instrument changed by
   * the merge request that benefits from it, which D-190 refuses in terms. So
   * the base sentence is carried, and the sub-key beside it is the one to edit
   * when the wording changes.
   *
   * **The other six arrive with prose.** Five carried a placeholder in `_i18n`'s
   * bundle — `"Organization Suspended."` / `"Błąd: organization suspended."`
   * and four like it — which D-186 §2 deletes rather than carries,
   * because in this module's own bundle it would read as this module's answer
   * and every instrument would then count the code as translated.
   * `d129-sweep.md` §5.4 keeps writing the prose available and is not a
   * re-opening of that ruling; every one of the six has a live raise site whose
   * English states the refusal and a reader who meets it — an organization
   * administrator inviting a member, a buyer whose organization was suspended,
   * a company registering with a tax ID somebody already used, an operator on
   * `/customers` removing the last administrator. The sixth,
   * `ORG_OWNER_DEPLETION`, had no sentence at all and sat on
   * `UNTRANSLATED_ERROR_CODES`; writing it is what makes that ledger **shrink**
   * for the first time in the sweep.
   *
   * `ORGANIZATION_TREE_INVALID.max_depth_exceeded` needed one repair before its
   * sentence could be written: the raise interpolates the depth bound into its
   * English message and passed only the token, so a translated sentence with no
   * placeholder would have rendered cleanly and lost the number — the shape
   * !1181 measured at 85 codes tree-wide. The raise now carries
   * `{ code: 'max_depth_exceeded', maxDepth: MAX_TREE_DEPTH_SEGMENTS }` and both
   * sentences name it as `{maxDepth}`. The member is `maxDepth` and not `code`
   * deliberately: `details.code` is the refusal **token**, and a second value
   * written there would re-key the lookup rather than fill the sentence.
   * `test/unit/organizations/error-code-sentences.test.ts` renders a real
   * refusal against these keys, which is the three-way agreement issue #168
   * found nothing was checking and which `check:error-translations` cannot see.
   */
  errorCodes: [
    { code: 'CANNOT_REVOKE_LAST_ADMIN_INVITE' },
    { code: 'EMAIL_ALREADY_IN_ORGANIZATION' },
    { code: 'EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION' },
    { code: 'ORGANIZATION_HAS_CHILDREN', tokens: ['has_children'] },
    { code: 'ORGANIZATION_SUSPENDED' },
    { code: 'ORGANIZATION_TAX_ID_EXISTS' },
    // Issue #3292 — a new Polish tax id whose last digit does not match.
    { code: 'ORGANIZATION_TAX_ID_INVALID' },
    // `specs/191-membership-join-requests/` (`contracts/join-requests.md` §3).
    { code: 'ORGANIZATION_JOIN_REQUEST_LIMIT' },
    { code: 'ORGANIZATION_JOIN_REQUEST_OPEN' },
    { code: 'ORGANIZATION_JOIN_REQUEST_DECIDED' },
    // Every raise carries one of the four tokens.
    {
      code: 'ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE',
      tokens: ['target_not_active', 'placement_not_active', 'account_unavailable', 'account_moved'],
    },
    // Research R-10 — the company changed between the registration's pre-check and its write.
    { code: 'REGISTRATION_CONFLICT_CHANGED' },
    // `specs/177-tax-id-scope/` FR-015 — `{sharedTaxIdCount}` is always filled.
    { code: 'ORGANIZATION_TAX_ID_SCOPE_DUPLICATES', tokens: ['shared_tax_ids'] },
    // `specs/177-tax-id-scope/` FR-033 — every raise carries one of the three tokens.
    // `specs/177-tax-id-scope/` review finding 2 — a lost lock, retryable.
    { code: 'ORGANIZATION_WRITE_CONTENDED' },
    {
      code: 'ORGANIZATION_CONVERSION_REFUSED',
      // Issue #1966 — `no_active_administrator`: the member is blocked or removed.
      tokens: ['not_personal', 'deleted', 'owner_not_administrator', 'no_active_administrator'],
    },
    // Issue #1040 — every raise carries one of the two tokens.
    { code: 'ORGANIZATION_TAX_ID_CHANGE_REFUSED', tokens: ['not_company', 'deleted'] },
    {
      code: 'ORGANIZATION_TREE_INVALID',
      tokens: ['cycle', 'max_depth_exceeded', 'path_unreadable', 'tax_id_shared_across_trees'],
    },
    { code: 'ORG_OWNER_DEPLETION' },
    // Issue #629 (#86) — every raise carries one of the tokens; issue #1407
    // added `assign_member` (another customer moved into a personal one).
    { code: 'ORGANIZATION_PERSONAL', tokens: ['add_member', 'assign_member', 'invite', 'sales_rep'] },
    // Issue #629 (#86) — `{currentStatusLabel}` and `{requiredStatusLabel}` are always filled.
    { code: 'ORGANIZATION_STATUS_INVALID' },
    // Feature 170 (`contracts/organization-permission-port.md` §3). The first is
    // raised by this module's permission port on behalf of every module that
    // gates a buyer action on an organization permission: the rule — what a
    // role allows — is this module's, whichever module's action it refuses, the
    // shape `ORG_OWNER_DEPLETION` set above. Its sentence names
    // `{permissionLabel}`, which the raise always fills.
    { code: 'ORGANIZATION_PERMISSION_REQUIRED' },
    { code: 'ORGANIZATION_ROLE_NAME_TAKEN' },
    { code: 'ORGANIZATION_ROLE_STALE' },
    { code: 'ORGANIZATION_ROLE_LIMIT_REACHED' },
    { code: 'ORGANIZATION_ROLE_PROTECTED' },
    { code: 'ORGANIZATION_ROLE_REPLACEMENT_REQUIRED' },
    { code: 'ORGANIZATION_PERMISSION_UNKNOWN' },
    // `specs/192-organization-merge/` data-model §6 — the host's own merge refusals.
    { code: 'ORGANIZATION_MERGE_PERSONAL' },
    { code: 'ORGANIZATION_MERGE_TREE_INVALID', tokens: ['ancestor', 'different_trees'] },
    { code: 'ORGANIZATION_MERGED' },
  ],
  /**
   * The Organization writes an instance may take part in through a command
   * hook (`specs/176-command-hooks-outbox/` FR-024,
   * `contracts/organization-hookable-actions.md`): the operator's create, the
   * storefront self-registration, the operator's edit, the custom-field
   * write, and — since issue #1057 — the personal → company conversion and the
   * tax-ID correction. The refs are published in `@endora-commerce/contracts`, so this list
   * and every hook author name one constant, and each Command's tests hold it
   * to its ref with `expectHookableCommand`.
   *
   * None of the six is reversible, and each `run` is the complete write whose
   * one audit entry a hook's noted changes merge into. The hierarchy moves are
   * not declared: a declaration is a public contract, so each is added when
   * something needs it.
   */
  hookableActions: [
    ORGANIZATION_HOOKABLE_ACTIONS.create,
    ORGANIZATION_HOOKABLE_ACTIONS.register,
    ORGANIZATION_HOOKABLE_ACTIONS.adminPatch,
    ORGANIZATION_HOOKABLE_ACTIONS.setCustomFieldValues,
    ORGANIZATION_HOOKABLE_ACTIONS.convertToCompany,
    ORGANIZATION_HOOKABLE_ACTIONS.changeTaxId,
    // `specs/192-organization-merge/` FR-061 — a deployment may veto a merge.
    ORGANIZATION_HOOKABLE_ACTIONS.mergeStart,
    // `specs/191-membership-join-requests/` `contracts/join-requests.md` §1.
    ORGANIZATION_HOOKABLE_ACTIONS.joinRequestCreate,
    ORGANIZATION_HOOKABLE_ACTIONS.joinRequestSubmit,
    ORGANIZATION_HOOKABLE_ACTIONS.joinRequestApprove,
    ORGANIZATION_HOOKABLE_ACTIONS.joinRequestReject,
    ORGANIZATION_HOOKABLE_ACTIONS.joinRequestWithdraw,
    ORGANIZATION_HOOKABLE_ACTIONS.joinRequestExpire,
  ].map(toHookableActionDeclaration),
  /**
   * `specs/193-admin-form-extensions/` D-300.10 (issue #2027) — the storefront
   * self-registration runs anonymously, under a `system` actor nothing can
   * tell apart from a worker, so its Command says it is a buyer's own write
   * (`buyerSelfService`, the grant `ctx.buyerSelfServiceGrant` returns for an
   * action listed here, `specs/189-command-middleware/` D-296.14) and the
   * field-rule check skips it and the account it creates (D-300.3). The bus
   * refuses the claim on an action no manifest lists here.
   */
  // `specs/191-membership-join-requests/` research R-10 — the join path of the
  // same storefront registration: `organization.join_request.create` from the
  // registration origin creates the account and its personal Organization as
  // children, and sets the flag only there.
  buyerSelfServiceActions: ['organization.register', 'organization.join_request.create'],
  // `specs/189-command-middleware/` D-296.15 (issue #2207) — the invitation
  // acceptance creates the invitee's account through
  // `customerAccountCommandPort.create`, a buyer's own write of
  // `customer_accounts`. The claim is the caller grant
  // `ctx.buyerSelfServiceCallGrant` returns for the action listed here; the
  // owner is reached through the `acknowledgedDependencies` edge on that port.
  buyerSelfServiceCalls: ['customer_account.create'],
  // `specs/193-admin-form-extensions/` field-rules.md §2 (issue #2030) — the
  // Commands that write the organization set and are never hookable (D-300.27).
  ruleCheckActions: ['organization.merge.finalize', 'organization.personal.provision', 'organization.update'],
  // `specs/189-command-middleware/` D-296.13 (issue #2189) — the erasure no
  // field set carries: a join request's free texts, erased with the person who
  // typed them (`specs/191-membership-join-requests/` R-19), run as the root
  // Command of the `customer_account.anonymized.v1` subscriber.
  erasureActions: ['organization.join_request.erase_texts'],
  /**
   * The module's two policy points, both bound in `backend/index.ts` with
   * `ctx.policyPoint`:
   *
   * - `specs/188-policy-points/` WP-B (FR-030) — the organization moderation
   *   policy, `commutative`: the moderation setting is the default rule, a
   *   deployment (or a package it grants) contributes rules beside it, any hold
   *   wins and nothing rejects.
   * - `specs/191-membership-join-requests/` research R-9
   *   (`contracts/registration-conflict-policy.md`) — what a registration on a
   *   tax ID that already exists does, `chain`: the setting
   *   `organizations.registration.conflict_policy` is the default, a deployment
   *   refines it.
   */
  policyPoints: [
    toPolicyPointDeclaration(ORGANIZATION_POLICY_POINTS.moderation),
    toPolicyPointDeclaration(REGISTRATION_CONFLICT_POLICY_POINT),
  ],
  /**
   * `specs/193-admin-form-extensions/` WP-E1 (FR-001, FR-080) — the first
   * adopter. The organization field set, whose writers the backend registers
   * with `ctx.fieldSets`, and the two forms this module's screens render
   * through the admin kit's declared form: *New organization* and the fields
   * the Organization page's one Save writes. A module may add a slot field to
   * either at an anchor, and a deployment may override what each field's
   * `accepts` invites (`ORGANIZATION_FIELD_SET`).
   */
  fieldSets: [ORGANIZATION_FIELD_SET],
  adminForms: [ORGANIZATION_FORMS.create, ORGANIZATION_FORMS.edit],
  /**
   * `specs/192-organization-merge/` — this module hosts the `organization`
   * record type (`contracts/merge-mechanism.md` §1), and declares what its own
   * rows referencing an Organization do in a merge (`participant-dispositions.md`
   * §A). The host's structure step moves the first group itself; the
   * allow-lists stay the survivor's (the loser's rows stay on the archived
   * loser), and the tax-ID validations stay where they were recorded — the
   * latest travels with a tax ID the survivor takes (FR-033).
   */
  merge: {
    hosts: [{ type: 'organization' }],
    participates: [
      {
        host: 'organization',
        key: 'host-structure',
        // FR-047: a reference is also set in SQL, each site asking the freeze first.
        freeze: 'guarded',
        phase: 'structure',
        references: [
          { entity: 'OrganizationRole', property: 'organizationId', disposition: 'union' },
          { entity: 'OrganizationInvitation', property: 'organizationId', disposition: 're_point' },
          { entity: 'OrganizationSalesRepAssignment', property: 'organizationId', disposition: 'union' },
          // `specs/191-membership-join-requests/` (architect verdict A2): an open
          // join request follows the survivor, re-routed against the merged
          // company; a decided one stays the record of the loser it was
          // addressed to (the structure step moves the open ones only).
          { entity: 'OrganizationJoinRequest', property: 'organizationId', disposition: 're_point' },
          // Issue #2314: the loser's children, each moved under the survivor by
          // the structure step's tree move. Declared so the freeze holds a
          // re-parent of a child off the frozen loser (`organization.move`,
          // research-2294 §0); under this key the structure step stays its one
          // writer — no participant step and no finalize sweep reads it.
          { entity: 'Organization', property: 'parentId', disposition: 're_point' },
        ],
      },
      {
        host: 'organization',
        key: 'kept-on-loser',
        references: [
          { entity: 'OrganizationPaymentMethodLink', property: 'organizationId', disposition: 'survivor_wins' },
          { entity: 'OrganizationDeliveryMethodLink', property: 'organizationId', disposition: 'survivor_wins' },
          { entity: 'OrganizationWarehouseLink', property: 'organizationId', disposition: 'survivor_wins' },
          { entity: 'OrganizationTaxIdValidation', property: 'organizationId', disposition: 'kept' },
          // `specs/188-policy-points/` — why the loser was approved or held stays its own history.
          { entity: 'OrganizationModerationEvaluation', property: 'organizationId', disposition: 'kept' },
          // Issue #1031 — the loser's past values stay its own history; what the survivor took
          // over is a row of the survivor, which the finalize writes.
          { entity: 'OrganizationValueChange', property: 'organizationId', disposition: 'kept' },
          // The archived loser's own pointer to its survivor (FR-051).
          { entity: 'Organization', property: 'mergedIntoOrganizationId', disposition: 'kept' },
          // `specs/191-membership-join-requests/` — an approval keeps where it placed the person.
          { entity: 'OrganizationJoinRequest', property: 'placementOrganizationId', disposition: 'kept' },
        ],
      },
    ],
  },
});
