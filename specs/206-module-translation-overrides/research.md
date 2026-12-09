# Research: Operator-editable module translations

Each decision is written as **decision → rationale → alternatives rejected**. A decision the owner
must take is marked with its OQ number and states the recommendation only; `spec.md`
§ *Clarifications — open owner questions* is where it is ruled. Measurements are taken on
`origin/master` at `fd92cc8193` (2026-12-09) and are to be re-measured, not decremented, by whoever
plans this feature.

Code read for this document:

- `packages/modules/_i18n/src/backend/index.ts`, `routes.admin.ts`,
  `services/i18n-service.ts`, `services/bundle-reconciler.ts`, `services/bundle-loader.ts`,
  `entities/translation-bundle.entity.ts`, `src/manifest.ts`
- `packages/admin-kit/src/i18n/TranslationProvider.tsx`, `resolver.ts`, `interpolate.ts`,
  `language-storage.ts`, `types.ts`
- `packages/contracts/src/admin-i18n.ts`, `platform-language.ts`, `modules.ts` (`i18n.bundlesDir`)
- `packages/platform/src/kernel/i18n/request-language.ts`, `error-translation.ts`,
  `error-envelope-options.ts`; `packages/platform/src/http/storefront-revalidator.ts`;
  `packages/platform/src/kernel/cache/in-process-cache-registry.ts`, `subscribe-when-ready.ts`,
  `shared-drop-marks.ts`
- `packages/modules/custom_fields/src/backend/services/custom-field-definitions-cache.ts` (the
  in-process cache + Redis channel + TTL fallback pattern)
- `packages/modules/admin_actions/src/backend/services/admin-actions-service.ts` (a cache of
  translated labels outside `_i18n`)
- `packages/modules/quote_requests/src/admin/plural.ts`, `storefront/lib/i18n/plural.ts`,
  `format.ts`, `messages.ts`, `messages/define.ts`, `storefront/app/api/revalidate/route.ts`
- `specs/conventions/module-i18n.md`, `overlay-modules.md`, `module-activation.md`,
  `module-admin-surfaces.md`, `contract-surface.md`, `audit-state.md`
- `docs/docs/contributing/documentation-i18n.md` § *Translation pins* (the pinned translation
  cache, see R0.6)

## R0 — Current state

### R0.1 Two catalogues, not one

The platform has **two independent message catalogues** today, and an operator layer has to sit on
top of both.

| | Platform catalogue (modules) | Storefront catalogue |
| --- | --- | --- |
| Source | `packages/modules/<id>/i18n/{en,pl}.json`, flat `key → string`, declared by `manifest.i18n.bundlesDir`; overlay modules ship their own the same way (`overlay-modules.md`, the `i18n/` row of its file table); installed packages too | `storefront/lib/i18n/messages/*.ts`, seven namespaces written through `defineMessages`, locales `en-US` / `pl-PL` |
| Runtime store | `translation_bundles` (one row per module × language, `entries jsonb`, `version` from a sequence), filled by the boot reconciler and by `module:install` | none: compiled into the Next.js build |
| Readers | the admin SPA (`GET /api/v1/admin/i18n/bundles`, the merged map of every module), and the backend's `I18nService.translate` — error envelopes, palette labels (`admin_actions`), global search labels (`admin_search`, `catalog`), contact-form and customer-notification prose (`cms`, `customer_notifications`) | server components (`tForLocale`) and **44 client components** that import the catalogue module |
| Size | 69 bundles, **18,233 keys** in English; `en.json` files total 1.24 MB, `pl.json` 1.32 MB; English gzips to 262 KB | ~**1,990 keys** per locale; 331 KB of source for both locales |
| Fallback | requested → `en` → `scope.key` placeholder (`resolver.ts`, `I18nService.translate`) | requested → `en-US` → the key (`tForLocale`); a missing Polish key is a `tsc` error (`defineMessages`) |

So "API messages" are not a third catalogue: every backend-translated reply is a key in a module
bundle, resolved by `I18nService.translate`. An override layer placed **inside** that resolver
covers the admin UI and every API message at once (spec FR-001, FR-002).

### R0.2 Message format today

- **Placeholders**: `{name}` (`\{(\w+)\}`), filled in one pass by three copies of the same
  function — `packages/admin-kit/src/i18n/interpolate.ts`, the private `interpolate` in
  `i18n-service.ts`, and `storefront/lib/i18n/format.ts`. A missing value leaves `{name}` visible.
  2,004 of the 18,233 platform keys carry at least one placeholder; on the storefront 474 lines do.
- **Plurals**: no engine. A counted sentence is keyed once per CLDR category —
  `<base>.one`, `.few`, `.many`, `.other` — and the form is chosen with `Intl.PluralRules`
  (`storefront/lib/i18n/plural.ts` `pluralKey`, `quote_requests/src/admin/plural.ts`
  `translatePlural`, plus ad-hoc `Intl.PluralRules` calls in at least fifteen admin files). A form
  a language does not use falls back to `.other`. 111 platform keys and 142 storefront lines
  carry a category suffix; one module spells it with an underscore instead
  (`carts`: `minicart.item_count_one` / `minicart.item_count_other`).
