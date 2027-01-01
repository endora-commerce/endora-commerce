---
title: Transactional emails
description: Admin-editable transactional emails — subject, content and look, globally and per sales channel
---

# Transactional emails (`transactional_emails`)

Admin-editable transactional emails. Lets operators change the **subject**,
**content**, and **look** of every transactional email the platform sends —
globally and per **Sales Channel** — from the Admin UI, using an
email-client-safe WYSIWYG editor consistent with the CMS Page Builder. Each
email is described by a **definition** registered by the module that owns it
(orders, returns, organizations, inventory, …), which supplies a default
subject + default content and the set of variables the business logic
substitutes at send time.

## Concepts

- **Definition** — a registered email identified by a unique `code` (e.g.
  `order_confirmation`). Carries the owning module, declared variables (with
  sample values for preview), supported languages, and the module-provided
  default subject + content. Reconciled into `transactional_emails` at boot;
  orphaned definitions (owning module uninstalled) are pruned.
- **Content** — the admin's per-scope, per-language customization, stored in
  `transactional_email_contents`. Absence of a row means "fall back"; **Reset**
  deletes it. At send time **language beats scope**:
  1. the recipient's language across the **per-channel → global → module
     default** content — the exact tag (`de-AT`) across all three first, then
     any tag of the same primary language (`de-DE`) across all three, so a
     global `de-AT` text comes before a per-channel `de-DE` one. This step is
     skipped while that primary language is not enabled on the Languages screen;
  2. English across the same three the same way, `en-US` first;
  3. the e-mail's first language, as a last resort.

  The texts a module ships with an e-mail are in English and Polish. They are the
  starting content of the editor, not phrases of the Translations screen: another
  language is written in the editor, as the whole e-mail, and until then its
  recipients get the English one.

  The e-mail is rendered in the language of the content that answered, not the
  one asked for. A Polish recipient therefore gets the shipped Polish default
  ahead of a global English override; to change what Polish recipients read,
  edit the Polish content.
- **Blocks & Templates** — reusable email-safe fragments. Blocks are embedded by
  `code` via `EmailInsertBlock`, whole templates via `EmailInsertTemplate`; in both
  the editor offers a list to choose from. An embedded template brings its own header
  and footer blocks with it. A newsletter embeds no template, so its editor does not
  offer that block. A template can also be applied to an e-mail or saved from one,
  outside the canvas. The seeded system blocks
  `default_email_header` (renders branding via `EmailLogo` / `{{var branding.logoUrl}}`) and `default_email_footer`
  are auto-included in the default content.
  The default footer is shown in the language of the e-mail, from the `core` texts
  `emailComponents.defaultFooter.*`; a footer saved with other words is left as it is. In
  plain text the shop's name (`shop.name`) stands for the logo of the default header, and
  while no name is set there is nothing in its place.
  A system block or template cannot be deleted:
  `DELETE /api/v1/admin/transactional-emails/blocks/:id` answers
  `409 TRANSACTIONAL_EMAIL_SYSTEM_BLOCK` (`details`: `blockId`, `blockCode`) and
  `DELETE /api/v1/admin/transactional-emails/templates/:id` answers
  `409 TRANSACTIONAL_EMAIL_SYSTEM_TEMPLATE` (`details`: `templateId`, `templateCode`), with a
  sentence in the operator's language. Both were `409 VALIDATION_FAILED` until issue #638.

  **Languages of a block or template.** A block or template is written in the content
  languages of the sales channels it can be used in, by the same rule as an e-mail: the
  channels it is linked to, or every channel when it is linked to none, each language kept
  while it is enabled on the Languages screen. The Languages screen itself adds no language
  to the list. A new block or template starts in those languages, the shop's default channel's
  first, and in the platform's default language — the default channel's default language,
  else `en-US` — when the channels offer none. An integrator may still name the languages in
  `POST …/blocks` or `POST …/templates`. The detail response lists the languages it may be
  written in as `editableLanguages`. Saving content under a new language adds it, and the
  languages the block or template already holds stay; a save under a language that it neither
  holds nor may be written in is refused with `422 VALIDATION_FAILED`, as for an e-mail.

  **An embedded block or template in an e-mail's language.** An embed is looked up in the
  e-mail's own order above: the recipient's language, then English, then the e-mail's first
  language. When none of these has content, the embed is shown in its own first language that
  has content, so a block written only in Polish still appears in a German e-mail, in Polish.
  The module then logs one warning per message, listing the codes of the blocks and templates
  shown in their own language and of any embed that cannot be shown at all, with the language
  asked for; it carries no recipient data. The preview shows the embeds as the send renders
  them: the server preview looks them up in the same language as the send, and the e-mail
  editor's preview draws what `GET /api/v1/admin/transactional-emails/embeds` picks (query
  `language`, optional `salesChannelId` and `fallbackLanguage`). Above the canvas, the e-mail
  editor names each block or template that is shown in another language than the one chosen.
  The shipped default header and footer take a new language like any other block; they ship no
  German text.
