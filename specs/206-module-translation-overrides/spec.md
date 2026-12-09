# Feature Specification: Operator-editable module translations

**Feature Branch**: `spec/module-translation-overrides`
**Created**: 2026-12-09
**Status**: Draft — waiting for the owner's rulings on OQ-1 to OQ-9 (§ *Clarifications*). No
`plan.md` or `tasks.md` until they are ruled.
**Input**: Owner request of 2026-12-09: an operator must be able to change, from the admin panel,
any text a module ships — admin screens and the messages the API answers with — so that each
instance can use its own wording. Keys and translations may come from modules and from a
deployment's overlay modules; the operator's edit sits on top. The storefront's texts must be
editable too. Plurals must be correct for every count (Polish uses four forms), phrases carry
variables, and messages must stay fast to load, including after an edit and across several
servers. Magento's inline/CSV translation and WPML's string translation were named as reference
points (`research.md` § R9).

**Related**: `specs/conventions/module-i18n.md` (shipped languages, who translates, the 2026-09-01
translation policy); `specs/conventions/overlay-modules.md`; `specs/conventions/module-activation.md`;
`specs/conventions/module-admin-surfaces.md`; `specs/conventions/contract-surface.md`;
`specs/conventions/audit-state.md`; `specs/151-page-builder-translate/` (machine translation of
operator content, a possible later aid here). Current-state analysis, decisions and alternatives:
`research.md`.

## Context

Every user-facing string the platform writes ships in English and Polish. Module strings live in
each module's `i18n/{en,pl}.json` and are served from one store to the admin panel and to every
backend-translated reply (errors, notifications, e-mail prose). Storefront strings live in the
storefront's own catalogue, compiled into the storefront build. Neither can be changed by an
operator: the only way to reword "Request a quote" is to edit a module's file, which edits core.

What the operator changes here is **platform prose** — text a developer wrote. Text the shop already
writes itself (CMS pages, e-mail template bodies, order status names, product data) is *operator
content*, is already editable in its own module, and is out of scope.

## Terms

- **Key** — the identity of one message: a namespace (a module id, or `storefront`) and a key
  within it, e.g. `quote_requests` / `actions.submit.label`.
- **Default** — the text a key has before any operator edit: the owning module's bundle, with any
  overlay override applied.
- **Override** — an operator's text for one key in one language, stored by the platform.
- **Plural group** — a key whose text depends on a count, written once per CLDR plural category
  (English: *one*, *other*; Polish: *one*, *few*, *many*, *other*).
- **Placeholder** — a `{name}` in a message that the platform fills with a value (a name, a number).
- **Surface** — where a key is read: *admin & API* (module bundles) or *storefront*.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — An operator rewords an admin or API message (Priority: P1)

An operator opens **Settings → Translations**, searches "zapytanie ofertowe", finds the quote
request module's submit label and the error a buyer sees when a quote request has expired, changes
both in Polish, and saves. Every administrator sees the new label on their next screen load, and the
API answers the next expired-quote request with the new sentence, on every server of the instance.

**Why this priority**: it is the request itself, and it covers both the admin and the API with one
mechanism.

**Independent Test**: override one admin label and one error sentence in Polish; reload the admin
and call the endpoint with `Accept-Language: pl` on a second backend process; both show the new
text, English is unchanged.

**Acceptance Scenarios**:

1. **Given** the key `quote_requests` / `actions.submit.label` with Polish default "Wyślij
   zapytanie", **When** the operator saves "Poproś o wycenę" for Polish, **Then** the admin shows
   "Poproś o wycenę" after a reload, and the English text is unchanged.
2. **Given** an override of an error sentence, **When** any backend process answers that error in
   Polish, **Then** the response's `error.message` is the override and `error.code` is unchanged.
3. **Given** two backend processes, **When** the override is saved through one, **Then** the other
   answers with it without a restart.
4. **Given** the list, **When** the operator filters by module, by surface, by "overridden only" or
   by "missing in Polish", or searches by key or by text in either language, **Then** only matching
   keys are listed, each with its default and effective text per language.

---

