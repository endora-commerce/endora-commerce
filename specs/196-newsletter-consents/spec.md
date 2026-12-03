# Feature Specification: Newsletter Signup with Multiple Consents

**Feature Branch**: `feat/196-newsletter-consents`
**Created**: 2026-12-02
**Status**: Draft
**Input**: User description: "Newsletter signup with multiple consents — a signup form with several
required consents (for example a marketing consent and a privacy-policy acceptance) and an
informational GDPR clause shown under them. The server must verify and record what was consented
to; today it records consent for any request."

## Context — the state this feature starts from

This is a generic EU/GDPR need: an operator must be able to show several separate consents on a
newsletter signup, make some of them mandatory, show the controller's information clause beneath
them, and later **prove** which consent text each subscriber accepted, when and in which language.

What the tree does today (verified on `origin/master`):

- **One consent, checked only in the browser.** The `newsletter.Signup` Page Builder block —
  declared in `packages/modules/newsletter/src/manifest.ts` (`blocks`), rendered by
  `packages/cms-components/src/components/NewsletterSignupForm.tsx` — has a single
  `consentLabel` field (≈ line 595) and one checkbox, verified by the browser (≈ line 248). Its
  no-JavaScript path is a plain form POST to `storefront/app/newsletter/subscribe/route.ts`, which
  answers `303` back to the page (block header comment ≈ line 42); that handler checks
  `consent === 'on'` itself and forwards nothing about consent.
- **The API carries no consent at all.** `newsletterSubscribeRequestSchema` (≈ line 436) and
  `selfSubscribeRequestSchema` (≈ line 464) in `packages/contracts/src/newsletter.ts` have no
  consent member.
- **The server never verifies consent (core defect).**
  `packages/modules/newsletter/src/backend/commands/subscribe-subscriber.command.ts` sets
  `consentAt ??= new Date()` unconditionally, so any direct POST to
  `/api/v1/newsletter/subscribe` records a consent the person never gave, and the recorded
  moment says nothing about *what* was consented to.
- **Other subscribe surfaces with no or a different consent.** The registration page
  (`storefront/app/(auth)/register-customer/page.tsx`) shows one checkbox labelled by the
  `newsletter_consent` CMS block that `packages/modules/newsletter/src/backend/services/consent-block-seeder.ts`
  seeds; the reusable `storefront/components/newsletter/NewsletterSignup.tsx` form shows none; the
  account page `storefront/app/(account)/newsletter/page.tsx` subscribes with none.
- **Admin evidence.** `exportCsv` in
  `packages/modules/newsletter/src/backend/services/subscriber-admin.service.ts` exports one
  `consentAt` column. There is no per-subject data export in `newsletter`.
- **Erasure and merge.** `delete-subscriber.command.ts` removes the subscriber (bridges cascade);
  `packages/modules/newsletter/src/backend/merge/organization-merge-participant.ts` re-points
  subscribers in an Organization merge; `newsletter` does **not** react to a customer account's
  anonymisation (`customer_account.anonymized.v1`, raised by
  `packages/modules/customer_accounts/src/backend/commands/customer-account-anonymize.command.ts`)
  today, so a subscriber owned by an anonymised account keeps its address.
- **Precedent to align with.** The `forms` module (`specs/170-forms-module/`) stores a snapshot of
  each consent as shown: `formConsentRecordSchema` / `FormConsentRecord` (`fieldKey`, `kind` from
  `FORM_CONSENT_KINDS = privacy | marketing | terms`, `given`, `text`) in
  `packages/contracts/src/forms.ts`, held in the `consents` column of
  `packages/modules/forms/src/backend/entities/form-entry.entity.ts` and built by
  `consentRecords()` in `packages/modules/forms/src/backend/services/submission/submission-service.ts`
  — the text in the submission language, resolved by the server, never posted by the client.

Out of this feature's reach and unchanged: `cms.NewsletterSignup`, the block that posts to an
external newsletter service (it does not subscribe through this platform).

## User Scenarios & Testing *(mandatory)*

### User Story 1 - The server refuses a signup that lacks a required consent (Priority: P1)

