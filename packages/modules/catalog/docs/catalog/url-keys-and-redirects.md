---
title: URL keys and redirects
---

# URL keys and redirects

Products and categories both have URL keys: the last segment of their storefront address, set once
for everywhere and, where needed, differently per sales channel and language. This page describes
products first, then categories, which follow the same key model with rules of their own for
uniqueness and for redirects.

A product's storefront address is `/p/<key>`. The key follows the product scopes — Global, Channel
and Channel × language:

- **Global key** — the product's `slug`; it is the key wherever the product has no key of its own;
- **Channel key** — one per sales channel, in every language that channel offers;
- **Channel × language key** — one per channel and language, overriding the Channel key there.

There is no language-only key. The **effective key** at a sales channel and language is the
Channel × language key, else the Channel key, else the Global key. Every product URL the platform
emits — the storefront's canonical and alternate-language links, the sitemap, a redirect target,
the preview address in the admin — uses the effective key, under the language's path prefix.

A key text belongs to **at most one product per sales channel**, across all the channel's
languages; the same product may use it in several languages. A Global key equals no other
product's Global key, Channel key, Channel × language key or redirect anywhere. Changing a key
keeps the previous one as a permanent redirect at that channel and language, straight to the
product; redirects are kept until an operator deletes them. Redirects are served while the `seo`
module is switched on; with `seo` off an old key answers "not found", and the redirects come back
when `seo` is switched on.

A Global key that a Channel key replaces is a former address on that channel, so it too leads to the
product only while `seo` is on. A key replaced in one language only is different: while another
language of the channel still uses it, it leads to the product's address in the requested language,
as a temporary redirect, with `seo` on or off.

Once every language of the channel has a key of its own, no page answers at the Channel key any
more. Like a replaced Global key, it is then a former address and leads to the product in every
language of the channel while `seo` is on, whether the languages were changed together or one after
another. The Channel key itself stays the product's, so no other product of the channel can use it.

A rule of *URL redirects* (`url_redirects`) on a product's old address answers
before the product's own redirect, because the storefront applies those rules before any page. The
rule list shows the products' redirects read-only, as *Kept by products and blog*. The two are
switched separately: switching `seo` off does not stop the rules of URL redirects, and switching URL
redirects off does not stop the products' redirects.

## Managing keys

In the product editor the URL key is one field at the editor's scope, like the name: at Global it
is the Global key, at a channel or a channel and language it either shows "Use value from *parent
scope*" or holds the key of its own. It is saved with the rest of the scope by
`PUT …/products/:id/scoped-values` (`urlKey`). While the `seo` module is on the editor also lists
the redirects the old keys keep — at the editor's channel and language, at every language of the
channel, or all of them at Global.

For API clients, `GET /api/v1/admin/catalog/products/:id/url-keys` (`catalog:read`) answers every
key, the effective key and URL at each channel and language, and the redirects; `PUT` on the same
path (`catalog:write`) writes keys:

```json
{
  "globalKey": "cordless-drill",
  "channelKeys": [
    { "channelId": "<retail-uuid>", "key": "wiertarka" },
    { "channelId": "<retail-uuid>", "languageCode": "en-US", "key": { "inherit": true } }
  ]
}
```

An entry without `languageCode` (or with `null`) is the Channel key; one with a language is the
Channel × language key. A list or key left out is unchanged; `{ "inherit": true }` removes the key at
that scope, so the inherited key applies there again. `null` is refused: the URL key is required.
A key is lower-case kebab case, at most 160 characters. A key for a language the channel does not
offer, or for a channel that does not exist, is refused with `422 SCOPE_INVALID`. A key may be set on
a sales channel the product is not in, before it is added there or after it left: the editor shows
such a key as **No longer applies**, it stays reserved for the product there, and it can be removed.

- **A key another product holds** in that channel, in any of its languages, is refused with
  `409 URL_KEY_TAKEN`; each entry of `details.conflicts` names the key and its channel and
  language, and the holding product (`heldByProductId`, `heldByProductName`) only when the caller
  may see it. Both holder fields are optional: an administrator whose product visibility is
  restricted gets no holder for a product hidden from them. A deleted product's Global key stays
  taken; its Channel and Channel × language keys are released.
- **A key that is another product's redirect** answers `409 URL_KEY_REDIRECT_TAKEOVER_REQUIRED`,
  naming the product that would lose the redirect (`details.takeovers`; `losingProductId` and
  `losingProductName` are optional too). Sending the same request again with the key in
  `confirmTakeover` takes it over. Only an operator can do this; an integration never takes over a
  redirect. To an administrator who may not see the product that holds the redirect, the key is
  simply taken: `409 URL_KEY_TAKEN` with no holder, and no takeover is offered.
