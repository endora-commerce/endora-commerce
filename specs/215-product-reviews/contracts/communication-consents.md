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
 * without a presence probe. The host filters by contributor presence at **every** read of a
 * contribution: it never calls an absent contributor's `resolveText` and never resolves its
 * `labelMessage` (re-review F1). Withdrawal and the stored rows never depend on it.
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

**Contributor presence (re-review F1).** The register asks `effectiveState.isPresent(contributorModuleId)`
before touching a purpose's contribution:

| Operation | Contributor present | Contributor off, or purpose no longer registered |
| --- | --- | --- |
| `state`, `grant` | as specified | refused `COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` (422); `resolveText` is not called |
| account list `GET` | `label` resolved from `labelMessage` | `label: null`; the **stored** text of the row is shown; the message is not resolved |
| `activeAmong` | answers from the rows | answers from the rows (no contribution read) |
| `withdraw`, account `DELETE`, token route | unconditional | unconditional |

A code that is stored but no longer registered (the contributor was hard-uninstalled) is treated as
"off": withdrawable and listed with `label: null`; nothing can grant it.

## 2. The port — `communicationConsentPort` (owner `customer_accounts`)

```ts
/**
 * Where a consent was given.
 * @extensible unknown values: show the consent without a source label and treat it as a valid grant.
 */
export type CommunicationConsentSource = 'checkout' | 'account';
/**
 * How a consent was withdrawn.
 * @extensible unknown values: treat the consent as withdrawn and show no source label.
 */
export type CommunicationConsentWithdrawalSource = 'email_link' | 'account';
// Both closed sets carry the D-302 marker from their first release (re-review F3,
// `specs/conventions/contract-surface.md` § Closed sets a consumer reads), so a later purpose may add
// a member without a contract break.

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
  /** The caller's state for one purpose. Refuses an unregistered purpose or an absent contributor
   *  (`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE`) without calling its `resolveText`. */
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
  /**
   * The withdrawal token of the account's **active** consent for the purpose, or null when none is
   * active. Derived, not stored (re-review N-d1, N-d2, K1): `cursorSeal.seal(
   * 'customer_accounts.consent-withdrawal.v1', consentId)` — the platform's purpose-bound seal
   * (`packages/platform/src/composition/cursor-seal.ts`; AES-256-GCM, key derived with HKDF from the
   * session key, deterministic). Every e-mail about one consent carries the same token, nothing
   * accumulates, and a token withdraws only the consent it was issued for: once that consent is
   * withdrawn, an old (or forwarded) link no longer touches a later re-grant, which has a new id.
   */
  withdrawalToken(customerAccountId: string, purposeCode: string): Promise<{ token: string } | null>;
}
```

`product_reviews` already depends on `customer_accounts` (it resolves `customerAccountReadPort`), so
resolving this port adds no new edge and no cycle; `customer_accounts` learns nothing about reviews.

## 3. Routes (registered through `customer_accounts`' `ctx.routes`; the module is never off)

| Method | Path | Caller | Answer |
| --- | --- | --- | --- |
| `GET` | `/api/v1/me/communication-consents` | signed-in customer | `{ consents: Array<{ purposeCode, label: string \| null, grantedAt, source, text }>, offered: boolean }` — the caller's **active** consents, the stored text as granted; `label` from the purpose's message only while its contributor is present, else `null` (F1); `offered` is true when at least one registered purpose's contributor is present |
| `DELETE` | `/api/v1/me/communication-consents/:purposeCode` | signed-in customer | `204`; withdraws with source `account`; nothing active → `204`, nothing written |
| `POST` | `/api/v1/communication-consents/withdraw` | anonymous | body `{ token }` (a `cursorSeal` token, base64url, bounded length). The seal is opened **first**, before any database read. A token that opens → `204`, whatever the row's state: withdrawn now, already withdrawn, the row gone, or the account anonymised — the last three write nothing. A token that does not open (mangled, forged, another purpose's, or sealed under a session key since rotated) or a malformed body → `422 COMMUNICATION_CONSENT_LINK_INVALID`, so the page never shows a false confirmation and points the customer to `/account/communication-consents` (re-review K2). A refusal reveals nothing usable: the token is authenticated encryption under a purpose-bound derived key. |

Granting has no route of the register's own: a purpose's module grants through the port from its own
route, where it checks what only it can check (for reviews: the channel offers requests, the `orderId`
is the caller's). Error codes `COMMUNICATION_CONSENT_TEXT_CHANGED` and
`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` and `COMMUNICATION_CONSENT_LINK_INVALID` are
`customer_accounts`' (manifest `errorCodes`, both bundles).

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

**No token table and no stored key** (re-review N-d1, N-d2, K1). The token is sealed with the
platform's `cursorSeal`, the purpose-bound seal the composition root already provides to modules
(`createCursorSeal`, `packages/platform/src/composition/cursor-seal.ts`). Its key is derived with HKDF
from the session key, which a production instance refuses to start without and which every process of
one instance (`start`, `worker`) reads from the same environment, so all processes seal and open with
the same key from their first instruction. The purpose `customer_accounts.consent-withdrawal.v1` is
the GCM additional data, so a token sealed for another purpose opens for none here, and the seal is
deterministic, so one consent always yields one token. This is the precedent `returns` follows for its
guest links (`returns.guest-verify.v1`, `returns.guest-tracking.v1`, `specs/181-guest-complaints/`
research R-5).

Why this and not a stored key: the stored-key design of the previous revision relied on
`settingsAdminService.setValueForAllChannels(…, expectedVersion: null, …)` being an insert-if-absent,
but on master `assertVersion` returns early when `expectedVersion` is null
(`packages/modules/settings/src/backend/commands/settings.commands.ts`, `assertVersion`), so two
concurrent boots would be last-write-wins and one process could sign with a key that was overwritten.
Deriving from the session key removes the stored key, the race, the boot ensure, the `settings`
dependency and the key validator altogether. Rejected: a session advisory lock around the ensure —
correct, but it keeps a second secret to provision, rotate and order after the settings reconcile,
for no gain over a derivation the platform already offers.

**Verification and failure.** `cursorSeal.open(purpose, token)` authenticates the GCM tag (constant
time in `node:crypto`) **before** any database read; a token that does not open — mangled, forged,
sealed for another purpose, or sealed under a session key since rotated — answers
`422 COMMUNICATION_CONSENT_LINK_INVALID` (K2). There is no "key unset" state to fail closed on.

**Rotation.** Rotating the instance's session key (an operator action on the deployment's environment)
voids every withdrawal link already sent — as it voids `returns`' guest links and in-flight cursors —
and signs everyone out. A voided link answers *link invalid* with the pointer to the account list,
which still withdraws. The documentation says so.

