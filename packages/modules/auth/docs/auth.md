---
title: Authentication
description: Customer and admin sessions, session last-seen tracking and the admin and customer route guards
---

# Authentication (`auth`)

Shared session primitives and route guards consumed by both
`customer_accounts` and `admin_users`. One of the two singular module
folders permitted by the naming conventions (alongside `example`).

## What it owns

- **Sessions** — `session-service.ts` persists session rows in Postgres
  with a Redis cache layer for hot reads; cookies signed via
  `@fastify/cookie`.
- **Password hashing** — not this module's: `hashPassword` / `verifyPassword` are the
  platform's (`@endora-commerce/platform/kernel`, `packages/platform/src/kernel/crypto/password-hasher.ts`),
  argon2id with OWASP parameters (19 MiB, two passes). See the **Hardware & system
  requirements** section of `README.md` at the repository root.
- **TOTP** — not this module's either: the `mfa` module's `totp.ts` wraps `otpauth`, and
  its recovery codes are rows in `mfa_enrolments`.
- **Fastify plugin** — `plugin.ts` parses the session cookie and attaches
  `request.actor = { kind, id, ... }` plus `request.adminActor`.
- **Route guards** — `requireAdmin(permission?)`, `requireAdminAny(codes)` and
  `requireCustomer`, provided as ports from this module's composition (`src/backend/index.ts`) and resolved by every
  module that gates a route. They were Fastify decorators on the plugin once;
  they were turned into ports so production and the test harness run the same
  implementation instead of one each. The two admin guards also refuse, with 401, a session whose
  administrator account is no longer active (deactivated, deleted or gone), so a session row that
  outlived its account does not keep answering; an active account that lacks the permission is
  answered 403. `SessionService.destroyAllForAdmin(adminUserId, { exceptSessionId? })` revokes an
  administrator's sessions and the impersonations they started, optionally sparing one.

## Session lifetime

How long a session lives is decided on the server, by kind:

| Kind | Ends after | Idle window |
| --- | --- | --- |
| Administrator | 12 hours from sign-in | the `admin.idle_logout_minutes` setting |
| Impersonation | 1 hour from its start | the `admin.idle_logout_minutes` setting |
| Customer | 30 days | none |

- **Held on every read.** `SessionService.loadSession` checks an administrator
  or impersonation session against both limits each time it resolves one. The
  limit from sign-in is also counted from `created_at`, so a session minted
  with a longer expiry is held to it too.
- **The idle window** is measured from `last_seen_at`, which reading the
  session refreshes. The setting is read on each check, so a changed value
  applies to the next request. When it has no positive value, or cannot be
  read, the window is 60 minutes — the setting's default, and what the Admin
  UI's own idle timer applies in the same case. Because `last_seen_at` is
  written at most once a minute, a session is ended no sooner than the window
  after its latest request, and no later than a minute after that.
- **An ended session is removed**, its row and its cache entry, and is
  answered exactly as a session that does not exist: `loadSession` returns
  `null`, and a guarded route answers 401.
- **The Admin UI keeps the server informed.** It signs an idle administrator
  out on the same window, counting mouse and keyboard activity; while the
  administrator is active it reads `GET /api/v1/admin/me` at most every five
  minutes (half the window when that is shorter), so the server does not end
  a session that is in use but making no requests of its own.

## Signing out

Sign-out (`POST /api/v1/auth/admin/logout`, `POST /api/v1/auth/customer/logout`)
resolves the cookie with `loadSession` first and ends only the session its
token proves. A cookie whose token does not match — or that names a session
that has ended — ends nothing; the route answers 204 and clears the cookie, as
it does for a request with no cookie.

## Last seen

Every session row carries `last_seen_at`: when a request last arrived with
that session's cookie. It is stamped for **customer** sessions and, since the
CRM's event reminders needed it, for **administrator** sessions too — until
then an administrator's row held the sign-in time and nothing after.

- **Throttled.** `SessionService.touchLastSeen` writes at most once a minute
  per session: every authenticated request costs one Redis `SET NX EX 60`, and
  only the first in each minute updates the row and the cached copy of the
  session. For a customer the request hook calls it without waiting; for an
  administrator or an impersonation `loadSession` calls it, because the idle
  window is measured from it. Neither delays a request by more than that
  write, and neither fails one.
- **Read through a port**, `AuthSessionReadPort` (container name
  `authSessionReadPort`): `lastSeenByCustomerAccount(ids, since)` and
  `lastSeenByAdminUser(ids, since)` each answer the newest `lastSeenAt` per
  person among sessions seen at or after `since`. A person with no such
  session is absent from the answer.
- **An impersonation is the customer's presence.** A session in which an
  administrator acts as a customer counts for that customer and not for the
  administrator.
- **What it measures.** An open Admin UI asks for notifications every 30
  seconds, so "seen in the last few minutes" means *has the Admin UI open in a
  browser*. It does not say that anybody is looking at it.

## No HTTP routes of its own

`auth` is a primitive module. The customer sign-in and sign-out endpoints are served by
`organizations` (over `customer_accounts`' services), the administrator's by `admin_users`,
and the second step of a two-step sign-in by `mfa`.

## Extension points

- **Session storage** — `session-service` is constructed with
  `(emFactory, redis, { idleTimeoutMinutes?, now? })`; alternative caches plug in
  here.
- **Custom actor kinds** — extend the `request.actor` discriminated union
  and update the `requireX` pre-handlers; existing callers keep working
  because the routes only use the `requireX` factory they already
  consume.
