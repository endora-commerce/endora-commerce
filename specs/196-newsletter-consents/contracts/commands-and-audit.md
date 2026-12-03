# Contract: Commands and their audit state

**Normative.** Every write below runs through `CommandBus.run` (Principle XIII) with exactly one
audit entry. Audit state follows `specs/conventions/audit-state.md`: the definition is a
platform-global record (§5 — values allowed, but FR-026 excludes the text by size); the subscriber and
its consent records are `@CustomerScoped` / transitively scoped (§1–§2 — names, codes, ids, counts,
dates only). Module allowlist: `NEWSLETTER_CONSENT_AUDIT_KEYS` exported beside the snapshot helper in
`packages/modules/newsletter/src/backend/commands/consent-audit-state.ts`, with a unit test that every
recorded top-level key is in it (§6).

## 1. Definition Commands (MR A) — `packages/modules/newsletter/src/backend/commands/consent-definition.commands.ts`

objectType `newsletter_consent_definition`, objectId the definition id. After commit, each drops the
storefront tag `newsletter:consents` through the module's `StorefrontRevalidator` (best effort, logged).

| Action | Before | After |
| --- | --- | --- |
| `newsletter_consent_definition.create` | `null` | `{ code, type, required, active, position, salesChannelIds, languages }` |
| `newsletter_consent_definition.update` | snapshot | snapshot + `changedFields` |
| `newsletter_consent_definition.move` | `{ code, position }` | `{ code, position }` |
| `newsletter_consent_definition.delete` | snapshot | `null` |

`snapshot = { code, type, required, active, position, salesChannelIds, languages, reviewed }`, where
`languages` is the sorted key list of `texts`. `changedFields` is sorted and names `type`, `required`,
`active`, `salesChannelIds`, and `texts.<language>` for each language whose document was added, removed
or changed. **Never** a text document (FR-026).

Rules inside the Commands:
- create: `NEWSLETTER_CONSENT_CODE_TAKEN` (409) when the code exists; texts normalised (research R-1);
  default-language text required (`NEWSLETTER_CONSENT_TEXT_MISSING`); `position = max + 1`;
  `reviewed_at = now`; channels written with `{ em }`.
- update: `VERSION_CONFLICT` (409) on `expectedVersion` mismatch; `reviewed_at = now`; `version + 1`.
- move: re-densifies positions 0..n-1 in one transaction.
- delete: `NEWSLETTER_CONSENT_GRANTED` (409) when `first_granted_at` is set; otherwise
  `clearChannelsForEntity('newsletter-consent-definition', id, { em })` first (so the membership
  removal is audited by the accessor, Principle XII), then the row. The bridge's FK cascade remains
  only as the backstop for a channel or definition removed outside this path.

The membership port writes its own `sales_channel.membership.changed` entries, enlisted in the
Command's transaction (`MembershipMutationOptions.em`, issue #1926) — the same as Organization create.

## 2. Subscriber Commands (MR C) — changes to existing Commands

| Action (existing) | Change | After (state) |
| --- | --- | --- |
| `newsletter_subscriber.subscribe` / `.resubscribe` | writes one `NewsletterSubscriberConsent` per grant; sets `consentAt` iff ≥ 1 grant; stamps `first_granted_at` on the granted definitions | `{ status, source, consentSource, consentCodes }` — `consentCodes` sorted, `[]` when none; **no text, no language, no address** (FR-011) |
| `newsletter_subscriber.confirm` | no longer sets `consentAt` | unchanged |
| `newsletter_subscriber.unsubscribe` | sets `withdrawn_at` on every record with none, same timestamp as `unsubscribedAt` | `{ status: 'unsubscribed', hasReason, withdrawnConsentCount }` |
| `newsletter_subscriber.delete` | records erased by FK cascade in the same transaction | `before: { status, consentRecordCount }`, `after: null` |

`consentSource` ∈ `NEWSLETTER_CONSENT_SOURCES`. `SubscribeSubscriberPlan` gains
`consents: { source: NewsletterConsentSource; grantedAt: Date; grants: ReadonlyArray<{ code; type; text; language }> }`,
resolved by `NewsletterConsentCatalog.resolveSubmission` before the Command (research R-6). The hook
data and outbox data of the hookable subscribe/resubscribe actions are unchanged.

## 3. New Command (MR C) — anonymisation erasure

`newsletter_subscriber.erase_for_account` — objectType `customer_account`, objectId the account id,
in `packages/modules/newsletter/src/backend/commands/erase-subscribers-for-account.command.ts`.

- Finds every subscriber with `customerAccountId = id`; for each, inserts the `unsubscribe` suppression
  row when none exists (detail `'erased'`), deletes tag links and the subscriber (records cascade).
- `skipAudit` when there is none.
- after: `{ deletedSubscribers: n, deletedConsentRecords: m }`; before `null`. No address, no account
  tenant anchor beyond the objectId (the objectId is the account, as in `forms.entries.erase_for_account`).
- Runs inside `withSystemScope(NEWSLETTER_ERASE_FOR_ACCOUNT_REASON, …)` from the event subscriber and
  inside the maintenance tick's `enterSystemScope` from the reconciliation.

## 4. Sentinel tests (audit-state §6)

For each of `subscribe`, `resubscribe`, `unsubscribe`, `delete`, `erase_for_account`: seed the e-mail
`s196@example.test`, a definition text containing `S196-CONSENT-TEXT`, a language `xx-S196` text map,
an unsubscribe reason `S196-REASON`, a fresh Organization id; run through the real `CommandBus` with a
recording audit port; `expectNoAuditValues(entries, sentinels)`; assert `consentCodes` /
`withdrawnConsentCount` name what happened. For the definition Commands: assert no text document is
recorded and `changedFields` names `texts.pl-PL` after a Polish-only edit.