### User Story 2 — Plurals are edited per form and render correctly for every count (Priority: P1)

The operator edits "{count} items in the cart". The editor shows four Polish fields (one, few, many,
other) and two English fields (one, other), with a preview at 1, 2, 5, 12, 22 and 1.5.

**Why this priority**: an edit that breaks Polish declension is worse than no edit.

**Independent Test**: override a plural group in Polish; render it at 1, 2, 5, 12, 22, 1.5; each
count uses the right form.

**Acceptance Scenarios**:

1. **Given** a plural group, **When** the operator opens it, **Then** the editor shows exactly the
   forms the language requires, each with its own field and preview.
2. **Given** a Polish override missing the *many* form, **When** the operator saves, **Then** the
   save is refused and the missing form is named.
3. **Given** a saved Polish plural override, **When** a screen renders 22 items, **Then** it uses
   the *few* form, and 12 items uses *many*.

---

### User Story 3 — Placeholders cannot be broken (Priority: P1)

The operator edits "Hello, {name}" and the editor offers `{name}` as an insertable chip and shows a
preview with a sample value.

**Why this priority**: a misspelt placeholder renders raw to a buyer.

**Independent Test**: try to save `{nmae}`; it is refused. Save a Polish *one* form without `{count}`;
it is accepted with a warning.

**Acceptance Scenarios**:

1. **Given** a default with `{name}`, **When** the override uses `{customer}`, **Then** the save is
   refused and the allowed placeholders are listed.
2. **Given** a default with `{count}` and `{name}`, **When** the override omits `{name}`, **Then**
   the save succeeds and the editor warns that the value will not be shown.
3. **Given** an override containing an HTML tag, **When** the operator saves, **Then** it is
   refused (OQ-4).

---

### User Story 4 — Revert to the default (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an override, **When** the operator reverts it for one language, **Then** the default
   is shown again everywhere, and the other language's override is untouched.
2. **Given** any save or revert, **When** an auditor opens the audit log, **Then** there is one
   entry with the operator, the key, the language, the text before and after.

---

### User Story 5 — The storefront's wording is edited the same way (Priority: P1 if OQ-5 = A, else P2)

The operator switches the surface filter to *Storefront*, changes "Dodaj do koszyka" to "Do
koszyka", and the storefront shows the new text on product pages rendered on the server and in the
interactive add-to-cart button.

**Independent Test**: override a key rendered by a server component and one rendered by a client
component; both show it after the edit, without a storefront rebuild; the pages stay server-rendered.

**Acceptance Scenarios**:

1. **Given** the storefront is reachable, **When** the operator opens the storefront surface,
   **Then** every storefront key is listed with its defaults.
2. **Given** a storefront override is saved, **When** a buyer loads a page, **Then** server- and
   client-rendered texts both show it, at the latest after the storefront's cache window.
3. **Given** the storefront is unreachable, **When** the operator opens the surface, **Then** the
   last known catalogue is listed with a notice, and existing overrides stay editable.

---

### User Story 6 — A deployment ships its own wording in an overlay (Priority: P2)

A deployment's developer adds `i18n/overrides/quote_requests.pl.json` to the deployment's overlay
module. After deploy, the instance uses that wording; the editor shows the key's source as
"overlay", and an operator may still override it.

**Acceptance Scenarios**:

1. **Given** an overlay override file for a key, **When** the instance boots, **Then** that text is
   the key's default, shown with source "overlay `<id>`".
2. **Given** an operator override of the same key, **Then** the operator's text wins.
3. **Given** the overlay module is switched off, **Then** its override files stop applying and the
   module's own text returns.
4. **Given** an overlay override naming a key that does not exist or a placeholder the default does
   not offer, **Then** the deployment's CI fails.

---

### User Story 7 — After a module upgrade, the operator sees which overrides need attention (Priority: P2)

**Acceptance Scenarios**:

1. **Given** an override, **When** an upgrade changes that key's default text, **Then** the override
   keeps applying and is listed as *needs review*, showing the default it was translated from and
   the new default.
