---
title: Customer accounts
description: Customer login, password reset, two-step verification, role assignment
---

# Customer accounts (`customer_accounts`)

Per-user state for Customers: login, password management, optional two-step verification,
role within their Organization. Backed by the shared `auth` session
service; this module owns the customer-facing identity surface.

## Public surface

The sign-in, password and reset routes are served by the `organizations` module over this
module's services.

| Verb + Path | Purpose |
| --- | --- |
| `POST /api/v1/auth/customer/login` | E-mail + password. When a second factor is required it answers `mfaRequired` (with a `challengeId`) or `mfaSetupRequired` (with a `setupTicket`) and sets no session; the second step is the `mfa` module's `POST /api/v1/auth/customer/mfa/verify` |
| `POST /api/v1/auth/customer/logout` | Destroy session |
| `POST /api/v1/me/password` | Change password (rejects wrong `currentPassword`). A successful change signs the account out of every other session (the one the request was made from is kept), retires its outstanding reset tokens and withdraws any sign-in it had begun and not finished. |
| `POST /api/v1/auth/password-reset/request` | Begin reset flow. A new link retires every earlier unused one, so only the newest e-mail works. Repeated requests for one address are limited (see below) |
| `POST /api/v1/auth/password-reset/confirm` | Redeem reset token. A redeemed token signs the account out of **every** session, retires its other outstanding reset tokens and withdraws any sign-in it had begun and not finished. It also verifies the address the link was sent to. A link works only while the account has that address; a change of the address ends every open one. |
| `GET /api/v1/admin/customer-groups` | Admin: list customer groups (`customer_groups:read`) |
| `PUT /api/v1/admin/customer-groups/:code` | Admin: create or update the group with that code — `name`, optional `description` (`customer_groups:write`) |
| `DELETE /api/v1/admin/customer-groups/:id` | Admin: delete a customer group, `204` (`customer_groups:write`) |

## Limits on repeated attempts

Repeated wrong passwords, wrong second-factor codes and repeated password-reset
requests for one customer account are answered with **429
`CUSTOMER_AUTHENTICATION_THROTTLED`**, a `Retry-After` header and the same number
of seconds in `error.details.retryAfterSeconds`, until a delay has passed. While
a delay runs even a correct password is refused without being checked. An
address that belongs to no account is limited exactly like one that does, so
the answer says nothing about which addresses have accounts.

| What is counted | Before a delay starts | Counted over |
| --- | --- | --- |
| Wrong passwords for one account, from devices it has never signed in on | 50 | 30 minutes from the first |
| Wrong second-factor codes for one account, from such devices | 20 | 30 minutes from the first |
| Password-reset requests for one address, from such devices | 5 | 1 hour from the first |
| Any of the above from one known device | 10 | 30 minutes from the first |

The first delay is one minute (fifteen for reset requests) and each further
failure doubles it, up to fifteen minutes (an hour for reset requests). A
successful sign-in clears the count.

**Known devices.** A completed sign-in — password and, where one is asked for,
the second factor — leaves the signed, `httpOnly` cookie `b2b_customer_device`
on the device for 90 days. It is not a session and grants nothing; an attempt
carrying it is counted against that device's own budget instead of the
account's, so somebody who knows a shopper's e-mail address cannot keep them out
of a device they have used before. The cookie stops being honoured when the
password changes and while the account is blocked or deleted.

**No per-address counting.** The storefront signs shoppers in from its own
server, so every attempt reaches the backend from the same address; counting by
address would let one shopper's typos hold up every other. The storefront
forwards the browser's `b2b_customer_device` cookie with the sign-in, the second
step and the reset request, and stores the one the backend sets.

When a delay starts for an existing account, one audit log entry
`customer_account.authentication_throttled` is written — for wrong passwords and
second-factor codes. A reset request reads no account, so for reset requests
the entry is written asynchronously by the worker process: the first request
refused in a delay queues one job, and the worker writes the entry when an
account has the address. If Redis does not
answer within three seconds the attempt is refused with **503
`CUSTOMER_AUTHENTICATION_UNAVAILABLE`**.

## Organization roles

Every account holds exactly one **organization role**, a role of its own
Organization: *Administrator*, *Member* or a custom role the Organization's
administrators defined (the roles themselves, their permissions and their
routes belong to the `organizations` module). The database holds the
assignment: an account cannot point at another Organization's role, and a role
that any account still holds — a blocked or removed one included — cannot be
deleted.

- **New accounts.** The person who registers a company is its *Administrator*.
  An individual (B2C) customer is the *Administrator* of their own personal
  Organization — after self-registration and after a first sign-in through an
  external identity provider alike. An invited member gets the role the
  invitation names.
- **Moving an account.** When an operator assigns a customer to another
  company, the customer becomes that company's *Administrator* if they
  administered the company they came from, and its *Member* otherwise; a custom
  role does not travel. A customer coming from their own personal Organization
  becomes a *Member*. Detaching a customer from a company, or assigning them
  back to the personal Organization that records them as its owner, makes them
  its *Administrator* again. Anyone else assigned to a personal Organization
  keeps its *Member* role, and so does every member of an older personal
  Organization that records no owner.
- **The last administrator.** An Organization keeps at least one active
  administrator: demoting or removing the last one is refused with **409
  `CANNOT_DEMOTE_LAST_ADMIN`** / **409 `CANNOT_REMOVE_LAST_ADMIN`**. A blocked
  administrator does not count. Two administrators stepping down at the same
  moment cannot both succeed. If another change to the same member, such as a
  move or another role change, lands while the request waits its turn, the
  request is refused with **409 `VERSION_CONFLICT`**. Reload and decide again.
