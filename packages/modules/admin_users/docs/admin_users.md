---
title: Admin users
description: Platform Administrator accounts + impersonation
---

# Admin users (`admin_users`)

Platform Administrator accounts (separate from Customer Accounts), plus
the impersonation flow.

## Public surface

User + role CRUD is gated by the `admin_users:manage` permission. The list of
administrators also answers `admin_users:read`, which lets its holder list them — for the
administrator picker, such as the audit log's administrator filter — and nothing else.

| Verb + Path | Purpose |
| --- | --- |
| `POST /api/v1/auth/admin/login` | Admin login (two-step verification challenge if Role requires it). Repeated wrong passwords are throttled: 429 `ADMIN_AUTHENTICATION_THROTTLED` with `Retry-After` — see below |
| `POST /api/v1/auth/admin/logout` | Destroy admin session |
| `GET /api/v1/admin/me` | The signed-in administrator, with their role, permissions and Admin UI preferences; any admin session, no permission code |
| `PATCH /api/v1/admin/me` | The signed-in administrator edits their own first and last name and changes their own password; no permission code is needed. A new `password` must come with `currentPassword`: without it the request is refused with 400 `VALIDATION_FAILED`, with a wrong one with 403 `CURRENT_PASSWORD_INVALID`, with a new password equal to the current one with 400 `NEW_PASSWORD_UNCHANGED`, and a refused request changes nothing — not the name either. An accepted password change signs out every other session of the account (see *Sessions and password changes*). Repeated wrong current passwords are throttled like wrong passwords at sign-in (429 `ADMIN_AUTHENTICATION_THROTTLED`) |
| `GET /api/v1/admin/admin-users` | List admin users (deleted rows filtered); `admin_users:read` or `admin_users:manage` |
| `POST /api/v1/admin/admin-users` | Create admin user. `adminRoleId` is required: an account with no role is refused with 400 `ADMIN_USER_ROLE_REQUIRED`. Rejects dup email with `EMAIL_ALREADY_REGISTERED` |
| `PATCH /api/v1/admin/admin-users/:id` | Update name / role assignment / status; it sets no password — a `password` field is refused with 400 `VALIDATION_FAILED`. A role can be changed for another, never cleared: `adminRoleId: null` is refused with 400 `ADMIN_USER_ROLE_REQUIRED`. Setting `status: 'inactive'` signs the account out of every session |
| `POST /api/v1/admin/admin-users/:id/password` | Set another administrator's password; signs the account out of every session (see *Sessions and password changes*) |
| `DELETE /api/v1/admin/admin-users/:id` | Soft delete (sets `deletedAt` + `status='inactive'`) and signs the account out of every session |
| `GET /api/v1/admin/admin-roles` | List roles with their permission arrays |
| `PUT /api/v1/admin/admin-roles/:code` | Upsert role by code; unknown permissions return 400 `VALIDATION_FAILED`. Turning `requiresTwoFactor` on is refused with 409 `MFA_REQUIRED_FOR_ROLE_TWO_FACTOR` while MFA is off or has no encryption key; the answer carries `signedOutAdministrators` (see *Roles that require two-step verification*) |
| `GET /api/v1/admin/admin-roles/:code/two-factor-impact` | How many holders of the role have no second factor and would be signed out by turning its requirement on (`unprotectedAdministrators`; `null` while MFA is off) |
| `DELETE /api/v1/admin/admin-roles/:id` | Delete; refuses with 403 `ADMIN_ROLE_GRANT_EXCEEDED` a role holding a permission the actor lacks, and with 409 `ADMIN_ROLE_IN_USE` if any user is still assigned — **including a soft-deleted one**, whose assignment comes back when the account is restored. The refusal names which population holds the role (`details.code` is `assigned` or `assigned_to_deleted`) and how many there are |
| `GET /api/v1/admin/permissions` | Canonical permission catalogue (module / code / label) used by the matrix UI |
| `GET /api/v1/admin/me/preferences` | The signed-in administrator's own Admin UI preferences; no permission code is needed (see *Admin UI preferences*) |
| `PATCH /api/v1/admin/me/preferences` | Change one or more of them; an invalid body is refused with 400 `VALIDATION_FAILED` and nothing is written |
| `POST /api/v1/admin/me/preferences/legacy-import` | The one-time carry-over of the browser's page sizes; never overwrites a stored value |
| `POST /api/v1/admin/organizations/:id/impersonate` | Begin impersonation (`customers:impersonate`); writes `impersonation.start` audit row before issuing the cookie, and answers `storefrontHandoff` — the link that opens the session on the storefront (see *Impersonation model*) |
| `POST /api/v1/admin/impersonation/end` | End the support session. With `admin_shadow_session` (the Admin UI, on the API host) the original admin session is restored (`restored: true`); with the support session's cookie alone (the storefront) the session ends and nothing is restored (`restored: false`) |
| `POST /api/v1/auth/impersonation/exchange` | The storefront's server-to-server redemption of a `storefrontHandoff` code; no session needed. Answers the support session's cookie, or `400 IMPERSONATION_HANDOFF_INVALID` |