2. **Given** an override using `{name}`, **When** an upgrade removes `{name}` from the default,
   **Then** the override stops applying, the new default renders, and it is listed as
   *incompatible*.
3. **Given** an override, **When** an upgrade removes the key or the module is uninstalled, **Then**
   the override is listed as *orphaned* and can be deleted.
4. **Given** a *needs review* override, **When** the operator marks it reviewed, **Then** it is
   current again and the action is audited.

---

### User Story 8 — Export and import for a translator (Priority: P3)

The operator exports the filtered list as CSV, a translator edits it in a spreadsheet, and the
operator imports it: a dry run lists every refused row with its reason before anything is written.

### Edge Cases

- **A key missing in Polish** (coverage gap): the operator may write a Polish override; until then
  Polish readers see English, as today.
- **An English override with no Polish one**: Polish readers keep the Polish default; the editor
  warns that other languages still show the original wording.
- **A key whose module is off** (either axis): not listed, refused by the write API; its overrides
  are kept and return when the module is on (Principle XVII).
- **The admin chrome bundle**: its keys appear under the platform namespace; the pre-sign-in login
  screen is worded in English only by an existing ruling and is not covered.
- **Two administrators edit the same key**: the second save answers a version conflict and shows
  the current text.
- **An override equal to the default**: saving it is allowed and stored (it survives a later change
  of the default); the editor says it currently matches the default.
- **A third language**: not possible here; the platform ships English and Polish only (OQ-6).
- **Text set by the shop elsewhere** (CMS, e-mail bodies, order statuses, setting labels): not
  listed; those are edited in their own modules.
- **A storefront with several servers**: an edit reaches the server that received the refresh signal
  at once and the others within the storefront's cache window (stated in the editor).

## Requirements *(mandatory)*

### Functional Requirements

#### Coverage and layers

- **FR-001**: The system MUST let an operator override, per language, any key of any installed
  module's bundle, including the admin chrome bundle and overlay modules' own keys.
- **FR-002**: An override MUST apply to every reader of the key: admin screens, and every reply,
  notification, e-mail or document the backend words from module bundles.
- **FR-003**: The system MUST let an operator override, per language, any key of the storefront's
  catalogue (Phase 2 unless OQ-5 rules otherwise).
- **FR-004**: The effective text of a key in a language MUST be resolved, top down: operator
  override, overlay override, owning module's text; then the same chain in English; then the
  existing placeholder.
- **FR-005**: An overlay module of the deployment MUST be able to ship overrides of another module's
  keys and of storefront keys; a core module or an installed package MUST NOT (refused at startup).
- **FR-006**: Overrides MUST apply to the whole instance (OQ-1).
- **FR-007**: Only the shipped languages (English, Polish) MAY be overridden (OQ-6).

#### Editing

- **FR-010**: The editor MUST list keys with their default and effective text per language, their
  module, their source (module / overlay), their placeholders and their shape (message / plural).
- **FR-011**: The list MUST be searchable by key and by text in either language, and filterable by
  surface, module, source, "overridden", "missing in a language" and override status.
- **FR-012**: For a plural group the editor MUST show one field per plural category the language
  requires (CLDR), and a preview at 1, 2, 5, 12, 22 and 1.5.
- **FR-013**: The editor MUST offer the key's placeholders as insertable tokens and preview the text
  with sample values.
- **FR-014**: An operator MUST be able to revert an override per language.
- **FR-015**: The editor MUST be reachable from the command palette (Principle XVI) and from the
  Settings area.

#### Validation

- **FR-020**: A save MUST be refused when it uses a placeholder the default does not offer.
- **FR-021**: A save of a plural group MUST be refused when a required plural category is missing.
- **FR-022**: A save MUST be refused when the text contains an HTML tag (OQ-4), is empty, or is
  longer than 2,000 characters.
- **FR-023**: A save MUST succeed with a warning when it omits a placeholder the default uses, when
  it is more than twice the default's length, or when it adds a line break to a one-line default.
- **FR-024**: Overrides MUST be rendered as plain text on every surface; no surface MAY render one as
  markup.