- **The next request.** The session reads the account on every request, so a
  role change applies to the member's very next request, on every server.

Role changes are Commands, each recorded in the audit log against the
Organization:

| Action | When |
| --- | --- |
| `customer_account.change_role` | An account is moved to another role — also once per member when a role they hold is deleted and its members move to a replacement |
| `customer_account.remove_member` | A member is removed from the Organization |
| `customer_account.promote_organization_admin` | An operator restores access to an Organization left without an administrator |

A role change also announces `customer_account.organization_role_changed.v1`
once it is committed.

When a role is deleted, `organizations` asks
`customerAccountRoleCommandPort.holdersOfWithin(em, organizationId, roleId)`
for every account holding it — blocked and deleted ones included — on the
deletion's own transaction, and moves each one with the `change_role` Command
that `changeRole(input)` returns, run as a child. `holdersOf(organizationId,
roleId)`, the same read on a connection of its own, is deprecated since
0.115.0; use `holdersOfWithin`.

### Creating an account from another module

`customer_account.create` has one implementation, published two ways:

- `customerAccountCommandPort.create(input, options?)` creates the account in a
  transaction of its own — the operator's member direct-create uses it (see
  *Server-side writes* below);
- `customerAccountMemberCommandPort.prepareCreate(input)` hashes the password
  and returns a builder; `.command({ organizationId, organizationRoleId })`
  is the Command, which a caller runs as a **child** of its own Command through
  `ctx.run`, so the account commits or rolls back with the caller's write.
  `organizations`' self-registration uses it. Prepare it before your own
  Command runs: the hash is slow by design and must not run inside a
  transaction.

Either way, a personal Organization belongs to the customer it was created
for. The Command refuses an account in another customer's personal
Organization with `422 ORGANIZATION_PERSONAL`, token `assign_member`, before
it writes anything; run as a child, it rolls the parent back. The rule is read
on the Command's own transaction, so a personal Organization your Command
provisioned for the prepared account's id takes that account and no other.

Both refuse an address already registered with **409
`EMAIL_ALREADY_REGISTERED`**, from the pre-check and from the unique index.

### When an account is created {#account-created}

Once an account is created and committed, the Command announces
`customer_account.created.v1` (`CUSTOMER_ACCOUNT_CREATED_EVENT`), once per
account, whichever way it was created: a business registration, a registration
that asks to join a company, an accepted invitation, an operator, a customer's
own registration, a first federated sign-in, or another module. It carries
`eventId`, `occurredAt`, `customerAccountId` and `organizationId`, and no
personal data. A module that creates an account does not announce it itself.

For a private customer `organizationId` is the personal Organization. The event
does not say which of the two it is. A subscriber meant for companies only asks
with one read, and stops for a private customer:

```ts
const organization = await organizationDetailsPort.findById(event.organizationId);
if (!organization || organization.isPersonal) return;
```

### Stamping a verified address from another module

`customer_account.email_verified` is published the same two ways:
`customerAccountCommandPort.markEmailVerified(id, { verifiedAt })` runs it in a
transaction of its own, and
`customerAccountMemberCommandPort.markEmailVerifiedCommand(id, { verifiedAt })`
returns it for a caller to run as a **child** through `ctx.run`. The
verification link in `organizations` uses the child: the stamp, the token's
consumption, the registrant's join-request submit and their entries commit
together, and two clicks on one link stamp the account once. An account
already verified keeps its first stamp, records nothing and answers
`alreadyVerified: true`; an unknown id is **404 `NOT_FOUND`**. The child also takes `expectedEmail`, the address the caller
has proof of: an account with another address by then is refused with **400
`TOKEN_INVALID_OR_EXPIRED`** and is not stamped.

`passwordResetService.redeemReset(token, newPassword)` sets the password and answers
`{ customerAccountId, provenEmail }`: the address the reset link was sent to
(`null` for a link that names none). It does not stamp the account;
`organizations` does, through the child above. `confirmReset` does the same and
answers nothing.

### What the audit log holds

The platform audit log is read by everybody holding `audit_log:read`, whichever
organizations they may see, so an account's entries carry names and structure,
never its values:

- a profile change (`customer_account.update_profile`) names the fields that
  changed as `changedFields`, without the e-mail or the names. Since 0.118.0 the first name, the
  last name and the custom fields before and after are a row of `customer_account_value_changes`,
  written in the same transaction, and the entry points at it with `valueChangeId`. Only the
  customer's own history reads the rows, through `customerAccountValueChangeReadPort`. They are kept
  as long as the account; `customer_account.anonymized` deletes them, and a row found on an account
  anonymised earlier puts it back on the retention sweep's list;
- an account's creation (`customer_account.create`, `.register_standalone`,
  `.register_social`) names the fields it was created with, its role by id and
  whether its address was confirmed. Since 0.115.0 `customer_account.create`
  also names the keys of the custom fields the account was created with, as
  `changedCustomFields` — never their values, and only when there are any.
  `customer_account.create` is a Command:
  the first user of a business registration is created by it inside the
  registration's transaction, so its entry is written with the
  `organization.register` entry and carries the same request id. Since 0.116.0
  the same holds for an individual's self-registration: a storefront
  registration (`customer_account.register_standalone`) and a first federated
  sign-in (`customer_account.register_social`) write the account through a
  child `customer_account.create`, so each records a `customer_account.create`
  entry beside its own, for the same account and with the same request id. A
  buyer's own `customer_account.create` or `.register_standalone`, claimed by
  another module through its buyer-self-service call grant, also records that
  module's id as `buyerSelfServiceCaller` — `customers` for a storefront
  registration, `organizations` for an invitation acceptance. An operator's
  create, and a creation run as another Command's child, carry no such key: the
  child entry of a self-registration has none, only the registration's own
  entry names the caller;
