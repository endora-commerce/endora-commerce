# Research: Operator-editable module translations

Each decision is written as **decision → rationale → alternatives rejected**. A decision the owner
must take is marked with its OQ number; `spec.md` § *Clarifications* records the rulings. Every
open question was ruled by the owner on 2026-12-09 (OQ-1 per sales channel and OQ-6 every selectable
language differ from the first draft's recommendation; the rest, OQ-4 B included, follow it),
and the sections below are written to the rulings. Measurements are taken on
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

## R1 — Owner of the feature: extend `_i18n` *(OQ-2 = A, owner 2026-12-09)*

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
  once", which a bulk revert or an export-then-delete gives without a second module.
- *The `settings` module.* Settings stores typed configuration values per code; a translation is
  not a setting, and the catalogue of keys is `_i18n`'s, not settings'.

## R2 — Scope of an override: instance, and per sales channel *(OQ-1, owner 2026-12-09)*

**Ruling.** Overrides exist at two scopes: the **instance** and **one sales channel**. A channel
override inherits from the instance override, which inherits from the default. The owner's
precedence: channel override → instance override → overlay → module → the same chain in English.

**Decision.** One table (R12) with a nullable `sales_channel_id`: `null` is the instance scope. The
table stays **platform-global** (`@GlobalEntity()`): a sales channel is a platform-global record, not
a tenant, and the channel id is a reference. Overlay override files (R3.2) are instance-scope only — a
deployment that needs per-channel wording in files is not a stated need, and channel ids differ per
instance, so a file could only name channel *codes*; that is additive later.

**Which texts are channel-scoped.** A key is not channel-scoped or channel-free by itself — the same
error sentence reaches an administrator and a buyer. The **reader** decides (spec FR-008):

| Reader | Channel step | Why |
| --- | --- | --- |
| Admin SPA (`GET /api/v1/admin/i18n/bundles`) | none — instance scope | the admin runs outside a channel; the resolver middleware falls back to the system default on admin paths only so that old screens keep working (`sales-channel-resolver.middleware.ts`, `strictAdmin`), which is not a channel the operator chose |
| Any reply on an `/api/v1/admin/*` path, or to an actor of kind `admin` | none | same; an operator must not see wording change with whichever channel the fallback picked |
| Reply to an anonymous, customer or API-key request on any other path | the request's resolved channel | R16 |
| Message composed outside a request for a record on a channel (order e-mail, customer notification, quote PDF) | the record's channel | the sender already resolves the rendering channel for language and branding (D-292) |
| Message to administrators (admin notifications, case 2 of `module-i18n.md`'s boundary) | none | many readers, no channel |
| Storefront catalogue | the page's resolved channel | R8.4 |

So an operator may set a channel override on any key; the editor says, on every key, that channel
wording reaches buyer-facing readers only. Marking keys as "admin-only" to hide the channel picker
was considered and rejected: no key carries that fact today, a prefix heuristic (`actions.*`,
`adminRoles.*`) would be wrong in both directions, and the result of a channel override on an admin
key is merely unused.

**Rationale.** Principle XII says a channel-scoped read resolves a concrete channel and fails closed;
here the channel is always the one the platform already resolved — never one taken from the
translation request — and a null channel means "instance", which is the *less* specific text, not a
cross-channel leak. Principle XI is unaffected: no organization axis.

**Alternatives rejected.**

- *Per organization.* Wording is not data a customer organization owns, and an org-scoped table would
  put a tenant filter and a per-organization snapshot on every translated string; it would also bring
  the global audit screen under `audit-state.md`'s "names, never values" rule.
- *Channel scope for the admin too* (the admin's "current channel"). There is no such operator choice;
  the fallback channel on admin paths is an implementation leftover, and wording that changes with it
  would be a bug report.
- *A separate table per scope.* Two tables for one concept and two code paths for one merge.

## R3 — Layers and precedence

**Decision.** For one key, a reader in language L with channel C (or none), the effective text is
the first of, top down:

| # | Layer | Source | Who writes it |
| --- | --- | --- | --- |
| 5 | **Channel override** (C, L) | `translation_overrides` row with `sales_channel_id = C` | an administrator, through a Command |
| 4 | **Instance override** (L) | `translation_overrides` row with `sales_channel_id` null | an administrator, through a Command |
| 3 | **Overlay override** (L) | `i18n/overrides/<namespace>.<lang>.json` of an overlay module of the deployment | the deployment's developer |
| 2 | *(reserved: language packs, R3.3)* | — | — |
| 1 | **Owner bundle** (L) | the owning module's `i18n/<lang>.json` (or the storefront catalogue) | the module author |

and then the same five layers in English (the 2026-09-01 translation policy: a missing message falls
back to English — now for every translation language, R15), and then the existing placeholder. A
reader with no channel skips layer 5. The operator layers are **on top** (OQ-7 = A: an overlay cannot
lock a key).

A plural group (R4) resolves as one unit: the first language in the chain that has the group is used
for every form, and its own plural rules select the form (R15.4).

### R3.1 Keys contributed by modules and overlays

Already true and unchanged: an overlay module is an ordinary lifecycle participant with its own
`i18n/` bundles under its own namespace, reconciled into `translation_bundles` like a core module's.
Its keys appear in the editor with source "overlay `<id>`".

### R3.2 Overlay overrides of another module's keys

**Decision.** `manifest.i18n` gains an optional `overridesDir` (additive manifest field). The
directory holds `<namespace>.<lang>.json`, flat, where `<namespace>` is a module id as `translation_bundles`
stores it (`_i18n` for the chrome bundle, never its client alias `core`, so the alias keeps its one
home in `exposedBundleNamespace`) or `storefront` (R7), and `<lang>` is any translation language
(R15). The reconciler loads them beside the bundles, keeps them out of the owner's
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

A package that ships translations of *other* modules' keys (Magento's language package) is the
natural way to deliver a whole third language as code rather than as operator overrides. OQ-6's
ruling (R15) makes a third language possible through overrides; a pack is a separate feature, and
the layer number is reserved so that the precedence table does not have to be renumbered.

## R4 — Message format: keep `{name}` and CLDR-suffixed keys; no ICU *(OQ-3 = A, owner 2026-12-09)*

**Decision.** No new message syntax and **no new dependency**. The format becomes a written
contract of what exists:

- a **message** is a string with `{name}` placeholders;
- a **plural group** is a base key whose entries are `<base>.<category>` for CLDR categories
  (`zero`, `one`, `two`, `few`, `many`, `other`), selected with `Intl.PluralRules` on the `count`
  value; a base is a group only when the English source has `.other` and at least one other
  category — a lone `.other` (an enum label such as `kind.other`) is a message (ruled 2026-12-09, WP-1);
- the categories **required for a language** are
  `new Intl.PluralRules(lang).resolvedOptions().pluralCategories` — `en`: `one`, `other`;
  `pl`: `one`, `few`, `many`, `other`; `ja`: `other`; `ar`: all six — which Node 22 and every
  supported browser ship with full ICU data. A language `Intl.PluralRules.supportedLocalesOf` does not
  know requires `other` only.

The editor and the validator treat a plural group as **one unit** (one override row with one form
per category). Resolution expands it back to suffixed keys for the admin bundle and the storefront
delta. The `carts` underscore spelling is aligned to `.one` / `.other` in the first phase so that the
grouping rule has no second spelling.

**What changes for the plural helpers.** Today `translatePlural` (`quote_requests`), `pluralKey`
(storefront) and the ad-hoc `Intl.PluralRules` call sites pick a category with the *reader's* rules
and then look the suffixed key up through the per-key fallback. With English and Polish only, that
works because English bundles also carry `few` and `many` or fall to `.other`. With any language
(R15) it can mix: an Arabic reader of an untranslated group would be shown the English `.other` for a
count English calls `one`. So the selection moves into the resolver as one function per surface —
`tPlural(scope, key, count, params)` in the admin kit, the backend resolver and the storefront — which
finds the first language in the chain that has the group and selects with *that* language's rules
(FR-015). The ad-hoc call sites (about fifteen admin files, `translatePlural`, `pluralKey`) migrate to
it in phase 1; that is a mechanical change with a test per surface.

**Rationale.** Principle IV: the shape already does what the requirement asks (correct plurals via
CLDR), it is understood by three consumers, and an operator edits *forms as separate fields* — which
is how Shopify and WPML present plurals (R9) — rather than writing ICU syntax, where one unbalanced
brace breaks the message. Zero bytes are added to the admin or storefront client.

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

## R5 — Validation and formatting

### R5.1 Validation of an operator's edit

**Decision.** An edit is refused (422, with a code per finding) when:

1. **Unknown placeholder** — it uses a `{name}` the default does not offer. The offered set is the
   union of placeholders across the key's shipped languages (for a plural group, across all forms)
   plus `count` for a plural group. For a language with no shipped text that is the English set.
2. **Missing plural form** — a plural-group override lacks a category its *target* language requires
   (R4) — not the source language's: a Japanese override of an English group has one field, an
   Arabic one has six.
3. **Markup** — any tag outside the closed set of R5.2, a malformed tag, or a tag multiset that
   differs from the default's (OQ-4 = B). A plain default therefore admits no tag at all.
4. **Empty** — an empty string (an operator who wants a key to say nothing asks for it; the platform
   does not render empty labels as a feature).
5. **Too long** — more than 2,000 characters (a sanity bound, not a copy budget).

and it is **accepted with a warning** when it omits a placeholder the default uses (legitimate:
Polish `one` often drops `{count}` — "Jeden produkt"), when it is more than twice the default's length
(the `check:text-budget` limits are about English source copy; the operator gets a hint, not a
refusal), or when a single-line default receives a line break.

**Rationale.** Rule 1 is what keeps `{oldName}` from rendering raw to a buyer. Rule 3: backend
translated strings reach e-mails and replies as well as React trees, and an override must never be a
way to inject markup into any of them.

**Alternatives rejected.** *Require every placeholder* — refuses correct Polish.

### R5.2 Formatted messages *(OQ-4 = B, owner 2026-12-09)*

**How the tree handles formatting today.**

- **Bundles**: 0 of 18,233 platform strings contain a tag, Markdown emphasis or a Markdown link.
- **Admin**: no rich-text helper exists. Emphasis is applied in JSX around a *value*, or a sentence is
  split into several keys around an element (`packages/modules/*/src/admin`, `packages/admin-kit`,
  `packages/admin-shell`: no `dangerouslySetInnerHTML` over a translation, no splitting helper).
- **Storefront**: `richText(template, values)` in `storefront/lib/account/labels.tsx` splits a
  catalogue sentence on `{name}` and lets the caller pass a React node as the value —
  `richText(t('account.creditLimit.available'), { available: <strong>{money(…)}</strong>, … })`
  with the sentence `'{available} available of {granted}'`. It is used at 13 call sites. The bold
  part is always a *value*; the words around it are translatable, the words inside it are not.
- **E-mails**: backend-composed mails escape every translated string before putting it into HTML and
  write a separate text part (`cms/src/backend/services/contact-form/contact-form-mail.ts`,
  `escapeHtml`); the template directive engine in `packages/email-components` HTML-escapes `{{var}}`
  values. No translated string carries markup into a mail.
- **API replies**: `error.message` is a plain sentence by contract.

So under **option A (plain text only)** a formatted message works the way `richText` works: code
decides what is bold or linked, the element wraps a value, and the operator rewords the text around
it. What A cannot do is let a translation decide *which words* are emphasised or linked — "Read our
**terms of sale**" needs the link text to be translatable and its position to follow the language's
word order, and today that means splitting the sentence into three keys, which translators cannot
reorder.

**Ruling: B — tag placeholders** (owner, 2026-12-09). The specification:

1. **Syntax.** A message may contain paired tags from a closed set: `<b>…</b>` (strong emphasis),
   `<i>…</i>` (emphasis) and `<link>…</link>`; a message with more than one link names them
   `<link:terms>…</link:terms>`, `<link:privacy>…</link:privacy>`. No attributes, no self-closing
   tags, no other names; tags nest but a link never contains a link. Everything else is text,
   including a literal `<` not followed by one of those names.
2. **Opt-in by the module.** A key is formatted only when its **default** contains tags. The module
   author decides; an override can never add formatting to a plain key.
3. **Validation (R5.1 rule 3).** An override must be well-formed and use **exactly the multiset of
   tags its default uses** — the same names, the same count — in any order and position. Placeholders
   may appear inside tags.
4. **No URL in a translation.** A `<link>` has no `href`. The consumer supplies it from code or from a
   variable: `tRich('checkout.terms.accept', { values, links: { terms: '/terms' } })`. A translation
   therefore cannot send a buyer anywhere the code did not intend.
5. **Rendering, per surface, never as HTML.**
   - *Admin and storefront React*: a `tRich` helper parses the message into a tree and returns React
     elements — `<strong>`, `<em>`, and the caller's link component (`Link`, `LocalizedLink`, or an
     `<a>` built by the caller). The text nodes are text; React escapes them. The storefront's
     `richText` becomes the value half of the same helper.
   - *Backend HTML (e-mails, PDFs)*: `translateRich` returns a parsed tree; the HTML renderer writes
     `<strong>`/`<em>`/`<a href="…">` itself with `escapeHtml` on every text node and on the
     caller-supplied URL; the text part renders `<b>`/`<i>` as plain text and a link as
     `text (url)`.
   - *Plain-text consumers* (API `error.message`, notifications, page titles, `aria-label`s): plain
     `t()` on a formatted key strips the tags and keeps their text, and logs a development warning,
     so a formatted key used in the wrong place degrades to correct words, not to visible tags.
6. **Editor.** Tags are shown as chips like placeholders; the operator selects words and applies an
   available tag, or drags a chip; the preview renders them.
7. **Checks.** A bundle test refuses a default with a tag outside the set or unbalanced tags, and a
   key whose languages disagree on the tag multiset.

**Cost of B.** One parser (a small hand-written tokenizer, no dependency — the grammar is three tag
names and `{name}`), three thin renderers, the editor chips, and the migration of `richText`'s 13 call
sites only if they want translatable emphasis (they keep working as they are). No sanitiser is
needed, because no HTML is ever produced from translated text — that was the cost that made the first
draft recommend A.

**Rejected variants.**

- *Magento's approach: raw HTML stored in the translation.* Magento's dictionaries and its inline
  translation table hold whatever HTML the phrase contains, and the template outputs it. That is
  precisely what this design exists to prevent: an override would become a way to put arbitrary
  markup — and links to anywhere — into the admin, the storefront and every e-mail, and every surface
  would need a sanitiser and an allow-list to undo it. The owner allowed it as an option and chose B.
- *Free HTML with a sanitiser* (WPML's practical outcome): the same objection, plus e-mail clients
  that differ in what a sanitiser must allow, and an operator who can still break layout. *Shopify's `_html`
key suffix*: the same free HTML, opted in by key name. *Markdown subset*: `*` and `_` occur in real
text (product codes, e-mail addresses) and need escaping rules operators will get wrong; tags are
unambiguous. *A URL inside the translation*: makes every translator a link author and every override
a possible phishing link.

**Delivery.** The tag grammar, the validation and the three renderers ship in phase 1, with tests
per surface over a fixture key, so that the first module that wants a formatted default needs no
platform change.

**Fit with the repository's link conventions** (checked for the ruling): a storefront link goes
through `LocalizedLink` / `storefront/lib/i18n/locale-path.ts`, which add the locale prefix — so the
`links` value is a route the caller already builds, and the renderer passes it to the caller's link
component rather than to a bare `<a>`. A URL never travels in or out of text (`module-i18n.md`,
*A URL-borne error carries a code, never a sentence*), which the proposal respects from the other
side: no URL lives in a translation. Backend mail builds absolute URLs from configuration, as its
existing link-building code does (the `absolutizePublicUrl` helper, now in the platform); the HTML
renderer escapes the URL it is handed. None of this changes the proposal; it fixes where the link
value comes from on each surface.

## R6 — Module upgrades: the stale-override report

**Decision.** Each override row records `base_hash`: the sha256 of the text **it inherits** at its
scope (for an instance override, layers 1–3 for that key and language; for a channel override, the
effective instance text; for a language with no shipped text, the English text it was translated
from; for a plural group, the canonical JSON of all forms) at the moment it was saved — the docs pin
model (R0.6). After every reconcile (boot, `module:install`, `i18n:reload`, storefront catalogue
refresh, R7.2) and after an instance override changes beneath channel overrides, `_i18n` re-derives
each override's **status**:

| Status | Condition | Effect |
| --- | --- | --- |
| `current` | the base hash matches | applied |
| `base_changed` | the key exists, the inherited text changed, placeholders and tags still compatible | **applied**, flagged "needs review", shows old base vs new base |
| `incompatible` | the override now uses a placeholder the new default does not offer, its tags differ from the new default's, or the key changed between message and plural group | **not applied** (the inherited text renders), flagged |
| `orphaned` | the key is gone from its namespace, the namespace's module is not installed, or the override's sales channel no longer exists | not applied (nothing reads it), kept, listed |

An override in a language that is deactivated, or for a channel that is inactive, keeps its status
and is simply not applied (it is not stale). The editor lists the four statuses as a filter, and the
screen shows a count of the non-current ones. "Mark reviewed" re-saves the base hash without changing
the text (a Command). A deleted orphan is a Command like any revert.

**Rationale.** WPML's "needs update" status (R9) is what operators of the reference systems rely on;
Magento's source-string keying has no such status and silently loses a translation when the English
changes. Applying a `base_changed` override keeps the operator's wording — which is what they asked
for — while `incompatible` falls back because rendering a raw `{oldName}` is worse than showing the
module's new wording. For a translation into a language no module ships, the English default is the
source, so an English change is exactly what a translator needs to review.

**Translation keys and the contract surface.** A key is **not** added to the contract surface
(`contract-surface.md`): a key rename costs an instance a re-entered override, not a compile error
or a broken integration, and holding 18,000 keys to a deprecate-then-remove cycle would freeze copy
work. Two cheap mitigations instead: the report above, and an optional `i18n/renames.json`
(`{ "old.key": "new.key" }`) a module may ship so the reconciler moves overrides across a rename
(phase 3). A module's upgrade note mentions a renamed key only when the module knows it is commonly
overridden; that is advice, not a gate. With whole languages now translated as overrides (R15), the
rename file is worth more than in the first draft; the planner may move it to phase 1.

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
(`en-US`, `pl-PL`) are mapped to translation languages by primary subtag (R15.2).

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
`b2b:_i18n:translations-changed` with `{ surface, namespace, language, salesChannelId | null }`,
(c) for a storefront-surface change, posts storefront cache tags through `StorefrontRevalidator`
(R8.4). Every API and worker process subscribes through `subscribeWhenReady` and drops what the
message names (R8.2). `_i18n` registers its caches with the `InProcessCacheRegistry` with
`invalidateOnModuleStateChange: true`, so an overlay switched on or off (layer 3 presence) and a
module install drop them too, and it subscribes to `languages.changed` (`LANGUAGE_CHANGED_EVENT`,
`packages/contracts/src/languages.ts`) and to the sales-channel lifecycle events `dictionaries`
already listens to, so the set of translation languages (R15) and of active channels is never stale.

### R8.2 Backend: no database read per translated string

**Decision.** Two cache levels per process:

- the **instance snapshot** per language — layers 1–4 merged, keyed `language`;
- a **channel delta** per `(language, salesChannelId)` — only the channel overrides of that channel
  and language, usually empty, held as a small map and consulted before the snapshot.

A lookup for a channel-scoped reader is `delta[lang][channel]?.get(key) ?? snapshot[lang].get(key)`,
then the English chain; for a reader with no channel the first step is skipped. Building one full
snapshot per channel was rejected: it multiplies memory by channels to hold copies that differ in a
handful of keys. Freshness is decided by the cached `(bundleVersion, overrideRevision)` pair,
invalidated by R8.1, with a TTL fallback of a few seconds while the subscriber is down (the
`custom_fields` cache uses 5 s) and a generation counter so a fill that raced an invalidation is not
cached. The `select max(version)` probe on every `translate()` goes.

**Cost.** Build: one read of `translation_bundles` for a shipped language (already done today; none
for a language with no shipped bundle) plus one read of `translation_overrides` for the language.
Override rows are now potentially many — a whole new language is ~20,000 instance rows — which is
still one indexed query and a few MB of memory per such language, built once per change. Per
translated string: zero round trips instead of one. Coherence: an edit is visible in every process as
soon as the pub/sub message lands, within the TTL in degraded mode. Derived caches — the palette in
`admin_actions` — drop on a platform event `i18n.translations.changed` that `_i18n` emits in each
process when it handles the channel message (they subscribe with `ctx.subscribe`; `_i18n` does not
learn who listens). The palette is an admin surface, so it never reads channel deltas, and a
channel-only change does not need to drop it; the event carries the scope so it can tell.

### R8.3 Admin SPA

**Decision.** The merged map the SPA fetches already includes layers 3 and 4 (instance scope —
the admin is never channel-scoped, R2), plural groups expanded to suffixed keys, so the SPA's
resolver does not change apart from `tPlural` (R4). The bundle route accepts any translation language
(R15), gains an `ETag` derived from `(language, bundleVersion, overrideRevision)` and
`Cache-Control: private, no-cache`, so a reload is a 304 instead of a 1.2–1.3 MB body per language;
the response stops being re-parsed with Zod on every request (it is parsed when the snapshot is
built). For a language with no shipped bundle the SPA already fetches English as its fallback
bundle; the requested-language payload is then only that language's overrides, so it is small until
the language is translated. After a save the editor refetches the bundle for its own session; other
open sessions pick the change up on their next load — acceptable for wording, and a version poll is
not worth its cost.

### R8.4 Storefront: server-side merge, a small delta to the client

**Decision.** A new public, cacheable endpoint
`GET /api/v1/i18n/storefront-overrides?language=<lang>` returns only the effective layer 3–5 entries
for the storefront surface, for the language and for the **request's resolved channel** (the
storefront already sends its channel on every backend call; the endpoint reads the resolved channel,
never a channel parameter of its own, so XII's sanctioned resolution holds). The storefront fetches it
with `revalidate: 300` and two tags — `i18n:storefront:<language>` and
`i18n:storefront:<language>:<channelCode>` — so the cache entry is per language and channel. It
merges the delta over the static catalogue in `tForLocale`'s server path and passes the same delta to
client components through a provider in the root layout. Pages stay SSR/SSG-capable (Principle VII);
the added SSR cost is one data-cache hit per render, and the RSC payload grows by the delta only.

For a storefront locale the catalogue does not ship (a `de-DE` channel), `tForLocale` falls back to
`en-US` key by key as it does today, and the delta for `de` lays the operator's German over it. When
an operator translates the whole storefront into a new language, the delta is the whole catalogue for
that language (~2,000 entries, roughly 100–150 KB of JSON before compression) — once per page
response. That is the honest cost of translating through overrides; if it matters, the storefront can
fetch the delta per namespace, which is an optimisation the planner may take, not a requirement.

**Invalidation.** An instance-scope change posts `i18n:storefront:<language>` (every channel); a
channel change posts `i18n:storefront:<language>:<channelCode>`. With more than one storefront
replica behind a load balancer, the revalidate call reaches one replica and the others refresh within
the 300 s `revalidate` window — the same limitation every tag the platform posts has today; it is
stated in the editor ("storefront changes may take up to 5 minutes on every server").

**Existing cost noted, not fixed here.** 44 client components import the catalogue module, which
holds both locales; splitting it per locale would shrink every storefront page's JS and is worth a
separate issue. This feature must not make it worse: the delta travels as data, not as a second copy
of the catalogue.

### R8.5 API messages

Covered by R8.2 and R16: `I18nService.translate` is the resolver behind the error envelope
(`error-envelope-options.ts`), notifications and e-mail prose; once it consults the channel delta and
the snapshot, every API message honours an override with no change at any call site that runs inside
a request. Out-of-request senders pass the record's channel (R16). Workers that send e-mails subscribe
to the same Redis channel.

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
| Scope of an edit | store view | site (per language) | theme | snippet set → sales channel | **instance, and per sales channel inheriting from it** (OQ-1) |
| Variables | `%1` | `%s` / `%1$s` | `{{ x }}` | `%x%` | `{x}` (exists) |
| Plurals | none | gettext Plural-Forms | CLDR categories as fields | Symfony interval syntax | **CLDR categories as fields** (exists) |
| Changed original | lost silently | *needs update* | — | — | **status report** (`base_changed`, `incompatible`, `orphaned`) |
| Markup | raw HTML in the translation | free | `_html` keys | free | **closed tag placeholders, rendered as elements** (OQ-4 = B) |
| Edit UX | inline, on the page | string list | list + search | list + filters | **list + search + filters**, inline later |
| After an edit | flush caches by hand | `.mo` regeneration | automatic | cache clear | **automatic**: pub/sub + tag revalidation |

**Taken:** Magento's layered precedence and its "database on top"; WPML's stable key identity and
its *needs update* status; Shopify's per-form plural fields and revert; Shopware's single list with
"edited only" and source filters.

**Rejected:** Magento's source-text keys (the platform already has ids, and text keys lose
translations on every English edit); Magento-style **inline translation on the rendered page** for
the first phases — it needs every rendered string instrumented with its key in an editing mode on
both apps, and it is the most expensive piece for the least frequent task (OQ-8 = A: not built);
WPML's runtime string auto-registration (a per-request cost to learn what the catalogue already
knows); Magento's raw HTML in translations and every other form of free markup (R5.2).