## 5. Commands and audit

| Action | Object type | Actor | Audit state (names only) |
| --- | --- | --- | --- |
| `communication_consent.grant` | `customer_communication_consent` | customer | `purposeCode`, `source`, `language`, `salesChannelId`, `provenanceKind` — **not** `textHash`, which is not on `audit-state.md` list 1 and is already on the row (re-review F2) |
| `communication_consent.withdraw` | `customer_communication_consent` | customer (account) / system (token) | `purposeCode`, `withdrawalSource` |

Never the text, its hash, the token or an e-mail address (sentinel tests). The anonymous token route runs the
withdraw Command under one named `withSystemScope` reason.

## 6. Erasure and retention

`customer_accounts`' own anonymisation Command (`customer-account-anonymize.command.ts`) deletes the
account's consent rows in the same write, as it scrubs its other personal fields — there is
nobody left to e-mail, so nothing remains to prove (the `specs/196-newsletter-consents/` R-9
precedent). Otherwise rows are kept as the proof of consent and of its withdrawal.

## 7. Storefront (application code; always rendered — the owner cannot be off)

- **The e-mail link is a route handler, not a page** (re-review K3). The root layout mounts Google
  Analytics / GTM (`storefront/app/layout.tsx`), and gtag's `page_location` is the full URL, so a token
  in the URL of a rendered page would leave for a third party once the shopper accepted analytics.
  Therefore the link is `/consent/withdraw/link?token=…` — built by the sender with the channel's
  storefront base URL and the e-mail language's URL prefix, exactly as the same e-mail's product
  links are built (e.g. `/pl/consent/withdraw/link?token=…`; the storefront's own `localizePath`
  rule) — served by
  `storefront/app/consent/withdraw/link/route.ts` (`GET`): a route handler renders no layout and so no
  tag. It checks only the token's shape, stores it in a cookie `consent_withdraw_token` (`HttpOnly`,
  `Secure`, `SameSite=Strict`, **`Path=/`** — a path-scoped cookie would not be sent to a
  language-prefixed `/pl/consent/withdraw` — `Max-Age=900`) and answers `303` to the clean withdrawal
  page **built with `localizePath`** (`storefront/lib/i18n/locale-path.ts`) for the request's URL
  language state, so a prefixed channel lands on its own prefixed page (re-review K3), with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. The query
  parameter `token` is masked in the platform's request log (`LOG_MASKED_PARAMETERS`,
  `packages/platform/src/http/log-redaction.ts`) and is checked to be masked in the storefront's own
  request logging (re-review N-d3).
- `storefront/app/consent/withdraw/page.tsx` — the clean URL, so analytics sees no token. One
  *Withdraw consent* button posting through a server action (no withdrawal on page load, so a mail
  scanner cannot withdraw). The page does not need the cookie to render (the cookie is `Strict` and is
  not sent on the redirect that started in a mail client); the server action — a same-site `POST` — reads
  it, posts the token to `POST /api/v1/communication-consents/withdraw` in the body, deletes the cookie,
  and shows the confirmation on `204`, or on `422 COMMUNICATION_CONSENT_LINK_INVALID` or a missing
  cookie the *link invalid or expired* message with a link to `/account/communication-consents`
  (re-review K2). Copy in en-US and pl-PL; no token echoed; `Referrer-Policy: no-referrer`. Not
  conditioned on any module.
- `storefront/app/(account)/communication-consents/page.tsx` and an account-navigation entry — the
  caller's active consents with their stored text and a *Withdraw* button each (`DELETE`). Not
  conditioned on any module: a consent whose purpose's module is off is still listed and withdrawable.
  The navigation entry is shown only when the list is non-empty **or** `offered` is true (a registered
  purpose's module is on), so an instance using no consent-based e-mail shows no empty page; the page
  itself always answers (re-review N-d4).
- Messages in `storefront/lib/i18n/messages/communication-consents.ts` (`defineMessages`, en-US + pl-PL).

## 8. What a purpose's module does while it is off

Nothing of the register changes: the purpose's consents stay valid, `activeAmong` keeps answering, and
the withdrawal link, its page and the account list keep working. The module sends nothing because its
sweep does not run; on re-activation its consents apply again. That is lawful because withdrawal was
available the whole time (owner ruling S4).