A visitor (or any client calling the public API) subscribes to the newsletter. The platform
accepts the signup only when every consent the operator has marked as required for that sales
channel has been given, and it records exactly which consents were given, with the text in the
language the visitor saw. A request that omits a required consent is refused and nothing is
recorded — whatever the client claims.

**Why this priority**: This closes the core defect: today any request records a consent nobody
gave. Without it, nothing else in this feature is evidence of anything.

**Independent Test**: With two active required consent definitions on a channel, call the public
subscribe endpoint (a) with no consent codes, (b) with one, (c) with both. (a) and (b) are refused
naming the missing code(s) and create no subscriber; (c) creates a subscriber with two consent
records whose text matches the definitions in the request language.

**Acceptance Scenarios**:

1. **Given** required definitions `marketing_email` and `privacy_policy` are active on the
   request's channel, **When** a subscribe request carries neither, **Then** it is refused as a
   validation failure (HTTP 422) whose details list both codes as missing, and no subscriber,
   consent record, confirmation e-mail or audit entry is created.
2. **Given** the same definitions, **When** a request carries only `marketing_email`, **Then** it
   is refused naming `privacy_policy` only.
3. **Given** the same definitions, **When** a request carries both codes and language `pl-PL`,
   **Then** the subscriber is created and holds two consent records, each with the definition's
   `pl-PL` text as it was at that moment, the language `pl-PL`, the submission time and the
   signup source.
4. **Given** a request that also sends consent text, a label or a "given" flag, **When** it is
   processed, **Then** only the codes are read; any client-sent text is ignored and never stored.
5. **Given** a request carrying a code that is unknown, inactive, or not applicable on the
   request's channel, **When** it is processed, **Then** that code is ignored (not recorded) and
   the outcome depends only on the required set.
6. **Given** no required definition is active on the channel, **When** a request carries no
   codes, **Then** it is accepted and records no consent.

---

### User Story 2 - An operator defines the consents once and every signup form uses them (Priority: P1)

An operator opens *Newsletter → Consents* in the admin, creates the consents the business needs —
each with a stable code, a type (marketing / privacy / terms), the text in every storefront
language (rich inline text, links allowed), a *required* flag, an *active* flag and optionally the
sales channels it applies to — and orders them. Every newsletter signup surface on the storefront
then shows those consents.

**Why this priority**: Definitions are the single source of truth both the server and every form
read; two forms can no longer show different texts for the same consent.

**Independent Test**: Create two definitions in the admin; open a storefront page with the signup
block, the registration page and the account newsletter page — all three show both checkboxes with
the configured text in the page language.

**Acceptance Scenarios**:

1. **Given** an operator with newsletter write permission, **When** they create a definition with
   code, type, texts, required and active, **Then** it is listed on the Consents screen and offered
   to the signup surfaces on the channels it applies to.
2. **Given** a definition that has been granted at least once, **When** the operator tries to
   delete it, **Then** deletion is refused and deactivation is offered instead; its code can never
   be changed or reused.
3. **Given** a definition has no text in a storefront language, **When** a page in that language
   renders it, **Then** the text in the platform default language is shown, and the admin list
   marks the definition as untranslated for that language.
4. **Given** a definition bound to channel A only, **When** a page is rendered on channel B,
   **Then** that definition is neither shown nor required there.
5. **Given** the operator edits a definition's text, **When** a visitor subscribes afterwards,
   **Then** the new text is recorded for them, and consents recorded earlier keep the text that was
   shown at the time.

---

### User Story 3 - An editor builds a signup block with several consents and an information clause (Priority: P2)

A content editor places the `newsletter.Signup` block on a page, picks which consent definitions it
shows and in what order, and writes an informational clause (for example the controller's GDPR
information notice) that appears under the checkboxes. A visitor sees one checkbox per consent,
each with its own error message when a required one is left unticked, with or without JavaScript.

**Why this priority**: This is the visible deliverable of the request, but it depends on US1 and
US2.

**Independent Test**: Configure the block with two required consents and a footnote; submit it
with JavaScript off and nothing ticked — the page returns with an error beside each checkbox; tick
both and submit — the subscription succeeds.

**Acceptance Scenarios**:

1. **Given** a block that selects `privacy_policy` then `marketing_email` and has a footnote,
   **When** the page renders, **Then** the two checkboxes appear in that order, each labelled with
   its definition text, and the footnote appears below them.