## What `admin_users:manage` reaches

`admin_users:manage` opens the Users and Roles screens; it does not make its
holder a full-access administrator. Every write there is held to the acting
administrator's own permissions, unless their role holds the wildcard `*`:

- A role is written only with permissions the actor holds, and a role that
  already holds a permission the actor lacks is not changed or deleted: 403
  `ADMIN_ROLE_GRANT_EXCEEDED`, with the missing codes in `details.permissions`.
- A role the platform or a module seeds (`platform_admin`, `blog_manager`,
  `content_manager`) is changed — renamed, given other permissions or another
  two-step verification flag — only by a holder of `*`: 409 `ADMIN_ROLE_PROTECTED` with
  `details.code: 'modify'`.
- A role is assigned to an account, when it is created or edited, only if the
  actor holds every permission the role grants: 403 `ADMIN_ROLE_GRANT_EXCEEDED`.
- An account whose role holds a permission the actor lacks is not edited, given
  a new password, deactivated or deleted by them: 403
  `ADMIN_USER_OUTRANKS_ACTOR`.

Writes made with no acting administrator — a module seeding its roles at boot,
`admin_users create` — are not held to these rules.

## Every administrator holds a role

An administrator's permissions and the organizations they reach are both read
off the role the account holds, so an account always has exactly one. The admin
surface refuses to create an account without a role or to clear the role of an
existing one, and `admin_users create` assigns `platform_admin` unless `--role`
names another role.

An account that has no role anyway — one created before this rule — is refused
rather than interpreted: a permission-gated route answers 403
`ADMIN_ROLE_REQUIRED`, and so does the first read of organization data. It is
never treated as reaching every organization. Such an account can still sign
in, see who it is (`GET /api/v1/admin/me` answers `role: null`) and sign out.

At boot the module logs a warning naming how many accounts hold no role. Give
each one a role on the Users screen, or — when no administrator can sign in to
do that — from the command line:

```bash
pnpm run admin:create -- --email=<their e-mail> --password-stdin \
  --first-name=<first name> --last-name=<last name> [--role=<code>]
```

The command updates the existing account, sets the password it is given and
assigns `platform_admin` unless `--role` names another role. Accounts are not
given a role automatically on upgrade: that would grant access nobody chose.

## Roles that require two-step verification

A role's **Requires two-step verification on assigned users** checkbox
(`requiresTwoFactor`) makes every holder of the role sign in with a second
factor, as the setting `mfa.admin.totp_enforced` does for every administrator.
The two add up: an administrator must use a second factor when either applies.

At sign-in — with a password, or with Google or Microsoft — a holder who has
set up two-step verification is asked for a code. A holder who has not is
taken to set it up, and gets a session only once setup is finished. The
holder's own two-step verification screen reports the requirement
(`totpEnforcedForScope`).

**Who is signed out.** An administrator session lasts up to twelve hours, so
the requirement does not wait for the next sign-in:

- when a role starts requiring two-step verification, every holder who has
  not set it up is signed out at once;
- when an administrator who has not set it up is given such a role, they are
  signed out at once.

