# Implementation Plan: Newsletter Signup with Multiple Consents

**Branch**: `feat/196-newsletter-consents` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/196-newsletter-consents/spec.md` (all clarifications
resolved; FR-023 and FR-024 carry owner rulings of 2026-12-02).

## Summary

The newsletter module gains **consent definitions** — operator-managed, platform-global, optionally
bound to sales channels through the sanctioned membership bridge — and **subscriber consent records**,
a per-grant snapshot of the text actually shown. The public and account subscribe endpoints accept the
ticked codes plus the page language, resolve the applicable and required sets for the request's channel
on the server, refuse a missing required code with `422 NEWSLETTER_CONSENT_REQUIRED` before any write,
and record each given code inside the existing subscribe Command. Unsubscribing withdraws, deleting and
account anonymisation erase. Every first-party signup surface (the `newsletter.Signup` block,
registration, the account page, the reusable form, the contact form's opt-in) renders the definitions
fetched from a new public read and sends codes; the block gains an ordered selection and a footnote, and
its legacy `consentLabel` is kept but no longer rendered. A seeded, required `newsletter_marketing`
definition keeps every existing block working on upgrade.

Delivery is three merge requests, **A → B → C** (research R-13): A definitions, B surfaces that send
codes, C server enforcement and evidence — so the required default never refuses a surface that does
not yet send codes.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.17 (backend), React 19 (admin, storefront,
cms-components)
**Primary Dependencies**: Existing stack only; no new runtime, dev or workspace dependency — the newsletter admin layer gains a derived peer edge on the existing workspace package `@endora-commerce/cms-components` (rendered by `manifests:generate`, precedent: `forms` admin)
**Storage**: PostgreSQL — three `newsletter`-owned tables (`newsletter_consent_definitions`,
`sales_channel_newsletter_consent_definitions`, `newsletter_subscriber_consents`) in one `newsletter`
migration; no Redis cache; storefront Next Data Cache tag `newsletter:consents`
**Testing**: Vitest — co-located package tests (`packages/**/src/**/*.test.ts(x)`), backend contract and
integration suites (`backend/test/{contract,integration}/newsletter/`), storefront and admin suites
**Target Platform**: Linux server (backend), browsers (admin SPA, storefront SSR)
**Project Type**: Web application monorepo (backend + admin + storefront + workspace packages)
**Performance Goals**: subscribe adds ≤ 2 indexed reads (definitions, membership) and one batched insert;
public read cached 60 s per channel+language on the storefront
**Constraints**: no-JS parity (FR-017); server-authoritative consent (D2); module off ⇒ absent (XVII)
**Scale/Scope**: definitions in the tens; records grow linearly with signups (one row per given code)

## Constitution Check

*GATE: passed before Phase 0, re-checked after Phase 1 (below). Constitution 4.9.0.*

| # | Principle | Verdict | How this plan complies |
| --- | --- | --- | --- |
| I | Modular architecture (NN) | PASS | All new tables, entities, routes, Commands, i18n and tests are `newsletter`'s. The block code stays in `cms-components` (declared by `newsletter`, as today); `cms` admin and `page-builder-admin` gain a picker on the existing override path. No foreign table is read or written; `customer_accounts` is reached through `customerAccountReadPort` and the anonymisation **event**; channels through `SalesChannelMembershipPort`; languages through `languageReadPort`. `newsletter` stays detachable — and becomes more so: the `cms` dependency is dropped (research R-14). |
| II | API-first | PASS | Every shape is in `contracts/newsletter-consents.contract.md` and lands in `@endora-commerce/contracts` in MR A before any route uses it. Request changes are optional members (compatible). The behaviour change (C refuses a public subscribe without required codes) is the spec's core fix, documented as an upgrade note in C's changeset; the OpenAPI baseline is regenerated in A and C. |
| III | TDD (NN) | PASS | `tasks.md` orders a failing test before every implementation task; every FR maps to a test (tasks.md § FR coverage). |
| IV | YAGNI & minimal dependencies | PASS | No new runtime dependency. No enforcement setting/flag (ordering replaces it, R-13). No backend cache. Reuses `InlineRichTextEditor`, `InlineRich`, `SalesChannelPicker`, `ReorderControls`, `StorefrontRevalidator`, the block-data mechanism. |
| V | TypeScript everywhere | PASS | — |
| VI | Naming conventions (NN) | PASS | Tables `newsletter_*` / `sales_channel_*`; migration scaffolded by `migration:new --module newsletter` (class tail starts `Newsletter…`); Commands dot-namespaced `newsletter_consent_definition.*`, `newsletter_subscriber.*`; error codes `NEWSLETTER_CONSENT_*`. |
| VII | SEO, performance & discoverability | PASS | Definitions are resolved server-side into the SSR HTML (block-data kind), so no-JS visitors and crawlers get the full form; no client fetch. |
| VIII | English-only (NN) | PASS | All artefacts and comments English. Polish exists only as bundle values, storefront message values, the docs' Polish twin and the seeded `pl-PL` string literal in the migration (literals are outside `check:language`). |
| IX | UI reuse | PASS | Admin screens built from `admin-kit` primitives (list page, `SalesChannelPicker`, `ReorderControls`, unsaved-changes prompt, `defineEnumLabels` for type/source labels). Storefront reuses the block's `InlineRich` and existing form styles. |
| X | Scalable queue consumers | PASS | The erasure reconciliation is a daily BullMQ Job Scheduler (`newsletter.maintenance`) on the `customers` sweep / `forms-maintenance` pattern: stable scheduler id, data-less job, presence and `hasWork` probed outside scope, work inside `enterSystemScope`; attached through the module's `registerWorker` (`ctx.worker`). |
| XI | Multi-tenant isolation (NN) | PASS | `NewsletterConsentDefinition` `@GlobalEntity` (configuration). `NewsletterSubscriberConsent` `@TransitivelyScoped('NewsletterSubscriber', 'subscriberId')` — no tenant key of its own, so a merge cannot stale it. Erasure crosses tenants only through `withSystemScope` / `enterSystemScope` with a named reason. Cross-tenant test: a record of an out-of-scope subscriber is unreadable and the detail answers 404 indistinguishably. No "no-organization" path is introduced (anonymous subscribers already exist and are unchanged). |
| XII | Sales-channel scoping (NN) | PASS | Bridge `sales_channel_newsletter_consent_definitions` registered with `emptyMeansEveryChannel: true`; written via `replaceChannelsForEntity` / `clearChannelsForEntity` with `{ em }`, read via `filterEntityIdsAvailableInChannel`. Every read resolves a concrete channel (explicit, else system default); a `null` never reaches the accessor. Cross-channel tests: a channel-A definition is neither shown nor required on B; an unresolvable channel code is refused as today (400). |
| XIII | Command Bus auditing (NN) | PASS | Every write is a Command with one entry: four definition Commands (A), the extended subscribe/resubscribe/unsubscribe/delete Commands and the new `erase_for_account` (C). Audit state per `audit-state.md`: codes, counts, field names; never text, language, e-mail or tenant anchor; sentinel tests and `NEWSLETTER_CONSENT_AUDIT_KEYS`. The migration seed is not a Command (a migration is not a domain write path). |
| XIV | Entity-agnostic extensibility | PASS (n/a) | Definitions are a domain feature, not "add a field to a host"; no bespoke columns on another module's entity. |
| XV | Untouched core & overlay | PASS | Core change delivered in core; hook data, outbox data and hookable action ids unchanged (contract-surface tiers respected). A deployment can still add behaviour through the existing subscribe hooks. |
| XVI | Command palette | PASS | New action `open-newsletter-consents` → `/newsletter/consents`, `newsletter:read`, `keywordsKey` for Polish; nav entry under section `newsletter`. The subscriber detail route is reached from the list (the module is already in the palette). |
| XVII | Operator-toggleable modules (NN) | PASS | Routes through `ctx.routes` (503 when off); subscriber and worker through `ctx.subscribe` / `ctx.worker`; the block-data kind is owner-skipped; storefront surfaces render nothing newsletter-related when absent; admin nav/palette filtered by the shell. Off-state tests extended. Dropping the `cms` dependency makes `newsletter` independent of `cms`' activation, which the spec's edge case requires (R-14). Off keeps every row. |

**Gate result: PASS. No violation; Complexity Tracking is empty.**

## Design overview

### Backend (`packages/modules/newsletter/src/backend/`)

| Concern | Where | Notes |
| --- | --- | --- |
| Entities | `entities/newsletter-consent-definition.entity.ts`, `entities/newsletter-subscriber-consent.entity.ts` | data-model §1, §3 |
| Migration | `src/migrations/<stamp>_newsletter_consents.ts` (scaffolded) | 3 tables + seed |
| Bridge registration | `index.ts` (`salesChannelBridges` export + `salesChannelBridgeRegistry.register`) | data-model §2 |
| Text normaliser | `services/consent-text.ts` | research R-1 |
| Catalog / resolver | `services/consent-catalog.service.ts` | research R-6 |
| Definitions admin service | `services/consent-definition.service.ts` | list (untranslated, channels), get, create/update/move/delete via Commands |
| Definition Commands | `commands/consent-definition.commands.ts`, `commands/consent-audit-state.ts` | contracts/commands-and-audit.md §1 |
| Routes | `routes.admin.ts` (consents CRUD, subscriber filter/detail/create), `routes.storefront.ts` (`GET /api/v1/newsletter/consents`, subscribe codes), `routes.self.ts` (codes) | |
| Subscribe path | `services/subscriber.service.ts`, `commands/subscribe-subscriber.command.ts`, `commands/confirm-subscriber.command.ts` | MR C |
| Withdrawal / erasure | `commands/unsubscribe-subscriber.command.ts`, `commands/delete-subscriber.command.ts`, `commands/erase-subscribers-for-account.command.ts`, `services/erasure.service.ts`, `workers/newsletter-maintenance.ts` | MR C |
| Evidence | `services/subscriber-admin.service.ts` (detail records, `missingConsent` filter, CSV column) | MR C |
| Revalidation | `index.ts` registers `newsletterStorefrontRevalidator` (the `forms` shape) | MR A |
| Ports read | `salesChannelMembershipPort`, `languageReadPort`, `customerAccountReadPort` (all via `lazyPort`) | `languages` added to `dependencies` only if `check:port-dependencies` does not find it in the closure; it is `nonDeactivatable`, so no consequence entry |

### Admin (`packages/modules/newsletter/src/admin/`)

- `pages/ConsentsPage.tsx` (list: code, type, required, active, channels, untranslated badges,
  *not yet reviewed* badge, reorder, delete-or-deactivate), `pages/ConsentEditorPage.tsx`
  (`/newsletter/consents/new`, `/newsletter/consents/:id`; per-language `InlineRichTextEditor` tabs,
  default language first and required; channel picker; reads router `state.prefillText` for FR-021).
- `pages/SubscriberDetailPage.tsx` (`/newsletter/subscribers/:id`): existing detail data + consent records
  newest first (code, type label, rendered text, language, granted, source label, withdrawn), and the
  "recorded on <date> without itemised text" notice (US4-2). `SubscribersPage.tsx`: row link to detail,
  "Missing consent" filter (select of definition codes).
- `index.ts`: routes, nav entry (`nav.consents.label`, weight 150), `api/newsletter-client.ts` methods,
  `lib/labels.ts` (`consentTypeLabels`, `consentSourceLabels` via `defineEnumLabels`).
- `manifest.ts`: palette action `open-newsletter-consents`; error codes; `blocks[0].translatable` edits
  (MR B); `dependencies` minus `cms` (MR B).

### Page builder (`packages/cms-components`, `packages/page-builder-admin`, `packages/modules/cms`)

- `cms-components/src/components/NewsletterSignupForm.tsx`, `schema/component-types.ts`,
  `utils/block-data.ts`, `components/option-parity.test.ts`; `components/ContactForm.tsx` (OQ-1).
- `page-builder-admin/src/chrome/NewsletterPickers.tsx`: `createNewsletterConsentCodeField`,
  `NewsletterLegacyConsentLabelNotice`.
- `modules/cms/src/admin/components/NewsletterSignupFields.tsx`: wires both.

### Storefront

`app/newsletter/subscribe/route.ts`, `lib/api/newsletter.ts`, `lib/page-builder/block-data.ts`,
`components/newsletter/NewsletterConsent.tsx` (+ a small client helper), `NewsletterSignup.tsx`,
`app/(auth)/register-customer/page.tsx`, `app/(account)/newsletter/page.tsx`, the account landing
notice, `app/forms/contact/route.ts` (OQ-1), `lib/i18n/messages/{content,account,auth}.ts`.

### Cross-cutting checklist

- **Admin permissions**: no new code; `newsletter:read` for list/detail/consents reads,
  `newsletter:write` for every write route and the editor's *new* route. Route literals match the
  manifest (`module-admin-surfaces.md` § Admin permissions).
- **Command palette**: `open-newsletter-consents`, icon `Inbox` (in `KnownIconNameSchema`), `targetRoute`
  without query; `palette-coverage.test.ts` and `registered-bundles-shape.test.ts` run.
- **i18n**: newsletter bundle `en` + `pl` for nav, palette (label, description, keywords), screens,
  enum labels, errors, block field labels; storefront messages `en` + `pl`; no hard-coded admin literals
  (`i18n:hardcoded` ratchet).
- **Settings**: none added (no secret, no knob; the required flag lives on the definition).
- **Auditing**: contracts/commands-and-audit.md.
- **Tenancy**: data-model §1, §3; cross-tenant test.
- **Cache invalidation**: storefront tag drop after definition Commands; no backend cache, so no
  lifecycle pub/sub subscriber is needed.
- **Docs**: `packages/modules/newsletter/docs/newsletter.md` (Consents screen, how the block chooses and
  orders consents, evidence/CSV, withdrawal/erasure, upgrade consequence of D4) + Polish twin
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/newsletter.md` per
  `docs/docs/contributing/documentation-i18n.md`; `composer:generate` after docs changes
  (`module-documentation.md` item 3).

