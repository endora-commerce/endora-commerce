# Research: Newsletter Signup with Multiple Consents

**Feature**: `specs/196-newsletter-consents/` | **Date**: 2026-12-02 | **Spec**: [spec.md](./spec.md)

Every decision below is stated as *decision → rationale → alternatives rejected*. The spec's own
decisions D1–D10 (spec § Assumptions & Decisions) and the two owner rulings of 2026-12-02 (FR-023,
FR-024) are taken as given and are not re-opened here; this document decides *how*.

---

## R-1 — Where the definitions live, and their storage shape

**Decision**: A new entity `NewsletterConsentDefinition` (table `newsletter_consent_definitions`)
owned by the `newsletter` module, `@GlobalEntity()`. The text is stored per language as a
Page Builder `InlineRichText` document (`inlineRichTextDocSchema`,
`packages/contracts/src/page-builder-props.ts`) in one `texts jsonb` column keyed by language code
(`en-US`, `pl-PL` — the `languages` table's codes).

**Rationale**: D1 fixes ownership. `InlineRichText` is the shape the block's legacy `consentLabel`
already uses (`newsletter.Signup` manifest declares it `format: 'tiptap'`), so FR-021's
"prefill a new definition with that text" is a copy with no conversion, the storefront renders it
with the block's existing `InlineRich` component, and no HTML is ever stored (nothing to sanitise
at render time — the grammar is the whitelist). One `jsonb` column per definition matches
`NewsletterEmailBlock.content` and the `forms` versioned-definition precedent; a definition has at
most a handful of languages.

**"Sanitised on save" (FR-001)** is a server-side normaliser in the definitions service, applied in
the Command before the write: it keeps `text` and `hardBreak` nodes and the `bold`, `italic` and
`link` marks; it drops `inlineIcon` nodes and `emphasis` marks (presentation, not consent wording);
a `link` whose `href` is not `https?://…`, `mailto:…` or a same-origin path (`/…`, not `//`) loses
the mark (the text stays). The normalised document is what is stored and therefore what is shown
and snapshotted.

