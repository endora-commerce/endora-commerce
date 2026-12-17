# Contract: the communication-consent register (`customer_accounts`, PR R)

Owner ruling S4 of 2026-12-17 (spec § *Rulings*), research R-31. A small, generic register of a
customer's consents to consent-based e-mails, owned by `customer_accounts`, which is
non-deactivatable (`activation.nonDeactivatable: true`,
`packages/modules/customer_accounts/src/manifest.ts`). `product_reviews` is its first purpose; other
consent-based e-mails declare their own purposes later. The newsletter consents of
`specs/196-newsletter-consents/` are **not** migrated here — that is follow-up issue #2690.

Because the owner can never be switched off, the withdrawal link and its page work whether the
purpose's module is on or off, and no module's presence gate is excepted (Constitution XVII
untouched).

## 1. Purposes — declared by registration, never a hand-kept list

`packages/contracts/src/communication-consents.ts`:

```ts
/**
 * Container name: `communicationConsentPurposeRegistry`. Owner: `customer_accounts`.
 *
 * A contribution point (module-composition item 4a, "a boot-time contribution the host filters"): a
 * module declares each consent purpose it sends e-mail under from a contribution `ctx.onBoot` hook,
 * without a presence probe. The host filters by contributor presence where it matters (granting);
 * withdrawal never depends on it.
 */
export interface CommunicationConsentPurposeRegistryPort {
  register(purpose: CommunicationConsentPurpose): void;
}

export interface CommunicationConsentPurpose {
  /** `<contributorModuleId>.<snake_case>`; the registry refuses a code not prefixed by the contributor. */
  code: string;
  contributorModuleId: string;
  /** The consent text the customer is shown, in `language`, resolved by the contributor with the
   *  deployment's translation overrides (spec 206). The register hashes exactly this string. */
  resolveText(language: string): Promise<string>;
  /** Short label for the account list, from the contributor's bundle. */
  labelMessage: { scope: string; key: string };
}
```

`product_reviews` registers `{ code: 'product_reviews.review_requests', contributorModuleId:
'product_reviews', resolveText: (lang) => <its requestConsent.text, override-resolved>, labelMessage:
{ scope: 'product_reviews', key: 'consentPurpose.reviewRequests.label' } }`.

A code that is stored but no longer registered (the contributor was hard-uninstalled) stays
withdrawable and listed; nothing can grant it.

## 2. The port — `communicationConsentPort` (owner `customer_accounts`)

```ts
export type CommunicationConsentSource = 'checkout' | 'account';          // additive enum
export type CommunicationConsentWithdrawalSource = 'email_link' | 'account';

export interface CommunicationConsentState {
  purposeCode: string;
  active: boolean;
  grantedAt: Date | null;
  source: CommunicationConsentSource | null;
  /** The current text for `language` and its SHA-256 hex — what a client renders and echoes back. */
  text: string;
  textHash: string;
}

export interface CommunicationConsentPort {
  /** The caller's state for one purpose. Refuses an unregistered purpose. */
  state(customerAccountId: string, purposeCode: string, language: string): Promise<CommunicationConsentState>;
  /**
   * Records a grant (Command `communication_consent.grant`). Re-resolves the text; a `textHash` that
   * does not match → `COMMUNICATION_CONSENT_TEXT_CHANGED` (409), nothing stored. A grant while one
   * is active writes nothing. Refuses a purpose whose contributor is not present
   * (`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE`, 422). `provenance` is opaque to the register (the
   * caller has already checked it), e.g. `{ kind: 'order', id }`.
   */
  grant(input: {
    customerAccountId: string; purposeCode: string; source: CommunicationConsentSource;
    language: string; salesChannelId: string; textHash: string;
    provenance?: { kind: string; id: string };
  }): Promise<CommunicationConsentState>;
  /** Withdraws the active consent (Command `communication_consent.withdraw`); none → no write. */
  withdraw(customerAccountId: string, purposeCode: string, source: CommunicationConsentWithdrawalSource): Promise<void>;
  /** For senders: the subset of the given accounts holding an active consent for the purpose. */
  activeAmong(customerAccountIds: readonly string[], purposeCode: string): Promise<Set<string>>;
  /** A fresh withdrawal token (random 32 bytes, stored hashed) for one e-mail. */
  issueWithdrawalToken(customerAccountId: string, purposeCode: string): Promise<{ token: string }>;
}
```

`product_reviews` already depends on `customer_accounts` (it resolves `customerAccountReadPort`), so
resolving this port adds no new edge and no cycle; `customer_accounts` learns nothing about reviews.

## 3. Routes (registered through `customer_accounts`' `ctx.routes`; the module is never off)