- **Markup**: none. **0 of 18,233** platform strings contain an HTML tag, and no admin or storefront
  component renders a translated string through `dangerouslySetInnerHTML` (grep of
  `packages/modules/*/src/admin`, `packages/admin-kit`, `packages/admin-shell`,
  `storefront/{app,components}`).
- **ICU MessageFormat**: no string uses `{x, plural, …}` or `{x, select, …}`; no ICU library is a
  dependency of any workspace member.

### R0.3 Caching today

- **Backend.** `I18nService` keeps one merged snapshot per language in process memory, but every
  `translate()` and every `getMergedBundleForLanguage()` first runs
  `select max("version") from translation_bundles where language_code = ?` to decide whether the
  snapshot is fresh. That makes the snapshot coherent across processes (a reload in one process
  bumps the sequence every other process sees) at the cost of **one database round trip per
  translated string** — an error envelope pays it once or twice, a palette rebuild once per action.
- **Derived caches outside `_i18n`.** `admin_actions` caches the translated palette per language
  and registers with the `InProcessCacheRegistry` with `invalidateOnModuleStateChange: true`; it is
  dropped on a module-state change, but nothing drops it when a translation changes except a restart.
- **Admin SPA.** `TranslationProvider` fetches the merged bundle for the operator's language, and
  for a non-English operator the English bundle as well — about 2.5 MB uncompressed per boot. The
  route sets no `ETag` or `Cache-Control`, and re-validates the 18,000-entry payload with
  `GetBundlesResponseSchema.parse` on every request. No Fastify compression plugin is registered,
  so whether the payload is gzipped depends on the reverse proxy in front of the instance
  ([NEEDS CLARIFICATION] for the planner: measure on a deployed instance).
- **Storefront.** The catalogue is static, so it has no cache to invalidate. Because `MESSAGES` is
  one object holding both locales, every client chunk that imports it carries the whole catalogue in
  both languages; that is an existing cost, not one this feature adds (R8.4).
- **Cross-process signalling** already has a standard shape: a per-process cache, a Redis channel
  `b2b:<module>:<thing>-changed` published after a commit and subscribed through
  `subscribeWhenReady`, a short TTL as the degraded-mode fallback when pub/sub is down, and a
  generation counter so a fill that raced an invalidation is not cached
  (`custom-field-definitions-cache.ts`). The storefront side has its own: the backend posts cache tags
  to `storefront/app/api/revalidate/route.ts` through `StorefrontRevalidator`
  (`STOREFRONT_BASE_URL` + `REVALIDATE_SECRET`).

### R0.4 What an operator can change today

Nothing in a bundle. `POST /api/v1/admin/i18n/reload` (`settings:write`) re-reads the files on disk,
so the only way to change wording is to edit a module's JSON — that is, to edit core, which
Principle XV forbids — or to ship a fork. Operator **content** (CMS pages, e-mail bodies, order
status names, setting labels) is already editable per language in its own module and is out of
scope here (`module-i18n.md`, *Four kinds of string*: this feature is about *platform prose* only).

### R0.5 Coverage diagnostic

`GET /api/v1/admin/i18n/coverage` (`settings:read`) already compares languages per module and
reports runtime fallbacks (`MissingKeyLogger`). It is the natural place to show "keys missing in
Polish" next to the override editor, and an override is also how an operator fills such a gap.

### R0.6 The pinned translation cache — and what it teaches

The translation cache that is "pinned" is the **documentation** one: `docs/translation-cache/<locale>/*.json`,
written by `pnpm --filter backend run docs:translations:pin`. A pin holds only the **sha256 of the
English source body** the Polish page was translated from (`hashSourceBody()` in
`backend/scripts/lib/docs-translation-cache.ts`); `check:docs-translations` reports a page whose
English moved since its pin as `stale-translation`. It was cut down to the hash in issue #671
because copying the content into the pin made it a second copy that went stale itself. It does not
cache UI messages at all.

It is the right model for the stale-override report: **record the hash of what the operator
translated from, never a copy of it**, and compare on every bundle change (R6).

## R1 — Owner of the feature: extend `_i18n` *(OQ-2)*

**Decision.** The override store, the editor API and the admin screen belong to `_i18n`. No new
module.

**Rationale.** `_i18n` owns `translation_bundles`, the merge, the per-language snapshot, the
resolver every API message goes through, the reconciler and the coverage diagnostic. An override is
one more layer of that same merge; the precedence must be decided in one place and cached in one
snapshot with one version. Principle I asks for domain ownership, and "what text does key K render
in language L" has exactly one owner. `_i18n` is non-deactivatable (its manifest says why), which is
right for the resolver; with no override rows the feature has no effect, so the editor does not need
an off switch of its own.

