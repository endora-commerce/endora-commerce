# Data Model: Newsletter Signup with Multiple Consents

**Feature**: `specs/196-newsletter-consents/` | **Date**: 2026-12-02

All tables are owned by `newsletter` and created by **one** `newsletter` migration, scaffolded with
`pnpm --filter backend run migration:new -- --module newsletter --name consents` (no number is chosen;
the file is timestamped, and `composer:generate` registers it). It ships in MR A. Order within the
module is by timestamp; across modules by the manifest graph — the bridge's FK to `sales_channels`
is a kernel table and the FK to `newsletter_subscribers` is the module's own, so no new dependency
edge is needed.

## 1. `NewsletterConsentDefinition` — `newsletter_consent_definitions`

Classification: `@GlobalEntity()` (configuration; channel-scoped through the bridge, §2).
File: `packages/modules/newsletter/src/backend/entities/newsletter-consent-definition.entity.ts`.

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` PK | no | `randomUUID()` |
| `code` | `varchar(64)` | no | **unique**; `^[a-z][a-z0-9_]*$` (tag-code rules, FR-001); immutable after create |
| `type` | `varchar(16)` | no | check in (`marketing`, `privacy`, `terms`) — `FORM_CONSENT_KINDS` |
| `texts` | `jsonb` | no | `{ "<language code>": InlineRichText }`; normalised on save (research R-1); must hold the platform default language on create/update (`NEWSLETTER_CONSENT_TEXT_MISSING`) |
| `required` | `boolean` | no | default `false` |
| `active` | `boolean` | no | default `true` |
| `position` | `integer` | no | `>= 0`; dense 0..n-1, maintained by create (append) and move |
| `reviewed_at` | `timestamptz` | yes | `null` = "default text — not yet reviewed" (FR-006); set by every create/update Command |
| `first_granted_at` | `timestamptz` | yes | set once by the subscribe Command (research R-5); non-null ⇒ delete refused |
| `version` | `integer` | no | optimistic concurrency (`expectedVersion`) |
| `created_at`, `updated_at` | `timestamptz` | no | |

Indexes: unique `newsletter_consent_definitions_code_unique (code)`;
`newsletter_consent_definitions_active_position_index (active, position)`.

**Validation**: `texts` keys are language codes (`min 2, max 16`); every value parses with
`inlineRichTextDocSchema` and, after normalisation, has at least one non-blank `text` node; the default
language key is present. Unknown languages (not in `languageReadPort.list()`) are refused
`422 VALIDATION_FAILED` with `details: [{ path: 'texts.<code>', issue: 'unknown_language' }]`.

**State transitions**: `active` true ⇄ false (update); `required` true ⇄ false (update; applies to new
submissions only, FR-024); delete allowed iff `first_granted_at is null` (FR-002).

**Derived (not stored)** on the admin read: `untranslatedLanguages` = active storefront languages
(`languageReadPort.listActive()`) minus `Object.keys(texts)`; `granted = first_granted_at != null`;
`reviewed = reviewed_at != null`; `salesChannelIds` from the membership port.

**Seed** (in the same migration, research R-4):

```sql
insert into "newsletter_consent_definitions"
  ("id","code","type","texts","required","active","position","reviewed_at","first_granted_at","version","created_at","updated_at")
values (gen_random_uuid(), 'newsletter_marketing', 'marketing', '<json>'::jsonb, true, true, 0, null, null, 1, now(), now())
on conflict ("code") do nothing;
```

`<json>` holds `en-US` and `pl-PL` one-paragraph `InlineRichText` documents with the existing
`newsletter_consent` wording and a `link` mark to `/privacy-policy`.

## 2. Channel bridge — `sales_channel_newsletter_consent_definitions`

No entity class (the `delivery_methods` precedent). Read and written **only** through
`SalesChannelMembershipPort` (Principle XII).

| Column | Type | Notes |
| --- | --- | --- |
| `sales_channel_id` | `uuid` | FK → `sales_channels(id)` on delete cascade |
| `newsletter_consent_definition_id` | `uuid` | FK → `newsletter_consent_definitions(id)` on delete cascade |

PK (`sales_channel_id`, `newsletter_consent_definition_id`); index on
`newsletter_consent_definition_id`.

Registration (in `packages/modules/newsletter/src/backend/index.ts`, exported as
`salesChannelBridges` like `delivery_methods`):

```ts
{ entityType: 'newsletter-consent-definition',
  table: 'sales_channel_newsletter_consent_definitions',
  entityIdColumn: 'newsletter_consent_definition_id',
  emptyMeansEveryChannel: true }