- **Branding** — header logo, accent color, and the default header/footer block
  codes, resolved per scope through the Settings module
  (`transactional_emails.*`). The resolved logo is exposed to every email as
  `{{var branding.logoUrl}}`.
- **Variables** — Magento-2-style directives over the content + subject:
  `{{var path}}`, `{{if path}}…{{/if}}` (with an optional
  `{{else}}`), `{{for alias in list}}…{{/for}}`. Values
  are HTML-escaped in the HTML body and raw in the plain-text alternative. A
  missing value resolves to empty — an email is never sent with an unresolved
  `{{…}}` and a missing variable never fails a send. The admin editor exposes an
  **Insert variable** picker (subject, plain text fields, and rich text toolbar)
  fed by the email's declared variables plus branding keys.

## Email editor

The transactional (and newsletter) editors share `EmailEditorPane`:

- **Screen layout.** The transactional editor is laid out in the shell every Page
  Builder editor shares (`PageBuilderEditorLayout` from
  `@endora-commerce/page-builder-admin`): the canvas takes the full editor width, and
  one row above it carries the **Scope** (all channels, or one sales channel's
  override), the **Language** and the **Subject**. The **Language** list offers the
  e-mail's own languages and every content language of a sales channel whose
  language is enabled on the Languages screen, named in the admin's language; a
  save under any other language is refused with `422 VALIDATION_FAILED`, and the
  detail response lists the offered languages as `editableLanguages`. A language
  with no text of its own opens empty, subject and canvas, with a note that saving
  adds it. It never opens on the text its recipients get until then: English, or for
  a regional variant such as `de-AT` its primary language's `de-DE`. **Copy from …** (for example
  **Copy from English (United States)**) puts another language's subject and text on the canvas: the button
  copies from the language a send falls back to, and the menu beside it from any other
  language with text. Nothing is stored until **Save**, and copying over unsaved changes
  asks first. The detail response names the language its text is in as
  `effective.language`; when that is not the language asked for, that language has no
  text of its own. It lists the languages with text at the scope as `contentLanguages`.
  Sending and the preview still fall back as described above. The editor opens in the administrator's own language where the e-mail has
  content in it, and otherwise in the default content language of the sales channel —
  for all channels, of the shop's default channel — or in the e-mail's first language.
  This only chooses what is shown first; which language is saved or sent does not
  change. The e-mail block and e-mail template editors open in the administrator's
  language in the same way. Unlike the CMS and blog editors
  it has no collapsible settings panel — those three say which message is on the
  canvas or are part of it, so they are never hidden. The e-mail block and e-mail
  template editors use the same shell with the **Language** alone. Their **Language** list
  offers the languages the block or template may be written in (see *Languages of a block
  or template* above) and any other language it already holds, named in the admin's
  language. A language with no text yet opens on an empty canvas, with a note that saving
  adds it; another language's text is never copied into it. Switching the language with
  unsaved changes asks first, as leaving the page does. In the e-mail editor, the text of
  the chosen channel and language is read after each choice. Until it is there, the canvas
  shows that it loads, and nothing can be edited, saved, reset or previewed. A save goes to
  the channel and language the text was read for.
