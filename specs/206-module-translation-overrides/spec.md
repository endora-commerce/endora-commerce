# Feature Specification: Operator-editable module translations

**Feature Branch**: `spec/module-translation-overrides`
**Created**: 2026-12-09
**Status**: Draft, every owner question ruled (owner, 2026-12-09; § *Clarifications*, OQ-1 to
OQ-9). No clarification markers remain. Planning (`plan.md`, `tasks.md`) is handed out separately.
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
And a language the operator enables in the language list beyond English and Polish shows English
everywhere, with no way to translate it.

What the operator changes here is **platform prose** — text a developer wrote. Text the shop already
writes itself (CMS pages, e-mail template bodies, order status names, product data) is *operator
content*, is already editable in its own module, and is out of scope.

## Terms

- **Key** — the identity of one message: a namespace (a module id, or `storefront`) and a key
  within it, e.g. `quote_requests` / `actions.submit.label`.
- **Default** — the text a key has before any operator edit: the owning module's bundle, with any
  overlay override applied.
- **Override** — an operator's text for one key in one language, at one scope.
- **Scope** — *instance* (every sales channel) or *one sales channel*. A channel override inherits
  from the instance override, which inherits from the default.
- **Translation language** — a language whose texts can be edited: English, Polish, and every
  language active in the instance's language list (`research.md` § R15).
- **Plural group** — a key whose text depends on a count, written once per CLDR plural category the
  language uses (English: *one*, *other*; Polish: *one*, *few*, *many*, *other*; Japanese: *other*).
- **Placeholder** — a `{name}` in a message that the platform fills with a value (a name, a number).
- **Surface** — where a key is read: *admin & API* (module bundles) or *storefront*.
- **Channel-scoped reader** — a reader for whom the platform knows a sales channel: a buyer or API
  client on a channel request, or a message composed for a record that belongs to a channel. The
  admin UI is never a channel-scoped reader.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — An operator rewords an admin or API message (Priority: P1)

An operator opens **Settings → Translations**, searches "zapytanie ofertowe", finds the quote
request module's submit label and the error a buyer sees when a quote request has expired, changes
both in Polish for the whole instance, and saves. Every administrator sees the new label on their
next screen load, and the API answers the next expired-quote request with the new sentence, on every
server of the instance.

**Why this priority**: it is the request itself, and it covers both the admin and the API with one
mechanism.

**Independent Test**: override one admin label and one error sentence in Polish; reload the admin
and call the endpoint with `Accept-Language: pl` on a second backend process; both show the new
text, English is unchanged.

**Acceptance Scenarios**:

1. **Given** the key `quote_requests` / `actions.submit.label` with Polish default "Wyślij
   zapytanie", **When** the operator saves "Poproś o wycenę" for Polish at instance scope, **Then**
   the admin shows "Poproś o wycenę" after a reload, and the English text is unchanged.
2. **Given** an override of an error sentence, **When** any backend process answers that error in
   Polish, **Then** the response's `error.message` is the override and `error.code` is unchanged.
3. **Given** two backend processes, **When** the override is saved through one, **Then** the other
   answers with it without a restart.
4. **Given** the list, **When** the operator filters by module, by surface, by "overridden only" or
   by "missing in a language", or searches by key or by text in any translation language, **Then**
   only matching keys are listed, each with its default and effective text per language.

---

### User Story 2 — Different wording per sales channel (Priority: P1)

The instance has a B2B channel and a B2C channel. The operator picks the scope **B2C** in the
editor's scope picker and changes "Request a quote" to "Ask for a price" for that channel only. The
B2B storefront and the API on B2B requests keep the instance wording; the admin keeps the instance
wording everywhere.

**Why this priority**: owner ruling OQ-1.

**Independent Test**: save an instance override and a different channel override of the same key;
a storefront page and an API reply on that channel show the channel text, on another channel the
instance text, in the admin the instance text.

**Acceptance Scenarios**:

1. **Given** the scope picker set to a channel, **When** the operator opens a key, **Then** each
   language field shows the effective text and where it is inherited from (instance override,
   overlay `<id>`, module `<id>`, or English fallback).
2. **Given** a channel override, **When** the operator chooses **Reset to inherited**, **Then** the
   channel override is removed and the channel shows the instance text again; the instance override
   is untouched.
3. **Given** a channel override and an instance override of the same key, **When** the instance
   override changes, **Then** the channel keeps its own text, and other channels show the new
   instance text.
4. **Given** a channel override of an error sentence, **When** a buyer's request on that channel
   gets that error, **Then** the reply carries the channel text; **when** an administrator gets the
   same error in the admin, **then** the reply carries the instance text.
5. **Given** an order on that channel, **When** the platform sends its e-mail or customer
   notification, **Then** the channel text is used.

---

### User Story 3 — Plurals are edited per form and render correctly for every count (Priority: P1)

The operator edits "{count} items in the cart". The editor shows the forms the language uses —
four for Polish (one, few, many, other), two for English, one for Japanese — with a preview at counts
that exercise every form.

**Why this priority**: an edit that breaks declension is worse than no edit.

**Independent Test**: override a plural group in Polish; render it at 1, 2, 5, 12, 22 and 1.5;
each count uses the right form. Repeat for a language with a different set of forms.

**Acceptance Scenarios**:

1. **Given** a plural group, **When** the operator opens it in a language, **Then** the editor
   shows exactly the forms that language requires, each with its own field and preview.
2. **Given** a Polish override missing the *many* form, **When** the operator saves, **Then** the
   save is refused and the missing form is named.
3. **Given** a saved Polish plural override, **When** a screen renders 22 items, **Then** it uses
   the *few* form, and 12 items uses *many*.