2. **Given** a block that does not select a definition that is required on the page's channel,
   **When** the page renders, **Then** that required definition is still shown (after the selected
   ones, in definition order), and the editor shows a notice in the block's settings that it will
   be.
3. **Given** a visitor with JavaScript who leaves one required checkbox unticked, **When** they
   submit, **Then** the form is not sent, the error message appears at that checkbox only, focus
   moves to it, and the typed e-mail is kept.
4. **Given** a visitor without JavaScript who leaves both required checkboxes unticked, **When**
   they submit, **Then** the server-side handler refuses the signup and the page reloads at the
   form with an error at each unticked checkbox (the outcome is in the server-rendered page).
5. **Given** a required definition was added after the page was rendered and is therefore not on
   the page, **When** the visitor submits, **Then** the refusal is shown as a general consent error
   asking the visitor to reload, rather than failing silently.

---

### User Story 4 - An operator sees and exports what each subscriber consented to (Priority: P2)

In the admin subscriber detail, an operator sees every consent record of the subscriber — the
consent, its text exactly as shown, the language, when it was given, through which surface, and
when it was withdrawn. The subscriber CSV export carries the consent data too.

**Why this priority**: This is the evidence a controller must be able to produce on request.

**Independent Test**: Subscribe with two consents, unsubscribe, subscribe again; the detail shows
four records — two withdrawn, two active — each with text, language, date and source; the CSV row
carries the same records.

**Acceptance Scenarios**:

1. **Given** a subscriber with consent records, **When** an operator with newsletter read
   permission opens their detail, **Then** each record shows the definition's code and type, the
   text as shown (rendered, links visible), the language, the grant time, the source and — when
   withdrawn — the withdrawal time, newest first.
2. **Given** a subscriber created before this feature, **When** their detail opens, **Then** it
   states that consent was recorded on the stored date without an itemised text, and shows no
   invented records.
3. **Given** a filtered subscriber export, **When** it is downloaded, **Then** each row carries
   the subscriber's consent records (code, type, language, grant time, withdrawal time) in addition
   to the existing columns, which keep their names and order.

---

### User Story 5 - Unsubscribing withdraws the consents; erasure removes them (Priority: P2)

When a subscriber unsubscribes — by the e-mail link, from their account, or by an operator — every
active consent of theirs is marked withdrawn at that moment. When an operator deletes a
subscriber, or the customer account that owns the subscriber is anonymised, the consent records go
with it; an Organization merge keeps them attached to the subscriber it moves.

**Why this priority**: Withdrawal and erasure are GDPR obligations; a consent table that outlives
them is a liability.

**Independent Test**: Unsubscribe via token — all records get a withdrawal time; delete a
subscriber — no record remains; anonymise the owning account — no subscriber or record of that
account remains; merge two organizations — the moved subscriber's records are unchanged.

**Acceptance Scenarios**:

1. **Given** a subscriber with two active consents, **When** they unsubscribe through any
   unsubscribe path, **Then** both records get the same withdrawal time and remain visible as
   history.
2. **Given** an already-unsubscribed subscriber, **When** an unsubscribe is repeated, **Then** no
   record changes.
3. **Given** a subscriber with consent records, **When** an operator deletes the subscriber,
   **Then** no consent record of that subscriber remains.
4. **Given** a subscriber owned by a customer account, **When** that account is anonymised,
   **Then** the subscriber and all its consent records are erased.
5. **Given** an Organization merge that moves the subscriber, **When** it completes, **Then** the
   subscriber's consent records are unchanged and still attached to it.

---

### User Story 6 - Registration, the account page and other storefront signups use the same consents (Priority: P3)

A shopper subscribing while registering, a signed-in customer subscribing from their account page,
and any other first-party signup form see the same applicable consents and are held to the same
required set.

**Why this priority**: Once the server enforces the required set (US1), every first-party surface
must offer it or its signups fail; registration in particular subscribes best-effort and would
otherwise fail silently.

**Independent Test**: With two required definitions, register with the newsletter consents ticked —
the account is subscribed with two records; register with one ticked — the account is created, not
subscribed, and the visitor is told so; subscribe from the account page — the same two checkboxes
are required.