**Alternatives rejected.**

- *A new deactivatable `translation_overrides` module publishing a port the resolver calls.* Every
  lookup — or every snapshot build — would cross a port into a module that may be off, and two
  modules would have to agree on cache versions. It buys an operator "switch every override off at
  once", which a bulk revert or an export-then-delete gives without a second module. Kept as
  option B of OQ-2 in case the owner wants that switch.
- *The `settings` module.* Settings stores typed configuration values per code; a translation is
  not a setting, and the catalogue of keys is `_i18n`'s, not settings'.

## R2 — Scope of an override: the instance *(OQ-1)*

**Decision.** An override applies to the **whole instance**. The table is classified
**platform-global** (`@GlobalEntity()`, like `translation_bundles`).

**Rationale.** The request is "each instance adjusts the wording to its own". Principle XI makes the
Organization the tenant of *transacting customers*; wording of the platform is not data a buyer
organisation owns, and an org-scoped override would put a tenant filter and a per-organization
snapshot on the hottest path of every request for no stated need. Principle XII binds
*channel-scoped content* (catalogue visibility, promotions, prices); interface wording is not on its
list, so instance scope is not a XII violation.

**Alternatives rejected or deferred.**

- *Per sales channel* (Shopware's snippet set per sales-channel domain is the precedent, R9). A real
  need for a B2B channel and a B2C channel saying different things is plausible. It is **deferred**,
  not designed out: a later `sales_channel_id` column (nullable = instance) and one more layer between
  overlay and instance override is additive. Building it now would multiply snapshots by channels and
  force every backend `translate()` caller to know a channel, which an admin request does not have.
  OQ-1 option B.
- *Per organization.* Rejected: see the rationale; no requirement, high cost, and a tenant-owned
  wording table would also make the global audit screen subject to `audit-state.md`'s
  "names, never values" rule.

## R3 — Layers and precedence

**Decision.** For one key in one language the effective text is the first of, top down:

| # | Layer | Source | Who writes it |
| --- | --- | --- | --- |
| 4 | **Operator override** | `translation_overrides` row | an administrator, through a Command |
| 3 | **Overlay override** | `i18n/overrides/<namespace>.<lang>.json` of an overlay module of the deployment | the deployment's developer |
| 2 | *(reserved: language packs, R3.3)* | — | — |
| 1 | **Owner bundle** | the owning module's `i18n/<lang>.json` (or the storefront catalogue) | the module author |

and then the same chain in English (the 2026-09-01 translation policy: a missing Polish message falls
back to English), and then the existing placeholder. The operator layer is **on top**, which
confirms the requested order *module → overlay → operator* (OQ-7 asks the owner to confirm there is
no "locked by the deployment" case).

### R3.1 Keys contributed by modules and overlays

Already true and unchanged: an overlay module is an ordinary lifecycle participant with its own
`i18n/` bundles under its own namespace, reconciled into `translation_bundles` like a core module's.
Its keys appear in the editor with source "overlay `<id>`".

### R3.2 Overlay overrides of another module's keys

**Decision.** `manifest.i18n` gains an optional `overridesDir` (additive manifest field). The
directory holds `<namespace>.<lang>.json`, flat, where `<namespace>` is a module id as `translation_bundles`
stores it (`_i18n` for the chrome bundle, never its client alias `core`, so the alias keeps its one
home in `exposedBundleNamespace`) or `storefront` (R7). The reconciler loads them beside the bundles, keeps them out of the owner's
`translation_bundles` row (so the owner's defaults stay inspectable and revertible to), and the merge
lays them over layer 1. Only a module discovered as an **overlay** may declare it; a core workspace
module or an installed package declaring `overridesDir` is refused at composition, which is the same
ownership line `ctx.di.decorate` draws across owners (D-156.4 as narrowed by D-296, `overlay-modules.md`).
Two overlays overriding the same key is reported at boot (the error-code collision report is the
precedent) and resolved by dependency order, then id.

**Rationale.** It is the per-deployment way to ship wording without editing core (Principle XV) and
without a database seed, and it is what Magento's theme CSV and Symfony's application
`translations/` directory do over vendor bundles (R9).

**Alternatives rejected.** *An overlay decorating `adminI18nService`*: possible today, but it would
change API messages and not the admin bundle the SPA fetches, it is invisible to the editor, and it
is code where data suffices. *Letting any module override any other*: a core module rewording
another core module is a coupling nothing declares.

### R3.3 Language packs (layer 2) — not now

A package that ships translations of *other* modules' keys (Magento's language package) is what a
third language would need. `SupportedLanguageSchema` is the closed enum `['en', 'pl']`
(`platform-language.ts`) and a third language is "extended only by shipping a bundle and changing
this line", so a language pack is a separate feature. The layer number is reserved so that the
precedence table does not have to be renumbered. OQ-6.

## R4 — Message format: keep `{name}` and CLDR-suffixed keys; no ICU *(OQ-3)*

**Decision.** No new message syntax and **no new dependency**. The format becomes a written
contract of what exists:

- a **message** is a string with `{name}` placeholders;
- a **plural group** is a base key whose entries are `<base>.<category>` for CLDR categories
  (`zero`, `one`, `two`, `few`, `many`, `other`), selected with `Intl.PluralRules` on the `count`
  value; `.other` is mandatory and is the fallback for a category the bundle omits;
- the categories **required for a language** are `new Intl.PluralRules(lang).resolvedOptions().pluralCategories`
  — `en`: `one`, `other`; `pl`: `one`, `few`, `many`, `other` — which Node 22 and every supported
  browser ship with full ICU data.

The editor and the validator treat a plural group as **one unit** (one override row with one form
per category). Resolution expands it back to suffixed keys, so `pluralKey`, `translatePlural` and the
ad-hoc call sites keep working untouched. The `carts` underscore spelling is aligned to `.one` / `.other`
in the first phase so that the grouping rule has no second spelling.

**Rationale.** Principle IV: the shape already does what the requirement asks (correct Polish
plurals via CLDR), it is understood by three consumers, and an operator edits *forms as separate
fields* — which is how Shopify and WPML present plurals (R9) — rather than writing ICU syntax, where
one unbalanced brace breaks the message. Zero bytes are added to the admin or storefront client.

**Alternatives rejected.**

- *ICU MessageFormat 1 via `intl-messageformat` (FormatJS)* — a runtime dependency in three
  consumers (backend, admin, storefront client bundle), a migration of the ~250 suffixed plural
  entries and every plural call site, and an operator-facing syntax that is easy to break. Its real
  gain — `select` on gender and nested plurals — is not asked for. Revisit if a requirement for
  `select` appears.
- *`@messageformat/core` / MessageFormat 2* — same dependency cost; MF2's `Intl.MessageFormat` is
  not yet in the language, so adopting it now means adopting a polyfill. Revisit when it lands in
  Node and browsers.
- *gettext `.po` with `Plural-Forms`* — a format change for 18,000 keys, with plural rules written
  as C expressions per file instead of read from CLDR.

## R5 — Validation of an operator's edit

**Decision.** An edit is refused (422, with a code per finding) when:

1. **Unknown placeholder** — it uses a `{name}` the default does not offer. The offered set is the
   union of placeholders across the key's English and same-language defaults (for a plural group,
   across all forms) plus `count` for a plural group.
