---
title: API keys
description: Bearer-token integration credentials
---

# API keys (`api_keys`)

Scoped bearer-token credentials for machine-to-machine integrations. The
plaintext token is shown once at creation; only its SHA-256 hash is stored.
A key may additionally carry a **distributor binding**
(Organization + Sales Channel + service Customer Account) and an optional
expiry, turning it into a partner credential for the `/api/v1/external/*`
namespace, which the *Partner API access* integration guide documents in full.

## Public surface

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/api-keys` | admin | List keys + last-used timestamps, binding, expiry |
| `POST /api/v1/admin/api-keys` | admin | Create; returns the raw bearer **once** |
| `DELETE /api/v1/admin/api-keys/:id` | admin | Revoke |

External calls authenticate by sending `Authorization: Bearer sk_live_…`.
`requireApiKey(scope)` and `requireBoundApiKey(scope)` are Fastify
pre-handlers that the `api_keys` module provides as ports (so a route of another
module answers `503 MODULE_DISABLED` while this module is off); route surfaces
gate themselves with them (`requireApiKey('catalog:write')`,
`requireBoundApiKey('orders:write')`, etc.).

## Scope enum

Creation validates scopes against the typed catalog in
`packages/contracts/src/api-keys.ts` (`apiKeyScopeSchema`):

| Scope | Meaning |
| --- | --- |
| `catalog:read` | PIM reads (unbound) and the external catalog surface (bound) |
| `catalog:write` | PIM by-SKU upsert — **unbound keys only** |
| `orders:read` | External order reads — **bound keys only** |
| `orders:write` | External order intake — **bound keys only** |
| `inventory:write` | Full stock synchronisation pushed by an ERP (`/api/v1/external/inventory/stock-syncs`) — **unbound keys only** |
| `platform.api_description.read` | The API description — `GET /api/v1/_openapi.json` and `GET /api/v1/_docs` |

Enforcement stays membership-based, so legacy free-text scopes on existing
keys remain readable and enforceable — only creation is validated.

A key acts with the scopes it is issued, so an administrator may issue a key
only with scopes their own role holds; a holder of the wildcard `*` may issue
any. `integrations:manage` opens the screen and does not by itself grant
`catalog:write`, `inventory:write` or `orders:*`. A scope the issuer lacks is refused with
`403 API_KEY_SCOPE_NOT_HELD`, naming the missing scopes in `details.scopes`.

## Binding model

The binding is all-or-none and **immutable post-create** (token-shown-once
lifecycle; rebinding means revoking and issuing a new key). Creation rules,
validated server-side and mirrored inline in the admin form:

| Rule | Detail |
| --- | --- |
| B1 | Any `orders:*` scope ⇒ binding required |
| B2 | Binding present ⇒ `catalog:write` and `inventory:write` forbidden (PIM writes and stock synchronisation stay unbound-only) |
| B3 | The service Customer Account must be active and belong to the bound Organization |
| B4 | Organization and Sales Channel must exist (the channel need not be active at creation — the key simply fails closed while it is inactive) |
| B5 | `expiresAt`, when present, must be a future instant |

A breach of any rule is answered `422 VALIDATION_FAILED`, with every issue
listed in `details` as `{ path, issue }`. B3 has three branches: an account
that does not exist and an account of another organization are validation,
each with its own issue. An account of the bound organization that is
blocked, deleted or anonymized is refused by its own state, and when it is
the **only** problem the answer is
`422 API_KEY_SERVICE_ACCOUNT_INACTIVE` instead, with `details.field:
"binding.customerAccountId"`, `customerAccountId`, `organizationId` and a
refusal token in `details.code`: `blocked` (unblock the account or choose
another one) or `removed` (deleted or anonymized; choose another account).
The operator reads the sentence in their own language. Beside any other
issue, the inactive account stays one entry of the `VALIDATION_FAILED` list.
Until issue #644 all three B3 branches shared one English issue.

At request time a bound key derives a single-org tenant context and a pinned
sales channel (an explicit `X-Sales-Channel` header naming a different channel
is refused with `403 API_KEY_CHANNEL_MISMATCH`). An unbound key keeps the
legacy system context and header/host/default channel resolution.

## Expiry

`expiresAt` is optional and applies to both key modes. Once the instant
passes, `authenticate` refuses the key with `401 UNAUTHORIZED` — the same
refusal as a revoked key.

## When the bound account is withdrawn {#when-the-bound-account-is-withdrawn}

A bound key acts as its service account, so it works only while that account
is active and belongs to the key's organization. `authenticate` reads the
account on every request, and while it is blocked, deleted or anonymized, or
belongs to another organization, the key is refused with `401 UNAUTHORIZED` —
byte for byte the refusal a revoked key gets, so the answer does not say why.
An Organization merge moves the accounts first and the keys after them, so a
key is refused between those two steps and works again once its keys follow.

This request-time check is what refuses the key; the revocation below is extra
protection on top of it, which also covers a withdrawal made while this module
was switched off.

Withdrawing the account also revokes its keys. On
`customer_account.blocked.v1`, `customer_account.deleted.v1` (a deletion, or
the member's removal from its organization) and
`customer_account.anonymized.v1`, every active key bound to the account is
revoked, each recorded in its history as `api_key.revoke` with `revokedBecause`
`service_account_blocked` or `service_account_removed`. Unblocking or
restoring the account does not bring a key back: issue a new one.

While this module is switched off it revokes nothing, as if it were not
installed. The request-time check still holds once it is back: a key whose
account is withdrawn at that moment is refused.

## Entities

`ApiKey` (name, keyHash, lastFour, scopes, status, lastUsedAt, and the
nullable binding/expiry columns `organizationId`, `salesChannelId`,
`customerAccountId`, `expiresAt`).

## Out-of-scope / gate behaviour

- Wrong scope ⇒ `403 API_KEY_OUT_OF_SCOPE` + audit row `api_key.out_of_scope`.
- Unbound key on a bound-only endpoint ⇒ `403 API_KEY_NOT_BOUND` + audit row
  `api_key.not_bound`.
- Channel mismatch ⇒ `403 API_KEY_CHANNEL_MISMATCH` + audit row
  `api_key.channel_mismatch`.

## Restricted product visibility {#restricted-product-visibility}

With the `product_visibility_rules` module on, an administrator whose role has limited product
visibility cannot create a key: a key acts with the system scope, which the order and quote line
checks do not narrow. `POST /api/v1/admin/api-keys` answers `403 FORBIDDEN` with
`details: { reason: "product_visibility_restricted", code: "product_visibility_restricted_api_key_create" }`,
after the route's permission check and before the scopes and the binding are looked at, and writes
nothing. The screen shows *New API key* disabled with a short reason beside it. Listing and
revoking keys are unchanged, and keys the administrator created earlier keep working. With the
module absent or off nobody is refused. The *Product visibility rules* page describes the rule.

## Extension points

- **New scopes** — extend `apiKeyScopeSchema` in `@endora-commerce/contracts` and gate the
  new surface at its call site; the service is scope-name-agnostic at
  enforcement time.
- **Per-key rate limit** — `api-key-service.authenticate` returns the key
  id; layer a per-key counter in the pre-handler or a downstream middleware.

## When organizations are merged {#when-organizations-are-merged}

API keys bound to the duplicate are bound to the organization that stays and keep working. The
merge preview lists them, so you can review them before you start. See *Merging duplicate
organizations* in the Organizations documentation.