Holders who already use two-step verification stay signed in. The
administrator who makes the change keeps the session they made it from and is
asked to set two-step verification up at their next sign-in. The Roles screen
says how many holders will be signed out before it saves, and how many were
signed out after. A refused save signs nobody out. Each sign-out is recorded in
the audit log as `mfa.admin_sessions_ended_for_requirement`, with the role and
the number of administrators.

Switching `mfa.admin.totp_enforced` on in **Settings** does the same for every
administrator: each one who has not set up two-step verification is signed out
at once, except for the session the change was made from. The Settings screen
asks first, with the number of administrators who will be signed out. The audit
row names the setting instead of a role (`objectType: 'setting'`,
`trigger: 'setting_enabled'`).

**When the requirement cannot be turned on.** The checkbox is enforced by the
MFA module, so:

- while MFA is switched off, the checkbox is disabled and a role cannot start
  requiring two-step verification (409 `MFA_REQUIRED_FOR_ROLE_TWO_FACTOR`,
  `details.reason: 'mfa_off'`). A role that already requires it keeps the
  flag, which applies again when MFA is switched back on. Turning the flag off
  is always allowed;
- MFA cannot be switched off while any role requires two-step verification:
  the module screen refuses with 409 `MFA_DEACTIVATION_BLOCKED` and names the
  roles (`details.roleCodes`). Untick the checkbox on those roles first;
- without `MFA_SECRET_ENCRYPTION_KEY` no second factor can be set up or
  checked, so a role cannot start requiring one either (`details.reason:
  'encryption_key_missing'`). A role that already requires it is **not
  applied**: its holders sign in with their password alone, and nobody is
  signed out for being given the role. The Roles screen shows *Not in force: no
  encryption key* under the checkbox (the role read carries
  `twoFactorNotice.code: 'encryption_key_missing'`), and the instance logs an
  error at every start naming the roles and how many of their holders have no
  second factor. Set the key and restart to apply the requirement again, or
  untick the checkbox on those roles.

When a deployment removes the MFA module altogether, sign-in asks for no second
factor, whatever the roles say.

## Sessions and password changes

A session is a credential, so it is withdrawn when the thing it stood for is:

| Write | Sessions revoked |
| --- | --- |
| An administrator changes their own password (`PATCH /api/v1/admin/me`) | Every session of the account **except the one the request was made from** |
| A peer resets the password (`POST /api/v1/admin/admin-users/:id/password`) | Every session of the account |
| The account is deactivated (`status: 'inactive'`) or deleted | Every session of the account |
| `admin_users create` (`admin:create`) is run again for an account that already exists | Every session of the account. The write is audited as `admin_user.change_password` with `via: 'cli'` and no acting administrator |
| The administrator disables their own two-step verification (`POST /api/v1/admin/account/mfa/disable`) | Every session of the account **except the one the request was made from** |
| A role the account holds starts requiring two-step verification, or the account is given such a role, and the account has not set it up | Every session of the account, **except the one the change was made from when the account made it** (see *Roles that require two-step verification*) |

"Every session" means the sign-ins on other browsers and devices and the impersonation sessions
the administrator started. The same writes withdraw every sign-in the account had begun and not
finished — a pending second-factor challenge or two-step verification setup ticket — so a login started with
the old password cannot be completed afterwards. The new state is written first and the sessions
are revoked after it, so nothing can be obtained with the old password once revocation has run. After a self-service change the administrator stays signed in where
they made it — no new cookie is issued and the profile screen stays open — and has to sign in
again everywhere else, with the new password. A refused change (a wrong or missing
`currentPassword`) revokes nothing, and neither does a request that changes only the name.

Revocation is not the only line. The admin guard also refuses a session whose account is no
longer active — deactivated, deleted or gone — with 401, on every route it gates, whether or not
anything revoked that session. An active account that lacks a permission is still answered 403.

A refused password change is not written to the audit log, as a failed sign-in is not.

API keys are not sessions and are not affected, and neither is the account's second factor.
`admin_users create` run again for an existing account replaces its password but does not revoke
its sessions.