2. **Missing plural form** — a plural-group override lacks a category its language requires (R4).
3. **Markup** — it contains an HTML tag (`<` followed by a letter, `/` or `!`) (OQ-4).
4. **Empty** — an empty string (an operator who wants a key to say nothing asks for it; the platform
   does not render empty labels as a feature).
5. **Too long** — more than 2,000 characters (a sanity bound, not a copy budget).

and it is **accepted with a warning** when it omits a placeholder the default uses (legitimate:
Polish `one` often drops `{count}` — "Jeden produkt"), when it is more than twice the default's length
(the `check:text-budget` limits are about English source copy; the operator gets a hint, not a
refusal), or when a single-line default receives a line break.

**Rationale.** Rule 1 is what keeps `{oldName}` from rendering raw to a buyer. Rule 3: no default
carries markup and no consumer renders a translation as HTML (R0.2), so text is always text, and the
backend's translated strings also reach e-mails, where a tag in an override would be markup injection
if any renderer ever stopped escaping. Plain text keeps the escaping question out of every consumer.

**Alternatives rejected.** *Allow a whitelisted inline markup (bold, link)* — Shopify's `_html`
suffix is the precedent; it needs a sanitiser on every surface and a per-key opt-in in the module.
OQ-4 option B, later if asked. *Require every placeholder* — refuses correct Polish.

## R6 — Module upgrades: the stale-override report

**Decision.** Each override row records `base_hash`: the sha256 of the text **beneath** it (layers
1–3 for that key and language; for a plural group, of the canonical JSON of all forms) at the moment
it was saved — the docs pin model (R0.6). After every reconcile (boot, `module:install`,
`i18n:reload`, storefront catalogue refresh, R7.2) `_i18n` re-derives each override's **status**:

| Status | Condition | Effect |
| --- | --- | --- |
| `current` | the base hash matches | applied |
| `base_changed` | the key exists, the text beneath changed, placeholders still compatible | **applied**, flagged "needs review", shows old base vs new base |
| `incompatible` | the override now uses a placeholder the new default does not offer, or the key changed between message and plural group | **not applied** (the default renders), flagged |
| `orphaned` | the key is gone from its namespace, or the namespace's module is not installed | not applied (nothing reads it), kept, listed |

The editor lists the four as a filter, and the admin landing of the screen shows a count of the
non-current ones. "Mark reviewed" re-saves the base hash without changing the text (a Command). A
deleted orphan is a Command like any revert.