## R10 — Admin surface, permissions, audit, presence

- **Screen.** `/settings/translations` in the admin shell's Settings area. A toolbar holds the
  **scope picker** (Instance, or one active sales channel) and the **language picker** (translation
  languages with native label and completeness, R15.5; the operator picks the languages shown side
  by side, English always available as the source). A list of keys with search (key and text, in the
  shown languages), filters (surface: admin & API / storefront; module; overridden at this scope;
  missing in a language; status `base_changed`, `incompatible`, `orphaned`; source: module /
  overlay), each row showing the effective text per shown language with an **inheritance badge**:
  channel override, instance override, overlay `<id>`, module `<id>`, English fallback. The editor is
  a side panel: one field per shown language (per plural category of *that* language for a group),
  the inherited text as the field's placeholder, placeholder and tag chips (R5.2), a live preview with
  sample values, and for a plural group a preview at counts covering every category of the language.
  Actions per language: **Revert to default** at instance scope, **Reset to inherited** at channel
  scope. Built from admin-kit primitives (Principle IX) and the record list patterns; a designer pass
  is part of planning.
- **Search cost.** Server-side, over the in-memory catalogue (R7.1): ~20,000 keys × the shown
  languages, scanned per query, is low-millisecond work; no Meilisearch index.
- **Permissions.** `translations:read` and `translations:write`, owned by `_i18n`, labelled in both
  bundles (`module-admin-surfaces.md`). The existing coverage (`settings:read`) and reload
  (`settings:write`) routes keep their codes (OQ-9 = A); the editor's completeness view reads the
  extended coverage under `translations:read` (R15.5).