Both password writes are recorded in the audit log as `admin_user.change_password`. The entry's
`via` field tells them apart — `self_service` or `peer_reset` — as does its actor, and it never
carries the password or its hash. A self-service request that also changes the name records an
`admin_user.update` entry beside it.

Creating an account, editing it, setting its password and deleting it each run as a Command, so
the audit entry is committed in the same transaction as the write and names whoever was in scope:
the operator, the administrator editing their own account, or no administrator for
`admin_users create`. A self-service request that changes the name and the password commits both
entries together. An entry an administrator caused also records the request's IP address and user
agent; the command-line restore records neither, as it runs outside any request.

## Repeated wrong passwords and codes are throttled

A password or a second-factor code for an administrator account can be tried
only a few times in a row. After that the attempt is answered **429
`ADMIN_AUTHENTICATION_THROTTLED`**, with a `Retry-After` header and the same
number of seconds in `error.details.retryAfterSeconds`, until a delay has
passed.

| Who is trying | Wrong attempts before a delay | Counted for |
| --- | --- | --- |
| One address on one account | 5 | 30 minutes from the first wrong attempt |
| One account, from all addresses that are not a known device | 20 | 30 minutes from the first wrong attempt |
| One known device on its account | 5 | 30 minutes from the first wrong attempt |

The first delay is one minute. Each further wrong attempt, made after a delay
has ended, starts one twice as long — two, four, eight minutes — up to fifteen
minutes at most. A successful attempt clears the count at once; otherwise it is
forgotten 30 minutes after the first wrong attempt. Nothing is locked
permanently.

An address is the client's IPv4 address, or its /64 network for IPv6 — every
host of one IPv6 /64 shares one budget. An IPv4 address written in IPv6 form
(`::ffff:203.0.113.9`) counts as the IPv4 address.

What this means in practice:

- **A correct password or code is refused too while a delay is running.** It is
  not checked at all, so the answer is the same whether it was right or wrong.
  Wait for the time in `Retry-After` and try again.
- **An e-mail address that belongs to no administrator is throttled the same
  way**, so the answer does not reveal which addresses have accounts.
- **Passwords and second-factor codes are counted separately.** A password is
  counted wherever it is asked for — at sign-in, as the current password when
  an administrator changes their own, and when it confirms switching two-step
  verification off — and so is a code: at the second sign-in step,
  when it confirms switching two-step verification off, and when recovery
  codes are regenerated.
- **At most five attempts from one address are checked at the same time** (20
  for one account). An attempt beyond that is answered 429 with
  `Retry-After: 1` and is not checked; sent again a second later it is. This is
  what stops a burst of parallel guesses, and it applies to correct credentials
  too: of twelve correct sign-ins sent at the same instant from one address, at
  least five succeed and the rest are told to retry in a second. Nothing is
  counted against the account for them.
- **How many guesses remain possible:** from one address, 9 in 30 minutes; for
  one account from any number of addresses, 24 in 30 minutes — about 1150 a
  day.

### Known devices

A completed sign-in — the password and, where the account has one, the second
factor — leaves a cookie on the device, `b2b_admin_device`. It is signed with
the server's cookie secret (`SESSION_COOKIE_SECRET`), `httpOnly`, and kept for
90 days from the last sign-in. It is not a session and gives no access: a
device that has it still has to present the password and the code.

Its one effect is on the throttle. An attempt from a known device is counted
against that device's own budget of five, and is neither counted in nor refused
by the budget of twenty that the account has for everybody else. So:

- **Wrong passwords sent by somebody else cannot keep an administrator out of
  a device they have signed in on before.** The account-wide count is the only
  one a stranger can fill, and a known device is not held to it.
- **A known device can still be throttled by its own wrong attempts**, five and
  then the delays above, wherever it connects from.
- **A device the account has never been signed in on is not protected.**
  Somebody who knows the administrator's e-mail address can delay sign-in there
  by sending 20 wrong passwords from four or more addresses, and keep it
  delayed with about 50 requests an hour. Use a device that has signed in
  before, or have somebody with server access run the unlock command below.
  (This is "the unprotected case" the points further down refer to.)