**Rationale.** WPML's "needs update" status (R9) is what operators of the reference systems rely on;
Magento's source-string keying has no such status and silently loses a translation when the English
changes. Applying a `base_changed` override keeps the operator's wording — which is what they asked
for — while `incompatible` falls back because rendering a raw `{oldName}` is worse than showing the
module's new wording.

**Translation keys and the contract surface.** A key is **not** added to the contract surface
(`contract-surface.md`): a key rename costs an instance a re-entered override, not a compile error
or a broken integration, and holding 18,000 keys to a deprecate-then-remove cycle would freeze copy
work. Two cheap mitigations instead: the report above, and an optional `i18n/renames.json`
(`{ "old.key": "new.key" }`) a module may ship so the reconciler moves overrides across a rename
(phase 3). A module's upgrade note mentions a renamed key only when the module knows it is commonly
overridden; that is advice, not a gate.

**Alternatives rejected.** *Freeze override on any base change* (stop applying): would undo the
operator's wording on every module typo fix. *Copy the default into the row* instead of a hash: the
pre-#671 docs pin mistake — a second copy that goes stale; the old base text the report shows is
taken from the audit entry of the save, not from the row.

## R7 — Key discovery

### R7.1 Platform keys: the runtime registry that already exists

**Decision.** The editor's catalogue is built from what `_i18n` already holds at runtime —
`translation_bundles` (layer 1) plus the loaded overlay override files (layer 3) — not from a
build-time artefact. For each `(namespace, key)` the catalogue derives: the default per language,
the source (owner module id; `overlay <id>` when layer 3 applies), the placeholder set, and the
shape (message or plural group, by the R4 grouping rule). The catalogue is computed once per bundle
version and held beside the merged snapshot.

**Rationale.** Installed packages arrive at runtime, not at our build; a generated catalogue would
miss exactly the modules an instance adds. `translation_bundles` is already complete and already
versioned.

**Alternatives rejected.** *A generated catalogue at build time* (`composer:generate`-style): misses
installed packages and overlays of another deployment, and adds a generated artefact to keep fresh
(AGENTS.md's last trap). *A per-key metadata sidecar* (description for translators, max length,
"where it appears" screenshot): useful, but nothing asks for it yet; additive later as
`i18n/<lang>.meta.json`.

### R7.2 Storefront keys: pulled from the running storefront

**Decision.** The storefront exposes its catalogue at `GET /api/i18n/catalogue` (a Route Handler
returning both locales and a content hash; the data is already public — it ships in the client
bundle). `_i18n` fetches it from `STOREFRONT_BASE_URL` (the URL `StorefrontRevalidator` already
uses) when the editor opens the storefront surface and the stored snapshot is older than a short TTL,
with `If-None-Match: <hash>` and the revalidator's timeout. It stores the result in a small table
`translation_catalogue_snapshots (surface, language, entries, hash, fetched_at)` so the editor, the
stale report and validation keep working while the storefront is unreachable. Storefront locales
(`en-US`, `pl-PL`) are mapped to platform languages with `supportedLanguageOf`.

**Rationale.** The storefront is a separately built and deployed app whose catalogue a deployment may
extend (theme namespaces, `messages.ts` header); the running storefront is the only source that is
always right for the instance. The backend already knows where it is.

**Alternatives rejected.** *Move the catalogue into a package the backend reads*: wrong for any
deployment whose storefront adds namespaces, and couples the backend build to the storefront's.
*Storefront pushes its catalogue at boot*: needs a storefront→backend credential that does not exist
today; the pull reuses what does. *Copy the storefront keys into `translation_bundles`*: would add
2,000 keys to every admin boot payload.

## R8 — Delivery, caching and invalidation

### R8.1 One write path, one signal

An override Command commits, then `_i18n` (a) bumps an **override revision** (a sequence, like
`translation_bundles_version_seq`), (b) publishes on the Redis channel
`b2b:_i18n:translations-changed` with `{ surface, namespace, language }`, (c) for a storefront-
surface change, posts the tag `i18n:storefront:<language>` through `StorefrontRevalidator`. Every
API and worker process subscribes through `subscribeWhenReady` and drops its snapshot for that
language; `_i18n` registers its snapshot with the `InProcessCacheRegistry` with
`invalidateOnModuleStateChange: true`, so an overlay switched on or off (layer 3 presence) and a
module install drop it too.

### R8.2 Backend: no database read per translated string

**Decision.** The snapshot's freshness is decided by the cached `(bundleVersion, overrideRevision)`
pair, invalidated by R8.1, with a TTL fallback of a few seconds while the subscriber is down (the
`custom_fields` cache uses 5 s) and a generation counter so a fill that raced an invalidation is not
cached. The `select max(version)` probe on every `translate()` goes. Overrides are merged into the
snapshot at build time, so a lookup stays one map read.

