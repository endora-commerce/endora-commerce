---
title: Customers
description: Customer lifecycle over `customer_accounts` — company and personal Organizations, sales-rep assignment and the admin customer surface
---

# Customers (`customers`)

Customer (Klienci) lifecycle business logic layered on top of the
`customer_accounts` data module. **Every customer belongs to an
Organization** — a company for B2B, a single-member *personal* organization for
an individual, and `customer_accounts.organization_id` is
`NOT NULL`. "Standalone" throughout this page means *outside a company
organization*, never *without one*: such a customer is their own tenant, and the
organization-scoped features a company offers (invitations, credit limit, a
sales-rep assignment) are simply absent for them rather than
switched off by a special case.

## Capabilities

**Storefront (self-service)**

- Standalone registration, gated per sales channel by the
  `customers.allow_registration_without_organization` setting: the value set
  for the channel the request resolves to applies, then the all-channels value.
  On success the
  account and its personal organization are written in one transaction and the
  new account is logged in automatically. While the setting is off, the
  storefront's `/register-customer` page shows a notice with a link to the
  organization registration instead of the form, so a visitor does not fill
  it in only to be refused. The new account is asked to verify its e-mail
  address; it can order and use the account meanwhile (see *Verifying a
  customer's e-mail address* in the `organizations` module).
- A first sign-in through an external identity provider (for example Google)
  creates an account under the same setting, read for the sales channel the
  sign-in was started on. Where the setting is off for that channel, no
  account is created and the visitor is sent back to the sign-in page with a
  prompt to create an account first.
- One address book for every customer: their Organization's. An individual sees
  it as *My addresses* (`/addresses`), a company member as *Organization
  addresses* (`/organization/addresses`). Checkout offers and saves to the same
  book. It is served by `organizations` over `addresses`, not by this module,
  so it keeps working while this module is switched off.
- Default payment method and delivery method. The default addresses are read
  from the Organization book, where they are set.
- Change password; read-only history of own orders and quote requests.
- **E-mail language.** The account page (`/account`) shows the language the
  customer's e-mails are written in, under *Two-step verification*, as a list
  of the store's languages named in their own language, with *Save*. The
  account records a language on its own when it is created and, if it has
  none yet, at the next sign-in (see `customer_accounts`); this is how the
  customer changes it, and only this replaces it. A language the store does not
  offer is refused (`422 PREFERRED_LANGUAGE_NOT_OFFERED`). If the stored
  language is no longer offered by the store, the page says so and preselects
  the language its e-mails are sent in instead. On a store with one language,
  and while this module is switched off, the row only names the language and
  offers no control.

**Admin (oversight)**

- Customer list (search + status/organization/group filters) and a detail view
  showing creation date, customer group, organization, blocked status, last
  login and the customer's **e-mail language** — read-only, named in the
  admin's language with the tag beside it (for example *English (US)* `en-US`),
  and *Not set — the store's default language is used* while the account has none. Staff with
  `customers:read` see it; only the customer changes it.
- Block / unblock and soft-delete / restore, with role-based authority: a
  Platform Administrator may act on anyone; otherwise the authorized salesperson
  is the one inherited from the customer's Organization. A personal organization
  never carries a sales-rep assignment, so the unassigned-organization fallback
  leaves a standalone customer open to any salesperson — on the customer list,
  the customer screen and every tenant-scoped read as well as for these actions,
  since the reach rule is one rule on every surface (issue #305). An org-owner depletion
  guard refuses blocking, deleting or detaching the last active holder of a
  company organization's Administrator role (`409 ORG_OWNER_DEPLETION`);
  blocked administrators do not count. It
  does not apply to a personal organization, whose sole member is its
  Administrator: blocking or deleting that customer is allowed. If another change
  to the same customer's organization or role lands while the action waits its
  turn, the action is refused with `409 VERSION_CONFLICT`: reload the customer
  and try again.
- Impersonation; audited as `impersonation.start` / `impersonation.end`. The
  answer names the customer's `organizationRole`, and the impersonation acts
  with exactly that customer's organization permissions. On the customer
  detail, *Impersonate* first asks for an optional reason (for example a ticket
  number), stored with the session record rather than in the audit log. Once the
  support session starts, the screen links to the storefront, where you act as
  the customer in the same browser, and offers *End support session*; the
  storefront's banner ends it too. The link opens the storefront of the sales
  channel you started on, also when it is served from another host than the API.
  It signs the storefront in once, within two minutes; opened again while that
  storefront holds the support session for that customer, it opens the account.
  A browser without that session, including one still in another customer's
  support session, needs a new start. While that session is open the screen offers
  no second start. A refused start is shown in the dialog.
  With the `product_visibility_rules` module on, an administrator whose role has
  limited product visibility cannot start one: *Impersonate* stays in the menu,
  disabled, with a short reason as its second line, and
  `POST /api/v1/admin/customers/:id/impersonate` answers `403 FORBIDDEN` with
  `details.reason: "product_visibility_restricted"` after the
  `customers:impersonate` check and before the customer id is checked or looked
  up, so the answer is the same whether the customer exists. With the module
  absent or off the action works as before. The *Product visibility rules* page
  describes the rule.
- Admin-triggered password reset (emails a set-password link). The e-mail is the
  `customer_password_reset_by_admin` transactional e-mail, which a store edits under
  **Transactional emails** like any other; it is written for the sales channel the
  customer's organization registered on, while it is still connected to it, else for the only
  active channel it is connected to, else for the default one: in the
  customer's e-mail language when that channel offers it, else in the channel's default one, with a
  link to the reset page, in the same language, of that channel's shop (its **Storefront URL**, else
  `STOREFRONT_BASE_URL`). It cannot be
  switched off, because it is how the customer gets back into the account.
- NIP/VAT validation (VIES / Biała lista port).
- Organization assign, and detach-from-organization, which moves the customer to
  their own personal organization rather than leaving them without one.
  Direct customer-group assignment (overrides the Organization's group when
  resolving pricing and promotions).
- Read-only orders, quote requests, (current + abandoned) carts and consents to e-mails, on the
  screen's **Activity** tab.
- An "online customers" view backed by recent session activity.

**One Save on the customer screen.** The customer screen (`/customers/:id`) has one Save in its
header (kept in reach at the bottom of a narrow screen). It covers the customer's **custom fields**
and the panels other modules contribute, each while its module is on: the **ordering defaults**
(Quick order) and the **price negotiation** override (Quote requests). None of them saves on its
own any more. Save reads "Save 2 changes" once there is something to save.

- Everything is checked first; if any part is refused, nothing is written.
- The custom fields are written first. If they are refused, no panel is written, and the reason
  is shown at the field.
- If the custom fields are saved and a panel is not, a summary under the header names what was
  saved and what was not ("Saved: Customer. Not saved: Ordering defaults — *reason*"); the next
  Save writes only the panel.
- While a price-negotiation change is unsaved, the panel hides its "Effective: …" line, which
  describes the stored value; it comes back once the change is saved.
- Leaving the page — a link elsewhere in the admin, or closing or reloading the browser tab — with
  unsaved changes asks first.

Save is shown to an operator with `customers:manage`, or one who may change one of the panels.
**Three tabs.** The screen is one card with three tabs. **Profile** holds the account information
with the **Organization** and **Customer group** fields, the addresses (read-only here, with a link
to the organization, where they are edited), the panels other modules
add, and the custom fields; **Activity** holds the orders, quote requests, carts and e-mail
consents; **History** holds what was changed on the account (see *The change history* below). A link can
open a tab directly (`/customers/:id?tab=activity`, `?tab=history`). While something on Profile is unsaved, its
tab says so, and switching to another tab keeps the change.

**E-mail consents**, on *Activity*, lists every consent the customer has given to e-mails, withdrawn ones
included, because they are the proof: when it was given, at checkout or in the account, for which shop
and in which language, the sender, the exact text, when and how it was withdrawn, and the last e-mail sent
under it. It is read only. To withdraw a consent for a customer, impersonate them and open *E-mail
consents* in their account; nobody can agree for them. A consent asked for by a module that is off is
headed by its code. *Not withdrawn* does not mean that e-mails go out now: they stop while the sender's
legal name differs from the one shown. Newsletter consents are in the *Newsletter* module.

For module authors: other modules may add tabs to this screen, between **Profile** and
**Activity**, through the record-tab zone `customer.detail.tabs`, which hands a contribution
`{ customerId, saveSession }`: a contributed tab either saves its own data at once or joins the
screen's one Save. This module names no contributor. The *Admin record tabs* guide, in the Architecture section of this documentation, explains how.

### The change history {#change-history}

The **History** tab lists what was done to the account, newest first: the action, who did it and
when. A history reaches back 499 entries; when earlier ones exist, the tab says so.

For the **first name**, the **last name** and the **custom fields** it shows the value before and the
value after, whoever made the change: an operator, an integration or the customer. Other changes are
named without values:

- the e-mail address: the history says that it changed, and the old one is not stored in the history;
- the organization, the role and the e-mail language; the history does not name the other organization;
- a block says whether the shop or the customer's organization made it and whether a reason was given,
  not the reason itself;
- a password change, two-step verification and a support session (impersonation) without any detail,
  so without the reason given for the session;
- a custom field of the *page builder* type;
- a change recorded before 0.118.0 names the fields that changed.

A text longer than 500 characters is stored shortened, a list up to 50 items, and the tab says
*(shortened)*. Creating an account shows no values: they are on the page until something changes them.

The tab needs what the page needs: `customers:read`, and the customer in the reader's reach. Custom
fields need `custom_fields:read` too; without it the history shows neither their values nor their
names. When a customer moves to another organization, an operator who does not reach every
organization (a sales representative) sees the changes made before the last move without values: the
field, the date and the author only. An operator without that limit sees the values.

**What is stored, and for how long.** The values are personal data: names and custom fields. They are
rows of `customer_account_value_changes`, owned by the *Customer accounts* module, which only this
history reads; they are never in the platform audit log, its export or the webhooks. They have no time
limit of their own: they are kept as long as the account and are **deleted when the account is
anonymised**, in the same transaction. Add this to your record of processing activities.

The account actions — block, password reset, two-factor reset, impersonate and delete — are in the
header's **More** menu, with Delete last and set apart. A blocked customer shows **Unblock** beside
it, and a deleted one shows **Restore** instead of the menu. These actions, the Organization and
the Customer group are not part of the Save: they apply the moment you use them — the account
section carries an **Applies immediately** badge — and the result of an action is said beside the
header's buttons. Block, two-factor reset and delete ask for confirmation first, naming the
customer and what the action does; a refusal is shown in the confirmation.

## Deletion & anonymization

Deletion is a soft-disable: login is denied, the account is hidden, and sessions
are revoked, while orders, quote requests, and audit history are retained.
Within a configurable retention window (`customers.deletion_retention_days`,
default 365) an authorized actor can restore the account. After the window the
anonymization sweep of *Customer accounts*
irreversibly scrubs personal data, and restore is no longer possible: from the moment the window elapses,
restore answers `409 CUSTOMER_RESTORE_WINDOW_ELAPSED`, even if the sweep has
not reached the account yet. The account loses its e-mail, name, password and
all custom field values. For an individual, the sweep also scrubs their
personal organization: its name, registered address, legal name,
order-confirmation e-mails and all custom field values are cleared, and all
its saved addresses, including the ones the customer had already deleted, are
blanked (`-`, no phone, country kept) and soft-deleted (a deleted one keeps its
deletion date), one `address.anonymized` audit entry each. This happens
even if an operator has
already deleted that organization. Placed orders keep their address snapshots.
The anonymization audit entries record that the data was erased, not the data
itself.

The delete dialog also asks what else should end with the account. With the Newsletter module on, and only
when the account has an active or pending subscription, it offers **Also unsubscribe from the newsletter**, already
selected; see the Newsletter module's documentation. If the account is deleted but the unsubscribe fails, the
dialog stays open, says so and offers to try again. If the question itself cannot be loaded, the dialog says so
and deletes the account only when you confirm once more.

With the Returns module on, and only when a refund is still owed to the customer, the dialog also tells you to
let the customer know that the bank account number given for that refund is kept until 30 days after it is paid
out. A case where nothing is owed, because no payment was recorded for the order, keeps no number. The rest of
their data in returns goes when the account is anonymised; see *The account of the refund* in the
Returns module's documentation. Only operators who may read returns see this note. If it cannot be checked, the
dialog says so and still deletes the account; if you confirm before the check is back, the dialog waits for it and
says what it found before you confirm again, as it does for the newsletter.

A module adds such a question through the admin zone `customer.delete.choices`, which hands it
`{ customerId, saveSession }`. `saveSession` is the dialog's own: a choice staged with `useSaveParticipant` is
written after the deletion, through the module's own route, and not at all if the deletion is refused.
`DELETE /api/v1/admin/customers/:id` knows nothing of these choices, so an integration that calls it deletes the
account and changes no subscription.

The customer's consents to e-mails are kept after anonymization as proof, for the shop's period (*Retention of kept data*, 6
years by default) after the end of the year they ended or were last used in. The proof holds the customer's e-mail address, encrypted, when an
encryption key is configured, so it is still personal data: see *Consents to e-mails* in the `customer_accounts`
module. The delete dialog says so for a customer who gave any consent, with the period and whether the address is
kept, as `customer_accounts` states them.

Reasons that operators wrote about the customer are erased too: the account's
block reason and, for an individual, the block and rejection reasons on their
personal organization. A company organization keeps its reasons. The block or
rejection itself stays, so the customer screens still show the status and its
date, without a reason. The anonymization audit entries record only that a
reason existed.

The audit history written earlier about the customer is erased in place as
well. This covers the entry for the block with its reason, profile edits, and
address changes. It applies to the rows about the account and, for an
individual, about their personal organization and that organization's
addresses (including the ones the customer deleted earlier). Every row keeps its action, actors, time and object, and every
recorded field keeps its name. Names, e-mails, addresses, free text and every
custom field value become `[erased]`, which the audit viewer shows as *Erased*.
On the rows the customer wrote for themselves, the IP address and user agent
are erased too. Rows about other records, such as the customer's orders, keep
their state, action, object and time, but the customer's IP address and browser
are erased on whatever record the entry sits. That includes entries written
before 0.110.0, which name no acting customer. An entry an operator wrote
keeps the operator's address. Each anonymized customer gets one `audit.redacted` entry,
written by the system, that holds only counts and ids. The erasure changes
audit entries only: consents and withdrawal statements stay in their own
stores. The rule itself is
described in the audit log module's documentation, under *Redaction on
anonymisation*. The history is erased before the account itself, so an account
counts as anonymized only once its history is erased too.

When the redaction rules change, the sweep redacts the history of accounts
anonymized earlier again, by the current rules, in bounded daily batches until
none is left. The account records which version of the rules last redacted its
history. Only the history is redacted again: nothing else about the account
changes, and no anonymization event is sent a second time.

The sweep also erases the reasons operators and approvers gave for rejecting
the account's carts, keeping each cart's status; the carts module documents
what it erases and what it keeps (*Audit retention*).

It also scrubs the platform's record of every e-mail sent to the account's
address. On each record the address, the subject, the message context (which
can hold a rejection reason) and the mail server's error text are erased. The
record keeps which e-mail it was, when it was attempted and whether it was sent,
so an operator can still answer whether a message went out. Each record changed
gets one `email_delivery.anonymized` audit entry, written by the system, with
nothing else in it. The address is matched without regard to letter case.
Records of e-mails sent to an account anonymized before this release are not
reached, because that account's address is already erased.

The sweep runs once a day, in the worker process, so an account is anonymized up
to a day after its window elapses. **It goes on while this module is switched
off:** it belongs to `customer_accounts`, which cannot be switched off. What
stops with this module is deleting and restoring accounts. A run first checks
whether any account is due or any earlier scrub is left to finish, and when
none is it does nothing and writes no audit entry. If that check cannot be
answered, the run goes ahead. Two runs that overlap anonymize an account once.

The sweep scrubs the personal organization and its addresses first and the
account last. If a run is interrupted, the account is picked up again on the
next run, which completes the remaining steps without repeating the audit
entries of the steps already done. An account that cannot be anonymized does
not hold up the others: the run anonymizes the rest and then reports the failed
account ids.

The same holds when what the sweep erases grows. Anything a run under an earlier
release left on an anonymized account or on its personal organization, such as
custom field values, a legal name, order-confirmation e-mails or a block or
rejection reason, is erased by the next run, whatever the retention window is
set to now. That run records one more audit entry for each record it changes,
keeps the original anonymization date, and does not announce the anonymization
again, so what other modules do on anonymization, such as Forms erasing the
customer's entries, does not run a second time.

## The personal address book is removed

This module used to keep a second, *personal* address book
(`customer_addresses`), and no order could be placed to one of its addresses.
It was removed in two releases. Release 1 (0.110.0) retired it: its endpoints
answered `410 Gone`, and a one-time background job moved an individual's rows
into their personal organization's book and erased every other row. Release 2
(0.118.0) dropped the table and the remaining code:

- The former endpoints `GET` and `POST /api/v1/me/customer/addresses`,
  `PATCH` and `DELETE /api/v1/me/customer/addresses/:addressId`,
  `PUT /api/v1/me/customer/addresses/:addressId/default` and
  `POST /api/v1/admin/customers/:id/addresses` answer `404`, like any unknown
  route. The error code `CUSTOMER_ADDRESS_BOOK_RETIRED` is gone.
- `PUT /api/v1/me/customer/defaults` accepts only the payment and delivery
  method. A body naming `billingAddressId`, `shippingAddressId` or any other
  field answers `400 VALIDATION_FAILED` and changes nothing.
- The customer's *Addresses* section in the Admin UI lists the Organization
  book only, and `GET /api/v1/admin/customers/:id/addresses` answers
  `{ organization }`.
- The upgrade to 0.118.0 refuses while any live row of the table is left, a row
  the job refused included, and changes nothing. It names both counts and the
  upgrade note *Personal address book removed (release 2 of 2)*, which says how
  to clear them.
- At each boot of a process that runs workers, the job's queue
  (`customers.address-book-retirement`) is removed from Redis with whatever a
  release-1 process left in it.

The audit entries written about the table's rows (`customer_address.*`) stay,
and the audit log still shows them. Their recorded values are ids, codes, dates
and flags, never an address.

## Public surface

Admin routes are gated by `customers:read` (reads), `customers:manage`
(mutations), and `customers:impersonate` (impersonation).

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `POST /api/v1/customers/register` | anon | Standalone registration (setting-gated) |
| `GET /api/v1/storefront/settings/customer-registration` | anon | Whether standalone registration is offered (`allowRegistrationWithoutOrganization`) |
| `GET /api/v1/me/customer` | customer | Own profile, with `organizationRole`, the effective `permissions` and `preferredLanguage` (`null` while unknown) |
| `PATCH /api/v1/me/customer/preferred-language` | customer | Body `{ preferredLanguage }`: the customer's e-mail language. A language the request's sales channel offers, matched without regard to case and stored as the channel spells it; answers `{ data: { preferredLanguage } }`. Otherwise `422 PREFERRED_LANGUAGE_NOT_OFFERED`. Audited as `customer_account.set_preferred_language`, without the language |
| `POST /api/v1/me/customer/change-password` | customer | Change password. Refused in a session an administrator opened on the customer's behalf (`403 IMPERSONATION_NOT_PERMITTED`), before the current password is checked. A successful change signs the account out of every other session (the one the request was made from is kept), retires its outstanding reset tokens and withdraws any sign-in it had begun and not finished. |
| `GET /api/v1/me/customer/defaults` | customer | Default payment/delivery method, and the Organization book's default addresses |
| `PUT /api/v1/me/customer/defaults` | customer | Set the default payment/delivery method. A body naming any other field, `billingAddressId` or `shippingAddressId` included, answers `400 VALIDATION_FAILED` |
| `GET /api/v1/me/customer/orders` | customer | Own order history |
| `GET /api/v1/me/customer/quote-requests` | customer | Own RFQ history |
| `GET /api/v1/admin/customers` | admin | List (authority-scoped). `customFieldFilters` — the Customer custom fields marked as list filters, as JSON, the shape the Orders and Projects lists take; a field the list does not offer answers `400 CUSTOM_FIELD_FILTER_UNAVAILABLE`, naming it. A filter narrows what the caller reaches, never widens it |
| `GET /api/v1/admin/customers/custom-field-filters` | admin (`customers:read`) | `{ data: CustomFieldListFilterField[] }` — the Customer custom fields marked as list filters |
| `GET /api/v1/admin/customers/:id` | admin | Detail. `?extensions=<moduleId>[,…]` attaches the values those modules hold for the customer as `extensions` (the fields modules add to the customer page, `specs/193-admin-form-extensions/`); a module that does not serve the customer is left out. Without the parameter the response is unchanged |
| `POST /api/v1/admin/customers/:id/block` · `/unblock` | admin | Block / unblock |
| `DELETE /api/v1/admin/customers/:id` · `POST .../restore` | admin | Soft-delete / restore |
| `POST /api/v1/admin/customers/:id/impersonate` | admin | Start impersonation |
| `POST /api/v1/admin/customers/:id/password-reset` | admin | Email a set-password link |
| `POST/DELETE /api/v1/admin/customers/:id/organization` | admin | Assign / unassign organization. Assigning a customer to another customer's personal organization answers `422 ORGANIZATION_PERSONAL` (token `assign_member`) and writes nothing; the owner may be assigned back to their own |
| `PUT /api/v1/admin/customers/:id/customer-group` | admin | Set / clear customer group |
| `PATCH /api/v1/admin/customers/:id/custom-fields` | admin | Merge the customer's custom-field values (`customers:manage`); a refused value answers `422 CUSTOM_FIELD_VALUE_INVALID` and writes nothing. The body key `extensions` carries the values of the fields modules add to the customer page, per module id, handed to `customer.custom_fields.update`; a key no present module claims answers `422 COMMAND_EXTENSION_UNCLAIMED`. With no customer field keyed `extensions`, a value that is not such an object answers `422 VALIDATION_FAILED`. With a customer field keyed `extensions` (made before the key was reserved), the key means that field, and module values sent under it answer `422 CUSTOM_FIELD_EXTENSIONS_KEY_TAKEN`. Nothing is written on any refusal |
| `GET /api/v1/admin/customers/:id/addresses` | admin | Read-only: `{ organization }` — the customer's Organization book |
| `POST /api/v1/admin/customers/:id/vat-validate` | admin | Validate a NIP/VAT number |
| `GET /api/v1/admin/customers/:id/orders` · `/quote-requests` · `/carts` | admin | Read-only history panels |
| `GET /api/v1/admin/customers/:id/communication-consents` | admin | Read-only: the customer's consents to e-mails, withdrawn ones included, and `proofKeeping`: for how many years their proof is kept after a deletion and whether with the address (`customers:read`) |
| `GET /api/v1/admin/customers/:id/history` | admin (`customers:read`) | The customer's change history, newest first (`?limit&cursor`), with values (see *The change history*). `404` outside a sales representative's reach, as for a customer that does not exist |
| `GET /api/v1/admin/customers/online` | admin | Currently-online customers |

## Settings

| Code | Type | Default | Purpose |
| --- | --- | --- | --- |
| `customers.allow_registration_without_organization` | boolean | `false` | Gate standalone registration, per sales channel |
| `customers.presence_freshness_minutes` | number | `10` | "Online" threshold |

How long a deleted account can be restored, `customers.deletion_retention_days`, is a
setting of `customer_accounts`, in the group *Deleted customer accounts*. It can be read and
changed while this module is off.

## Schema

- `20260611T140403_customer_accounts_lifecycle.ts` (owned by `customer_accounts`) — adds `customer_group_id`, block state
  (`blocked_at`, `block_reason`, `block_source`, `blocked_by_*`), and
  deletion/anonymization state (`deletion_requested_by_admin_user_id`,
  `anonymized_at`) to `customer_accounts`.
- `20260611T140404_customers_customer_addresses_init.ts` — the `customer_addresses` table (one default
  per `(customer, kind)`), the personal address book.
- `20261105T180317_customers_address_book_retirement.ts` — the retirement job's provenance columns
  (`merged_into_address_id`, `merged_at`, `merge_refusal`) and an index over the rows it had yet to
  process.
- `20261227T163343_customers_drop_customer_addresses.ts` — drops `customer_addresses`. It refuses,
  changing nothing, while any live row is left, and names how many the job has not processed and how
  many it refused. Its `down()` re-creates the table empty.

Since that migration the module owns no table.

Default payment/delivery preferences reuse the `quick_order_default_preferences`
table; no new table is introduced for them.

## Global search

The admin's global search (the command palette, ⌘K / Ctrl+K) finds customers. This module offers the fields below; which of them are used is chosen on the Global search configuration screen.

| Field | Searched by default |
| --- | --- |
| E-mail | yes |
| Name | yes |

A result shows the name, the e-mail, the organization and whether the account is blocked, and opens the customer. Deleted and anonymized accounts are not found. Customers appear for a role holding `customers:read`, and a sales representative sees the customers their Customers list shows them.