| Method | Path | Caller | Answer |
| --- | --- | --- | --- |
| `GET` | `/api/v1/me/communication-consents` | signed-in customer | `{ consents: Array<{ purposeCode, label: string \| null, grantedAt, source, text }> }` — the caller's **active** consents, the stored text as granted; `label` from the purpose's message when registered |
| `DELETE` | `/api/v1/me/communication-consents/:purposeCode` | signed-in customer | `204`; withdraws with source `account`; nothing active → `204`, nothing written |
| `POST` | `/api/v1/communication-consents/withdraw` | anonymous | body `{ token }` (43 chars, base64url) → `204` whether or not the token matched (no oracle); a match withdraws that customer's consent for the token's purpose with source `email_link` |

Granting has no route of the register's own: a purpose's module grants through the port from its own
route, where it checks what only it can check (for reviews: the channel offers requests, the `orderId`
is the caller's). Error codes `COMMUNICATION_CONSENT_TEXT_CHANGED` and
`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` are `customer_accounts`' (manifest `errorCodes`, both
bundles).

## 4. Storage (`customer_accounts`' own migration, scaffolded with `migration:new -- --module customer_accounts`)

`customer_communication_consents` — `CustomerCommunicationConsent`, `@CustomerScoped()` (the person's;
no organisation column, no merge participation):

| Column | Type | Null | Rule |
| --- | --- | --- | --- |
| `id` | uuid | no | PK |
| `customer_account_id` | uuid | no | FK → `customer_accounts(id)` (own module) |
| `purpose_code` | varchar(96) | no | `<moduleId>.<snake_case>` |
| `granted_at` | timestamptz | no | |
| `source` | varchar(16) | no | `check (source in ('checkout','account'))` |
| `sales_channel_id` | uuid | no | by value |
| `provenance_kind`, `provenance_id` | varchar(32), uuid | yes | set together; opaque |
| `language` | varchar(16) | no | |
| `text` | text | no | exactly as shown, override-resolved, ≤ 2 000 |
| `text_hash` | char(64) | no | SHA-256 hex of `text` |
| `withdrawn_at` | timestamptz | yes | |
| `withdrawal_source` | varchar(16) | yes | `check (withdrawal_source in ('email_link','account'))`; set with `withdrawn_at` |
| `created_at` | timestamptz | no | |

Partial unique index `(customer_account_id, purpose_code) where withdrawn_at is null`; index
`(purpose_code, customer_account_id) where withdrawn_at is null` for `activeAmong`. Never updated except
the withdrawal columns; a renewed consent is a new row.

`customer_communication_consent_tokens` — `CustomerCommunicationConsentToken`, `@CustomerScoped()`:
`id`, `customer_account_id`, `purpose_code`, `token_hash` char(64) **unique**, `created_at`. A token
stays valid while the account exists (a withdrawal link must keep working); a withdrawal through it
withdraws whatever consent for that purpose is active at that moment.

## 5. Commands and audit

| Action | Object type | Actor | Audit state (names only) |
| --- | --- | --- | --- |
| `communication_consent.grant` | `customer_communication_consent` | customer | `purposeCode`, `source`, `language`, `textHash`, `salesChannelId`, `provenanceKind` |
| `communication_consent.withdraw` | `customer_communication_consent` | customer (account) / system (token) | `purposeCode`, `withdrawalSource` |

Never the text, the token or an e-mail address (sentinel tests). The anonymous token route runs the
withdraw Command under one named `withSystemScope` reason.

## 6. Erasure and retention

`customer_accounts`' own anonymisation Command (`customer-account-anonymize.command.ts`) deletes the
account's consent and token rows in the same write, as it scrubs its other personal fields — there is
nobody left to e-mail, so nothing remains to prove (the `specs/196-newsletter-consents/` R-9
precedent). Otherwise rows are kept as the proof of consent and of its withdrawal.

## 7. Storefront (application code; always rendered — the owner cannot be off)

- `storefront/app/consent/withdraw/page.tsx` — reads the token from the URL, one *Withdraw consent*
  button posting it through a server action (no withdrawal on page load, so a mail scanner cannot
  withdraw), confirmation copy in en-US and pl-PL, no token echoed. Not conditioned on any module.
- `storefront/app/(account)/communication-consents/page.tsx` and an account-navigation entry — the
  caller's active consents with their stored text and a *Withdraw* button each (`DELETE`). Not
  conditioned on any module: a consent whose purpose's module is off is still listed and withdrawable.
- Messages in `storefront/lib/i18n/messages/communication-consents.ts` (`defineMessages`, en-US + pl-PL).

## 8. What a purpose's module does while it is off

Nothing of the register changes: the purpose's consents stay valid, `activeAmong` keeps answering, and
the withdrawal link, its page and the account list keep working. The module sends nothing because its
sweep does not run; on re-activation its consents apply again. That is lawful because withdrawal was
available the whole time (owner ruling S4).