**Acceptance Scenarios**:

1. **Given** required definitions on the channel, **When** a visitor registers and ticks all of
   them, **Then** the account is created and subscribed, with one consent record per definition
   and source `registration`.
2. **Given** the same, **When** the visitor ticks some but not all newsletter consents, **Then**
   the browser shows an error at each unticked required one before submitting; if the form is
   still submitted, registration succeeds, no subscription is made, and the visitor is told the
   newsletter subscription was not made.
3. **Given** the visitor ticks none of the newsletter consents, **When** they register, **Then**
   registration succeeds without a subscription and without an error.
4. **Given** a signed-in customer on their account newsletter page, **When** they subscribe,
   **Then** they must tick the required consents, and the records carry source `account`.

---

### Edge Cases

- **Definition deactivated after the block was published**: the block no longer renders it and the
  server no longer requires or records it; a stale page that still posts its code has that code
  ignored. The block's stored selection keeps the code (non-destructive); the editor shows it as
  inactive.
- **Required flag switched on after publication**: from that moment the server requires it; a page
  rendered before that does not show it, so its submissions are refused with the general consent
  error (US3 scenario 5) until the page re-renders. Existing subscribers are not affected
  and stay mailable (FR-024).
- **Required flag switched off**: the definition is still shown if the block selects it, as an
  optional checkbox; the server stops requiring it.
- **Language switch / missing translation**: the language recorded is the language of the text
  actually rendered — the request's storefront language, or the platform default language when the
  definition has no text in it. Rendering and recording use the same rule, so the stored text is
  the shown text.
- **Re-subscribe of an existing subscriber**: the required set is enforced again; each submission
  appends new records (an earlier active record of the same code stays, the newest is current);
  `consent_at` moves to the new submission time; status and confirmation follow today's rules.
- **Logged-in self-subscribe**: there is no block; the account page renders the applicable
  definitions for the request's channel and the server enforces the same required set.
- **Double opt-in**: records are written at submission with that grant time; confirming later does
  not change them (confirmation stays `confirmedAt`). A pending subscriber who never confirms
  keeps the records of what they submitted.
- **Unticked optional consent**: not recorded (only given consents are records); see Decisions.
- **A required definition bound to a channel the request does not resolve to**: never required;
  a request always resolves a concrete channel (the explicit one, else the system default), so
  "no channel" never relaxes or widens the set.
- **The CMS module is off**: the block is not available, but registration, the account page and the
  public API still enforce and record consents; the Consents admin screen is unaffected.
- **The newsletter module is off**: the Consents screen, its palette action, the block, the public
  definitions read and every newsletter consent checkbox on registration and the account page are
  absent, as for the rest of the module.
- **An operator-created subscriber** (admin screen or admin API) — see FR-023.

## Requirements *(mandatory)*

### Functional Requirements

**Consent definitions (owned by the newsletter module)**

