---
title: Two-step verification and federated sign-in
description: TOTP two-step verification with recovery codes, Google and Microsoft sign-in, and their per-scope policies.
---

# Two-step verification and federated sign-in (`mfa`)

`mfa` adds two things to the customer and administrator sign-ins: a second
factor (TOTP authenticator apps, with single-use recovery codes) and federated
sign-in with Google or Microsoft. Both are switched on per surface — the
storefront and the Admin UI — and, on the storefront, per sales channel. An
organization can require a second factor of its own members, and a platform
administrator can reset a member's second factor. An administrator whose reach
is limited to some organizations resets only the second factor of their
buyers; a buyer outside them is answered 404, as one that does not exist.

An administrator sets up their own second factor on the **Security** tab of
**My profile** — open it from your avatar, or with ⌘K / CTRL+K,
*Account security*.

The settings, permissions and palette actions the module declares are listed on
its generated reference page.

## Federated sign-in

A buyer or an administrator can sign in with a Google or Microsoft account.
The same second-factor decision as for a password sign-in follows: an account
with an active second factor is asked for its code, and one that must set a
second factor up first is sent back to the password sign-in.

On the **storefront**, the provider account's own identity decides which
account it signs into, never the e-mail address it reports:

- A provider account **linked** to a buyer's account signs into that account.
  The e-mail address the provider reports plays no part, and neither does
  whether the provider marks it verified. Microsoft's sign-in commonly reports
  no verification at all, and a linked Microsoft account signs in all the same.