- **The exemption is tied to the password, and to nothing else.** The cookie
  stops being honoured when the account's password changes — by the
  administrator themselves, by a peer reset or by `admin_users create` — and
  every device then has to complete a sign-in
  again to become known. It is not honoured while the account is deactivated or
  deleted, but **reactivating the account with the same password revives the
  cookies its devices already hold**. Resetting two-step verification,
  enrolling in it or switching it off does not revoke them. To make every
  device of an account unknown, change its password.
- **Only a sign-in that verified a password or a second factor sets the
  cookie.** An account that signs in only through Google or Microsoft, with no
  second factor enrolled, never receives one, so its devices are never known
  and are always held to the account-wide count. A Google or Microsoft sign-in
  that went on to the two-step verification code sets it when the code is
  accepted, as a password sign-in does.
- **The protection covers returning devices only.** Where every administrator
  signs in from a device the account has never been used on — a public demo
  with shared credentials is the usual case — nobody holds the cookie, and
  somebody sending wrong passwords delays all of them: it is the unprotected
  case above, for everyone.
- Clearing the browser's cookies, or rotating `SESSION_COOKIE_SECRET`, makes
  the device unknown again. Nothing breaks; the next completed sign-in sets a
  new cookie.

### Unlocking an account from the command line

`admin_users unlock` forgets every count for one account — passwords and
second-factor codes, all addresses and devices — so that the next attempt from
anywhere is admitted. It needs a shell on the instance and runs against the
Redis its environment names. Its first line of output says which one — host,
port and database index — so that "nothing was throttled" from a Redis the
instance does not use cannot be mistaken for an account that was not throttled.

| Where | Command |
| --- | --- |
| An instance, on your machine (from its root) | `pnpm run cli admin_users unlock --email=<their e-mail>` |
| A production image | `node dist/cli.js admin_users unlock --email=<their e-mail>`, run in the backend container |
| A checkout of the Endora Commerce repository | `pnpm --filter backend run cli -- admin_users unlock --email=<their e-mail>` |

Sign in straight after running it: the device is then a known one. While wrong
passwords keep arriving, the account is delayed again after 20 more of them.
The command does not change the password, end a session or touch the second
factor. It writes one audit row, `admin_user.authentication_throttle_cleared`,
with no acting administrator: the command is run from a shell, not by somebody
signed in.

### Behind a reverse proxy

Set `TRUSTED_PROXY_HOPS` or `TRUSTED_PROXY_ADDRESSES`. Without it every request
appears to come from the proxy, so all clients share one address: five wrong
passwords from anyone then delay every device that is not a known one, for
every account they were tried on.

### Demo instances that publish an administrator password

The account-wide limit — 20 wrong passwords for one account from all addresses
that are not a known device — assumes that the password is a secret. A public
demo that prints an administrator's e-mail address and password on its sign-in
page breaks that assumption: every visitor is a first-time device, so anybody
can keep all of them out with twenty wrong passwords and a few more each half
hour.

For such an instance, and only for such an instance, set

```bash
ADMIN_AUTH_ACCOUNT_WIDE_LIMIT=off
```

in the backend's environment and restart it. What changes and what does not:

- **Off:** the account-wide count of wrong **passwords**. A first-time device
  is then refused only for its own address's wrong attempts.
- **Still on:** the limit of five per address on one account, the limit of five
  per known device, both limits on second-factor codes — the account-wide one
  included — and the delays themselves.
- A request that reaches the backend with no client address at all is still
  counted for the account, so that no attempt goes uncounted.

**Do not set it on an instance whose administrator passwords are not public.**
There the account-wide limit is what bounds guessing spread over many
addresses: without it, a party with a thousand addresses gets five guesses from
each of them every half hour.

It is an environment variable and not a Setting on purpose — a Setting would be
a switch in the Admin UI that the limit protects. Only the exact value `off`
switches the limit off — lower case, with nothing around it; any other value,
`OFF` included, leaves it on and logs a warning. While it is off the backend
logs this warning on every start:

```text
account-wide administrator attempt limit is OFF — intended for demo instances with published credentials
```