- Email-safe Puck palette from `@endora-commerce/email-components` (no CMS breakpoints /
  responsive stacking). **Row** opens a column-layout picker (1–6 columns) like
  CMS; columns use a fixed table at send time and the CMS 12-col grid on the
  canvas. **Column** is not listed in the palette (only inside Row). **Table** is
  the data grid (headers + rows, like CMS SimpleTable).
- The canvas is fixed at mail width (**600px**), with an Outline panel like CMS.
  Use **Preview email** for a modal HTML render with sample variable data and
  **Desktop mail (600px)** / **Narrow (320px)** options (fluid `max-width:600px`
  shell so narrow preview does not overflow).
  **Save as template** / **Apply template** sit in the toolbar's **More** menu,
  as in the CMS, together with **Clear canvas**, and work against
  transactional email templates (`email_templates`).
- `EmailLogo` shows the branding logo (no URL field). `EmailImage` supports URL or
  asset library, same as CMS. Color fields use the shared CMS color palette.
  The logo itself is set on the **Email branding** screen (below).
- `EmailRichText` reuses the CMS Rich content TipTap editor (plus Variable).
- `EmailProductCard` picks a catalog product; `EmailOrderSummary` is column/totals
  toggles and appears in the palette only when the email declares `order.items`
  (today: **Order confirmation** only). Order confirmation also exposes labeled
  detail blocks: Order ID, Billing/Shipping address, Summary, Applied discounts,
  Delivery method, Payment method (each gated on its template variable).
- **Links to products and categories.** `EmailProductCard`, `EmailProductGrid` and
  `EmailCategoryGrid` store the product or the category. The link is built when the e-mail
  is sent, for its sales channel and its language: the channel's *Storefront URL*, the
  language prefix and the channel's URL key. An e-mail or a campaign with no sales channel
  links to the shop of the default one. A product or a category with no page in that shop is
  shown without a link. To send readers of a product card somewhere else, type the full
  address in **Link (override)**; leave it empty for the product's own page.
- Content blocks include layout (`EmailSection`, `EmailRow`/`EmailColumn`, table,
  spacer, divider),
  copy (`EmailText`, `EmailRichText`, headings, callout, footer/legal), media
  (`EmailImage`, `EmailLogo`), commerce (`EmailProductCard`, `EmailOrderSummary`
  and the order detail blocks above), `EmailSocial` (icons + labels + per-link
  enable), and `EmailInsertBlock`.

## Email branding

**Messaging → Email branding** (`/transactional-emails/branding`, also under ⌘K / CTRL+K)
sets the two values every email renders with:

- **Header logo** — an image from the Assets Library. The shared `default_email_header`
  block and every `EmailLogo` block show it; with no logo the header has none.
- **Accent color** — used by buttons and highlights that set no color of their own.

The **Scope** select picks *All channels (default)* or one sales channel. A channel
inherits the all-channels value of anything it does not override: a Save sends only the
fields changed while that scope is selected, so changing the accent for one channel leaves
it following the all-channels logo. A field the selected channel sets differently from all
channels says **Set for this channel** and offers **Use all-channels value**: it shows the
all-channels value, and the next Save removes the channel's own value, so the channel follows
later all-channels changes again (`DELETE /api/v1/admin/transactional-emails/branding?salesChannelId=…&fields=…`).
Switching the scope, or following a link elsewhere in
the admin, with unsaved changes asks whether to save them, discard them or stay. Viewing needs `transactional_emails:read`; saving needs
`transactional_emails:write`. The values are the `transactional_emails.logo_asset_id` and
`transactional_emails.accent_color` settings, so they also appear on the Settings screen.