- A provider account **nobody has linked**, whose e-mail address belongs to an
  existing account, is refused with the sign-in page's
  *An account with this email address already exists* message, and nothing is
  written. The holder signs in with their password and links the provider in
  their account settings; see [Linking a provider](#linking-a-provider).
- A provider account nobody has linked, whose address belongs to no account,
  creates a new account in a personal organization where the sales channel
  allows registration without one, and is linked to it. Only an address the
  provider has verified can create an account.

In the **Admin UI**, an administrator is matched by the e-mail address the
provider has verified; no new administrator is ever created.

A provider is offered only when it is **configured** (its client credentials
are in the backend environment) **and** **enabled** in the settings for the
surface — `mfa.storefront.google_enabled`, `mfa.storefront.microsoft_enabled`
per sales channel, `mfa.admin.google_enabled`, `mfa.admin.microsoft_enabled`
for the Admin UI.

### Linking a provider {#linking-a-provider}

A signed-in buyer links Google or Microsoft from the account settings page
where two-step verification is managed. The page offers each provider the store
has enabled that the account has not linked yet:

1. The buyer confirms they are present with their current password, or with a
   code from their authenticator app when they use two-step verification. The
   check counts towards the same attempt limit as the sign-in form.
2. The storefront sends the browser to the provider with a single-use ticket
   (`POST /api/v1/account/mfa/social-links/:provider/link`), valid for five
   minutes and only for that account.
3. After the provider's sign-in, the link is written for the account whose own
   session completes it, with a history entry naming the buyer. The page then
   confirms the link.

A provider account already linked to another account is refused, and so is a
second account of a provider the buyer has already linked (`409
MFA_SOCIAL_PROVIDER_ALREADY_LINKED`): remove the existing link first. A session
an administrator opened on the buyer's behalf cannot link a provider (`403
IMPERSONATION_NOT_PERMITTED`).

Removing a link deletes it. The last link of an account with no password on
record cannot be removed until a password is set, so the account always keeps a
way to sign in.

### Configuring a provider

Register an OAuth client with each provider and give the backend its
credentials:

| Variable | Meaning |
| --- | --- |
| `MFA_OAUTH_GOOGLE_CLIENT_ID`, `MFA_OAUTH_GOOGLE_CLIENT_SECRET` | The Google OAuth client. |
| `MFA_OAUTH_MICROSOFT_CLIENT_ID`, `MFA_OAUTH_MICROSOFT_CLIENT_SECRET` | The Microsoft Entra ID application. |
| `MFA_OAUTH_MICROSOFT_TENANT` | The Entra ID tenant; `common` (the default) accepts work, school and personal accounts. |

The provider always returns to the **backend**, never to the storefront or the
Admin UI. Register these redirect URIs with the provider, where
`BACKEND_PUBLIC_URL` is the backend's public address:

```text
${BACKEND_PUBLIC_URL}/api/v1/auth/customer/oauth/google/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/customer/oauth/microsoft/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/admin/oauth/google/callback
${BACKEND_PUBLIC_URL}/api/v1/auth/admin/oauth/microsoft/callback
```

Register only the surfaces and providers you enable. The value must match
`BACKEND_PUBLIC_URL` exactly — scheme, host and port — or the provider refuses
the sign-in.

### The storefront address of each sales channel

A storefront sign-in returns the buyer to the storefront of the sales channel
it was started on: the channel's **Storefront URL** setting
(`sales_channels.storefront_url`), or `STOREFRONT_BASE_URL` when the channel
names none. That address must be the host the buyers of that channel actually
sign in on. A channel served on its own domain whose setting is empty sends its
buyers back to the `STOREFRONT_BASE_URL` storefront instead, where the sign-in
cannot finish because the browser's binding cookie belongs to the other host.

### How a storefront sign-in completes

The storefront and the backend may be on different hosts (for example
`shop.example.com` and `api.example.com`). A cookie set by the backend would
belong to the backend's host, and the storefront would never see it. So the
backend sets no sign-in cookie on the storefront's behalf:

1. The sign-in button links to the storefront's own `/auth/federated/start`. It
   keeps a random secret in a short-lived cookie on the storefront's host and
   sends the browser to the backend's `start` with the secret's digest.
2. The provider returns to the backend's `callback`. The backend checks the
   transaction, the account, the sales channel's access rule and the second
   factor, then stores a single-use code for sixty seconds and sends the
   browser to `/auth/federated/complete?code=…` on the channel's storefront.
3. The storefront redeems the code server-to-server with
   `POST /api/v1/auth/customer/oauth/exchange`, presenting the secret from its
   cookie. It receives the session (or the pending second step) and sets its
   own cookies, and the signed-out basket is carried over as after a password
   sign-in.

A code is redeemed once, only with the secret of the browser that began the
sign-in, and only on the sales channel it was started on. Any other attempt is
answered `400 MFA_FEDERATED_HANDOFF_INVALID`, and the storefront shows its
"sign-in expired" message.

The Admin UI is not affected: it talks to the backend directly, so its session
belongs to the backend's host and the callback sets it there.

## Requiring a second factor

A second factor is required of an administrator by `mfa.admin.totp_enforced` or by a role that
requires two-step verification, and of a customer by `mfa.storefront.totp_enforced` at the
request's sales channel or by their organization's policy. Sign-in and the rules below read the
requirement the same way.

- **The last factor stays.** While a requirement applies, switching off one's own last second
  factor (`POST /api/v1/admin/account/mfa/disable`, `POST /api/v1/account/mfa/disable`) is refused
  with `409 MFA_LAST_FACTOR_REQUIRED`, before the code or password is checked. The status route
  (`GET …/mfa/status`) answers `canDisable` and `disableBlockedReason` (`factor_required`), and the
  admin **My profile → Security** tab and the storefront's account security page hide the switch-off
  form and say why. An administrator's reset of somebody else's factor is not affected.
- **No encryption key, no requirement.** Without `MFA_SECRET_ENCRYPTION_KEY` no second factor can
  be set up, so no requirement is in force and nothing above is refused. Turning a requirement on
  there — either setting, or an organization's policy — is refused with
  `409 MFA_ENFORCEMENT_UNAVAILABLE`; turning one off is always accepted. A setting that is on
  while the key is missing shows *Not in force: no encryption key*, and every boot logs it at
  error level.
- **Changing the key.** Each stored secret records the id of the key it was written under, and the
  module also reads under the keys listed in `MFA_SECRET_ENCRYPTION_KEY_PREVIOUS`. To change
  `MFA_SECRET_ENCRYPTION_KEY`, move the old key there, restart, run `mfa reencrypt-secrets`, and
  empty the list once it reports nothing unreadable — *Rotating the encryption keys* in the 0.115.0
  upgrade notes. A secret under a key in neither variable cannot be checked, and the error names its
  key id.
- **Each secret is tied to its enrolment.** A secret written from 0.115.0 on decrypts only for the
  enrolment it was written for: copied into another enrolment, it fails the same way as a damaged
  one. A secret written by an earlier release keeps reading, and `mfa reencrypt-secrets` moves it to
  the current format.

## When a customer is anonymised {#anonymised-customers}

When a customer account is anonymised, its links to Google and Microsoft are deleted, with the e-mail
address each provider gave, and so are its authenticator enrolments and recovery codes. A daily pass
(queue `mfa.customer-erasure`) does the same for accounts anonymised earlier and for accounts that no
longer exist. The audit history gets one entry per account, with the numbers of rows only.
Administrators' links and enrolments are not touched.

An account that is only deleted can still be restored, so its rows stay until it is anonymised. While
this module is off nothing is deleted: see *Personal data in a switched-off module* in the *Module
lifecycle* guide.

## When organizations are merged {#when-organizations-are-merged}

The stricter policy wins: if the duplicate required a second factor and the organization that
stays did not, the organization that stays requires it from then on. See *Merging duplicate
organizations* in the Organizations documentation.
