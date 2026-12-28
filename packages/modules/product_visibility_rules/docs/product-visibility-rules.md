---
title: Product visibility rules
description: Limit which products an administrator role sees by catalogue price, and let a sales channel's products follow a rule
---

# Product visibility rules

The `product_visibility_rules` module does two things:

- It limits which products an **administrator role** sees in the Admin UI and the admin API, by
  the products' **catalogue prices**. A role is mapped to a *visibility category*, such as
  "has a price above zero in EUR", and its users see only the products that meet it.
- It lets a storefront **sales channel's product membership follow a named product rule** — the
  *website rule* — instead of being written by hand, by imports and by connectors.

The two parts are configured separately and either can be used without the other.

## It ships switched off {#ships-off}

The module ships **off**. Deploying a release that contains it changes nothing for any user or any
sales channel until an operator switches it on: no product list is narrowed, no channel is
governed, and its screens and API are absent. Nothing can be configured while it is off, so there is
nothing to prepare before the first enable. One refusal that ships beside it is not this module's
and applies whether it is on or off: a customer context calling the quote request command port is
refused (see [The customer context on the quote port](#quote-port-customer-context)).

**Configure it right after you first switch it on.** From that moment, every role that views or
handles quote requests (holds `rfqs:handle` or the read-only `rfqs:read`), is not mapped and holds none of the
[self-lifting permissions](#self-lifting-permissions) sees **no products** until it is mapped. The
administrators who configure the module hold `product_visibility:manage`, so they see everything
throughout. The configuration screen lists the roles in that state as "No category — sees no
products".

## Switching it on and off {#switching-it-on-and-off}

The activation control is on **Platform → Modules**. Its description says what the switch does:

> Switching it on applies at once: a role that views or handles quote requests and is not mapped sees no
> products until it is mapped. Switching it off lifts every product restriction: every restricted
> role sees all products while it is off. The configuration is kept.

Switching on is one click with no confirmation step; the description beside the switch is the
warning. Switching off asks for confirmation. Both are recorded with the actor in the module
lifecycle log.

**While the module is off, every restriction is lifted** — every restricted role sees all products
— and the platform behaves as if the module were not installed:

- no admin read is narrowed and no catalog write answers a product as absent;
- no sales-channel membership write is refused or skipped, and no rule is evaluated;
- channel memberships stay as the rules last left them;
- no order or quote request line is checked against a category: the stored rules are not enforced
  on orders or quote requests (the line check degrades without the module, `degrades-without`);
- no administrator is refused an API key or the start of an impersonation, and the Admin UI offers
  both as before;
- the configuration screens and the `/api/v1/admin/product-visibility` API are absent.

Stored categories, mappings and designations are not enforced anywhere while the module is off.

The whole configuration is kept. Switching the module on again restores it unchanged, and the
module then re-checks every governed channel against its rule and rebuilds catalogue prices where
needed. The configuration screen repeats the warning: "Switching this module off on Platform →
Modules lifts every product restriction at once".

## Who is restricted {#who-is-restricted}

An administrator's visibility is that of their single role. Each role has one of these effects,
shown in the **Roles** section of the configuration screen, on the role list and in the role editor:

| Effect shown | When | What its users see |
| --- | --- | --- |
| Category: *name* | the role is mapped to a visibility category | only the products that meet one of the category's conditions |
| All products (mapped to unrestricted) | the role is mapped to **unrestricted** | everything, including products with no catalogue price |
| No category — sees no products | not mapped, holds `rfqs:handle` or `rfqs:read`, holds no self-lifting permission | nothing; the product list says the role has no product visibility category |
| All products | not mapped and holds neither `rfqs:handle` nor `rfqs:read` | everything, as before |
| All products — unrestricted, cannot be mapped | `platform_admin`, or a role holding a self-lifting permission | everything |
| All products — the role's permissions make it unrestricted | a mapped role that later gained a self-lifting permission | everything; the stored mapping has no effect and the screen flags it |

*Restricted* on this page means a role mapped to a category, or an unmapped role that sees no
products.

The role editor says so where it matters: as soon as `rfqs:read` or `rfqs:handle` is ticked, beside
the permissions, it shows "While product visibility rules are on, a role that is not mapped there
sees no products." It shows this for a new role too, before it is saved.

### Self-lifting permissions {#self-lifting-permissions}

A role holding any of these permissions could undo its own restriction, so it is **always
unrestricted and cannot be mapped** — the server refuses mapping it, to a category or to
unrestricted, with `409 ROLE_NOT_MAPPABLE`:

- `*` (the wildcard),
- `product_visibility:manage`,
- `platform.modules.activate`,
- `admin_users:manage`.

**A role holding `*` is not a restrictable role.** To restrict a group of users, give them a role
that lists its permissions explicitly and holds none of the four above.

Role administration does not consult this module. A mapped role that gains one of these permissions
is unrestricted from its users' next request, and the configuration screen flags its mapping as
having no effect. A role that loses its last one is judged again from the next request: by its
stored mapping, or — unmapped and holding `rfqs:handle` or `rfqs:read` — it sees no products.

## Configuring {#configuring}

Open the configuration with **⌘K / Ctrl+K → Product visibility rules**, or **Access → Product
visibility** in the sidebar (`/product-visibility`). Reading it needs `product_visibility:read`;
changing it needs `product_visibility:manage` **and** a caller who sees every product — a
restricted administrator gets the screen read-only and `403` from the write API. Every change is
one audited write, with the actor and the state before and after.

The screens name sales channels from the sales channel list, which needs `sales_channels:read`.
Without it they say once that channel names are hidden, and show "Sales channel 1 (name hidden)"
on the website rules screen and "Sales channel (name hidden)" for a designation, never a channel
id. Such an administrator can designate a price book that is on exactly one channel, but cannot
designate one on several channels or attach a rule to a channel: both need the channel to be
chosen by name.

Work through the three sections in this order.

### Catalogue price books {#catalogue-price-books}

A product's **catalogue price** in a currency is the price the platform's price engine gives it at
quantity 1, with no buyer, from that currency's **base price book** — or, when another book is
designated for the currency, from that book, with the base price standing where the designated book
has no line for the product. Each variant of a product has its own catalogue price.

A designation names a regular price book for *everyone*, in that currency, together with a sales
channel the book is bound to. The screen offers only such books; the API refuses any other with
`422 DESIGNATION_INVALID`. A draft or out-of-dates book may be designated and is shown as **not in
force**.

While a designated book is not in force — a draft, outside its dates, deleted, unbound from the
designated channel, or moved off the *everyone* audience — **the currency has no catalogue price
at all**: the base book is not used in its place. The screen shows the designation as "Not in
force:" with the reason. Every restricted role that relies on that currency loses those products
until the book is in force again or the designation is changed. Price-book administration does not
refuse these changes; the flag on this screen is what tells you.

A currency without a designation uses its base book. A currency that is deactivated meets no
condition.

### Visibility categories {#visibility-categories}

A category is a name and one or more conditions. A condition is a currency and a threshold:

- **catalogue price above zero**, or
- **has a catalogue price, including zero ("no fixed price")**.

A product qualifies for a category when it meets **any** of its conditions. A price of 0 and no
price are never the same: a product with a row of amount 0 has a price; a product no row prices has
none. A configurable product is visible when at least one of its variants qualifies, and a restricted
user sees only its qualifying variants.

The platform ships no categories. Deleting a category a role is mapped to is refused with
`409 VISIBILITY_CATEGORY_IN_USE`, naming the roles.

### Role mappings {#role-mappings}

Map each role to one category, to **unrestricted**, or to nothing. Removing the mapping of a role
that views or handles quote requests (holds `rfqs:handle` or `rfqs:read`) asks first: "This role views or handles quote requests.
Until it is mapped again it will see no products." Removing any other role's mapping applies at
once. A mapping applies from its users' next request; nobody has to sign in again.

The overview warns, on the role's own row, about a restricted role that holds:

- `audit_log:read`: the audit log names products the role cannot see (see
  [What a restricted administrator sees](#admin-surfaces));
- `integrations:manage`: the role may manage API keys, but its users cannot create one while
  restricted (see [Refusals for a restricted administrator](#restricted-refusals));
- `customers:impersonate`: the role may log in as a customer, but its users cannot start an
  impersonation while restricted.

Each warning describes the permission in words and does not show its code.

### The configuration API {#configuration-api}

All routes are under `/api/v1/admin/product-visibility`, and exist only while the module is on.

| Method and path | What it does |
| --- | --- |
| `GET /overview` | currencies with their designation and its status, categories, every role's effect, whether it handles quote requests (`handlesQuoteRequests`) and its warnings, product rules and their channels, each with the number of products left off and the time of the check (`leftOff`, `null` until checked) |
| `POST /categories`, `PATCH /categories/:id`, `DELETE /categories/:id` | categories (`If-Match` on the version) |
| `PUT /role-mappings/:roleId` | `{ "target": { "kind": "category", "categoryId": "…" } }`, `{ "target": { "kind": "unrestricted" } }` or `{ "target": null }` |
| `PUT /designations/:currencyCode`, `DELETE /designations/:currencyCode` | designate `{ "priceListId", "salesChannelId" }`, or go back to the base book |
| `GET /designations/:currencyCode/options` | the books the currency may designate |
| `GET /attributes` | the attributes a product rule may use, with their options |
| `POST /product-rules`, `GET /product-rules/:id`, `PATCH /product-rules/:id`, `DELETE /product-rules/:id` | product rules; `GET` answers the version as `ETag`, `PATCH` takes `If-Match` |
| `POST /website-rules/previews`, `GET /website-rules/previews/:id`, `POST /website-rules/previews/:id/confirm` | preview, poll and confirm an attach or a change |
| `DELETE /website-rules/attachments/:salesChannelId` | detach a rule from a channel |
| `GET /website-rules/attachments/:salesChannelId/left-off` | the products the rule could not add to the channel, a page at a time (`page`, `pageSize`) |

## Website rules {#website-rules}

Open **Access → Website rules** (`/product-visibility/website-rules`, or ⌘K → *Website rules*).

A **product rule** is a named definition that combines, with "all of" or "any of":

- conditions on **boolean and choice attributes** that are neither language- nor channel-scoped
  (a product with no value for the attribute does not meet the condition), and
- **catalogue-price conditions**, as in a visibility category.

Attaching a rule to a storefront sales channel makes it that channel's **website rule**: from then
on an active, non-archived product is on the channel exactly when it meets the rule. A channel has
at most one website rule; a rule may govern several channels. Inactive, archived and deleted
products never join a channel because of a rule.

**Attaching, and changing an attached rule, always go through a preview.** The screen shows how
many products would join and leave each channel, and nothing is applied until you confirm. Only the
administrator who asked for a preview can confirm it, within 15 minutes; a preview of a rule that
changed since, or of a channel that got another rule meanwhile, is refused as stale and you ask for a
new one. An administrator may hold three previews at a time.

A saved rule opens in the rule editor. A rule that governs no channel saves directly. A rule that
governs a channel changes only through a preview of each channel's joining and leaving products,
confirmed as above; if someone else saved the rule in between, the editor offers "Load the current
version". A rule with grouped conditions, which only the API can create, cannot be changed in the
editor.

**Detaching** keeps the channel's products as the rule last left them, and the channel accepts
manual edits again.

### What a governed channel refuses {#governed-channel}

On a governed channel the rule is the only writer of product membership:

- A **manual** change — adding or removing a product on the channel screen, or a bulk update that
  names the channel — is refused with `409 CHANNEL_MEMBERSHIP_GOVERNED`, naming the rule, and
  nothing changes.
- **Automatic** writers — product create (the default channel binding), duplicate, import and
  connectors — **skip** the governed channel and write the rest as before.
- A new product, or a product made active again (globally, by un-archiving, or by its channel
  status on that channel moving to active), is **not on the channel until the rule admits it**,
  within 5 minutes; it is never exposed before. The first channel-status write after admission does
  not count as a reactivation, as long as the channel status is still what it was at admission; once
  something else changed it (a bulk edit, for example), a change to active counts. A per-language
  status change never does.
- A **bulk edit** never switches on a product that is on the channel: a bulk status change to
  active — globally, or the channel status on that channel — and a bulk restore from the archive of
  a product whose status is active fail for that product, with a reason asking to change it in the
  product editor, and the other products of the edit change. The product editor's change and its
  restore are reactivations as above. The undo of a bulk edit is a reactivation as above too.
  The exemption of the first channel-status write after admission does not apply to a bulk edit:
  it is refused even then; use the product editor.
- A **products import** that moves a product's channel status to active on a governed channel is a
  reactivation as above: the real run takes the product off that channel until the rule admits it
  again. The import's *Check file* step does not report this, because it is a side effect of the
  write and not a refusal; the rule refuses no import row.
- Channel-scoped and per-language values written for a product the rule has not admitted yet are
  stored, and the product appears with them on admission. Unrestricted administrators can read
  those pending values.
- A product may be on **no channel at all** — when its only channel is governed and the rule has not
  admitted it, or when the rule removed it from its only channel. It is never moved to the default
  channel instead. Outside governed channels the "at least one channel" rule holds as before.
- Deleting a channel whose products would fall back to a governed default channel is refused with
  `422 ENTITY_WOULD_HAVE_ZERO_CHANNELS`.
- A product that meets the rule stays off the channel while its URL key is another product's there. The
  rule adds the others. The channel on the *Website rules* page then says how many products were left
  off, and opens a list of them with the key, the other product and a link to where the key is changed (a former
  address is deleted under *Redirects* of the product it belonged to). A product an overlay module's
  own check keeps off the channel is counted too, and the list says that it is not about the key;
  a product you are not allowed to see is counted but not named. It also says when all products were
  last checked, or "not checked yet" until the first check after an upgrade, a new or changed rule, or
  the module being switched on again. The server's log gets a warning with
  the number and the first few. Give the product its own key on that channel, which is possible before it is added, and the rule
  adds it. If the other product's key is changed instead, the hourly check adds the one left off.

Membership changes made by a rule are recorded in the membership audit with the source
`website_rule:<rule id>`.

### Connectors {#connectors}

A connector that writes product membership through the platform's sales-channel membership port
needs **no change**: on a governed channel its writes are skipped, its other writes proceed, and the
result lists the skipped channels. Values it writes through the catalog's scope port for a
not-yet-admitted product are stored instead of being reported as invalid scopes. A connector that
wants to avoid writing against a rule can resolve `productRuleGovernancePort` (declared as an
optional dependency): `governedChannels()` lists the governed channels and their rules, and
`meetsRule(salesChannelId, productIds)` answers whether products meet a channel's rule. For the
platform mechanism behind this, see *Sales-channel membership governors* in the Architecture
section of this site.

## When a change takes effect {#timing}

| Change | Admin product reads | Governed channel membership |
| --- | --- | --- |
| Category, condition, role mapping, a user's role | next request | not affected |
| Designated book enters or leaves force (dates, deleted, unbound, audience, draft) | next request | within 5 minutes |
| Designation changed to another book or channel | the currency contributes **nothing** to any category until its catalogue prices are rebuilt, within 150 s: restricted users briefly see fewer products, never more | the rule keeps its previous evaluation until the rebuild is done, then follows within 5 minutes; no product drops and re-appears because of the rebuild |
| A product or variant price row on the base or designated book | within 60 s (usually within 5 s) | within 5 minutes |
| A catalogue-wide row on the designated book (all products, a category, an attribute), or a category membership or attribute value such a row selects by | within 150 s | within 5 minutes |
| An attribute value a rule uses, or the rule itself | not affected | within 5 minutes, storefront search index included |
| Any change above, for the order and quote line check and the "no fixed price" marker | as for admin product reads: the check and the marker read the same catalogue prices, from the next order or quote request on | not affected |

So for up to 60 s after a price change (150 s after a catalogue-wide one) the admin product list
and search may still show a product that lost its qualifying price, or not yet show one that gained
it. While catalogue prices are being rebuilt, the configuration screen says "Updating catalogue
prices — results may be incomplete for a few minutes".

The order and quote request line check reads the user's category outside the quote request's row
lock: a category, mapping or price change made in the same instant as a quote edit may apply only
from the next edit. This sub-second race is accepted.

On the storefront, a product joining or leaving a governed channel shows from the next request in
the product listings and category pages read from the database, and on the product page: each such
membership change drops the storefront's cached listing and search answers. On a channel no rule governs, listings and
search keep the storefront's usual cache window of up to 60 s.

The storefront search index follows through the `search` module's queue, written by a search
worker process after the membership has been saved (see the `search` module's page, *Index updates
are queued*):

| Storefront read after a rule change on a governed channel | When it follows |
| --- | --- |
| Product page, URL, listings and category pages answered from the database (every listing without a search phrase, unless `CATALOG_SEARCH_BACKEND=meilisearch`) | from the next request after the membership is saved |
| Search, type-ahead and any listing the search index answers — a product that **left** the channel | never shown after its membership change is saved; only facet counts and the estimated total may still count it until the index has caught up |
| Search, type-ahead and any listing the search index answers — a product that **joined** the channel | once the search index has caught up: seconds for one product; for a large rule change, within the same 5 minutes as the membership (the cached search answers are dropped again at that moment) |

A rule change is applied when the channel's membership has been saved; search and type-ahead
reflect it within the same 5 minutes, measured from the change. This needs a search worker process
running; without one, search stops following the catalogue.

## What a restricted administrator sees {#admin-surfaces}

Every admin surface that returns product data, and what it does for a restricted administrator.
Unrestricted administrators, and everyone while the module is off, see exactly what they saw
before. A product hidden from a user answers **exactly as a product that does not exist** — same
status, same error code — never as "forbidden", and nothing is written.

| Surface | Treatment | Reason |
| --- | --- | --- |
| Product list `GET /api/v1/admin/catalog/products`: page, `total`, status counts | **Narrowed** in the statement that pages; answers `visibility` (shown as a banner) | the list is the disclosure |
| Select all (`resolve-ids`), `batch-by-id`, a product's variants | **Narrowed** | same products by another route |
| Admin global search | **Narrowed**; "more results" counts only visible products | same |
| Every route addressed by a product id — detail, sub-resources, update, archive, restore, duplicate, a hidden variant of a visible product; a soft-deleted product the rules hide too | **Absent** | hidden must look like non-existent |
| Admin product detail and update with `?extensions=<module,…>` (`extensions` in the answer) | **Absent** for a hidden product: `404 PRODUCT_NOT_FOUND` before the parameter is parsed or any loader runs, the same 404 as a missing id, whatever the list. A malformed list (`400 VALIDATION_FAILED`) and, on the update, an `extensions` body key no module claims (`422 COMMAND_EXTENSION_UNCLAIMED`) or a price field (`400 PRICE_SET_IN_PRICE_BOOKS`) are refused only for a product the user sees. For a visible product only `adminReads` loaders on the product host return values, and only for that product's own id | hidden must look like non-existent; a module's values are product data |
| Saving a visible product with variants the user does not see | those variants are left unchanged | the user never saw them |
| Bulk update | hidden ids treated as absent; the visibility is checked again at each product's write, inside its transaction where the write has one, so a product hidden between the check and the write is skipped as not found and nothing of it is written; this holds for a queued run too, for its requester | same |
| Bulk operations: list, detail, undo | only operations whose selection holds no hidden product; undo of another answers not found | an operation names its products |
| Links, grouped items, bundle options of a visible product | hidden targets **left out**; naming one answers not found | same |
| Attribute set `productCount` (list and detail); attribute usage and scope-change preview | **Narrowed** counts | no answer counts hidden products |
| Attribute, attribute option and attribute set deletes refused as in use (`409 ATTRIBUTE_IN_USE`, `ATTRIBUTE_OPTION_IN_USE`, `ATTRIBUTE_SET_IN_USE`) | refused while **any** product uses it, hidden ones included; the refusal gives **no product count**, in its message or its details | the delete must be refused while any product uses it, and a count would include hidden products |
| Attachment types `usageCount` — `GET /api/v1/admin/catalog/attachment-types` and the `PATCH …/:id` answer | **Narrowed**: counts the attachments of visible products only | no answer counts hidden products |
| Attachment type delete refused as in use (`409 ATTACHMENT_TYPE_IN_USE`) | refused while **any** attachment uses the type, hidden products' included; **no count** | as the attribute deletes |
| Assistant tools of `catalog` and the inventory "set stock" tool | **Narrowed**: hidden is not found and not written; the scope is read again when an action is confirmed | same as the list |
| Price book grid `GET /api/v1/admin/price-books/:id/lines` | **Narrowed**, `totalLines` included; only qualifying variant lines | lists products |
| Price-book row export `GET /api/v1/admin/price-books/:id/rows` | **Narrowed** | lists products |
| Price-book row write `PUT /api/v1/admin/price-books/:id/rows` with `mode: "replace"` | rows of hidden products are **kept**; the dry run does not reveal them | a narrowed export must not delete what it could not show |
| Book `rowCount`, `tierStarts` (book and book list), a price-history entry's `lineCount` | **Recounted** over the rows the user can list | no number may reveal hidden rows |
| Price history of a product `…/:id/price-history/products/:productId` | a hidden product answers as one with no history | a read with amounts |
| Lines of a price change `…/:id/price-history/:changeId/lines` | hidden products' lines **left out** | lists products |
| Price-book row writes by id (merge, upsert, `delete`), book duplicate | **Accepted**; a duplicate copies every row | price work by product id is not part of the restriction |
| Price-book reads by product id: `GET /api/v1/admin/price-books?productId=`, `…/:id/product-lines`, `…/base-prices?productId=` | **Accepted** | they list nothing the caller did not name |
| SEO edits by product id | **Accepted** | as above |
| Inventory lists: `GET /api/v1/admin/inventory`, `/levels`, `/low-stock`, `/legacy`, `/availability-notifications`; warehouse totals `GET /api/v1/admin/warehouses` and `/:id` | **Narrowed**, counts and paging included | they list products by id, SKU and name |
| Per-product inventory thresholds `GET /api/v1/admin/inventory/thresholds` and the `PATCH` answer | **Narrowed** `perProduct`; the global and per-category thresholds are unchanged | lists products by id |
| Inventory writes by product id (`PUT /levels`, thresholds, inventory import) | **Accepted** | stock is not price or assortment |
| Products CSV and stock CSV export and import (`/api/v1/admin/export/products.csv`, `/import/products`, `/export/stock.csv`, `/import/stock`) | **Refused** `403` (also for a role with no category) | a whole-catalogue file; a per-product answer cannot be given |
| Audit log, admin notifications | **Accepted**; the overview warns about restricted roles holding `audit_log:read` | an investigation surface |
| Organization merge preview `POST /api/v1/admin/organizations/:id/merge-preview` (`organizations:merge`): how many product audience lists name the merged organization | **Narrowed**: counts only the products the user sees, and the catalog participant carries `narrowed: true`; its refusals, conflicts and warnings are unchanged | no answer counts hidden products |
| The merge start's audit entry, its per-module totals (`participantCounts`) | **Narrowed**: the counts the user was shown; `participantCountsNarrowed` lists the modules whose counts were narrowed, and is absent when none was | taken from the user's own preview when the merge starts |
| The merge record's steps, `movedCount` of the catalog step (`GET /api/v1/admin/organization-merges/:mergeId`, the merge list, and the start, resume and cancel answers) | **Narrowed (named, not counted)**: the step is listed with its state and `narrowed: true`, without `movedCount`; the stored record keeps the full count | the step moves hidden products too, so its count would include them |
| Organization merge: a hidden product's audience list (`allowed_organization_ids`, global and per channel) rewritten from the merged organization to the surviving one | **Accepted** | a system-side effect of the merge, not a product read |
| A new line on an order or a quote: admin order create and preview, an operator's reorder and clone-to-quote, the operator's quote request create, and a quote modify's new line or changed variant | **Refused** `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, naming the lines; nothing is written (see [Order and quote lines](#line-checks)) | the user would place a product they do not see |
| A line already on a quote | **Accepted**: kept, its quantity and price editable, removable | the user already holds the line |
| The quick order on behalf of a customer, its import `POST /api/v1/admin/quick-order/import` | **Narrowed**: a SKU whose product or variant the user cannot see — by its own SKU or a variant SKU — answers as an unknown SKU (`product_not_found`, counted as one); attribute columns that name a hidden variant answer as a combination no variant has (`variant_not_resolved`) | it returns product and variant ids for pasted SKUs |
| The quick order on behalf of a customer, its build `POST /api/v1/admin/quick-order/build`, to the customer's basket or a new quote request | **Refused** per line `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, naming the lines; a line naming a missing product is refused alike; nothing is written (see [Order and quote lines](#line-checks)) | the user would put a product they do not see in a basket or on a quote |
| The in-process order placement port `orderCommandPort.place` | **Judged by who acts**: a customer acts as the buyer; an administrator impersonating a customer acts as that customer; an API key, a worker or the system acts with the system scope; an administrator without an impersonation is **refused** with `403 FORBIDDEN`, also with this module switched off | it places the lines a basket already holds and checks none of them; an administrator orders for a customer through `POST /api/v1/admin/orders`, which checks each line |
| The in-process basket write port `cartWritePort` | **The caller is the gate**: a module that writes lines for an administrator without an impersonation checks them first with `adminProductVisibilityPort.assertLinesInCategory` | the port cannot tell a checked call from an unchecked one. Every administrator entry shipped with the platform that chooses a basket's lines is checked; the lines of an approved quote were checked when they were added to it |
| A product a website rule alone leaves off the order's channel: admin order create and preview, an operator's reorder and clone-to-quote | **Accepted** for an administrator who may see the product (see [Sales-team purchase paths](#sales-team-paths)) | the sales team sells what the storefront does not list |
| Product list rows, product detail and admin quote lines | carry `noFixedPrice: true` for a product the user sees only at price 0 (see [The "no fixed price" marker](#no-fixed-price)) | tells the user the product has no fixed price for them |
| Product feeds: create, duplicate, token rotate, the file download (the published file and a run's file), the delivery target update | **Refused** `403` (see [Refusals for a restricted administrator](#restricted-refusals)) | a feed's file holds every product of its selection, prices included, whatever the user's category |
| Product feeds: generate, and an edit that changes a selection field (`selectionRule`, `salesChannelId`, `priceListId`, `currencyCode`, `pricePresentation`, `taxCountry`, `languageCode`, `feedTemplateId`) | **Refused** `403` (see [Refusals for a restricted administrator](#restricted-refusals)); a selection field re-sent with its stored value is not a change | a user who writes a selection and runs it learns from any run outcome — counts, status, publication, delivery — whether a product they cannot see matched it |
| Product feeds: the link (`token.url`) in the list, detail, edit and token revoke answers | **Masked**: the token's beginning followed by `…`, `urlIsLive: false`; the link keeps serving its providers. The feed screen then shows the copy written for early links, which points at *Replace link*, a refused action: accepted for now | a working link would fetch the whole file |
| Product feeds: the template preview `POST /api/v1/admin/feed-previews/template` and the selection preview `POST /api/v1/admin/feed-previews/selection` | **Narrowed**: a hidden product or variant previews as one that does not exist; `matchedCount` and the sample hold only visible products | they render or list products |
| Product feeds: a run's issue list `GET /api/v1/admin/product-feeds/:id/runs/:runId/issues` and its CSV export `…/issues/export` | **Narrowed**: only the rows of visible products and variants, and the rows that name no product; filters and the limit apply to what is kept | they name products by id, SKU and name |
| Product feeds: a run's recorded counts (considered, emitted, skipped, warnings, issue overflow), its file's item count and size, a skip-threshold failure's detail, and a feed's published item count, in the feed list, detail, edit and token revoke answers and the runs list and run detail | **Withheld**: `null`, with `countsWithheld: true`; the screens show "—" | the counts are taken over the whole selection, which may have been written by someone who could run it |
| Product feeds: an edit of the name, slug, schedule or enabled flag, delete, token revoke, runs (their status and whether they published), scheduled runs (system scope), templates, category mappings; of delivery the read, the attempts list and the target's removal | **Accepted** (edit and token revoke with the masked link and the counts withheld) | none of them hands the file to the user, and none lets them choose what a run selects. A template edit changes which products every feed using it skips, and a schedule change starts runs of a selection someone else wrote: both open for the owner |
| Product feeds: the delivery connection test `POST /api/v1/admin/product-feeds/:id/delivery/test` | **Accepted** | it checks a connection and delivers no product data |
| Webhooks | **Accepted**, unchanged | they carry ids and SKUs only, and the overview's warning about restricted roles holding `integrations:manage` covers them |
| Product inputs and mentions in CMS, blog, CRM, projects, tasks | **Accepted** | not admin product reads |

Admin product list answers and the product detail are sent `Cache-Control: private, no-store`
whatever the module's state, so no browser or proxy cache serves one user's answer to another.

### Accepted oracles {#accepted-oracles}

A few answers tell a restricted user that *something* exists that they cannot see. They are
accepted:

- **SKU or URL key "already taken".** The refusal names the key (and channel), never the holder's id
  or name. A URL key held by a hidden product's redirect is simply taken: no takeover is offered.
- **Price-book row writes**: `PRICE_BOOK_ROW_LIMIT` counts every row of the book, hidden ones
  included, and `PRICE_BOOK_ROW_OVERLAP` refuses a row that overlaps a hidden product's row,
  without naming it.
- **The user's own category name** in the product list's `visibility` answer.
- **A still-used attribute, option, attribute set or attachment type.** Its delete is refused while
  any product uses it, so the refusal tells the user that at least one product — possibly a hidden
  one — still uses it, without a count.
- **The rule behind a bulk refusal.** A bulk edit refused on a governed channel names the governing
  rule and the channel: configuration, not product data.
- **Who handles what.** The overview tells any holder of `product_visibility:read` which roles handle
  quote requests or read the audit log: configuration.
- **A hidden and archived line already on a quote.** On a quote modify, a line paired with a stored
  line whose product is hidden **and** archived answers `409 PRODUCT_ARCHIVED`. The user already
  holds that line, so the answer tells them only that its product is archived.
- **A product feed run's outcome.** A restricted user's run reads withhold the counts (see the
  surface table), but a run's status (`empty` when nothing was emitted, `completed_with_warnings`,
  `failed` for too many skipped items) and whether it published a file are shown, so they still
  say whether a selection produced any item. Accepted for now; whether to withhold them too is
  recorded for the owner to decide.
- **A soft-deleted product the user's rules let through.** Every route the catalog marks `ANY` in
  `BY_ID_ROUTES` (`hidden-product-guard.ts`) still acts on a deleted product — duplicate,
  attribute-set preview, gallery, attachments, packaging units, variant update and delete, and the
  link and redirect deletes, which never look at the product at all — and answers it where the
  detail answers `404`. It tells the user that a deleted product with that id exists, as it tells an
  unrestricted administrator; never for a product the rules hide. A deleted product keeps its
  catalogue-price facts (the flag builds read every product row, deleted or not), so one that was
  visible stays visible.

Connector and CSV-import refusals keep naming the product holding a key: they run without an
administrator's scope, and the CSV import is refused to restricted users.

## Order and quote lines {#line-checks}

A restricted administrator cannot put a product they do not see on an order or a quote. The admin
order create, its preview, an operator's reorder and clone-to-quote, and the operator's quote
request create refuse such a line with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, and so does a
quote modify for a new line or a line whose variant changes. So does the quick order on behalf of a
customer, for both of its targets: one refused line refuses the whole build, nothing is added to the
customer's basket and no quote request is created, and a line naming a product that does not exist
is refused the same way. Its import answers a hidden product's or variant's SKU as an unknown SKU
(the Quick order module's page, `quick_order`). The refusal comes before
`404 PRODUCT_NOT_FOUND` and `409 PRODUCT_ARCHIVED`, so a missing, hidden or hidden archived product
answers alike. A line already on a quote can be kept, given another quantity or removed, whatever
its product.

### A refused line on the screens {#line-refusal-on-screens}

**Create order**, **Create quote request** and a quote's **Modify** tab show the refusal on the
lines it names. Each such line is marked "Outside your visibility category. Remove this line to
continue.", with an icon, and the mark is tied to the line's field for screen readers. The server's
message is shown once: "Some lines name a product outside your visibility category. Remove the
marked lines and try again." It names no category, condition or product, and it goes as soon as no
marked line would still be sent.

While a marked line holds the button back, a short reason stays visible under it — "Remove the
marked lines to continue." — and is tied to it for screen readers, so a disabled button always says
why.

- On **Create order** the price preview already answers the refusal: the lines are marked as soon
  as the preview answers, and the form stays editable. **Create order** stays disabled while a marked
  line is on the form; removing it lifts the mark, and the next preview decides again.
- On **Create quote request** both create buttons stay disabled while a marked line is on the form.
  Removing the line lifts its mark.
- On **Modify**, **Save revision** stays disabled while a marked line would still be sent. Removing
  the line, choosing another product for it, or setting its quantity to 0 (which leaves it out of
  the revision) lifts the mark.

On **Quick order on behalf** the rows of the preview are marked instead: "Outside your visibility
category. Remove this row from the file or the pasted CSV and preview again." The rows can only be
changed in the file or the pasted CSV, so **Build cart** and **Build quote request** stay disabled,
with "Fix the marked rows and preview again to build." beside them, until a new preview replaces the
rows. After a refused build the focus moves to the first marked row, and a screen reader hears its
line and SKU with the mark.

After a refused create or save the focus moves to the first marked line, scrolled clear of the
action bar at the bottom of the screen. Unrestricted
administrators, and everyone while the module is off, never see the mark.

### Callers that act with the system scope {#system-scope-callers}

The line check applies to administrators. Every other caller of the order and quote paths acts
with the **system scope**: no category is checked and nothing is refused by this module.

- An **API key**, including the external order intake `POST /api/v1/external/orders` (a bound key
  with `orders:write`). It stays unchecked.
- A **worker** or another **system** process, for example one that calls the quote request command
  port (`quoteRequestCommandPort`).

A restricted administrator cannot reach these paths by creating an API key: the create is refused
(see [Refusals for a restricted administrator](#restricted-refusals)).

### An impersonating administrator {#impersonating-administrator}

An administrator who impersonates a customer **acts as that customer** on the buyer routes: the
buyer's reorder and clone check no category, and their lines come only from that customer's stored
order. On the quote request command port the same session is judged as the real administrator,
never as the customer. A restricted administrator cannot start an impersonation (see
[Refusals for a restricted administrator](#restricted-refusals)).

### The customer context on the quote port {#quote-port-customer-context}

A customer context that is not an impersonating administrator is refused `403 FORBIDDEN`, with no
`details`, by every method of `quoteRequestCommandPort`: creating on behalf, changing lines,
approving, cancelling, assigning, sending a document and writing custom fields. Nothing is read or
written for it. This is the `quote_requests` module's own authorisation, not a visibility rule, so it
applies **even while this module is off or absent**.

### Refusals for a restricted administrator {#restricted-refusals}

Nine actions are refused to a restricted administrator. Two would let them place a product on an
order or a quote through a path that checks no administrator: creating an API key and starting an
impersonation. Five would let product data leave through a product feed's file, which holds every
product of the feed's selection, prices included, whatever the administrator's category: creating
or duplicating a feed, replacing its link, downloading its file and setting where its file is
delivered. Two would let them learn from a run's outcome whether a product they cannot see matches a
selection they wrote: generating a feed and changing what it selects or prices.

| Action | Route | `details.code` | Message |
| --- | --- | --- | --- |
| Create an API key | `POST /api/v1/admin/api-keys` | `product_visibility_restricted_api_key_create` | "Your role has limited product visibility, so it cannot create API keys. Ask an administrator with full product visibility." |
| Start an impersonation | `POST /api/v1/admin/customers/:id/impersonate`, `POST /api/v1/admin/organizations/:id/impersonate` | `product_visibility_restricted_impersonation_start` | "Your role has limited product visibility, so it cannot log in as a customer. Ask an administrator with full product visibility." |
| Create a product feed | `POST /api/v1/admin/product-feeds` | `product_visibility_restricted_product_feed_create` | "Your role has limited product visibility, so it cannot create product feeds. Ask an administrator with full product visibility." |
| Duplicate a product feed | `POST /api/v1/admin/product-feeds/:id/duplicate` | `product_visibility_restricted_product_feed_duplicate` | "Your role has limited product visibility, so it cannot duplicate product feeds. Ask an administrator with full product visibility." |
| Replace a product feed's link | `POST /api/v1/admin/product-feeds/:id/token/rotate` | `product_visibility_restricted_product_feed_token_rotate` | "Your role has limited product visibility, so it cannot replace a product feed's link. Ask an administrator with full product visibility." |
| Download a product feed file | `GET /api/v1/admin/product-feeds/:id/artefact`, `GET /api/v1/admin/product-feeds/:id/runs/:runId/artefact` | `product_visibility_restricted_product_feed_download` | "Your role has limited product visibility, so it cannot download product feed files. Ask an administrator with full product visibility." |
| Save a product feed's delivery settings | `PUT /api/v1/admin/product-feeds/:id/delivery` | `product_visibility_restricted_product_feed_delivery_update` | "Your role has limited product visibility, so it cannot save a product feed's delivery settings. Ask an administrator with full product visibility." |
| Generate a product feed | `POST /api/v1/admin/product-feeds/:id/generate` | `product_visibility_restricted_product_feed_generate` | "Your role has limited product visibility, so it cannot generate product feeds. Ask an administrator with full product visibility." |
| Change what a product feed selects or prices | `PATCH /api/v1/admin/product-feeds/:id` with a changed selection field | `product_visibility_restricted_product_feed_selection_update` | "Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility." |

Each answers `403 FORBIDDEN` with `details` of exactly
`{ "reason": "product_visibility_restricted", "code": <the code above> }`, so a client can tell
it from a missing permission. The message is translated (English and Polish) and names no
category, condition or product.

- The refusal comes after the route's permission check and **before the target is looked up**, so
  the answer is the same whether the customer, organisation, binding, feed or run exists. On the
  product feed routes it also comes before the body is validated, so a body that fails validation
  answers the refusal, not `400 VALIDATION_FAILED`. The feed edit is the exception: it compares the
  body's selection fields with the stored feed, so it reads the feed — only for a restricted
  administrator whose body carries a selection field — and an edit of a feed that does not exist
  answers `404` as before. The selection fields, and why each one counts, are on the Product feeds
  module's page.
- It is judged from the administrator's role at the time of the request: a mapping change applies
  from the next request.
- Unrestricted administrators are not refused, and nobody is refused while this module is absent,
  disabled or switched off.
- Listing and revoking API keys are unchanged. Keys created earlier by an administrator who is now
  restricted keep working; they are not revoked or flagged.
- Every other product feed action is not refused (see the surface table). Feeds, tokens, public
  URLs, scheduled runs and delivery targets that exist keep working, whoever created them: nothing
  is revoked or flagged, and a delivery target set earlier keeps receiving each run's file. A
  public URL that a restricted administrator obtained before their role was restricted stays
  readable through the public route, which checks no administrator. That residual is accepted, as
  for API keys created earlier.

### Impersonations already running {#running-impersonations}

The refusal applies to **starting** an impersonation. An impersonation that is running when the
administrator's role becomes restricted continues until it is ended or expires — **up to 30 days**
from its start. Changing the role does not end it, and neither does the administrator signing out
of the Admin UI. Until it ends, the administrator can act as that customer on the buyer routes.

To end it sooner, the administrator ends it, or an operator **deactivates that administrator or
resets their password**, which revokes the impersonations they started.

### What the Admin UI shows {#disabled-actions}

A restricted administrator sees the refused actions disabled, each with a short reason that is
always visible beside the control and linked to it as its description, so keyboard, touch and
screen-reader users reach it. It is never hover-only text.

- **API keys**: *New API key* is disabled, with "Limited product visibility: this role cannot
  create API keys." under it. The create form, opened directly, shows the same reason, its fields
  disabled and its submit unavailable. An empty list offers no create action. Listing and revoking
  are unchanged.
- **Customer detail**: *Impersonate* in the *More* menu is disabled, with "Limited product
  visibility: this role cannot log in as a customer." as its second line.

A screen opened before the role was mapped may still offer an action; the server then refuses it,
and the screen shows the refusal's message. Unrestricted administrators, and everyone while the
module is off, see both actions as before. The overview's warnings about roles holding these
permissions are described under [Role mappings](#role-mappings).

The product feed refusals disable nothing on the screens: the feed screens still offer creating a
feed, *Duplicate*, *Replace link*, *Download file*, *Save delivery settings*, *Generate now* and the
selection and price book editors, and the server refuses them; the screen shows the refusal's
message. *Download file* is a plain link, so it opens the refusal as a JSON page. The overview
adds no warning about roles holding `product_feeds:write`.

## The "no fixed price" marker {#no-fixed-price}

A restricted administrator may see a product only because a condition "has a catalogue price,
including zero" is met at price 0: none of their category's conditions is met with a price above
0. Such a product is marked **"no fixed price"** (Polish: "brak ustalonej ceny"). The text is fixed
and cannot be edited.

Where it is shown:

- in the product picker and the product browser of **Create quote request**, and in the product
  picker of a quote's **Modify** tab, under the product;
- on a quote line — on **Create quote request**, on the quote's **Overview** and on **Modify** —
  only while the line has **no agreed price above 0**. Typing or storing a price above 0 hides it.
  On **Modify** the agreed price field opens with the customer's desired price when no price has
  been agreed yet; that is not an agreed price, so the marker stays on such a line, as on the
  **Overview**, until you type a price above 0 into the field. A line you split off another keeps
  the marker the same way. A new line, or one switched to another product, follows the price typed
  into its field.

It is **never** shown on **Create order**, to an unrestricted administrator, or while the module is
off. It looks like a small tag with the words, so it is not confused with the *Inactive* status
beside a product.

**In the picker and the browser the marker is per product; on a stored quote line it is per
variant.** A product whose variants are priced differently may therefore carry the marker in the
picker while one of its stored lines does not, or the other way round. Both answers come from the
same catalogue prices and the same category.

**The marker is information only and blocks nothing by itself.** A marked line can be saved,
shared, approved and ordered like any other; whether a quote is complete still depends only on
missing agreed prices (`QUOTE_INCOMPLETE`). It looks different from the note on a line without a
price, and says something different: it is about the catalogue, not about this quote.

In the admin API the marker is the optional field `noFixedPrice: true`, on the rows of
`GET /api/v1/admin/catalog/products`, on `GET /api/v1/admin/catalog/products/:id`, and on the lines
of every admin answer that returns a whole quote request (`data.items[].noFixedPrice`). On a quote
line the API answers it whatever the agreed price; only the screens hide it once the line is
priced. It is absent for unrestricted administrators, while the module is off, and in every
customer answer. Variant rows, `batch-by-id` and the catalog's write answers do not carry it. When a
quote write has been saved but the marker cannot be read afterwards, the write's answer comes
without it rather than as an error: the change is saved, and the next read of the quote carries it.

## Sales-team purchase paths {#sales-team-paths}

A product that a channel's website rule leaves out is not on the storefront: its product page,
the listings, search and type-ahead do not show it, and a buyer cannot add it to a basket. The
sales team can still sell it through an accepted quote and through the administrator's order
paths, as if the product were on the channel.

**Accepted quotes.** When an accepted quote is converted into the buyer's basket — the buyer's
**Order this quote** (`POST /api/v1/quote-requests/:id/convert-to-order`) or the operator's
**Prepare the customer's basket** (`POST /api/v1/admin/quote-requests/:id/prepare-customer-basket`)
— such a line is kept through checkout:

- In the basket it reads as available and is judged on its minimums, but it does not link to the
  product page (`productSlug` is `null`), because that page still answers as for an absent product.
- The checkout total preview and the placement keep it only while the basket's quote vouches for
  it: the quote is the customer's organisation's, it can still be ordered and has not been, and the
  basket still holds a line at the quote's agreed price.
  The same holds when the basket is placed through `orderCommandPort.place`. A basket whose quote
  does not vouch for it answers as today: `404 PRODUCT_NOT_FOUND`, naming the line.
- `POST /api/v1/cart/from-quote-request/:id` copies a quote's lines into the basket like any other
  add, so it still drops such a line as `not_purchasable`.

**Administrator order paths.** Admin order create, its preview, and an operator's clone of an order
to a quote request accept such a product. An operator's reorder seeds it into the customer's basket,
as it seeds any product; the customer's own checkout of that basket refuses it, as for any line no
quote vouches for. A restricted administrator still meets the visibility-category check first (see
[Order and quote lines](#line-checks)). The operator's own quote request create still flags such a
line with its advisory warning, and refuses nothing.

**Only the website rule is set aside.** The product's own (global) status must be active, and it
must be neither archived nor deleted. Its channel status on that channel must not be inactive. A stored value counts whenever it
was written, and a channel status left to inherit counts as the product's own status. A status set
for one of the channel's languages does not count. The product's publication window and its
audience still apply. A product that is off the channel for any other reason is refused as before.

With the module off, or after the rule is detached, the channel is not governed and every path
treats such a product like any other product that is not on the channel.

## Operations {#operations}

Website-rule passes — the work that brings a governed channel's membership in line with its rule —
run **one at a time** across every worker process. A pass holds a PostgreSQL advisory lock on a
transaction of its own, which stays *idle in transaction* for as long as the pass runs and shows in
`pg_stat_activity` with `application_name` `product_visibility_rules:website-rule-pass`.

- That transaction switches off `idle_in_transaction_session_timeout`, and on PostgreSQL 17 and
  later `transaction_timeout`, **for itself only**, so no server setting needs changing.
- A pooler or proxy that ends idle transactions on its own (for example PgBouncer's
  `idle_transaction_timeout`), and monitoring that kills long idle-in-transaction sessions, should
  exempt it or allow for the longest pass. Use a pooler in session or transaction mode, not
  statement mode: the lock holder is a transaction of several statements.
- If the holder is ended anyway, correctness holds: every write batch of a pass first checks the
  pass's epoch in the table `website_rule_pass_epochs`, so once a newer pass has taken over, the cut
  pass writes nothing more and the newer pass's result stands. The cut pass is logged at `warn`
  ("a newer website rule pass took over while this one ran", with its epoch and the one it found)
  and its work is repeated by a later pass, which costs time, not data.

## For module and overlay authors {#for-module-authors}

- `adminProductVisibilityPort` (`AdminProductVisibilityPort` in `@endora-commerce/contracts`)
  answers a caller's scope (`resolveScope(adminUserId)`), a SQL predicate to embed in your own
  statement (`productPredicate`, `variantPredicate`: `none`, `sql` or `deny`), `filterVisible` for a
  set of ids, and `checkLines`. Declare it as an optional dependency and use
  `createDegradingAdminProductVisibility` from `@endora-commerce/contracts`, so that with the module
  absent or off every scope is the system's and nothing is narrowed. A present module whose port
  throws must fail the request, never answer unfiltered.
- `productRuleGovernancePort` — see [Connectors](#connectors). Its `excludedOnlyByRule` answers
  which products a governed channel's rule alone leaves out; the catalog's availability port asks it
  when a caller sets `admitRuleExcluded` (see [Sales-team purchase paths](#sales-team-paths)).
- The catalog's hidden-product guard answers before API pre-interceptors run, except on the routes
  that parse their own body or query first (content, scoped values, scopes, editor preference, URL
  keys, links): there a `phase: 'pre'` interceptor would receive a hidden product's id. Do not
  register a pre-interceptor on those routes.
- Every catalog admin route that names a product by id is declared in the catalog's `BY_ID_ROUTES`
  (`hidden-product-guard.ts`, a constant internal to `catalog`), and its product parameter is named
  `:id` or `:productId`; a catalog route missing from it, or named otherwise, refuses to mount. The
  guard covers the catalog's own routes only. A route that another module or an overlay mounts in
  its own plugin scope and that names a product by id is **not guarded** and raises no error, and
  an overlay cannot add to `BY_ID_ROUTES`. Such a route must resolve the administrator's scope
  through `adminProductVisibilityPort` itself (through `createDegradingAdminProductVisibility`) and
  answer a hidden product exactly as a missing one.
- The module hooks six catalog actions, each in `beforeCommit`: `product.update`,
  `product.restore`, `product.bulk_update.undo`, `product.scopes.update`,
  `product.scoped_values.save` and `product.scoped_values.import`. A deployment whose own module
  hooks one of them in `beforeCommit` too, and depends on neither, must declare which runs first in
  its `divergence.ts` (`commandHookOrder: { 'product.update': [...] }`, one entry per shared
  action), or the platform refuses to boot with `UnorderedCommandHooksError`.