### What an operator sees

Each time a delay starts for an existing account, one audit row is written with
the action `admin_user.authentication_throttled`: the account as the object, the
client address, and in `stateAfter` the `factor` (`password` or
`second_factor`), the `scope` (`address`, `account` or `device`) and
`retryAfterSeconds`. The attempts refused during the delay write nothing, and
neither does a delay for an address that belongs to no account — that one is a
warning in the server log only. The password or code that was tried is never
recorded.

The numbers on this page are fixed in the module and are not Settings.

### When Redis is unavailable

The counts are kept in Redis. When it does not answer within three seconds, the
attempt is refused with **503 `ADMIN_AUTHENTICATION_UNAVAILABLE`** and
`Retry-After: 5`, without being checked. Nobody can sign in until Redis is
back; sessions are stored there as well.

An attempt that was admitted but whose result could not be recorded — the
verification hung, the process stopped, or Redis went away between the two
steps — is counted as a wrong attempt 30 seconds later. So a Redis outage, or a
series of short ones, can leave a few attempts counted against an account that
nobody mistyped anything for. They are forgotten like any others: by the next
successful sign-in, or 30 minutes after the first.

### For module authors

Another module that verifies an administrator credential uses the same counters
through the `adminAuthenticationThrottlePort` port
(`AdminAuthenticationThrottlePort` in `@endora-commerce/contracts`), wrapping the
comparison in one `verify(attempt, check)` call. The attempt carries the client
address and the verified value of the known-device cookie.

## Author profile

Feature 171. Every administrator can keep a public **author profile** on their own profile
page — an **avatar** (an image from the library, the same in every language) and an
**about me** text per content language, up to 2000 characters each. The blog shows them
beside the posts that name the administrator as their author: the name, the avatar and the
text in the reader's language (else the channel's default language).

- `PATCH /api/v1/admin/me` and `PATCH /api/v1/admin/admin-users/:id` (the latter with
  `admin_users:manage`) take `avatarAssetId` (`null` clears it) and `bio`
  (`{ "<language>": "<text>" }`, `null` clears it). An avatar that names no live library
  asset is refused with `422 ADMIN_USER_AVATAR_NOT_FOUND`; while the asset library is
  switched off an avatar cannot be set (`MODULE_DISABLED`), and the rest of the profile
  still saves. The change is part of the `admin_user.update` audit entry.
- The library counts an avatar as a use of the image (*Administrator "…"*), so it cannot
  be deleted while an administrator shows it. A deleted administrator holds none.
- Nothing else about the administrator — e-mail, role, status — reaches the storefront.

## Admin UI preferences

Every administrator's layout of the Admin UI is kept on the server, with their account: the
entries they pinned to the sidebar, the sidebar groups they folded, whether the sidebar is
collapsed to icons (rail mode), how many rows each list shows, and whether the settings panel
beside the page builder is open. It follows them to any
browser and to the installed app, and nobody else sees it.

### For operators

- **Pin an entry** — point at a sidebar entry, or move to it with the keyboard: a pin button
  appears after it (with the keyboard it is the next Tab stop after the entry). Activate it and
  the entry is added at the end of a **Pinned** section at the top of the sidebar; it also stays
  where it was. On a phone or tablet the button is always shown.
- **Pin from the command palette** (⌘K / Ctrl+K) — a result that opens a sidebar entry has a
  pin button beside it, and **Alt+Enter** (⌥↵ on a Mac) pins or unpins the highlighted result.
  **Enter** still opens it. The palette stays open on the same search.
- **Unpin** — the same button, on the pinned row or on the entry's own row. In the collapsed
  (rail) sidebar the Pinned section is the first icon; its fly-out lists your pins, each with
  an unpin button.
- **Reorder** — drag a pinned row; or focus its handle, press Space, move it with the arrow
  keys and press Space again (Escape cancels); on a touch screen use its up and down buttons.
  Every pin, unpin and move is announced to screen readers.
- **Pins you cannot open are not shown.** If you lose the permission an entry needs, or its
  module is switched off, its pin disappears everywhere — and comes back in the same place
  when access returns. Nothing is deleted.