## Rendering

Rendering is performed **server-side** by the first-party `@endora-commerce/email-components`
package (React-free): the Puck content tree is walked and emitted as
table-based, inline-styled, email-client-safe HTML plus a plain-text
alternative. The admin editor reuses the same email-safe component palette.
`EmailRichText` HTML is whitelist-sanitized (`p/strong/em/u/a/ul/ol/li/br`)
before send; directive markers in text are preserved.

## Registering an email from a module

```ts
// manifest.ts
transactionalEmails: [
  { code: 'order_confirmation', name: 'Order confirmation', group: 'orders',
    variables: [{ key: 'order.businessId', label: 'Order number', sampleValue: 'ORD-1042' }] },
],

// plugin.ts (default subject + content)
emailDefaultsRegistry.register('order_confirmation', { defaultSubject, defaultContent });
```

A variable's `sampleValue` is English. When the sample reads differently in another
language — an address, a status — add `sampleValueKey`, a key in the declaring module's own
bundles (relative to its namespace, like a palette action's `labelKey`) holding the sample in
every shipped language, the English entry equal to `sampleValue`. The editor's variable list
and live preview, and the server preview, show the sample in the language being edited; the
manifest's `sampleValue` answers when the key does not resolve.

`offAfterUpgrade: true` on the entry is optional. It is for an email that an installation did not
send before: a new installation starts with it on, an upgraded one with it off, until the
operator switches it on.

The owning module sends through the `TransactionalEmailSender` port (injected by
composition), preserving its existing idempotency `messageId`:

```ts
await sender.send({
  code: 'order_confirmation',
  salesChannelId, language, to,
  messageId: `order_confirmation:${order.id}`,
  variables: { order: { businessId, items: [...] }, customer: { firstName } },
});
```

When the sender is not wired, modules fall back to their legacy in-code builders,
so behavior is unchanged in environments without the module.

A module that also keeps an in-code fallback resolves `templateEmailPort` instead, whose
`trySend` answers `false` only when no definition exists for the code. It takes the same
`code`, `to`, `messageId` and `variables`, and optionally the recipient's `salesChannelId` and
`language`: the message is rendered for that channel in that language, in the order under
**Content** above. A missing or deleted channel renders on the system-default channel, and a
missing language in the channel's default language, so a caller that names neither gets the
system-default channel in its default language. The back-in-stock e-mail passes the channel and language the subscription recorded.

## Preview

`POST /api/v1/admin/transactional-emails/{code}/preview` renders an email with
each variable's declared sample value (and any unsaved draft content), returning
`{ subject, html, text }`. The admin opens the HTML in a new tab.

The order labels — the column headers of an order summary, the totals lines and the address
tax ID — come from the `core` messages on the **Translations** screen, in the language of the
message, so a German message shows German labels once German is enabled and translated. A sent
message uses the wording of its sales channel. The editor's **Preview email**, and the hint an
order block shows on the canvas, use the language being edited and the wording set for all
channels only: a wording changed for one sales channel shows in the messages sent on that
channel, not in the editor's preview. While those messages load, or when they cannot be read,
the preview shows the built-in English or Polish labels.

## Switching an email off

The module itself is **non-deactivatable**: every deployment sends account
verification, invitations and order mail through it, so `/platform/modules`
renders it locked with that reason rather than as a toggle. The granularity that
*is* offered is the individual email — the list at `/transactional-emails`
carries a per-row switch, backed by
`POST /api/v1/admin/transactional-emails/{code}/activation` with `{ active }`.
The flip runs through the Command Bus, so it is audited as
`transactional_email.activation.set` and reversible; it drops no content, no
override and no per-channel customization. A deactivated email answers
`{ status: 'deactivated' }` at send time and **no fallback mail goes out**.

Emails required to create an account or to get back into one may not be switched
off at all: today `email_verification`, `customer_email_verification`, `organization_invitation`,
`customer_password_reset` and `customer_password_reset_by_admin`. Nor may
`newsletter_confirmation`, without which a newsletter signup under double opt-in
cannot be completed. The declaration lives on the owning module's registry entry
(`EmailDefaults.nonDeactivatable`), not in a list held by this module or by the
Admin UI, and a refused flip answers `409 TRANSACTIONAL_EMAIL_NOT_DEACTIVATABLE`
carrying that module's own reason — the same shape the module-level refusal uses.

An email that is new in a release may start switched off in a shop that upgrades
to it, so that customers get no new message until an operator decides so. Its
manifest entry says `offAfterUpgrade: true`. In a new installation it starts
switched on. This is read once, when the email first appears; from then on the
switch is the operator's.

## Delivery record

Every send leaves one row in `email_deliveries`, a table owned by the `email`
module — the transport is where a message's fate is decided, so it is where the
record of that fate lives. The row carries the recipient, the email code, the
sales channel, the message id, the business document the message delivered (an
invoice, typically), the outcome and the moment it was attempted.

The outcome is one of four, and the split is the point of the table:

| Status | Means | Typical reason |
| --- | --- | --- |
| `sent` | a mail server accepted the message | — |
| `logged` | no mail server is configured (`SMTP_URL` is unset), so the message was only written to the server log and reached nobody | — |
| `suppressed` | the platform deliberately did not send | `deactivated` (an operator switched this email off), `duplicate_message_id` |
| `failed` | the message was meant to go out and did not | `transport_error`, `no_transport`, `no_definition` |

An operator asking "did the customer get the invoice" therefore gets an answer
that outlives a log rotation, and one that does not confuse a configuration they
chose with an outage. A `logged` message is never reported as sent: the sender
answers `logged` to the module that asked, so an invoice issued on an instance
without a mail server says its email was not sent, and a reminder that would have
gone to the bell and by email is recorded as delivered to the bell alone. This is **best-effort delivery with a durable record**, not
guaranteed delivery: there is no retry queue and no outbox, a resend stays an
operator action, and a message lost between the business write and the transport
call is lost. There is no admin screen over the table yet — it is read from the
database.

When a customer account is anonymised, the `customers` module asks `email`
(`emailDeliveryAnonymizationPort`) to scrub every record addressed to that
account's address, compared case-insensitively: the recipient becomes the
anonymised marker and the subject, the envelope and the transport's error text
are cleared, while the message id, email code, status, reason, sales channel,
document reference and attempt time stay. Each scrubbed record gets one
`email_delivery.anonymized` audit entry.

The record keeps neither the message nor its links and tokens: a sender puts ids
into the envelope, and names a message by a digest where one link means one
message. The console driver is different: it writes whole messages, links
included, to the server log, so it fits only a local or demo shop that holds no
real customer data.

## Permissions

- `transactional_emails:read` — view emails, blocks, templates, branding, preview.
- `transactional_emails:write` — edit content, branding, and manage blocks/templates.

## Registered emails

All pre-existing transactional emails route through this mechanism: orders
(confirmation, comment, reorder, admin-created), returns (authorized, rejected),
organizations (verification, invitation, new-registration, approved, rejected), and inventory
(low-stock, back-in-stock). Two net-new emails are also registered and dispatched
via event subscribers: payments (`payment_status_changed`, on payment
received/failed) and shipments (`shipment_created`, on shipment created).

Other modules register their own: carts (`cart_approval_requested`,
`cart_approved`, `cart_rejected`), invoices (`invoice_issued`,
`invoice_correction_issued`, `debit_note_issued`, `proforma_issued`), quote requests
(`quote_request_pdf` and the eleven `quote_request_customer_*` /
`quote_request_operator_*` notification emails), CRM (`crm_event_reminder`),
projects (`projects_stage_deadline_alert`) and tasks (`tasks_task_reminder`,
`tasks_daily_digest`). Which of them an instance lists depends on the modules it
has installed.
