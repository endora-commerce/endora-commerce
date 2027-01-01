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

**Amended 2026-12-23** (coordinator, before the first release): one consent per account, purpose **and sales
channel**, and a consent names its sender (§1a). §§1–7 state the amended contract.

**Amended 2026-12-28** (issue #3020): anonymisation moves the consents to the proof archive, whose contract is
`consent-proofs.md`; the withdrawal row of §3 and §6 say so.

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
  /** The text of the box, resolved by the contributor with the deployment's translation overrides (spec
   *  206). It has to contain `senderName`; the register offers no text that does not. */
  resolveText(shown: { language: string; salesChannelId: string; senderName: string; shopName: string }): Promise<string>;
  /** Short label for the account list, from the contributor's bundle. */
  labelMessage: { scope: string; key: string };
}
```

`product_reviews` registers `{ code: 'product_reviews.review_requests', contributorModuleId:
'product_reviews', resolveText: <its requestConsent.text, override-resolved, with {company} and {shop} filled in>, labelMessage:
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

## 1a. The sender of a channel

Two settings of `customer_accounts`, per sales channel, empty by default, group *E-mail consents*:

| Code | Value | Refused |
| --- | --- | --- |
| `customer_accounts.consent_sender_name` | the sender's full legal name | over 200 characters; more than one line |
| `customer_accounts.consent_privacy_policy_url` | where its privacy policy is | anything but an absolute `http(s)` address of at most 2 000 characters |

- While either is empty, `offeredOn` is `false`: `state` answers `wording: null` and no active consent, `grant`
  is refused, `activeAmong` answers nobody and `withdrawalToken` `null`. Withdrawing and the customer's list
  are not affected.
- A text the deployment reworded so that it does not contain the name (or is over 2 000 characters) is not
  offered: `state` answers `wording: null` and leaves an active consent active, `grant` is refused.
- A consent stores the name it was given to and counts only while the channel's name is that one. Nothing is
  written when the setting changes, so the former name put back brings its consents back. A grant to a new
  name ends the former row with the source `sender_changed` and stores a new one, in one write.
- A changed address of the privacy policy does not affect consents given before; each row keeps its own.
- The customer is shown the text of the box and, outside its label, the register's notice
  (`communicationConsents.notice`: how to withdraw, and who controls the data) with a link to the policy.
- `product_reviews` treats a channel without a sender as one that sends no requests, and says so with the
  setting notice `consent_sender_missing` on `product_reviews.requests_enabled`; `consent_text_unnamed` says
  that in a language of the channel the text cannot be offered.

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
export type CommunicationConsentWithdrawalSource = 'email_link' | 'account' | 'sender_changed';
// Both closed sets carry the D-302 marker from their first release (re-review F3,
// `specs/conventions/contract-surface.md` § Closed sets a consumer reads), so a later purpose may add
// a member without a contract break.

export interface CommunicationConsentState {
  purposeCode: string;
  active: boolean;
  grantedAt: Date | null;
  source: CommunicationConsentSource | null;
  /** What a client renders, all of it, and the hash it sends back; null while nothing can be agreed to (§1a). */
  wording: { text: string; notice: string; privacyPolicyUrl: string; textHash: string } | null;
}

/** One consent: at most one is not withdrawn for the three together. */
export interface CommunicationConsentKey { customerAccountId: string; purposeCode: string; salesChannelId: string }

export interface CommunicationConsentPort {
  /** Whether the channel's sender is stated (§1a). */
  offeredOn(salesChannelId: string): Promise<boolean>;
  /** Whether `state` would answer a wording; for an operator's notice. */
  canBeAgreedTo(purposeCode: string, shown: { language: string; salesChannelId: string }): Promise<boolean>;
  /** The caller's state for one purpose. Refuses an unregistered purpose or an absent contributor
   *  (`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE`) without calling its `resolveText`. */
  state(customerAccountId: string, purposeCode: string, shown: { language: string; salesChannelId: string }): Promise<CommunicationConsentState>;
  /**
   * Records a grant (Command `communication_consent.grant`). Re-resolves the text; a `textHash` that
   * does not match → `COMMUNICATION_CONSENT_TEXT_CHANGED` (409), nothing stored. A grant while one
   * is active writes nothing. Refuses a purpose whose contributor is not present
   * (`COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE`, 422), a session an administrator opened on the
   * customer's behalf (`COMMUNICATION_CONSENT_ON_BEHALF_REFUSED`, 403; withdrawing on behalf stays
   * allowed) and a `language` longer than its column (422). `provenance` is opaque to the register (the
   * caller has already checked it), e.g. `{ kind: 'order', id }`.
   */
  grant(input: {
    customerAccountId: string; purposeCode: string; source: CommunicationConsentSource;
    language: string; salesChannelId: string; textHash: string;
    provenance?: { kind: string; id: string };
  }): Promise<CommunicationConsentState>;
  /** Withdraws the active consent (Command `communication_consent.withdraw`); none → no write. */
  withdraw(consent: CommunicationConsentKey, source: CommunicationConsentWithdrawalSource): Promise<void>;
  /** For senders: the subset of the given accounts holding an active consent for the purpose on the
   *  channel, given to its present sender. A soft-deleted account is left out until it is restored. */
  activeAmong(customerAccountIds: readonly string[], purposeCode: string, salesChannelId: string): Promise<ReadonlySet<string>>;
  /** Dates the last e-mail sent under the consent `withdrawalToken` named, ended since or not; no audit entry. */
  emailSent(consentId: string): Promise<void>;
  /**
   * The withdrawal token of the account's **active** consent for the purpose, or null when none is
   * active. Derived, not stored (re-review N-d1, N-d2, K1): `cursorSeal.seal(
   * 'customer_accounts.consent-withdrawal.v1', consentId)` — the platform's purpose-bound seal
   * (`packages/platform/src/composition/cursor-seal.ts`; AES-256-GCM, key derived with HKDF from the
   * session key, deterministic). Every e-mail about one consent carries the same token, nothing
   * accumulates, and a token withdraws only the consent it was issued for: once that consent is
   * withdrawn, an old (or forwarded) link no longer touches a later re-grant, which has a new id.
   */
  withdrawalToken(consent: CommunicationConsentKey): Promise<{ token: string; consentId: string } | null>;
  /** Issue #2986 — for an administrator: every consent of an account the caller may see, withdrawn ones included. */
  history(customerAccountId: string, language: string): Promise<readonly CommunicationConsentRecord[]>;
}
```

`product_reviews` already depends on `customer_accounts` (it resolves `customerAccountReadPort`), so
resolving this port adds no new edge and no cycle; `customer_accounts` learns nothing about reviews.

## 3. Routes (registered through `customer_accounts`' `ctx.routes`; the module is never off)

| Method | Path | Caller | Answer |
| --- | --- | --- | --- |
| `GET` | `/api/v1/me/communication-consents` | signed-in customer | `{ data: { consents: Array<{ id, purposeCode, shopName: string \| null, label: string \| null, grantedAt, source, text }>, offered: boolean } }` — the caller's consents that are not withdrawn, one given to a former sender included, the stored text as granted; `shopName` is the channel's name in the request's language, `null` once the channel is gone; `label` from the purpose's message only while its contributor is present and the message can be read, else `null` (F1); `offered` is true when at least one registered purpose's contributor is present |
| `GET` | `/api/v1/admin/customers/:id/communication-consents` | administrator with `customers:read` | Issue #2986. `{ data: CommunicationConsentRecord[] }`: every consent of the customer, withdrawn ones included, newest first, with everything stored but the text's hash and what it was given with. Registered by `customers`, which owns the permission, over the port's `history`; `404 CUSTOMER_NOT_FOUND` for a customer out of the administrator's reach, as for none. `private, no-store` |
| `DELETE` | `/api/v1/me/communication-consents/:consentId` | signed-in customer | `204`; withdraws with source `account`; one that has ended already → `204`, nothing written; an unknown id and another customer's → the same `404` |
| `POST` | `/api/v1/communication-consents/withdraw` | anonymous | body `{ token }` (a `cursorSeal` token, base64url, bounded length). The seal is opened **first**, before any database read. The token binds **one grant**: its payload is the consent row's id, and a renewed consent is a new row with a new id (§4), so a token can only ever name the grant whose e-mail carried it. After the seal opens, the row is read by that id: **active** → withdrawn (`email_link`), `204`; **withdrawn, and no consent of the same account, purpose and channel is active** → `204`, nothing written (idempotent success, the same answer); **withdrawn, and a later consent of the same account, purpose and channel is active** (superseded; amendment WL-1, review S-2) → `422`, nothing written — the link cannot withdraw the new grant (re-review N-d1) and must not confirm a withdrawal the active consent contradicts; **row gone** — moved to the proof archive by anonymisation (§6), which this route never reads → `204`, nothing written: no consent exists and nothing will be sent, so the confirmation is true (as merged; WL-1 review S-3). A token that does not open (mangled, forged, another purpose's, or sealed under a session key since rotated) or a malformed body → `422 COMMUNICATION_CONSENT_LINK_INVALID`, one code and one body for every `422` class, so the storefront lands the customer on *This link no longer works* (§9) and never shows a false confirmation (re-review K2). A refusal reveals nothing usable: the token is authenticated encryption under a purpose-bound derived key, and only the holder of a genuine e-mail reaches the row lookup. Rate-limited **per visitor address** — see the check route. |
| `POST` | `/api/v1/communication-consents/withdraw/check` | anonymous | Amendment WL-1, research R-32. The same body and the same verification as `withdraw` — seal opened first, then the row looked up — and **no write, no Command, no audit entry**. `204` when `withdraw` would answer `204`, `422 COMMUNICATION_CONSENT_LINK_INVALID` when it would answer `422`. It tells the caller nothing `withdraw` does not, so it adds no oracle; it exists so the storefront can land an unusable link on §9 **before** asking the customer to confirm. `POST`, never `GET`, so the token never sits in a URL or an access log. Both anonymous routes are rate-limited **per visitor address**, under one ceiling (one limiter instance in both routes' `onRequest`: `config.rateLimit` on each would give every route its own store). Both are called server-side by the storefront, so the socket peer is the storefront server: the storefront forwards the visitor's address as `x-forwarded-for` on **both** calls (§7), as `storefront/lib/api/returns-guest.ts` does for the guest complaint routes (`storefront/lib/api/returns-guest.ts:31` states the rule, `headersFor` sets the header at line 50; the route handler takes the address with `forwardedForOf(request)`, `storefront/lib/returns/guest.ts`, and the server action, which has no `Request`, from `headers()` as `storefront/app/(auth)/register/actions.ts` does in its `forwardedFor()`), and the backend resolves the client from it through its trusted-proxy configuration (`TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES`, `packages/platform/src/http/trusted-proxy.ts`). Without that configuration every visitor shares the storefront's bucket and one flood would deny withdrawal to all (review S-1); the documentation says so (T120). A limited request answers `429`, which the storefront treats as *unavailable*, never as *invalid*. |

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
| `language` | varchar(35) | no | the longest tag BCP 47 asks an implementation to hold |
| `text` | text | no | exactly as shown, override-resolved, ≤ 2 000 |
| `sender_name` | varchar(200) | no | the legal name the consent was given to; empty on a row older than the amendment, which so never counts |
| `notice` | text | no | the text under the box as shown, ≤ 2 000 |
| `privacy_policy_url` | text | no | as linked, ≤ 2 000 |
| `text_hash` | char(64) | no | SHA-256 hex of the JSON array `[text, notice, privacy_policy_url]` |
| `withdrawn_at` | timestamptz | yes | |
| `withdrawal_source` | varchar(16) | yes | `check (withdrawal_source in ('email_link','account','sender_changed'))`; set with `withdrawn_at` |
| `last_email_at` | timestamptz | yes | when the last e-mail was sent under the consent |
| `created_at` | timestamptz | no | |

Partial unique index `(customer_account_id, purpose_code, sales_channel_id) where withdrawn_at is null`; index
`(purpose_code, sales_channel_id, customer_account_id) where withdrawn_at is null` for `activeAmong`. Never
updated except the withdrawal columns and `last_email_at`; a renewed consent is a new row.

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
Deriving from the session key removes the stored key, the race, the boot ensure and the key validator
altogether. (The `settings` dependency came with §1a.) Rejected: a session advisory lock around the ensure —
correct, but it keeps a second secret to provision, rotate and order after the settings reconcile,
for no gain over a derivation the platform already offers.

**Verification and failure.** `cursorSeal.open(purpose, token)` authenticates the GCM tag (constant
time in `node:crypto`) **before** any database read; a token that does not open — mangled, forged,
sealed for another purpose, or sealed under a session key since rotated — answers
`422 COMMUNICATION_CONSENT_LINK_INVALID` (K2), and so, since amendment WL-1, does a token that opens on
a withdrawn consent whose account holds a later active consent of the same purpose (superseded, §3). A
token that opens on a consent id with no row answers `204` and writes nothing (§3). There is no "key
unset" state to fail closed on. The backend's log line for a refusal carries the class (`unreadable`,
`not_opened`, `superseded`) and never the token; no response, header or timing difference that a forger can produce
distinguishes the classes, because only a genuine token reaches the row lookup.

**Rotation.** Rotating the instance's session key (an operator action on the deployment's environment)
voids every withdrawal link already sent — as it voids `returns`' guest links and in-flight cursors —
and signs everyone out. A voided link lands on *This link no longer works* (§9), whose one action leads
through sign-in to the account list, which still withdraws. The documentation says so.

## 5. Commands and audit

| Action | Object type | Actor | Audit state (names only) |
| --- | --- | --- | --- |
| `communication_consent.grant` | `customer_communication_consent` | customer | `purposeCode`, `source`, `salesChannelId`, `provenanceKind`, and `replacedConsentId` where it ended one given to a former sender — **not** `language`, which the module's other entries do not record either and which is on the row, and **not** `textHash`, which is not on `audit-state.md` list 1 and is already on the row (re-review F2) |
| `communication_consent.withdraw` | `customer_communication_consent` | customer (account) / system (token) | `purposeCode`, `withdrawalSource` |
| `communication_consent.email_sent` | `customer_communication_consent` | system | none: the column is the record |

Never the text, its hash, the token or an e-mail address (sentinel tests). The anonymous token route runs the
withdraw Command under one named `withSystemScope` reason.

## 6. Erasure and retention

`customer_accounts`' own anonymisation Command (`customer-account-anonymize.command.ts`) moves the account's
consents to the proof archive in the same write as it scrubs its other personal fields, and ends one that is
still active with `anonymized` (`consent-proofs.md` §2; issue #3020). There is nobody left to e-mail, and the
shop may still have to show that the customer had agreed. The proof is deleted after the shop's period, six
years by default, from the end of the year (§6 there). Otherwise rows are kept as the proof of consent and of its withdrawal.

## 7. Storefront (application code; always rendered — the owner cannot be off)

- **The e-mail link is a route handler, not a page** (re-review K3). The root layout mounts Google
  Analytics / GTM (`storefront/app/layout.tsx`), and gtag's `page_location` is the full URL, so a token
  in the URL of a rendered page would leave for a third party once the shopper accepted analytics.
  Therefore the link is `/consent/withdraw/link?token=…` — built by the sender with the channel's
  storefront base URL and the e-mail language's URL prefix, exactly as the same e-mail's product
  links are built (e.g. `/pl/consent/withdraw/link?token=…`; the storefront's own `localizePath`
  rule) — served by
  `storefront/app/consent/withdraw/link/route.ts` (`GET`): a route handler renders no layout and so no
  tag. It checks the token's shape, then (amendment WL-1, §9) calls `POST
  /api/v1/communication-consents/withdraw/check` server-side with the token in the body, the visitor's
  address in `x-forwarded-for` (review S-1, §3) and `cache: 'no-store'` on the `fetch`, so Next.js never
  caches or deduplicates the answer: on `422`, on **any other `4xx` except `429`** (`400`, `404`, `413`,
  …: the request cannot succeed as sent), or a token of the wrong shape, it answers `303` to *This link no longer works* (`/consent/withdraw/invalid`,
  built with `localizePath`) and sets no cookie; on `204` — **or on a `5xx`, a `429` or a network
  failure, which are not link failures** — it stores the token in a cookie `consent_withdraw_token` (`HttpOnly`,
  `Secure` by the storefront's one rule for its cookies (`secureCookie`,
  `storefront/lib/session.ts`), `SameSite=Strict`, **`Path=/`** — a path-scoped cookie would not be sent to a
  language-prefixed `/pl/consent/withdraw` — `Max-Age=900`) and answers `303` to the clean withdrawal
  page **built with `localizePath`** (`storefront/lib/i18n/locale-path.ts`) for the request's URL
  language state, so a prefixed channel lands on its own prefixed page (re-review K3), with `Referrer-Policy: no-referrer` and `Cache-Control: no-store`. The query
  parameter `token` is masked in the platform's request log (`LOG_MASKED_PARAMETERS`,
  `packages/platform/src/http/log-redaction.ts`) and is checked to be masked in the storefront's own
  request logging (re-review N-d3; the storefront keeps no request log of its own, so there is nothing to
  mask there). The outage notice is answered at the address asked for, so that address is on the list of
  those no analytics tag is loaded at (`storefront/lib/analytics/secret-paths.ts`).
- **A store closed to visitors does not close the link.** Both anonymous routes declare
  `salesChannelAccess: 'open'`, the closed-store redirect lets `/consent/withdraw` and what is under it
  through, and the root layout does not put its access notice in their place.
- **On a store closed to the visitor the dead-link page offers no way in.** A signed-in customer whose
  account has no access to the store reads that the store has to be contacted, with no action: their list
  would be refused there.
- `storefront/app/consent/withdraw/page.tsx` — the clean URL, so analytics sees no token. One
  *Withdraw consent* button posting through a server action (no withdrawal on page load, so a mail
  scanner cannot withdraw). The page does not need the cookie to render (the cookie is `Strict` and is
  not sent on the redirect that started in a mail client); the server action — a same-site `POST` — reads
  it, posts the token to `POST /api/v1/communication-consents/withdraw` in the body — with the visitor's
  address in `x-forwarded-for` and `cache: 'no-store'`, as the check — deletes the cookie,
  and shows the confirmation on `204` — the same confirmation whether the consent was withdrawn now,
  already, or no longer exists (idempotent success); on `422 COMMUNICATION_CONSENT_LINK_INVALID` or any other `4xx` except `429` it redirects (`303`, `localeRedirect`) to *This link no longer works* (§9; re-review K2,
  amendment WL-1); on a missing or expired cookie it asks, in place of the question, to open the link in the
  e-mail again, because the link itself may still work (headline confirmed by the owner on 2026-12-23), and to allow cookies first when that leads back here; on a `5xx`, a `429` or a network failure it keeps the cookie and shows, on the same
  page, that the withdrawal could not be done right now, with the button as the retry. Copy in en-US and pl-PL; no token echoed; `Referrer-Policy: no-referrer`. Not
  conditioned on any module.
- `storefront/app/(account)/account/communication-consents/page.tsx` — served at
  `/account/communication-consents` (a route group adds no segment, so the file sits under the
  existing `account` segment, as `(account)/account/notifications/` does; corrected by amendment
  WL-1 from `(account)/communication-consents/`, which would have served `/communication-consents`)
  — and an account-navigation entry: the
  caller's consents with their shop, their stored text and a *Withdraw* button each (`DELETE`), named after its
  consent and shop for assistive technology (`list.withdrawNamedShop`). The redirect after a withdrawal carries
  the consent's id, so a second one in a row is announced and focused too. Not
  conditioned on any module: a consent whose purpose's module is off is still listed and withdrawable.
  The navigation entry is shown only when the list is non-empty **or** `offered` is true (a registered
  purpose's module is on), so an instance using no consent-based e-mail shows no empty page; the page
  itself always answers (re-review N-d4). Its heading is the focus target of §9: `id="consents"`,
  `tabIndex={-1}`; when the address names it, as the fragment `#consents` or as `?at=consents`, a small
  client island moves focus to it on mount. Signed out, the page redirects to
  `/login?next=${encodeURIComponent('/account/communication-consents?at=consents')}` (§9.4).
- `consent` is a new top-level segment of the storefront's route tree, so it joins
  `RESERVED_TOP_LEVEL_SEGMENTS` (`storefront/app/reserved-segments.ts`, reconciled by
  `check:storefront-indexability`); it is **not** language-neutral — the withdrawal pages take the
  link's language prefix.
- Messages in `storefront/lib/i18n/messages/communication-consents.ts` (`defineMessages`, en-US + pl-PL).

## 8. What a purpose's module does while it is off

Nothing of the register changes: the purpose's consents stay valid, `activeAmong` keeps answering, and
the withdrawal link, its page and the account list keep working. The module sends nothing because its
sweep does not run; on re-activation its consents apply again. That is lawful because withdrawal was
available the whole time (owner ruling S4).

## 9. *This link no longer works* — the landing page for an unusable link (amendment WL-1)

Owner ruling WL-1 (spec § *Rulings*), FR-068, FR-069, research R-32.

### 9.1 Route

| | |
| --- | --- |
| File | `storefront/app/consent/withdraw/invalid/page.tsx` (Server Component) |
| Path | `/consent/withdraw/invalid`, under the link's language prefix (`/pl/consent/withdraw/invalid`) |
| Query | **none read.** Any query string is ignored — it is never echoed, never used to choose the copy, the language or the return address (a test passes `?next=https://evil.example&reason=tampered` and asserts identical output) |
| Reached from | the link route handler on a malformed token or a `422` (or any other `4xx` but `429`) from `…/withdraw/check` (`303`); the withdrawal page's server action on the same answers from `…/withdraw` (`303`); a direct visit |
| Status | `200` for every visitor and every class (research R-32 D1) |
| Metadata | `robots: { index: false, follow: false }` (the `check:storefront-indexability` declaration); `title` from `communicationConsents.withdrawInvalid.title` |
| Headers | `Cache-Control: private, no-store`, `Referrer-Policy: no-referrer` |
| Presence | conditioned on **no** module: it renders identically with `product_reviews` on or off (FR-062) |
| Analytics | the root layout's tags may load: the URL carries no token and no failure class |

### 9.2 Language

The page's language is the URL's: the middleware's rule (`storefront/lib/i18n/locale-path.ts`,
`parseLocalePath`) applies unchanged. The link carries the e-mail language's prefix (§7, built by the
sender), and every redirect to this page is built with `localizePath` / `localeRedirect` for the current
URL language, so the prefix survives each hop. An unprefixed link falls to the request: on a channel
whose default language is prefixed, `?lang=` → the `lang` cookie → `Accept-Language` → the default
(a `307`); otherwise the unprefixed default. Nothing is read from the token, which cannot be opened.