- a move between Organizations (`customer_account.organization_assigned`,
  `.organization_unassigned`, `.attach_organization`) is recorded as
  `changedFields: ['organizationId', 'organizationRoleId']`, with the role ids
  but not the Organizations;
- a block (`customer_account.blocked`, `.unblocked`) records when, its source
  and `hasBlockReason`, never the reason;
- a custom-field change (`customer.custom_fields.update`) names the changed keys
  as `changedCustomFields`. Since 0.118.0 a profile or custom-field save that changes no value
  records no entry;
- a role change records the role by id and kind, never a custom role's name;
- a preferred-language change (`customer_account.set_preferred_language`)
  records `changedFields: ['preferredLanguage']` and where it came from as
  `source` (`self_service`, `sign_in`, or `null` for any other caller), never
  the language. The code a server-side caller passed is the entry's own
  `callerSource`;
- a roll-up change (`customer_account.set_subtree_rollup`) records the
  `subtreeRollupEnabled` flag before and after. It is a Command, so the entry
  is written in the change's transaction;
- a consent to an e-mail (`communication_consent.grant`, `.withdraw`) records
  its purpose, source and channel, never the text or the language.

The account itself holds the values.

## Server-side writes

Another module, an overlay module or an integration worker (an ERP or CRM
connector) writes a customer account through **`customerAccountCommandPort`**,
the account's write port, declared as `CustomerAccountCommandPort` in
`@endora-commerce/contracts`. It never writes this module's table itself.
Resolve it per use with
`lazyPort<CustomerAccountCommandPort>(ctx, 'customerAccountCommandPort')`, with
`customer_accounts` in the calling module's manifest `dependencies`.