## MR split (independently mergeable, in order)

> **Owner ruling 2026-12-02 — delivered as ONE merge request** (branch `feat/196-newsletter-consents`).
> The A → B → C slices below remain the *implementation order* inside that MR (B's surfaces must send
> codes before C's enforcement is switched on), but they are not merged separately: the feature only
> works once all three are in, and one MR is easier to test end to end. Per-slice branch names and
> per-slice changesets collapse into this branch and one changeset per package (highest bump wins).


| MR | Content | Ends green with | Changesets |
| --- | --- | --- | --- |
| **A — Definitions** | contracts (all of contracts/newsletter-consents.contract.md); migration + entities + bridge; normaliser, catalog, definition service + Commands + admin routes; public `GET /api/v1/newsletter/consents`; request schemas accept and ignore `consents`/`language`; revalidator; Consents admin screens, nav, palette, i18n; docs section "Consents" | Consents CRUD works; public read serves the seeded default; no subscribe behaviour change | `@endora-commerce/contracts` minor; `@endora-commerce/mod-newsletter` minor |
| **B — Surfaces send codes** | block (`consents`, `footnote`, legacy label, per-checkbox errors, no-JS `missing`), block-data kind, picker + notices, storefront handler (codes, 422 mapping), registration, account page, reusable form, contact-form opt-in (OQ-1), retire the CMS consent block seed, drop `cms` dependency; docs (block) | Every first-party surface renders definitions and sends codes; browsers require the required set; server still accepts anything | `@endora-commerce/cms-components` minor; `@endora-commerce/page-builder-admin` minor; `@endora-commerce/mod-cms` patch; `@endora-commerce/mod-newsletter` minor (dependency drop, seed removal, `translatable`) |
| **C — Enforcement & evidence** | resolver in subscribe/self/admin create; 422 refusal; records; `consentAt`/confirm semantics; `first_granted_at`; withdrawal; delete erasure; anonymisation subscriber + reconciliation worker; subscriber detail page, `missingConsent` filter, CSV column; existing backend tests updated to send codes; docs (evidence, GDPR, upgrade note) | Server is authoritative; all of US1, US4, US5 pass | `@endora-commerce/mod-newsletter` minor with an **upgrade note** (public/self subscribe now refuse without required codes; `consentAt` semantics; reconciliation erases subscribers of previously anonymised accounts) |

**Why A → B → C and not "B and C together"** — research R-13. C must not merge before B. All three
target one release; a release cut between A and C is harmless but ships a Consents screen whose
required flag is not yet enforced.

## Generated artefacts and traps (AGENTS.md § traps)

| When | Run | Commit |
| --- | --- | --- |
| A — new entities + migration | `pnpm --filter backend run composer:generate` | `backend/src/db/entities-registry.generated.ts`, `backend/src/db/migrations-registry.generated.ts` |
| A, B, C — manifest/admin/peer changes | `pnpm --filter backend run manifests:generate` **and** `pnpm install --lockfile-only` | `packages/modules/newsletter/package.json` (peer on `cms-components`), `admin/package.json` if touched, `pnpm-lock.yaml`, generated manifest index |
| A, C — HTTP shape changes | `UPDATE_OPENAPI_BASELINE=1 pnpm --filter backend exec vitest run test/contract/kernel/openapi-baseline.test.ts` | `backend/test/fixtures/openapi-baseline.json` |
| A, B, C — docs changed | `composer:generate` (module docs registry) | generated docs artefacts |
| A — admin routes | admin contribution registry regenerated by `composer:generate`; on conflict regenerate, never merge by hand (`module-admin-surfaces.md` last section) | |
| B — seeder deleted | grep `backend/test/**` for `consent-block-seeder`, `ensureNewsletterConsentBlock`, `NEWSLETTER_CONSENT_BLOCK_CODE`; remove the ledger entry in `backend/scripts/ledgers/test-ownership/newsletter.ts` | |
| C — behaviour change | the contract and integration suites are **not** run by a PR (D-198): run `backend/test/contract/newsletter/`, `backend/test/integration/newsletter/`, `backend/test/integration/tenancy/*`, `backend/test/integration/_admin_surfaces/batch-eleven-palette-off-state.test.ts`, `backend/test/contract/inventory/availability-notification-attribution.test.ts` locally against `dev:infra:test` | |
| every MR | file-count change moves recorded read sizes — leave drift inside the band alone (`check-estate.md`) | |

## Risks

1. **Existing backend tests subscribe without codes** (the files listed in tasks.md T081). C updates
   them to send `consents: ['newsletter_marketing']`; forgetting one reds `test:backend` on `master`
   after merge, not on the PR (D-198).
2. **Third-party API callers** of the public subscribe start receiving 422 in C. Intended; upgrade note.
3. **Contact-form opt-in (OQ-1)** silently stops subscribing after C unless B implements the recommended
   option or the owner chooses the alternative.
4. **Reconciliation backlog** (research R-10): first tick erases subscribers of accounts anonymised before
   the feature. Intended; release note.
5. **Dropping the `cms` dependency** changes activation behaviour (newsletter stays on when cms is off).
   Required by the spec; verify `check:port-dependencies` and the module-graph test.

## Project Structure

### Documentation (this feature)

```text
specs/196-newsletter-consents/
├── spec.md
├── checklists/requirements.md
├── plan.md                 # this file
├── research.md             # R-1 … R-17, OQ-1, OQ-2
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── newsletter-consents.contract.md
│   ├── storefront-and-block.md
│   └── commands-and-audit.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/{newsletter.ts, errors.ts, sales-channels.ts, storefront-cache-tags.ts}
packages/modules/newsletter/
├── src/manifest.ts
├── src/migrations/<stamp>_newsletter_consents.ts
├── src/backend/{index.ts, plugin.ts, routes.admin.ts, routes.storefront.ts, routes.self.ts}
├── src/backend/entities/{newsletter-consent-definition,newsletter-subscriber-consent}.entity.ts
├── src/backend/commands/{consent-definition.commands,consent-audit-state,erase-subscribers-for-account.command}.ts
├── src/backend/services/{consent-text,consent-catalog.service,consent-definition.service,erasure.service}.ts
├── src/backend/workers/newsletter-maintenance.ts
├── src/admin/pages/{ConsentsPage,ConsentEditorPage,SubscriberDetailPage}.tsx
├── i18n/{en,pl}.json
└── docs/newsletter.md
packages/cms-components/src/{components/NewsletterSignupForm.tsx, components/ContactForm.tsx, schema/component-types.ts, utils/block-data.ts}
packages/page-builder-admin/src/chrome/NewsletterPickers.tsx
packages/modules/cms/src/admin/components/NewsletterSignupFields.tsx
storefront/{app/newsletter/subscribe/route.ts, app/(auth)/register-customer/page.tsx, app/(account)/newsletter/page.tsx, app/forms/contact/route.ts, components/newsletter/*, lib/api/newsletter.ts, lib/page-builder/block-data.ts, lib/i18n/messages/*}
backend/test/{contract,integration}/newsletter/
docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/newsletter.md
```

**Structure Decision**: extend the existing `newsletter` module (D1); no new module — consents for the
newsletter are the newsletter's domain, and the forms module's consents stay separate (spec Out of
Scope).

## Complexity Tracking

*No entries. No constitution violation and no new runtime dependency.*

## Post-design Constitution re-check

Re-evaluated after data-model, contracts and research: unchanged — **PASS** on all seventeen principles.
The design points that touched a principle were resolved inside it: XII by registering an
`emptyMeansEveryChannel` bridge instead of a column (R-2); XVII by dropping the `cms` dependency the
spec's CMS-off edge case requires (R-14) and by a reconciliation instead of an activation hook (R-10).

## Handoff summary for `endora-commerce-dev`

- Implement **MR A**, then **B**, then **C**, each on its own branch off `origin/master` (worktree per
  AGENTS.md), each green on `typecheck`, `lint`, the targeted tests and the generated-artefact checks
  above, each with its changesets. Do not merge C before B.
- **OQ-1** (contact-form opt-in) resolved by owner ruling 2026-12-02: the recommended option. Tasks assume the
  recommended option.
- Normative inputs: `contracts/*.md`, `data-model.md`, research R-1 … R-17. Do not assign migration
  numbers; scaffold with `migration:new --module newsletter --name consents`.
- C changes behaviour every newsletter backend integration test depends on — run those suites locally
  (D-198 means the PR will not).