- **FR-001**: The system MUST let an operator with newsletter write permission create, edit,
  reorder, activate and deactivate newsletter consent definitions, each having: a code (unique,
  immutable, the same character rules as newsletter tag codes), a type (`marketing`, `privacy` or
  `terms` — the same set as the forms module's consent kinds), a rich inline text per storefront
  language (links allowed, sanitised on save; the platform default language required), a required
  flag, an active flag, a position, and an optional set of sales channels (empty = every channel).
- **FR-002**: The system MUST refuse to delete a definition that has been granted at least once and
  MUST allow deactivation instead; a never-granted definition MAY be deleted.
- **FR-003**: The system MUST resolve the *applicable set* for a request as the active definitions
  that are unbound or bound to the request's resolved sales channel, and the *required set* as the
  applicable definitions marked required. A request MUST always resolve a concrete channel (the
  explicit channel, else the system default); an unresolved channel MUST NOT match a channel-bound
  definition.
- **FR-004**: The system MUST expose to the storefront the applicable definitions for a channel and
  language — code, type, required flag, position, the text in the resolved language and that
  language — and nothing else.
- **FR-005**: A change to a definition MUST take effect on every storefront surface without
  republishing any page, within the storefront's normal cache freshness for the newsletter module.
- **FR-006**: On install and on upgrade the system MUST provide one active, required, all-channel
  definition of type `marketing` (code `newsletter_marketing`) whose text is the platform's default
  newsletter consent wording in every shipped language, marked in the admin as *default text — not
  yet reviewed* until an operator saves it. An existing definition with that code MUST NOT be
  overwritten.

**Server-side validation and recording**

- **FR-007**: The public subscribe request and the self-subscribe request MUST carry the consent
  codes the person ticked and the language of the page; they MUST NOT carry consent text.
- **FR-008**: The system MUST refuse a public or self subscribe request that lacks any code of the
  required set, as a validation failure (HTTP 422) whose details name every missing code, and MUST
  then create or change nothing (no subscriber, record, e-mail, event or audit entry).
- **FR-009**: The system MUST ignore codes outside the applicable set and MUST ignore any client-sent
  text.
- **FR-010**: For an accepted request the system MUST record, per given applicable code, one consent
  record holding: the subscriber, the code, the type, the definition text in the resolved language
  as it stood at that moment (snapshot), that language, the grant time (= submission time), and the
  source of the signup (`cms-block`, `storefront`, `registration`, `account`, `admin`, `api`).
- **FR-011**: Consent records and the subscriber change MUST be written in one Command with one
  audit entry; the audit state MUST carry the subscriber id, status, source and the granted codes,
  and MUST NOT carry any consent text, language text or e-mail address.
- **FR-012**: `consent_at` on the subscriber MUST be kept and MUST equal the grant time of the most
  recent accepted submission that recorded at least one consent; a submission that records none
  MUST leave it unchanged. Values stored before this feature are kept as they are; no consent
  records are back-filled for them.
- **FR-013**: In double opt-in mode, records MUST be written at submission while the subscriber is
  pending; confirmation MUST NOT change them and MUST stay tracked by `confirmedAt`.

**Signup surfaces**

- **FR-014**: The `newsletter.Signup` block MUST let the editor select applicable definitions by
  code and order them, and MUST offer an optional rich-text `footnote` (translatable) shown below
  the consents. The block MUST NOT hold consent text of its own.
- **FR-015**: The block MUST render, in order: the selected applicable definitions in the editor's
  order, then any required applicable definition not selected, in definition position. A block
  with no selection (every block saved before this feature) therefore renders the required set.
- **FR-016**: With JavaScript, the block MUST refuse to send while a required checkbox is unticked
  and MUST show the block's consent-missing message at each unticked required checkbox, focusing the
  first one, keeping the typed values.
- **FR-017**: The no-JavaScript path MUST send the ticked codes to the server, which applies FR-008;
  on refusal the storefront handler MUST answer with its existing redirect back to the page,
  carrying the missing codes, so the server-rendered page shows the error at each of those
  checkboxes. The JavaScript path MUST receive the same refusal with HTTP 422 and the missing codes.
- **FR-018**: A missing code that is not rendered on the page MUST be shown as a general consent
  error asking the visitor to reload.
- **FR-019**: The registration page, the account newsletter page and the reusable storefront signup
  form MUST render the applicable definitions for the request's channel and language and send the
  ticked codes; the registration page MUST subscribe only when every required definition is
  ticked, MUST NOT block registration over the newsletter, and MUST tell the visitor when a partial
  selection meant no subscription was made.
- **FR-020**: The block's editor field change MUST be covered by the block option-parity test in
  `packages/cms-components/src/components/option-parity.test.ts`: the new `consents` and `footnote`
  fields are recorded, and `consentLabel` is recorded as deliberately moved out of the block (its
  meaning now lives in the definitions).
- **FR-021**: A block that still carries a `consentLabel` value MUST keep it in its stored content
  (non-destructive) and MUST show it, read-only, in the block's settings with a notice that it is
  no longer displayed and an action that opens the Consents screen with a new definition prefilled
  with that text for the editor to review and save.

**Admin, export, permissions**

- **FR-022**: The admin subscriber detail MUST list every consent record of the subscriber as in
  US4; the subscriber CSV export MUST add the consent records (code, type, language, grant time,
  withdrawal time) without renaming, reordering or removing existing columns. Consent text is not
  exported in the CSV (it is shown in the detail).
- **FR-023**: Subscribers created by an operator (admin screen or admin API) MAY carry consent codes,
  recorded with source `admin` or `api` and the platform default language. The required set MUST NOT
  be enforced for them: the operator attests a consent obtained elsewhere. `consent_at` MUST be set
  only when at least one code is recorded. *(Owner ruling, 2026-12-02.)*
- **FR-024**: Making a definition required MUST apply to new submissions only: existing active
  subscribers who never granted it MUST stay mailable. The admin subscriber list MUST offer a
  "missing consent <code>" filter so the operator can find and act on them. *(Owner ruling,
  2026-12-02.)*
- **FR-025**: The Consents screen MUST be gated by the newsletter read/write permissions already in
  the newsletter manifest, MUST appear in the newsletter admin navigation and MUST be reachable from
  the command palette; every admin and storefront string MUST exist in English and Polish.
- **FR-026**: Every definition write MUST run as a Command with one audit entry recording the code,
  type, flags, channel ids, position and the names of the changed fields (for example the language
  whose text changed), never the text.

**Withdrawal and erasure**

- **FR-027**: Every unsubscribe path (e-mail token, account, admin) MUST set the withdrawal time on
  all of the subscriber's records that have none, in the same Command as the unsubscribe; records
  MUST NOT be removed.
- **FR-028**: Deleting a subscriber MUST erase its consent records in the same Command.
- **FR-029**: When a customer account is anonymised, the system MUST erase the subscriber owned by
  that account together with its consent records, keeping the address on the suppression list as
  subscriber deletion does today.
- **FR-030**: An Organization merge that moves a subscriber MUST leave its consent records attached
  and unchanged; consent records MUST NOT carry an organization of their own.
- **FR-031**: Consent records MUST be readable only through the subscriber they belong to, under the
  subscriber's tenant scoping.

### Key Entities

- **Newsletter consent definition**: an operator-managed, platform-wide consent the newsletter asks
  for. Code (stable identity), type, text per language, required, active, position, optional set of
  sales channels. Not tenant-scoped (it is configuration), channel-scoped where bound.
- **Subscriber consent record**: one consent given by one subscriber at one moment — subscriber,
  code, type, text snapshot (as shown), language, granted at, source, withdrawn at. Belongs to the
  subscriber and inherits its tenant scoping; aligned in naming and shape with the forms module's
  consent record (`code` ↔ `fieldKey`, `type` ↔ `kind`, `text`), except that only given consents
  are recorded.
- **Newsletter subscriber** (existing): keeps `consent_at` as the time of the latest recorded
  consent submission (FR-012).
- **`newsletter.Signup` block** (existing): gains an ordered list of selected consent codes and a
  footnote; its legacy `consentLabel` stays stored but is no longer rendered.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: An operator can configure a signup form with two required consents and an information
  clause under them, without editing code, in under 10 minutes.
- **SC-002**: 100 % of subscribe attempts — through any form or a direct call to the public or
  account endpoint — that omit a required consent are refused, each naming the missing consents,
  and leave no subscriber or consent behind; this holds with JavaScript disabled.
- **SC-003**: For 100 % of accepted signups, the admin shows each consent given with its date, its
  text exactly as shown to the person and its language.
- **SC-004**: A visitor who leaves a required consent unticked sees the error at that consent, not
  only a form-level message, on both the JavaScript and the no-JavaScript path.
- **SC-005**: After an unsubscribe, every consent of that subscriber shows a withdrawal date; after
  deletion or account anonymisation, none of that subscriber's consents can be found.
- **SC-006**: A change to a consent definition is visible on every signup surface without
  republishing any page.

## Assumptions & Decisions

Decisions taken by the owner's reviewer before this specification, recorded with their rationale.

- **D1 — Definitions live in the newsletter module; the block only references them.** The server
  validates and snapshots, so it must read the definitions; reading CMS block content from the
  newsletter backend would cross a module boundary (Principle I). Two blocks on two pages cannot
  then disagree about a consent's wording, and the account and registration pages, which have no
  block, use the same source. *Rejected*: consent text per block (unverifiable by the server, may
  disagree); definitions in `cms` (the newsletter would depend on CMS internals and break with
  `cms` off).
- **D1a — Optional per-sales-channel binding (empty = all channels).** Chosen because the
  newsletter's opt-in mode is already a per-channel setting and its e-mail blocks already carry
  optional channel scoping — a deployment running two storefronts (for example a trade and a
  consumer shop) can need different required consents. Principle XII is honoured by always
  resolving a concrete channel (explicit, else system default) and never matching a channel-bound
  definition on an unresolved one; the channel binding is read and written through the sanctioned
  channel-membership accessor. *Rejected*: global-only definitions (cannot express different
  required sets per storefront; would force a later breaking change); mandatory binding (every
  single-channel deployment would have to bind every definition, and a new channel would start with
  no consents — fail-open for the requirement).
- **D2 — Codes in, text from the server.** Client-sent text is never trusted; the stored text is the
  definition's text in the resolved language at that moment (as `forms` does in `consentRecords()`).
- **D3 — A subscriber-consent table**, keeping `consent_at` for backward compatibility (FR-012).
  *Rejected*: a JSON column on the subscriber (withdrawal per record, history across
  re-subscriptions and export are all awkward; `forms` uses JSON because an entry is immutable,
  a subscription is not).
- **D4 — Migrating existing blocks: seeded default definition + operator-driven migration of the
  legacy text, not automatic migration and not a legacy fallback.** Every existing block renders
  the required set from FR-006 (FR-015), so it keeps working on upgrade. Its `consentLabel` is kept
  in storage and offered for conversion into a definition by the operator (FR-021).
  *Rejected — automatic migration into definitions*: `newsletter` migrations may only touch tables
  `newsletter` owns, and block content is `cms`'s storage; per-block texts can differ, and turning
  each into a required definition would make every form require all of them. *Rejected — legacy
  fallback rendering of `consentLabel`*: the server would record the definition's text while the
  visitor saw the block's text, so the evidence would not match what was shown — the one property
  this feature exists to guarantee. **Consequence to communicate**: on upgrade, a block's visible
  consent wording becomes the default definition's wording until the operator reviews it; the
  default definition is flagged *not yet reviewed* (FR-006) and the module documentation and the
  release note say so. The registration page's `newsletter_consent` CMS block is retired the same
  way: no longer read, left in place, no longer seeded on new installs.
- **D5 — Admin evidence**: subscriber detail and CSV (FR-022).
- **D6 — GDPR coverage**: deletion, anonymisation (a new reaction to the existing anonymisation
  event, following the `forms` module's erasure precedent) and Organization merge (FR-028–FR-030).
  On anonymisation the address stays on the suppression list, as on deletion today, so it cannot
  be mailed again.
- **D7 — Withdrawal is all-or-nothing on unsubscribe**; per-consent withdrawal is out of scope.
- **D8 — Double opt-in**: grant time = submission time; confirmation is `confirmedAt` (FR-013).
- **D9 — Writes via the Command Bus**; audit state carries codes and field names, never text
  (Principle XIII, `specs/conventions/audit-state.md`): definitions are platform-global records, so
  their text is excluded for size; consent records are children of a customer-scoped subscriber,
  so their text and language are excluded as values.
- **D10 — Per-checkbox browser errors** and option-parity coverage (FR-016, FR-020).
- **Only given consents are recorded.** An unticked optional checkbox is not a statement the
  controller needs to prove; `forms` records `given: false` because a form entry is a full answer
  sheet.
- **The footnote is not recorded.** It is block content (information, not consent), and the server
  does not read block content (D1).
- **Existing subscribers get no back-filled records**: what they saw is unknown, and invented
  evidence is worse than none.
- **Hook data is unchanged**: subscriber hook and outbox data stay ids and codes as today.

## Out of Scope

- **Per-subject GDPR data export** (a person's own copy of all their data): a platform-wide concern
  spanning every module that holds personal data; it belongs to a platform feature with one export
  contract that modules contribute to, not to the newsletter alone.
- **Per-consent withdrawal** (withdrawing one consent while staying subscribed).
- **Re-consent campaigns** for existing subscribers after a definition changes or becomes required.
- `cms.NewsletterSignup`, the block that posts to an external newsletter service.
- Consents of the `forms` module and of customer registration itself (terms acceptance), which keep
  their own mechanisms.
- Versioning of definitions beyond the per-record text snapshot.