- **The settings panel in the page builder** — **Hide settings** and **Show settings** in the page,
  block, template, blog post and blog category editors are remembered for you: once for screens at
  least 1800 pixels wide, where the panel stands beside the canvas, and once for narrower ones,
  where it lies over it. Until you choose, the panel is open on the wide ones and hidden on the
  others. What another device changes applies the next time an editor opens. A new entry always
  opens with the panel showing. The choice each browser kept before is not carried over, because it
  was not tied to an administrator.
- **If a change cannot be saved** (for example while offline) it stays in effect on this
  screen and one notice says so below the top bar; it is saved again when the connection
  returns or the page comes back to the foreground. Close the notice with **Dismiss**.
- **After the upgrade that introduced this**, each list opens with the page size you had chosen
  in this browser — it is carried over once, unless you had already set one on the server — and
  the sidebar opens with every group unfolded and not collapsed, because the old browser
  values were not tied to an administrator. Fold and collapse it again once; it is remembered
  from then on, everywhere.

### For engineers

- **Storage.** Table `admin_user_preferences` (`AdminUserPreference`, a platform-global entity):
  one row per administrator and preference, the value as `jsonb`, removed with the
  administrator row and kept when the account is deactivated or soft-deleted.
- **The closed set** is `ADMIN_PREFERENCE_KEYS` in `@endora-commerce/contracts`:
  `sidebarPins` (destinations, at most 200, each a sidebar route), `sidebarCollapsedGroups`
  (group keys, at most 32; the Pinned section folds as `pinned`), `sidebarRailMode` (boolean),
  `listPageSizes` (list id → one of 5, 10, 20, 50, 100, 500; at most 128 lists), `listViewModes`
  (list id → `list` or `board`; at most 128 lists) and `pageBuilderSettingsPanel` (`wide` or
  `narrow` → `open` or `closed`). The bounds
  protect the server; they are not product limits, and the Admin UI never refuses a pin. Writes
  are strict (`adminPreferencesPatchSchema`): an unknown key, a wrong shape, a duplicate or a
  value beyond a bound is 400 `VALIDATION_FAILED` and nothing is written. Reads are tolerant: a
  value a later release no longer understands is returned as stored and ignored by the Admin UI.
- **Routes.** `GET` and `PATCH /api/v1/admin/me/preferences` and
  `POST /api/v1/admin/me/preferences/legacy-import` need a session and no permission code, and
  no route takes an administrator id — so nobody, the wildcard role included, can read or change
  another administrator's preferences. A `PATCH` replaces each sidebar preference it names and
  merges `listPageSizes` and `listViewModes` per list and `pageBuilderSettingsPanel` per width
  class (`null` forgets an entry); the import adds only lists the server
  does not hold. Every answer is the whole document. `GET /api/v1/admin/me` also carries
  `preferences`, so the Admin UI opens already pinned, folded and collapsed; when they cannot be
  read the field is `null`, sign-in still succeeds, and the Admin UI saves nothing until a later
  load succeeds.
- **In a screen**, `usePageSizePreference(scope)` from `@endora-commerce/admin-kit/lib` gives a
  list its remembered page size: pick a list id (`'catalog-products'`) and nothing else. Two
  screens naming the same id share one value. The value is read when the list opens, so a change
  made on another device applies the next time it opens. `useAdminPreference(key)` and
  `useAdminPreferencesStatus()` read and write the sidebar preferences,
  `usePageBuilderSettingsPanelPreference()` the page builder's panel; `AuthProvider` provides
  them, so there is nothing else to mount.
- **No audit entry.** These are personal UI settings, not business records: the writes do not go
  through the Command Bus and the audit log does not record them.

## Impersonation model

`impersonation-service.ts` implements the switch-user pattern: starts a
new session keyed to the target Customer + admin shadow id; ends cleanly,
writing `impersonation.end`. Every action taken during an impersonated
session carries both `actorAdminUserId` and `impersonatedCustomerAccountId`
through the audit log.