**Alternatives rejected**:
- *Sanitised HTML string* (the `forms` consent record's `text`): would need an HTML sanitiser on
  save and an HTML renderer in the block, and a conversion from the block's TipTap `consentLabel`
  for FR-021. The block already renders `InlineRichText`.
- *A child table `newsletter_consent_definition_texts (definition_id, language, text)`*: a join on
  every read for no query that needs it; untranslated-language detection is a key-set difference
  either way.
- *Record-rich-text Markdown* (`packages/contracts/src/record-rich-text.ts`): a second rich-text
  grammar on a Page Builder surface.

## R-2 — Per-channel binding through the sanctioned accessor (Principle XII)

**Decision**: A new channel-membership bridge `sales_channel_newsletter_consent_definitions`
(`sales_channel_id`, `newsletter_consent_definition_id`), created by `newsletter`'s own migration,
registered by `newsletter` on `salesChannelBridgeRegistry` as entity type
`newsletter-consent-definition` with **`emptyMeansEveryChannel: true`**, and added to
`ChannelMemberEntityTypeSchema` in `packages/contracts/src/sales-channels.ts`. Writes go through
`salesChannelMembershipPort.replaceChannelsForEntity` / `clearChannelsForEntity` with
`{ em }` so they enlist in the definition Command's transaction; the applicable-set read goes
through `filterEntityIdsAvailableInChannel(channelId, 'newsletter-consent-definition', ids)`.
No entity class maps the bridge (as for `delivery_methods`).

**Rationale**: D1a ("empty = every channel") is exactly the convention `emptyMeansEveryChannel`
declares, and `filterEntityIdsAvailableInChannel` is the one place that convention is computed — the
`delivery_methods` / `payment_methods` precedent (`packages/modules/delivery_methods/src/backend/index.ts`
`salesChannelBridges`, `routes.ts` `applyChannelSelection`). The bridge is owned by the far side per
D-226 (`delivery_methods` migration `20260912T094638_…`). A channel id is always resolved before the
read (explicit, else `salesChannelResolutionPort.getSystemDefault()`), and an unresolved channel is
never passed — a `null` reaches no SQL, so it cannot match a bound definition (FR-003).

**Alternatives rejected**:
- *Mirror `newsletter_email_block_sales_channels`* (a module-owned bridge entity read directly):
  that table predates Principle XII's accessor clause, is unused by its service, and a new direct
  read would be a `check:module-boundary` finding.
- *A `sales_channel_ids uuid[]` column on the definition*: bypasses the accessor, and a deleted
  channel would leave dangling ids (the bridge cascades on `sales_channels` delete).

## R-3 — Subscriber consent records

**Decision**: A new entity `NewsletterSubscriberConsent` (table `newsletter_subscriber_consents`),
`@TransitivelyScoped('NewsletterSubscriber', 'subscriberId')`, one row per *given* applicable code per
accepted submission: `code`, `type`, `text` (the `InlineRichText` snapshot as rendered), `language`,
`granted_at`, `source`, `withdrawn_at`. FK `subscriber_id → newsletter_subscribers(id) on delete
cascade`; FK `code → newsletter_consent_definitions(code) on delete restrict`. No organization column
(FR-030).

**Rationale**: D3 fixes a table. Transitive scoping under the `@CustomerScoped` subscriber gives
FR-031 by construction (Principle XI "transitively-scoped through a parent aggregate"; precedent
`quote-request-account-policy.entity.ts` under the customer-scoped `CustomerAccount`). The cascade
FK makes FR-028's erasure part of the delete Command's own transaction. The `restrict` FK on `code`
is defence in depth for FR-002 (R-5). Records carry no tenant key of their own, so an Organization
merge that re-points `organizationId` on the subscriber moves them implicitly (FR-030) and the merge
manifest needs no new reference.

**Alternatives rejected**: a JSON column on the subscriber (spec D3); an `@OrgScoped` record
carrying a copy of `organizationId` (a tenant key that goes stale on merge — exactly what XI's side-
table bullet forbids in spirit); `@GlobalEntity` like `NewsletterSubscriberTag` (would make records
readable outside the subscriber's scope, against FR-031).

## R-4 — Seeding the default definition (FR-006): migration, not install hook

**Decision**: The `newsletter` migration that creates the three tables also inserts the default
definition `newsletter_marketing` (type `marketing`, required, active, unbound, position 0,
`reviewed_at null`) with `en-US` and `pl-PL` text, `on conflict ("code") do nothing`. No
`installHook`, no boot seeder.

**Rationale**: The migration runs exactly once on every database — a fresh install (`db:fresh`,
`module:install`) **and** an upgrade — which is precisely FR-006's "on install and on upgrade", and
`on conflict do nothing` is "an existing definition with that code MUST NOT be overwritten". Seeding a
module's own rows is its own migration's job (`specs/conventions/module-migrations.md` item 4a, R2).
A hard uninstall drops the tables and a re-install re-runs the migration, so the row comes back
with the table. The wording is the existing `newsletter_consent` CMS block's
(`consent-block-seeder.ts`), so an upgraded shop's visible wording changes as little as possible
(D4's consequence). The text is a frozen literal in the migration (a migration is history); string
literals are outside `check:language`.

**Alternatives rejected**:
- *`installHook` in `manifest.ts`*: does not run on upgrade nor on a boot-first database
  (`module-composition.md` item 9: boot convergence runs no hook), so upgraded shops would have no
  definition and every existing block would render no consent.
- *Idempotent boot seeder* (the `ensureNewsletterConsentBlock` shape): re-creates the default after
  an operator deleted it (a never-granted default is deletable, FR-002), and runs on every boot.
- *Not auditing the seed*: accepted — a migration is not a Command; the row's `reviewed_at null` is
  the operator-visible marker, and the first operator save is an audited Command.

## R-5 — "Granted at least once" (FR-002)

**Decision**: `first_granted_at timestamptz null` on the definition, stamped by the subscribe
Command (`update … set first_granted_at = :now where code in (:granted) and first_granted_at is
null`) in the same transaction as the records. The delete Command refuses
`409 NEWSLETTER_CONSENT_GRANTED` while it is set; the `restrict` FK backs it up.

**Rationale**: An `exists` over records would make a definition deletable again once every granting
subscriber was erased (FR-028/FR-029), letting the code be reused — US2-2 says a granted code is never
reused. The stamp is a fact about the definition and survives erasure; it costs one conditional
update per accepted subscribe that recorded at least one code.

**Alternatives rejected**: `exists` subquery only (above); a counter (needs decrement semantics
nobody asked for).

## R-6 — Resolving the applicable and required sets, and the text language

**Decision**: One service, `NewsletterConsentCatalog`
(`packages/modules/newsletter/src/backend/services/consent-catalog.service.ts`):

- `applicable(channelId: string)` — active definitions ordered by `position, code`, narrowed by
  `filterEntityIdsAvailableInChannel`. `channelId` is a required `string`: callers resolve it first.
- `render(definitions, requestedLanguage)` — per definition, the text in `requestedLanguage` when it
  has one, else the text in the **platform default language** (`languageReadPort.getDefault()`),
  else `en-US` when held (a default language the definition has no text in — e.g. one the seed does
  not ship — as the catalog's localisation fallback does), and only then the first language held;
  and the language actually used. The public read and the snapshot both call this, so the stored
  text is the shown text (edge case "Language switch / missing translation").
- `resolveSubmission({ channelId, language, codes, enforce })` → `{ missing: string[]; grants }` —
  codes are de-duplicated, filtered to the applicable set (FR-009), `missing` = required ∖ given,
  `grants` = the rendered snapshots of the given applicable codes.

Resolution happens in the service **before** the Command runs (the #1381 pattern of
`subscriber.service.ts`: "everything that reads another module or the settings is resolved first").
A non-empty `missing` with `enforce` throws `422 NEWSLETTER_CONSENT_REQUIRED` before any write, so
there is no subscriber, record, e-mail, event or audit entry (FR-008).

**Channel resolution per path** (FR-003): public subscribe — the request's resolved channel
(`getResolvedChannel()`), the same one the public definitions read answers for, so a headless client
cannot be shown one set and checked against another (Principle XII; review of PR #2164).
`body.channelCode` (required today, already refused `400` when unknown) still attributes the
subscriber and is not read for the applicable set; self-subscribe — the request's resolved channel
(`getResolvedChannel()`, which is the explicit header else the system default); admin create —
`body.salesChannelId ?? system default`; public definitions read — the request's resolved channel.

**Alternatives rejected**: resolving inside the Command (the membership read is a platform port on
its own entity manager, so it is not transactional anyway, and a refusal thrown from inside a
Command is the same outcome with more machinery); a channel-language default instead of the platform
default (the spec says platform default).

## R-7 — Enforcement scope per path (FR-008, FR-023)

**Decision**: `enforce = true` for `POST /api/v1/newsletter/subscribe` and
`POST /api/v1/me/newsletter/subscribe`; `enforce = false` for `POST /api/v1/admin/newsletter/subscribers`
(owner ruling FR-023: the operator attests). Record `source`:

| Path | `source` recorded |
| --- | --- |
| public subscribe, `body.source` ∈ {`cms-block`, `storefront`, `registration`} | that value |
| public subscribe, `body.source === 'cms-contact-form'` (the contact form's own subscriber source) | `cms-block` |
| public subscribe, anything else or absent | `storefront` |
| self-subscribe | `account` |
| admin create, `body.source === 'admin'` | `admin` |
| admin create, otherwise | `api` |

Admin-created records use the platform default language (FR-023).

## R-8 — `consent_at` semantics (FR-012, FR-013)

**Decision**: The subscribe Command sets `consentAt = grantedAt` iff at least one grant is written;
it no longer does `consentAt ??= new Date()`. The confirm Command
(`confirm-subscriber.command.ts`, line 44) stops touching `consentAt`. Existing values are left alone.

**Rationale**: FR-012 verbatim. A double opt-in confirmation is `confirmedAt` (FR-013, D8).
**Consequence to note in the changeset**: a subscriber created with no applicable required
definition and nothing ticked now has `consentAt = null` (before: the submission time).

## R-9 — Withdrawal and erasure inside the existing Commands

**Decision**:
- `newsletter_subscriber.unsubscribe` (all three paths share it) sets `withdrawn_at = unsubscribedAt`
  on every record of the subscriber with `withdrawn_at is null`, in the same Command; a repeated
  unsubscribe already returns `skipAudit` before any write, so no record changes (US5-2).
- `newsletter_subscriber.delete` erases records through the FK cascade inside its transaction and
  reports the count it read first.
- Suppression on bounce/complaint and `deactivate` are not unsubscribes and do not withdraw.

## R-10 — How customer anonymisation reaches `newsletter` (FR-029)

**Decision**: **Event subscriber plus a state-based reconciliation, the `forms` precedent.**

1. `ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, …)` in
   `packages/modules/newsletter/src/backend/index.ts` calls
   `NewsletterErasureService.eraseForAccount(customerAccountId)`, which enters
   `withSystemScope(NEWSLETTER_ERASE_FOR_ACCOUNT_REASON, …)` and runs the Command
   `newsletter_subscriber.erase_for_account` (objectType `customer_account`, objectId the account):
   it deletes every subscriber whose `customer_account_id` is the account (records cascade, tag links
   deleted), and writes the `unsubscribe` suppression row for each address first, exactly as
   `delete-subscriber.command.ts` does (D6: the address stays suppressed).
2. A daily `newsletter.maintenance` BullMQ Job Scheduler (Principle X; the
   `customers` anonymisation-sweep and `forms-maintenance` pattern) runs an erasure-reconciliation
   pass: `hasWork()` outside any scope (`select exists` on subscribers with an account), then, inside
   `enterSystemScope`, pages distinct `customer_account_id`s, asks
   `customerAccountReadPort.findByIds`, and erases the subscribers of every account that is
   anonymised or no longer resolves. It skips while `newsletter` is not present.

**Rationale**: The event is the in-sweep reaction (`customer_accounts` dispatches inside a bus scope
the sweep awaits — `forms/src/backend/index.ts` lines 298–309, `admin_users` index lines 262–273).
`ctx.subscribe` stops with the module, so an anonymisation while `newsletter` is **off** would be
missed forever without the reconciliation; Principle XVII forbids an activation hook, so a periodic
state-based pass is the only recovery. `forms` is the precedent the spec's D6 names.

**Consequence to communicate**: the first reconciliation tick after upgrade also erases subscribers
of accounts anonymised **before** this feature (they kept their addresses until now). That is the
GDPR-correct outcome, irreversible, and goes in the release note.

**Alternatives rejected**:
- *A port that `customers` calls*: inverts the dependency (`customers` would depend on a switchable
  `newsletter`) and the anonymisation sweep would need to know its participants.
- *Event only (the `admin_users` precedent)*: loses anonymisations that happen while `newsletter` is
  off — `admin_users` is non-deactivatable, `newsletter` is not.
- *Policy point / command hook on `customer_account.anonymize`*: a hook runs on the account's
  transaction and would make the anonymisation fail when the newsletter erasure fails; the event
  keeps them independent, the reconciliation repairs.

## R-11 — The block reads definitions through a new block-data kind

**Decision**: Add `{ kind: 'newsletter-consents' }` to the closed `BlockDataRequest` union in
`packages/cms-components/src/utils/block-data.ts`, owned by `newsletter`
(`blockDataOwnerOf` → `'newsletter'`), declared for `newsletter.Signup` (and for `cms.ContactForm`
when its newsletter opt-in is on, see OQ-1). The storefront resolves it in
`storefront/lib/page-builder/block-data.ts` with `getNewsletterConsents(ctx)` — a new function in
`storefront/lib/api/newsletter.ts` calling `GET /api/v1/newsletter/consents?language=<locale>`
anonymously (channel header + language), `{ revalidate: 60, tags: [NEWSLETTER_STOREFRONT_CACHE_TAGS.consents] }`.
The registration page, the account page and `NewsletterSignup.tsx` call the same function.

**Cache freshness (FR-005)**: the storefront's normal 60 s Data Cache window for module reads, plus
tag revalidation: every definition Command drops `newsletter:consents` after commit through the
platform `StorefrontRevalidator` (`packages/platform/src/http/storefront-revalidator.ts`, the `forms`
precedent `formsStorefrontRevalidator`), best effort. Pages are rendered per request
(`force-dynamic`), so no page is republished. **No backend Redis cache** is introduced: the read is one
indexed query plus one membership query, and the storefront cache absorbs the traffic; there is
therefore no lifecycle pub/sub invalidation to design.

**Rationale**: The block-data mechanism is how a client block gets server-resolved data into the
server HTML (no-JS visitors see the consents), and its owner-presence skip gives Principle XVII for
free. The text is resolved by the backend, never by the block (D1, D2).

**Alternatives rejected**: a field on `CmsRenderContextValue` (the `newsletterSignupText` shape) —
every CMS page would fetch definitions whether or not it has a signup block; reading definitions in
`cms` (D1 rejected); a client-side fetch from the block (the no-JS path would render no consents).

## R-12 — No-JavaScript refusal carries the missing codes on the 303

**Decision**: The block's checkboxes post `consents=<code>` (one per ticked box) and a hidden
`blockId` (the `forms` handler's precedent, `BLOCK_ID_RE`). The storefront handler
(`storefront/app/newsletter/subscribe/route.ts`) forwards the codes and `language = ctx.locale` to the
public subscribe, drops its own `consent === 'on'` check, and on `422 NEWSLETTER_CONSENT_REQUIRED`
answers:

- **no JS**: `303` to `returnTo` with
  `?newsletter=error&reason=consent&missing=<code>,<code>&nlBlock=<blockId>#<anchor>`
  (codes match `^[a-z][a-z0-9_]{0,63}$`, so a comma list needs no escaping; at most 32 kept);
- **JS** (`Accept: application/json`): `422 { "error": "consent", "missingConsents": [...] }`.

The block reads `missing` and `nlBlock` from `useCmsRenderLocation().query`; only the block whose id
matches shows the outcome; an error is shown at each rendered checkbox whose code is missing, and a
missing code that is not rendered shows `messages.consentReload` (FR-018).

**Rationale**: Codes are not personal data and are short; the existing outcome travels on the URL
already (`?newsletter=…&reason=…`), so the server-rendered page shows it without a cookie. The `forms`
module uses a cookie because it must carry the visitor's *answers*; this refusal carries none (the
typed e-mail is not echoed on the no-JS path today either).

**Alternatives rejected**: a cookie (the `forms_attempt` shape — needs a codec, a budget and a
cleanup, for data that fits a query string); a generic `reason=consent` with no codes (fails FR-017's
"error at each of those checkboxes").

## R-13 — Rollout ordering: surfaces send codes before the server enforces

**Decision**: Three merge requests in the order **A → B → C**:
- **A — Definitions** (data + admin + public read; the request schemas *accept* `consents` and
  `language`, the server ignores them);
- **B — Surfaces** (block, storefront handler, registration, account page, reusable form, contact
  form opt-in — all render the applicable definitions and send the ticked codes; the browser enforces
  the required set; nothing is enforced server-side yet);
- **C — Enforcement & evidence** (refusal, records, withdrawal, erasure, admin detail/filter/CSV).

**Rationale**: The seeded default (FR-006) is **required**, so the moment the server enforces, every
surface that sends no codes is refused. Landing B before C means every first-party surface already
sends codes when enforcement switches on, without a feature flag (Principle IV) and without one
oversized merge request. Each slice is green and shippable on its own:
after A the Consents screen works and nothing else changes; after B the storefront shows the
operator's consents and browsers require them; after C the server is authoritative.

**Alternatives rejected**:
- *B and C as one merge request*: viable but ~2× the review surface, mixing `cms-components`,
  `storefront` and backend evidence work.
- *Enforcement behind a setting* (`newsletter.consents_enforced`): a switch whose only purpose is
  rollout, which an operator could leave off — re-opening the core defect.
- *A → C → B*: C would refuse every storefront signup until B landed.

**Release-train constraint**: all three should ship in one release. A release cut between A and C
ships a Consents screen whose required flag the server does not yet enforce (harmless but
misleading); the release PR author should know. Third-party API callers of the public subscribe are
refused from C onwards unless they send codes — a deliberate behaviour change (the core defect fix),
stated in C's changeset as an upgrade note.

## R-14 — Retiring the `newsletter_consent` CMS block and the `cms` dependency

**Decision** (in B): registration stops reading the `newsletter_consent` CMS block
(`storefront/components/newsletter/NewsletterConsent.tsx` renders definitions instead); the boot
seed `ensureNewsletterConsentBlock` and `consent-block-seeder.ts` are deleted (existing blocks stay in
`cms`' tables, D4); and **`cms` is removed from `newsletter`'s manifest `dependencies`**.

**Rationale**: the only reason the manifest gives for the `cms` edge is that seed
(`manifest.ts` lines 114–121). The spec's edge case "The CMS module is off: … registration, the account
page and the public API still enforce and record consents" is impossible while the edge stands,
because dependencies fail closed (Principle XVII) — `cms` off would switch `newsletter` off. `forms`
declares the `forms.Form` block without a `cms` dependency, which is the precedent for a block owner.
`newsletter` migrations reference no `cms` table, so migration order is unaffected.

**Obligations**: delete `backend/test/unit/newsletter/consent-block-seeder.test.ts` **and** its entry in
`backend/scripts/ledgers/test-ownership/newsletter.ts`; grep `backend/test/**` for the seeder and
`NEWSLETTER_CONSENT_BLOCK_CODE` (`backend/test/integration/newsletter/consent-block-channel-bindings.test.ts`,
`backend/test/integration/cms/seeded-content-renders.test.ts`) and rewrite or delete what asserted the seed
(AGENTS.md trap: these trees are not in `test:unit:fast`).

## R-15 — Block editor: selection, notices and the legacy label

**Decision**:
- `newsletter.Signup` gains `consents: Array<{ code: string }>` (ordered) and `footnote` (TipTap doc,
  `createRichTextDocField`, translatable). The package's field is a plain array of code text boxes; the
  admin overrides `consents[].code` with a picker (`createNewsletterConsentCodeField` in
  `packages/page-builder-admin/src/chrome/NewsletterPickers.tsx`, reading
  `GET /api/v1/admin/newsletter/consents`), wired in
  `packages/modules/cms/src/admin/components/NewsletterSignupFields.tsx` — the exact path tags and
  custom fields already take.
- FR-015's notice ("required definitions not selected will still be shown") is rendered by the
  picker from the same list response.
- FR-021: `consentLabel` leaves `SIGNUP_FIELDS` and `defaultProps`; `resolveFields` adds a read-only
  `legacyConsentLabel` field only when the stored props carry a non-empty `consentLabel`. The admin
  override replaces it with a notice plus a "Create a consent from this text" button that navigates to
  `/newsletter/consents/new` with the TipTap document in router state (`navigate(path, { state })`),
  where the editor prefills the default-language text. The stored prop is never written.
- `translatable`: add `footnote` (`tiptap`) and `messages.consentReload`; remove `consentLabel` (not
  displayed any more; the stored value and its existing translations are untouched).

## R-16 — Admin text editing and rendering

**Decision**: The Consents editor reuses `InlineRichTextEditor` and the read-only `InlineRich` renderer
from `@endora-commerce/cms-components/components/*` (the `forms` admin already imports
`@endora-commerce/cms-components` for `FormPreview`). `manifests:generate` derives the peer edge. The
subscriber detail renders each record's snapshot with `InlineRich`.

**Alternatives rejected**: a new editor in `admin-kit` (Principle IX: reuse); a plain textarea
(FR-001 requires links).

## R-17 — Error codes

**Decision**: Four module-owned codes (manifest `errorCodes`, `ERROR_CODES` in
`packages/contracts/src/errors.ts`, sentences in `newsletter/i18n/{en,pl}.json` under `errors.*`):

| Code | Status | `details` |
| --- | --- | --- |
| `NEWSLETTER_CONSENT_REQUIRED` | 422 | `{ missingConsentCodes: string[] }` |
| `NEWSLETTER_CONSENT_CODE_TAKEN` | 409 | `{ consentCode }` |
| `NEWSLETTER_CONSENT_GRANTED` | 409 | `{ consentCode }` |
| `NEWSLETTER_CONSENT_TEXT_MISSING` | 422 | `{ language }` (the platform default language) |

`details.code` is never used (the envelope reads it as a refusal token). Issue #626's rule for this
module: business-rule refusals get their own codes rather than `VALIDATION_FAILED` with an English
literal.

## Open questions

- **OQ-1 (resolved — owner ruling 2026-12-02: the recommended option; while `newsletter` is on, the contact form shows the newsletter definitions and sends their codes) — `cms.ContactForm`'s newsletter opt-in.**
  `storefront/app/forms/contact/route.ts` (lines 163–171) subscribes the sender to the newsletter when
  the block's `marketingConsent` box is ticked, with `source: 'cms-contact-form'`, no codes, and the
  label being the **editor's own text**. Once C enforces, that subscription is refused (it is
  best-effort and only logged), so it silently stops working; and forwarding a definition code for a
  box that showed the editor's text would record evidence that does not match what was shown (D2).
  The spec does not name this surface (US6 says "any other first-party signup form").
  **Recommended (planned in B, tasks T061–T063)**: when `newsletter` is present, the contact form's
  marketing opt-in renders the applicable newsletter definitions (same block-data kind) in place of
  its own marketing label and forwards the ticked codes; the record source is `cms-block`; its own
  `marketingConsent` label is used only while `newsletter` is absent.
  **Alternative**: stop subscribing from the contact form (its marketing consent stays a contact-form
  answer only) — smaller, but removes a working path. Owner to choose before B is implemented.
- **OQ-2 (informational, no decision needed unless the owner objects)** — the reconciliation's first
  run erases subscribers of accounts anonymised before this feature (R-10). Release note.
