---
title: Organizations
description: Customer Organizations, registration, invitations
---

# Organizations (`organizations`)

Customer Organizations — registration, email verification, member management,
invitations, and the suspension state. The first user of a registering
Organization becomes its Administrator (see *Roles* below).

## Public surface

Routes marked *org administrator* are reserved to a member holding the
organization's Administrator role, checked server-side through
`organizationPermissionPort.isAdministrator` and refused with
`403 FORBIDDEN`; no permission grants them (see *Roles* below). Admin reads
(`GET /api/v1/admin/*`) accept `customers:read` or `customers:manage`, and admin
writes need `customers:manage`, unless a row names another code.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `POST /api/v1/organizations/register` | anon | Register Org + first member; carries the custom fields open at registration (see *Custom fields at registration* below). Always `202 { outcome: 'registration_received' }`, whatever the tax ID; the outcome is e-mailed to the submitted address (see *One reply for every tax ID* below) |
| `POST /api/v1/auth/email-verification/verify` | anon | Redeem verification token. The same link followed again while it is valid answers as the first time and records nothing. A link proves the one address it was sent to: once the account has another, it is refused with `400 TOKEN_INVALID_OR_EXPIRED` |
| `POST /api/v1/me/email-verification/resend` | customer | *Send again*: another verification e-mail to the account's own address (see *Verifying a customer's e-mail address* below). Always an empty 202; `403 IMPERSONATION_NOT_PERMITTED` in a session opened on the customer's behalf |
| `POST /api/v1/auth/customer/login` | anon | Customer login → sets `b2b_session` cookie; merges anonymous cart |
| `POST /api/v1/auth/customer/logout` | customer | Destroy session |
| `POST /api/v1/auth/password-reset/request` | anon | Always an empty 202, whether or not an account has the address. After the throttle the request is queued for every address and nothing else is done in the request; the worker process looks the address up and, when it belongs to an account, mints the token and sends the `customer_password_reset` e-mail with the reset link, on the storefront of the request's sales channel and under its language prefix |
| `POST /api/v1/auth/password-reset/confirm` | anon | Redeem the emailed reset token. A redeemed token signs the account out of **every** session, retires its other outstanding reset tokens and withdraws any sign-in it had begun and not finished. It also verifies the address the link was sent to, and works only while the account has that address (see *Verifying a customer's e-mail address* below). |
| `GET /api/v1/me` | customer | Current customer (with `organizationRole`, `permissions` and `preferredLanguage`, `null` while unknown) + their organization, plus `impersonation: { impersonatorAdminUserId }` when an admin is acting as the buyer |
| `POST /api/v1/me/password` | customer | Change password (rejects wrong `currentPassword`). A successful change signs the account out of every other session (the one the request was made from is kept), retires its outstanding reset tokens and withdraws any sign-in it had begun and not finished. |
| `GET /api/v1/organizations/mine/members` | org administrator | List members, each with its `organizationRole` |
| `DELETE /api/v1/organizations/mine/members/:id` | org administrator | Remove member (last-administrator guard) |
| `PATCH /api/v1/organizations/mine/members/:id/role` | org administrator | Assign a role (`{ roleId }`; last-administrator guard) |
| `GET /api/v1/organizations/mine/invitations` | org administrator | List pending invitations (not accepted, revoked or expired), each with its `organizationRole` |
| `POST /api/v1/organizations/mine/invitations` | org administrator | Invite a new user (`{ email, roleId? }`, Member by default); emails the redemption link via the injected Mailer. `201` for every address that has no account in this organization (see *Members, invitations and the session* below); at most 30 an hour per organization, then `429 RATE_LIMITED` |
| `DELETE /api/v1/organizations/mine/invitations/:id` | org administrator | Revoke a pending invitation |
| `POST /api/v1/organizations/invitations/accept` | anon | Redeem invitation (`{ token, password, firstName, lastName }`), mint Customer Account holding the invitation's role. The token travels in the body, so it never appears in a URL a request log records |
| `POST /api/v1/organizations/invitations/inspect` | anon | Whether an invitation link can still be redeemed (`{ token }` → `{ data: { usable } }`), asked by the invitation page before it shows its form. `usable: false` alike for a used, expired, revoked or unknown token; limited to 60 requests per 10 minutes per visitor address (the address the storefront forwards when trusted as a proxy) (`429 RATE_LIMITED`). Reads only |
| `POST /api/v1/organizations/invitations/:token/accept` | anon | Deprecated in 0.115.0, removable from 0.116.0: the same redemption with the token in the path, kept for a storefront not yet upgraded. The request log masks the token segment |
| `GET /api/v1/organizations/mine/addresses` | customer | List delivery / billing addresses |
| `POST /api/v1/organizations/mine/addresses` | customer (`addresses.manage`) | Create address |
| `PATCH /api/v1/organizations/mine/addresses/:id` | customer (`addresses.manage`) | Update |
| `DELETE /api/v1/organizations/mine/addresses/:id` | customer (`addresses.manage`) | Remove |
| `GET /api/v1/organizations/mine/custom-fields` | customer | The Organization's custom fields visible to customers, with their values, each marked `editable` or not (see *Custom fields on the buyer's account* below) |
| `PATCH /api/v1/organizations/mine/custom-fields` | customer (`organizations.edit_custom_fields`) | Edit the fields open on the buyer's account (`{ values }`) |
| `GET /api/v1/admin/organizations` | admin | List with `filter[status]` / `filter[vatStatus]` / `q` (name or tax ID, see *Tax IDs* below). Personal Organizations are left out unless `includePersonal=true`; with it, `filter[isPersonal]=true\|false` keeps one kind. `customFieldFilters` — the Organization custom fields marked as list filters, as JSON, the shape the Orders and Projects lists take; a field the list does not offer answers `400 CUSTOM_FIELD_FILTER_UNAVAILABLE`, naming it. A sales representative sees only the Organizations they reach (see below the table), with or without a filter. A `pending_verification` item carries `moderation`: its latest moderation evaluation, or `null` when none was recorded (see *Moderation policy* below) |
| `GET /api/v1/admin/organizations/:id/moderation-evaluations` | admin | `{ items: ModerationEvaluationRecord[] }` — the latest ten evaluations of the moderation policy, newest first, each with its verdict, trigger, time, reasons (labelled in the reader's language), failed and skipped rules, and the codes the rules saw (see *Moderation policy* below). `404 NOT_FOUND` outside a sales representative's reach |
| `GET /api/v1/admin/organizations/custom-field-filters` | admin (`customers:read` or `customers:manage`) | `{ data: CustomFieldListFilterField[] }` — the Organization custom fields marked as list filters |
| `POST /api/v1/admin/organizations` | admin (`customers:manage`) | Create an Organization with its sales channels (see *Sales channels* below) and its custom-field values (`customFieldValues`). An optional `parentId` creates it as a branch (platform administrators only, see *Tax IDs* below) |
| `GET /api/v1/admin/organizations/tax-id-scope` | admin (`organizations:manage-tax-id-scope`, platform administrator) | The tax-ID scope in force, when and by whom it was set, how many tax IDs are shared, and whether the database enforces it (see *Tax-ID scope* below) |
| `PUT /api/v1/admin/organizations/tax-id-scope` | admin (`organizations:manage-tax-id-scope`, platform administrator) | Change the tax-ID scope (`{ scope: 'global' \| 'per-tree-root' }`) |
| `POST /api/v1/admin/organizations/:id/convert-to-company` | admin (`organizations:convert-to-company`; `customers:manage` too with `validateTaxId: true`) | Convert a personal Organization into a company (see *Converting a personal organization to a company* below) |
| `POST /api/v1/admin/organizations/:id/change-tax-id` | admin (`organizations:change-tax-id`; `customers:manage` too with `validateTaxId: true`) | Correct a company Organization's tax ID (`{ taxId, validateTaxId? }` → `{ data, changed, vatValidation }`; see *Correcting a tax ID* below) |
| `GET /api/v1/admin/organizations/sales-channel-options` | admin (`customers:manage`) | The channels the create form offers |
| `GET /api/v1/admin/organizations/:id/sales-channels` | admin (`customers:read` or `customers:manage`) | The channels assigned to the Organization, and the channels it could be assigned. `404 NOT_FOUND` for an Organization outside a sales representative's reach (see below the table), as for one that does not exist |
| `PUT /api/v1/admin/organizations/:id/sales-channels` | admin (`customers:manage`) | Replace the assigned channels (`{ salesChannelIds }`, at least one); `404 NOT_FOUND` outside a sales representative's reach, as for the read |
| `GET /api/v1/admin/organizations/:id` | admin | Org + member roster (`updatedAt`, members include `lastLoginAt` and `organizationRole`; `predefinedRoles` names the Administrator and Member roles) |
| `PATCH /api/v1/admin/organizations/:id` | admin | Update name / `vatStatus` / `orderConfirmationEmails` / `fulfilmentStrategy` (with `fulfilmentStrategyWarehouseOrder`) and merge custom-field values (`customFieldValues`); optional `expectedUpdatedAt` → `409 VERSION_CONFLICT` when stale. **`status` is refused** with `400 VALIDATION_ERROR` at `status`, and nothing in the request is written: the status changes only through `POST …/approve`, `…/reject`, `…/block` and `…/unblock`. One audit entry, `organization.admin_patch`, written with the change: the status (as context; the PATCH never changes it), VAT and fulfilment-strategy codes before and after, and the names of the changed fields (`changedFields`) and custom fields (`changedCustomFields`) — never the name, the order-confirmation e-mails or a custom-field value |
| `DELETE /api/v1/admin/organizations/:id` | admin (`customers:manage`) | Soft-delete (`204`); refused `409 ORGANIZATION_HAS_CHILDREN` while it has a sub-organization (see *Organization hierarchy*) |
| `GET /api/v1/admin/organizations/:id/history` | admin (`customers:read` or `customers:manage`) | The Organization's change history, newest first (`?limit&cursor`), with values (see *The change history* below). `404 NOT_FOUND` outside a sales representative's reach, as for an Organization that does not exist; answered for a merged one |
| `GET /api/v1/admin/organizations/:id/addresses` | admin | The Organization's address book |
| `POST /api/v1/admin/organizations/:id/addresses` · `PATCH/DELETE .../:addressId` | admin (`customers:manage`) | Add, change or remove an address (see *Editing addresses in the admin panel* in the Addresses documentation) |
| `POST /api/v1/admin/organizations/:id/members/invite` | admin | Invite by email (`{ email, roleId? }`, Member by default; platform-scope) |
| `POST /api/v1/admin/organizations/:id/members` | admin | Direct-create member with password (`roleId?`, Member by default) and the account's custom-field values (`customFieldValues`). `extensions`, per module id, is handed to `customer_account.create` unchanged; a key no present hook module claims answers `422 COMMAND_EXTENSION_UNCLAIMED` and nobody is created |
| `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/role` | admin | Assign a role (`{ roleId, expectedUpdatedAt? }`) |
| `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId/rollup` | admin | Turn the member's roll-up across descendants on or off (`{ subtreeRollupEnabled, expectedUpdatedAt? }`) |
| `PATCH /api/v1/admin/organizations/:id/members/:customerAccountId` | admin | Edit a member's `firstName`, `lastName` or `email` (at least one; `expectedUpdatedAt?` → `409 VERSION_CONFLICT` when stale). `extensions`, per module id, is handed to `customer_account.update_profile` unchanged; a key no present hook module claims answers `422 COMMAND_EXTENSION_UNCLAIMED` and nothing is written |
| `DELETE /api/v1/admin/organizations/:id/members/:customerAccountId` | admin | Soft-remove member (last-administrator guard); the member is told by e-mail ([Removing a member](#member-removed)) |
| `POST /api/v1/admin/organizations/:id/recover-admin-access` | admin | Break-glass — give an existing member the Administrator role |

**Editing a member's profile: the server-enforced rules.** The Organization page's *Add member*
(create the account now) and *Edit member* dialogs edit `email`, `firstName` and `lastName` of the
`customer_account` field set. They are not a declared form, so they read the rules a deployment sets
on those fields from the effective forms' field-set rules (issue #2115). A field whose
`writePermission` the operator lacks is shown read-only. Validation a deployment narrowed, and a
`requiredWhen` that reads only these three fields, are checked before saving, with the same
sentences as the server's refusal. Creating an account writes all three fields, so when one of them
is read-only the dialog refuses the create and says why under that field. Sending an invitation
creates no account, and these rules do not apply to it. The server still enforces every rule on
save, including a `requiredWhen` that reads another field. A refusal is shown under the field it
concerns (`403 FIELD_WRITE_FORBIDDEN`, `422 FIELD_RULE_VIOLATION` or a request validation detail),
and the response's message is shown below the form. Presentation overrides that a deployment or the
operator's form layout sets on forms (label, help, order, read-only, hidden) do not apply to these
dialogs.

**Which Organizations a sales representative reaches.** There is one rule, and every admin surface applies it: a sales representative reaches every Organization that is **not governed by another representative**. An Organization is governed by its own assignments; with `organizations:rollup`, by the nearest Organization on its ancestor-or-self chain that carries any assignment. So a representative reaches the Organizations assigned to them (with roll-up, the subtree below them, minus any branch assigned to somebody else), and every Organization no representative is assigned to — a registration awaiting approval, and every personal (B2C) Organization, which can never be assigned.

The same rule decides every surface: every `/api/v1/admin/organizations/:id` route (reads and writes, the nested ones included), the Organizations list and pickers, admin search, and every tenant-scoped read and write — members, customers, orders, invoices, carts, returns, quote requests and customer-level settings. An Organization outside the reach answers `404 NOT_FOUND`, exactly as one that does not exist, and is absent from every list; an unknown id answers the same for every admin. Any other admin role reaches every Organization. Until issue #305 the tenant-scoped reads followed only the assignments, so an unassigned Organization opened on its screen and showed no members or requests, while the list showed Organizations whose screen then answered `404`.

Configure **`SMTP_URL`** in the backend environment so outbound mail uses SMTP instead of the console logger.

## Entities

`Organization`, `OrganizationInvitation`, `EmailVerificationToken`, the
single-row `OrganizationTaxIdPolicy` (table `organization_tax_id_policy`) that
holds the installation's tax-ID scope, `OrganizationModerationEvaluation`
(table `organization_moderation_evaluations`): one row per applied evaluation
of the moderation policy, codes and ids only (see *Moderation policy* below), and
`OrganizationValueChange` (table `organization_value_changes`): the values before and after a
change, for the Organization's own history (see *The change history* below). A company Organization always has a tax
ID and a personal one never does; where a tax ID may repeat is decided by the
tax-ID scope and enforced by the database (see *Tax IDs* below).

## Events emitted

`organization.registered.v1`, `organization.verified.v1`,
`organization.status_changed.v1` (`{ organizationId, newStatus, previousStatus,
reason, notifyCustomer }`, after an approval, rejection, block or unblock;
`reason` is the operator's reason for a rejection or a block, `null` otherwise;
`notifyCustomer` says whether the customer is told — `true` for an approval and
for a rejection unless the caller turned the notice off, `false` for a block
and an unblock. This module's own subscriber sends the approval and rejection
e-mails from it, after the change commits),
`organization_role.permissions_changed.v1` (`{ organizationId, roleId, added,
removed }`, after a role's permissions change), `organization.converted_to_company.v1`
(`OrganizationConvertedToCompanyEvent`: `{ eventId, occurredAt, organizationId,
convertedAt }` — no name and no tax ID; dispatched once, after the conversion
commits), `organization.tax_id_changed.v1` (`OrganizationTaxIdChangedEvent`:
`{ eventId, occurredAt, organizationId, changedAt }` — neither the old nor the
new tax ID; dispatched once, after a tax-ID correction commits, and not for a
correction to the value already stored), `organization.tax_id_validation.resolved.v1`
(`OrganizationTaxIdValidationResolvedEvent`: `{ eventId, occurredAt,
organizationId, outcome }` — emitted after a tax-ID validation when the
Organization's previous outcome was `deferred`, the new one is not, and the
Organization is still pending; this module's own subscriber evaluates the
moderation policy again on it when at least one contributed rule takes part).

## Removing a member {#member-removed}

A company administrator removes a member on the storefront, and an operator on the
organization's page (**Members & roles**, *Remove*). Either way the customer
account is closed, and the member can no longer sign in.

The person is told by the `organization_member_removed` e-mail: that their access
to the company's account has ended and, where the account was closed, that it was.
It does not name who removed them and gives no reason. If the account owns an
active or pending newsletter subscription, the e-mail adds that it goes on, with
a link that ends it without signing in. If the person does not use the link,
nothing changes. While `newsletter` is off, the e-mail does not mention it.

- It goes out on the company's sales channel (as in *Verifying a customer's e-mail
  address*) and in the e-mail language of the account, about a minute after the
  removal.
- Only an address the account has verified gets it. A member whom an operator
  restored in the meantime gets nothing.
- Edit it under **Transactional emails** (*Member removed (customer)*, English and
  Polish), or switch it off there. **It is on in a new installation and off after
  an upgrade from a version without it.** There is no version of it outside the
  template.
- It is sent from the `organizations.member_removed` queue in the worker process,
  in at most five attempts. The job holds two ids, never the address or the link.
  Without Redis no e-mail is sent. A removal never waits for the e-mail or fails
  with it.
- A removal through `customerAccountCommandPort.removeMember` in an overlay sends
  no e-mail.

The operator's dialog also asks what should end with the account: with
`newsletter`, whether the member's subscription should. The question, the
permissions it needs and what it does are those of the dialog that deletes a
customer. The company administrator is not asked about the newsletter.

For module authors: the question is a contribution to the admin zone
`organization.member.remove.choices`, which hands it `{ customerId, saveSession }`.
`customerId` is the member's customer account, and `saveSession` is the dialog's
own: a choice staged with `useSaveParticipant` is written after the removal, and
not at all if the removal is refused. The dialog is `ConfirmWithChoicesDialog`
from `@endora-commerce/admin-kit/components`.

## Verifying a customer's e-mail address

A private customer gets the `customer_email_verification` e-mail:

- after registering on the storefront,
- on *Send again* beside the address on `/account`, which the page shows while the
  address is not verified,
- after an administrator changed the address, because the new one needs a proof
  of its own.

It goes out on the sales channel and in the language of the request. After an
administrator's change these are the channel the customer's organization
registered on, or else its only active channel or the default one, and the e-mail
language of the account. The wording is a template under
**Transactional emails**, in English and Polish; the e-mail cannot be switched
off, and without a template definition it falls back to a plain English message.
Its link opens `/verify`, where one button verifies the address; opening the page
alone verifies nothing. It works for 48 hours, or until a newer link is sent.
The delivery log keeps no link. A customer whose request to join
a company waits for the address gets the message about that request instead, with
a link of the same kind.

*Send again* is limited to 5 e-mails an hour for one account and for one
address, and 10 a day for one address. The answer is the same whether or not an e-mail goes out, and the page
says how long to wait.

The e-mail is sent from the `organizations.email_verification.request` queue in
the worker process, up to five times. A job carries the account, the sales
channel and the language, never the address, the token or the link.

A completed password reset verifies the address too, because its link was opened
in the same mailbox: the account is verified as by its verification link, and a
request to join a company that waits for the address is submitted. This covers
the customer's own reset and one an administrator started. An account is
recorded as verified once, with one `organization.verified.v1` event; a
verification link opened later still answers that the address is verified. A
reset link sets a password once and
works only while the account has the address it was sent to: once the account has
another one, the link is refused with `400 TOKEN_INVALID_OR_EXPIRED`, and the
page offers to send a new one.

**An unverified private customer can do everything a verified one can**: sign in,
order and use the account. Accounts that were unverified before this version get
no e-mail on their own; their owners use *Send again*. A first sign-in through an
external identity provider which has verified the address creates an account that
is verified already.

## Extension points

- **Verification dispatch** — the registration route sends the verification
  e-mail through the `email_verification` template when one is defined, and
  otherwise through the composed `emailMailer` (`EmailMailerPort`, the `email`
  module's); `SMTP_URL` (or `SMTP_HOST` + `SMTP_PORT`) decides whether that is
  SMTP or the console logger.
- **Asking for a verification** — `customerEmailVerificationPort.request({
  customerAccountId, salesChannelId, language })` queues the verification e-mail
  of an account that exists, after the caller's own write has committed. It is
  not limited: a route that lets a person ask counts first.
- **The channel of an e-mail** — `organizationMailChannelPort.mailChannelIdFor(organizationId)`
  answers the sales channel an e-mail to a customer is written on when no request names one: the
  channel the Organization registered on, while it is connected to it and the channel is active,
  else the only active channel it is connected to, else the default one.
- **The channel of an invitation** — a company administrator's invitation is for the sales channel
  they sent it on; one sent from the admin panel is for the company's own channel, by the rule above.
  The e-mail uses that channel's template and default language, and its link opens that channel's
  shop: its `sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`.
- **Password-reset dispatch** — the self-service reset request sends the
  `customer_password_reset` template, in the language of the request's sales
  channel, with a link to `/password-reset/confirm` on that channel's
  `sales_channels.storefront_url` (else `STOREFRONT_BASE_URL`). With no template
  definition it falls back to a plain English message through `emailMailer`. The
  e-mail cannot be switched off, because it is how a customer who forgot the
  password gets back into the account. The send runs in the worker process, from
  the `organizations.password_reset.request` queue: a job carries the folded
  address, the sales channel, the language and the storefront origin, never the
  token or the link, and is retried up to five times. A retry after a failed send
  mints a new token, which retires the unsent one; a job whose e-mail went out is
  never sent again. A request the limit refuses queues a `throttled` job on the
  same queue instead — at most one per address per delay — and the worker writes
  the `customer_account.authentication_throttled` audit log entry when an account
  has the address. A job stores no result, leaves Redis after an hour once
  completed and a day once failed, and fails at once, without the retries, when a
  module it needs is switched off; the worker's log lines name a job without the
  address it carries.
- **Last-admin guard** — codified in the `customer_accounts` Commands
  `customer-account-change-role.command.ts` and
  `customer-account-remove-member.command.ts`, and in this module's
  `organization-invitation-revoke.command.ts`; add new "must keep at least one
  admin" call sites there.
- **Server-side writes** — the published `organizationCommandPort`, the
  Organization's write port, for every operation an administrator performs on
  it (see *Server-side writes* below).
- **Declared extension columns** — `organizations` is an extensible table: an
  installed module package that depends on this module may declare its own
  `x_<moduleId>_*` columns on it, and the admin detail and list reads
  (`GET /api/v1/admin/organizations/:id`, `GET /api/v1/admin/organizations`)
  accept `?extensions=<moduleId>[,…]` and attach those values as `extensions`.
  Without the parameter the responses are unchanged. See *Declared extension
  columns* in the architecture guide.
- **Command hooks** — six Organization writes are declared hookable, so another
  module can take part in them inside their transaction (see *Hookable actions*
  below).
- **Moderation rules** — the policy point `organizations.moderation` decides
  whether a new Organization is approved automatically or waits for an
  operator; a deployment, or a package the deployment grants it, contributes
  rules to it (see *Moderation policy* below).
- **Rules on the organization fields, and the retention scrub** — a
  deployment's narrowed validation, conditional required-ness or write
  permission on the organization field set (`ORGANIZATION_FIELD_SET` in
  `@endora-commerce/contracts`) never refuses the retention sweep's scrub of a
  personal organization that has no live member. That scrub
  (`organization.anonymized`) is declared an **erasure**: it renames the
  organization *Deleted customer*, blanks the registered address lines and
  empties the order-confirmation recipients whatever rule is set on those
  fields. It runs on the Command Bus and writes one audit entry (constitution
  XV, `specs/193-admin-form-extensions/` T134). A scrubbed organization whose
  stored values break a rule added later stays as it is. A Command middleware
  that admits every action (`actions: '*'`) still runs on the scrub, and one
  that refuses it stops the sweep for that organization (issue #2161).

### Hookable actions

Another module — a deployment's overlay module or an installed package — may run
a `beforeCommit` command hook inside these writes, register it against the ref in
`ORGANIZATION_HOOKABLE_ACTIONS` (`@endora-commerce/contracts`), and must list
`organizations` in its manifest `dependencies`. The hook sees the write on the
uncommitted transaction, may write its own tables or run a Command through `ctx.run`, and
may refuse the write with a code of its own, which rolls the whole write back.
How hooks run, are ordered and are refused is on the *Command Bus* architecture
page.

| Action | Ref | Written by | Hook data |
| --- | --- | --- | --- |
| `organization.create` | `ORGANIZATION_HOOKABLE_ACTIONS.create` | `POST /api/v1/admin/organizations`, `organizationCommandPort.create` | `organization`, `salesChannelIds` |
| `organization.register` | `ORGANIZATION_HOOKABLE_ACTIONS.register` | `POST /api/v1/organizations/register` | `organization`, `customerAccountId`, `salesChannelId`, `registryLookupOutcome` |
| `organization.admin_patch` | `ORGANIZATION_HOOKABLE_ACTIONS.adminPatch` | `PATCH /api/v1/admin/organizations/:id` | `organization`, `changedFields`, `changedCustomFields` |
| `organization.set_custom_field_values` | `ORGANIZATION_HOOKABLE_ACTIONS.setCustomFieldValues` | `organizationCommandPort.setCustomFieldValues` | `organization`, `changedFields`, `changedCustomFields` |
| `organization.convert_to_company` | `ORGANIZATION_HOOKABLE_ACTIONS.convertToCompany` | `POST /api/v1/admin/organizations/:id/convert-to-company`, `organizationCommandPort.convertToCompany` | `organization`, `organizationId`, `status`, `vatStatus`, `changedFields`, `approvalStamped` |
| `organization.tax_id.change` | `ORGANIZATION_HOOKABLE_ACTIONS.changeTaxId` | `POST /api/v1/admin/organizations/:id/change-tax-id`, `organizationCommandPort.changeTaxId` | `organizationId`, `changedFields`, `vatValidationReset` |

All six offer both phases. An `afterCommit` handler is delivered through the
platform's outbox after the write commits, at least once and in a context pinned
to the Organization; its `data` carries ids and codes only — `organizationId`,
plus `customerAccountId` and `status` on registration, `status` on create,
`changedFields` / `changedCustomFields` on the two updates, `status` and
`changedFields` on a conversion, and `changedFields` on a tax-ID correction. A
hook's noted changes appear in the Organization's single audit entry as names,
under `extensions.<moduleId>.changedFields`. The registration hook never sees
the e-mail verification token. The conversion's hooks are also handed the
converted Organization (`organization`, its after-state), so the tax ID, the name
and the address now reach its `beforeCommit` hooks, as they already reach
`admin_patch`'s; its outbox data stays ids, codes and field names. The tax-ID
correction's hooks are handed ids, codes and field names only — never the tax ID. A
tax-ID correction to the same value changes nothing, and its hooks still run
with an empty `changedFields`: no audit entry is recorded and no `afterCommit`
handler is told unless a hook noted a write, and then the one entry names only the hook's fields. Extension input
(`extensions`) can be passed by server-side callers only, in the last argument
of every `organizationCommandPort` method — and no HTTP body carries it yet.
Moving an Organization in the hierarchy, moderation, restrictions and
sales-representative assignment are not declared hookable.

**A hook that has to see every change of the custom-field values registers on
both `organization.admin_patch` and `organization.set_custom_field_values`.**
The admin edit writes the values together with the other fields in one
`organization.admin_patch`; server-side code writes them alone through
`organizationCommandPort.setCustomFieldValues`.

## Server-side writes

Another module, an overlay module or an integration worker (an ERP or CRM
connector) writes an Organization through **`organizationCommandPort`**, the
Organization aggregate's write port, declared as `OrganizationCommandPort` in
`@endora-commerce/contracts`. It never writes this module's tables itself.
Resolve it per use with `lazyPort<OrganizationCommandPort>(ctx, 'organizationCommandPort')`,
with `organizations` in the calling module's manifest `dependencies`.

| Method | Audit action | What the admin does the same way |
| --- | --- | --- |
| `create(input, options?)` | `organization.create` | `POST /api/v1/admin/organizations` |
| `update(id, patch, options?)` | `organization.update` | — (identity and contact fields) |
| `setParent(id, { parentId }, options?)` | `organization.set_parent`, `organization.move` | `POST /api/v1/admin/organizations/:id/parent` |
| `approve(id, options?)` | `organization.approved` | `POST /api/v1/admin/organizations/:id/approve` |
| `reject(id, { reason, notifyCustomerEmail? }, options?)` | `organization.rejected` | `POST /api/v1/admin/organizations/:id/reject` |
| `block(id, { reason? }, options?)` | `organization.blocked` | `POST /api/v1/admin/organizations/:id/block` |
| `unblock(id, options?)` | `organization.unblocked` | `POST /api/v1/admin/organizations/:id/unblock` |
| `delete(id, options?)` | `organization.delete` | `DELETE /api/v1/admin/organizations/:id` |
| `setCustomFieldValues(id, merge, options?)` | `organization.set_custom_field_values` | — (the admin sends values with `PATCH`) |
| `convertToCompany(id, input, options?)` | `organization.convert_to_company` | `POST /api/v1/admin/organizations/:id/convert-to-company` |
| `changeTaxId(id, { taxId }, options?)` | `organization.tax_id.change` | `POST /api/v1/admin/organizations/:id/change-tax-id` |
| `setSalesChannels(id, { salesChannelIds }, options?)` | `organization.sales_channels.set` | `PUT /api/v1/admin/organizations/:id/sales-channels` |
| `setRestrictions(id, lists, options?)` | `organization.allow_lists_replace` | `PUT /api/v1/admin/organizations/:id/restrictions` |
| `patchRestriction(id, kind, { add?, remove? }, options?)` | `organization.allow_list_patch` | `PATCH /api/v1/admin/organizations/:id/restrictions/*` |
| `setCreditInheritanceMode(id, { mode }, options?)` | `organization.set_credit_mode` | `PUT /api/v1/admin/organizations/:id/credit-inheritance-mode` |
| `assignSalesRep(id, { adminUserId }, options?)` | `organization.sales_rep_assign` | `POST /api/v1/admin/organizations/:id/sales-reps` |
| `unassignSalesRep(id, { adminUserId }, options?)` | `organization.sales_rep_unassign` | `DELETE /api/v1/admin/organizations/:id/sales-reps/:adminUserId` |

**One write path.** Each method runs the same Command the admin endpoint runs,
built by the same factory, so the two cannot write differently: one audit entry
with the same state, and the same event. Approving and rejecting send the
customer's notice after the change commits, exactly as from the admin — the
notice is sent by this module's subscriber of `organization.status_changed.v1`,
so it also goes out when the approval runs inside another Command. Inputs are
the endpoints' request bodies without their `version`, validated with the same
limits, and refusals are the endpoints' errors with their codes
(`422 VALIDATION_FAILED` for an input outside them, `404 NOT_FOUND`,
`422 ORGANIZATION_STATUS_INVALID`, `409 VERSION_CONFLICT`, and each operation's
own). The one difference: `create` and `setSalesChannels` answer a sales
channel that does not exist with `422 UNKNOWN_SALES_CHANNEL`, where the admin
endpoints answer `422 VALIDATION_FAILED`.

**Who wrote it.** The actor is the ambient one, never a parameter: an
administrator inside an admin request, or under `withSystemScopeActingFor`; the
**system** actor under `withSystemScope` in a worker, which records no
administrator — an approval by the system stamps no approving administrator.
With no tenant context at all the write is refused before anything is stored.
The port checks no permission — the caller is the gate — so never resolve it
for a customer-facing route. The admin's own gates are not on the port either:
only a platform administrator may change the parent, the credit mode or the
sales representatives in the admin, and a sales representative reaches only
some Organizations; server code that acts for somebody applies those rules
itself.

**Options** (the last parameter of every method):

- `source` — a lower-case code naming the integration (`erp`, `erp.customer-master`,
  at most 64 characters), recorded as the audit entry's own `callerSource` beside the
  actor. It is what tells two integrations apart when both write as the system.
  Any other value is refused with `422 VALIDATION_FAILED` before anything is
  read or written.
- `expectedVersion` — the Organization's `version` you read; when it has moved
  on, the write is refused with `409 VERSION_CONFLICT` and the
  `currentVersion`. `update`, the four moderation methods and the two
  restriction methods honour it, as their admin endpoints check the version;
  without it they write over the version they read, and the status rules still
  apply (approving an Organization that is already active is refused). The other
  methods ignore it.
- `extensions` — input for the command hooks on the action (see *Hookable
  actions* above). A key no installed hook module claims is refused with
  `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written.

**Moderation.** `reject` needs a reason of 1 to 2000 characters; it is stored on
the Organization and sent in the notice, never written into the audit entry.
Pass `notifyCustomerEmail: false` when you tell the customer yourself. `block`
takes an optional reason and sends no notice; neither does `unblock`.

**Placing an Organization in the tree.** `setParent` with a parent id assigns
the first parent (`organization.set_parent`) or moves a branch to another
parent (`organization.move`); `parentId: null` detaches it to a root.

**Sales channels.** `setSalesChannels` replaces the whole set with the ids you
pass — at least one, each once; an inactive channel may be assigned. Besides
its own `organization.sales_channels.set` entry, one audit row is written per
channel added or removed, in the same transaction, and the Organization's
members are decided on the new set from their next request. Passing the set the
Organization already has changes and records nothing.

**Custom-field values alone.** `setCustomFieldValues` takes a `merge` — a
function from the current values to the new ones — and runs it inside its
Command. The module does not validate: call `CustomFieldValuePort.validateAndMerge`
inside the merge (see *Setting custom-field values from server-side code*
below). The admin edit, `organization.admin_patch`, which writes the fields and
the values together, is deliberately not on the port: `update` covers the
fields and `setCustomFieldValues` the values.

**Deliberately not offered:** members, invitations and roles (moving an account
is `membershipPort`'s); the tax-ID scope, a platform setting; VAT validation
runs, which are not a write of the Organization.

`organizations` cannot be switched off, so the port is always available.

### Creating and updating from a connector

A connector that synchronises an external customer master looks an
Organization up with `organizationDetailsPort.findByTaxId`, creates it with
`organizationCommandPort.create` and applies later changes with
`organizationCommandPort.update`. The narrow `organizationWritePort` and
`organizationCustomFieldWritePort` that did this before were removed in
0.114.0. `create` and `update` take `OrganizationWriteCreateInput` and
`OrganizationWriteUpdatePatch`:

- **`create`** runs the `organization.create` command, the same one as
  *New organization* in the admin, with the same checks: the name, tax ID and
  registered address within the form's limits, a country an operator has made
  available, at least one sales channel, bound in the same transaction, and
  the tax ID allowed in the active tax-ID scope. The tax ID is normalised before
  it is checked and stored. It also accepts a `legalName`, `customFieldValues`
  (validated with the administrator's rules) and a `parentId`, which creates the
  organization as a branch of that tree — in `per-tree-root` the branch may
  carry its head office's tax ID. The status is `active` or
  `pending_verification`.
- **`update`** runs the `organization.update` command over the name, legal
  name (`null` clears it), VAT status, registered address and
  order-confirmation e-mails. A key you leave out stays as it is, and any other
  key is refused — the tax ID in particular: a correction is
  `changeTaxId` (see *Correcting a tax ID* below). An update that changes
  nothing writes nothing and records nothing, so sending the same record again
  is safe.

Their refusals:

| Code | When |
| --- | --- |
| `422 VALIDATION_FAILED` | An input outside the limits above (an empty name, a tax ID that is not 8 to 32 characters once normalised, a country code that is not two letters, an empty or repeated channel list, an invalid e-mail), or an `update` key the port does not write |
| `409 DICTIONARY_ENTRY_NOT_FOUND` / `DICTIONARY_ENTRY_INACTIVE` | A country that is not available. On `update` it is checked only when the country changes |
| `409 ORGANIZATION_TAX_ID_EXISTS` | `create` with a tax ID the active scope does not allow. Deleted organizations count, so `findByTaxId` can answer `[]` and `create` still refuse |
| `422 ORGANIZATION_TAX_ID_INVALID` | `create` with a Polish tax ID whose last digit does not match (see *The check digit of a Polish tax ID* below) |
| `422 UNKNOWN_SALES_CHANNEL` | `create` naming a channel that does not exist |
| `422 CUSTOM_FIELD_VALUE_INVALID` | `create` with custom-field values the administrator's rules refuse |
| `422 ORGANIZATION_TREE_INVALID` | `create` under a parent at the maximum tree depth |
| `404 NOT_FOUND` | `create` under a parent that does not exist or was deleted; `update` of an Organization that does not exist or was deleted |
| `409 VERSION_CONFLICT` | `update` with an `expectedVersion` the Organization has moved past |
| `409 ORGANIZATION_WRITE_CONTENDED` | A concurrent change to organizations held a lock; retry |

## Sales channels

An Organization's members may sign in to and shop in exactly the stores whose sales channels are assigned to the Organization. No assignment means no access; an Organization always keeps at least one.

- **Sign-in.** A member whose Organization is not assigned to the store they sign in on is refused with `403 SALES_CHANNEL_NOT_PERMITTED` — *"This account does not have access to this store."* — after the password is checked and before a second factor is asked for or a session is created. Signing in with an external identity provider is refused the same way and lands back on the store's sign-in page with that message. A wrong password is still answered `401` first, so the refusal says nothing about assignments to someone without the password.
- **Signed in when access is removed.** The member's next page on that store shows a *No access to this store* screen listing the stores they can use, with a sign-out button.

### Who gets which channel

| How the Organization is created | Channels assigned |
| --- | --- |
| Business registration on a storefront (`POST /api/v1/organizations/register`) | exactly the channel of the store it registered on — also on a store closed to anonymous visitors, where moderation decides whether the business gets in |
| Individual (B2C) self-registration (personal organization) | exactly the channel of the store it registered on; refused on a store closed to anonymous visitors |
| *New organization* in the admin | the channels chosen on the form |
| Another module, through `organizationCommandPort.create` | the channels it names |
| Anything else — sign-in with an external identity provider that provisions a new account, imports, demo data | the system-default channel |

Accepting an invitation adds a member to an existing Organization and changes none of its channels.

When this rule was introduced, every existing Organization was assigned the system-default channel and every channel it already had orders on.

### In the admin

- **Sales channels panel** — on an Organization's page, its heading badged *Applies immediately*. With `customers:manage` it is a list of checkboxes, one per channel, and each tick or untick is saved the moment it is made — there is no Save of its own, and it is not part of the page's Save. While a change is being saved the panel says so (*"Adding Trade…"*) and takes no other change until it is done; a change that could not be saved puts the checkbox back and says why. Without `customers:manage` it is a read-only list. Inactive channels are marked *(inactive)* and the system-default channel is badged. Unticking the last channel is refused: *"An organization must be assigned at least one sales channel."* Removing a channel asks no confirmation: ticking it again restores it. Each change writes one audit entry on the Organization (`organization.sales_channels.set`) and one audit row per channel added or removed. A change applies at once on the server that saved it and on every other server within 30 seconds.
- **New organization** — a button on the Organizations list and an action in the command palette (⌘K / Ctrl+K), both shown with `customers:manage`. The form asks for the name, tax ID, registered address, status (*Active* or *Pending verification*) and the sales channels, with the system-default channel pre-selected. A platform administrator (not a sales representative) also gets an optional *parent organization*, which creates the Organization as a branch of it; once a parent is chosen, the tax-ID field notes that a branch may use its head office's tax ID when the tax-ID scope is *One tree per tax ID*. The creation is one audited command; the new Organization's page opens when it is saved. Members are invited from that page once the Organization exists.
- **Fetch company data** — a button beside the tax ID on *New organization*. It asks the public company registries what they know about the tax ID — GUS REGON and the VAT White List for a Polish NIP, VIES for another EU VAT number, as the registration lookup does — and fills the name and the registered address. It fills **only the fields that are still empty, or still hold what an earlier fetch put there** — so fetching again after correcting the tax ID replaces the first company's data, and a field the first company had and the second has not is emptied. A fetch for another tax ID that finds nothing — not found, not valid, or no answer — empties what the previous fetch filled too, and says which fields it emptied; a fetch for the same tax ID that gets no answer leaves them. A value typed by hand is kept, and the message under the field names the fields it filled, the ones it kept because they differ from the registry's, and the ones it could not fill, so the operator can correct them. A field a form override hides or makes read-only is never filled. Editing the tax ID or the country clears the message. The button never saves the form. The country comes from the *Country* field, or from an EU prefix the tax ID starts with (`DE123456789`); with neither, the button asks for the country first, and when the prefix names another country than the one typed it asks the operator to make them agree. When the registry does not know the tax ID, the tax ID is not valid for the country, no registry serves the country, or the registry does not answer — which includes a Polish NIP while *Registration — registries for Polish NIPs* is *GUS REGON only* and no GUS credential is set up — the message says so and the form stays as typed. It works whatever the storefront's *Registration — company registry lookup* switch says, and shares that lookup's cache. Operators' fetches together may use **a third** of each registry's platform-wide budget — 20 of the VAT White List's 60 lookups a day — so registrations on the storefront keep the rest; past that share a fetch says the registry did not answer, and an answer a spent share may have shaped — no answer, or one registry missing from it — is not kept in the cache, so the next registration of that tax ID asks the registries itself. Each administrator may also fetch 30 times per 10 minutes.

## Commercial party and moderation

Organization is a first-class commercial party. This section describes
the runtime surface.

### Lifecycle status (`pending_verification` → `active` → `blocked` / `rejected`)

Every newly-registered Organization starts in `pending_verification`. The
moderation policy (below), whose default rule is the platform-wide setting
`organizations.moderation.mode` (`manual` / `auto`), decides whether it is
approved automatically or waits for an administrator before it can transact. While the status is anything other than
`active`, the platform refuses Order placement, RFQ submission, and
cart-line addition with HTTP 423.

Each transition — approve, reject, block, unblock — is one Command:
`organization.approved`, `organization.rejected`, `organization.blocked` and
`organization.unblocked`. The status change and its audit entry are written
in one transaction, and the entry names whoever acted: the administrator, or
nobody for an approval the moderation policy makes (the `system` actor, with
`callerSource: 'organizations.moderation'` on the entry). The `organization.status_changed.v1` event is sent once the change
has committed, and never for one that was refused or rolled back. The
customer's approval or rejection e-mail follows the commit, and a message
that cannot be sent does not undo the transition.

The e-mail is written in the language recorded on the buyer's account, with the
template of the sales channel the company registered on
(`organizations.registered_sales_channel_id`). When the company is no longer
connected to that channel, or the channel is not active or was deleted, the only
active channel it is connected to is used, and with none or several the default one. The
same goes for a company registered before 0.117.0, which has no such record. An account with no
recorded language, or with one that channel does not offer, gets the channel's default
language. The e-mail that verifies an address follows the same rule.

The legacy `suspended` status was renamed to `blocked` by migration
`20260611T140349_organizations_consolidation.ts`, which writes an explanatory
`blocked_reason` on every remapped row (it writes no audit-log entry).

Admin endpoints:

| Verb + Path | Purpose |
| --- | --- |
| `POST /api/v1/admin/organizations/:id/approve` | Transition `pending_verification` → `active` |
| `POST /api/v1/admin/organizations/:id/reject` | Transition `pending_verification` → `rejected` (terminal) |
| `POST /api/v1/admin/organizations/:id/block` | Transition `active` → `blocked` (operator lever) |
| `POST /api/v1/admin/organizations/:id/unblock` | Transition `blocked` → `active` |

Every body carries `expectedVersion: number` (optimistic-lock token from
the `organizations.version` column) and is wrapped in
`em.transactional`. A stale `expectedVersion` returns `409
VERSION_CONFLICT` with the `currentVersion` in the body. A status guard
violation (e.g. approving an already-active org) returns `422
ORGANIZATION_STATUS_INVALID` with `details.currentStatus` and
`details.requiredStatus`, and their labels in the reader's language as
`currentStatusLabel` and `requiredStatusLabel`, which the sentence names
(issue #629; until then it was `422 VALIDATION_FAILED`).

Customer-side gate: the storefront receives the localized
"why-you-can't-transact" message via `GET /api/v1/me`'s
`organization.canTransact` + `organization.moderationMessage` fields.
The message, like the checkout preflight's 423 `reason`, is written in
the language the response is answered in (the storefront's
`Accept-Language`, else the sales channel's default language), from
the `moderation.*` keys of this module's bundle.
The cart and checkout pages render `<OrganizationModerationBanner>`
above the form when `canTransact === false`.

### Moderation policy

Whether a new Organization is approved automatically is a **policy point**,
`organizations.moderation` (`specs/188-policy-points/`; the mechanism is
described in *Policy points* in the kernel guide). It is evaluated after a
self-registration commits, and again when a pending Organization's `deferred`
registry lookup resolves, automatically or with **Validate now** — that second
evaluation is recorded and applied only when at least one contributed rule
takes part, so with none a resolved lookup changes nothing, as before.
Otherwise the setting alone would approve an Organization registered under
`manual` once the setting became `auto`. When a contributed rule does take
part, the re-evaluation is a fresh decision under the **current** setting: an
Organization still pending from `manual` can then be approved if the setting is
now `auto` and no rule holds — for instance when your rule always approves.

- **The default rule is the setting.** `auto` approves (reason `mode_auto`),
  `manual` holds (`mode_manual`), and a setting that cannot be read holds
  (`default_unreadable`).
- **Contributed rules are evaluated beside it.** Each answers `approve` or
  `hold`, with one reason code it declared. The rules are independent of each
  other, and their order does not matter.
- **Hold wins.** One `hold` holds the Organization, whatever the other rules
  say; the decision carries the reasons of every rule that held. An approval
  carries the reasons of every rule that approved.
- **Nothing rejects.** There is no `reject` verdict. Rejecting is an
  operator's decision, as before.
- **A failing rule holds.** A rule that throws, takes longer than its 5-second
  budget, or answers outside its contract counts as `hold`, with the reason
  `participant_failed` naming the rule. The evaluation runs before the
  storefront registration answers, so a slow rule can add up to its 5-second
  budget to the registration.
- **`manual` never approves.** Because hold wins and `manual` holds, no
  contributed rule can approve an Organization under `manual`. To approve
  automatically *with exceptions*, set `auto` and write each exception as a
  rule that holds. A rule that approves is "no objection, for this reason":
  its code is recorded, and it never overrides a hold.
- **A switched-off module's rules are skipped**, and listed as skipped on the
  evaluation. Switching it back on needs no restart.

**What is recorded.** The decision is applied by one Command,
`organization.moderation.record_evaluation`, which runs as the `system` actor.
It writes one `organization_moderation_evaluations` row and one audit entry —
the trigger, the verdict, the reasons, and the failed and skipped rules, as
codes and module ids, never a name, a tax ID or an e-mail — and on `approve`
runs the approve Command as its child, in the same transaction, with
`callerSource: 'organizations.moderation'`. The approval e-mail and
`organization.status_changed.v1` follow the commit, as for an administrator's
approval. If the Organization changed while the rules were deciding — an
administrator approved or rejected it, or anything else moved its version —
nothing is written and the Organization stays as the administrator left it.
With no contributed rule, outcomes, e-mails and events are the same as before
this policy existed; the evaluation row and its audit entry are the only
additions. Organizations registered earlier have no evaluation.

**Reasons in the queue.** The palette action *Moderation queue* opens
`/organizations/moderation`: the Organizations list filtered to
`pending_verification` (the list also reads `?status=` as its first filter),
with a *Waiting because* column — the first reason and how many more, every
reason behind the ⓘ button. The Organization page shows the latest
evaluation (verdict, trigger and time, reasons, failed and skipped rules) and
the earlier ones; "No automatic evaluation" for an Organization none was
recorded for. Each reason is labelled in the reader's language from the
bundle of the module that emitted the code, under
`organizations.moderation.reason.<code>`; a code with no label is shown as the
code.

#### Writing a rule

A rule lives in your own module — an overlay module of your deployment, or a
module package. It reads the input it is handed and, if it needs to, its own
module's tables; it never writes, emits an event or runs a Command (each is
refused inside a rule). Declare it in the manifest, register it in code,
label its codes, and test it against the real point.

```ts
// manifest.ts
policyContributions: [
  {
    point: 'organizations.moderation',
    id: 'domains',
    reasonCodes: ['no_objection', 'domain_listed'],
    reason: 'Holds a registration whose first account e-mail domain is on our review list.',
  },
],
```

```ts
// backend.ts
import { ORGANIZATION_POLICY_POINTS } from '@endora-commerce/contracts';

ctx.policyParticipants([
  {
    id: 'domains',
    point: ORGANIZATION_POLICY_POINTS.moderation,
    decide: (input) =>
      REVIEW_LIST.has(input.firstAccountEmailDomain ?? '')
        ? { verdict: 'hold', reasonCode: 'domain_listed' }
        : { verdict: 'approve', reasonCode: 'no_objection' },
  },
]);
```

```json
// i18n/en.json (and the same keys in pl.json)
{
  "organizations.moderation.reason.no_objection": "No objection from our rules",
  "organizations.moderation.reason.domain_listed": "The e-mail domain is on the review list"
}
```

A rule receives the Organization's id, whether it is personal, its country,
its normalised tax ID, its registration sales channel, the registry lookup's
outcome and provider, the domain (never the address) of its first
Administrator's e-mail, and the trigger. It runs under a system scope, so a
rule that reads its own tables must constrain them by the Organization id it
was given. A rule that calls an outside service passes `ctx.signal` on: it is
aborted when the 5-second budget is spent.

Test the rule with `expectPolicyParticipantConformance` from
`@endora-commerce/test-kit/policies`, which runs it against this module's real
schemas and combiner, with and without the rule, and checks your English and
Polish labels. The example deployment's `moderation_policy_fixture`
(`backend/src/apps/example/modules/moderation_policy_fixture/`) is the worked
example: two rules, their bundles, and their conformance test.

#### Granting a third-party package's rule

A rule shipped by an installed third-party package takes part only when the
deployment grants that package the point, in its committed
`backend/src/apps/<deployment>/divergence.ts`:

```ts
policyParticipantGrants: {
  'organizations.moderation': [
    {
      moduleId: 'acme_vendor_rules',
      packageName: '@acme/endora-vendor-rules',
      reason: 'The vendor rule list is reviewed and pinned by this deployment.',
    },
  ],
},
```

Without the grant the platform refuses to start and names the field. Granted,
the package's rules are peers of every other rule: their `hold` holds, their
`approve` overrides no one's `hold`, and their failure holds with
`participant_failed`. The grant is listed in the deployment's divergence
report. A stale grant — the package uninstalled, or no longer contributing —
also refuses the start, until the entry is removed.

### Admin notifications

A small `admin_notifications` module owns the bell surface. On every
new Organization registration, `OrgRegistrationNotifier` writes one
broadcast notification (`audience='all_admins'`,
`kind='organization.registered'`) and dispatches one e-mail per entry
in the `organizations.notifications.new_registration_recipients`
setting. The bell polls every 30 s via
`GET /api/v1/admin/notifications`.

The bell entry carries English text and the `notifications.newRegistration.*`
keys of this module's bundle, so each administrator reads it in their own
language. The e-mail goes through the `new_org_registration` template when
one is defined; otherwise the module composes it itself, from the same
bundle, in the default language of the system-default sales channel while
that language is enabled on the **Languages** screen, and in English
otherwise. It links to the organization in the admin panel at the address in
`ADMIN_BASE_URL` (template variable `adminUrl`); while that is not set, the
e-mail has no link.

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/admin/notifications` | Paged feed, per-admin `isRead` resolution |
| `POST /api/v1/admin/notifications/:id/read` | Mark one entry read |
| `POST /api/v1/admin/notifications/mark-all-read` | Mark every visible entry read |

### Per-organization commercial scoping

Three allow-list bridges control what an Organization may use at
checkout:

- `organization_payment_methods` (pivot: `(organization_id, payment_method_id)`)
- `organization_delivery_methods` (pivot: `(organization_id, delivery_method_id)`)
- `organization_warehouses` (pivot: `(organization_id, warehouse_id)`)

**Empty list ⇒ platform defaults apply.** A non-empty list filters the
storefront `GET /api/v1/payment-methods`, `GET /api/v1/delivery-methods`,
and inventory stock-figure endpoints intersected with the caller's
Organization assignment.

The payment and delivery lists also bind **order placement**: an order for the
Organization that names a method outside a non-empty list is refused with
`400 VALIDATION_FAILED` on every surface that places or previews one —
storefront checkout, admin create on a customer's behalf, the API-key intake —
and one-click buy is not offered while a default method is excluded. The
refusal codes are in the `orders` module, *Method allow-lists at placement*.

The warehouse list binds the order too. An order for the Organization takes its
stock only from the warehouses of the order's sales channel that are on a
non-empty list, whoever places it: the storefront checkout, one-click buy, an
accepted quote, an administrator on the customer's behalf, the API-key intake.
There is no exemption for administrators, as with the two method lists. The
product page counts the same warehouses.

- A list that names none of the channel's warehouses leaves nothing that tracks
  stock to order there, a backorder included. The *Assigned warehouses* list on
  the Organization's page warns about each such channel, before you save.
- A product whose stock is not managed is sold as before.
- A backorder is recorded against the first choice among the assigned
  warehouses, and the fulfilment strategy *Defined order* passes over the others.
- Orders already placed keep their reservations. A quote accepted before the
  list was set follows it when it is ordered.

See the `inventory` module, *Which warehouses an order takes stock from*.

Admin endpoints:

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/admin/organizations/:id/restrictions` | Read all three allow-lists + the org's `version` |
| `PUT /api/v1/admin/organizations/:id/restrictions` | Atomic replace of all three |
| `PATCH .../restrictions/payment-methods` | Surgical `{ add?, remove? }` |
| `PATCH .../restrictions/delivery-methods` | Same |
| `PATCH .../restrictions/warehouses` | Same |

Storefront preflight:

| Verb + Path | Purpose |
| --- | --- |
| `POST /api/v1/storefront/checkout/preflight` | Returns `{ canTransact, allowedPaymentMethodIds, allowedDeliveryMethodIds, assignedWarehouseIds }` or 423 when the org cannot transact |

### Effective price books + promotion targeting

The admin Organization detail page lists, read-only, the **price books that
apply to the Organization** right now: books whose audience names the
Organization itself, books naming one of its parent organizations (inherited
along the hierarchy), and books for its customer group. Each is tagged with how
it reaches the Organization — `direct_organization_match`,
`ancestor_organization_match` or `customer_group_match` — and books for everyone
are not listed. Which of them wins for a given product is the price precedence
of the `price_lists` module; the **Explain a price for this organization** link
on the same page opens the price explainer for it.

For developers: `OrganizationEffectivePriceListsService.listApplicable(orgId)`
asks `price_lists` through `PriceListReadPort.listForOrganization({
organizationChain, customerGroupId })` (container `priceListReadPort`), passing
the Organization's chain nearest first and its own customer group. The answer
is surfaced at `GET /api/v1/admin/organizations/:id/applicable-price-lists`.
With `price_lists` absent the call refuses rather than answering with an empty
list. The reasons `sales_channel_inheritance` and `segment_rule_match` are no
longer produced.

Promotions: when a promotion targets a specific Organization
(`promotions.organization_id` is set), the platform applies the rule
only when the cart's Organization is `active`. The check is wired
through `PromotionService`'s required `resolveOrganizationStatus`
constructor argument, which the `promotions` module wires to
`organizationReadPort.loadEffectiveOrganization`.

### Sales-rep ownership

`organization_sales_rep_assignments` (pivot: `(organization_id,
admin_user_id)`) binds sales reps to organizations. When the
caller's admin role is `sales_representative`, every admin surface is
confined to the Organizations the rep reaches (see *Which Organizations
a sales representative reaches*): the tenant scope of every admin request
is "every Organization except those governed by another representative",
computed once per request from this table and from
`organization_reach_governor`, which holds each Organization's nearest
assigned ancestor-or-self and is kept current inside the transaction of
every write that can change it. Nothing is cached. Platform admins see
everything.

Three endpoints maintain the relation, and this module owns and
registers all three:

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/admin/organizations/:id/sales-reps` | List the reps assigned to an organization. `404 NOT_FOUND` for an organization outside a sales representative's reach (see *Which Organizations a sales representative reaches*), as for one that does not exist. |
| `POST /api/v1/admin/organizations/:id/sales-reps` | Assign a rep. A personal organization is refused `422 ORGANIZATION_PERSONAL` (token `sales_rep`, `details.organizationId`, `organizationName`). |
| `DELETE /api/v1/admin/organizations/:id/sales-reps/:adminUserId` | Remove an assignment. |

They are gated by `organizations:assign-sales-rep`. Until 2026-08 they
were registered by the quote-requests module and gated by
`rfqs:handle`, which meant switching quote requests off also removed
the ability to assign a sales representative — and the code gating
the screen disappeared from the roles matrix with it. Assigning a rep
qualifies an organization, so it belongs here, with a code this
module declares. The one endpoint that stayed behind is the reverse
listing, `GET /api/v1/admin/sales-reps/:adminUserId/organizations`:
it reports how many quote requests are open per organization, which
is that module's fact.

Other modules read the relation through this module's
`organizationSalesRepScopePort`, never by querying the pivot.

### VAT-ID / NIP validation

Two production HTTP clients implement the `VatValidator` port:

- `ViesClient` → `POST` against the VIES REST endpoint
  (`/check-vat-number`). 5-second timeout; single abort on network
  error.
- `MinisterstwoFinansowClient` → `GET` against `wykazpodatnikowvat.mf.gov.pl/api/search/nip/{nip}`.
  In-process 10-rps throttle; 7-day cache key on `(nip, today)` is
  baked into the service-side `OrganizationTaxIdValidation` history
  (one row per attempt).

`OrganizationTaxIdValidationService` auto-picks the provider per
tax-id prefix (Polish 10-digit → MF; other ISO-2 prefix → VIES;
anything else → format-only). When `applyAutoFill=true` AND the
result is `validated`, the org's `legalName` is updated and `version`
bumps so the next admin edit honors the optimistic-lock.

All adapters degrade safely on provider outage:
`outcome: 'deferred'`. The org save never fails because of a
third-party hiccup.

#### When the registry does not answer {#tax-id-retry}

A lookup that ends `deferred` is repeated automatically, after 5 minutes,
30 minutes, 2 hours and 12 hours, each counted from the attempt before. *Not
registered* is an answer and is not repeated. The VAT validation panel on the
**Tax** tab says when the next attempt is and which one it is; its history shows
such an attempt with the origin *Automatic*. After the last attempt, and in any
case 72 hours after the first lookup, the panel says that the automatic checks
have ended and how many attempts were made: use **Validate now**. Time during
which the module or the worker was off counts towards the 72 hours.

- **A Polish number is not asked about again** while the setting
  *Registration — registries for Polish NIPs* is **GUS REGON only**: that setting excludes the White List, and GUS does not say whether a
  company pays VAT.
- **No attempt is used up** while VIES reports the company's country as
  unavailable or answers that it is unavailable or too busy (looked at again
  after 30 minutes), while the White List is under
  maintenance (the same) or its daily limit is reached (after midnight, Warsaw
  time), or while the platform's own budget for that registry is spent (when the
  next hour, or for the White List the next day, begins).
- **The registries get little of it:** one call at a time, at most 20
  Organizations every 5 minutes, and at most a third of the registration
  lookup's budget (*Limits and caching*, below), which includes it. An
  automatic attempt waits 10 seconds for an answer.
- **An operator goes first.** Approving, rejecting, blocking or editing the
  Organization, or correcting its tax ID, ends the automatic attempts, and an
  answer that arrives afterwards is not stored. **Validate now** ends them too
  when the registry answers, and starts them again when it does not. An
  automatic approval does not end them: the tax ID is still unverified.
- **Nothing is filled in.** An automatic attempt stores the outcome, never the
  company name. For an Organization that is still pending, an answer has the
  moderation policy evaluated again, as above.

The times and limits are constants (`registry-lookup/retry-schedule.ts`), not
settings. The admin API answers the state as `vatValidation.retry` of the
Organization.

| Verb + Path | Purpose |
| --- | --- |
| `POST /api/v1/admin/organizations/:id/vat-validations` | Trigger one validation attempt (`providerHint`, `applyAutoFill`) |
| `GET /api/v1/admin/organizations/:id/vat-validations` | History list, newest first |

Every history item says where it came from: `origin: 'admin'` for "Validate
now", `'registration'` for the snapshot a self-registration carried (see
below). A registration row also carries `registryDetails`, `submittedValues`
and `divergence`; an administrator's row has `null` in all three. The shape is
`organizationTaxIdValidationRecordSchema` in `@endora-commerce/contracts`.

### Self-registration is all or nothing

A business registering on the storefront creates five things at once: the
Organization (in `pending_verification`), its sales-channel binding, its first
user — the Organization's *Administrator* — the registry-lookup snapshot when
the buyer used the lookup, and the e-mail verification token. They are written
in **one transaction**: either all of them exist afterwards, or none does. A
registration that fails at any step — an e-mail address another registration
took a moment earlier, a database error, a crash — leaves no Organization
without an administrator behind, so the buyer can simply try again with the
same tax ID.

The checks that write nothing run first, before anything is written: the
country, whether the e-mail address is already registered, the custom-field
values, whether the tax ID is already registered, and the registry ticket. The
password is hashed before the transaction too. `organization.registered.v1` and
`customer_account.created.v1` are dispatched once each, after the registration
committed.

For a developer: the write is the `organization.register` Command
(`commands/register-organization.command.ts`), run through the Command Bus.
The first account is `customer_accounts`' `customer_account.create`, prepared
through `customerAccountMemberCommandPort` and run as a **child** Command
through `ctx.run`.

### One reply for every tax ID {#one-reply-for-every-tax-id}

`POST /api/v1/organizations/register` answers **`202 { outcome: 'registration_received' }`**
whatever the tax ID: a new one, one that belongs to a company the store lets the registrant ask
to join, or one that belongs to a business account they cannot join. The status, the body and
the headers are the same in all three cases, so the reply never says whether a tax ID has an
account in the store. What happened is sent to the submitted e-mail address:

| The tax ID | What is written | The e-mail (code) |
| --- | --- | --- |
| Has no account | The Organization and its first user | *Verify your email — …* (`email_verification`) |
| Belongs to a company, and `organizations.registration.conflict_policy` is `join_request` | The registrant's own account and a join request (see *Join requests*) | *Confirm your email to send your request to join …* (`organization_join_request_email_confirmation`) |
| Belongs to a company the registrant cannot ask to join — the policy is `refuse`, the tax ID matches more than one company, the company has had its daily limit of join requests, or it changed while the registration ran | Nothing | *Your registration of …* (`organization_registration_tax_id_registered`), which says the business already has an account and asks the registrant to contact the company's administrator |

All three are transactional e-mails an operator edits on the **Transactional emails** screen, in
English and Polish, and none can be switched off: each is the registrant's only answer. The
storefront shows one *Check your e-mail* page after every registration.

The refusals that do not depend on the tax ID are unchanged and are checked first, in the same
order for every tax ID: `422` for a request or custom-field value that is not valid (both the
organization's and the first user's fields are checked, even when no company is created) and
`409 EMAIL_ALREADY_REGISTERED` for an e-mail address that already has an account. Every value of
the request is checked before the address is. The reply no
longer carries `organization`, `customerAccount`, `emailVerificationSent` or
`emailConfirmationSent`, and it is never `201`, `409 ORGANIZATION_TAX_ID_EXISTS`,
`429 ORGANIZATION_JOIN_REQUEST_LIMIT` or `409 REGISTRATION_CONFLICT_CHANGED`. An API client that
needs the new Organization reads it after the registrant has verified the address and signed in,
from `GET /api/v1/me`.

### Registry lookup at registration

A business registering on the storefront can fetch its company data from the
public registry by tax ID, and the registration form is pre-filled with it.
Every pre-filled field stays editable; the data is informational only, and no
outcome of the lookup — not found, not an active VAT payer, a registry
outage — ever stops a registration. **The lookup ships switched off.**

**Providers and routing.** The tax ID is normalised first (spaces, dashes and
dots removed, an EU country prefix recognised, `GR` read as VIES's `EL`), and a
Polish NIP's checksum is verified **before** any registry is contacted: an
invalid number or a country outside the EU contacts nothing.

- **Polish NIPs** go to the registries the *Polish sources* setting selects:
  - `gus_mf` (default) — **GUS REGON** (BIR1.1) and the **Ministry of Finance
    VAT White List** in parallel. GUS supplies the legal name, the REGON and a
    structured address; the White List supplies the VAT status, and the data
    too when GUS is not configured, fails or does not know the number.
  - `gus` — GUS REGON only. The White List is never asked, so its daily limit
    stays for "Validate now"; the VAT status is shown as *not checked*.
    **Without a working GUS credential, `gus` means no lookup for Polish NIPs
    at all** — every Polish lookup answers "unavailable". Choose it only once
    the GUS credential works.
  - `mf` — the White List only. No GUS key is needed, but its address arrives
    as one line and is split into street, postal code and city as well as
    possible; what cannot be split is left for the buyer.
- **Other EU VAT numbers** always go to **VIES**, whatever the Polish setting.
  Some member states (Germany among them) do not disclose the name and
  address: the buyer is told the number is valid and types the details.

**Settings** (group *Organizations* on the Settings screen; the command
palette's *Registration company lookup settings* opens it):

| Setting | Default | Meaning |
| --- | --- | --- |
| `organizations.registration.registry_lookup_enabled` | `false` | Switches the lookup on. Off, the storefront shows the manual form and `POST /api/v1/organizations/registry-lookup` answers exactly as an unknown route. Takes effect without a restart. |
| `organizations.registration.registry_lookup_pl_sources` | `gus_mf` | `gus_mf` \| `gus` \| `mf`, as above. Read per lookup; an unreadable value counts as `gus_mf`. The Settings screen warns beside it while `gus` is chosen and no GUS credential is selected. |
| `organizations.registration.gus_credentials` | empty | The GUS REGON credential the lookup uses. Optional under `gus_mf` and `mf`. |

`organizations.registration.gus_credentials` asks for this module's permissions
**in addition to** the Settings permissions: a role sees it on the Settings
screen, and reads it through the generic settings routes, with
`customers:read` and `settings:read`, and changes it with `customers:manage`
and `settings:write`. A role with `settings:read` or `settings:write` alone does
not see it; one with `customers:read` but not `customers:manage` sees it
read-only. The warning beside the Polish-sources setting reads this setting, so
a role that may not read it gets no warning there. The other settings above need
`settings:read` / `settings:write` alone.

**The GUS credential.** Create it on the **Credentials** screen with the type
*GUS REGON registry (BIR1.1)*: the **user key** GUS issued to you (secret —
stored encrypted, shown masked, never returned in full) and the
**environment**, *Production* or *Test*. Changing the environment asks for the
key again. To try the lookup without a production key, use the *Test*
environment with GUS's public test key `abcde12345abcde12345`; the test
registry holds anonymised data. Then select the credential in
`organizations.registration.gus_credentials`. If the `credentials` module is
switched off, or the credential cannot be resolved or is refused by GUS,
Polish lookups behave as with no credential.

The GUS client uses Node's bundled certificate store, which accepts the GUS and
VIES hosts; a deployment that replaces it (`--use-openssl-ca`, a custom CA
bundle) must make sure it still trusts them.

**Limits and caching.** The lookup is not an open proxy to the registries:

- **Per client:** 10 lookups per 10 minutes per address (`429 RATE_LIMITED`
  beyond). The storefront forwards the buyer's `X-Forwarded-For`, so the
  limit counts the buyer only where the backend trusts the storefront as a
  proxy (`TRUSTED_PROXY_HOPS` / `TRUSTED_PROXY_ADDRESSES`); without that,
  every buyer of a server-rendered storefront shares one bucket.
- **Per registry, platform-wide:** GUS and VIES 300 calls per UTC hour; the
  White List 60 per Europe/Warsaw day (the automatic repeats of an unanswered
  lookup included), which leaves the rest of its daily
  per-IP limit (100 `search` requests) to "Validate now". Over budget, that
  registry is treated as unavailable; a registry the Polish sources exclude
  spends none of its budget.
- **Cache:** answers are cached per country, Polish-sources choice and tax ID
  — found 6 hours, not found 30 minutes, unavailable 60 seconds — so a
  repeated lookup contacts no registry, and changing the Polish sources never
  serves an answer fetched under the previous choice.
- **Time:** a lookup answers within 8 seconds whatever the registries do.
- **Redis:** the cache, the budgets and the lookup references live in Redis.
  When Redis fails the lookup answers "unavailable" rather than running
  unmetered; registration is unaffected.

The answer never says whether a tax ID already belongs to an Organization on
this platform, and neither does the registration reply (see *One reply for every tax ID*).

**What moderators see.** A registration that carried a lookup stores one row in
the VAT validation history, marked *Registration*, holding what the registry
answered (source, legal name, address, REGON, VAT and activity status, the
Polish sources in force, the registries that failed or were not asked) and what
the customer submitted. The panel shows a *Registry data at registration* card
with the two side by side and every field that **differs** marked; differences
only in letter case, diacritics, spacing, punctuation or a common Polish
legal-form spelling (`sp. z o.o.`, `S.A.` …) do not count. A pending
Organization whose submission differs shows a notice in its moderation actions.
The Organization's own fields hold what the customer submitted — the registry's
legal name is applied only through "Validate + apply legal name".

**What the buyer typed stays.** An answer fills only the fields the buyer has not
changed since asking, and is dropped, without a message, when the tax ID or the
country has changed meanwhile. Changing either one after a successful fetch clears
the name and address that only the registry filled in, so one company's address
never stands beside another's number. The same number written differently (spaces,
hyphens, dots, the `PL` prefix) is not a change.

**Without JavaScript.** The *Fetch company data* button submits the form to the
server, and the page comes back with the company fields filled and everything
else the buyer typed kept — except the password, which is never sent back —
with nothing in the address bar. Pressing Enter in a field below the tax ID then
fetches rather than registers; with JavaScript, Enter fetches only in the tax ID
field.

| Verb + Path | Purpose |
| --- | --- |
| `GET /api/v1/organizations/registration-options` | Whether the lookup is on, and for which countries (cached by the storefront for up to 5 minutes, refreshed when the setting changes) |
| `POST /api/v1/organizations/registry-lookup` | One lookup (`{ taxId, country }`); answers `found`, `not_found`, `unavailable`, `invalid_tax_id` or `unsupported_country` with a `lookupId` |
| `POST /api/v1/organizations/register` | Accepts an optional top-level `registryLookupId`; the snapshot is read from the platform's own store, never from the request |
| `POST /api/v1/admin/organizations/registry-lookup` | *Fetch company data* on the admin *New organization* form, with `customers:manage` (`{ taxId, country }`); the same statuses, with the company in the form's field names (`name`, `street`, `postalCode`, `city`, `country`, `vatStatus`, `activityStatus`) and no `lookupId`. Draws on a third of each registry's budget (`unavailable` past it); `429` past 30 lookups per administrator per 10 minutes |

### Custom fields at registration

An administrator can ask a registering business for more than the platform's
own fields — how they heard about the shop, their industry, a phone number —
without a code change: they define the field on **Custom Fields** for
*Organizations* or *Customers* and tick **Collect from the buyer at
registration**. The registration form then shows it, labelled in the shop's
language and marked when required: Organization fields in the company section,
Customer fields in the personal section. What is filled in is stored on the new
Organization and on the account of the person registering, with the
registration itself; a moderator reads it in the *Custom fields* panels of the
Organization and of the customer.

- **Only the fields ticked for registration are accepted.** A value for any
  other field — an internal one, one of the other record type, one that does not
  exist — is refused, never ignored, and so is a value of the wrong type or
  shape. Text is at most 1 000 characters, and at most 50 fields of each record
  type may be sent.
- **A refused registration creates nothing**: no Organization, no account, no
  sales-channel binding. Every refusal is said beside its field, in the buyer's
  language, and the form comes back with everything typed except the password.
- **A required field ticked for registration must be filled in**; a required
  field that is not ticked is not asked for at registration.
- The registration's audit entry records **which** fields were filled in,
  never their values.

The *New organization* form and the member direct-create form show the same
fields, every one an administrator may edit, and send them with the create; a
required field must be filled in there too, and a refusal is shown at the field.
The admin creates validate with the administrator's rules — any field of the
record type may be filled in, not only the ones open at registration.

**The request.** `POST /api/v1/organizations/register` takes two optional
groups, each a map of field key to value, and a request without them behaves
exactly as before:

```json
{
  "organization": {
    "name": "Acme Sp. z o.o.",
    "taxId": "PL5260250274",
    "registeredAddress": { "street": "ul. Prosta 1", "city": "Warszawa", "postalCode": "00-001", "country": "PL" },
    "customFieldValues": { "acquisition_source": "trade_fair" }
  },
  "firstUser": {
    "email": "anna@acme.example",
    "password": "…",
    "firstName": "Anna",
    "lastName": "Nowak",
    "customFieldValues": { "phone": "+48 600 000 000" }
  },
  "acceptedTermsVersion": "2025-01"
}
```

`organization.customFieldValues` holds the Organization's fields,
`firstUser.customFieldValues` the person's. A *Yes / No* field is `true` or
`false`, a number a JSON number, a date `YYYY-MM-DD`, a choice the option's
stored value, a multiple choice an array of them.

**The refusal.** `422` `CUSTOM_FIELD_VALUE_INVALID`, one `details` entry per
refused field. `field` names the group and the key (`organization.<key>`,
`firstUser.<key>`; the group alone when it carried more than 50 fields),
`code` is the reason and `message` is a sentence for the buyer in the request's
language that names neither the key nor the value:

```json
{ "error": { "code": "CUSTOM_FIELD_VALUE_INVALID", "message": "Some fields are missing or invalid. Correct them and try again.", "details": [
  { "field": "organization.acquisition_source", "code": "missing_required", "message": "This field is required.", "path": "organization.acquisition_source", "issue": "This field is required." },
  { "field": "firstUser.credit_tier", "code": "not_open_for_input", "message": "This field cannot be filled in here.", "path": "firstUser.credit_tier", "issue": "This field cannot be filled in here." }
] } }
```

The codes are `not_open_for_input`, `too_many_keys`, `missing_required`,
`wrong_type`, `out_of_range`, `unknown_option` and `duplicate_option`. Show the
`message`; branch on the `code` if you need to.

#### Adding the fields to a storefront scaffolded before this release

The reference storefront renders the open fields itself. A storefront created
from an earlier release keeps its own copy of the registration page and needs
three changes, all against the API above.

1. **Read the open fields** on the registration page, server-side:
   `GET /api/v1/custom-fields/input-surfaces/organization.register`, with the
   page's language in `Accept-Language`. It needs no session and answers on a
   store closed to anonymous visitors. `data.entities.organization` and
   `data.entities.customer` are the fields of the two sections, each
   `{ key, valueType, required, label, options: [{ value, label }], sortOrder }`
   in display order; a type with no open field is absent or `[]`, and an
   unknown surface answers `200` with `entities: {}`. Cache it (five minutes is
   what the reference storefront uses) and treat **any** failure as "no extra
   fields", so the page never fails because of them.
2. **Render one control per field** in its section, with its `label`, marked
   when `required`: text and number inputs, a date input, a checkbox for
   *Yes / No* (send `false` when it is not ticked), a select or radio group for a
   single choice, a checkbox group for a multiple choice.
3. **Send and show back.** Put the values in `organization.customFieldValues`
   and `firstUser.customFieldValues`, leaving out a field left empty. On `422`
   `CUSTOM_FIELD_VALUE_INVALID`, place each `details` entry's `message` beside
   the field its `field` names, and show the form again with what was typed —
   never in the page address.

A minimal Server Component for step 1 and the first section of step 2 (Next.js
App Router; `API_URL` is the backend's address):

```tsx
type OpenField = {
  key: string;
  valueType: 'text' | 'number' | 'boolean' | 'date' | 'select' | 'multiselect';
  required: boolean;
  label: string;
  options: { value: string; label: string }[];
};

async function openRegistrationFields(language: string): Promise<{ organization: OpenField[]; customer: OpenField[] }> {
  try {
    const response = await fetch(`${process.env.API_URL}/api/v1/custom-fields/input-surfaces/organization.register`, {
      headers: { 'Accept-Language': language },
      next: { revalidate: 300 },
    });
    if (!response.ok) return { organization: [], customer: [] };
    const { data } = (await response.json()) as { data: { entities: Record<string, OpenField[]> } };
    return { organization: data.entities.organization ?? [], customer: data.entities.customer ?? [] };
  } catch {
    return { organization: [], customer: [] };
  }
}

export async function CompanyExtraFields({ language }: { language: string }) {
  const { organization } = await openRegistrationFields(language);
  return organization.map((field) => (
    <label key={field.key}>
      {field.label}
      {field.required ? ' *' : null}
      {field.valueType === 'select' ? (
        <select name={`cf.organization.${field.key}`} required={field.required}>
          <option value="" />
          {field.options.map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      ) : (
        <input
          name={`cf.organization.${field.key}`}
          type={field.valueType === 'date' ? 'date' : 'text'}
          required={field.required}
        />
      )}
    </label>
  ));
}
```

The server action then reads every `cf.organization.<key>` form value into
`organization.customFieldValues` (and `cf.customer.<key>` into
`firstUser.customFieldValues`), converting a number field with `Number(...)`.
The example leaves out the boolean and multiple-choice controls and the error
placement of step 3.

### Custom fields on the buyer's account

The values of an Organization's custom fields can also be shown to the buyer on
their company page, and some of them edited there, after registration. Each
field is set on **Custom Fields** to one of three states:

| The field is… | Set on the field |
| --- | --- |
| internal | *Who can see the value*: *Internal* |
| shown to the buyer | *Who can see the value*: *Customer* |
| shown, and editable by the organization's administrators | *Customer*, and **Buyer can edit on their account** ticked |

The setting can be changed at any time, without a deploy, and the definitions
table marks the fields that can be edited on the account with a *Buyer account*
badge. **Buyer can edit on their account** is offered for Organization fields
only, with the rules of registration: a field must be visible to customers, and
a Page Builder field cannot be opened. A field can be open at registration, on
the account, or on both.

- **Every member reads** the fields visible to customers, with their values,
  labels in the shop's language. An internal field and its value are never
  answered.
- **Editing needs the organization permission
  `organizations.edit_custom_fields`** (*Edit the organization's additional
  fields*). It is not a member default: the organization's administrators hold
  it, and an administrator may grant it to a custom role. A member without it
  is refused `403 ORGANIZATION_PERMISSION_REQUIRED`, naming the permission.
- **Only the fields open on the account are accepted.** A value for any other
  field — an internal one, one open only at registration, one that does not
  exist — is refused, never ignored, and nothing is written.
- **Only the fields sent are checked.** An empty value clears an optional field
  and is refused for a required one. A required field the buyer did not send,
  even an empty one, and every internal field never block the save; every value
  the buyer did not send is kept as it is.
- The write is the `organization.set_custom_field_values` Command, the one an
  integration uses: one audit entry against the Organization, naming the
  customer who made it, with the names of the changed fields, never their
  values. Command hooks on that action see the buyer's write too.

**The read.** `GET /api/v1/organizations/mine/custom-fields` answers the fields
in display order. `value` is `null` when the Organization holds none;
`editable` is `true` for a field open on the account when the reader holds the
permission:

```json
{ "data": [
  { "key": "ksef_invoice_type", "valueType": "select", "required": false, "label": "KSeF invoice type",
    "options": [{ "value": "b2b", "label": "Business" }, { "value": "b2c", "label": "Consumer" }],
    "sortOrder": 1, "value": "b2b", "editable": true },
  { "key": "industry", "valueType": "text", "required": false, "label": "Industry",
    "options": [], "sortOrder": 2, "value": "Wholesale", "editable": false }
] }
```

**The edit.** `PATCH /api/v1/organizations/mine/custom-fields` takes the fields
to change, keyed as at registration, and answers the read after the write:

```json
{ "values": { "ksef_invoice_type": "b2c" } }
```

A refusal is `422 CUSTOM_FIELD_VALUE_INVALID` with one `details` entry per
field, shaped as at registration except that `field` is the key alone:
`{ "field": "industry", "code": "not_open_for_input", "message": "This field cannot be filled in here.", "path": "industry", "issue": "…" }`.
A body without `values`, or with any other member, is `400`.

**On the storefront.** The reference storefront's company page (`/organization`)
shows the fields under *Additional information*: each value as the buyer reads
it — an option's label, *Yes* or *No*, *Not provided* for none — and, for a
member who may edit, a form with the editable fields, built from the same
controls as the registration form. Saving sends only the fields whose value
changed, an emptied one as `null`, and never one that was empty and still is —
so a required field the Organization never filled does not block saving
another, and an unset yes/no does not become *No*. A refusal is said beside its
field and keeps everything as typed. A storefront scaffolded before this release shows nothing until it
reads `GET /api/v1/organizations/mine/custom-fields` the same way.

### Setting custom-field values from server-side code

Some values are not typed by anyone: an acquisition source an integration
derives after a business registers, a segment an overlay module computes, an
identifier a worker brings back from an external system. Such a field is
usually *internal*, so registration cannot accept it from the buyer, and the
code that knows the value has no administrator's request to send it with.

That code writes through `organizationCommandPort.setCustomFieldValues` (see
*Server-side writes* above), resolved with
`lazyPort<OrganizationCommandPort>(ctx, 'organizationCommandPort')` and with
`organizations` in the calling module's manifest `dependencies`.

```ts
setCustomFieldValues(
  organizationId: string,
  merge: (current: Record<string, unknown>) => Promise<Record<string, unknown>>,
  options?: AggregateCommandOptions,
): Promise<OrganizationRecord>;
```

- **You merge, and you validate.** The port loads the Organization, hands
  `merge` its current values and stores what `merge` returns — read, merge and
  write in one transaction, so a concurrent change is not lost. It does not
  validate: call `CustomFieldValuePort.validateAndMerge` inside `merge`. That
  applies the administrator's rules, so an internal field is accepted, unknown
  keys are dropped and every required field is checked:

  ```ts
  ctx.subscribe('organization.registered.v1', async (payload) => {
    const { organizationId } = payload as unknown as { organizationId: string };
    await organizationWrites.setCustomFieldValues(organizationId, (current) =>
      customFieldValues.validateAndMerge('organization', current, { acquisition_source: 'trade_fair' }),
    );
  });
  ```

- **A failure changes nothing.** If `merge` throws — a validation failure
  included — nothing is stored or recorded, and the error reaches you as it was
  thrown. An unknown or deleted Organization answers `404 NOT_FOUND` before
  `merge` is called.
- **One audit entry**, `organization.set_custom_field_values`, naming the
  keys whose value changed (`changedCustomFields`), never the values
  themselves: the platform audit log is global, so a tenant's values stay out
  of it. The actor is the one the call runs as: none (the system)
  in a subscriber or a worker, the administrator inside an admin request. A
  subscriber on `organization.registered.v1` runs as the system, because
  registration is anonymous. Code that runs outside any request or job, such as
  a bare timer, opens a scope first with `enterSystemScope`.
- **After registration, not with it.** A subscriber on
  `organization.registered.v1` runs once the registration has been committed.
  If its write fails, the Organization stays registered without the value; the
  failure is logged and never reaches the buyer.

Never write the `organizations.custom_field_values` column directly. A direct
write bypasses the validation, the audit entry and the module boundary.

### Picker primitive + diacritic-insensitive search

The admin app ships a reusable `<OrganizationPicker>` (single-select)
and `<OrganizationPickerMulti>` (multi-select) on top of the existing
`<Combobox>`. They consume `GET /api/v1/admin/organizations?q=` whose
`q` parameter is diacritic-insensitive: a query of `lodz` finds
"Bauhaus Łódź" via the denormalized `name_search` column populated
by the Organization entity's `@BeforeCreate` / `@BeforeUpdate` hooks.
`normalizeOrganizationName` is that fold plus the whitespace policy the
column needs. The fold itself is `foldDiacritics`
(`packages/contracts/src/text-normalization.ts`), shared with the admin
panel: NFD decomposition, a strip of the combining
marks, then an explicit table for the precomposed Latin letters NFD
doesn't split (`ł`/`Ł`, `ø`/`Ø`, `đ`/`Đ`, `ð`/`Ð`, `þ`/`Þ`, `ß`, `æ`,
`œ`). Changing that table re-folds new rows differently from old ones,
so it is a migration of `name_search`, not an edit.

### New settings (declared on the manifest)

| Code | Type | Default | Purpose |
| --- | --- | --- | --- |
| `organizations.moderation.mode` | `string` enum | `'manual'` | The moderation policy's default rule: `manual` holds a new Organization in pending_verification; `auto` approves it unless a contributed rule holds it |
| `organizations.notifications.new_registration_recipients` | `json` array | `[]` | E-mail recipients for new-Organization notifications |
| `organizations.hierarchy.credit_inheritance_mode` | `string` enum | `'shared_pool'` | `shared_pool` \| `independent_default`: how a branch with no credit limit of its own draws on an ancestor's (see *Organization hierarchy*) |
| `organizations.registration.registry_lookup_enabled` | `boolean` | `false` | The registry lookup at registration (see above) |
| `organizations.registration.registry_lookup_pl_sources` | `string` enum | `'gus_mf'` | Registries asked for a Polish NIP: `gus_mf` \| `gus` \| `mf` |
| `organizations.registration.gus_credentials` | `credential_ref` | `''` | The GUS REGON credential (type `organizations_gus_bir`) |

### Migrations

- `20260611T140349_organizations_consolidation.ts` — adds `legal_name`, VAT-validation
  columns, blocked / rejected / approved audit columns, `version`
  optimistic-lock, `name_search` denormalized column, three allow-list
  bridges, the validation-history table, the `organizations_name_search_idx`
  B-Tree index, and remaps every `suspended` row to `blocked`.
- `20260611T140350_admin_notifications_init.ts` (owned by `admin_notifications`) — adds the `admin_notifications`
  table + the per-admin `admin_notification_reads` bridge.
- `20260611T140351_customer_accounts_organization_optional.ts` (owned by
  `customer_accounts`) — relaxed
  `customer_accounts.organization_id` to nullable so guest-style
  Customer accounts were representable. **That design is
  dead**: personal organizations replaced it and the column was re-tightened — see
  `customer_accounts`' `20260825T141659_customer_accounts_organization_required`.
- `20260717T151403_organizations_personal_organizations.ts` — adds `organizations.is_personal`
  and backfills a personal organization for every pre-existing no-org
  customer account (see "Personal organizations" below).
- `20261103T173304_organizations_organization_roles.ts` — creates `organization_roles`, gives
  every organization its Administrator and Member roles (and a trigger that does
  so for every new one), withholds the two cart-approval codes from Member where the
  organization required cart approval, and gives every invitation a role reference
  (see "Roles" below).
- `20261105T121034_organizations_registry_lookup_provenance.ts` — adds `origin`
  (`admin` for every existing row), `registry_details` and `submitted_values` to
  `organization_tax_id_validations`, and admits the `gus_pl` provider (see
  "Registry lookup at registration" above).
- `20261109T144721_organizations_reach_governor.ts` — creates `organization_sales_rep_assignments`
  if it does not exist yet, then creates `organization_reach_governor`
  (each Organization's nearest ancestor-or-self carrying a sales-rep assignment), backfills it,
  and adds the triggers on `organizations` and `organization_sales_rep_assignments` that keep it
  current in the writing transaction (see "Sales-rep ownership" above).

  **Who creates the assignment table.** This module owns `organization_sales_rep_assignments`,
  and this is the first of its migrations that needs it, so it creates it here. Before
  issue #1033 only the `quote_requests` module's `20260503T141344_quote_requests_workflow.ts`
  created it, so a platform that composed this module without `quote_requests` stopped at this
  migration. Both migrations now create the table with `if not exists`, with the same columns
  and constraint names, and only this migration creates its two indexes, `orgsa_admin_user_idx`
  and `orgsa_organization_idx`. Whichever migration runs first creates the table, and the other
  one does not change it. On a database that has already applied both migrations nothing runs again and
  nothing changes. Installing `quote_requests` after this module leaves the table and its
  rows as they are. This migration's `down()` never drops the table.

  **Restoring data with triggers disabled.** A data-only restore run with
  `pg_restore --disable-triggers` (or anything else that writes these two tables with
  their triggers off) leaves `organization_reach_governor` stale, and a stale row
  widens a sales representative's reach. Run
  `select organizations_reach_governor_rebuild(null);` afterwards.
- `20261110T135922_organizations_personal_tax_id_removal.ts` — clears the tax ID of every
  personal organization, records its account in `personal_account_id` (taken from the old
  placeholder; a personal row whose tax ID was not the placeholder is cleared and left
  unlinked, and the count is reported as a notice) and adds `organizations_tax_id_presence`.
  **It refuses to run, and changes nothing, on a database that has organizations but has
  not applied `customer_accounts`' `20260825T141659_customer_accounts_organization_required`
  (0.100.0)**: upgrade to a 0.100.x–0.110.x release first.
- `20261110T135941_organizations_tax_id_scope.ts` — adds the stored generated column
  `organizations.root_id` (the first segment of `path`; adding it rewrites the table under an
  exclusive lock), the `btree_gist` extension and the single-row `organization_tax_id_policy`,
  seeded `global` (see "Tax IDs" below).
- `20261110T173752_organizations_tax_id_write_lock.ts` — the row trigger
  `organizations_tax_id_write_lock` on inserts and on updates of `tax_id` or `path`: two
  transactions writing one tax ID take turns, so the second is refused with a 409 instead of
  deadlocking.
- `20261110T183238_organizations_tax_id_normalise.ts` — rewrites every tax ID into the
  normalised form and adds `organizations_tax_id_normalised`. **It refuses to run, and
  changes nothing, when two organizations would hold one tax ID once normalised** where the
  scope forbids it, listing up to 50 such groups; find them before upgrading with
  `select upper(regexp_replace(tax_id, '[[:space:]-]', '', 'g')), array_agg(id) from organizations where tax_id is not null group by 1 having count(*) > 1;`
  and give each organization its own tax ID.
- `20261130T221738_organizations_moderation_evaluations.ts` — creates
  `organization_moderation_evaluations`, one row per applied evaluation of the moderation
  policy, with its foreign key to `organizations` (cascading a hard delete) and the index
  the moderation queue reads the latest evaluation through. No data is migrated: an
  Organization registered earlier has no evaluation.
- `20261224T141309_organizations_personal_vat_status.ts` — makes every existing personal
  organization with `vat_status = vat_exempt` a `vat_payer`, as a new one is created. One whose
  VAT status an operator or an integration set, by the audit log, keeps it. The log line of the
  migration says how many were changed and how many were left. Placed orders are not changed.
- `20261224T230137_organizations_registered_sales_channel.ts` — adds
  `organizations.registered_sales_channel_id`, the channel a company registered on. Existing
  companies keep `null`.
- `20261228T055245_organizations_value_changes.ts` — creates `organization_value_changes`, the
  values before and after a change (see *The change history*). No data is migrated: earlier
  changes keep their names only.

### Personal organizations (B2C)

The Organization is the platform's single tenant concept. A B2C /
individual customer is **not** a null-org special case: every standalone
customer registration provisions a single-member **personal
organization** (`is_personal = true`). The organization and the
account are written **in one transaction**, by the module that owns the account
row, on both paths that create one — self-registration and federated sign-in.
This means:

- **Transacting works unchanged.** `organization_id` is `NOT NULL`,
  so ordering, RFQs, credit, invoices and addresses need no null-org path — and
  the column, not a guard, is what refuses one: MikroORM applies its tenant
  filter to `SELECT` / `UPDATE` / `DELETE` and not to `INSERT`.
- **Isolation is structural.** The tenant guard isolates each
  personal org as its own tenant — two B2C customers can never see each
  other's data, with zero null-org special-casing.
- **Individual defaults.** `status = active`, `vat_status = vat_payer`
  (`vat_exempt` before 0.117.0), so a private person is charged VAT like any
  other buyer. The admin panel labels that status *VAT charged*.
  The `name` comes from the customer's name (falling back to the email local-part),
  and there is **no tax ID** (`tax_id` is `NULL`; every API answers `taxId: null`).
  The account the organization was provisioned for is recorded in
  `personal_account_id`, which is what makes provisioning idempotent and what
  finds "the customer's own personal organization".
- **Invisible in B2B admin.** Personal orgs are excluded by default from
  the admin org list/pickers, cannot receive a sales rep, and never enter
  the moderation queue (they are created `active`). The admin org list
  accepts `?includePersonal=true` to surface them when needed. Because no
  rep can be assigned to one, every sales representative reaches every
  personal org and its orders, invoices, carts and returns.
- **Per-channel gate.** Standalone (B2C) registration is controlled per
  sales channel by the `customers.allow_registration_without_organization`
  setting; a B2B-only channel refuses the registration and provisions
  nothing. The setting's name is a leftover from an earlier design — what it
  gates is registration outside a *company* organization, not registration
  without one.
- **Detaching a member from a company moves them here.** The admin
  `DELETE /api/v1/admin/customers/:id/organization` used to write
  `organization_id = NULL`; it now provisions (or re-finds) the
  customer's own personal organization and moves them into it, keeping the
  `customer_account.organization_unassigned` audit verb.
- **No VAT validation.** Validating the tax ID of a personal organization is
  refused `422 VALIDATION_FAILED` (*"This organization has no tax ID."*)
  before any registry is asked, and the organization page shows no VAT
  validation panel for it.

Until this release a personal organization carried a synthetic 32-character
hexadecimal tax ID derived from its account id. The upgrade migration clears it
and moves the link into `personal_account_id`. **Documents written before the
upgrade are not rewritten**: an order, invoice, quote document or audit entry
made for a personal organization earlier still shows the placeholder where it
showed it then. Orders that carry one can be listed with
`select id from orders where billing_address->>'taxId' ~ '^[0-9a-f]{32}$'`.

An operator adding a member to a personal organization directly
(`POST /api/v1/admin/organizations/:id/members`) is refused
`422 ORGANIZATION_PERSONAL` (token `add_member`, `details.organizationId`,
`organizationName`).

A personal organization is permanently tied to the customer it was created
for. Moving **any other** customer into it is refused
`422 ORGANIZATION_PERSONAL` (token `assign_member`, `details.organizationId`,
`organizationName`) — through the admin customer screen
(`POST /api/v1/admin/customers/:id/organization`) and through the membership
move — even after the owner has been deleted or anonymized. The owner can
always be moved back into their own. A personal organization created before
the account link existed (no `personalAccountId`) refuses a customer while
another customer is an active member of it.

Company (B2B) organizations are unaffected — the rule
(`PersonalOrganizationPort.assertMembershipAllowed`) refuses only a
personal organization.

### Converting a personal organization to a company

A customer who shopped as an individual and then starts a business can keep
their history: an operator converts their personal organization into a company
organization **in place**. Customers cannot do this themselves — no storefront,
customer or public route reaches the conversion.

**Who and where.** An operator holding `organizations:convert-to-company`
(*Convert personal organizations to companies*) sees **Convert to company** on a
personal organization's page; it is not shown on a company organization. The
same form is reachable from the command palette (⌘K / Ctrl+K, *Convert personal
organization*) and from the Organizations list's header menu, at
`/organizations/convert-to-company`: pick the personal organization (searched by
the customer's name), then fill in the company details.

**The form** asks for the company name, an optional legal name, the tax ID
(spaces and dashes are removed when the field is left; 8 to 32 characters), the
registered address, the VAT status (*VAT payer* by default) and *Validate the tax
ID after converting* (ticked by default). Validating needs `customers:manage`
as well, the permission of the VAT validation itself, so the box is shown only
to an operator holding it; without it the form converts without a validation.
Through the API, `validateTaxId: true` without `customers:manage` refuses the
whole request `403`.

**What changes**, in one audited transaction (`organization.convert_to_company`):

- The organization becomes a company with the name, legal name, tax ID,
  registered address and VAT status entered. **Its id does not change**, and
  its orders, carts, addresses, prices and sales channels stay attached.
- Its member keeps the *Administrator* role, so they can now invite colleagues
  and manage roles; the organization page's **Members & roles** tab shows the roles, and
  the storefront offers the company screens on the member's next page.
- **Its status is kept** (an active customer stays active; conversion does not
  put it into the moderation queue). If the organization was never approved, it
  is stamped approved by the operator who converted it.
- The link to the customer account is cleared and the conversion time is
  recorded. If that member is later detached from the company, they get a
  **new** personal organization; the converted company keeps its id. Because the
  converted company's only member is its last Administrator, detaching them
  needs a second Administrator first, as for any company.
- A return of an order placed **before** the conversion is still treated as a
  consumer's withdrawal; orders placed afterwards are the company's.
- The audit entry records which fields changed, whether the approval was
  stamped and the tax-ID scope — never the name, tax ID or address.
- After the commit, `organization.converted_to_company.v1` is emitted once.

**Validating the tax ID.** When the box is ticked, a VAT validation runs
**after** the conversion has committed, through the same flow as *Validate now*
(the Ministry of Finance White List for a Polish NIP, VIES for another EU
prefix, a format check otherwise). Its outcome is shown in the confirmation; a
registry outage or a failed check never undoes the conversion — retry from the
VAT validation panel.

**Refusals.** Nothing changes when the conversion is refused:

| Answer | When |
| --- | --- |
| `409 ORGANIZATION_TAX_ID_EXISTS` | The tax ID already belongs to another organization where the tax-ID scope forbids sharing it (see *Tax-ID scope*) |
| `409 ORGANIZATION_CONVERSION_REFUSED` `not_personal` | The organization is already a company |
| `409 ORGANIZATION_CONVERSION_REFUSED` `deleted` | The organization is deleted, or its customer was erased by the retention sweep |
| `409 ORGANIZATION_CONVERSION_REFUSED` `owner_not_administrator` | The member does not hold *Administrator* — a data fault to report, not an operator's error |
| `409 ORGANIZATION_CONVERSION_REFUSED` `no_active_administrator` | The organization has no active, unblocked *Administrator*: its member is blocked or deleted. Unblock or restore the member, then convert |
| `409 ORGANIZATION_WRITE_CONTENDED` | A concurrent change to organizations (for example a tax-ID scope switch) held the lock; try again |
| `404 NOT_FOUND` | Unknown, or outside a sales representative's reach |

**The conversion cannot be undone**; there is no operation that turns a company
back into a personal organization.

**For server code.** The `organizationCommandPort` container entry
(`OrganizationCommandPort.convertToCompany(organizationId, input)` in
`@endora-commerce/contracts`) runs the same Command with the ambient actor — an
ERP import, an overlay module. **It checks no permission and runs no VAT
validation**: the caller is the gate, so never resolve it from a
customer-facing route.

## Tax IDs

### How a tax ID is stored

A tax ID is stored in one canonical form: **spaces and dashes removed and
letters upper-cased** (`normalizeTaxId` in `@endora-commerce/contracts`), so
`pl 526-025-09-95` is stored as `PL5260250995`. Registration, the admin create
and the conversion normalise what is typed and then require **8 to 32
characters**; a shorter or longer value is refused `400` (so `--------` is
refused rather than stored empty). Dots and other punctuation are **not**
removed — that is the registry lookup's own, wider clean-up, which does not
change what is stored. The database check `organizations_tax_id_normalised`
refuses any other form from any writer, fixtures, seeds and overlay code
included.

A company organization always has a tax ID and a personal one never does; the
check `organizations_tax_id_presence` refuses a row breaking either half.

The tax ID is entered when the organization is created (or converted).
`PATCH /api/v1/admin/organizations/:id` does not accept it; a wrong one is
corrected with **Change tax ID** (see *Correcting a tax ID* below), an audited
operation of its own.

### The check digit of a Polish tax ID

A Polish tax ID (NIP) has ten digits, and the last one is computed from the
other nine. A **new** Polish tax ID whose last digit does not match is refused
before anything is written, with the field named and the sentence *Check the
tax ID: the last digit does not match.* It is Polish when it starts with `PL`,
or when it has no two-letter prefix and the registered address is in Poland
(at checkout: the billing address). Another country's tax ID is accepted as
before, even with a Polish address.

| Where it is typed | Refusal |
| --- | --- |
| Registration (`POST /api/v1/organizations/register`) | `422 ORGANIZATION_TAX_ID_INVALID`, `details: { field: 'organization.taxId', problem: 'tax_id_checksum' }` |
| *New organization* in the admin, a connector's `create`, a new payer organization created from *Related payers* | `422 ORGANIZATION_TAX_ID_INVALID`, `details: { field: 'taxId', problem: 'tax_id_checksum' }` |
| *Convert to company* | the same |
| *Change tax ID* | the same, for a new value only |
| The billing tax ID typed at checkout | `422 ORDER_BILLING_TAX_ID_INVALID`, `details: { field: 'billingTaxId', problem: 'tax_id_checksum' }` |

A tax ID that is already stored is never checked: an organization registered
before this check keeps its tax ID, *Change tax ID* re-sent with the stored
value (written with or without spaces, dashes, dots or the `PL` prefix) changes
nothing, a branch created under a parent may carry the parent's stored tax ID,
and the checkout default — the organization's own tax ID — is accepted as it
is. A named payer's tax ID is never checked at checkout either.

At registration the digit is checked from what was typed alone, before the tax
ID is looked up, so the reply to a wrong last digit is the same whether a
company already holds that number or not, and whether joining is switched on.
**A buyer who cannot register because their company's stored tax ID has a
wrong last digit** is helped by an operator: correct the company's tax ID (see
*Correcting a tax ID* below), or invite the buyer to the company. The
storefront and admin forms run the same rule before they send anything and
show the sentence at the field. Server code reads the rule from
`@endora-commerce/contracts` (`taxIdProblem`, `polishTaxIdChecksumValid`,
`sameTaxId`); the registry lookup uses the same function.

The refusal belongs to the one write that carried the tax ID: a connector that
creates organizations one `create` call at a time gets it for that organization
only, and can report it and go on with the rest.

### Correcting a tax ID

A tax ID typed wrongly at creation, or a branch given its head office's tax ID
although it is in fact a separate taxpayer, is corrected **in place**: the
organization keeps its id, members, roles, orders and history. Customers cannot
do this themselves — no storefront, customer or public route reaches it.

**Who and where.** An operator holding `organizations:change-tax-id` (*Change a
company organization's tax ID*) sees **Change tax ID** on a company
organization's page; it is not shown on a personal organization, which has no
tax ID (convert it to a company instead). The same form is reachable from the
command palette (⌘K / Ctrl+K, *Change an organization's tax ID*), at
`/organizations/change-tax-id`: pick the company organization, then correct the
tax ID.

**The form** starts on the stored tax ID. Spaces and dashes are removed when the
field is left, and 8 to 32 characters are required, as on creation. *Validate
the new tax ID after the change* is offered, ticked, to an operator who also
holds `customers:manage`, the permission of the VAT validation itself.

**What changes**, in one audited transaction (`organization.tax_id.change`):

- The tax ID is normalised and checked against the **tax-ID scope in force**,
  exactly as on creation: in *Global* no other organization may hold it,
  soft-deleted ones included; in *One tree per tax ID* no organization of
  another tree may hold it (one of the same tree may).
- The organization's VAT validation starts again as **unverified** — the last
  validation's date, provider and outcome are cleared, because they were about
  the old tax ID. Its VAT status (*VAT payer*, *VAT exempt*, *Reverse charge*)
  is kept.
- **Documents already issued are not rewritten.** An order keeps the billing tax
  ID it was placed with; invoices, quote documents and earlier audit entries
  keep what they hold. Documents issued afterwards carry the new tax ID.
- Entering the tax ID already stored (after normalisation) changes nothing,
  writes no audit entry and emits no event; the answer says `changed: false`.
- The audit entry records `changedFields: ['taxId']`, that the VAT validation
  was reset (`vatStatusReset: true`) and the tax-ID scope — never the old or the
  new tax ID.
- After the commit, `organization.tax_id_changed.v1` is emitted once.

**Validating the new tax ID.** When the box is ticked, a VAT validation runs
**after** the change has committed, through the same flow as *Validate now*. Its
outcome is shown in the confirmation; a registry outage or a failed check never
undoes the change — retry from the VAT validation panel.

**Refusals.** Nothing changes when the correction is refused:

| Answer | When |
| --- | --- |
| `409 ORGANIZATION_TAX_ID_EXISTS` | The tax ID already belongs to an organization where the tax-ID scope forbids sharing it — a soft-deleted one included |
| `409 ORGANIZATION_TAX_ID_CHANGE_REFUSED` `not_company` | The organization is personal (server code only; the admin does not offer it) |
| `409 ORGANIZATION_TAX_ID_CHANGE_REFUSED` `deleted` | The organization is soft-deleted (server code only; the admin route answers `404`) |
| `409 ORGANIZATION_WRITE_CONTENDED` | A concurrent change to organizations (for example a tax-ID scope switch) held the lock; try again |
| `404 NOT_FOUND` | Unknown, deleted, or outside a sales representative's reach |

Two operators correcting two organizations to one tax ID at the same moment are
decided by the database: one succeeds, the other receives
`409 ORGANIZATION_TAX_ID_EXISTS`, never a 500.

**For server code.** `OrganizationCommandPort.changeTaxId(organizationId, {
taxId })` on the `organizationCommandPort` container entry runs the same Command
with the ambient actor. Like `convertToCompany`, **it checks no permission and
runs no VAT validation**: never resolve it from a customer-facing route.

### Tax-ID scope

Some businesses register each branch as its own organization under the head
office, and the branches legally share the head office's tax ID. The **tax-ID
scope** decides where one tax ID may appear more than once:

| Scope | Shown as | Rule | Enforced by |
| --- | --- | --- | --- |
| `global` (default) | *Global* — every tax ID belongs to one organization | A tax ID is on at most one organization, soft-deleted ones included | the unique constraint `organizations_tax_id_unique` |
| `per-tree-root` | *One tree per tax ID* — head offices and their branches may share a tax ID; unrelated organizations may not | Organizations may share a tax ID only when they have the same root (the head office at the top of their tree, see *Organization hierarchy*) | the deferred exclusion constraint `organizations_tax_id_one_tree` over the stored column `organizations.root_id` |

Every fresh and upgraded installation starts in `global`, which is the rule the
platform always had. The scope is **not a setting**: it lives in the
`organization_tax_id_policy` row and is changed only by the audited Command
`organization.tax_id_scope.set`, which changes the row and the database
constraint together, in one transaction. Every write reads the scope from the
database inside its own transaction, so no server acts on a stale scope.

**Switching the scope.** *Organizations → Tax-ID scope*
(`/organizations/tax-id-scope`; also *Tax-ID scope* in the command palette, ⌘K /
Ctrl+K, and in the Organizations list's header menu) shows the scope in force,
when it last changed, what each scope means and how many tax IDs are currently
shared. Choose the other scope, **Apply**, and confirm.

- **Who.** The permission `organizations:manage-tax-id-scope` (*Manage the
  tax-ID scope*), held by an administrator whose reach is the whole platform. A
  sales representative is refused `403` even with the permission, because the
  scope applies to every organization.
- **The switch pauses organization writes for a few seconds.** It takes an
  exclusive lock on `organizations` while the new constraint is built, waiting
  at most 5 seconds for it. A change to organizations that meets the switch —
  or any other write it loses a lock to — is answered
  `409 ORGANIZATION_WRITE_CONTENDED` (*"Another change to organizations was in
  progress. Try again in a moment."*); retrying succeeds.
- **To *One tree per tax ID*** is always allowed. Once a tax ID is shared, the
  way back is open only after every shared tax ID is gone: a live organization's
  tax ID can be corrected with **Change tax ID**, but a soft-deleted
  organization keeps its own, so a tax ID shared with one cannot be released
  from the admin. The confirmation says so before you confirm.
- **Back to *Global*** is refused `409 ORGANIZATION_TAX_ID_SCOPE_DUPLICATES`
  while any tax ID is on more than one organization (`details: { code:
  'shared_tax_ids', sharedTaxIdCount, examples }`, at most 20 examples, each a
  tax ID with its organization ids). The screen says how many are shared and
  links the organizations, and nothing changes. An organization that holds a
  shared tax ID **by mistake** — it is in fact a separate taxpayer — is given
  its own with **Change tax ID** (see *Correcting a tax ID*); once no tax ID is
  shared, the switch back succeeds. **Soft-deleted organizations count**, so a
  branch that shares its head office's tax ID **by right**, a deleted one
  included, keeps the installation on *One tree per tax ID*.
- **Applying the scope already in force** changes nothing and writes no audit
  entry; it re-creates the scope's constraint if it was dropped by hand. The
  screen offers **Apply again** when it detects that the database does not
  enforce the scope in force, and the server logs one error at boot naming the
  scope and the constraints it found.
- The audit entry records the two scope codes, before and after.

**What the scope changes.**

- **Creating.** The admin create is refused `409 ORGANIZATION_TAX_ID_EXISTS`
  when the tax ID exists where the scope forbids it; registration creates no
  organization then, and answers as it does for every tax ID (see *One reply
  for every tax ID*). In `per-tree-root` that means a new **root**
  organization — any self-registration, and an admin create without a parent —
  may not use a tax ID any tree holds, while an admin create **under** a head
  office (or any of its descendants) may use the tree's tax ID. Registration
  with a tax ID a branch holds creates nothing either; joining an existing
  company at registration is not offered.
- **Moving.** In `per-tree-root`, attaching, detaching or moving an
  organization so that one tax ID would end up in two trees is refused (see
  *Organization hierarchy*).
- **Concurrent writes** that would together break the rule are decided by the
  database: one succeeds and the other receives the same 409 the check would
  have given, never a 500.

### Searching by tax ID

The admin Organizations list's search box (`q`) and the global search (⌘K)
match the tax ID as well as the name. The query is normalised the same way as
the stored value, so `pl 526-025` finds `PL526025…`. A personal organization
has no tax ID and is never found by one — nor by its former placeholder.

### Looking up an organization by tax ID (server code)

`organizationDetailsPort` (`OrganizationDetailsPort` in
`@endora-commerce/contracts`) answers "which organization has this tax ID?"
correctly in both scopes. Both functions normalise the input first.

- `findByTaxId(taxId, { includeDeleted? })` — every organization holding the
  tax ID, the tree's **root first**, then by depth, creation time and id.
  Soft-deleted organizations only with `includeDeleted: true`. No match is `[]`.
- `resolveByTaxId(taxId)` — `{ kind: 'none' }`, or `{ kind: 'one',
  organization }` naming the root (or, when the root is deleted, the oldest live
  match), or `{ kind: 'ambiguous', organizations }`, which neither scope's
  constraint lets happen and which exists for scopes still to come.

Registration, the admin create and the demo seed and reset use these two
functions rather than querying the column, and so should an integration.

## Roles

Every organization has roles, and every member holds exactly one of them. A role
is a set of **organization permissions** — buyer actions such as *create carts*
or *approve carts* — each declared by the module whose action it gates, in that
module's manifest (`organizationPermissions`). Organization permissions are a
different vocabulary from the operator permissions of `/admin-roles`
(`<module>.<action>` against `<area>:<action>`), and the two never mix.

- **Administrator** — predefined. Holds every permission of every module that is
  switched on, including permissions added later, and is the only role that may
  manage members, invitations and roles. It cannot be edited or deleted.
- **Member** — predefined. The default role of a new member. Its permissions can
  be changed but it cannot be renamed or deleted. A permission a module declares
  as *member default* is held by Member from the moment that module is first
  offered to the organization; once an administrator saves Member without it, it
  is not granted again.
- **Custom roles** — up to 50 per organization, each with a name unique within
  the organization (never one of the predefined names in any language enabled
  on the Languages screen, as translated on the Translations screen) and an
  optional description. Names are compared in one form: compatibility
  characters such as full-width letters and ligatures count as their plain
  letters, invisible formatting characters are ignored, a run of spaces counts
  as one space, and case does not matter. Letters of different scripts stay
  different, and so do `ß` and `ss`. A name made only of invisible characters
  is refused as an empty one. The name is checked when a role is created or
  renamed; a role saved with its name unchanged keeps it. Two roles that
  already shared a name in this form before the upgrade that introduced it are
  both kept (the later one is marked `name_collision_kept`) until one of them
  is renamed. An organization merge matches roles by the name with only case
  and surrounding spaces ignored, so two roles that only look alike stay two
  roles, each with its own permissions.

Both predefined roles are created together with the organization, whichever
path creates it (a database trigger). A personal (B2C) organization has the two
roles too, but no role management: its sole member is its Administrator.

A permission of a module that is switched off is not held by anybody, and is not
shown in the editor; a role that granted it keeps the grant, so switching the
module back on restores it. Role changes take effect on the next request: each
process caches an organization's roles for at most 30 seconds and drops the
entry as soon as any process announces a change.

Every role change is a Command — `organization_role.create`,
`organization_role.update`, `organization_role.delete` — audited against the
organization, naming the member or the operator who made it, with the role's
id, kind and sorted permission list before and after and, for an update, the
names of what changed (`changedFields`: `name`, `description`, `permissions`).
A custom role's name and description are never recorded. Saving a role without
changing it records nothing.

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/organizations/mine/roles` | org administrator | Every role with its member and pending-invitation counts (pending: not accepted, revoked or expired) |
| `GET /api/v1/organizations/mine/roles/:id` | org administrator | One role |
| `POST /api/v1/organizations/mine/roles` | org administrator | Create a custom role (`{ name, description?, permissions }`) |
| `PATCH /api/v1/organizations/mine/roles/:id` | org administrator | Edit a role (`{ expectedVersion, name?, description?, permissions? }`) |
| `DELETE /api/v1/organizations/mine/roles/:id` | org administrator | Delete a custom role (`{ expectedVersion, replacementRoleId? }`) |
| `GET /api/v1/organizations/mine/permission-catalogue` | org administrator | The permissions on offer, grouped by module, in the request language |
| `GET /api/v1/organizations/mine/role` | customer | The member's own role and what it allows |
| `GET /api/v1/admin/organizations/:id/roles` | admin (`organizations:read-roles` or `organizations:manage-roles`) | As the storefront list |
| `GET /api/v1/admin/organizations/:id/permission-catalogue` | admin (`organizations:read-roles` or `organizations:manage-roles`) | As the storefront catalogue |
| `POST /api/v1/admin/organizations/:id/roles` | admin (`organizations:manage-roles`) | Create a custom role |
| `PATCH /api/v1/admin/organizations/:id/roles/:roleId` | admin (`organizations:manage-roles`) | Edit a role |
| `DELETE /api/v1/admin/organizations/:id/roles/:roleId` | admin (`organizations:manage-roles`) | Delete a custom role |

Every request body is strict: a body that still sends the old `role` field is
refused with `400 VALIDATION_FAILED`. A role of another organization, and every
role route of a personal organization, answers `404`. The refusals are
`409 ORGANIZATION_ROLE_NAME_TAKEN`, `409 ORGANIZATION_ROLE_STALE` (the role
changed since it was read), `422 ORGANIZATION_ROLE_LIMIT_REACHED`,
`409 ORGANIZATION_ROLE_PROTECTED`, `422 ORGANIZATION_ROLE_REPLACEMENT_REQUIRED`
and `422 ORGANIZATION_PERMISSION_UNKNOWN`. A buyer action refused for lack of a
permission answers `403 ORGANIZATION_PERMISSION_REQUIRED`, naming the permission
and its label in `details`.

Other modules ask whether a member may do something through
`organizationPermissionPort` (`can`, `assert`, `isAdministrator`, `effective`,
`rolesHolding`), and gate their routes with `organizationPermissionPreHandler`
from `@endora-commerce/contracts`. `organizationRoleReadPort.predefinedRoleId`
answers an organization's Administrator or Member role id.

### Roles on the storefront

The Organization's administrators manage roles in the account area. What each
member is offered follows their role, and the Organization's kind:

- **Account navigation.** *Members* and *Roles* are shown to members holding
  *Administrator*; *Carts to approve* to members whose role holds *Approve and
  reject colleagues' carts* (`carts.approve`), with the number of carts waiting.
  A personal (B2C) Organization's member is offered none of the three, although
  they hold *Administrator*, and those pages send them back to `/account`.
  A personal Organization is not a company, so that member is not offered
  *Organization* or *Org addresses* either: `/organization` sends them to
  `/account` and `/organization/addresses` to their own address book,
  `/addresses`, which still lists the Organization's addresses beside theirs.
  The profile has no *Organization* row for them, and the checkout's billing
  tax-id field starts empty, as the personal Organization has no tax ID.
  Anyone else who opens one is told who may use it — for example *"Only the
  organization's administrators can manage roles."*
- **Roles** (`/organization/roles`) lists every role with its type (*Built-in*
  or *Custom*), its members, its pending invitations and its permissions, and
  offers **New role**. A role opens on its own page (`/organization/roles/<id>`):
  *Administrator* is shown as holding every permission and cannot be changed;
  *Member* keeps its name and takes permission changes only; a custom role can be
  renamed, described, edited and deleted. Deleting a role that members or
  pending invitations hold asks which role they move to; deleting cannot be
  undone.
- **A new role starts with nothing allowed.** The create page
  (`/organization/roles/new`) opens with every permission unticked and offers no
  "copy from another role"; a role created with nothing ticked allows nothing.
  The permissions are grouped by module, with the label and description in the
  page's language, and *One-click purchase* notes that it works only together
  with *Place orders without approval*.
- **Two administrators editing one role.** The second save is refused; the page
  keeps what was typed and offers to reload the role's current state.
- **Members** (`/organization/members`) shows each member's role as a select of
  the Organization's roles, and the invite form names the role of the new
  member, *Member* preselected.
- **The account page** shows the member their role in the profile summary.
  Beside it, *What your role allows* opens a dialog with a plain-language list
  of what the role allows, translated by the API; a role that allows nothing
  says so. A personal Organization's member sees neither.

### Roles in the Admin UI

The Organization detail screen has a **Roles** section, on its **Members & roles** tab. It is shown to an operator
holding `organizations:read-roles` or `organizations:manage-roles`, and never for
a personal Organization. With the read code it is read-only; with
`organizations:manage-roles` the operator creates, edits and deletes roles under
the storefront's rules — the create form also opens with every permission
unticked, and a held role is deleted only with a replacement. The *Members*
section on the same screen lists each member with their role. For
`customers:manage` it offers **Add member** — a dialog choosing between sending an
invitation and creating the account now, which alone asks for the names, a
temporary password and the member's custom fields — and, per member, **Edit**, a
dialog holding the profile and the role, saved together, and **Remove**, asked
before it applies. The last administrator can be neither removed nor demoted
there, and a personal Organization offers no *Add member*. The tab links to the
Organization's history in the audit log, where each role change is recorded.

### Members, invitations and the session

A member's role is named by its id everywhere a request names one, and shown as
`organizationRole: { id, name, kind }` everywhere a response shows one — the
login answer, `GET /api/v1/me`, `GET /api/v1/me/customer`, the invitation
accept, the members and invitations lists, the operator's member roster and the
impersonation answer. A predefined role's `name` is translated into the
response language; a custom role's is its own name. The session views (login,
`GET /api/v1/me`, `GET /api/v1/me/customer`, the invitation accept) also carry
`permissions`, the member's effective permission codes, so a storefront can
hide what the member cannot do. No request or response carries the old `role`
field (`organization_admin` / `regular_user`) any more.

- **Reserved to Administrator.** Managing members (listing, changing roles,
  removing), managing invitations, managing roles and setting the
  organization's two-factor policy are reserved to the Administrator role. A
  custom role holding every permission is still refused them.
- **Last administrator.** Moving the last active Administrator to another role
  is refused `409 CANNOT_DEMOTE_LAST_ADMIN`, removing them
  `409 CANNOT_REMOVE_LAST_ADMIN`, and revoking the only pending Administrator
  invitation of an organization with no active Administrator
  `409 CANNOT_REVOKE_LAST_ADMIN_INVITE`; an expired invitation is not pending.
  Blocked administrators do not count.
- **Invitations.** An invitation names a role of the organization — its Member
  role when the request names none; a role of another organization is `404`.
  The invitation e-mail shows the role's label in the e-mail's language — the
  default language of its sales channel while its primary language is
  enabled on the Languages screen, else English (a custom role's own name). The pending list leaves out accepted, revoked and
  expired invitations.
- **Invitations to an address already in use.** An address that belongs to a
  member of this organization is refused `409 EMAIL_ALREADY_IN_ORGANIZATION`, as
  before: the administrator sees that member in the members list anyway. Any
  other address is answered `201` with the invitation's id and expiry and is
  sent the ordinary invitation, including one that already belongs to an
  account of **another** organization: the storefront reads accounts within the
  inviting organization only, so it cannot tell that address from a new one.
  Accepting such an invitation is refused `409 EMAIL_ALREADY_REGISTERED`,
  because an account belongs to one organization. An operator inviting from the
  Admin UI is still refused `409 EMAIL_BELONGS_TO_ANOTHER_ORGANIZATION` there.
- **Invitation limit.** An organization creates at most 30 invitations an
  hour on the storefront; the 31st is the platform's `429 RATE_LIMITED`, with
  `Retry-After`. The count is kept in Redis, one per organization, so every
  API process of a deployment spends the same 30. While Redis does not answer,
  an invitation is refused with the same `429 RATE_LIMITED` and
  `Retry-After: 5`, and nothing is sent.
- **Addresses.** Creating, editing and deleting the organization's shared
  addresses needs the `addresses.manage` permission (declared by `addresses`,
  held by Member by default); reading them does not.
- **Personal organizations.** The sole member of a personal organization is its
  Administrator. The member and invitation routes answer them as any
  administrator (their members list holds only themselves and their
  invitations list is empty); inviting is refused `422 ORGANIZATION_PERSONAL`
  (token `invite`, `details.organizationId`), because the organization is
  personal, before the role is looked at. A
  storefront hides the organization screens there by `organization.isPersonal`,
  never by the role.
- **Login and the guest basket.** When a member whose role lacks *Create and
  edit carts* signs in, their guest basket is not merged: the login answers
  `basketMerge.outcome = 'noop'` and keeps the `b2b_cart_anon` cookie, so the
  guest basket is still there.

Assigning a role, removing a member and promoting through the break-glass route
run the `customer_account.change_role` / `customer_account.remove_member`
Commands of `customer_accounts`; creating and revoking an invitation run
`organization_invitation.create` / `organization_invitation.revoke`. Each is
audited against the organization, naming the member or the operator who acted.

### What a sign-in does for other modules {#sign-in-steps}

When a customer's session has been issued, `organizations` runs the steps other
modules registered: `carts` merges the guest basket and `comparisons` takes the
guest comparison over. The same steps run after a sign-in by password, after a
second step, after a sign-in with Google or Microsoft and after a private
customer registers, which signs them in. A module that creates a customer's
session itself has to call `customerSignInCompletionPort`.

A module adds its own step to the `customerSignInStepRegistry` port:

```ts
ctx.onBoot(() =>
  lazyPort<CustomerSignInStepRegistryPort>(ctx, 'customerSignInStepRegistry').register({
    code: 'my_module.greet', // <module id>.<snake_case>, unique
    contributorModuleId: 'my_module',
    run: async ({ customerAccountId, organizationId, cookies, salesChannelId }) => {
      /* … */
    },
  }),
);
```

- Steps run one after another, in the order of their codes, before the sign-in
  is answered. There is no time limit, so a slow step delays the sign-in.
- A step whose module is switched off is skipped; this is asked at every sign-in.
- A step that fails is logged as `customer_sign_in_step_failed` with its code.
  The sign-in and the other steps go on.
- `salesChannelId` is set when the sign-in names its channel (Google and
  Microsoft); otherwise it is `null` and the request's channel applies.

The answer to the sign-in names the basket merge as `basketMerge` (`outcome` and
`destinationCartId`). Up to 0.116.0 the field was `cartMerge`; it is no longer
filled in.

An `organizationsLoginHook` contributed by a composition is deprecated. It still
runs, before the steps, and a basket it merged is not merged again.

## The organization screen

The organization screen (`/organizations/:id`) is one card of tabs. The address bar keeps the
open tab (`?tab=members`, `commerce`, `tax`, `sales`, `history`), so a link can open one directly.

| Tab | What it holds |
| --- | --- |
| **Overview** | Moderation (the status and the actions it allows), the panels other modules add under it, the registered address, the addresses buyers order with (see *Editing addresses in the admin panel* in the Addresses documentation), the hierarchy, custom fields |
| **Members & roles** | The members, **Add member**, and the roles |
| **Commerce** | Sales channels, order-confirmation e-mails, restrictions, fulfilment strategy, the price books that apply, and the panels other modules add (price display mode, ordering defaults, payers, price negotiation) |
| **Tax** | The tax ID and VAT status with **Change tax ID…**, **Change VAT status…** or, for a personal organization, **Convert to company…**; then VAT validation |
| **Sales** | The sales representatives (with `organizations:assign-sales-rep`), then the panels other modules add about selling to the organization (CRM opportunities, projects). Shown only while one of them is there |
| **History** | What was changed, by whom and when, with the values before and after (see *The change history* below) |

The Commerce tab is long, so its sections fold: each shows its heading and its one-line
description, and opens when you click the heading; **Sales channels** starts open. A folded
section keeps what you typed in it, says **Unsaved changes** while it holds a change the **Save**
has not sent, and opens by itself when the Save refuses one of its fields or its lists, or when it
starts showing an error or a warning (an overdrawn credit limit, say), and stays open while you fix
it. If you fold it again while the warning is still there, it stays folded. The panels other modules add fold with the tab's own.

For module authors: a panel in a folding section reports its unsaved work from inside its own
`EditorSection`. `useSaveParticipant` does it when it is called in a child of the section; a panel
that calls it above its section renders `<EditorSectionWork dirty invalid>` inside the section from
the participant's status. Content that must open its folded section without interrupting a screen
reader, as `role="alert"` would, carries `data-section-attention`. The `admin-kit` README, section
*Folding sections*, has the whole contract.

For module authors: the Commerce tab's panels are the admin zone `organization.detail.after`, and
the Sales tab's are `organization.detail.sales`, which hands a contribution `{ organizationId }`
and no save session — the Sales tab is not part of the screen's one Save. Contributions to
`organization.detail.after` keep working unchanged.

The Overview tab has a zone of its own, `organization.detail.overview`, directly under the
moderation panel while the organization awaits verification, is blocked or was rejected, so the
decision to make, or the reason, comes first. For an active organization the zone opens the tab and
the moderation section closes it, so the tab starts with what the people selling to it need. The place is set by the status the page was opened
with: an **Approve** leaves the section where it is. The zone hands a contribution `{ organizationId, saveSession, status }`: `status` is
the organization's current status, so a panel can show itself only while the organization is
`pending_verification`, and after a moderation decision it receives the new status. A panel that
edits something joins the screen's one Save through `saveSession`, and its unsaved changes mark
the Overview tab. Without a contribution the tab looks as it does without the zone.

Other modules may also add whole tabs to this screen, after **History**, through the record-tab
zone `organization.detail.tabs`, which hands a contribution `{ organizationId, saveSession }`: a
contributed tab either saves its own data at once or joins the screen's one Save. This module
names no contributor. The *Admin record tabs* guide, in the Architecture section of this documentation, explains how.

Switching tabs keeps every unsaved change. A tab that holds unsaved changes shows a dot, and a
screen reader hears "unsaved changes" with the tab's name.

**Moderation** offers only the actions the status allows: **Approve** and **Reject** for an
organization pending verification, **Block** for an active one, **Unblock** for a blocked one, and
none for a rejected one. A pending organization whose registry data differs from what was
submitted shows a notice; **Open VAT validation** opens the Tax tab at the VAT validation.

### The change history {#change-history}

The **History** tab lists what was done to the organization, newest first: the action, who did it
and when. A history reaches back 499 entries; when earlier ones exist, the tab says so.

For these fields it shows the value before and the value after: the name, the tax ID, the VAT
status, the fulfilment strategy with its warehouse order, and the custom fields. This holds for every write, one made by an integration or by the buyer included.
Other changes are named without values:

- the legal name, the registered address, the customer group and the order-confirmation recipients
  are named only: the recipients' addresses are not stored in the history at all;
- a custom field of the *page builder* type is named only;
- a change recorded before 0.118.0 names the fields that changed, without their values;
- creating an organization shows no values: they are on the page until something changes them.

A text longer than 500 characters is stored shortened, a list up to 50 items, and the tab says
*(shortened)*. If two values differ only after that point, the field is named without values.

Custom fields need `custom_fields:read`. Without it the history shows neither their values nor
their names. The values are never in the platform audit log, its export or the webhooks: they are
rows of `organization_value_changes`, which only this history reads.

A company's history keeps the values of its custom fields, so do not put personal data in them.

The rows are kept as long as the organization's audit entries, which the platform does not delete.
**Anonymising a private customer's organization deletes its rows**, in the same transaction. So
does converting it to a company: the history then says that it was converted and when, and holds
nothing of the private person. In a merge, what the remaining organization takes over is a row of
its own; the merged one keeps its rows, and its archived page shows its history, read only.

## One Save on the organization screen

The organization screen (`/organizations/:id`) has **one Save**, in the page header. It covers
every setting on the screen that is edited rather than acted on:

- the organization's own settings — order-confirmation e-mails (in the **Contact & notifications**
  section), fulfilment strategy, the restrictions (the allowed payment methods, delivery methods
  and warehouses) and custom fields. They no longer save on change, when you leave a field, or
  through a button of their own;
- the panels other modules contribute, each while its module is on: the **ordering defaults**
  (Quick order), the **price display mode** (Price lists) and **price negotiation** on quote
  requests (Quote requests).

Save reads "Save" while there is nothing to save and "Save 3 changes" once there is, counting the
organization's own changes and the panels' together.

- **Everything is checked first.** If any part is refused, nothing is written and every change
  stays; a summary above the sections lists each part with its problems, with **Show** to move to
  it.
- **The organization is written first**, as one change carrying only what you changed — and the
  restrictions right after it, when they changed. Then the panels, one after another.
- **If someone else changed the organization since you opened it**, nothing is saved: the screen
  reloads the latest values, discards every unsaved change on the page, and says so. No panel is
  written.
- **If the organization is saved and a panel is not**, the summary names what was saved and what
  was not ("Saved: Organization. Not saved: Ordering defaults — *reason*"). The failed panel keeps
  its changes, and the next Save writes only what is still unsaved.
- **A module switched off** while its panel holds changes: the panel goes, its changes are
  discarded, and the screen says so.
- **Leaving the page** — a link elsewhere in the admin, or closing or reloading the browser tab —
  with unsaved changes asks first.

Without `customers:manage` the organization's own settings are shown read-only, and the screen
shows Save only when one of the panels is one you may change.

**What applies immediately.** Actions on the organization are not part of the Save. They are
written the moment you use them, and leave the unsaved changes as they are. Each such section
carries an **Applies immediately** badge: inviting and directly adding members, the member list,
the hierarchy, moderation (approve, reject, block, unblock), VAT validation, the sales channels,
the roles and the sales representatives.

**Status and VAT status.** Each has one place where it is changed, and neither is part of the Save:

- The organization's **status** (pending verification, active, blocked, rejected) is changed only
  in the **Moderation** section, by approving, rejecting, blocking or unblocking; the page header
  shows it read-only. Those actions check which change is allowed from the current status, record the dates and the
  reason, and notify the customer. They are offered only with `customers:manage`; without it the
  section shows the status and the reason alone.
- The **VAT status** (VAT payer, VAT exempt, reverse charge) is shown in the page header, after the
  tax ID. For a private person, *VAT payer* reads *VAT charged*. To change it, use **Change VAT status…** on the **Tax** tab, next to **Change tax ID…**. It
  needs `customers:manage`, applies immediately and is recorded in the audit log. The VAT status
  decides the tax on every order the organization places from then on; orders, invoices and quote
  documents already issued keep theirs. Validating the tax ID does not change the VAT status.

## Join requests {#join-requests}

When the setting `organizations.registration.conflict_policy` is `join_request`, a person who
registers with the tax ID of an existing company does not get a refusal. Instead, they get an
account in a personal organization and a **join request** to that company. Depending on
`organizations.join_requests.decided_by` and the company's state, the company's Administrators
decide on the storefront or an operator decides in the queue. An approval moves the account
into the company, or into a branch the decider may choose, through `membershipPort`'s
`customer_account.organization.change` with `source: 'join_request'`. The request is the
target company's record (`@OrgScoped` on `organization_id`). An Organization merge moves the
loser's open requests to the survivor and routes them again.

The settings, both sides of the flow, approving into a branch, the operator's queue, the
notifications, the policy point, the hooks and the routes are described in the
[join-request guide](./organization-join-requests.md).

## Merging duplicate organizations {#merging-duplicate-organizations}

A **merge** declares that two organizations were always one: the duplicate (the *loser*) is
archived with a pointer to the organization that stays (the *survivor*), and everything the
loser holds follows the survivor. A merge is **forward-only** — there is no unmerge, and the
Command Bus undo is not offered for any merge Command.

The mechanism belongs to the platform; this module is the host of the `organization` record
type in it. Every other module moves its own rows that reference the loser, in its own step and
its own audited Commands. Until every module that holds such a reference has declared how its
rows follow, the preview works and a start is refused with
`409 RECORD_MERGE_PARTICIPATION_INCOMPLETE`, naming the modules in `details.modules` and each
undeclared reference in `details.references` (`module`, `entity`, `property`). This holds for
the tables of an instance's own overlay modules too, and for the key of every side table on an
organization.

How an operator merges, follows and resumes a merge in the Admin UI is the
[merge guide](./organization-merge.md).

### Who may merge, and which pairs {#merge-who-and-which-pairs}

- The permission is `organizations:merge`. It is not part of the predefined
  sales-representative role. The actor must also reach **both** organizations under the
  sales-representative reach rule; an unreachable one answers `404`, as if it did not exist.
- A personal (B2C) organization is never merged: `409 ORGANIZATION_MERGE_PERSONAL`.
- Two roots, or two members of the same tree, may merge. The loser may never be above the
  survivor (`409 ORGANIZATION_MERGE_TREE_INVALID`, `details.code: ancestor`), and non-roots of
  two different trees are refused (`different_trees`). The loser's children move under the
  survivor.
- A deleted, rejected or already merged organization is refused
  (`RECORD_MERGE_RECORD_UNAVAILABLE`), and so is a pair one of whose records is in another
  running merge (`RECORD_MERGE_ALREADY_RUNNING`). So is a loser that absorbed another
  organization in a merge whose part for a switched-off module has not caught up yet
  (`RECORD_MERGE_ALREADY_RUNNING`, with that merge's id, and the modules
  in `details.modules`): switch the module back on, let that merge finish, and merge then.

### The admin API {#merge-admin-api}

| Method and path | Permission | What it does |
| --- | --- | --- |
| `POST /api/v1/admin/organizations/:id/merge-preview` | `organizations:merge` | `{ loserId }` — refusals, per area how many records would follow, and the values that differ. Each differing field carries `writable`: `false` when taking the loser's value would change a field whose `writePermission` you lack, so the start would refuse that choice with `403`. Validation rules are not judged here, because they depend on the chosen value. When the union of the order-confirmation e-mails changes the survivor's list, `orderConfirmationEmails: { writable, permission? }` says the same of them, `permission` naming the one you lack when `writable` is `false`; absent otherwise. Writes nothing. |
| `POST /api/v1/admin/organizations/:id/merges` | `organizations:merge` | `{ loserId, fieldChoices?, customFieldChoices?, acknowledgeIrreversible: true }` — re-checks the preview and starts the merge (`202`). The deployment's field rules hold the outcome on the survivor: a chosen value that breaks a tightened rule is `422 FIELD_RULE_VIOLATION`, and a changed field whose `writePermission` you lack is `403 FIELD_WRITE_FORBIDDEN`; `details[].path` names the field, and nothing is recorded, frozen or enqueued. |
| `GET /api/v1/admin/organization-merges` | `organizations:merge` | `?state=&organizationId=` — merges both of whose organizations you reach. |
| `GET /api/v1/admin/organization-merges/:mergeId` | `customers:read` | One merge with its steps. |
| `POST /api/v1/admin/organization-merges/:mergeId/resume` | `organizations:merge` | `{ expectedVersion }` — a merge that needs attention runs again; finished steps are not repeated. |
| `POST /api/v1/admin/organization-merges/:mergeId/cancel` | `organizations:merge` | `{ expectedVersion }` — only before any record has moved. |

Every route that answers a merge answers it with `survivorName`, `loserName` and `actorName`
beside the ids (`OrganizationMergeView`), so the merge screens read no organization per row; the
loser's name is answered after it is archived too, and a name that cannot be read is `null`.

`fieldChoices` takes, per field, `survivor` or `loser` for the name, legal name, tax ID, VAT
status, registered address, customer group, credit inheritance mode and fulfilment strategy.
The survivor's value wins by default, and a field the survivor left empty takes the loser's.
Order confirmation e-mails are always the union of both. Custom-field values follow the same
rule per field and are validated against the current definitions. Status, moderation stamps and
the tree position are never offered. When the survivor takes the loser's tax ID, the loser
releases it in the same write, and the loser's latest VAT validation result comes with it.

### While a merge runs, and after {#merge-during-and-after}

- From the start until completion the loser is **frozen**: a write naming it, or moving a record
  out of it — from an operator, a buyer, an API key or another module — is refused with
  `409 RECORD_MERGE_IN_PROGRESS`. Moving a member, an address, a quote or a webhook from the loser
  to the survivor or to any other organization waits for the merge, which moves them itself; retry
  once it has completed. The same holds for moving a child organization of the loser to another
  parent (`POST /api/v1/admin/organizations/:id/parent`): the merge moves the loser's children
  under the survivor itself. Deleting a record of the loser is not refused. Writes to the survivor
  continue.
- The merge runs as a background job in phases (structure, configuration, addresses, members,
  records, finalize). A failed step is retried; when the retries are exhausted the merge stops
  in *needs attention* and can be resumed. A field rule deployed while the merge runs is a new
  cause of that: the finalize is held to validation again, and a value the new rule refuses
  stops it there; *resume* completes once the rule admits the value. A module that is switched off when the merge reaches
  it is skipped, and its part runs automatically once it is switched back on.
- After completion the loser is archived: it is soft-deleted, carries
  `mergedIntoOrganizationId`, `mergedAt` and `mergeId`, and appears in no list, picker or
  search. `GET /api/v1/admin/organizations/:id` still answers it, with the survivor's id; a
  write naming it is refused with `409 ORGANIZATION_MERGED` and `details.survivorId`.
  Server code resolves an old id with `organizationDetailsPort.resolveMerged(id)`. An
  organization merged into the loser earlier now points at the survivor too, so a pointer is
  never more than one hop.
- For module authors: the freeze and the refusal hold every reference your manifest declares
  in `merge.participates`, except one kept on the loser as history, whatever the entity's tenancy
  classification — the platform checks each ORM write. A write that sets such a reference in
  SQL or a native ORM call (`nativeUpdate`, `nativeInsert`, `upsert`) is not seen there: declare
  the participation `freeze: 'guarded'` and call `assertMergeWritable(host, ids)` from
  `@endora-commerce/platform/tenancy` before it. `check:merge-participation` finds every such
  site. An ORM update that changes such a reference **off** a frozen record is refused too, read
  from the value it replaces; a SQL or native site that changes one should also call
  `assertMergeWritable(host, currentIds)` on the value it replaces, read `for update` in the same
  transaction — the check does not find a site that omits this.
- For module authors: `check:merge-participation` and the completeness check at merge start find
  a reference by its property name only — `organizationId`, `organizationIds` and
  `*OrganizationId(s)` (`projectId` and `*ProjectId` for a project). An Organization reference
  held any other way is **not detected**: the module is reported complete, and a merge leaves
  its rows pointing at the archived loser. That covers an Organization id kept as **text** (an
  external identity mapping, a `varchar` key column) and a **polymorphic** column whose meaning
  depends on a discriminator (`entityType = 'organization'`, `targetType`, `scope`). Such a
  reference **must** be declared in `merge.participates` with a disposition (`re_point`,
  `survivor_wins`, `kept`, …), and a polymorphic one with
  `polymorphic: { discriminator, value }`:

  ```ts
  references: [
    // `targetId` holds an Organization id when `targetType` is 'organization'.
    {
      entity: 'NoteLink',
      property: 'targetId',
      polymorphic: { discriminator: 'targetType', value: 'organization' },
      disposition: 're_point',
    },
    // An external system's key for the Organization, kept as text.
    { entity: 'ExternalCustomerMapping', property: 'organizationRef', disposition: 'survivor_wins' },
  ],
  ```

  The check prints an advisory — never a failure — for a `<p>Type` or `<p>Kind` column beside a
  `<p>Id`, `<p>Key` or `<p>Ref` column that your manifest does not declare. When the
  discriminator never names an Organization or a project, say so with a
  `// merge-participation: no-host-reference — <reason>` comment on either property. A text
  reference under any other name gets no advisory: declaring it is up to you.
- `organization.merged.v1` is published once, with `organizationId` (the survivor),
  `mergedOrganizationId`, `mergeId`, `mergedAt` and `source`. It is offered for outbound
  webhooks. `organization.merge.start` is a hookable action, so a deployment can veto a merge
  before it starts. Its hook data carries the outcome it fixes on the survivor (`survivor`:
  the values after the choices and the e-mail union, and the keys that change); the outbox
  data stays ids and codes.
- Every audit entry a merge writes carries its `mergeId`, with field names and codes, never the
  values.
- When a merge stops in *needs attention*, every active administrator holding
  `organizations:merge` who reaches both organizations gets a bell entry linking to the merge;
  when it completes, the administrator who started it gets one. With `admin_notifications`
  switched off nobody is told, and the merge is unaffected.

## Audit entries

The platform audit log is one table read by every operator with
`audit_log:read`, whatever organizations they may reach, so every entry this
module writes records **names and structure, never values**: ids, status and other codes, booleans,
counts, dates, and the sorted names of the fields that changed
(`changedFields`, `changedCustomFields`). Never an organization's name, legal
name, tax ID, address, order-confirmation e-mails, block or rejection reason or
custom-field values; never a member's or invitee's e-mail address or names;
never a custom role's name or description.

- **`organization.create`** — the status and VAT status, the sales channels and
  parent by id, and the names of the fields it was created with
  (`changedFields`, e.g. `name`, `taxId`, `registeredAddress`) and of the
  custom fields stored.
- **`organization.register`** — one entry for the whole self-registration: the
  status, the names of the fields the Organization was created with
  (`changedFields`), the keys of the custom fields the buyer filled in for the
  Organization and for its first user (`changedCustomFields`, as
  `organization.<key>` and `firstUser.<key>`), and the registry lookup's
  provider and outcome codes when one was used. The first user's account has its
  own `customer_account.create` entry (see the `customer_accounts` module).
  Both are written in the registration's transaction and carry the same
  request id.
- **`organization.admin_patch`**, **`organization.set_custom_field_values`**,
  **`organization.convert_to_company`** — the codes before and after and the
  names of what changed.
- An entry whose values the history keeps carries `valueChangeId`, the id of their row. It says
  nothing without that row (see *The change history*).
- **`organization.update`** (`organizationCommandPort.update`) — the VAT status
  before and after and the names of the fields that changed.
- **`organization.delete`** — the status, VAT status, whether it is personal,
  its parent by id and its version.
- **`organization.approved`**, **`.rejected`**, **`.blocked`**, **`.unblocked`**
  — the status, the moderation dates, the approving operator by id, the version,
  and whether a block or rejection reason is set (`hasBlockedReason`,
  `hasRejectedReason`); the reason itself is on the organization's page.
- **`organization.allow_lists_replace`**, **`organization.allow_list_patch`** —
  the allowed payment-method, delivery-method and warehouse ids (for a patch,
  its kind and the ids added and removed), written in the change's transaction.
- **`organization.sales_channels.set`** — the sales channels before and after,
  by id, written in the change's transaction beside one
  `sales_channel.membership.changed` row per channel added or removed. Saving the set the
  Organization already has records nothing.
- **`organization.sales_rep_assign`**, **`.sales_rep_unassign`** — the
  representative by id. Assigning a representative already assigned, or
  removing one who is not, changes nothing and records nothing.
- Adding a member records one entry, `customer_accounts`' **`customer_account.create`**,
  written in the creation's transaction and naming the operator: the names of the
  fields the member was created with, its role by id, whether its address is
  confirmed and the keys of the custom fields it was created with
  (`changedCustomFields`), never their values. Before 0.115.0 the screen also
  wrote a second entry, `customer_account.admin_create`, which is no longer
  recorded.
- **`customer_account.update_profile`** — a member's profile edit: the names of
  the fields that changed (`email`, `firstName`, `lastName`,
  `emailVerifiedAt`), never their values. One entry per edit, written in the
  edit's transaction and naming the operator. Before 0.115.0 the screen also
  wrote a second entry, `customer_account.admin_profile_update`, which is no
  longer recorded.
- **`customer_account.remove_member`** — a member's removal, recorded against
  the Organization: the member by id and its role by id and kind. One entry per
  removal, written in the removal's transaction. Before 0.115.0 the screen also
  wrote a second entry against the member, `customer_account.admin_remove`,
  which is no longer recorded.
- **`customer_account.set_subtree_rollup`** — the member's roll-up flag before
  and after.
- **`organization_invitation.create`**, **`.revoke`** — the invitation's id and
  its role by id and kind. **`organization.invite_accept`** — the new account
  and its role by id; since 0.115.0 a Command, written in the transaction that
  marks the invitation accepted. The new account has its own
  `customer_account.create` entry.
- **`organization.tax_id_validation`** — a VAT validation: the provider and the
  outcome as codes, and whether the legal name was filled in
  (`appliedAutoFill`), never the tax ID or the legal name. Since 0.115.0 a
  Command, written in the transaction that stores the validation.
- **`organization_role.create`**, **`.update`**, **`.delete`** — as described
  under the roles above.
- **`organization.anonymized`** — the retention sweep's scrub of a personal
  organization with no live member, with no actor: whether it was already
  deleted, whether a legal name and a block or rejection reason existed, how
  many order-confirmation recipients there were and which custom-field keys
  held a value. Written only when the scrub changed something, in its
  transaction.

Entries written before an instance was upgraded to the release that made this
change are kept as they were stored.

## Global search

The admin's global search (the command palette, ⌘K / Ctrl+K) finds organizations. This module offers the fields below; which of them are used is chosen on the Global search configuration screen.

| Field | Searched by default |
| --- | --- |
| Name | yes |
| Tax ID | yes |
| Legal name | no |

Names are matched without regard to Polish diacritics, so `lodz` finds *Łódź*; a tax ID is matched in its normalised form (spaces and dashes removed, upper-cased), so `pl 526-025` finds `PL526025…`. Results are the organizations the Organizations list shows the admin — business organizations that are not deleted — for a role holding `customers:read` or `customers:manage`. For a sales representative that is the Organizations they reach; the ones assigned to them are listed first, then the others.
