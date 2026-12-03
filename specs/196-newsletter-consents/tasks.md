---
description: "Task list for feature 196 — newsletter signup with multiple consents"
---

# Tasks: Newsletter Signup with Multiple Consents

**Input**: Design documents from `specs/196-newsletter-consents/`
**Prerequisites**: plan.md, spec.md, research.md, data-model.md, contracts/, quickstart.md

**Tests**: Required — Constitution III (TDD, non-negotiable). Every implementation task is preceded by
the test task that must fail first. Module tests are co-located `*.test.ts(x)` beside their subjects
(`specs/106-module-owned-tests/contracts/module-test-ownership.md` §2); tests that need the harness
(`setupTestDb`, the test server) live under `backend/test/{contract,integration}/newsletter/`.

**Organization**: Phases follow the **merge-request order A → B → C** (plan § MR split, research R-13);
inside each MR, tasks are grouped by user story. A phase never depends on a later MR.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: can run in parallel (different files, no dependency on an incomplete task)
- **[Story]**: US1 … US6 from spec.md; Setup, Foundational and Polish tasks carry none

## Path conventions

- Module: `packages/modules/newsletter/` (`src/backend/`, `src/admin/`, `src/migrations/`, `i18n/`, `docs/`)
- Contracts: `packages/contracts/src/`
- Page builder: `packages/cms-components/src/`, `packages/page-builder-admin/src/`, `packages/modules/cms/src/admin/`
- Apps: `storefront/`, `admin/test/`, `backend/test/`

---

# MR A — Definitions

Branch `feat/194-a-consent-definitions` off `origin/master`. Ends with: Consents admin CRUD, the public
definitions read, the seeded default, and request schemas that accept (and ignore) `consents` /
`language`. **No subscribe behaviour changes.** Changesets: `@endora-commerce/contracts` minor,
`@endora-commerce/mod-newsletter` minor.