- **A changed key stays as a redirect** at each channel and language where it was effective,
  pointing at the product, not at a key, so redirects never chain. At most 50 are kept per product and
  channel; the oldest is dropped and named in the audit entry. A redirect is kept until an operator deletes it:
  `DELETE /api/v1/admin/catalog/products/:id/url-redirects/:redirectId` (`catalog:write`). A key set on
  a channel the product is not in also leaves a redirect when it is replaced or removed, so one may
  exist for an address nobody has published; delete it to free the key. Deleting
  a product removes its redirects. While `seo` is off the answer leaves `redirects` out, but the
  rows stay and keep reserving their keys.

A `PUT` is one audited Command, `product.url_keys.update`, whose before-state sent back through the
same route restores the keys; a redirect delete is `product.url_redirect.delete`. Both announce
`product.updated.v1` with `changedFields: ["urlKeys"]`. A `PUT` that changes nothing writes no audit
entry and leaves the product's version. A new or duplicated product's Global key is chosen free of
every live product's keys and redirects.

## On the storefront

`GET /api/v1/catalog/products/resolve/:key` resolves a key at the request's sales channel and
language:

- the product's effective key there answers `{ kind: "product", productId, key }`;
- while `seo` is on, a former key of the product there, such as the Global key a Channel key
  replaced, answers `{ kind: "redirect", key, languageCode, path, permanent: true }`, `path` being
  the product's URL to redirect to;
- the product's key in another language of the channel answers the same, with `seo` on or off, and
  `permanent: false`: a key held in another language today may be another product's tomorrow;
- a key of no product there, and a product that is not available to the caller there, answer the
  same `404 PRODUCT_NOT_FOUND`; an archived product answers `410 PRODUCT_ARCHIVED`.

Some product addresses are first redirected to a language. On a sales channel whose default language
carries a path prefix, an address without one — such as the `x-default` address `/p/<key>` — is sent
to a language chosen from the visitor's language cookie or `Accept-Language`. On a channel whose
default language carries none, `/pl/p/<key>` with that language's prefix is sent to `/p/<key>`. An
address with `?lang=`, a prefix in upper case and a prefix that several languages of the channel
share are redirected too. Before each such redirect the reference storefront asks the resolve about
the key in the language it leads to: when the answer is a redirect with `permanent: true`, the visitor goes
straight to the product's address in that language with one **308**, rather than to the language first
and then to the product. This answer is never kept by a shared cache. Any other answer, or none
within half a second, leaves the language redirect as it was. An address that needs no language
redirect is not asked about here.

The storefront remembers for a minute that a key has no such redirect for anonymous visitors, so a
key renamed in that minute takes two redirects until it is over. After three failures in a row it does
not ask for five seconds. While `seo` is off, a former key is sent to the language, where it is not
found.

Categories, search results and the home page link a product's new address as soon as its key is
changed. During an import that changes many keys the storefront reads these lists again at most once
in 30 seconds, and once more after the import ends. This needs `STOREFRONT_BASE_URL` and
`REVALIDATE_SECRET` in every backend process that writes products. Without them a list keeps the old
address for a minute, and its first visitor after that can still get it.

`GET /api/v1/catalog/products/:idOrSlug` accepts an id, a current key at the request's channel and
language, or a product's Global key — never a redirect. The product detail carries
`paths: { canonical, alternates, xDefault }`: the page's URL at the request's channel and language,
one per channel language where the product is available to anonymous visitors, and the address
without a language prefix for `hreflang="x-default"`. `xDefault` is `null` when the product is not
available to anonymous visitors in the channel's default language, because that address answers
not found; write no `x-default` link then. The sitemap leaves it out in the same case. `slug` on the listing,
the product detail, grouped and bundle children and product-link tiles is the effective key at the
request's channel and language.

### Blocks keep the product {#blocks-keep-the-product}

Page Builder pages and e-mail templates store a product by its Global key. When that key changes —
in the editor, through the API, by an import or by an integration — the catalog records the earlier
one, in the same transaction, whether `seo` is on or off. The product blocks and the editors'
product pickers keep finding the product by it.

- An earlier key is **not an address** by itself: what `/p/<earlier key>` answers is described above
  and does not change.
- A key that a product has now always wins. When another product takes an earlier key, or the product
  takes its own back, the record goes, and the key means the product that has it.
- Deleting a product removes its earlier keys; a block that names one then shows what it shows for a
  missing product.