**Cost.** Build: one read of `translation_bundles` for the language (already done today) plus one
read of `translation_overrides` for the language (expected: tens to a few hundred rows). Per
translated string: zero round trips instead of one. Coherence: an edit is visible in every process as
soon as the pub/sub message lands, within the TTL in degraded mode. Derived caches — the palette in
`admin_actions` — drop on a platform event `i18n.translations.changed` that `_i18n` emits in each
process when it handles the channel message (they subscribe with `ctx.subscribe`; `_i18n` does not
learn who listens).

### R8.3 Admin SPA

**Decision.** The merged map the SPA fetches already includes the overrides (layer 3 and 4 merged
server-side, plural groups expanded to suffixed keys), so the SPA's resolver does not change. The
bundle route gains an `ETag` derived from `(language, bundleVersion, overrideRevision)` and
`Cache-Control: private, no-cache`, so a reload is a 304 instead of a 1.2–1.3 MB body per language;
the response stops being re-parsed with Zod on every request (it is parsed when the snapshot is
built). After a save the editor refetches the bundle for its own session; other open sessions pick
the change up on their next load — acceptable for wording, and a version poll is not worth its cost.

### R8.4 Storefront: server-side merge, a small delta to the client

**Decision.** A new public, cacheable endpoint `GET /api/v1/i18n/storefront-overrides?language=pl`
returns only the effective layer 3 + 4 entries for the storefront surface (expected: tens to a few
hundred entries; plural groups expanded). The storefront fetches it with `revalidate: 300` and the
tag `i18n:storefront:<language>`, merges it over the static catalogue in `tForLocale`'s server path,
and passes the same delta to client components through a provider in the root layout, so a client
component reads `catalogue[key]` under the delta. Pages stay SSR/SSG-capable (Principle VII); the
added SSR cost is one data-cache hit per render, and the RSC payload grows by the delta only.

**Invalidation.** The backend posts the tag after the Command commits (R8.1). With more than one
storefront replica behind a load balancer, the revalidate call reaches one replica and the others
refresh within the 300 s `revalidate` window — the same limitation every tag the platform posts has
today; it is stated in the editor ("storefront changes may take up to 5 minutes on every server").

**Existing cost noted, not fixed here.** 44 client components import the catalogue module, which
holds both locales; splitting it per locale would shrink every storefront page's JS and is worth a
separate issue. This feature must not make it worse: the delta travels as data, not as a second copy
of the catalogue.

### R8.5 API messages

Covered by R8.2: `I18nService.translate` is the resolver behind the error envelope
(`error-envelope-options.ts`), notifications and e-mail prose; once the snapshot includes layers 3–4
every API message honours an override with no change at any call site. Workers that send e-mails
subscribe to the same channel.

## R9 — Prior art

### Magento 2 (Adobe Commerce)

- **Sources and precedence.** Dictionaries are CSV files of `"source phrase","translation"`; a
  module ships `i18n/<locale>.csv`, a *language package* (`app/i18n/<vendor>/<pack>`) translates
  many modules, a *theme* ships its own `i18n/<locale>.csv`, and **inline translations** are stored
  in the database table `translation` (`string`, `translate`, `locale`, `store_id`). Applied in that
  order — module, language package, theme, database — later ones winning.
- **Operator editing.** *Translate Inline* (Stores → Configuration → Advanced → Developer): the
  operator turns it on, browses the storefront or admin, and edits a highlighted string in place;
  the edit is saved per **store view**.
- **Keys.** A phrase is keyed by its **English source text**, not an id; the same English in two
  contexts cannot diverge without a module context column, and editing the English source orphans
  every translation of it silently.
- **Variables.** Positional `%1`, `%2` (`__('Added %1 to cart', $name)`).
- **Plurals.** None in the phrase system; developers write separate phrases.
- **Performance.** The dictionary is cached per area/locale/theme/store in the `translate` cache
  type; storefront JS reads a compiled `js-translation.json` per locale produced at static-content
  deploy. An inline edit needs the translate cache (and full-page cache) flushed before it shows.

### WPML String Translation (WordPress)

- **Sources.** gettext strings from theme and plugin code (`__()`, `_x()` with a context, `_n()` for
  plurals), scanned from source or `.po` files, plus admin texts and options registered at runtime
  (`wpml_register_single_string`) under a *domain* and a *name*.
- **Store.** `icl_strings` (domain/context, name, original value, language) and
  `icl_string_translations` (string id, language, value, **status**, translator). A translation's
  status — not translated, complete, **needs update** — moves to *needs update* when the original
  string changes, which gives operators a review queue.
- **Variables.** printf placeholders (`%s`, `%1$s`, `%d`), positional for reordering.
- **Plurals.** gettext's model: a language declares `Plural-Forms` (count and a C expression) and a
  plural string has that many forms.
- **Performance.** Translations read from the database per request were slow on large sites; current
  versions write the database translations out to `.mo` files and load those, and the option to
  "look for strings while pages are rendered" (runtime auto-registration) is documented as a
  development-time tool because of its cost.