- **FR-025**: A save MUST be refused with a version conflict when the override changed since the
  operator opened it.

#### Upgrades

- **FR-030**: Every override MUST record a fingerprint of the default it was written against.
- **FR-031**: After any change of defaults (startup, module install or upgrade, bundle reload,
  storefront catalogue refresh) each override MUST be classified as current, needs review,
  incompatible or orphaned, as defined in `research.md` § R6.
- **FR-032**: A *needs review* override MUST keep applying; an *incompatible* or *orphaned* one MUST
  NOT apply.
- **FR-033**: The editor MUST show the non-current overrides as a filter and as a count on the
  screen, with the old and new default side by side for *needs review*.
- **FR-034**: An operator MUST be able to mark a *needs review* override as reviewed and delete an
  orphaned one.

#### Delivery and performance

- **FR-040**: An edit MUST be visible to every backend process of the instance without a restart,
  and within a few seconds when the cross-process signal is unavailable.
- **FR-041**: Resolving a translated string in the backend MUST NOT read the database per string.
- **FR-042**: The admin's bundle response MUST support conditional requests, so an unchanged bundle
  is not downloaded again.
- **FR-043**: The storefront MUST apply overrides in server-rendered output and in client components,
  without a rebuild, without making a statically renderable page dynamic, and by sending only the
  overridden entries, never a second copy of the catalogue.
- **FR-044**: Caches derived from translated text (the command palette) MUST be refreshed after an
  edit.

#### Cross-cutting

- **FR-050**: Viewing the editor MUST require `translations:read`; saving, reverting, reviewing,
  deleting and importing MUST require `translations:write` (OQ-9). Both codes MUST be labelled in
  English and Polish.
- **FR-051**: Every save, revert, review, delete and import row MUST run as an audited Command,
  recording the text before and after.
- **FR-052**: Keys of a module that is off MUST NOT be listed or writable; its overrides MUST be kept
  and MUST apply again when it is on. An overlay's override files MUST apply only while that overlay
  is on.
- **FR-053**: All new interface text of the editor MUST ship in English and Polish; the module's
  documentation page MUST be updated in English and Polish.

#### Phase 3

- **FR-060**: The operator MUST be able to export the filtered list to CSV and import a CSV of the
  same shape, with a dry run that reports every refused row before writing (OQ-8).
- **FR-061**: A module MAY declare renamed keys so that overrides follow a rename on upgrade.

### Key Entities

- **Translation override** — one per key, language and surface: the text (or one text per plural
  category), the default's fingerprint, the status, a revision, who changed it and when. Instance-wide
  (platform-global).
- **Overlay override file** — a file in an overlay module naming a target namespace and language,
  holding key → text.
- **Storefront catalogue snapshot** — the last known storefront keys and defaults per language, with
  a content fingerprint, so the editor works while the storefront is unreachable.

## Phasing

| Phase | Scope | Notes |
| --- | --- | --- |
| **1 — MVP** | Admin & API surface: override store, resolution layers (module, overlay, operator), editor with search/filters, plural and placeholder validation, preview, revert, status report, permissions, palette, audit, cross-process invalidation, conditional bundle requests, docs | US1–US4, US6, US7 |
| **2** | Storefront surface: catalogue endpoint and snapshot, override delivery to server and client rendering, tag revalidation | US5 — recommended for the same release (OQ-5) |
| **3** | CSV export/import, declared key renames, bulk "mark reviewed" | US8 |
| Later, only on request | Per-sales-channel wording (OQ-1 B), on-page inline editing, whitelisted markup (OQ-4 B), language packs and a third language (OQ-6), machine-suggested translation with spec 151's model credential | not designed beyond the reservations in `research.md` |

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator finds and rewords a given admin label or error message in under one minute,
  without a deploy.
- **SC-002**: After a save, every backend process answers with the new text within 1 second with the
  cross-process signal up, and within 10 seconds without it.
- **SC-003**: Resolving a translated backend string costs no database round trip (today: one per
  string).
- **SC-004**: An admin reload with an unchanged bundle transfers no bundle body (today: about 1.2 MB
  per language).