- **Palette.** One action, "Translations" / "Tłumaczenia", `requiredPermission: translations:read`,
  keywords for "wording", "texts", "labels" in both bundles (Principle XVI).
- **Audit.** Commands `i18n.translation_override.set`, `.reverted` (instance) / `.reset` (channel),
  `.reviewed`, `.deleted`, and (phase 3) `.imported`, each recording surface, key, language and
  scope; the table is platform-global, so `stateBefore` / `stateAfter` may carry the texts
  (`audit-state.md` restricts values only for tenant-scoped records). The before state is what the
  stale report shows as "translated from". Undo of a set is a revert to the before state.
- **Presence.** `_i18n` is non-deactivatable. Keys of a module that is off — on either axis — are
  not listed and not editable; its operator overrides are kept, inert, and return with the module
  (off is non-destructive, XVII). An overlay's override files apply only while that overlay is
  present. A hard-uninstalled module's overrides become `orphaned`, kept until deleted. A
  deactivated language's or inactive channel's overrides are kept and not applied; a deleted
  channel's become `orphaned`. The scope picker lists active channels only.
- **Concurrency.** Each row carries a `revision`; a save with a stale revision answers
  `VERSION_CONFLICT`.

## R11 — Import and export *(OQ-8 = A, owner 2026-12-09)*