| Method | Audit action | What the admin does the same way |
| --- | --- | --- |
| `create(input, options?)` | `customer_account.create` | `POST /api/v1/admin/organizations/:id/members` |
| `createStandalone(input, options?)` | `customer_account.register_standalone`, with its child `customer_account.create` | — (the buyer's `POST /api/v1/customers/register`) |
| `updateProfile(id, patch, options?)` | `customer_account.update_profile` | `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` |
| `block(id, { reason? }, options?)` | `customer_account.blocked` | `POST /api/v1/admin/customers/:id/block` |
| `unblock(id, options?)` | `customer_account.unblocked` | `POST /api/v1/admin/customers/:id/unblock` |
| `softDelete(id, options?)` | `customer_account.deleted` | `DELETE /api/v1/admin/customers/:id` |
| `restore(id, options?)` | `customer_account.restored` | `POST /api/v1/admin/customers/:id/restore` |
| `setCustomerGroup(id, { customerGroupId }, options?)` | `customer_account.group_assigned` | `PUT /api/v1/admin/customers/:id/customer-group` |
| `setCustomFieldValues(id, merge, options?)` | `customer.custom_fields.update` | `PATCH /api/v1/admin/customers/:id/custom-fields` |
| `setSubtreeRollup(id, { enabled }, options?)` | `customer_account.set_subtree_rollup` | `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/rollup` |
| `promoteToOrganizationAdmin(id, options?)` | `customer_account.promote_organization_admin` | — |
| `markEmailVerified(id, { verifiedAt }, options?)` | `customer_account.email_verified` | — (the buyer's verification link) |
| `changeRole(id, { organizationRoleId }, options?)` | `customer_account.change_role` | `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/role` |
| `setPreferredLanguage(id, { language }, options?)` | `customer_account.set_preferred_language` | — (the buyer's own account page) |
| `removeMember(id, options?)` | `customer_account.remove_member` | `DELETE /api/v1/admin/organizations/:id/members/:customerAccountId` |
| `anonymize(id, options?)` | `customer_account.anonymized` | — (the retention sweep) |
| `recordHistoryRedaction(id, version, options?)` | `customer_account.history_redaction_recorded` | — (the retention sweep, once it redacted the account's history) |

**One write path.** The admin endpoints of `customers` and `organizations` call
this port, so an operator's click and a server-side call run the same Command:
one audit entry with the same state, in the write's own transaction. The
member panel records no `customer_account.admin_*` entry of its own beside
the port's: since 0.115.0 adding a member, the profile edit and the removal
each record only the port's entry. Inputs are validated
with the endpoints' limits, and refusals are the endpoints' errors with their
codes — `422 VALIDATION_FAILED` for an input outside them, `404
CUSTOMER_NOT_FOUND` on the block, deletion, restore and group methods and `404
NOT_FOUND` on the others, as their endpoints answer, and each operation's own
(`409 EMAIL_ALREADY_REGISTERED`, `409 CUSTOMER_ALREADY_DELETED`, `409
CUSTOMER_NOT_DELETED`, `409 CUSTOMER_RESTORE_WINDOW_ELAPSED`, `409
CANNOT_DEMOTE_LAST_ADMIN`, `409 CANNOT_REMOVE_LAST_ADMIN`). A block, a deletion,
a role change, a promotion to *Administrator* or a member's removal answers `409
VERSION_CONFLICT` when another write changed the account's Organization or role
while it waited for the account's lock. A role change or a promotion answers
`404 NOT_FOUND` when the role it assigns was deleted while it waited.

**Blocking and deleting.** Both refuse, with `409 ORG_OWNER_DEPLETION`, to leave
a company Organization without an active, unblocked *Administrator*; the
holders are locked before they are counted, so two such writes cannot both
pass. A personal Organization's only member may be blocked and deleted. Once
the write has committed, the account's sessions end, so a blocked or deleted
buyer is signed out at once; if the session store cannot be reached the write
stands and the failure is logged. Blocking an account that is already blocked,
or unblocking one that is not, changes and records nothing.

**Announcing the withdrawal.** Once a block has committed, after the sessions
have ended, `customer_account.blocked.v1` (`CUSTOMER_ACCOUNT_BLOCKED_EVENT`) is
announced; once a deletion or a member's removal has committed,
`customer_account.deleted.v1` (`CUSTOMER_ACCOUNT_DELETED_EVENT`). Each carries
`eventId`, `occurredAt`, `customerAccountId` and `organizationId`, and its
schema is in `@endora-commerce/contracts`. A block that changes nothing, an
unblock, a restore and a write that does not commit announce nothing. The
anonymisation keeps its own `customer_account.anonymized.v1`. `api_keys`
revokes the account's keys on all three.

**Announcing a verified address.** When the stamp of `customer_account.email_verified`
is set and committed, `customer_account.email_verified.v1`
(`CUSTOMER_ACCOUNT_EMAIL_VERIFIED_EVENT`) is announced with the same four fields
and no address. Verifying a verified address again announces nothing. A module that
holds something by e-mail address asks `customerAccountReadPort.findVerifiedByEmails(emails)`
for the live accounts that have verified those addresses; an account that merely
has an address is not in the answer. `newsletter` links its subscribers this way.

**Who wrote it.** The actor is the ambient one, never a parameter: an
administrator inside an admin request, or under `withSystemScopeActingFor`; the
**system** actor under `withSystemScope` in a worker, which records no
administrator — a block by the system leaves `blockedByAdminUserId` empty. With
no tenant context at all the write is refused before anything is stored. The
port checks no permission — the caller is the gate — so never resolve it for a
customer-facing route. The admin's own gates are not on the port either: the
`customers:manage` permission, a sales representative's reach, the member
panel's `expectedUpdatedAt` check, and the restore window of
`customers.deletion_retention_days`, which the admin endpoint applies before
the retention sweep has reached a deleted account.

**Options** (the last parameter of every method):

- `source` — a lower-case code naming the integration (`erp`,
  `erp.customer-master`, at most 64 characters), recorded as the audit entry's
  own `callerSource` beside the actor. Any other value is refused with `422
  VALIDATION_FAILED` before anything is read or written.
- `expectedVersion` — ignored: an account has no version.
- `extensions` — input for command hooks on the action, keyed by the hook's
  module id. Three actions are hookable, both before and after the commit:
  `customer_account.create` (`create`), `customer_account.update_profile`
  (`updateProfile`) and `customer.custom_fields.update`
  (`setCustomFieldValues`); their refs are `CUSTOMER_ACCOUNT_HOOKABLE_ACTIONS`
  in `@endora-commerce/contracts`, which also holds `changeOrganization`, the
  membership move, a hookable action that is not on this port. A key that no present hook module claims on
  the action — on any other method, every key — is refused with `422
  COMMAND_EXTENSION_UNCLAIMED` before anything is written. Since 0.116.0 the
  hooks on `customer_account.create` also run for a storefront registration
  (`createStandalone`) and a first federated sign-in, whose account is written
  by a child `customer_account.create`: a `beforeCommit` hook that refuses it
  refuses the registration, and nothing — neither the account nor its personal
  Organization — is written. Those runs carry no `extensions`, and
  `createStandalone` keeps refusing every key.

**Not on the port.** Moving an account to another Organization (the
`setOrganization`, `detachToPersonalOrganization` and `attachToOrganization`
methods of the older ports) belongs to the Organization membership, which has
its own port. Passwords, sign-in and its limits are authentication, not writes
an integration performs. A sign-in's capture of an unknown preferred language
stays `customerAccountPreferencePort.captureIfUnset`, and the buyer's own choice
on the account page stays `customerAccountPreferencePort.setPreferredLanguage`,
which runs the same Command with the code `self_service`.

**Removed in 0.114.0.** The writes `customerAccountLifecycleWritePort` and
`customerAccountMemberWritePort` carried, deprecated in 0.113.0, are gone; call
the method of the same name here. Those two ports keep only their Organization
moves. The sweep's work list, `listDueForAnonymization` and
`hasDueForAnonymization`, is `customerAccountReadPort`'s.

## Anonymization of deleted accounts {#anonymization-of-deleted-accounts}

An account deleted in the admin, or by the customer, can be restored for a number of days. After that this
module anonymizes it for good, once a day in the worker process. The module cannot be switched off, so this
goes on while **Customers**, which offers the deletion and the restore, is off. What is erased, and in which
order, is described in the guide of *Customers*.

The setting `customers.deletion_retention_days` (default 365) says how many days, in the group *Deleted
customer accounts*. The value of the default sales channel counts, or, when it has none of its own, the one for all channels. When the
setting cannot be read, nothing is anonymized and the next run tries again.

The schedule runs on the queue `customer_accounts.anonymization-sweep`. At its first start a worker removes the
queue of releases before 0.119.0, `customers.anonymization.sweep`, with its schedule.

## Retention of kept data {#kept-data-retention}

Some records stay after an anonymization because the shop may have to answer for them, for example the note a
customer typed on an order. The setting `customer_accounts.kept_data_retention_years` (*Retention of kept data*,
group *Deleted customer accounts*) says for how many full years they are kept, counted from the end of the year
in which the matter ended. It takes whole years from 1 to 10 and is 6 by default. Like the restore period, the
value of the default sales channel counts, or, when it has none of its own, the one for all channels.

*Orders* reads it for these notes (see its guide), and the archive of *Proofs of e-mail consents* below for the
proofs of accounts and newsletter subscribers. Changing it does not move the deletion date of a proof that is
in the archive already. Code reads it through `keptDataRetentionPort.years()`, which fails when there is no usable value: then delete nothing.

## Preferred language

Every account can record the language its owner reads, as
`CustomerAccountRecord.preferredLanguage`: one language tag, spelled as the
sales channel that captured it spells it (`pl-PL`, `en-US`), or `null` while it
is not known. A message about an order is written in the language the order was
placed in; this one is used for an order that no storefront page placed (see the
`orders` module) and for every other message to the account: about a quote
request, a basket waiting for approval, a payer request, a complaint without an
order, or the account itself. Inside a request nothing changes: the response language
still follows the request's `Accept-Language` header.

**Where it comes from.**

- **At account creation**, from the creating request: its `Accept-Language`
  header, resolved against the request's sales channel — the tags in order of
  preference (`q`), each matched exactly or else by base language (`en` →
  `en-US`); the first one the channel offers wins, else the channel's default
  language. That
  covers business registration, individual (B2C) registration, accepting an
  invitation (the invitee's language, not the inviter's) and a first sign-in
  through an external identity provider (the language of the page the sign-in
  was started on). An account an operator creates on the organization panel
  records none.
- **At sign-in, only while it is unknown** — an account that predates the field,
  or that an operator created. The language is taken once the password, the
  block and the store access have been accepted, before any second factor is
  asked for; a federated sign-in to an existing account is treated the same way.
  A refused sign-in records nothing, an operator impersonating the customer
  records nothing, and a sign-in never replaces a language the account already
  has. If recording it fails, the sign-in still succeeds.
- **The customer's own choice** on the storefront account page — the only thing
  that replaces a stored language. See the `customers` module.

**Reading it.** `customerAccountReadPort` returns the field on every record. A
sender resolves it against the channel it renders for, with
`accountMessageLanguage(channel, preferredLanguage)` of
`@endora-commerce/contracts` — the exact language, else
one of the same base language, else that channel's default. A language the
channel no longer offers therefore falls back rather than failing, and nothing
is migrated when a channel drops a language.

**Writing it from another module.** `customerAccountPreferencePort` has two
methods, both running the `customer_account.set_preferred_language` Command:
`setPreferredLanguage(customerAccountId, tag)` stores the tag as given (the
caller has checked it against the request's channel) and answers 404
`NOT_FOUND` for an unknown account; `captureIfUnset(customerAccountId, tag)`
writes only while the account has no language and otherwise does nothing — no
write and no audit entry.

**Personal data.** The language describes a person. It is never written into an
audit entry, never logged, and the anonymisation sweep erases it with the name
and the e-mail; an account anonymised before the field existed that still holds
one is finished by the next sweep.

## Consents to e-mails {#communication-consents}

Some e-mails may be sent only to a customer who has agreed to them. This module keeps one register of
those consents, for every module that sends such an e-mail. The register is here because this module
cannot be switched off: a customer can always withdraw, whether or not the module that sends the e-mail
is on. The one
module of this version that asks for such a consent is `product_reviews`, for its review requests.
Newsletter consents are not kept here; the `newsletter` module has its own.

**What is stored.** One row per consent, as the proof that it was given: when, where (at checkout or in
the account), on which sales channel, in which language, the sender's legal name, the text exactly as the
customer saw it with the deployment's own wording, the text under it and the address of the privacy policy,
and what it was given with, such as an order. A withdrawal adds its time and way to the row, and each e-mail
sent under the consent the time it was sent. The row is otherwise never changed, and agreeing again makes a
new one. The audit log records each grant and withdrawal with codes and ids only, never the text.

When the account is anonymised, its consents move to the proof archive: see
[Proofs of e-mail consents](#consent-proofs).

**One consent per sales channel.** A consent given in one shop allows no e-mail from another. The link in an
e-mail withdraws the consent of the channel the e-mail came from, and the customer's list names the shop of
each.

### Who sends the e-mails {#consent-sender}

A consent names the company that sends the e-mails and shows where its privacy policy is. State both for each
sales channel in **Settings → E-mail consents**. Both are empty by default.

| Setting | Code | What it holds |
| --- | --- | --- |
| Legal name of the sender | `customer_accounts.consent_sender_name` | The full legal name, up to 200 characters. Customers see it as the sender, in the text they agree to, and as the controller of their personal data, in the text under it |
| Privacy policy address | `customer_accounts.consent_privacy_policy_url` | A full web address, starting with `https://` or `http://`. It is linked under the text |

- **While either is empty**, no consent is offered on the channel and nothing is sent under one given there
  before.
- **Changing the legal name** stops the e-mails to everyone who agreed under the former name, because they
  agreed to e-mails from somebody else. They are asked again. Their consents are not changed, so putting the
  former name back brings them back. An agreement to the new name ends the former consent, which stays as
  proof.
- **Changing the address** does not affect consents given before. Each keeps the address that was shown.

Under the text, outside the box, the customer reads that the consent can be withdrawn at any time, that this
does not affect e-mails sent before, and who controls the data, with a link to the privacy policy. The words
can be changed under **Settings → Translations** (`communicationConsents.notice`). Keep `{company}` in them, as
in the text of the consent: without it no consent is offered in that language. Consents given before stay valid.

**How a customer withdraws.**

- **By the link in the e-mail.** It opens a page with one button and needs no sign-in. Opening the page
  withdraws nothing, so a mail program that follows links cannot withdraw. A link used twice confirms
  again and writes nothing. Pressing the button more than 15 minutes after the link was opened, or in a
  browser that keeps no cookies, asks the customer to open the link again.
- **In the account**, on *E-mail consents*, which lists the consents not withdrawn, with the shop, the text
  agreed to and a *Withdraw* button each. The account menu shows the page while there is a consent in it, or while a
  module that asks for one is on.

**Only the customer agrees.** An administrator signed in as the customer cannot give a consent for them, and
can withdraw one. A deleted account is not written to while it can still be restored.

**An administrator** sees a customer's consents, withdrawn ones included, on the customer's record under
**Activity → E-mail consents**. The list is read only.

**While the module that asked for a consent is off**, it sends nothing. Its consents stay valid, can be
seen and withdrawn, and apply again when the module is switched on.

**When a link no longer works**, the customer sees one page, in the language of the e-mail, that says so
and leads to *E-mail consents*, through sign-in when needed. It does not say why. A customer whose account has
no access to the sales channel is asked to contact the store instead; an administrator signed in as the customer can
withdraw the consent. A link stops working when:

- the instance's session key (`SESSION_COOKIE_SECRET`) is changed. That voids every link already sent, as
  it signs everyone out and voids the guest links of `returns`. The account page still withdraws;
- the customer withdrew the consent and has agreed again since. The old link does not end the new
  consent; the link in a newer e-mail does.

The link of an account that was deleted or anonymised still confirms, because nothing will be sent.

**The limit on the link** is 60 requests in ten minutes per visitor. The storefront calls the backend for
the visitor and passes the address on, so the backend has to trust the storefront as a proxy:
`TRUSTED_PROXY_HOPS` or `TRUSTED_PROXY_ADDRESSES`. Without that, all visitors share one limit, and a flood
from one of them stops the link for everyone.

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/me/communication-consents` | The signed-in customer's consents that are not withdrawn, each with its `id` and the name of its shop, and whether any module that asks for one is on (`offered`). `label` is `null` while the consent's module is off. `proofKeeping` is `{ years, addressKept }`: for how many years a proof would be kept and whether with the address, as in [Proofs of e-mail consents](#consent-proofs) |
| `DELETE /api/v1/me/communication-consents/:consentId` | Withdraw one, `204`; the same when it has ended already. `404` for an unknown id and for another customer's |
| `POST /api/v1/communication-consents/withdraw` | Withdraw by the link's `token`, no sign-in, `204`; `422 COMMUNICATION_CONSENT_LINK_INVALID` for a link that no longer works |
| `POST /api/v1/communication-consents/withdraw/check` | What the route above would answer; writes nothing |

### Proofs of e-mail consents {#consent-proofs}

The shop may have to show that a customer had agreed to its e-mails after their account is gone. When an
account is anonymised, each of its consents is kept as a proof: everything that was stored with the consent,
and the customer's e-mail address. A consent nobody had withdrawn ends at that moment. No e-mail is ever sent
from a proof, and no link withdraws it.

The same archive holds the consents of newsletter subscribers, which the `newsletter` module hands over when
it deletes a subscriber. Such a proof keeps the consent's code and type, the wording as it was shown, when it
was given and where, the confirmation of a double opt-in if there was one, the language, and the encrypted
address. The newsletter did not record a sender, a notice or a privacy policy link with its consents, so the
screen shows those as *not recorded*.

- **The address is encrypted** with `SETTINGS_SECRET_ENCRYPTION_KEY`. Without that key the proof of an
  account's consent is kept without the address, and is found by its order only; a newsletter consent is then
  not kept at all, and the subscriber is deleted anyway. A key that is set but cannot be used holds the
  anonymisation of an account with consents back until it is corrected. When you change the key, run
  `settings reencrypt-secrets`, as *Encryption keys and re-encryption* in the operations guide describes: it covers these addresses too. An address
  whose key is lost cannot be read again.
- **A proof is kept for the shop's period**, *Retention of kept data* (6 years by default, see
  [above](#kept-data-retention)), after the end of the calendar year in which the consent ended or, if later,
  its last e-mail was sent. A daily job then deletes it. A consent that ended in the last hours of a year may be
  kept for a year longer, because the year ends at a different moment in each time zone. The job runs whether
  or not `customers` is on. The date is set when the proof is archived, by the period in force then. When the
  setting cannot be read, nothing is archived or anonymised, and the next run tries again.
- **A proof is still personal data.** Until its proofs are deleted, an anonymised customer who had agreed to
  e-mails can be identified from them. Say so in your record of processing activities and your privacy policy.
- **Accounts anonymised and newsletter subscribers deleted before proofs were kept have none.** Their consents
  were deleted.

**Where the customer and the operator read this.** Nothing is sent when an account is deleted, so both are told
beforehand, in the words of the two points above: how long the proof is kept, counted from the end of the year,
and whether it keeps the address, which it does only under a usable key.

- The customer reads it under the introduction of **E-mail consents** in their account, while they have at
  least one consent.
- The operator reads it in the confirmation of **Delete** on the customer's page, when the customer has given
  at least one consent, withdrawn ones included.
- Both take the period and whether the address is kept from the backend's answer, the field `proofKeeping` of
  `GET /api/v1/me/communication-consents` above and of the customer's consents in `customers`, and say nothing
  about the proof where it is absent.

**Upgrading a storefront of your own.** Shops keep their own copy of the storefront, so the paragraph reaches
yours only when you copy it: the paragraph after the introduction and the function `proofKeepingNotice` in
`app/(account)/account/communication-consents/page.tsx`, and the keys `communicationConsents.list.proofKept.*`
in `lib/i18n/messages/communication-consents.ts`, in English and Polish. The period is a plural group, so
keep its four forms.

**To find a proof**, open **Proofs of e-mail consents** from the command palette (⌘K or Ctrl+K). It is not in
the sidebar. Search by the e-mail address, which finds both kinds of proof, or by the number of the order the
consent was given with, which finds the proofs of accounts only, and choose a reason. Each proof says which
kind it is. There is no list and no export, and the address is never shown. The screen warns when some
addresses cannot be read with the configured keys, because the result may then be incomplete.

- The permission is `communication_consent_proofs:read`. No role is given it on installation, so give it
  deliberately; a role with full access (`*`) has it. An administrator who sees only some customers, such as a
  sales representative, is refused even with it.
- Every search is recorded in the audit log as `communication_consent_proof.lookup`: who searched, when, the
  reason, which proofs were found and how many of each kind. What was typed is not recorded. The deletion of a proof is
  `communication_consent_proof.expired`.

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/admin/communication-consent-proofs/search-options` | Whether a search by address (`byAddress`) and by order number (`byOrder`) is available |
| `POST /api/v1/admin/communication-consent-proofs/lookup` | `{ by: 'address', address, reason }` or `{ by: 'order', orderNumber, reason }`; at most 100 proofs, the one that ended last first, and ten searches a minute for each administrator. `reason` is `customer_request`, `complaint`, `authority_request` or `legal_claim`. `422 COMMUNICATION_CONSENT_PROOF_ADDRESS_SEARCH_UNAVAILABLE` without a key, `422 COMMUNICATION_CONSENT_PROOF_ORDER_SEARCH_UNAVAILABLE` without `orders`, `403 COMMUNICATION_CONSENT_PROOF_SCOPE_REFUSED` for an administrator who sees only some customers, `429 COMMUNICATION_CONSENT_PROOF_SEARCH_BUSY` while another search by address is running |

### Asking for a consent from another module

Declare the purpose from a contribution `ctx.onBoot` hook, with `customer_accounts` in the manifest's
`dependencies`:

```ts
ctx.onBoot(() => {
  const purposes = lazyPort<CommunicationConsentPurposeRegistryPort>(ctx, 'communicationConsentPurposeRegistry');
  purposes.register({
    code: 'my_module.follow_up',
    contributorModuleId: 'my_module',
    resolveText: async ({ language, senderName }) =>
      (await i18n.translate('my_module', 'followUp.consentText', language)).replace('{company}', () => senderName),
    labelMessage: { scope: 'my_module', key: 'followUp.consentLabel' },
  });
});
```

The code is the module's id, a dot and a name in `snake_case`. The text may have up to 2 000 characters
and has to contain `senderName`, the legal name from the settings; a text without it is not offered, and leaves the
consents given before as they are.
`resolveText` also gets `shopName` and `salesChannelId`.
Then use `communicationConsentPort` (`CommunicationConsentPort` in `@endora-commerce/contracts`):

- `offeredOn(salesChannelId)` answers whether the channel's sender and privacy policy are stated. Offer no
  consent, and schedule no e-mail, where it answers `false`;
- `state(accountId, code, { language, salesChannelId })` answers whether a consent is active on the channel, and
  `wording`: the text of the box, the notice and the link to the privacy policy under it, and the hash of all
  three. Show them all and send the hash back with the customer's decision, for the same language and channel.
  `wording` is `null` while nothing can be agreed to: show no box then, even if `active` is `true`;
- `canBeAgreedTo(code, { language, salesChannelId })` answers `false` where `wording` is `null`. Use it to tell the
  shop that nobody is asked;
- `grant(…)` records the consent. The hash of anything else than what is current is refused with `409
  COMMUNICATION_CONSENT_TEXT_CHANGED`, so what is stored is always what was shown. A session an administrator opened
  on the customer's behalf is refused with `403 COMMUNICATION_CONSENT_ON_BEHALF_REFUSED`; whom else your
  route lets grant is its own decision. `state` and `grant` answer `422
  COMMUNICATION_CONSENT_PURPOSE_UNAVAILABLE` for a purpose whose module is off, and `grant` also where
  `wording` is `null`;
- `activeAmong(accountIds, code, salesChannelId)` answers which accounts agreed on that channel to its present
  sender, without deleted ones. Ask it right before sending, for the channel the e-mail is sent from;
- `withdrawalToken({ customerAccountId, purposeCode, salesChannelId })` answers the `token` for the e-mail's link and
  the `consentId`, or `null` when no consent is active. The link is `/consent/withdraw/link?token=…` on the channel's storefront, with the e-mail
  language's URL prefix;
- `emailSent(consentId)` notes on the consent when an e-mail was sent under it. Call it after each, with the
  `consentId` that came with the token.

## Entities

`CustomerAccount` (email, passwordHash, organizationRoleId, preferredLanguage), `PasswordResetToken`,
`CustomerCommunicationConsent` (one consent to a kind of e-mail; see *Consents to e-mails*),
`CustomerAccountValueChange` (the values one change replaced; see *What the audit log holds*).
`organizationRoleId` names the account's organization role. The older two-value
`role` (`organization_admin | regular_user`) is still kept in step with it while
the platform moves off it, and will be removed.

## Extension points

- **Rules on the profile fields** — the account's e-mail, first name and last
  name are the field set `customer_account` (`CUSTOMER_ACCOUNT_FIELD_SET` in
  `@endora-commerce/contracts`). Besides a label, help text, a placeholder, a
  position and a behaviour, a deployment may narrow each field's validation or
  require a write permission for it. The server enforces the rule on the
  admin member create, the profile edit and a registration a system caller
  starts. It does not enforce it on a buyer's own storefront write (a
  self-registration, an invitation acceptance or a federated sign-in). The
  retention sweep's anonymisation (`customer_account.anonymized`) is
  declared an **erasure**: no such rule refuses it, and it is still a Command
  Bus write with its audit entry (constitution XV,
  `specs/193-admin-form-extensions/` D-300.54).

  **A bound API key cannot change a field that has a write permission.** Once
  a deployment sets a `writePermission` on one of the three fields, a write
  that changes that field with an API key bound to an organization is refused
  with `403 FIELD_WRITE_FORBIDDEN`, `details[].reason`
  `api-key-scopes-unresolved`, and nothing is written. A key's scopes do not
  reach the Command yet, so the platform cannot tell whether the key holds the
  permission, and it refuses rather than guess. The organization field set
  behaves the same way. An unbound key acts as the system: it is not checked
  for the permission, and the deployment's validation still applies to it. If
  an integration that uses a bound key has to change the field, either leave
  that field without a write permission, or make the write from an
  administrator session that holds the permission, or with an unbound key. The
  *Admin form extensions* guide lists which rule applies to which caller.
- **Password policy** — the platform's `password-hasher.ts`
  (`packages/platform/src/kernel/crypto/`) wraps argon2id; tune cost
  parameters there.
- **Backup codes and second factors** — not this module's. Customer and admin
  two-step verification is the `mfa` module's, over `mfa_enrolments`, served at
  `/api/v1/account/mfa/*`; recovery codes are single-use rows there. The
  superseded scaffolding this bullet used to point at
  (`totp-enrolment-service.ts`) was deleted on 2026-08-25 — it could never
  complete a single enrolment.

## Moving an account to another organization {#membership}

`membershipPort` (`MembershipPort` in `@endora-commerce/contracts`) is the one way to change
which Organization an account belongs to. Each call runs the Command
`customer_account.organization.change`, which writes one audit entry and emits one
`customer_account.organization_changed.v1`:

- `changeOrganization({ customerAccountId, organizationId, organizationRoleId?, source })` moves
  the account into another Organization. Without a role it gets that Organization's *Member*.
  The one exception is the recorded owner returning to their own personal Organization, who
  gets its *Administrator*. Another account already in that Organization gets its *Member*,
  and so does a member of a personal Organization that records no owner.
  A role of another Organization answers `404`. Moving the last active Administrator out of a
  company answers `409 ORG_OWNER_DEPLETION`. A personal source Organization is never refused.
  Moving an account into the Organization it already belongs to with another role is a role
  change: taking the last active Administrator off *Administrator* that way answers `409
  ORG_OWNER_DEPLETION` too, whether the Organization is a company or personal.
  A move or a detach answers `409 VERSION_CONFLICT` when another write moved the account, or
  changed its role, while it waited for the account's lock. A move answers `404` when the
  role it assigns was deleted while it waited.
  Moving the account into another customer's personal Organization answers
  `422 ORGANIZATION_PERSONAL`, token `assign_member`, whatever the `source`; the owner can
  always be moved back into their own. The rule is read on the Command's own transaction, so of
  two concurrent moves into an older personal Organization that records no owner, exactly one
  succeeds and the other is refused.
  A move to where the account already is changes nothing, writes no entry and emits no event.
- `detachToPersonal({ customerAccountId, source })` moves the account back into its own personal
  Organization, and provisions that Organization when it does not exist.
- `changeCommand(…)` returns the same move or detach as a Command, for a caller that runs it as
  a child on its own transaction. An approved join request does this with
  `source: 'join_request'`.

`source` is one of `MEMBERSHIP_CHANGE_SOURCES` (`operator`, `join_request`, `integration`,
`record_merge`, `personal_organization_repair`) or another code of the aggregate-command source
shape. The audit entry records `mode` and `source`, never an Organization's name.

The event carries `customerAccountId`, `fromOrganizationId`, `toOrganizationId`,
`organizationRoleId`, `mode`, `source` and `mergeId`. The moved person's session is kept: their
next request resolves the new Organization. Their basket in the old Organization stays there.

**Deprecated in 0.114.0** (removal no earlier than the release after it):
`CustomerAccountLifecycleWritePort.setOrganization` is replaced by
`membershipPort.changeOrganization`. `CustomerAccountLifecycleWritePort.detachToPersonalOrganization`
and `CustomerAccountMemberWritePort.attachToOrganization` are replaced by
`membershipPort.detachToPersonal`. `setOrganization` and `detachToPersonalOrganization` already
delegate to the Command. `attachToOrganization` still writes directly, in a transaction of its own, and like the Command it
refuses binding an account into a personal Organization that is not its own with
`422 ORGANIZATION_PERSONAL`, token `assign_member`, before anything is written.
`CustomerAccountOrganizationMoveInput.actorAdminUserId` is ignored: the actor is the ambient one.

## When organizations are merged {#when-organizations-are-merged}

Every member of the duplicate, removed and blocked accounts included, moves to the organization
that stays, one audited membership change per account (`customer_account.organization.change` in
the mode `merge`). Roles are matched by name, and a custom role the organization that stays
lacks is copied first. Members stay signed in and act for the organization that stays from their
next request. Two accounts of one person stay two accounts. A member who is already in the
organization that stays keeps the role they hold there: the merge never changes it, so it cannot
take away that organization's last administrator. See *Merging duplicate organizations* in the
Organizations documentation.