### Shopify (theme locale files) — included as the closest operator UX

- Theme locale JSON with nested keys; plural entries are objects keyed by CLDR category with a
  `count` variable; `{{ name }}` interpolation; keys ending in `_html` are not escaped.
- Merchants edit through **Edit default theme content**: search, per-key fields, plural forms shown
  as separate fields, revert to default; the edits are stored as overrides of the theme's defaults.

### Shopware 6 (snippets) — included as the closest data model

- Plugins ship JSON snippet files; the database table `snippet` holds overrides per **snippet set**
  (one set per locale, assigned per sales-channel domain); an `author` column tells plugin snippets
  from administrator edits.
- Administration → Settings → Snippets lists every key across sets with filters ("edited only",
  by author), inline editing and reset to default.

### Comparison and what we take

| Concern | Magento 2 | WPML | Shopify | Shopware 6 | This design |
| --- | --- | --- | --- | --- | --- |
| Key identity | source text | domain + name | key | key | **namespace + key** (exists) |
| Layering | module < pack < theme < DB | file < DB | default < override | file < DB set | **module < (pack) < overlay < operator** |
| Scope of an edit | store view | site (per language) | theme | snippet set → sales channel | **instance** (channel deferred, OQ-1) |
| Variables | `%1` | `%s` / `%1$s` | `{{ x }}` | `%x%` | `{x}` (exists) |
| Plurals | none | gettext Plural-Forms | CLDR categories as fields | Symfony interval syntax | **CLDR categories as fields** (exists) |
| Changed original | lost silently | *needs update* | — | — | **status report** (`base_changed`, `incompatible`, `orphaned`) |
| Markup | free | free | `_html` keys | free | **plain text** (OQ-4) |
| Edit UX | inline, on the page | string list | list + search | list + filters | **list + search + filters**, inline later |
| After an edit | flush caches by hand | `.mo` regeneration | automatic | cache clear | **automatic**: pub/sub + tag revalidation |

**Taken:** Magento's layered precedence and its "database on top"; WPML's stable key identity and
its *needs update* status; Shopify's per-form plural fields and revert; Shopware's single list with
"edited only" and source filters.

**Rejected:** Magento's source-text keys (the platform already has ids, and text keys lose
translations on every English edit); Magento-style **inline translation on the rendered page** for
the first phases — it needs every rendered string instrumented with its key in an editing mode on
both apps, and it is the most expensive piece for the least frequent task (OQ-8 lists it as a
possible later phase); WPML's runtime string auto-registration (a per-request cost to learn what the
catalogue already knows); free markup (R5).

## R10 — Admin surface, permissions, audit, presence

- **Screen.** `/settings/translations` in the admin shell's Settings area: a list of keys with
  search (key and text, both languages), filters (surface: admin & API / storefront; module; status:
  overridden, not overridden, missing in a language, `base_changed`, `incompatible`, `orphaned`;
  source: module / overlay), each row showing default and effective text per language. The editor
  is a side panel: one field per language (per plural category for a group), placeholder chips that
  insert `{name}`, a live preview with sample values, and for a plural group a preview at counts
  1, 2, 5, 12, 22 and 1.5. Revert per language. Built from admin-kit primitives (Principle IX) and
  the record list patterns; a designer pass is part of planning.
- **Search cost.** Server-side, over the in-memory catalogue (R7.1): ~36,000 (key, language) strings
  scanned per query is sub-millisecond-to-low-millisecond work; no Meilisearch index.
- **Permissions.** `translations:read` and `translations:write`, owned by `_i18n`, labelled in both
  bundles (`module-admin-surfaces.md`). The existing coverage (`settings:read`) and reload
  (`settings:write`) routes keep their codes. OQ-9.
- **Palette.** One action, "Translations" / "Tłumaczenia", `requiredPermission: translations:read`,
  keywords for "wording", "texts", "labels" in both bundles (Principle XVI).
- **Audit.** Commands `i18n.translation_override.set`, `.reverted`, `.reviewed`, and (phase 3)
  `.imported`; the table is platform-global, so `stateBefore` / `stateAfter` may carry the texts
  (`audit-state.md` restricts values only for tenant-scoped records). The before state is what the
  stale report shows as "translated from". Undo of a set is a revert to the before state.
- **Presence.** `_i18n` is non-deactivatable. Keys of a module that is off — on either axis — are
  not listed and not editable; its operator overrides are kept, inert, and return with the module
  (off is non-destructive, XVII). An overlay's override files apply only while that overlay is
  present. A hard-uninstalled module's overrides become `orphaned`, kept until deleted.
- **Concurrency.** Each row carries a `revision`; a save with a stale revision answers
  `VERSION_CONFLICT`.

## R11 — Import and export *(OQ-8)*