> **Owner ruling 2026-12-02 — delivered as ONE merge request** (branch `feat/196-newsletter-consents`).
> The A → B → C slices below remain the *implementation order* inside that MR (B's surfaces must send
> codes before C's enforcement is switched on), but they are not merged separately: the feature only
> works once all three are in, and one MR is easier to test end to end. Per-slice branch names and
> per-slice changesets collapse into this branch and one changeset per package (highest bump wins).

## Phase 1: Setup

- [x] T001 Stand up the worktree (`git worktree add ../wt-194-a -b feat/194-a-consent-definitions origin/master && bash ../wt-194-a/scripts/setup-worktree.sh`), run `pnpm run build:packages`, and record a green baseline of `pnpm --filter @endora-commerce/mod-newsletter test` and `pnpm --filter @endora-commerce/contracts test`

## Phase 2: Foundational (blocks every story)

- [x] T002 [P] Write failing contract tests for the consent vocabulary, public read, request additions (unknown keys such as `text`/`given` stripped, codes lenient), update schema refusing `code`, `newsletterConsentRequiredDetailsSchema`, and `NEWSLETTER_SUBSCRIBER_CSV_COLUMNS` keeping the first eight columns in order, in `packages/contracts/src/newsletter.consents.test.ts`
- [x] T003 [P] Write a failing assertion that `ChannelMemberEntityTypeSchema` accepts `newsletter-consent-definition` and that `NEWSLETTER_STOREFRONT_CACHE_TAGS.consents === 'newsletter:consents'` in `packages/contracts/src/sales-channels.test.ts` and `packages/contracts/src/storefront-cache-tags.test.ts` (create if absent)
- [x] T004 Implement section (11) Consents in `packages/contracts/src/newsletter.ts`, the four `NEWSLETTER_CONSENT_*` codes in `packages/contracts/src/errors.ts`, `NEWSLETTER_STOREFRONT_CACHE_TAGS` in `packages/contracts/src/storefront-cache-tags.ts`, and the new member in `packages/contracts/src/sales-channels.ts`, exactly per `contracts/newsletter-consents.contract.md`; export from the package barrel; `pnpm --filter @endora-commerce/contracts run build`
- [x] T005 Write a failing integration test for the schema in `backend/test/integration/newsletter/consent-schema.test.ts`: the migration seeds exactly one `newsletter_marketing` (marketing, required, active, unbound, `reviewed_at` null) with `en-US` and `pl-PL` text; re-running the seed statement leaves an edited row untouched (FR-006); deleting a subscriber cascades its records; deleting a definition referenced by a record is refused by the FK
- [x] T006 Scaffold the migration with `pnpm --filter backend run migration:new -- --module newsletter --name consents` and write the three tables, indexes, FKs and the `on conflict ("code") do nothing` seed per data-model §1–§3 in `packages/modules/newsletter/src/migrations/<stamp>_newsletter_consents.ts` (a `down()` that drops the three tables)
- [x] T007 [P] Create `NewsletterConsentDefinition` (`@GlobalEntity`) in `packages/modules/newsletter/src/backend/entities/newsletter-consent-definition.entity.ts`
- [x] T008 [P] Create `NewsletterSubscriberConsent` (`@TransitivelyScoped('NewsletterSubscriber', 'subscriberId')`) in `packages/modules/newsletter/src/backend/entities/newsletter-subscriber-consent.entity.ts`
- [x] T009 Add both classes to the `entities` array in `packages/modules/newsletter/src/backend/index.ts`; run `pnpm --filter backend run composer:generate` and commit `backend/src/db/entities-registry.generated.ts` and `backend/src/db/migrations-registry.generated.ts`; T005 passes
- [x] T010 [P] Write a failing unit test that `salesChannelBridges` exported from `packages/modules/newsletter/src/backend/index.ts` declares `{ entityType: 'newsletter-consent-definition', table: 'sales_channel_newsletter_consent_definitions', entityIdColumn: 'newsletter_consent_definition_id', emptyMeansEveryChannel: true }` and that `registerModule` registers it, in `packages/modules/newsletter/src/backend/manifest.test.ts`
- [x] T011 Export `salesChannelBridges` and register it on `salesChannelBridgeRegistry` in `packages/modules/newsletter/src/backend/index.ts` (the `delivery_methods` shape)
- [x] T012 [P] Write failing unit tests for the text normaliser (keeps text/hardBreak and bold/italic/link; drops inlineIcon and emphasis; strips a link mark whose href is `javascript:`, `//host` or `data:`; keeps `https://`, `mailto:`, `/privacy-policy`; refuses a document with no visible text) in `packages/modules/newsletter/src/backend/services/consent-text.test.ts`
- [x] T013 Implement `normaliseConsentText` in `packages/modules/newsletter/src/backend/services/consent-text.ts` (research R-1)
- [x] T014 [P] Write failing unit tests for `NewsletterConsentCatalog` with fake membership and language ports in `packages/modules/newsletter/src/backend/services/consent-catalog.service.test.ts`: active-only, position order, channel narrowing via `filterEntityIdsAvailableInChannel`, requested-language text else platform-default text with the language reported, `resolveSubmission` de-duplicates, ignores unknown/inactive/out-of-channel codes (FR-009), reports `missing` in definition order (FR-008), `enforce: false` never reports missing (FR-023), no definitions ⇒ nothing required (US1-6)
- [x] T015 Implement `NewsletterConsentCatalog` in `packages/modules/newsletter/src/backend/services/consent-catalog.service.ts`, taking `emFactory`, `SalesChannelMembershipPort` and `LanguageReadPort`; wire both ports with `lazyPort` in `packages/modules/newsletter/src/backend/index.ts` and pass the catalog through `NewsletterModuleOptions` in `packages/modules/newsletter/src/backend/plugin.ts`; add `languages` to `dependencies` in `packages/modules/newsletter/src/manifest.ts` only if `pnpm --filter backend run check:port-dependencies` asks for it
- [x] T016 Write a cross-channel integration test against the real membership service in `backend/test/integration/newsletter/consent-channel-scope.test.ts`: a definition bound to channel A is applicable on A and not on B, an unbound one on both; the system-default channel is used when none is explicit (Principle XII, US2-4)

**Checkpoint**: schema, entities, bridge and resolver exist; nothing user-visible changed yet.

## Phase 3: User Story 2 — an operator defines the consents once (P1, MR A)

**Goal**: Consents admin screen and API; public read the surfaces will use.
**Independent Test**: create two definitions in the admin; `GET /api/v1/newsletter/consents` lists both in
the page language with the default-language fallback (quickstart § After MR A).

### Tests for User Story 2

- [x] T017 [P] [US2] Write failing Command tests (real `CommandBus`, recording audit port) in `packages/modules/newsletter/src/backend/commands/consent-definition.commands.test.ts`: create (409 `NEWSLETTER_CONSENT_CODE_TAKEN`; 422 `NEWSLETTER_CONSENT_TEXT_MISSING` without default-language text; position appended; `reviewed_at` set), update (`VERSION_CONFLICT`; `reviewed_at` set; `changedFields` names `texts.pl-PL` after a Polish-only edit; channels replaced and cleared through the port with `{ em }`), move (dense positions), delete (409 `NEWSLETTER_CONSENT_GRANTED` when `first_granted_at` is set; channels cleared through the port first); every recorded state's keys ⊆ `NEWSLETTER_CONSENT_AUDIT_KEYS` and no text document anywhere in it (FR-026)
- [x] T018 [P] [US2] Write failing contract tests for the admin consent routes in `backend/test/contract/newsletter/consents-admin.contract.test.ts`: shapes per contract §5, `newsletter:read` for GETs, `newsletter:write` for writes (403 without), `untranslatedLanguages`, `reviewed`, `granted`, `salesChannelIds`, unknown channel id 422, unknown language key 422, `code` in PATCH refused
- [x] T019 [P] [US2] Write failing contract tests for `GET /api/v1/newsletter/consents` in `backend/test/contract/newsletter/consents-public.contract.test.ts`: exactly the FR-004 members, position order, fallback language reported, inactive hidden, channel narrowing by `x-sales-channel`, 503 `MODULE_DISABLED` while `newsletter` is off
- [x] T020 [P] [US2] Write a failing contract test in `backend/test/contract/newsletter/routes.storefront.contract.test.ts` and `routes.self.contract.test.ts` that a subscribe carrying `consents`, `language` and a stray `text` is accepted with today's outcome (MR A accepts and ignores)
- [x] T021 [P] [US2] Write a failing unit test that each definition Command's after-commit drops `newsletter:consents` through the injected revalidator and that a revalidator failure does not fail the write, in `packages/modules/newsletter/src/backend/services/consent-definition.service.test.ts`

### Implementation for User Story 2

- [x] T022 [US2] Implement the snapshot helper and `NEWSLETTER_CONSENT_AUDIT_KEYS` in `packages/modules/newsletter/src/backend/commands/consent-audit-state.ts`
- [x] T023 [US2] Implement the four definition Commands per `contracts/commands-and-audit.md` §1 in `packages/modules/newsletter/src/backend/commands/consent-definition.commands.ts`
- [x] T024 [US2] Implement `NewsletterConsentDefinitionService` (list with derived fields, get, create/update/move/delete through the bus, revalidation after commit) in `packages/modules/newsletter/src/backend/services/consent-definition.service.ts`; register `newsletterStorefrontRevalidator` (`StorefrontRevalidator` over `STOREFRONT_BASE_URL` / `REVALIDATE_SECRET`) in `packages/modules/newsletter/src/backend/index.ts`
- [x] T025 [US2] Add the six admin consent routes to `packages/modules/newsletter/src/backend/routes.admin.ts` and the public `GET /api/v1/newsletter/consents` (channel from `getResolvedChannel()`, language from the query) to `packages/modules/newsletter/src/backend/routes.storefront.ts`; wire services in `packages/modules/newsletter/src/backend/plugin.ts`; extend the subscribe/self body parsing to the new schemas without using the new members yet
- [x] T026 [US2] Declare the four error codes and the palette action `open-newsletter-consents` (`/newsletter/consents`, `newsletter:read`, icon `Inbox`, `keywordsKey`) in `packages/modules/newsletter/src/manifest.ts`
- [x] T027 [P] [US2] Add every new key to `packages/modules/newsletter/i18n/en.json` and `pl.json`: `nav.consents.label`, `actions.openConsents.{label,description,keywords}`, `consents.*` screen copy, `consentType.*`, `consentSource.*`, `errors.NEWSLETTER_CONSENT_{REQUIRED,CODE_TAKEN,GRANTED,TEXT_MISSING}`

### Admin UI for User Story 2

- [x] T028 [P] [US2] Write failing admin tests in `admin/test/modules/newsletter/ConsentsPage.test.tsx`: list with type labels, required/active, channel summary, *Not yet reviewed* and untranslated badges (US2-3), reorder calls `move`, delete of a granted definition shows the refusal and offers *Deactivate* (US2-2), read-only operator sees no write controls
- [x] T029 [P] [US2] Write failing admin tests in `admin/test/modules/newsletter/ConsentEditorPage.test.tsx`: code editable only on create; default-language tab first and required; per-language `InlineRichTextEditor`; `SalesChannelPicker` empty = "All channels"; prefill from router `state.prefillText` into the default-language tab (FR-021); unsaved-changes prompt; 409/422 shown in place
- [x] T030 [US2] Add consent methods to `packages/modules/newsletter/src/admin/api/newsletter-client.ts` and `consentTypeLabels` / `consentSourceLabels` (`defineEnumLabels`) to `packages/modules/newsletter/src/admin/lib/labels.ts`
- [x] T031 [US2] Implement `packages/modules/newsletter/src/admin/pages/ConsentsPage.tsx` and `packages/modules/newsletter/src/admin/pages/ConsentEditorPage.tsx` from admin-kit primitives (`ReorderControls`, `SalesChannelPicker`, `useUnsavedChangesPrompt`) and `@endora-commerce/cms-components/components/InlineRichTextEditor`
- [x] T032 [US2] Register routes `/newsletter/consents` (read), `/newsletter/consents/new` (write), `/newsletter/consents/:id` (read; save gated by `hasPermission('newsletter:write')`) and the nav entry (section `newsletter`, weight 150, `newsletter:read`) in `packages/modules/newsletter/src/admin/index.ts`
- [x] T033 [US2] Extend `admin/test/modules/newsletter/newsletter-screens-i18n.test.tsx` so the two new screens render with no missing key in `en` and `pl`; run `pnpm --filter backend run i18n:hardcoded`, `pnpm --filter admin exec vitest run test/unit/palette-coverage.test.ts` and `pnpm --filter backend exec vitest run test/unit/_i18n/registered-bundles-shape.test.ts`

### Off-state and close-out for MR A

- [x] T034 [US2] Extend `backend/test/integration/newsletter/off-state.test.ts` (consent admin and public routes 503 while off; rows kept and served again when on) and `backend/test/integration/_admin_surfaces/batch-eleven-palette-off-state.test.ts` (the new palette action absent while off)
- [x] T035 [P] [US2] Document the Consents screen (fields, required vs optional, channels, *not yet reviewed*, untranslated languages, deletion vs deactivation) in `packages/modules/newsletter/docs/newsletter.md` and its Polish twin `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/newsletter.md` (refresh `docs/translation-cache/pl/packages--modules--newsletter--docs--newsletter.md.json` per `docs/docs/contributing/documentation-i18n.md`)
- [x] T036 Regenerate: `pnpm --filter backend run composer:generate`, `pnpm --filter backend run manifests:generate`, `pnpm install --lockfile-only`, `UPDATE_OPENAPI_BASELINE=1 pnpm --filter backend exec vitest run test/contract/kernel/openapi-baseline.test.ts`; commit `packages/modules/newsletter/package.json`, `pnpm-lock.yaml`, the generated registries and `backend/test/fixtures/openapi-baseline.json`
- [x] T037 Write `.changeset/194-a-contracts-newsletter-consents.md` (`@endora-commerce/contracts` minor: consent schemas, error codes, channel member type, cache tag) and `.changeset/194-a-newsletter-consent-definitions.md` (`@endora-commerce/mod-newsletter` minor: Consents screen, public read, seeded `newsletter_marketing`, request fields accepted but not yet enforced)
- [ ] T038 MR A gate: `pnpm -r run typecheck`, `pnpm -r run lint`, `pnpm --filter backend run test:unit:fast`, `pnpm --filter '!backend' run test`, the T005/T016/T018–T020/T034 backend files locally against `pnpm run dev:infra:test`, `pnpm run check:naming && pnpm run check:language`, `check:port-dependencies`, `check:module-boundary`; walk quickstart § After MR A

**Checkpoint (MR A mergeable)**: US2 works end to end; storefront unchanged.

---

# MR B — Surfaces send codes

Branch `feat/194-b-consent-surfaces` off `origin/master` **after A merged**. **OQ-1 resolved 2026-12-02 (recommended option)** — was blocked on OQ-1
(research): the contact-form tasks T061–T063 implement the recommended option. Ends with: every
first-party surface renders the applicable definitions and sends the ticked codes; the server still
enforces nothing. Changesets: `@endora-commerce/cms-components` minor, `@endora-commerce/page-builder-admin`
minor, `@endora-commerce/mod-cms` patch, `@endora-commerce/mod-newsletter` minor.

## Phase 4: User Story 3 — an editor builds a signup block with several consents (P2, MR B)

**Goal**: the block selects/orders definitions, shows a footnote, errors per checkbox with and without JS.
**Independent Test**: quickstart § After MR B, steps 1–4.

### Tests for User Story 3

- [x] T039 [P] [US3] Write failing tests for the `newsletter-consents` block-data kind (declared for `newsletter.Signup`; owner `newsletter`; skipped when the owner is absent or `fetchNewsletterConsents` is missing; one fetch per page however many blocks) in `packages/cms-components/src/utils/block-data.test.ts`
- [x] T040 [P] [US3] Write failing block tests in `packages/cms-components/src/components/NewsletterSignupForm.test.tsx`: FR-015 order (selected in editor order, then unselected required in definition order; unknown/inactive selected codes skipped; empty selection ⇒ required set), each checkbox `name="consents" value=<code>` with its definition text, footnote below, `consentLabel` never rendered, hidden `blockId`; JS submit with an unticked required box is not sent, error at that box only, focus moves, e-mail kept (FR-016); a `422 { missingConsents }` answer marks those boxes; query `newsletter=error&reason=consent&missing=a,b&nlBlock=<id>` marks a and b only in the matching block (FR-017); a missing code not rendered shows `messages.consentReload` (FR-018)
- [x] T041 [P] [US3] Write the failing `newsletter.Signup` section in `packages/cms-components/src/components/option-parity.test.ts` recording `consents` and `footnote` as new fields and `consentLabel` as moved out of the block (FR-020)
- [x] T042 [P] [US3] Write failing SSR test in `storefront/test/ssr/newsletter-signup.test.tsx`: the server HTML of a page with the block holds one checkbox per applicable definition from the resolved block data (no JS needed)
- [x] T043 [P] [US3] Write failing handler tests in `storefront/test/newsletter/subscribe-route.test.ts`: `consents` values forwarded (filtered, de-duplicated, ≤ 32) with `language = ctx.locale`; no local `consent === 'on'` refusal; backend `422 NEWSLETTER_CONSENT_REQUIRED` ⇒ JSON `422 { error: 'consent', missingConsents }` and no-JS `303 …?newsletter=error&reason=consent&missing=…&nlBlock=…#anchor`; stale `missing`/`nlBlock` keys cleared on the next redirect
- [x] T044 [P] [US3] Write failing picker tests in `admin/test/page-builder-admin/newsletter-pickers.test.tsx`: the consent code field lists definitions from `GET /api/v1/admin/newsletter/consents` with type and inactive markers; the block's settings show the "required consents not selected will still be shown" notice (US3-2); the legacy-label notice renders the stored `consentLabel` read-only and its button navigates to `/newsletter/consents/new` with `state.prefillText` (FR-021); without `newsletter:read` the fields fall back to text boxes

### Implementation for User Story 3

- [x] T045 [P] [US3] Add `consents`, `footnote`, `messages.consentReload` and the legacy `consentLabel` typing to `NewsletterSignupFormProps` in `packages/cms-components/src/schema/component-types.ts`
- [x] T046 [US3] Add the `newsletter-consents` kind, `NewsletterConsentBlockData`, `newsletterConsentsDataRequest()`, the owner mapping and `BlockDataSource.fetchNewsletterConsents` in `packages/cms-components/src/utils/block-data.ts` (and the preview bridge in `packages/cms-components/src/utils/catalog-preview-bridge.ts` following the `form` kind)
- [x] T047 [US3] Rework `packages/cms-components/src/components/NewsletterSignupForm.tsx`: render per `contracts/storefront-and-block.md` §1, fields per §2 (`consents` array, `footnote` rich-text doc, `messages.consentReload`; `consentLabel` out of `SIGNUP_FIELDS`/`defaultProps`; read-only `legacyConsentLabel` via `resolveFields` only when stored), per-checkbox validation and outcome parsing
- [x] T048 [US3] Update the block declaration's `translatable` in `packages/modules/newsletter/src/manifest.ts` (add `footnote` tiptap and `messages.consentReload`, remove `consentLabel`) and add `blocks.signup.fields.{consents,footnote,legacyConsentLabel,messages.consentReload}` keys to `packages/modules/newsletter/i18n/{en,pl}.json`
- [x] T049 [US3] Implement `createNewsletterConsentCodeField`, the required-not-selected notice and `NewsletterLegacyConsentLabelNotice` in `packages/page-builder-admin/src/chrome/NewsletterPickers.tsx`, export them from `packages/page-builder-admin/src/index.ts`
- [x] T050 [US3] Wire the consent picker into `consents[].code` and replace `legacyConsentLabel` with the notice in `packages/modules/cms/src/admin/components/NewsletterSignupFields.tsx`
- [x] T051 [US3] Add `getNewsletterConsents(ctx)` (anonymous, `revalidate: 60`, tag `NEWSLETTER_STOREFRONT_CACHE_TAGS.consents`, `[]` on failure) and `NewsletterConsentRequiredError` mapping in `subscribeNewsletter` to `storefront/lib/api/newsletter.ts`; add `fetchNewsletterConsents` to `blockDataSource` in `storefront/lib/page-builder/block-data.ts`
- [x] T052 [US3] Rework `storefront/app/newsletter/subscribe/route.ts` per `contracts/storefront-and-block.md` §3 (codes, `blockId`, `language` from `getServerContext()`, 422 mapping, no local consent check)

## Phase 5: User Story 6 — registration, account page and other signups use the same consents (P3, MR B)

**Goal**: every other first-party surface renders the applicable definitions and sends codes.
**Independent Test**: quickstart § After MR B, steps 5–6 (enforcement outcomes are verified after MR C).

### Tests for User Story 6

- [x] T053 [P] [US6] Write failing tests in `storefront/test/auth/register-customer-newsletter-consents.test.tsx`: one checkbox per applicable definition; none ticked ⇒ no subscribe call and no notice (US6-3); some ticked ⇒ subscribe with the ticked codes, `language` and `source: 'registration'`; a `NewsletterConsentRequiredError` ⇒ registration still succeeds and redirects to `/account?newsletter=not-subscribed` (US6-2); the client helper marks unticked required boxes only when at least one newsletter box is ticked; nothing renders while `newsletter` is absent
- [x] T054 [P] [US6] Write failing tests in `storefront/test/account/newsletter-consents.test.tsx`: the account page renders the applicable definitions with `required` on required ones; subscribe sends codes and `language` with the request context (channel header); a 422 redirects to `/newsletter?error=consent&missing=…` and shows an error at each (US6-4)
- [x] T055 [P] [US6] Extend `storefront/test/content/newsletter.test.tsx` for `NewsletterSignup.tsx`: renders definitions, sends codes with `source: 'storefront'`, a 422 lands on `/newsletter/subscribed?status=error&reason=consent`
- [x] T056 [P] [US6] Write a failing test in `storefront/test/account/newsletter-not-subscribed-notice.test.tsx` that `/account?newsletter=not-subscribed` shows the "newsletter subscription was not made" notice in `en` and `pl`

### Implementation for User Story 6

- [x] T057 [US6] Rewrite `storefront/components/newsletter/NewsletterConsent.tsx` to render `getNewsletterConsents(ctx)` (no `newsletter_consent` CMS block read) plus a small `'use client'` helper `storefront/components/newsletter/NewsletterConsentGuard.tsx` for the partial-selection check
- [x] T058 [US6] Update `registerCustomerAction` in `storefront/app/(auth)/register-customer/page.tsx` (collect `newsletterConsents`, subscribe only when ≥ 1 ticked, map the refusal to the notice redirect) and add the notice to the account landing page
- [x] T059 [US6] Change `selfSubscribeNewsletter(session, body, ctx)` in `storefront/lib/api/newsletter.ts` and the account page `storefront/app/(account)/newsletter/page.tsx` to render and send the consents
- [x] T060 [US6] Update `storefront/components/newsletter/NewsletterSignup.tsx` to render and send the consents
- [x] T061 [P] [US6] (OQ-1, recommended option) Write failing tests in `packages/cms-components/src/components/ContactForm.test.tsx` and `storefront/test/contact-form/contact-form-route.test.ts`: with `newsletter` present and the opt-in on, the contact form renders the applicable definitions instead of its own marketing label, posts `consents`, and the route subscribes with those codes, `language` and `source: 'cms-block'`; a refusal still answers `sent` and logs; with `newsletter` absent the form keeps its own marketing label and subscribes nobody
- [x] T062 [US6] (OQ-1) Implement the contact-form change in `packages/cms-components/src/components/ContactForm.tsx` (declare the `newsletter-consents` request for `cms.ContactForm` when its opt-in is on, in `packages/cms-components/src/utils/block-data.ts`)
- [x] T063 [US6] (OQ-1) Implement the route change in `storefront/app/forms/contact/route.ts`
- [x] T064 [P] [US6] Add the storefront strings (en + pl) to `storefront/lib/i18n/messages/content.ts`, `account.ts` and the auth messages file; run `storefront/test/auth/auth-pages-i18n.test.tsx` and `storefront/test/account/i18n/account-pages.test.tsx`

### Retire the CMS consent block and the `cms` dependency (research R-14)

- [x] T065 [US6] Write a failing assertion in `packages/modules/newsletter/src/backend/manifest.test.ts` that `manifest.dependencies` excludes `cms` and that `registerModule` resolves no `cmsBlockSeedPort`; write a failing integration test in `backend/test/integration/newsletter/cms-off.test.ts` that with `cms` switched off `newsletter` stays present and `GET /api/v1/newsletter/consents` answers 200
- [x] T066 [US6] Remove the seed call from `packages/modules/newsletter/src/backend/index.ts`, delete `packages/modules/newsletter/src/backend/services/consent-block-seeder.ts`, drop `cms` from `dependencies` (and the comment justifying it) in `packages/modules/newsletter/src/manifest.ts`
- [x] T067 [US6] Delete `backend/test/unit/newsletter/consent-block-seeder.test.ts` and its entry in `backend/scripts/ledgers/test-ownership/newsletter.ts` (delete the shard if it becomes empty); grep `backend/test/**` for `consent-block-seeder`, `ensureNewsletterConsentBlock`, `NEWSLETTER_CONSENT_BLOCK_CODE` and `newsletter_consent`, and rewrite `backend/test/integration/newsletter/consent-block-channel-bindings.test.ts` / `backend/test/integration/cms/seeded-content-renders.test.ts` to stop asserting the seed (existing blocks stay — D4)

### Close-out for MR B

- [x] T068 [P] [US3] Document the block's consent selection, ordering, footnote, the no-JS behaviour and the upgrade consequence (wording becomes the default definition until reviewed; legacy label conversion) in `packages/modules/newsletter/docs/newsletter.md` and the Polish twin
- [x] T069 Regenerate `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; commit artefacts and `pnpm-lock.yaml`
- [x] T070 Write `.changeset/194-b-cms-components-newsletter-consents.md` (minor: `newsletter.Signup` props, block-data kind, contact-form opt-in), `.changeset/194-b-page-builder-admin-consent-picker.md` (minor), `.changeset/194-b-cms-newsletter-signup-fields.md` (`@endora-commerce/mod-cms` patch), `.changeset/194-b-newsletter-surfaces.md` (`@endora-commerce/mod-newsletter` minor: `cms` dependency dropped, CMS consent block no longer seeded, `translatable` change) — *done per the one-MR ruling as one changeset per package: `194-cms-components-newsletter-consents.md`, `194-page-builder-admin-consent-picker.md`, `194-cms-newsletter-signup-fields.md`, `194-i18n-newsletter-consent-picker.md` (`@endora-commerce/mod-i18n` patch: the picker's `core` strings), and A's two files renamed and extended to `194-contracts-newsletter-consents.md` / `196-newsletter-consents.md`*
- [ ] T071 MR B gate: typecheck, lint, `pnpm --filter '!backend' run test` (cms-components, page-builder-admin, storefront), `pnpm --filter admin exec vitest run test/page-builder-admin`, `test:unit:fast`, T065/T067 backend files locally, `check:port-dependencies`, `check:module-boundary`; walk quickstart § After MR B — *automated half green 2026-12-02 (typecheck, lint, package suites, storefront, admin, `test:unit:fast`, newsletter + cms contract/integration on the test Postgres, every `check:*` of `quality.yml`); the manual quickstart walk is not done yet, so the task stays open*

**Checkpoint (MR B mergeable)**: all first-party surfaces send codes; nothing is refused server-side yet.

---

# MR C — Enforcement and evidence

Branch `feat/194-c-consent-enforcement` off `origin/master` **after B merged**. Ends with: the server
is authoritative (US1), evidence in admin and CSV (US4), withdrawal and erasure (US5). Changeset:
`@endora-commerce/mod-newsletter` minor with an upgrade note.

## Phase 6: User Story 1 — the server refuses a signup that lacks a required consent (P1, MR C) 🎯 core defect

**Goal**: FR-007 – FR-013, FR-023.
**Independent Test**: quickstart § After MR C, step 1.

### Tests for User Story 1

- [x] T072 [P] [US1] Write failing contract tests in `backend/test/contract/newsletter/routes.storefront.contract.test.ts` for US1-1 – US1-6: refusals are `422 NEWSLETTER_CONSENT_REQUIRED` with `details.missingConsentCodes` in definition order and leave no subscriber, record, audit entry, outbox row, `newsletter.subscribed.v1` event or confirmation mail; the accepted call stores one record per given applicable code with the `pl-PL` text, `pl-PL`, `granted_at`, source; stray `text` ignored; unknown/inactive/other-channel codes ignored; no required definition ⇒ accepted with no records
- [x] T073 [P] [US1] Write failing contract tests in `backend/test/contract/newsletter/routes.self.contract.test.ts`: the same refusal on `POST /api/v1/me/newsletter/subscribe`, channel = the request's resolved channel, records carry source `account` (US6-4)
- [x] T074 [P] [US1] Write failing contract tests in `backend/test/contract/newsletter/routes.admin.contract.test.ts` for FR-023: no enforcement; given codes recorded with source `admin` (when `source: 'admin'`) else `api`, platform default language; `consentAt` set only when ≥ 1 code recorded
- [x] T075 [P] [US1] Write failing integration tests in `backend/test/integration/newsletter/subscribe.test.ts`: `consentAt` = grant time of the latest submission that recorded ≥ 1 consent and unchanged by one that recorded none (FR-012); a re-subscribe appends records and keeps earlier ones; double opt-in writes records while pending and confirming changes neither records nor `consentAt` (FR-013); the language fallback stores the default-language text and language; `first_granted_at` is stamped and a later definition delete is refused (FR-002)
- [x] T076 [P] [US1] Extend the sentinel tests in `packages/modules/newsletter/src/backend/commands/subscriber-commands.test.ts` for subscribe/resubscribe: `after` = `{ status, source, consentSource, consentCodes }`, no text, language, e-mail or tenant anchor (`expectNoAuditValues`, FR-011)

### Implementation for User Story 1

- [x] T077 [US1] Extend `SubscribeInput` and `subscribe()` in `packages/modules/newsletter/src/backend/services/subscriber.service.ts`: resolve the consent channel (explicit, else system default), call `NewsletterConsentCatalog.resolveSubmission`, throw `422 NEWSLETTER_CONSENT_REQUIRED` with `{ missingConsentCodes }` before the Command when `enforce`, pass `consents` in the plan
- [x] T078 [US1] Extend `SubscribeSubscriberPlan` and the Command in `packages/modules/newsletter/src/backend/commands/subscribe-subscriber.command.ts`: insert the records, set `consentAt` iff ≥ 1 grant (drop `consentAt ??=`), stamp `first_granted_at`, record `consentSource`/`consentCodes`; remove `consentAt ??=` from `packages/modules/newsletter/src/backend/commands/confirm-subscriber.command.ts`
- [x] T079 [US1] Pass codes, language and source per research R-7 from `packages/modules/newsletter/src/backend/routes.storefront.ts`, `routes.self.ts` (+ `services/self.service.ts`, channel from `getResolvedChannel()`) and `routes.admin.ts` (`enforce: false`)
- [x] T080 [US1] Add the refusal sentence keys' final wording check: `errors.NEWSLETTER_CONSENT_REQUIRED` in `packages/modules/newsletter/i18n/{en,pl}.json` renders through the envelope (assert in `backend/test/integration/newsletter/refusal-codes.test.ts`)
- [x] T081 [US1] Update every existing backend test that subscribes without codes to send `consents: ['newsletter_marketing']`: `backend/test/contract/newsletter/{routes.storefront,routes.self,subscriber-commands,admin-subscribers-paging-ties,subscriber-attribution,routes.admin}.contract.test.ts`, `backend/test/integration/newsletter/{subscribe,hookable-actions,cms-block-subscribe,automation-enrolment,automation-enrolment-off-state,off-state,suppression-events,self,campaign-*}.test.ts`, `backend/test/integration/tenancy/{scoped-empty-explains-itself,customer-scoped-allowed-set-predicate}.test.ts`, `backend/test/integration/_admin_surfaces/batch-eleven-palette-off-state.test.ts`, `backend/test/contract/inventory/availability-notification-attribution.test.ts` (re-grep `newsletter/subscribe` and `\.subscribe(` first; the list is a starting point, not a ledger)

## Phase 7: User Story 4 — an operator sees and exports what each subscriber consented to (P2, MR C)

**Goal**: FR-022, FR-024, FR-031.
**Independent Test**: quickstart § After MR C, steps 3–4.

### Tests for User Story 4

- [x] T082 [P] [US4] Write failing contract tests in `backend/test/contract/newsletter/routes.admin.contract.test.ts`: detail carries `consents` newest first with text, language, grant time, source, withdrawal, and `consentWithoutRecords` for a pre-feature subscriber with `consentAt` and no records (US4-2); `?missingConsent=<code>` lists subscribers with no non-withdrawn record of the code, on list and export (FR-024); the CSV keeps the first eight columns and appends `consents` as a JSON array without text (FR-022)
- [x] T083 [P] [US4] Write a failing cross-tenant test in `backend/test/integration/tenancy/newsletter-consent-records-scope.test.ts`: a sales representative out of the subscriber's Organization reach gets 404 on the detail (indistinguishable from missing) and no records through any route (FR-031, Principle XI)
- [x] T084 [P] [US4] Write failing admin tests in `admin/test/modules/newsletter/SubscriberDetailPage.test.tsx` (records rendered with `InlineRich`, links visible, type/source labels, withdrawn shown, legacy notice, no invented records) and extend `admin/test/modules/newsletter/` with a `SubscribersPage` test for the row link and the "Missing consent" filter (passed to list and export URL)

### Implementation for User Story 4

- [x] T085 [US4] Extend `packages/modules/newsletter/src/backend/services/subscriber-admin.service.ts` (`getDetail` records + flag, `buildWhere` `missingConsent` subquery on the module's own table, CSV column from `NEWSLETTER_SUBSCRIBER_CSV_COLUMNS`) and the query parsing in `routes.admin.ts`
- [x] T086 [US4] Implement `packages/modules/newsletter/src/admin/pages/SubscriberDetailPage.tsx`, register `/newsletter/subscribers/:id` (read) in `packages/modules/newsletter/src/admin/index.ts`, add the row link and filter to `packages/modules/newsletter/src/admin/pages/SubscribersPage.tsx`, keys in `packages/modules/newsletter/i18n/{en,pl}.json`

## Phase 8: User Story 5 — unsubscribing withdraws; erasure removes (P2, MR C)

**Goal**: FR-027 – FR-030.
**Independent Test**: quickstart § After MR C, steps 3, 5, 7, 8.

### Tests for User Story 5

- [x] T087 [P] [US5] Write failing integration tests in `backend/test/integration/newsletter/consent-withdrawal.test.ts`: token, account and admin unsubscribe each set one shared `withdrawn_at` (= `unsubscribedAt`) on every open record and keep the rows (US5-1); a repeated unsubscribe changes nothing (US5-2); bounce/complaint suppression and deactivate do not withdraw; delete leaves no record and keeps the address suppressed (US5-3)
- [x] T088 [P] [US5] Extend sentinel tests in `packages/modules/newsletter/src/backend/commands/subscriber-commands.test.ts` for unsubscribe (`withdrawnConsentCount`) and delete (`consentRecordCount`), and write `packages/modules/newsletter/src/backend/commands/erase-subscribers-for-account.command.test.ts` (deletes the account's subscribers, records and tag links; writes the suppression row; `skipAudit` when none; after = counts only) — *the `erase_for_account` sentinels live in `subscriber-commands.test.ts` beside the other subscriber Commands, reusing its in-memory harness, rather than in a separate `erase-subscribers-for-account.command.test.ts`*
- [x] T089 [P] [US5] Write failing integration tests in `backend/test/integration/newsletter/anonymisation-erasure.test.ts`: anonymising the owning account (`customer-account-anonymize` Command) erases the subscriber and its records within the sweep step and keeps the address suppressed (US5-4); an anonymisation while `newsletter` is off is erased by the next maintenance tick after it is back on; the tick erases subscribers of accounts that no longer resolve; an anonymous subscriber with the same address is untouched
- [x] T090 [P] [US5] Write failing unit tests for the maintenance job in `packages/modules/newsletter/src/backend/workers/newsletter-maintenance.test.ts`: absent module ⇒ no work; `hasWork()` false ⇒ no scope entered; work runs inside `enterSystemScope` with the named reason; scheduler upserted under a stable id, data-less, daily
- [x] T091 [P] [US5] Extend `packages/modules/newsletter/src/backend/merge/organization-merge-participant.test.ts`: a moved subscriber's consent records are unchanged and still attached (US5-5, FR-030)

### Implementation for User Story 5

- [x] T092 [US5] Withdraw in `packages/modules/newsletter/src/backend/commands/unsubscribe-subscriber.command.ts`; count and erase (FK cascade) in `packages/modules/newsletter/src/backend/commands/delete-subscriber.command.ts`
- [x] T093 [US5] Implement `packages/modules/newsletter/src/backend/commands/erase-subscribers-for-account.command.ts` and `packages/modules/newsletter/src/backend/services/erasure.service.ts` (`eraseForAccount` in `withSystemScope`, `hasWork`, keyset-paged `reconcile` over `customerAccountReadPort.findByIds`)
- [x] T094 [US5] Implement `packages/modules/newsletter/src/backend/workers/newsletter-maintenance.ts` (queue/scheduler `newsletter.maintenance`, daily) and wire it through `registerWorker` in `packages/modules/newsletter/src/backend/plugin.ts`; add `ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, …)` to `packages/modules/newsletter/src/backend/index.ts` — *the maintenance consumer is started in `index.ts` through `ctx.routes` + `ctx.worker` with the platform's `processRunsWorkers` / `moduleQueueRedis` (the `forms` wiring), not through `plugin.ts`'s `registerWorker` option, which is the same `ctx.worker` seam*

## Phase 9: Polish and close-out for MR C

- [x] T095 [P] Document evidence (subscriber detail, CSV `consents` column, missing-consent filter), withdrawal, erasure on deletion and anonymisation, and the reconciliation in `packages/modules/newsletter/docs/newsletter.md` + Polish twin; refresh the translation cache
- [x] T096 Regenerate `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`, the OpenAPI baseline; commit the artefacts
- [x] T097 Write `.changeset/194-c-newsletter-consent-enforcement.md` (`@endora-commerce/mod-newsletter` minor) with an upgrade note: public and account subscribe refuse without the required codes (`422 NEWSLETTER_CONSENT_REQUIRED`, `details.missingConsentCodes`); `consentAt` is now the latest recorded grant and stays null without one; the first maintenance tick erases subscribers of accounts anonymised before the upgrade; review the *not yet reviewed* default definition
- [ ] T098 MR C gate: typecheck, lint, `test:unit:fast`, `pnpm --filter '!backend' run test`, and — because D-198 keeps them off the PR — `pnpm --filter backend exec vitest run test/contract/newsletter test/integration/newsletter test/integration/tenancy test/integration/_admin_surfaces/batch-eleven-palette-off-state.test.ts test/contract/inventory/availability-notification-attribution.test.ts test/contract/kernel/openapi-baseline.test.ts` against `pnpm run dev:infra:test`; walk quickstart § After MR C — *automated half green 2026-12-02 (typecheck, lint, `test:unit:fast`, `pnpm --filter '!backend' --no-bail run test` apart from failures reproduced on the merge base, the full `pnpm --filter backend run test` on the test Postgres apart from the Meilisearch-dependent files and two boot health checks that fail identically on the merge base, every `check:*` of `quality.yml`); the manual quickstart walk is not done yet, so the task stays open*

### Review fixes (PR #2164)

- [x] T099 [US6] Contact form subscribes under its own subscriber source `cms-contact-form` again; `publicConsentSource` records its consents as `cms-block` — `storefront/test/contact-form/contact-form-route.test.ts`, `packages/modules/newsletter/src/backend/routes.storefront.test.ts`, `backend/test/contract/newsletter/routes.storefront.contract.test.ts`
- [x] T100 [US3] [US6] Required consents carry the visible `*` (aria-hidden) where the form requires them: `newsletter.Signup` and `NewsletterConsentList` (`required: 'browser'`); not on registration or the contact form, which go through without the newsletter — `packages/cms-components/src/components/NewsletterSignupForm.test.tsx`, `storefront/test/components/NewsletterConsentList.test.tsx`
- [x] T101 [US6] Contact form: a consent refusal leaves the message sent and tells the visitor they were not subscribed (`?contact=sent&newsletter=consent`, `{ status: 'sent', newsletter: 'consent' }`) — `storefront/test/contact-form/contact-form-route.test.ts`, `packages/cms-components/src/components/ContactForm{,.client}.test.tsx`, `storefront/test/lib/contact-form-text.test.ts`
- [x] T102 [US1] Public subscribe checks the consents against the resolved request channel, never `body.channelCode` (Principle XII) — `backend/test/contract/newsletter/routes.storefront.contract.test.ts`
- [x] T103 [US2] Consent text falls back to `en-US` before an arbitrary language when neither the requested nor the default language has text — `packages/modules/newsletter/src/backend/services/consent-catalog.service.test.ts`
- [x] T104 [US6] Reusable signup form: a consent refusal comes back to the form's page with the missing boxes marked — `storefront/test/content/newsletter.test.tsx`

---

## Dependencies & execution order

- **MR order**: A → B → C. C must not merge before B (research R-13). B is blocked on the OQ-1 answer
  for T061–T063 only.
- **Within A**: T001 → T002–T004 → T005–T009 → T010–T016 → US2 (T017–T037) → T038.
- **Within B**: US3 (T039–T052) and US6 (T053–T064) can proceed in parallel once T045/T046/T051 exist;
  T065–T067 are independent of both; T068–T071 last.
- **Within C**: US1 (T072–T081) first — US4 and US5 assume records are written; US4 (T082–T086) and
  US5 (T087–T094) in parallel; T095–T098 last.
- **Story dependencies**: US2 ← foundational; US3, US6 ← US2 (public read); US1 ← US2 + surfaces (B);
  US4, US5 ← US1.

## Parallel examples

```text
# MR A, after T004:
T005 consent-schema.test.ts | T010 manifest.test.ts | T012 consent-text.test.ts | T014 consent-catalog.service.test.ts
# MR A, US2 tests:
T017 consent-definition.commands.test.ts | T018 consents-admin.contract.test.ts | T019 consents-public.contract.test.ts | T028 ConsentsPage.test.tsx | T029 ConsentEditorPage.test.tsx
# MR B:
T039 block-data.test.ts | T040 NewsletterSignupForm.test.tsx | T043 subscribe-route.test.ts | T044 newsletter-pickers.test.tsx | T053 register… | T054 account…
# MR C:
T072 | T073 | T074 | T075 | T076, then T082–T084 with T087–T091
```

## Implementation strategy

- **MVP of value** is A + B + C together for the core defect (US1); A alone is the smallest
  shippable increment (US2). Validate each MR with its quickstart section before opening the next.
- Commit per task group; never commit straight to `master`; no AI trailers (AGENTS.md).

## FR coverage (every FR traces to a test)

| FR | Tests |
| --- | --- |
| FR-001 | T002, T012, T017, T018, T029 |
| FR-002 | T005, T017, T028, T075 |
| FR-003 | T014, T016, T019, T102 |
| FR-004 | T019, T103 |
| FR-005 | T021, T051 (tag), T039 |
| FR-006 | T005, T028 |
| FR-007 | T002, T020, T043 |
| FR-008 | T014, T072, T073 |
| FR-009 | T002, T014, T072 |
| FR-010 | T072, T075, T099 |
| FR-011 | T076 |
| FR-012 | T074, T075 |
| FR-013 | T075 |
| FR-014 | T040, T041, T044 |
| FR-015 | T040, T044 |
| FR-016 | T040 |
| FR-017 | T040, T042, T043 |
| FR-018 | T040 |
| FR-019 | T053, T054, T055, T061, T100, T101, T104 |
| FR-020 | T041 |
| FR-021 | T029, T040, T044 |
| FR-022 | T082, T084 |
| FR-023 | T014, T074 |
| FR-024 | T082, T084 |
| FR-025 | T018, T028, T033, T034 |
| FR-026 | T017 |
| FR-027 | T087, T088 |
| FR-028 | T005, T087, T088 |
| FR-029 | T088, T089, T090 |
| FR-030 | T091 |
| FR-031 | T083 |