- **SC-005**: A storefront page's added payload is proportional to the number of overrides, and a
  page that was statically rendered stays so.
- **SC-006**: Every Polish plural override renders the correct form for 0–200 and for fractions.
- **SC-007**: After a module upgrade, every override whose default changed is listed with its status;
  no override renders a placeholder the default no longer fills.

## Clarifications — open owner questions

Each question states the options and the architect's recommendation. The analysis is in
`research.md` at the section named.

- **OQ-1 — Scope of an override** (R2). **A**: the whole instance. **B**: per sales channel, falling
  back to the instance. **C**: per organization. **Recommendation: A** now; B is additive later if a
  shop needs different wording per channel. C is rejected: wording is not data a customer
  organization owns, and it would put a tenant filter on every translated string.
- **OQ-2 — Which module owns it** (R1). **A**: extend `_i18n`, which already owns the bundles and the
  resolver (cannot be switched off; with no overrides it has no effect). **B**: a new module that can
  be switched off, which disables every override at once. **Recommendation: A**.
- **OQ-3 — Message format** (R4). **A**: keep `{name}` placeholders and plural forms as separate
  keys per CLDR category, as today, with no new dependency. **B**: adopt ICU MessageFormat with a
  library. **Recommendation: A**: it already gives correct Polish plurals, the operator edits each
  form in its own field, and B adds a dependency to the backend, the admin and the storefront plus a
  migration of every plural message, for `select`/gender features nobody asked for.
- **OQ-4 — Markup in an override** (R5). **A**: plain text only; a tag is refused. **B**: a small
  allowed set (bold, link) on keys a module marks as rich. **Recommendation: A**: no shipped text uses
  markup, and B needs a sanitiser on every surface.
- **OQ-5 — Storefront in the first release** (R7.2, R8.4). **A**: phases 1 and 2 ship in the same
  release. **B**: storefront in a later release. **Recommendation: A**: storefront wording is likely
  what operators change most; phase 2 is a separate merge request on top of phase 1.
- **OQ-6 — Languages** (R3.3). **A**: English and Polish only. **B**: let an operator add a third
  language by overriding every key. **Recommendation: A**: a third language is a platform-language
  change (shipped bundles, language resolution, storefront locales) and belongs in its own spec,
  together with language packs.
- **OQ-7 — The operator wins over the deployment** (R3). **A**: the operator override is always on
  top, including over an overlay's text. **B**: an overlay may lock keys against operator edits.
  **Recommendation: A**, as requested; nothing asks for locking.
- **OQ-8 — Import/export and on-page editing** (R11, R9). **A**: CSV export/import in phase 3; no
  XLIFF; no on-page inline editing. **B**: add XLIFF. **C**: add Magento-style inline editing on the
  rendered page. **Recommendation: A**; B or C only if a concrete workflow (a translation agency,
  frequent on-page edits) asks for them.
- **OQ-9 — Permission codes** (R10). **A**: new `translations:read` and `translations:write`.
  **B**: reuse `settings:read` / `settings:write`. **Recommendation: A**: rewording what buyers read
  is a different trust level from operating settings, and a copywriter role needs one without the
  other.

## Assumptions

- The shipped languages stay English and Polish; English is the fallback (2026-09-01 policy).
- Overrides number in the tens to a few hundred per instance; nothing here is designed for tens of
  thousands of overrides, though nothing breaks at that size (the editor pages, the snapshot is one
  query).
- One storefront deployment per instance, reachable at the configured storefront base URL. Several
  storefront servers of one deployment are supported with the cache-window delay stated above.
- Translation keys are not part of the versioned contract surface (`research.md` § R6): a renamed
  key is handled by the status report, not by a deprecation cycle.

## Out of Scope

- Operator content already edited in its own module (CMS, e-mail templates, order statuses,
  settings labels, catalogue data).
- Documentation-site translations (`docs/`).
- Splitting the storefront catalogue per locale in the client bundle (an existing cost noted in
  `research.md` § R8.4; worth its own issue).
- Changing how modules author their bundles, beyond aligning the one underscore plural spelling.