```

No rows = every channel (D1a). Set semantics on write: `salesChannelIds` omitted → unchanged;
`[]` → `clearChannelsForEntity`; non-empty → `replaceChannelsForEntity`; each with `{ em }` of the
Command so the writes enlist in its transaction. Channel ids that do not exist are refused
`422 VALIDATION_FAILED` (`details: [{ path: 'salesChannelIds', issue: 'unknown_channel' }]`) before
the write.

## 3. `NewsletterSubscriberConsent` — `newsletter_subscriber_consents`

Classification: `@TransitivelyScoped('NewsletterSubscriber', 'subscriberId')`.
File: `packages/modules/newsletter/src/backend/entities/newsletter-subscriber-consent.entity.ts`.

| Column | Type | Null | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` PK | no | |
| `subscriber_id` | `uuid` | no | FK → `newsletter_subscribers(id)` **on delete cascade** (FR-028) |
| `code` | `varchar(64)` | no | FK → `newsletter_consent_definitions(code)` **on delete restrict** (FR-002 backstop) |
| `type` | `varchar(16)` | no | copied from the definition at grant time |
| `text` | `jsonb` | no | `InlineRichText` snapshot, exactly as rendered (FR-010) |
| `language` | `varchar(16)` | no | the language whose text was rendered (requested, else platform default) |
| `granted_at` | `timestamptz` | no | = submission time (D8) |
| `source` | `varchar(16)` | no | check in (`cms-block`, `storefront`, `registration`, `account`, `admin`, `api`) |
| `withdrawn_at` | `timestamptz` | yes | set by the unsubscribe Command (FR-027) |
| `created_at` | `timestamptz` | no | |

Indexes: `newsletter_subscriber_consents_subscriber_granted_index (subscriber_id, granted_at desc)`;
partial `newsletter_subscriber_consents_active_code_index (code, subscriber_id) where withdrawn_at is null`
(serves the FR-024 "missing consent" filter).

**Rules**: only given applicable codes produce rows (spec "Only given consents are recorded"); a
re-subscribe appends rows, earlier rows stay (edge case "Re-subscribe"); rows are never updated
except `withdrawn_at`; no `organization_id` (FR-030); never back-filled (FR-012).

**Read path**: only `NewsletterSubscriberAdminService.getDetail(id)` / `exportCsv` / `list` (filter),
each after loading or filtering the subscriber through the scoped entity manager (FR-031).

## 4. `NewsletterSubscriber` (existing) — behaviour changes, no schema change

- `consent_at`: set to the grant time iff the accepted submission wrote ≥ 1 record; unchanged
  otherwise; confirm no longer touches it (research R-8).
- `source` (subscriber) is unchanged in meaning (first signup source).

## 5. `newsletter.Signup` block props (cms-components, existing) — stored content

| Prop | Change |
| --- | --- |
| `consents` | **new** — `Array<{ code: string }>`, ordered selection; codes only, no text (FR-014) |
| `footnote` | **new** — TipTap rich-text doc, translatable, rendered below the consents |
| `messages.consentReload` | **new** — general "reload the page" consent message (FR-018) |
| `messages.consent` | kept — the per-checkbox "required consent missing" message |
| `consentLabel` | **legacy** — kept in stored content, no longer a field, not rendered; shown read-only when present (FR-021); removed from `translatable` |

Type: `NewsletterSignupFormProps` in `packages/cms-components/src/schema/component-types.ts`.

## 6. Block data — `newsletter-consents` kind

Request `{ kind: 'newsletter-consents' }` (no parameters; channel and language are the page's).
Value: `NewsletterConsentBlockData = { items: PublicNewsletterConsent[] }` (contracts §2). Owner
module `newsletter`; skipped when absent.

## 7. Entity registration and generated artefacts

- Add both entity classes to `entities` in `packages/modules/newsletter/src/backend/index.ts`.
- `pnpm --filter backend run composer:generate` → `backend/src/db/entities-registry.generated.ts`,
  `backend/src/db/migrations-registry.generated.ts`; commit both.
- `check-entity-tenant-classification` passes on the two decorators; the cross-tenant test for the
  transitive entity is in tasks (Principle XI).