- Only the Global key is recorded. Blocks never store a Channel or Channel × language key.
- Changes made before the upgrade to 0.118.0 are covered where the audit log holds them; see
  [Keys changed before the upgrade](#keys-changed-before-the-upgrade).

For a slug a document stored, `GET /api/v1/catalog/products/:idOrSlug?formerSlug=accept` also finds
the product by an earlier key when no product has that key now. The answer is the product as it is
now, or the refusal its present key gives: `404` for a product the caller may not see, `410` for an
archived one. `accept` is the only value; without
the parameter the read answers as before. `GET /api/v1/admin/catalog/products?slugs=a,b` lists exactly
the products of at most 50 stored slugs, by the key they have or an earlier one; each row that has
earlier keys then carries them in `formerSlugs`.

### Keys changed before the upgrade {#keys-changed-before-the-upgrade}

The upgrade to 0.118.0 fills the records of products and categories once, from the audit log, which
holds the Global key before and after a change made in the editor, through the API or by an
integration, and for products also by an import. Where several products, or several categories, had
one key, the last of them counts. The upgrade prints how many keys it took for each. It cannot know:

- category keys changed by a **categories file**: the audit log holds only a count of its rows;
- changes whose entries were removed from the audit log.

In the Page Builder, the field of such a block shows the bare old key where the name should be.
Choose the product or the category again there; or, if many blocks name the same old key and nothing
else has it, set the Global key back to it, save, and then set the new key again. The second change
records the old key, and all of those blocks find it.

## Adding a product to a sales channel {#adding-a-product-to-a-channel}

A sales channel has one product per URL key. A product that would bring a key another product has
there, or that is another product's former address there, is not added. A key kept for a language the
channel no longer offers does not count, because no page answers there. A key for the whole channel
counts also while every language has a key of its own.

- **From the product editor's Channels tab** the refusal names the channel, the key, its languages and
  the other product, and shows a field: enter a key for this product on that channel and choose **Set
  key and add**. A former address can be taken over instead. The API answers `409 URL_KEY_TAKEN`
  with `details.code` `joins_channel`, `joins_channel_former`, or `joins_channel_hidden` when the
  caller may not see the other product.
- **A bulk edit** adds the other products and reports each one it left off (`url_key_taken`), with the
  channel, the key and the other product. Its own fields and the channels it did join are saved.
  Nothing else is changed for it: it is taken off no channel, and its status in a channel stays.
- **A website rule** adds the other products and writes a warning to the log with the number left off
  and the first few.
- **Deleting a channel, or taking a product off its last channel,** moves products to the default
  channel. When that channel cannot take some of them, nothing is moved: the answer names them, and
  the screen has the same field for each. `details.code` is then `moves_to_default`,
  `moves_to_default_former` or `moves_to_default_hidden`.

Adding products to a channel and saving URL keys wait for each other when they concern the same
product or the same key, and while a large batch (more than 64 products) is added to the channel. A
write that has waited 5 seconds is refused with `409 PRODUCT_URL_KEYS_BUSY` and changes nothing; send
it again. The same holds for creating a product: a refused create leaves no product behind.

No key is ever chosen for you.

## When a channel changes its languages {#when-a-channel-changes-its-languages}

- **A new language** is refused with `409 CHANNEL_LANGUAGE_URL_KEY_CONFLICTS` when a product would use its
  Global key there and another product has that key on the channel, or when a key stored for that
  language is another product's Global key there. `details.conflicts` lists the first 50 of these
  products, the message names five, and both give the number of all. Otherwise a redirect whose key the
  new language uses is removed: the key opens the product in that language, and leads to it with a
  temporary redirect (307) in the others.
- **Another product's redirect** does not stop a new language. A key a product uses on the channel comes
  first: redirects of other products at that key are removed, also one kept from the time the channel
  offered the language before.
- **A removed language** may have been the only one to use a product's Channel or Global key. That key
  then keeps a permanent redirect (308) in each language that is left.

The channel's audit entry `sales_channel.product_url_redirects.follow_languages` holds the number of
redirects added and removed, how many of the removed ones led to another product, and lists the first
100 added and removed. The storefront follows within about a
minute.

## Two products at one address {#two-products-at-one-address}

A sales channel has one page per address, but it can hold two products with the same key: one has it
as its Channel or Channel × language key, the other as its Global key and was assigned to the channel
later. A product is now checked when it is added to a channel, so most cases are older than that check.
The page then opens the product whose key was set for the channel. The other product stays in
the listings, and its link opens the wrong product.

This read-only query lists the cases:

```sql
select c.code as channel,
       k.key,
       a.sku as opens_sku,
       b.sku as hidden_sku,
       k.language_code as language_of_the_key
  from product_url_keys k
  join products a on a.id = k.product_id and a.deleted_at is null
  join sales_channels c on c.id = k.sales_channel_id
  join sales_channel_products ma on ma.product_id = a.id and ma.sales_channel_id = c.id
  join products b on b.slug = k.key and b.id <> a.id and b.deleted_at is null
  join sales_channel_products mb on mb.product_id = b.id and mb.sales_channel_id = c.id
 where exists (
         select 1
           from (select c.default_language as code
                 union
                 select * from json_array_elements_text(c.languages::json)) l
          where not exists (select 1 from product_url_keys bk
                             where bk.product_id = b.id and bk.sales_channel_id = c.id
                               and (bk.language_code is null or lower(bk.language_code) = lower(l.code)))
            and (lower(k.language_code) = lower(l.code)
                 or (k.language_code is null
                     and not exists (select 1 from product_url_keys ak
                                      where ak.product_id = a.id and ak.sales_channel_id = c.id
                                        and lower(ak.language_code) = lower(l.code)))))
 order by c.code, k.key;
```

- `opens_sku` is the product whose key was set for the channel, and `hidden_sku` is the one that has
  no page of its own there.
- `language_of_the_key` is empty for a Channel key.

To repair a case, give the hidden product its own URL key on that channel. No key is changed for you.

## Errors

| Code | Status | When |
| --- | --- | --- |
| `URL_KEY_TAKEN` | 409 | The key is another product's key in that channel (any language), or, for a Global key, anywhere; also a product that cannot be added to a channel for its key |
| `CHANNEL_LANGUAGE_URL_KEY_CONFLICTS` | 409 | A sales channel cannot offer a new language: products there would use a key another product has |
| `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` | 409 | The key is another product's redirect and the write did not confirm the takeover |
| `PRODUCT_URL_KEYS_BUSY` | 409 | The write waited 5 seconds for another one of the same product or key, or for many products being added to the channel; nothing was written, so send it again in a moment |
| `URL_REDIRECT_NOT_FOUND` | 404 | `:redirectId` is not a redirect of the product |
| `SCOPE_INVALID` | 422 | A key for a channel that does not exist, or a language the channel does not offer |
| `PRODUCT_NOT_FOUND` | 404 | The storefront resolve found no product available to the caller |
| `PRODUCT_ARCHIVED` | 410 | The storefront resolve found an archived product |

## Integrations

What a connector, a PIM synchronisation or a spreadsheet writes, and at which scope. An integration
writes only the scopes it names: writing a Global value never removes an operator's override at a
sales channel or a channel and language (FR-091).

Connectors write through `catalogProductCommandPort.applyScopedValues` (since 0.113.0; it replaced
`catalogProductScopeWritePort.applyScopes` version 2, removed in 0.114.0): a list of cells,
each a scope (`{}`, `{ channelId }` or `{ channelId, languageCode }`), a field path and a value in
the write encoding — absent for no change, `null` for deliberately empty, `{ "inherit": true }` to
remove the own value. A connector may write the name, the description, attribute values, gallery
alt text, attachment names and descriptions, packaging-unit names, the status, the publication
window and the URL key. Every other field — the audience, Global-only product fields, SEO, gallery
roles, hidden flags, the minimum order quantity and returnable — is refused per cell with
`not_supported`; the rest of the call still applies. How a PIM's locales become scopes is the
import profile's mapping, described on the `import_export` and `pim_connector` pages.

**URL keys from an integration are never forced.** A key that is another product's key in that
channel, or another product's redirect, is not written: the product keeps its previous key at that
scope and the call reports, per key, `{ written: false, issue: { languageCode, channelId, key,
heldByProductId, kind } }` — `kind` is `current` or `redirect`. An integration never takes over
another product's redirect and is never asked to confirm one; only an operator can, in the product
editor (FR-093). An integration reserves at most 1 000 new keys per run; the rest are reported as
`limit_reached`.

**A key for a channel the product is not on yet.** A sales channel refuses a product whose key
another product has there. So write a free `urlKey` at that channel, or at its languages, with
`applyScopedValues` first, and then add the product to the channel with `salesChannelMembershipPort`.
Each write has its own audit entry. Every other field of a channel the product is not on is still
refused with `SCOPE_INVALID`, and so is a key for a channel that does not exist or a language the
channel does not offer. The products CSV takes keys only for the channels the product is on.
A key stored for a product that never joins the channel stays taken there until staff remove it.

**No completeness check runs** on an integration's write; the operator's warnings about missing
names and keys in a scope are an editor feature.

**The products CSV** writes the same scopes through column headers `<field>`, `<field>@<channel
code>` and `<field>@<channel code>/<language>`, with the cell tokens `NULL` and `INHERIT`; the
`import_export` page describes the grammar. Every write is audited and announced with
`product.updated.v1`, whose `changedFields` name what changed.

## Categories

A category's storefront address is `/c/<key>`, and its key follows the same three scopes as a
product's:

- **Global key** — the category's `slug`; it is the key wherever the category has no key of its own;
- **Channel key** — one per sales channel, in every language that channel offers;
- **Channel × language key** — one per channel and language, overriding the Channel key there.

The **effective key** at a sales channel and language is the Channel × language key, else the
Channel key, else the Global key. Category keys are checked only against other categories:
products, CMS pages and blog posts live under other first path segments.

**Uniqueness.** A Global key belongs to **one live category** across the whole tree — not, as
before, one per parent — and equals no other category's Channel or Channel × language key. A
Channel or Channel × language key belongs to at most one category per sales channel, across all
the channel's languages, and never equals another category's Global key. A key is lower-case kebab
case, at most 160 characters; it is normalised (Unicode NFC, then lower case) before it is checked.
A deleted category releases all of its keys, its earlier Global keys included.

**Upgrading.** The upgrade that introduced these rules renamed any live category whose slug broke
them: a duplicate that the storefront could not reach became `<parent slug>-<slug>` (or `-2`, `-3`
when that was taken too), and a slug outside the key grammar was respelled. Each rename is recorded
and listed as a **former spelling** of the category; the search index, menus and sitemaps catch up
at the first boot after the upgrade.

### In the category editor {#in-the-category-editor}

In *Catalog → Categories*, the category editor calls the slug field **URL key**: it is the Global
key. Below it, a section **Different address per sales channel or language**, collapsed until you
open it, lists every sales channel with its **Channel key**, and under it each language the channel
offers with its own key. Each field shows the storefront address in effect there and where its key
comes from: **Uses the URL key**, **Uses the channel key** or **Own key**. A field either uses the
key above it or holds a key of its own; clearing an own key makes the field use the key above again
after Save.

- Key edits count in the editor's unsaved changes and are written by its one **Save**, together with
  the rest of the category. If a key is refused, nothing is saved: a key another category already
  uses is shown under its field, naming that category.
- When URL redirects is on and a new key gives the category an address where a redirect rule
  starts, **Save** first asks you to confirm; see
  [A new key at a redirect rule's address](#a-new-key-at-a-redirect-rules-address).
- A key kept for a language its channel no longer offers is marked **No longer applies**. It still
  reserves its key until you **Remove** it.
- Without `catalog:write` the URL key and the section are read-only.
- The new-category form has the URL key only; set per-channel keys once the category exists.
- A category the upgrade renamed shows a notice with its old and new key and why it changed, and a
  warning where the storefront's order between two categories was undefined before the upgrade.
  Its old spellings are listed under **Former spellings (upgrade)**; see
  [Former spellings from the upgrade](#former-spellings-from-the-upgrade).

### Managing category keys

`POST /api/v1/admin/catalog/categories` and `PATCH /api/v1/admin/catalog/categories/:id`
(`catalog:write`) take the Global key as `slug` and the other keys as `channelUrlKeys`:

```json
{
  "slug": "power-tools",
  "channelUrlKeys": [
    { "channelId": "<retail-uuid>", "key": "elektronarzedzia" },
    { "channelId": "<retail-uuid>", "languageCode": "en-US", "key": { "inherit": true } }
  ]
}
```

An entry without `languageCode` (or with `null`) is the Channel key; one with a language is the
Channel × language key. A key left out is unchanged; `{ "inherit": true }` removes the key at that
scope, so the inherited key applies there again; `null` is refused. One request carries at most
2 000 entries. `confirmRedirectShadows`, a list of keys, confirms keys whose new address is where a
URL redirects rule starts; see
[A new key at a redirect rule's address](#a-new-key-at-a-redirect-rules-address).

`GET /api/v1/admin/catalog/categories/:id/url-keys` (`catalog:read`) answers the Global key, the
category's own Channel and Channel × language keys (`applies: false` marks one for a language the
channel no longer offers — it still reserves its key), the effective key, its source and its path at
every channel and language, and `upgradeRenames`: what the upgrade changed on this category.
`POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable` (`catalog:write`)
stops a former spelling from leading to the category, as the audited Command
`category.former_spelling.disable`, and answers 204.
`POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo` (`catalog:write`)
undoes it: the former spelling leads to the category again, as the audited Command
`category.former_spelling.disable.undo`. It answers 200 with
`{ "data": { "undoStatus": "reverted", "reverted": 1, "conflicts": [] } }`, the shape of the other
admin undo routes; `404 NOT_FOUND` when there is nothing to undo (the spelling was never disabled,
the disable was already undone, or the record is another category's); and `409 VERSION_CONFLICT`
when the record changed after it was disabled, in which case nothing is written. In the read,
`legacyRedirectUndoable` marks a disabled former spelling that can be undone, and
`legacyRedirectDisabledAt` says when it was disabled.

Every key write is one audited Command — `category.create`, `category.update`, or
`category.url_keys.set` for an integration — and a change to any key announces
`category.url_keys.updated.v1`; a change to the Global key also announces `category.updated.v1`. An
update that carries only keys, none of which change, writes no audit entry.

**From server code**, `catalogCategoryCommandPort.setUrlKeys(id, writes, options?)` writes keys as
an integration: each write is `{ channelId, languageCode, key }`, `channelId` `null` for the Global
key and `key` `null` to remove an own key. An integration's key is never forced — a key another
category holds is not written, and the outcome reports
`{ written: false, issue: { kind: "current", heldByCategoryId } }`; at most 1 000 new keys are
reserved per call, the rest reported as `limit_reached`. A written key whose new address is where a
URL redirects rule starts is still written, and its outcome carries one
`{ kind: "shadows_redirect", ruleId, applies }` entry per rule in `warnings`.
`catalogCategoryReadPort.effectiveUrlKeys
(categoryIds, channelId)` reads the effective key of each category in each of the channel's
languages.

**While a large categories file imports**, key changes wait. A categories file that writes more
than 64 keys holds every category key for the whole of its import. Meanwhile every write that
changes a category key waits for it for up to 30 seconds: creating a category, a Save that changes
the URL key or a per-channel key, deleting a category, `setUrlKeys` with a new key and a smaller
categories file. A write that changes no key does not wait: a Save of the name alone goes through at
once, although the editor always sends the URL key. A write still waiting after 30 seconds is
refused with `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` and writes nothing; the editor shows the
message and keeps your changes, so Save again once the import has finished. A smaller categories
file still waiting after 30 seconds is refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS`
and imports nothing.

A large categories file waits too, for up to 30 seconds, while another large file imports or key
changes are being saved. One that cannot start in that time is refused as a whole with
`409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing; import it again in a moment.

**Two saves of the same keys** wait for each other. A write that changes the keys of a category, or
deletes it, waits for up to 5 seconds while another save of that category, or of a key it writes, is
in progress. A write still waiting after 5 seconds is refused with
`409 CATEGORY_URL_KEY_WRITE_CONTENDED` and writes nothing; the editor shows the message and keeps
your changes, so Save again in a moment. A categories file that meets such a wait is refused as a
whole with the same code and imports nothing.

### Categories files {#categories-files}

The categories file of the `import_export` module carries the same keys: `slug` (or its alias
`urlKey`) is the Global key, one `urlKey@<channel code>` column per sales channel holds the Channel
key, and one `urlKey@<channel code>/<language>` column per language the channel offers holds the
Channel × language key. A cell holds the category's own key, `INHERIT` removes it, and an empty cell
changes nothing. A row with an `id` is matched by it, so a different `slug` renames the Global key.
The file writes keys as an integration does: a key another category holds is reported for its cell
and not written, and the rest of the file applies. A key written where a URL redirects rule starts is
reported in the result's `warnings` as
`{ kind: "url_key_shadows_redirect", index, column, key, ruleIds }`, and the file still applies. The
`import_export` page describes the columns, the cells and the refusals.

### On the storefront {#categories-on-the-storefront}

`GET /api/v1/catalog/categories/resolve/:key` resolves a key at the request's sales channel and
language; the reference storefront calls it for every `/c/<key>` page. For a key that is lower-case
words joined by hyphens:

- the category's effective key there answers `{ kind: "category", categoryId, key, globalKey, paths }`
  and the page is served; `paths` holds the canonical address, one alternate per language of the
  channel, and `x-default`;
- another current key of the category at that channel and language — its Global key or its Channel
  key where a narrower key overrides it — answers `{ kind: "redirect", path, permanent: true }`, and
  the storefront answers **308** to the effective address;
- the category's effective key in another language the channel offers answers the same with
  `permanent: false`, and the storefront answers **307** to the category's address in the requested
  language: a key used in another language today may be another category's tomorrow;
- anything else answers `404 CATEGORY_NOT_FOUND`, and so does a category that is inactive or under
  an inactive parent.

For any other key, the resolve first looks for a [former spelling](#former-spellings-from-the-upgrade)
recorded by the upgrade, then for the same key in lower case: `/c/Drills` answers a 308 to
`/c/drills` and is never served. Every redirect goes straight to the category's effective address,
so there is one hop. None of this depends on the `seo` or `url_redirects` modules.

An address without a language prefix that is first redirected to a language, as described
[for products](#on-the-storefront), takes one redirect too: the storefront asks this resolve in the
language it leads to and sends the visitor straight to the category's address there, with the filters,
the sort order and the page of the request. It answers **308** or **307** as above, and no shared
cache keeps the answer. Two addresses without a language prefix still take two redirects: a filter
landing page under another key of its category, and a product by its key in another language.

The storefront's category reads carry `urlKey`, the effective key at the request's channel and
language, beside `slug`, which stays the Global key; build a category link with
`categoryLogicalPath(urlKey)`. A storefront that still links `/c/<slug>` keeps working, with one 308
where a narrower key overrides the Global key.

### Former spellings from the upgrade {#former-spellings-from-the-upgrade}

The one category redirect the `catalog` module owns is the **former spelling**. When the upgrade
respelled a slug that was outside the key grammar — `Akcesoria`, `akcesoria_ogrod`,
`wiertarki.html` — it recorded the old spelling, and that spelling keeps answering a **308** on every
sales channel and in every language, because the slug was served everywhere before.

- It leads to the category's **current** effective address at the request's channel and language,
  worked out on each request. When you change the category's keys later, the old spelling follows,
  still in one hop.
- It works with the `url_redirects` and `seo` modules on or off.
- The stored spelling is matched **exactly**, case and punctuation included: `/c/AKCESORIA_OGROD`
  is not a former spelling of `akcesoria_ogrod`.
- When the URL redirects module is on, its redirect rules are checked first, before the page, and
  the category resolve runs second. A rule URL redirects made from the same old address leads to the
  same category.
- A former spelling never appears in a sitemap, a canonical link or a language alternate.
- **Page Builder blocks keep the category.** Pages and e-mails saved before the upgrade name a
  category by its old spelling, and are not rewritten. The category tree lists a category's former
  spellings as `formerSlugs`, and the category blocks, `filter[category]` and the editors' category
  pickers accept them, exactly spelled. **Disable** below does not change that: it stops the old
  address, not the choice an editor made. A Global key you change yourself is kept in the same way;
  see [When a category key changes](#when-a-category-key-changes).

The editor lists them under **Former spellings (upgrade)**, each with the address it leads to on
every channel. With `catalog:write`, **Disable** switches one off at once, without Save, after a
confirmation: the old spelling then answers not found (or a URL redirects rule, if one exists). The
change is recorded as `category.former_spelling.disable`.

A disabled former spelling stays in the list, marked **Redirect off** with the date it was disabled,
and **Undo** makes it answer the 308 again, at once and without Save; focus then moves to the row's
**Disable**. The undo is recorded as `category.former_spelling.disable.undo`. If there is nothing
left to undo — it was already undone, for instance in another tab — the editor says so; if the
record changed after it was disabled, the editor says it cannot be restored there. In both cases it
shows the list as it is now. A former spelling the upgrade itself left without a redirect has
nothing to undo and is not listed.

### When a category key changes {#when-a-category-key-changes}

Category keys keep no redirects of their own, unlike product keys. A key change leaves a redirect
only while the **URL redirects** module is on: it notices the change and adds an automatic rule from
the old address to the category, which answers only where nothing else serves the old address. The
rule is per sales channel and language, on every channel and in every language where the old
address was the category's, and only on channels where URL redirects' automatic redirects are on. It
is usually there within a minute of the save, and at the latest on the next pass, which runs every
15 minutes. While URL redirects is off, nothing is recorded: the old address answers not found,
unless it is still a current key of the category there, which redirects as described above.
Switching URL redirects on again does not add rules for changes made while it was off; rules made
before keep working. A sales channel that stops showing the category, or shows it again (see
*Categories on a sales channel* on the Catalog module page), changes no key and adds no rule.

Such a rule is a rule at the old address like any other: giving that address to another category
asks first, as the next section describes, and the new category is then served there.

**Blocks keep the category.** Page Builder pages and e-mails store a category by its Global key.
When that key changes — in the editor, through the API, by an import or by an integration — the
catalog records the earlier one, in the same transaction, whether URL redirects is on or off. The
category tree lists it in `formerSlugs`, and the category blocks, `filter[category]` and the
editors' category pickers keep finding the category by it.

- An earlier key is **not an address**: what `/c/<earlier key>` answers is described above and does
  not change.
- A key that a category has now always wins. When another category takes an earlier key, or the
  category takes its own back, the record goes, and the key means the category that has it.
- Deleting a category removes its earlier keys; a block that names one then shows what it shows for
  a missing category.
- Only the Global key is recorded. Blocks never store a Channel or Channel × language key.
- Changes made before the upgrade to 0.118.0 are covered where the audit log holds them, which leaves
  out a categories file; see [Keys changed before the upgrade](#keys-changed-before-the-upgrade).

### A new key at a redirect rule's address {#a-new-key-at-a-redirect-rules-address}

A URL redirects rule may already start at an address a key change gives the category — for example
`/en/c/cordless` when you give a category the English key `cordless`. While the **URL redirects**
module is on, every category key write checks for that before it saves. It looks at the addresses
the write adds to the category, on each channel and language: a new key at its scope, and a new
Global key on every channel where it applies. A key that does not change is not checked. It
counts enabled exact-address rules on that channel or on all channels, in that language or in none.
A rule is compared as the storefront matches it: a rule in that language at the address without its
language prefix (`/c/cordless`), and a rule with no language only at the address the browser shows —
the prefixed one (`/en/c/cordless`) when the language is served under a prefix, so a rule with no
language at `/c/cordless` does not count there. A rule that already leads to this category, a rule bound to a query string, and prefix and pattern
rules are not counted. The categories file is the exception for a rule that leads to the category:
it checks the whole file at once, so such a rule is reported there too, though the key only makes
it unreachable. What the category does to the rule depends on the rule:

- a rule that redirects **only when no page is found** stops applying there, because the category
  page is found at that address;
- a rule that **always** redirects keeps redirecting, so visitors do not reach the category at that
  address — except on a sales channel that requires signing in, or when the rule's target is not
  public: there the rule gives way to the category page, as one that redirects only when no page is
  found does.

How you are told depends on where the key comes from:

- **In the category editor**, **Save** asks first. A confirmation lists each address with its sales
  channel and what happens to its rule. **Cancel** saves nothing and keeps your changes; **Save anyway** saves. Through the
  API, the request is refused with `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` and writes nothing;
  `details.shadows` lists `{ channelId, channelCode, languageCode, key, path, ruleId, applies }` for each address
  and rule. Send the same request with those keys in `confirmRedirectShadows` to save it. The audit
  entry records the confirmed keys and rules under `confirmedRedirectShadows`.
- **From `setUrlKeys` and the categories file**, the key is written and a warning is reported, as
  described above. Nothing is refused for it.

A rule is never changed or switched off by this check: edit it under URL redirects. While URL
redirects is off nothing is checked, nothing asks and nothing warns. A rule created while the save
is in progress may not be noticed.

### Category key errors

| Code | Status | When |
| --- | --- | --- |
| `CATEGORY_SLUG_TAKEN` | 409 | The Global key is another live category's Global, Channel or Channel × language key; `details.conflicts` names each holder |
| `CATEGORY_URL_KEY_TAKEN` | 409 | A Channel or Channel × language key is another category's key in that channel (any language), or its Global key |
| `CATEGORY_URL_KEY_SHADOWS_REDIRECT` | 409 | URL redirects is on, and a new address of the category is where an enabled redirect rule starts; `details.shadows` lists each address and rule. Nothing was written; send the request again with the keys in `confirmRedirectShadows` |
| `SCOPE_INVALID` | 422 | A key for a channel that does not exist, or a language the channel does not offer |
| `NOT_FOUND` | 404 | The category of a key write does not exist, or the former spelling is not one of the category's enabled former spellings; for an undo, the former spelling has no disable left to undo |
| `CATEGORY_NOT_FOUND` | 404 | The category of a former-spelling disable does not exist |
| `VERSION_CONFLICT` | 409 | The former spelling changed after it was disabled, so its undo was refused; nothing was written |
| `VALIDATION_FAILED` | 400 | A key outside the grammar, or more entries than a request may carry |
| `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` | 409 | A categories file of more than 64 keys was importing, and the write, which changed a key, waited 30 seconds for it; nothing was written, so send it again once the import has finished |
| `CATEGORIES_IMPORT_IN_PROGRESS` | 409 | A categories file waited 30 seconds: a file of 64 keys or fewer for a larger one, a file of more than 64 keys for another such file or for key changes being saved, or a file that sets parent categories for another such file or for a category being moved; the whole file was refused and nothing was imported |
| `CATEGORY_URL_KEY_WRITE_CONTENDED` | 409 | The write waited 5 seconds for another save of the same category or of a key it writes; nothing was written, so send it again in a moment. A categories file refused this way imports nothing |

Each entry of `details.conflicts` carries the key, its channel and language (`null` for a Global
key) and the holding category (`heldByCategoryId`, `heldByCategoryName`).