### 9.3 Content and the one action

One region (`<main>`, the storefront's notice layout), in this order:

1. heading `communicationConsents.withdrawInvalid.heading`, the page's `h1`;
2. body — `communicationConsents.withdrawInvalid.body` signed out, `…bodySignedIn` signed in: the link
   no longer works, and preferences can be managed in the account; nothing else, no reason, no account
   or purpose named. The copy differs by the visitor's session, never by the failure class;
3. **one primary action**, a link styled as the storefront's primary button, ≥ 44 × 44 px:
   - signed out — `communicationConsents.withdrawInvalid.signIn`, href
     `localizePath('/login?next=' + encodeURIComponent(CONSENTS_RETURN_PATH))`;
   - signed in — `communicationConsents.withdrawInvalid.manage`, href
     `localizePath(CONSENTS_RETURN_PATH)`, no sign-in hop and no automatic forward (owner ruling
     WL-1b);
   - signed in, on a store the account has no access to — none (`…bodyNoAccess`);
4. a secondary text link, signed out only: `communicationConsents.withdrawInvalid.forgotPassword` →
   `/password-reset/request`.

`CONSENTS_RETURN_PATH = '/account/communication-consents#consents'`, for a link, and
`CONSENTS_SIGN_IN_PATH = '/account/communication-consents?at=consents'`, for the way back from sign-in, are
module constants in `storefront/lib/consent/withdraw-landing.ts`, exported with a pure `landingAction(signedIn: boolean)`
that answers `{ labelKey, href }` given the URL language state — the testable unit (ux-laws §5:
logic in pure exported functions).

### 9.4 The return address is never an open redirect

- The page builds the return address from the constant; it reads no `next`, `returnTo` or any other
  parameter.
- The sign-in page validates `next` with `sanitiseNext` (`storefront/lib/auth/next-path.ts`) on render
  and again in its server action; the second-step and forced set-up pages carry the sanitised value
  forward and validate it again; a refused value falls back to `/account`.
- The way back names the focus target in the query, `?at=consents`, not in a fragment: Next.js drops the
  fragment of a redirect a server action answers. `sanitiseNext` keeps the query as written. Without
  JavaScript no focus is moved; the list's heading is the first heading of the page's content.
- After sign-in, `localeRedirect(next)` adds the language prefix the visitor signed in under.

### 9.5 Messages — `storefront/lib/i18n/messages/communication-consents.ts`

| Key | en-US | pl-PL |
| --- | --- | --- |
| `communicationConsents.withdrawInvalid.title` | This link no longer works | Ten link już nie działa |
| `communicationConsents.withdrawInvalid.heading` | This link no longer works | Ten link już nie działa |
| `communicationConsents.withdrawInvalid.body` | The link you followed to stop these e-mails no longer works. You can still choose which e-mails you receive: sign in and your e-mail consents open straight away. | Link, który miał wyłączyć te wiadomości, już nie działa. Nadal możesz wybrać, jakie e-maile otrzymujesz: zaloguj się, a od razu otworzą się Twoje zgody na e-maile. |
| `communicationConsents.withdrawInvalid.bodySignedIn` | The link you followed to stop these e-mails no longer works. You can still choose which e-mails you receive in your e-mail consents. | Link, który miał wyłączyć te wiadomości, już nie działa. Nadal możesz wybrać, jakie e-maile otrzymujesz, w swoich zgodach na e-maile. |
| `communicationConsents.withdrawInvalid.bodyNoAccess` | The link you followed to stop these e-mails no longer works. Your account has no access to this store, so please contact the store to withdraw your consent. | Link, który miał wyłączyć te wiadomości, już nie działa. Twoje konto nie ma dostępu do tego sklepu, dlatego skontaktuj się ze sklepem, aby wycofać zgodę. |
| `communicationConsents.withdrawInvalid.signIn` | Sign in to manage e-mail consents | Zaloguj się, aby zarządzać zgodami na e-maile |
| `communicationConsents.withdrawInvalid.manage` | Manage e-mail consents | Zarządzaj zgodami na e-maile |
| `communicationConsents.withdrawInvalid.forgotPassword` | Forgot your password? | Nie pamiętasz hasła? |
| `communicationConsents.withdraw.expiredHeading` | Please open the link again | Otwórz link jeszcze raz |
| `communicationConsents.withdraw.expiredBody` | Pressing the button did not withdraw your consent, because this page was open for too long or your browser blocks cookies. Open the link in your e-mail again and press the button. If you see this message again, allow cookies for this store first. | Naciśnięcie przycisku nie wycofało zgody, bo ta strona była otwarta zbyt długo albo przeglądarka blokuje pliki cookie. Otwórz link z e-maila jeszcze raz i naciśnij przycisk. Jeśli znów zobaczysz ten komunikat, najpierw zezwól na pliki cookie tego sklepu. |
| `communicationConsents.withdraw.unavailable` | We couldn't withdraw your consent just now. Nothing has changed — please try again. | Nie udało się teraz wycofać zgody. Nic się nie zmieniło — spróbuj ponownie. |

The confirmation keys of §7 are unchanged and serve the idempotent case too. The *E-mail consents*
list's heading key is §7's (`communicationConsents.list.heading`); the review-request consent's own
label stays `product_reviews`'.

### 9.6 UX (`.claude/skills/ux-laws/SKILL.md`)

- **The error state carries its fix** (§6 item 3; §3 *Peak-End Rule*: "error copy is specific,
  constructive and never blames the user"): the page says what happened in plain words and puts the
  way out — the one action — directly under it. No error code, no "invalid token", no stack of options.
- **One primary action** (§7 item 1, Von Restorff; Hick): sign in / manage is the only button; the
  password-reset link is visually subordinate text.
- **Tesler's Law**: the system absorbs the complexity — the language comes from the link, the return
  address is built for the customer, and they arrive focused on the list rather than at the account
  home to find it themselves.
- **Accessibility floor** (§4): the `h1` is the page's first heading; the action is keyboard reachable
  with the visible focus ring; on the list page, focus lands on the heading (`tabIndex={-1}`, no focus
  ring flash for a programmatic focus), so a screen-reader user hears where they are. The *unavailable*
  message on the withdrawal page is in a `role="status"` live region mounted empty before it has text.
- **Required states** (§6): this page *is* the error state of the withdrawal flow; the withdrawal page
  keeps its loading (`aria-busy`, disabled button while the action runs), unavailable (retry) and
  success states.

### 9.7 What it never does

It never names the class, the account, the purpose or the e-mail address; never echoes a token or a
query value; never answers differently per class (status, headers, body); never withdraws or writes
anything; never depends on a module's presence; never grants — granting again stays in each purpose
module's own surface (for review requests, the toggle on `/account/reviews`; owner ruling WL-1b).