**Decision.** Phase 3: CSV export of the filtered list (`surface, namespace, key, form, language,
default, override, status, channel`) — one file per language pair and scope chosen in the
editor — and CSV import of the same shape as one Command per row inside one
batch, with a dry run that reports every R5 finding before anything is written. The codec already
exists in `import_export` (`services/csv-codec.ts`); planning decides whether it is published as a
port or moved to a shared package rather than copied.

**Rationale.** The realistic bulk case is a translation agency or a copywriter working in a
spreadsheet. CSV needs no dependency.

**Rejected (ruled).** *XLIFF*: an XML dependency and a format nobody has asked for. *On-page inline
editing* (Magento's Translate Inline): not built (R9). *Import in the MVP*: a bulk write path doubles the validation surface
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
| `language` | varchar(12) | a translation language — primary subtag (R15.2) |
| `sales_channel_id` | uuid null | null = instance scope; otherwise the channel (R2); a reference to a platform-global record, no FK across modules |
| `shape` | varchar(8) | `message` or `plural` |
| `forms` | jsonb | `{ "other": "…" }` for a message; one entry per CLDR category of `language` for a group (`{ "one", "few", "many", "other" }` for `pl`) |
| `base_hash` | char(64) | R6 |
| `status` | varchar(16) | `current` / `base_changed` / `incompatible` / `orphaned`, re-derived on reconcile |
| `revision` | int | optimistic concurrency |
| `created_at`, `updated_at` | timestamptz | |
| `updated_by` | uuid null | admin user id |

Unique `(surface, namespace, key, language, sales_channel_id)` with nulls not distinct (PostgreSQL
`NULLS NOT DISTINCT`, or two partial unique indexes), so there is one instance row per key and
language; index `(surface, language, sales_channel_id)` for the snapshot and delta builds. The
`sales_channel_id` reference is checked through the sales-channels read port at write time; a
deleted channel is handled by the status report (R6), not by a cascade.

`translation_catalogue_snapshots` — `@GlobalEntity()`: `surface`, `language`, `entries jsonb`,
`hash`, `fetched_at`; primary key `(surface, language)`. Holds the storefront catalogue (R7.2).

`manifest.i18n.overridesDir` — optional string, additive (`packages/contracts/src/modules.ts`).

Contracts: a translation-language type beside `SupportedLanguageSchema`, the admin bundle query and
preference widened to it (R15.3), the tag grammar and validation findings (R5), and the optional
`channel` parameter of `AdminI18nTranslatePort.translate` (R16).

## R13 — Checks and tests the plan must carry

- Channel scope: an instance and a channel override of one key — a buyer request on the channel, a
  buyer request on another channel, an admin request and an order e-mail of each channel each get the
  text R2's table says; a null or unresolved channel gets instance text, never another channel's.
- Languages: a language activated in the language list becomes editable and resolvable without a
  restart; a deactivated one stops applying; plural groups fall back as a group with the fallback
  language's rules (`ar`, `ja` and `pl` fixtures).
- Formatting: the tag grammar refuses unknown, unbalanced and mismatched tags; each renderer (React,
  e-mail HTML, plain text) over a fixture key escapes text and takes the href only from the caller.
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
| IV Minimal dependencies | Pass — **no new dependency**; ICU rejected, tag parser hand-written over a three-name grammar, CSV codec reused | R4, R5.2, R11 |
| VII Performance | Pass — fewer database reads than today, channel deltas instead of per-channel snapshots, conditional admin bundle, storefront stays SSR/SSG with a delta per language and channel | R8 |
| VIII English-only | Pass — artefacts in English; Polish appears only as example user-facing text | — |
| IX UI reuse | Pass — admin-kit list, filter and side-panel primitives; a designer pass during planning | R10 |
| XI Tenant isolation (NN) | Pass — platform-global table, justified as instance configuration with no organization path to bypass | R2 |
| XII Channel scoping (NN) | Pass — channel wording is read only on the channel the platform already resolved and access-checked; a null channel resolves to instance wording, never to another channel's; cross-channel tests listed | R2, R16, R13 |
| XIII Command Bus (NN) | Pass — every write is a Command with before/after text | R10 |
| XV Untouched core | Pass — the feature exists so that wording changes stop requiring core edits; overlays get a data seam | R3.2 |
| XVI Palette | Pass — one action, gated by `translations:read` | R10 |
| XVII Toggleable modules (NN) | Pass — off modules' keys hidden and refused, overrides kept and restored; overlay files follow overlay presence; `_i18n` stays non-deactivatable | R10 |

No Complexity Tracking entry is expected: no new runtime dependency, no new module, two new tables
in an existing module.

## R15 — Translation languages *(OQ-6, owner 2026-12-09: every selectable language)*

**Ruling.** Every language an operator can select in the platform is a translation language, not
only English and Polish. A language with no shipped text falls back to English per key; overrides are
accepted for any enabled language, including one no module ships; the editor shows the English
default as the source; plural forms follow `Intl.PluralRules` per language; completeness is shown per
language.

### R15.1 Where the selectable languages live today

- **Shipped bundle languages**: `SupportedLanguageSchema = z.enum(['en', 'pl'])` in
  `packages/contracts/src/platform-language.ts`, documented as "extended only by shipping a bundle
  and changing this line". It bounds four things: the admin bundle route's `language` query
  (`routes.admin.ts`, `SupportedAdminLanguageSchema`), the admin's `preferredLanguage`
  (`PatchPreferredLanguageBodySchema`), `translation_bundles.language_code`, and the request language
  resolver's `normalise` (`packages/platform/src/kernel/i18n/request-language.ts`, D-135: "the
  candidate set is `SUPPORTED_LANGUAGES` and nothing else").
- **The operator's language list**: the `languages` module (non-deactivatable), table `languages`
  (`packages/modules/languages/src/backend/entities/language.entity.ts`): BCP-47 `code` (`en-US`,
  `pl-PL`, `de`), `label`, `nativeLabel`, `isRtl`, `fallbackCode`, `isDefault`, `isActive`,
  `sortOrder`. `dictionaries` seeds a reference catalogue of languages with `is_active = false`
  (`language-seed-service.ts`); a language becomes enabled **only by an operator activating it** on
  the languages screen (`/api/v1/admin/languages`, `upsertLanguageRequestSchema.isActive`). The active
  set is what a storefront offers and what `catalog` resolves content over. Reads go through the
  published `LanguageReadPort` (`listActive()`); changes are announced as `languages.changed`.

### R15.2 Decision: a translation language is a primary language subtag

**Decision.** The set of translation languages is
`{ en, pl } ∪ { primary subtag of every active row in languages }`, computed by `_i18n` through
`LanguageReadPort.listActive()` and refreshed on `languages.changed`. Overrides, bundle requests and
request resolution use the **primary subtag** (`de`, not `de-DE`): `de-DE` and `de-AT` share one set
of overrides, exactly as `pl-PL` today uses the `pl` bundle (`supportedLanguageOf`). English and Polish
stay translation languages even if their rows are inactive, because the shipped bundles and the
fallback need them.

**Rationale.** Shipped bundles are keyed by primary subtag, the request resolver normalises to it,
and the storefront's locale tags map to it already; keying overrides by full tag would need a
regional fallback chain (`de-AT → de-DE → en`) — the `languages.fallbackCode` column could drive one —
for a need (two regional wordings of one language on one instance) nobody stated.

**Alternative rejected (deferred).** *Key overrides by the full BCP-47 tag and resolve through
`fallbackCode`*: additive later — a `de-AT` override layer between `de-AT` and `de` — if a shop sells
in two regional variants and wants them worded differently.

### R15.3 What changes, and the contract impact

- `SupportedLanguageSchema` keeps its meaning — **the languages modules ship bundles in** — and is
  joined by a translation-language type: a lower-case ISO 639 primary subtag (`/^[a-z]{2,3}$/`),
  validated at runtime against the active set rather than by a closed enum.
- The admin bundle route, `PatchPreferredLanguageBodySchema` and the bundle response's `language` move
  to the translation-language type (spec FR-013). That widens a closed set a consumer *reads*, which
  `contract-surface.md` treats as a break unless the set was marked extensible; the planner records it
  as a ruled break in the breaking release, with an upgrade note. A stored preference whose language
  is later deactivated renders English, like today's `?? 'en'`.
- `normalise` in `request-language.ts` accepts a tag whose primary subtag is a translation language
  (D-135's bound widens from the shipped set to the translation set; the rest of D-135 — never bound
  by a channel's `languages[]` — stands). The resolver needs the active set synchronously; `_i18n`
  holds it in memory (R8.1), so a request pays nothing.
- The admin's language picker lists translation languages with their `nativeLabel` from the languages
  module and their completeness (R15.5), so an operator sees "Deutsch — 12 %" before choosing it.

### R15.4 Plurals across languages

`Intl.PluralRules(lang).resolvedOptions().pluralCategories` decides the forms an override must
provide in its own language (R4, R5.1). At render time a plural group falls back **as a group**: the
resolver finds the first language in the chain with the group (channel and instance overrides in L,
overlay in L, bundle in L, then the same in English) and selects the form with that language's rules
(`tPlural`, R4). Mixing an Arabic category with English forms is thereby impossible.

### R15.5 Completeness per language

**Decision.** The existing coverage diagnostic (`GET /api/v1/admin/i18n/coverage`) is extended and
moved under `translations:read` for the editor's use (the `settings:read` route stays for the cache
screen). For each translation language it reports, per surface and per module: keys total, keys with
text **in that language** (shipped bundle, overlay or instance override — channel overrides do not
count, they are variants, not coverage), plural groups complete (every required category present),
and keys falling back to English. The editor shows the overall percentage in the language picker, a
per-module breakdown, and the "missing in <language>" filter. It is computed from the in-memory
catalogue and snapshot, so it costs no extra query.

**Rationale.** For a language no module ships, completeness is the operator's progress bar and the
reason to translate the storefront first; for Polish it is today's coverage diagnostic surfaced where
the operator can act on it.

## R16 — How the API resolves the channel for a reply

**Decision.** `I18nService.translate` gains an optional `channel` argument and otherwise reads the
**ambient request scope**:

1. **Explicit argument wins.** An out-of-request sender (a worker writing an order e-mail, a
   customer notification, a PDF) passes the channel of the record it is writing about; the senders
   already resolve that channel for language and branding (`module-i18n.md`, D-292 rendering
   channel). No channel → instance scope.
2. **Inside a request**, when no argument is given, the resolver takes the channel the
   sales-channel resolver middleware set on the request scope (`currentSalesChannel()`,
   `packages/platform/src/kernel/sales-channels/sales-channel-resolver.middleware.ts`), in the
   middleware's existing order: a bound API key's channel; `X-Sales-Channel`; `?salesChannel=`
   (ignored on admin paths); the host map; the system default — **only if** the request is not on an
   `/api/v1/admin/*` path and its actor is not an administrator. Otherwise instance scope.
3. **The error envelope** reaches `translate` through `error-envelope-options.ts` while the request
   scope is still open, so case 2 applies to every translated error with no change at the raise sites.
   A reply refused before the resolver middleware ran (an unknown channel, a malformed request) has no
   resolved channel and uses instance scope.

The `AdminI18nTranslatePort` change is additive (an optional trailing parameter), so existing callers
compile and behave as before; only the out-of-request senders that know a record's channel are
changed to pass it, each with a test (FR-008 c).

**Rationale.** The channel is never taken from anything the translation call's caller could choose
freely on a buyer request — it is the one the platform already resolved and access-checked for that
request (feature 154), which is Principle XII's "sanctioned resolution, fail closed". Excluding
administrators and admin paths follows R2: the system-default fallback on admin paths is not a channel
the operator chose.

**Alternative rejected.** *Pass the channel explicitly at every call site*: dozens of call sites and
every raise site's envelope would have to thread a value the request scope already holds.