4. **Given** a language with no text for a plural group, **When** a count is rendered, **Then** the
   whole group falls back to English and the English form is chosen with English rules (never a
   mix of two languages' forms).

---

### User Story 4 — An operator translates into a language no module ships (Priority: P1)

The operator activates German in the language list. **Settings → Translations** now offers German;
the editor shows the English default as the source of every key, the German field empty, and German
at 0 % complete. The operator translates the storefront checkout keys; German buyers see German
there and English everywhere else.

**Why this priority**: owner ruling OQ-6.

**Independent Test**: activate a language no bundle ships; translate one key; a reader in that
language sees the translation for that key and English for every other key.

**Acceptance Scenarios**:

1. **Given** a language active in the language list, **When** the operator opens the editor,
   **Then** that language is selectable, and an inactive one is not.
2. **Given** a language with no shipped text, **When** the operator opens a key, **Then** the
   English default is shown as the source text.
3. **Given** the editor, **When** the operator looks at a language, **Then** its completeness is
   shown overall, per surface and per module, and the list can be filtered to keys still missing.
4. **Given** a language deactivated in the language list, **Then** its overrides are kept, not
   applied and not editable, and return when it is reactivated.
5. **Given** an administrator, **When** they choose an active language as their admin language,
   **Then** the admin renders their overrides in that language and English for the rest.

---

### User Story 5 — Placeholders cannot be broken (Priority: P1)

The operator edits "Hello, {name}" and the editor offers `{name}` as an insertable chip and shows a
preview with a sample value.

**Acceptance Scenarios**:

1. **Given** a default with `{name}`, **When** the override uses `{customer}`, **Then** the save is
   refused and the allowed placeholders are listed.
2. **Given** a default with `{count}` and `{name}`, **When** the override omits `{name}`, **Then**
   the save succeeds and the editor warns that the value will not be shown.
3. **Given** an override containing a tag its default does not use (`<b>` on a plain key, or HTML
   such as `<a href=…>`), **When** the operator saves, **Then** it is refused.
4. **Given** a default "Accept the <link>terms of sale</link>", **When** the Polish override reads
   "Akceptuję <link>regulamin sklepu</link>", **Then** it is accepted, and the storefront renders the
   link text as a link to the address the page's code supplies.

---

### User Story 6 — Revert to the default (Priority: P1)

**Acceptance Scenarios**:

1. **Given** an instance override, **When** the operator reverts it for one language, **Then** the
   default is shown again wherever no channel override applies, and the other languages' overrides
   are untouched.
2. **Given** any save, revert or reset, **When** an auditor opens the audit log, **Then** there is
   one entry with the operator, the key, the language, the scope, and the text before and after.

---

### User Story 7 — The storefront's wording is edited the same way (Priority: P1, ruled OQ-5 = A)

The operator switches the surface filter to *Storefront*, changes "Dodaj do koszyka" to "Do
koszyka", and the storefront shows the new text on product pages rendered on the server and in the
interactive add-to-cart button.

**Independent Test**: override a key rendered by a server component and one rendered by a client
component; both show it after the edit, without a storefront rebuild; the pages stay server-rendered.

**Acceptance Scenarios**:

1. **Given** the storefront is reachable, **When** the operator opens the storefront surface,
   **Then** every storefront key is listed with its defaults.
2. **Given** a storefront override is saved, **When** a buyer loads a page on an affected channel,
   **Then** server- and client-rendered texts both show it, at the latest after the storefront's
   cache window.
3. **Given** the storefront is unreachable, **When** the operator opens the surface, **Then** the
   last known catalogue is listed with a notice, and existing overrides stay editable.

---

### User Story 8 — A deployment ships its own wording in an overlay (Priority: P2)

A deployment's developer adds `i18n/overrides/quote_requests.pl.json` to the deployment's overlay
module. After deploy, the instance uses that wording; the editor shows the key's source as
"overlay", and an operator may still override it at instance or channel scope.

**Acceptance Scenarios**:

1. **Given** an overlay override file for a key, **When** the instance boots, **Then** that text is
   the key's default, shown with source "overlay `<id>`".
2. **Given** an operator override of the same key, **Then** the operator's text wins (OQ-7 = A).
3. **Given** the overlay module is switched off, **Then** its override files stop applying and the
   module's own text returns.
4. **Given** an overlay override naming a key that does not exist or a placeholder the default does
   not offer, **Then** the deployment's CI fails.

---

### User Story 9 — After a module upgrade, the operator sees which overrides need attention (Priority: P2)

**Acceptance Scenarios**:

1. **Given** an override, **When** an upgrade changes that key's default text, **Then** the override
   keeps applying and is listed as *needs review*, showing the default it was translated from and
   the new default.
2. **Given** an override using `{name}`, **When** an upgrade removes `{name}` from the default,
   **Then** the override stops applying, the inherited text renders, and it is listed as
   *incompatible*.
3. **Given** an override, **When** an upgrade removes the key or the module is uninstalled, **Then**
   the override is listed as *orphaned* and can be deleted.
4. **Given** a *needs review* override, **When** the operator marks it reviewed, **Then** it is
   current again and the action is audited.

---

### User Story 10 — Export and import for a translator (Priority: P3, OQ-8 = A)

The operator exports the filtered list as CSV, a translator edits it in a spreadsheet, and the
operator imports it: a dry run lists every refused row with its reason before anything is written.

### Edge Cases

- **A key missing in Polish** (coverage gap): the operator may write a Polish override; until then
  Polish readers see English, as today.
- **An English override with no override in another language**: readers of that language keep its
  own text; the editor warns that other languages still show the original wording. A language with
  no text at all for the key falls back to the **effective** English text, overrides included.
- **A channel override in a language that only has English text**: allowed; it is a channel
  translation like any other.
- **A key whose module is off** (either axis): not listed, refused by the write API; its overrides
  are kept and return when the module is on (Principle XVII).
- **A sales channel deactivated or deleted**: its overrides stop applying; a deleted channel's
  overrides are listed as *orphaned*.
- **An admin-only key edited at channel scope** (a permission label, a palette label): allowed, and
  the editor states that channel wording reaches buyer-facing readers only; the admin always shows
  the instance wording.
- **The admin chrome bundle**: its keys appear under the platform namespace; the pre-sign-in login
  screen is worded in English only by an existing ruling and is not covered.
- **Two administrators edit the same key**: the second save answers a version conflict and shows
  the current text.
- **An override equal to the inherited text**: saving it is allowed and stored (it survives a later
  change of what it inherits); the editor says it currently matches.
- **A language that `Intl.PluralRules` does not know**: plural groups in it require the *other* form
  only, and the editor says so.
- **Text set by the shop elsewhere** (CMS, e-mail bodies, order statuses, setting labels): not
  listed; those are edited in their own modules.
- **A storefront with several servers**: an edit reaches the server that received the refresh signal
  at once and the others within the storefront's cache window (stated in the editor).

## Requirements *(mandatory)*

### Functional Requirements

#### Coverage and layers

- **FR-001**: The system MUST let an operator override, per language and scope, any key of any
  installed module's bundle, including the admin chrome bundle and overlay modules' own keys.
- **FR-002**: An override MUST apply to every reader of the key: admin screens, and every reply,
  notification, e-mail or document the backend words from module bundles — subject to FR-008.
- **FR-003**: The system MUST let an operator override, per language and scope, any key of the
  storefront's catalogue.
- **FR-004**: The effective text of a key, for a reader in language L with channel C, MUST be the
  first found of: channel override (C, L); instance override (L); overlay override (L); owning
  module's or storefront catalogue's text (L); then the same chain in English; then the existing
  placeholder. A reader with no channel skips the first step.
- **FR-005**: An overlay module of the deployment MUST be able to ship overrides of another module's
  keys and of storefront keys, at instance scope; a core module or an installed package MUST NOT
  (refused at startup).
- **FR-006**: Overrides MUST be storable at instance scope and at the scope of one sales channel
  (OQ-1).
- **FR-007**: The translation languages MUST be English, Polish and every language active in the
  instance's language list; overrides MUST be accepted for any of them, including a language no
  module ships (OQ-6).
- **FR-008**: The channel step of FR-004 MUST apply to channel-scoped readers only:
  (a) a storefront page on its resolved channel; (b) an API reply to a request whose actor is not an
  administrator, on the channel the request resolved (bound API key, `X-Sales-Channel` header,
  `salesChannel` query, host map, system default — the platform's existing order);
  (c) a message composed outside a request — e-mail, customer notification, document — for a record
  that belongs to a channel, on that record's channel. The admin UI, every reply on an
  `/api/v1/admin/*` path and every message addressed to administrators MUST use instance scope.

#### Languages

- **FR-010**: The editor MUST offer exactly the translation languages; a language deactivated in the
  language list MUST NOT be editable, and its overrides MUST be kept and not applied until it is
  reactivated.
- **FR-011**: For a language with no shipped text for a key, the editor MUST show the English
  default (effective at the chosen scope) as the source text.
- **FR-012**: The editor MUST show each language's completeness — overall, per surface and per
  module — counting a key as translated when the language has its own text from a module, an
  overlay or an instance override, and a plural group only when every form the language requires is
  present.
- **FR-013**: An administrator MUST be able to choose any translation language as their admin
  language.
- **FR-014**: A request MUST be answered in a translation language when its language signal names
  one, by primary language subtag (`de-AT` → `de`), and in English otherwise.
- **FR-015**: A plural group MUST fall back between languages as a whole: when the reader's language
  has no text for the group, the English group is used and its form is selected with English rules.

#### Editing

- **FR-020**: The editor MUST list keys with their default and effective text per language, their
  module, their source (module / overlay), their placeholders and their shape (message / plural).
- **FR-021**: The list MUST be searchable by key and by text in any translation language, and
  filterable by surface, module, source, "overridden at this scope", "missing in a language" and
  override status.
- **FR-022**: The editor MUST have a scope picker (instance, or one active sales channel) and, at
  every scope, MUST show for each field where the effective text is inherited from.
- **FR-023**: At channel scope the editor MUST offer **Reset to inherited** per language; at
  instance scope it MUST offer **Revert to default** per language.
- **FR-024**: For a plural group the editor MUST show one field per plural category the language
  requires (`Intl.PluralRules`), and a preview at counts that exercise every one of them.
- **FR-025**: The editor MUST offer the key's placeholders as insertable tokens and preview the text
  with sample values.
- **FR-026**: The editor MUST be reachable from the command palette (Principle XVI) and from the
  Settings area.

#### Validation

- **FR-030**: A save MUST be refused when it uses a placeholder the default does not offer (the
  offered set is the union over the key's shipped languages).
- **FR-031**: A save of a plural group MUST be refused when a category the target language requires
  is missing.
- **FR-032**: A save MUST be refused when it is empty or longer than 2,000 characters.
- **FR-033**: A save MUST succeed with a warning when it omits a placeholder the default uses, when
  it is more than twice the default's length, or when it adds a line break to a one-line default.
- **FR-034**: No surface MAY render a translation or an override as raw HTML.
- **FR-035**: A save MUST be refused with a version conflict when the override changed since the
  operator opened it.

#### Formatting (OQ-4 = B)

- **FR-036**: A message MAY contain paired tag placeholders from a closed set — `<b>…</b>`,
  `<i>…</i>`, `<link>…</link>`, and named links `<link:name>…</link:name>` for a message with more
  than one link — with no attributes; any other tag, a malformed tag or an attribute MUST be refused.
- **FR-037**: A key MUST be formatted only when its default (in its shipped languages) uses tags; a
  save MUST be refused unless it uses exactly the default's tags — the same names, the same number of
  each — in any order and position; a key's shipped languages MUST agree on that set (checked in CI).
- **FR-038**: A link's address MUST come from the consuming code or a variable it supplies, never
  from the translation.
- **FR-039**: Formatted messages MUST be rendered as elements, never as HTML: in the admin and the
  storefront as React elements (bold, emphasis, the caller's link component); in e-mail HTML by the
  renderer writing the elements itself with every text node and the supplied address escaped, and in
  the e-mail text part as plain text with a link as "text (address)"; in plain-text uses (API
  messages, notifications, titles, accessible labels) with the tags removed and their text kept.

#### Upgrades

- **FR-040**: Every override MUST record a fingerprint of the text it was written against (what it
  inherits at its scope).
- **FR-041**: After any change of what overrides inherit from (startup, module install or upgrade,
  bundle reload, storefront catalogue refresh, an instance override change beneath a channel
  override) each override MUST be classified as current, needs review, incompatible or orphaned, as
  defined in `research.md` § R6.
  *Amended (issue #2483):* after a module install or upgrade through `module:install`, the
  classification is completed by the next startup or bundle reload (`i18n:reload`), not by the
  install itself: the install runs in a command that composes no platform, so it can reach neither
  the Command Bus nor the sales channels. The install publishes the module state change, on which
  every running backend drops its translation snapshot, and when it changed a bundle the database
  already held it prints an `i18n:reload` hint.
- **FR-042**: A *needs review* override MUST keep applying; an *incompatible* or *orphaned* one MUST
  NOT apply.
- **FR-043**: The editor MUST show the non-current overrides as a filter and as a count on the
  screen, with the old and new inherited text side by side for *needs review*.
- **FR-044**: An operator MUST be able to mark a *needs review* override as reviewed and delete an
  orphaned one.

#### Delivery and performance

- **FR-050**: An edit MUST be visible to every backend process of the instance without a restart,
  and within a few seconds when the cross-process signal is unavailable.
- **FR-051**: Resolving a translated string in the backend MUST NOT read the database per string.
- **FR-052**: Every cache of resolved text MUST be keyed by language and, where the reader is
  channel-scoped, by channel.
- **FR-053**: The admin's bundle response MUST support conditional requests, so an unchanged bundle
  is not downloaded again.
- **FR-054**: The storefront MUST apply overrides in server-rendered output and in client components,
  without a rebuild, without making a statically renderable page dynamic, and by sending only the
  overridden entries for the page's language and channel, never a second copy of the catalogue.
- **FR-055**: Caches derived from translated text (the command palette) MUST be refreshed after an
  edit and after the set of translation languages changes.

#### Cross-cutting

- **FR-060**: Viewing the editor MUST require `translations:read`; saving, reverting, resetting,
  reviewing, deleting and importing MUST require `translations:write` (OQ-9 = A). Both codes MUST be
  labelled in English and Polish.
- **FR-061**: Every save, revert, reset, review, delete and import row MUST run as an audited Command,
  recording the scope and the text before and after.
- **FR-062**: Keys of a module that is off MUST NOT be listed or writable; its overrides MUST be kept
  and MUST apply again when it is on. An overlay's override files MUST apply only while that overlay
  is on.
- **FR-063**: All new interface text of the editor MUST ship in English and Polish; the module's
  documentation page MUST be updated in English and Polish.

#### Phase 3 (OQ-8 = A)

- **FR-070**: The operator MUST be able to export the filtered list to CSV and import a CSV of the
  same shape, with a dry run that reports every refused row before writing.
- **FR-071**: A module MAY declare renamed keys so that overrides follow a rename on upgrade.
  *Amended (issue #2483):* the overrides follow the rename at the next startup or bundle reload
  (`i18n:reload`) after the upgrade, for the reason FR-041's amendment gives.

### Key Entities

- **Translation override** — one per surface, key, language and scope (instance, or one sales
  channel): the text (or one text per plural category), the fingerprint of what it inherits, the
  status, a revision, who changed it and when. Platform-global; the channel is a reference, not a
  tenant.
- **Overlay override file** — a file in an overlay module naming a target namespace and language,
  holding key → text; instance scope.
- **Storefront catalogue snapshot** — the last known storefront keys and defaults per language, with
  a content fingerprint, so the editor works while the storefront is unreachable.
- **Translation language** — derived, not stored: English, Polish, and the primary subtags of the
  languages active in the `languages` module's list.

## Phasing

| Phase | Scope | Notes |
| --- | --- | --- |
| **1 — MVP** | Admin & API surface: override store with instance and channel scope, resolution layers, every translation language, admin language choice widened, editor with scope picker, inheritance display, search, filters, completeness, plural, placeholder and tag validation, formatted-message renderers, preview, revert/reset, status report, permissions, palette, audit, cross-process invalidation, conditional bundle requests, docs | US1–US6, US8, US9 |
| **2 — same release (OQ-5 = A)** | Storefront surface: catalogue endpoint and snapshot, override delivery per language and channel to server and client rendering, tag revalidation | US7; a separate merge request on top of phase 1 |
| **3** | CSV export/import (OQ-8 = A), declared key renames, bulk "mark reviewed" | US10 |
| Later, only on request | Language packs shipped by packages (`research.md` § R3.3), regional variants worded differently (`de-AT` vs `de-DE`, § R15.2), channel scope in overlay files, machine-suggested translation with spec 151's model credential | not designed beyond the reservations in `research.md`; on-page inline editing and XLIFF are ruled out (OQ-8 = A) |

The formatting mechanism (OQ-4 = B) — grammar, validation and the three renderers — ships in
phase 1, tested over a fixture key, so the first module that ships a formatted default needs no
platform change (`research.md` § R5.2).

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator finds and rewords a given admin label or error message in under one minute,
  without a deploy.
- **SC-002**: After a save, every backend process answers with the new text within 1 second with the
  cross-process signal up, and within 10 seconds without it.
- **SC-003**: Resolving a translated backend string costs no database round trip (today: one per
  string), whatever the language and channel.
- **SC-004**: An admin reload with an unchanged bundle transfers no bundle body (today: about 1.2 MB
  per language).
- **SC-005**: A storefront page's added payload is proportional to the number of overrides for its
  language and channel, and a page that was statically rendered stays so.
- **SC-006**: Every plural override renders the correct form for 0–200 and for fractions in English,
  Polish and one language with a different set of forms.
- **SC-007**: After a module upgrade, every override whose inherited text changed is listed with its
  status; no override renders a placeholder the default no longer fills.
- **SC-008**: Activating a language makes it editable without a deploy, and its completeness is shown
  from the first screen load.

## Clarifications

### Rulings (owner, 2026-12-09)

- **OQ-1 — Scope of an override: per sales channel, inheriting from the instance.** Precedence:
  channel override → instance override → overlay → module → the same chain in English. The admin has
  a channel scope picker, shows where a value is inherited from and offers *Reset to inherited*.
  Which readers are channel-scoped and how the API resolves the channel: FR-008, `research.md`
  § R2 and § R16. Cache keys include the channel (FR-052).
- **OQ-2 — Owner module: A**, extend `_i18n`.
- **OQ-3 — Message format: A**, `{name}` placeholders and plural forms as separate keys per CLDR
  category; no new dependency.
- **OQ-4 — Formatting: B, tag placeholders** (the owner allowed Magento's approach or the
  recommendation, and chose the recommendation). A closed tag set — `<b>`, `<i>`, `<link>` and named
  `<link:name>` — used only where the module's default uses it; an override must use exactly the
  default's tags, in any order, and no unknown tag; a link's address comes from code or a variable,
  never from the translation; the admin and the storefront render React elements, e-mails render
  escaped elements in HTML and plain text in the text part, plain-text uses strip the tags. Magento's
  raw HTML in translations is recorded as rejected. FR-036 to FR-039, `research.md` § R5.2.
- **OQ-5 — Storefront: A**, phases 1 and 2 in the same release.
- **OQ-6 — Languages: every language an operator can select** (changed from the recommendation).
  The translation languages are English, Polish and every language active in the language list; a
  language with no shipped text falls back to English per key; overrides are accepted for any of
  them; the editor shows the English default as the source; plural forms follow
  `Intl.PluralRules` per language; completeness is shown per language. `research.md` § R15.
- **OQ-7 — Precedence: A**, the operator override is always on top; overlays cannot lock keys.
- **OQ-8 — Import/export: A**, CSV export and import in phase 3; no XLIFF; no on-page inline
  editing.
- **OQ-9 — Permissions: A**, new `translations:read` and `translations:write`.

## Assumptions

- English is the fallback (2026-09-01 policy). The modules keep shipping English and Polish bundles;
  other languages are written by operators (or later by language packs).
- Overrides number in the hundreds to a few thousand per instance — more when an operator translates
  a whole new language (about 20,000 keys); the snapshot build and the editor's paging are sized for
  that (`research.md` § R8).
- One storefront deployment per instance, reachable at the configured storefront base URL. Several
  storefront servers of one deployment are supported with the cache-window delay stated above.
- Translation keys are not part of the versioned contract surface (`research.md` § R6): a renamed
  key is handled by the status report, not by a deprecation cycle.
- Regional variants of one language (`de-DE`, `de-AT`) share one set of overrides
  (`research.md` § R15).

## Out of Scope

- Operator content already edited in its own module (CMS, e-mail templates, order statuses,
  settings labels, catalogue data).
- Documentation-site translations (`docs/`).
- Splitting the storefront catalogue per locale in the client bundle (an existing cost noted in
  `research.md` § R8.4; worth its own issue).
- Per-organization wording (rejected under OQ-1).
- Changing how modules author their bundles, beyond aligning the one underscore plural spelling.