The `impersonation.start` entry names the shape of the start, never its
values (issue #470): `hasReason`, `reasonLength` when a reason was given,
`organizationScoped` (whether the start named the account's Organization) and
`valueChangeId`. The audit log is one platform-wide table, read by everybody
holding `audit_log:read` whatever Organizations they may see, so the reason an
administrator typed is kept in `admin_impersonation_reasons` instead, and
`valueChangeId` is that row's id. The row and the entry are written in one
transaction before the session is minted: a start that fails at either write
leaves neither and signs nobody in. When the customer account is anonymised,
its reasons are erased (`impersonation.reasons_erase`, recording how many). No
screen shows a stored reason yet.

**The storefront on another host.** A start sets the session's cookie on the API's host. A storefront
served from another host (`api.example.com` and `shop.example.com`) never reads it, so both starts,
this module's and the `customers` module's, also answer `storefrontHandoff`: a link to
`/auth/impersonation/complete?code=…` on the storefront of the sales channel the start was made on.
That is the channel's *Storefront URL* setting (`sales_channels.storefront_url`), else
`STOREFRONT_BASE_URL`; nothing the request carries chooses it. The storefront redeems the code at
`POST /api/v1/auth/impersonation/exchange` and sets the same session's cookie on its own host. The code
works once and for two minutes. Only that channel's storefront can redeem it, and only while the
administrator still holds `customers:impersonate`, is not restricted in product visibility, and the
session has not been ended. Any other attempt answers `400 IMPERSONATION_HANDOFF_INVALID`, and the
storefront's sign-in page says that the link expired. Only the code's SHA-256 is stored, and the
session is sealed with a key derived from the code. The code is never logged. Ending the session from
the storefront's banner or from the Admin UI ends this one session either way. On one host the
start's cookie already reaches the storefront, so the link opens the account at once. While the
storefront holds the support session for that customer, opening the link again opens the account as
well: a second click, a click after the two minutes, and a code refused because the storefront
resolves another channel. The link names the customer account it is for (`customer`, beside the
code), and only a support session for that account counts. A browser without it, with another
customer's support session, or with an ordinary customer session sees the expired-link notice.

**Restricted product visibility.** With the `product_visibility_rules` module on, an
administrator whose role has limited product visibility cannot start an impersonation: the start
answers `403 FORBIDDEN` with
`details: { reason: "product_visibility_restricted", code: "product_visibility_restricted_impersonation_start" }`,
after the `customers:impersonate` check and before the customer or organisation is looked up. The
same refusal guards the `customers` module's start route, through `ImpersonationPort.assertMayStart`.
An impersonation already running is not ended: it lasts until it is ended or expires, at most 30
days from its start, and neither a role change nor signing out of the Admin UI ends it.
Deactivating the administrator or resetting their password does. `GET /api/v1/admin/me` answers
`productVisibilityRestricted: true` for such an administrator and leaves the field out otherwise,
so the Admin UI can disable the actions the server refuses. With the module absent or off nobody is
refused and the field is absent. The *Product visibility rules* page describes the rule.

## Entities

`AdminUser` (email, passwordHash, two-step verification state, single `adminRoleId`,
`status`, soft-delete `deletedAt`).

`AdminUserPreference` (administrator, preference key, `jsonb` value, `updatedAt`) — see
*Admin UI preferences*.

`ImpersonationReason` (customer account, its Organization, the administrator, the reason,
`at`) — `@CustomerScoped`, one row per impersonation started with a reason; see
*Impersonation model*.

`AdminRole` (code, display name, JSONB `permissions[]`,
`requiresTwoFactor`). The wildcard `*` grants every permission; a list holding
it is stored as exactly `['*']`, and only a holder of `*` may write it (see *What
`admin_users:manage` reaches*).

## Extension points

- **Custom login challenges** — slot before the password verify in
  `admin-auth-service.ts`.
- **Impersonation audit consumers** — every audit row with action
  `impersonation.start|end` is structured the same way; downstream
  reporting can join on those.

## When organizations are merged {#when-organizations-are-merged}

Impersonation reasons recorded for the duplicate stay as they were recorded: they are history.
See *Merging duplicate organizations* in the Organizations documentation.
