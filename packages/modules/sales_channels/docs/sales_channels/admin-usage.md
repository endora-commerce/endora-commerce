---
title: Admin usage
sidebar_position: 2
---

# Admin usage — Sales channels

How a platform administrator drives the Sales Channels module from the Admin UI day to day. Every action below is also reachable through the module's admin HTTP API.

## Locating the area

Sidebar → **Operations → Sales channels**.

The list page shows every channel registered on the platform. The system-default channel is marked with a `System default` badge and is always present (a freshly-installed platform automatically gets a `default` channel on first boot).

## Creating a new channel

1. Click **+ New channel**.
2. Fill in:
   - **Code** — lowercase machine-friendly identifier; immutable after creation.
   - **Display name** — one field per language: the channel's own languages, every active channel's, and any language the name is already stored in. One is enough, and a save keeps every language.
   - **Theme code** *(optional)* — opaque identifier the storefront uses to pick its theme.
   - **Languages** — a searchable multi-select over the active entries of the Dictionary's languages. Type part of a code (`pl-`) or of a name (`Polish`, `Polski`) to narrow the list, press **Enter** or click to add an entry, and remove one with the **×** on its chip or with **Backspace** in the empty search box. At least one is required.
   - **Default language** — a searchable select offering only the languages selected above. Removing the language that is the current default empties this field: the form says so and cannot be saved until you choose a default again — it never picks one for you.
   - **Currencies** / **Default currency** — the same two controls over the Dictionary's currencies, with the same rule for the default.
   - **Active** *(default `true`)*.
   - **Open to anonymous visitors** *(default on)* — see [Opening and closing a store to anonymous visitors](#anonymous-access).
3. **Create channel.** The system refuses if the code is already in use, or if any language / currency code is unknown.

## Editing an existing channel

1. Click a channel's `code` in the list.
2. The edit page loads the channel in one card of three sections — **Identity**, **Languages and currencies** and **Storefront** — with the sections other modules add below it. Make changes; click **Save** in the bar at the bottom of the page, which stays in view as you scroll. The button counts what is waiting ("Save 2 changes") and does nothing while there is nothing to save.
3. If another administrator changed the same channel between your load and save, the save returns a 412 conflict banner with the current version. Refresh the page to pull the latest state and re-apply your changes.

The edit page has **one Save**. It writes the channel's own fields and, when another module adds a section to the edit page that holds changes of its own, those too: the channel first, then each section. If the channel is refused, no section is written; if the channel is saved and a section is not, a summary at the top of the form names what was saved and what was not, and the next Save writes only what is left. **Cancel** discards the unsaved changes and returns to the list without asking. Following a link elsewhere in the admin, or closing or reloading the browser tab, with unsaved changes asks first.

**Deactivate** and **Re-activate** apply at once and keep your unsaved edits: a field you changed keeps your value, every other field (the status included) shows the channel as it now is, and the next Save sends your edits without undoing the status change.

**Warehouses for this channel**, the section the Inventory module adds below the form, is not part of the Save: assigning or removing a warehouse, or making one the default, applies the moment you do it, and the section's heading carries an **Applies immediately** badge.

## Time zone of the channel {#time-zone}

The **Time zone** section of the edit page sets the zone in which customers of this channel see dates: on the store's pages, in e-mails, and in the PDFs of quotes and comparisons. The choice is one of the known time zone names, such as `Europe/Warsaw`, which is also the default.

- It is the setting `sales_channels.time_zone`, so reading it needs `settings:read` and changing it needs `settings:write`. The *Settings* screen can set one zone for every channel; a zone set on a channel's page applies to that channel only.
- Return and withdrawal periods are counted in this zone too, unless `returns.time_zone` names another one.
- Invoices, proformas, corrections and debit notes are dated and numbered by the day in this zone. A document already issued keeps its date. Change the zone only when no document was issued that day, and not around the turn of a month or a year: the next document could otherwise be dated a day before the last one.
- It does not change the other dates in the admin panel.

## Opening and closing a store to anonymous visitors {#anonymous-access}

The **Open to anonymous visitors** checkbox on the channel form decides who may use the channel's storefront:

- **On** (the default, and how every channel worked before the option existed) — anyone may browse the store; signed-in customers may use it when their Organization is assigned to the channel.
- **Off** — the store serves signed-in customers only. A visitor who is not signed in is taken to the sign-in page from every page of the store, with a notice that the store is available to signed-in business customers; nothing of the catalogue, prices or content is served to them. Business registration stays available on the sign-in page, and an Organization registered there is assigned this channel. Individual (B2C) self-registration is not offered on a closed store.

The list of channels marks a closed channel with a **Sign-in required** badge.

Whether anonymous visitors see **prices** is a separate setting, and it is not on this form: the
*unauthenticated display mode* (`pricing.unauthenticated_display_mode`). The hint under the
checkbox links to *Pricing settings*, where it is set for every channel; the *Settings* screen sets
it for one channel. *None* hides prices until sign-in. A product or category display-mode override
takes precedence over it, for anonymous visitors too. Signed-in customers see prices according to
their own display mode. Channels used to carry a price-visibility flag of their own, which also hid
prices from signed-in customers; it was retired, and every channel that had it off was given
*None* for anonymous visitors, so they still see no prices there.

One thing to keep in mind when closing a store:

- **Moderation decides who gets in by registering.** An Organization registered on a closed store is assigned that store's channel. With automatic moderation it is active at once, so anyone who registers a business there gets access; with manual moderation nobody gets in until an operator approves the Organization.

## Deciding which customers may use a store

A signed-in customer may use a store only when their Organization is assigned to the store's channel. Assignments are made on the Organization's page, in its **Sales channels** panel (see the Organizations module documentation); an Organization must keep at least one channel. A customer whose Organization is not assigned is refused at sign-in with *"This account does not have access to this store."* and, if the assignment is removed while they are signed in, sees a *No access to this store* screen listing the stores they can use.

That list links each store when the channel's **Storefront URL** setting is filled in; otherwise it shows the store's name only.

When this rule was introduced, every existing Organization was assigned the system-default channel and every channel it already had orders on, so no existing customer lost access to a store they had bought in.

## Prefixing the default language in URLs {#prefix-default-language}

On the channel's edit screen, **Prefix the default language in URLs** decides whether the
channel's default language carries its prefix in storefront addresses (`/pl/p/wiertarka`)
or not (`/p/wiertarka`). Every other language of the channel is always prefixed
(`/en/p/drill`). Under the switch the screen lists the prefix of every language of the
channel, recomputed as you change the languages. Once a change to the languages or to the
switch would move the storefront's addresses, a warning appears under the list; it goes away
if you put the value back.

- New channels start with the switch **on**. Channels that existed before the upgrade that
  introduced the switch start **off**, so their addresses did not change.
- **Switching it on** moves every default-language address under its prefix. Old addresses
  are redirected (307) to the language chosen by the visitor's `?lang=`, `lang` cookie or
  browser languages — nothing indexed or bookmarked breaks.
- **Switching it off** makes the unprefixed address the default language again; the
  prefixed one answers a permanent redirect to it.
- **Rules of _URL redirects_** follow the switch only when they name a
  language. A rule without a language matches the address exactly as the browser sends it, so
  a rule on `/p/wiertarka` keeps matching that address after the switch moves the page to
  `/pl/p/wiertarka`; a rule for the default language matches `/p/wiertarka` within that
  language, with or without its prefix, so it answers the new address.
- **Changing the channel's languages changes addresses too**: a new language gets a prefix,
  and adding a second variant of a language (`en-GB` beside `en-US`) switches both to full
  prefixes (`/en-us`, `/en-gb`) while `/en` keeps redirecting.
- **A new language can be refused** (`409 CHANNEL_LANGUAGE_URL_KEY_CONFLICTS`): a product with a URL key
  of its own in each language of the channel would use its Global key in the new one, and another
  product may have that key there. A key stored for that language earlier counts too. The message gives the number of such products and names the first
  five; the API answer lists up to 50. Give each its own key for the whole channel, then save the languages again.
- The redirects between the old and the new addresses are not kept by browsers. Each storefront
  server learns of the change within about a minute, so where several serve the shop, they can
  redirect to different addresses for that minute.
- Operators with read-only access to sales channels see the switch disabled.
- A CMS page whose slug starts with a language prefix (for example `en`) cannot be saved;
  an existing one is marked in the CMS page list as hidden by the language prefix.

## Deactivating a channel

Use the **Deactivate** button on the channel detail page. Deactivation is idempotent and reversible:

- The channel disappears from the resolver's accept list (storefront / POS requests pointing at it are refused with `INACTIVE_SALES_CHANNEL`).
- It is hidden from the "Add to channel" picker on every entity edit page.
- Existing memberships and historical Orders / Quotes still reference it.

The system-default channel cannot be deactivated.

## Hard-deleting a channel

The **Delete** button is destructive. The platform refuses the operation when:

- The channel is the system default.
- Any Order or Quote references the channel — these attributions are immutable, so the only way to free the channel is to keep it (deactivation is the right answer here).
- Removing the channel would leave one or more entities (Products, Customers, …) bound to **zero** channels — *unless* you confirm the rebind-to-Default prompt, in which case those entities are rebound to the system default in the same transaction before the channel row is dropped.

The bridge tables' `ON DELETE CASCADE` removes every remaining membership row.

## Managing membership from the entity side

Every entity edit page that supports channel membership (Products to start; the other 8 types are a mechanical follow-up) shows a **Sales channels** card near the bottom:

- The list shows the channels the entity is currently in, with a `System default` badge where appropriate.
- The picker lists channels the entity is **not** yet in. Pick one and click **Add**.
- **Remove** triggers the at-least-one-channel invariant — if the entity has only one channel left and you confirm the rebind-to-Default prompt, the system rebinds it to the system default before completing the remove.

The category editor's **Sales channels** section works the same way and applies at once, but category
assignments also decide what a channel shows: see
[Choosing which categories a channel shows](#category-assignments).

## Choosing which categories a channel shows {#category-assignments}

A channel with no category assigned shows every category. Assigning the first category to a channel
restricts it: from then on it shows only the categories assigned to it whose parent categories are all
assigned to it too. The category editor asks before that first assignment, and before the removal of a
channel's only assigned category, which makes the channel show every category again. Removing a category
from a channel also hides its subcategories there, unless it was the channel's only assigned category.
Assignments of deleted categories do not count. The section lists the channels the category is not
assigned to ("Not assigned on: …"), and names the parent categories that keep it hidden where it is assigned.

The Catalog module page describes the rule in full, under *Categories on a sales channel*.

## Multi-storefront set-up

To run two storefronts on the same backend (e.g. `serwisA.com` and `serwisB.com`), set the `SALES_CHANNEL_HOST_MAP` env var on the backend:

```env
SALES_CHANNEL_HOST_MAP=serwisA.com=channel-a,serwisB.com=channel-b
```

The host in the map is the one the **backend** is called on, so give each storefront its own address for the backend (its `BACKEND_BASE_URL` and `NEXT_PUBLIC_API_BASE_URL`) and map that address; each storefront's calls then resolve to its channel and no header is needed. Alternatively, put a reverse proxy in front of each storefront that sets the `X-Sales-Channel` header. Whichever way the channel is resolved, the storefront then names it on every call it makes to the backend, including the calls its pages make from the browser.

On each storefront:

- **products, prices and promotions** are the ones bound to its channel, and **categories** follow [Choosing which categories a channel shows](#category-assignments);
- **anonymous visitors** are served only when the channel is open to anonymous visitors;
- **signed-in customers** are served only when their Organization is assigned to the channel;
- **baskets** belong to the store they were filled in: a customer who shops on two stores has a basket on each, priced by that store.

## What admins cannot do

- Reassign an Order or Quote Request to a different channel after creation. The attribution is immutable; this is a deliberate audit guarantee, not an oversight.
- Delete the system-default channel. The boot-time reconciler will recreate it on the next platform boot.
- Force two channels to be system-default simultaneously. The partial unique index prevents it at the database layer.
