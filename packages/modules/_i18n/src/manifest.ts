import type { EntityManager } from '@mikro-orm/postgresql';
import {
  defineModuleErrorCodes,
  defineModuleManifest,
  type ModuleCliCommand,
  type ModuleLifecycleParticipant,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * The error codes this module raises itself — spec 206 (D-182 branding, so a
 * typo at a raise site is a compile error). Declared in `errorCodes` below as
 * well, which is what routes their sentences to this module's bundle — the
 * platform block (both are annotated T3 in the reference ledgers).
 *
 *   - `I18N_OVERRIDES_NOT_OFFERED` — a core module or an installed package
 *     declares `i18n.overridesDir`; raised where the resolved manifest set is
 *     assembled (`resolveManifestEntries`).
 *   - `TRANSLATION_LANGUAGE_DISABLED` — a well-formed language that is not an
 *     enabled translation language (422).
 *   - `TRANSLATION_OVERRIDE_INVALID` — an override the validator refuses (422,
 *     `details.findings`); WP-3's editor writes.
 *   - `STOREFRONT_CATALOGUE_UNAVAILABLE` — a refresh of the storefront key
 *     catalogue that could not read the running storefront (502); WP-7.
 */
export const i18nErrorCodes = defineModuleErrorCodes([
  'I18N_OVERRIDES_NOT_OFFERED',
  'TRANSLATION_LANGUAGE_DISABLED',
  'TRANSLATION_OVERRIDE_INVALID',
  'STOREFRONT_CATALOGUE_UNAVAILABLE',
]);

/**
 * Admin UI i18n subsystem — feature 019.
 *
 * Platform-internal module (underscore-prefixed exemption per Constitution
 * Principle VI, alongside `auth` / `example` / `_lifecycle`). Owns the
 * `translation_bundles` table, the per-language merged-bundle resolver,
 * the read API consumed by the admin SPA at boot, and the `core`
 * namespace that holds admin-chrome strings (AppShell, navigation,
 * login, profile).
 *
 * Depends on `_lifecycle` because every module's bundle install / hard-
 * uninstall is driven by the lifecycle orchestrator's hook surface.
 */
export const manifest = defineModuleManifest({
  id: '_i18n',
  name: 'Admin UI i18n',
  // One string literal, not a concatenation: `manifests:generate` reads this
  // field to render the package's `description`, and it reads a literal — a
  // package whose description is computed is one the generator refuses rather
  // than invents a sentence for (feature 080, T041).
  description:
    'Per-user Admin UI language preference and module-scoped translation bundles. English is the platform-wide fallback (FR-013 / FR-016).',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port every route here is gated by;
  // `admin_users` owns the service the preferred-language setter writes through.
  // Neither depends back on this module, so the graph stays acyclic.
  // `languages` owns `languageReadPort`, read for the enabled translation
  // languages (spec 206, FR-014); it does not depend back either.
  dependencies: ['_lifecycle', 'auth', 'admin_users', 'languages'],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  /**
   * Settings → Translations under ⌘K — spec 206 WP-4 (FR-026, Principle XVI).
   *
   * `requiredPermission` is the code the screen's list route enforces, and
   * `entryApiRoute` names that route because the SPA path (`/settings/…`, on
   * `pwa`'s precedent) does not name the API the screen opens on
   * (`check:action-route-permissions`, issue #1088). The label keys resolve in
   * this module's bundle, which the palette reads through
   * `translate('_i18n', …)`.
   */
  actions: [
    {
      id: 'open-translations',
      labelKey: 'actions.openTranslations.label',
      descriptionKey: 'actions.openTranslations.description',
      icon: 'Languages',
      targetRoute: '/settings/translations',
      entryApiRoute: '/api/v1/admin/i18n/translations',
      requiredPermission: 'translations:read',
      keywords: ['translations', 'translate', 'wording', 'texts', 'labels', 'language', 'plural'],
      keywordsKey: 'actions.openTranslations.keywords',
      weight: 650,
    },
  ],
  // Spec 206 (FR-060) — the translations editor. No role holds either code:
  // an operator grants them on the roles screen.
  permissions: [
    { code: 'translations:read', label: 'View and search module translations' },
    { code: 'translations:write', label: 'Edit module translations' },
  ],
  // Feature 074 (Constitution XVII), test C1 — reachability. Two grounds hold
  // and they are stated in that order because only the first is about this
  // module's merits: every user-facing string on every surface resolves here,
  // including the labels on `/platform/modules`, so switching it off would
  // leave an operator unable to read the screen that switches it back on. The
  // `_`-prefix rule is the structural second: an `_`-prefixed id is
  // platform-internal and `assertActivationRules`
  // (`packages/contracts/src/modules.ts`) refuses any other activation form
  // for one.
  // Issue #3915 — what an erasure pass of another module may ask, also while this one is off.
  erasurePorts: { grants: { adminI18nService: { reads: ['translate'] } } },
  activation: {
    nonDeactivatable: true,
    reason:
      'Every user-facing string on every surface is served from here, including the labels ' +
      'on the platform screen that holds the module switches.',
  },
  /**
   * **The platform's error-code block — 24 codes, and this is their home** rather
   * than the residue of a migration (feature 090,
   * `specs/090-module-owned-error-codes/core-block-home.md`; D-186 §4).
   *
   * A code is here because **no module owns its noun** — D-121 T3, and nothing
   * weaker. Not because the platform throws it: D-121 rejected the thrower rule
   * by measurement, and four of the entries below name a code exactly one module
   * raises. Each carries its tier and the sentence that argues it in
   * `PLATFORM_OWNED_ERROR_CODES`
   * (`backend/test/fixtures/error-code-routing/reference-ledgers.ts`), which is
   * where a reason can live in a form a test reads — a comment does not survive
   * `tsc`, and the gate reads this list out of the built package.
   *
   * **The gate, and what it is derived from.**
   * `backend/test/unit/_i18n/platform-error-code-block.test.ts` holds this list
   * and those annotations equal in **both** directions: a code added here with no
   * reason of its own is `unannotated` and names itself, and an annotation this
   * list no longer backs is `undeclared`. Neither side is a written-down list of
   * twenty-one (D-100) — the annotations' membership is itself held against
   * `intendedRouting(capture, ledgers)`, the frozen chain capture with the
   * re-homing and minting ledgers laid over it, so what belongs here is the
   * hundred the deleted chain answered `core` for minus the seventy-nine D-129's
   * sweep moved. D-186 §4 chose that over a scanner because both scanners were
   * measured and both are ledgers of exceptions (`d129-sweep.md` §6.1–§6.2),
   * and because a block of twenty-one lines is one a reviewer reads in full.
   *
   * **How it came to be twenty-one.** The list opened as the frozen chain
   * capture and not as a judgement: the verbatim output of the runbook's step-1
   * derivation over `backend/test/fixtures/error-code-routing/chain-answers.ts`,
   * every code that capture records the deleted prefix chain answering `core`
   * for, because
   * `contracts/error-code-declaration.md` §6.2 makes the migration
   * answer-preserving over all 289 codes with no exception list and §6.5 puts
   * re-routing out of scope. Most of that hundred was never the platform's: they
   * fell off the end of a prefix chain that ended in `return 'core'`, which is
   * the defect `specs/082-error-code-ownership/rulings.md` §9 opened the sweep
   * for. D-129's sweep then moved **79 codes into 20 modules** over six batches —
   * Tier A's `KSEF_*` and `PIM_ERGONODE_*` (MR 2) and its six remaining modules
   * (MR 3), Tier B's six that already shipped a bundle (MR 4) and its four that
   * had to create one (MR 5), then Tier C's `admin_roles` (MR 6) and
   * `organizations` (MR 7) — and every one of the 79 carries a
   * `REHOMED_ERROR_CODES` entry naming where it went, which tier decided it and
   * why. The capture itself is untouched, because a reference a migration may
   * rewrite is one that agrees with whatever the migration did.
   *
   * **Do not move one in passing.** A code that leaves this list without arriving
   * in its owner's manifest routes nowhere; one that arrives in both routes to
   * neither, and the collision rule makes that visible at composition rather than
   * at an operator. The three ledgers and the two harnesses all read the same
   * reference, so a half-done move is red in the merge request that made it.
   *
   * **Why `_i18n` and not a module called `core`.** `core` is not a module id. It
   * is the synthetic namespace this module's bundle is exposed under at the
   * resolver boundary (`I18N_CHROME_MODULE_ID` / `CORE_NAMESPACE` in
   * `backend/services/i18n-service.ts`), so the module that owns the platform
   * bundle — the phrase §6.5 uses — is this one. Every sentence for these codes
   * already lives in this package's `i18n/{en,pl}.json`. The alternatives, and
   * why each was refused, are §4 of the design note: a residual set in
   * `packages/contracts` (a second input to a derivation §4 says has one),
   * `_lifecycle` (82 sentence keys moved for no operator-visible gain), and a new
   * registered `_platform` module (a registry row, an install-order position and
   * a `/platform/modules` row, invented to hold a list).
   *
   * **`tokens` is derived from the raise sites, not from the bundle** (runbook
   * §5), and the arithmetic below is **re-derived on this tree rather than
   * decremented** — which is the instruction each batch of the sweep followed and
   * the reason the numbers survived it. Measured over the 21 by balanced-paren
   * extraction of every `new HttpError(...)` call's own arguments: **794 raise
   * sites, four of the codes carrying a `details.code`**. Three of the four
   * declare their tokens here — five tokens in total, of which two had a
   * sentence in both languages (`FORBIDDEN.organization_cannot_transact`,
   * `.customer_outside_assignment_scope`) and three did not. Nothing reported
   * the three until issue #83 gave `check:error-translations` a predicate that
   * reads raise sites and declared tokens (P6); all five have a sentence now.
   * The fourth is
   * `VALIDATION_FAILED`, which declares **none** although 19 distinct tokens are
   * passed at its raise sites: `localizeErrorEnvelope` returns before translating
   * that code (`packages/platform/src/http/error-envelope.ts`), so its
   * `details.code` values are machine-readable discriminators on the wire and can
   * never key an `errors.VALIDATION_FAILED.<token>` sentence. Declaring them
   * would declare sentences nothing can render. If a code arrives or leaves,
   * re-run the scan; do not adjust the number.
   *
   * **What the bundle holds for these 23** (re-counted for issue #83): 21
   * `errors.*` keys in each language — 16 base sentences and the five token
   * keys above. (`AMOUNT_PRECISION_EXCEEDED`,
   * issue #417, and its unit-price sibling `UNIT_PRICE_PRECISION_EXCEEDED`
   * (owner ruling of 2026-10-25) arrived after the measurement of 21 and are
   * raised by the envelope itself rather than at a `new HttpError` site, so the
   * raise-site count stands. `LINE_QUANTITY_EXCEEDED` (issue #351, architect
   * ruling R1 on PR #1009) arrived after them and is raised both by the envelope
   * and at one `new HttpError` site in `carts`, so the count was re-scanned for
   * it on 2026-11-09 rather than incremented: every `new HttpError(...)` whose
   * code argument names a code of this block, read from the TypeScript AST over
   * the same walk `check:error-translations` reads — **944 raise sites over the
   * 24 codes, one of them `LINE_QUANTITY_EXCEEDED`'s, five codes carrying a
   * `details.code`** (`INVALID_TRANSITION` joined the four since #83). The 794
   * above is the issue-#83 measurement and is kept as that.) The seven codes with no
   * sentence are the six `MODULE_*` refusals an operator meets through the
   * lifecycle CLI rather than through the envelope, plus `PRICE_UNAVAILABLE`,
   * which nothing raises. All seven are on `UNTRANSLATED_ERROR_CODES` under this
   * module's group and are drained by writing a sentence, never by moving a code.
   */
  errorCodes: [
    // T3 — the platform's own `MODULE_*` vocabulary (7). The noun is a module,
    // and what installs, composes, gates and withdraws one is the platform.
    // `settings`, `audit_logs`, `product_feeds` and `carts` raise four of these
    // seven and own none of them; the deleted chain reached them through a rule
    // that **named** them (`startsWith('MODULE_')`), which is a decision rather
    // than the fall-through the rest of the block arrived by (`d129-sweep.md`
    // §2.2).
    { code: 'MODULE_ACTIVATION_PROTECTED' },
    { code: 'MODULE_DEPENDENCIES_ABSENT' },
    { code: 'MODULE_DEPENDENTS_PRESENT' },
    { code: 'MODULE_DISABLED' },
    { code: 'MODULE_NOT_DEACTIVATABLE' },
    { code: 'MODULE_NOT_FOUND' },
    { code: 'MODULE_SETTING_READ_ONLY' },

    // T3 — the envelope's generic vocabulary (10). Each of these is what dozens
    // of modules answer with for a condition that is about the request rather
    // than about a noun, so its sentence has to be generic and the specific case
    // is a token on it (issue #65) or an interpolated value (issue #161).
    { code: 'FORBIDDEN', tokens: [
      'organization_cannot_transact',
      'customer_outside_assignment_scope',
      'reorder_disabled',
      // `specs/202-product-visibility-rules/` (FR-098, FR-100; research R-25 decision 5) — a
      // restricted administrator refused an API key; `details.reason` is
      // `product_visibility_restricted` beside it.
      'product_visibility_restricted_api_key_create',
      // … and refused the start of an impersonation (FR-099).
      'product_visibility_restricted_impersonation_start',
      // … and refused five product feed actions (spec 202 D27, FR-087): create, duplicate, token
      // rotate, both file downloads and the delivery target update.
      'product_visibility_restricted_product_feed_create',
      'product_visibility_restricted_product_feed_duplicate',
      'product_visibility_restricted_product_feed_token_rotate',
      'product_visibility_restricted_product_feed_download',
      'product_visibility_restricted_product_feed_delivery_update',
      // … and two more (spec 202 D32, FR-110): generate, and an edit that changes what the feed
      // selects or prices.
      'product_visibility_restricted_product_feed_generate',
      'product_visibility_restricted_product_feed_selection_update',
    ] },
    { code: 'INTERNAL', tokens: ['customer_account_organization_missing'] },
    { code: 'NOT_FOUND' },
    // Issue #417 — a typed money amount with more than two decimal places, on
    // any module's money field; the error envelope raises it from the Zod issue
    // `money-input.ts` tags.
    { code: 'AMOUNT_PRECISION_EXCEEDED' },
    // Owner ruling of 2026-10-25 — its sibling for a typed unit price, which
    // keeps four places; the sentence has to say four, not two.
    { code: 'UNIT_PRICE_PRECISION_EXCEEDED' },
    // Issue #351 (architect ruling R1 on PR #1009) — a line quantity past
    // `LINE_QUANTITY_MAX`, on any module's line: raised by the error envelope
    // from the Zod issue `line-bounds.ts` tags, and by `carts` for a line a
    // merge or a packaging unit would take past the bound.
    { code: 'LINE_QUANTITY_EXCEEDED' },
    { code: 'UNAUTHORIZED' },
    { code: 'VALIDATION_FAILED' },
    { code: 'VERSION_CONFLICT', tokens: ['organization_version_mismatch'] },
    // Issue #2225 — Postgres deadlock / serialization failure at the HTTP
    // boundary. The noun is a concurrent write the platform's error envelope
    // maps; no module owns the SQLSTATE.
    { code: 'TRANSACTION_CONFLICT' },
    // No free database connection in time, at the same boundary.
    { code: 'DATABASE_BUSY' },

    // T3 by D-122 — a noun with two claimants or none (9). Identical claimants
    // are the proof: `admin_users` and `customer_accounts` each own an account
    // with a password, `orders` and `returns` each own a state machine, and
    // `catalog` and `price_lists` both claim the noun "price".
    // `INVALID_TRANSITION` is the code D-122 was written about.
    { code: 'CURRENT_PASSWORD_INVALID' },
    { code: 'EMAIL_ALREADY_REGISTERED' },
    // A change only the account holder may make, refused in a session an
    // administrator opened on a customer's behalf. Raised by `organizations`
    // (the password) and `mfa` (two-step verification, linked identities, an
    // organization's two-step requirement): two claimants, so it is homed here.
    { code: 'IMPERSONATION_NOT_PERMITTED' },
    { code: 'INVALID_CREDENTIALS' },
    { code: 'INVALID_TRANSITION' },
    // Issue #3976 — the order statuses a method may name cannot be read. Raised by
    // `payment_methods` and `delivery_methods`, either of which may be installed
    // without the other: two claimants, so it is homed here, where its sentence
    // reaches an operator whichever of them is there. The noun's owner, `orders`,
    // is the module whose absence it reports.
    { code: 'ORDER_STATUSES_UNAVAILABLE', tokens: ['change_status'] },
    { code: 'PRICE_UNAVAILABLE' },
    { code: 'TERMS_VERSION_STALE' },
    { code: 'TOKEN_INVALID_OR_EXPIRED' },

    // T3 by declaration (1). The deleted chain named `RATE_LIMITED` in an
    // explicit generic list rather than reaching it by fall-through, which makes
    // it `core-block-home.md` §1.3's counter-example: an explicit T3 with one
    // raiser today. The noun is a request budget, which the platform imposes.
    { code: 'RATE_LIMITED' },
    // T3 by noun (1). The noun is where a request comes from, which the
    // platform's HTTP layer judges for every route before any module sees it:
    // a state-changing, cookie-carrying request from a page outside the
    // deployment's configured origins (403).
    { code: 'REQUEST_ORIGIN_NOT_ALLOWED' },

    // T3 by noun (3) — `specs/176-command-hooks-outbox/` P2. The noun is a
    // Command's hook chain, which the platform's Command Bus runs: no module
    // owns it, and the hook module that misused it is named in the message,
    // not in the code. `COMMAND_EXTENSION_UNCLAIMED` is a client error (422,
    // refused before any write); the other two are 500s a deployment meets
    // when a hook recursed or an owner forgot its hook data.
    { code: 'COMMAND_EXTENSION_UNCLAIMED' },
    { code: 'COMMAND_HOOK_CYCLE' },
    { code: 'COMMAND_HOOK_DATA_MISSING' },
    // T3 by noun (1) — `specs/193-admin-form-extensions/` issue #2080. The same
    // noun: a slot projection reached a Command that cannot take the derived
    // value, a 500 the owner of the action caused, raised by the Command Bus.
    { code: 'COMMAND_FIELD_INPUT_MISSING' },
    // T3 by noun (1) — `specs/176-command-hooks-outbox/` P4. The noun is the
    // command outbox, the platform's own table of afterCommit deliveries for
    // every module: an operator retried a row that is not dead (409).
    { code: 'COMMAND_OUTBOX_NOT_DEAD' },
    // T3 by noun (1) — `specs/188-policy-points/` FR-022. The noun is a policy
    // point's evaluation, which the platform runs for every owner: a 500 when a
    // participant failed on a fail-closed point or the decision was refused.
    { code: 'POLICY_EVALUATION_FAILED' },
    // T3 by noun (1). The noun is an outbound destination, which the platform's
    // guard judges for every module that stores one — webhooks, product feeds,
    // the tag containers, the feedback relay, credentials: a 422 when the
    // destination is not a public address and the deployment does not list it.
    { code: 'OUTBOUND_DESTINATION_NOT_ALLOWED' },
    // T3 by noun (11) — `specs/192-organization-merge/` data-model §6. The noun is
    // a record merge, which the platform's merge mechanism runs for every host
    // type: `organizations` hosts one today and `projects` will host another,
    // so no host may own the codes. The host's own refusals
    // (`ORGANIZATION_MERGE_*`) are the host's.
    { code: 'RECORD_MERGE_SAME_RECORD' },
    { code: 'RECORD_MERGE_RECORD_UNAVAILABLE' },
    { code: 'RECORD_MERGE_ALREADY_RUNNING' },
    { code: 'RECORD_MERGE_PARTICIPATION_INCOMPLETE' },
    { code: 'RECORD_MERGE_PARTICIPANT_CONFLICT' },
    { code: 'RECORD_MERGE_BUSY' },
    { code: 'RECORD_MERGE_IN_PROGRESS' },
    { code: 'RECORD_MERGE_NOT_CANCELLABLE' },
    { code: 'RECORD_MERGE_NOT_RESUMABLE' },
    { code: 'RECORD_MERGE_ACKNOWLEDGEMENT_REQUIRED' },
    { code: 'RECORD_MERGE_RESIDUE' },
    // T3 by noun (3) — `specs/189-command-middleware/` FR-060. The noun is the
    // Command Bus's admission and middleware step, which runs for every
    // module's Commands: an admission rule that timed out or failed (503,
    // nothing written) and a middleware that ran a Command (500). A
    // contributor's own refusal codes are its module's, not these.
    { code: 'COMMAND_ADMISSION_TIMEOUT' },
    { code: 'COMMAND_ADMISSION_FAILED' },
    { code: 'COMMAND_MIDDLEWARE_REENTRY' },
    // `specs/189-command-middleware/` FR-064 (D-296.12) — the same noun: a
    // declared erasure run without its grant, or a grant on another Command (500).
    { code: 'COMMAND_ERASURE_UNBOUND' },
    // `specs/189-command-middleware/` FR-065 (D-296.14) — the same noun: a
    // buyer-self-service claim that is not its action's grant (500).
    { code: 'COMMAND_BUYER_SELF_SERVICE_UNBOUND' },
    // `specs/189-command-middleware/` FR-067 (D-296.15) — the same noun: an
    // owner port's buyer-self-service option that is not a caller grant the
    // composition minted for the port's action (500).
    { code: 'COMMAND_BUYER_SELF_SERVICE_CALL_UNBOUND' },
    // T3 by noun (1) — `specs/187-side-table-extensions/` FR-054. The noun is
    // the side-table extension include on a host read port, which the
    // platform's `entityExtensionReads` answers for every extensible host: an
    // `include` no loader of the composition claims (422). The module the
    // include names is in the details, not owned by the code.
    { code: 'ENTITY_EXTENSION_UNCLAIMED' },
    // T3 by D-122 (1) — issue #1560. A batch reorder (`PUT …/order`) whose
    // list is not the current one: a row left out or named twice (409). The
    // noun is an ordered configuration list, and `crm` and `tasks` each own
    // one — two claimants, so neither may own the code.
    { code: 'ORDER_STALE' },
    // T3 by D-122 (1) — `specs/195-page-builder-styling-gaps/` research R-05. A
    // block's custom CSS refused on save (422). The noun is page-builder
    // content, and `cms`, `blog` and `catalog` each store one — three
    // claimants, so none of them may own the code.
    { code: 'PAGE_BUILDER_BLOCK_CSS_INVALID' },
    // T3 (2) — `specs/206-module-translation-overrides/` WP-2. A manifest
    // declaration the platform resolves for every module, and a translation
    // language, which `languages` and the translation layer both claim.
    { code: 'I18N_OVERRIDES_NOT_OFFERED' },
    { code: 'TRANSLATION_LANGUAGE_DISABLED' },
    // T3 (1) — spec 206 WP-3. The noun is a translated text of a key, and
    // every module's keys can be overridden, so no module owns the refusal
    // (422, the validator's findings in details).
    { code: 'TRANSLATION_OVERRIDE_INVALID' },
    // T3 (1) — spec 206 WP-7. The noun is the storefront's message catalogue,
    // which the storefront app ships and no backend module owns (502, the
    // stored copy kept).
    { code: 'STOREFRONT_CATALOGUE_UNAVAILABLE' },
  ],
});

/**
 * `translation_bundles` follows the manifest set — feature 080, T036a / D-159.
 *
 * Not an install hook: an install hook fires for *its own* module, and this has
 * to run whenever **any** module is installed, because this module's table is a
 * projection of every other module's `manifest.i18n` declaration. Not a port
 * either: the lifecycle orchestrator also serves the five `module:*` commands,
 * and a platform command composes no container to resolve one from (D-157.2 /
 * D-157.4) — which is exactly how a terminal install came to write no bundle at
 * all while the same install from `/platform/modules` wrote them.
 *
 * The service is imported at call time, not at module load. This file is
 * imported by the generated manifest index, which is in turn imported by every
 * static check script and by `src/db/configured-migrations.ts`; a static import
 * of `I18nService` would pull an ORM-dependent graph into all of them.
 *
 * A fresh `I18nService` per call is correct and not a lost cache: the running
 * backends do not read these rows per request, they serve a translation
 * snapshot, and every one of them drops it on the module state change the
 * orchestrator publishes after this pass — on a first install and on the
 * refresh of an installed module alike (D-174, issue #2483).
 *
 * **The bundle refresh is all this does.** Moving operators' overrides to the
 * keys a module renamed (FR-071) runs Commands through the Command Bus, and
 * re-deriving override statuses (FR-041) reads the sales channels and every
 * module's overlay sources; a platform command has no composed container to
 * reach either (D-157.2). Both are completed by the next boot composition or
 * `i18n:reload` (spec 206 FR-041, amended), so when a bundle changed this pass
 * says so — on `module:install` the line reaches the command's error channel.
 */
export const lifecycleParticipant: ModuleLifecycleParticipant<EntityManager> = {
  async onModuleInstalled({ moduleId, manifest: installed, modulePath, em, log }) {
    // The declaration belongs to the module being installed, so the decision
    // is this one's to make: a manifest with no `i18n` block ships no bundle.
    if (!installed.i18n) return;
    const { I18nService } = await import('./backend/services/i18n-service.js');
    const { changed } = await new I18nService({ em: () => em }).installBundlesForModule(
      moduleId,
      modulePath,
      installed.i18n.bundlesDir,
      em,
    );
    if (changed.length > 0) {
      log.info(
        `translation bundles of "${moduleId}" changed (${changed.join(', ')}); ` +
          `run \`i18n:reload\` to apply its key renames and re-derive override statuses now, ` +
          `or they are applied at the next start`,
      );
    }
  },
  async onModuleHardUninstalled({ moduleId, em }) {
    // Unconditional, and deliberately not gated on the manifest's `i18n`
    // block: the manifest is `null` for an orphan row whose module this
    // instance no longer has, and that is the one case whose rows nothing
    // else will ever remove.
    const { I18nService } = await import('./backend/services/i18n-service.js');
    await new I18nService({ em: () => em }).removeBundlesForModule(moduleId, em);
  },
};

/**
 * The two operator commands this module declares — feature 080, T042b /
 * D-160.9.
 *
 * They were `scripts/reload.ts` and `scripts/coverage.ts`, each opening its own
 * ORM and building its own `I18nService`. The host composes now and hands the
 * body this module's `ModuleContext`, which is what retired this module's one
 * `check:module-boundary` key: `reload` needed the deployment's module registry,
 * and the registry is a root-supplied name any module may read off its cradle.
 *
 * The bodies are `await import()`ed for the reason the participant above gives:
 * this file is imported by the generated manifest index, and through it by every
 * static check script and by `src/db/configured-migrations.ts`.
 */
export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'reload',
    summary: "Re-read every module's on-disk i18n bundles into translation_bundles.",
    run: async (context) => (await import('./backend/cli/reload.js')).reload(context),
  },
  {
    name: 'coverage',
    summary: 'Print the per-module, per-language translation coverage snapshot.',
    run: async (context) => (await import('./backend/cli/coverage.js')).coverage(context),
  },
];