**Decision.** Phase 3: CSV export of the filtered list (`surface, namespace, key, form, language,
default, override, status`) and CSV import of the same shape as one Command per row inside one
batch, with a dry run that reports every R5 finding before anything is written. The codec already
exists in `import_export` (`services/csv-codec.ts`); planning decides whether it is published as a
port or moved to a shared package rather than copied.

**Rationale.** The realistic bulk case is a translation agency or a copywriter working in a
spreadsheet. CSV needs no dependency.

**Rejected.** *XLIFF*: an XML dependency and a format nobody has asked for; additive later if an
agency workflow requires it. *Import in the MVP*: a bulk write path doubles the validation surface
before the single-edit path has been used.

## R12 — Data model sketch (for the planner; no migration numbers)

`translation_overrides` — `@GlobalEntity()`, owned by `_i18n`, one migration in `_i18n`'s
`src/migrations/` scaffolded with `pnpm --filter backend run migration:new`:

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid PK | |
| `surface` | varchar(16) | `platform` (module bundles: admin UI and API) or `storefront` |
| `namespace` | varchar(64) | for `platform`, the module id as stored in `translation_bundles` (`_i18n`, not `core`); for `storefront`, the literal `storefront` (storefront keys are unique across its namespaces, `test/i18n/message-namespaces.test.ts`) |
| `key` | varchar(255) | the base key; for a plural group, without the category suffix |
| `language` | varchar(12) | a `SupportedLanguage` |
| `shape` | varchar(8) | `message` or `plural` |
| `forms` | jsonb | `{ "other": "…" }` for a message; `{ "one": …, "few": …, "many": …, "other": … }` for a group |
| `base_hash` | char(64) | R6 |
| `status` | varchar(16) | `current` / `base_changed` / `incompatible` / `orphaned`, re-derived on reconcile |
| `revision` | int | optimistic concurrency |
| `created_at`, `updated_at` | timestamptz | |
| `updated_by` | uuid null | admin user id |

Unique `(surface, namespace, key, language)`; index `(surface, language)` for the snapshot build.

`translation_catalogue_snapshots` — `@GlobalEntity()`: `surface`, `language`, `entries jsonb`,
`hash`, `fetched_at`; primary key `(surface, language)`. Holds the storefront catalogue (R7.2).

`manifest.i18n.overridesDir` — optional string, additive (`packages/contracts/src/modules.ts`).

## R13 — Checks and tests the plan must carry

- A deployment-scoped test: every overlay override names an existing key of its target namespace,
  with compatible placeholders and complete plural forms — the R5 rules applied at CI time to files.
- `check:bundle-pairing` and `registered-bundles-shape.test.ts` are unaffected (override files are
  not bundles); the overlay override files get a shape test beside them.
- The grouping rule (R4) gets a test over every registered bundle: no key is both a plain message and
  a group base; every group has `.other`. The `carts` underscore spelling is aligned first.
- Off-state tests (XVII): keys of an off module are absent from the list and refused by the write
  route; their overrides return on re-enable.
- A cross-process test of R8.1 (two compositions, one Redis): an edit in one is visible in the
  other's `translate()` without a restart.
- Storefront: a server component and a client component both render an override; the page still
  renders statically where it did.

## R14 — Preliminary Constitution Check

| Principle | Verdict | Where |
| --- | --- | --- |
| I Modular architecture (NN) | Pass — one owner (`_i18n`); overlays contribute through a declared manifest field; derived caches drop on an event, not by reaching into `_i18n` | R1, R3.2, R8.2 |
| II API-first | Pass — the editor, catalogue, storefront-delivery and bundle shapes go into `@endora-commerce/contracts` first | R7, R8 |
| III TDD (NN) | Planned — every FR traces to a test; R13 lists the non-obvious ones | R13 |
| IV Minimal dependencies | Pass — **no new dependency**; ICU rejected, CSV codec reused | R4, R11 |
| VII Performance | Pass — fewer database reads than today, conditional admin bundle, storefront stays SSR/SSG with a small delta | R8 |
| VIII English-only | Pass — artefacts in English; Polish appears only as example user-facing text | — |
| IX UI reuse | Pass — admin-kit list, filter and side-panel primitives; a designer pass during planning | R10 |
| XI Tenant isolation (NN) | Pass — platform-global table, justified as instance configuration with no organization path to bypass | R2 |
| XII Channel scoping (NN) | Pass — interface wording is not channel-bound content; a channel layer is reserved, not built | R2 |
| XIII Command Bus (NN) | Pass — every write is a Command with before/after text | R10 |
| XV Untouched core | Pass — the feature exists so that wording changes stop requiring core edits; overlays get a data seam | R3.2 |
| XVI Palette | Pass — one action, gated by `translations:read` | R10 |
| XVII Toggleable modules (NN) | Pass — off modules' keys hidden and refused, overrides kept and restored; overlay files follow overlay presence; `_i18n` stays non-deactivatable | R10 |

No Complexity Tracking entry is expected: no new runtime dependency, no new module, two new tables
in an existing module.
