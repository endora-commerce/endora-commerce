---
title: Quick order
description: CSV-import + type-ahead helpers for buyers ordering by SKU
---

# Quick order (`quick_order`)

The platform's **quick-ordering toolkit**.
It bundles several conveniences that let B2B buyers place repeat and
high-volume orders with the fewest steps, reusing the existing Cart, Quote
Request, Order/Checkout, Organization, Payment/Shipping method, Catalog, and
Settings capabilities rather than introducing a parallel ordering engine.

## Capabilities

### 1. CSV / Excel import → Cart or Quote Request

`POST /api/v1/quick-order/import` accepts a pasted CSV (`csv`) **or** an
uploaded CSV / `.xlsx` file (`file: { filename, contentBase64 }`). Both are
normalized to the same row model and validated against the catalog:

- Required columns `sku` + `quantity` (header row, order-independent,
  case-insensitive). Any other column is treated as a **variant attribute
  value** and resolved against the parent product's variant-axis attributes —
  a row resolves only when exactly one purchasable variant matches.
- Cells may be separated by commas, semicolons or tabs: the import uses the
  separator with which the header row names both required columns, so a
  spreadsheet saved as CSV with semicolons reads as one saved with commas.
  Blank lines, a byte order mark and Excel's first line `sep=;` are passed over.
- A file without a usable header row answers `summary.missingHeader: true`, and
  each of its rows, the first one included, is rejected as `malformed_row`. The buyer's and the
  operator's previews then ask for a first row naming `sku` and `quantity`,
  separated the same way as the rows.
- The response partitions rows into `recognized` + `rejected` (each with a
  per-row reason: `sku_missing`, `quantity_invalid`, `product_not_found`,
  `product_archived`, `malformed_row`, `variant_not_resolved`,
  `variant_ambiguous`, `row_limit_exceeded`, `below_minimum`) plus a `summary`.
  A row with only the SKU of a product sold in variants takes its variant when
  the product has exactly one, and is `variant_ambiguous` when it has several:
  name the variant's SKU, or add its attribute columns.
  `product_archived` means the product is archived (the catalogue's Archive
  action), whatever its status; a product that is merely switched off for the
  buyer's channel answers `product_not_found`, like any product the buyer cannot
  order there.
- A SKU is matched as written first. A SKU that matches nothing as written
  matches a product or variant whose SKU differs only in letter case, when
  exactly one that the buyer (or the operator) may see has it; the recognised
  row then shows the product's real SKU. When more than one has it, the row is
  rejected as `product_not_found` with `ambiguousLetterCase: true`, and both
  previews say: "More than one product has this SKU in a different letter
  case. Enter the SKU exactly as it is written." A deleted product or variant
  holding the SKU as written does not count as a match: the row answers
  `product_archived` only when no single live product or variant in another
  letter case fits.
- Duplicate SKUs are merged (quantities summed); rows beyond
  `quick_order.import_max_rows` are rejected. The setting is clamped to
  **1–10 000** whatever its stored value.
- A file is refused before it is read when it is over **5 MB** (CSV or
  `.xlsx`), when an `.xlsx` workbook unpacks to more than **50 MB**, or when a
  sheet has more than **10 000** rows below its header:
  `413 QUICK_ORDER_IMPORT_TOO_LARGE`, `details.code` `file_bytes`,
  `expanded_bytes` or `rows`. A workbook row is read up to its 256th column.
- The storefront's quick order page sends the pasted list, or the file as
  base64, through a server action, whose body Next refuses past 1 MB. So the
  page measures that body in the browser first and sends nothing past
  **900 KiB**: it says how large a file (about 674 KB, as base64 is a third
  larger) or a pasted list (about 899 KB) may be, asks the buyer to split it,
  and keeps the file or the text.

`POST /api/v1/quick-order/build` turns the confirmed recognized rows into a
**Cart** (`CartService`) or a **Quote Request** (`RfqService`), priced at the
buyer's current prices from the price books — the basket's own pricing for a
cart, the quote request's reference prices for a request. The admin twins
(`/api/v1/admin/quick-order/import` + `/build`, guarded by `orders:write`)
build on behalf of a chosen customer via `onBehalfOf`.

**Organization permissions.** The buyer's import needs `carts.create` **or**
`quote_requests.create`: a file can become either a basket or a quote request,
so a member allowed to do either may preview it. A member holding neither is
refused `403 ORGANIZATION_PERMISSION_REQUIRED` naming `carts.create`, before the
file is parsed — a malformed file gets the same answer. A permission whose
module is switched off grants nothing, so with `quote_requests` off only
`carts.create` admits the import. The buyer's build needs
the target's create permission — `carts.create` for target `cart`,
`quote_requests.create` for target `quote_request` — judged first, before the
items are looked at. Both permissions are declared by `carts` and
`quote_requests`; a refusal is `403 ORGANIZATION_PERMISSION_REQUIRED` naming the
code. The admin twins are gated by the operator permission `orders:write` only:
an operator holds no organization role, so the customer an on-behalf build is
for is not judged. What it produces is judged when the customer acts on it.

On the storefront the quick-order page (`/quick-order`) follows the same rule. A
member holding neither code is told, instead of being shown the import: *"Your
role does not allow adding products to the cart or requesting quotes, so quick
order is not available to you."* After an import, **Add all to cart** is offered
only with `carts.create` and **Send as quote request** only with
`quote_requests.create`, so a member holding only the second imports a file and
can only request a quote.

**Order minimums in the file.** The preview judges each product's minimum in
pieces on the product's **total across the whole file** — duplicate rows
merged, then every variant of the product summed — never together with the
buyer's cart, so the preview's verdict and the build's may differ. Rows
rejected for another reason count toward no total.

- On the **buyer's** import, every row of a product whose file total is below
  its minimum is rejected with `below_minimum`, the `minimum` and the
  `productTotal` the verdict used.
- On the **operator's** import (admin route) such a row stays in `recognized`
  with `warning: { reason: 'below_minimum', minimum, productTotal }`, and the
  summary counts it in `warningCount`. The on-behalf screen badges the row and
  still builds it — into a quote request as is, into a cart subject to the
  cart's check.

**The build.** A build to the cart of more than **200** items, or to a quote
request of more than **1,000** (issue #943), is refused whole with
`422 VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum }`, where
`maximum` is the target's bound, before anything else, for buyer and operator
alike. Up to 1,000 lines become one quote request.

- Target `cart` adds the items as one batch judged together with the cart. It
  adds **every line it can** and reports each other line in `rejected[]`, in
  request order, keyed by `index` (the line's zero-based position in `items`),
  with the line's `productId`, `variantId` and `quantity` and a `reason`:
  - `below_minimum`: adding it would leave its product below a minimum. The
    entry also has `productName`, the `kind`, the `minimum`, and
    `packagingUnitName` for a packaging-unit minimum.
  - `product_not_found`: the product is unknown, or the customer may not see
    it, or the channel does not sell it, or it is outside its publication
    window or switched off in the request's language. All of these read the
    same, and the entry carries nothing but the caller's own input, so they
    cannot be told apart. For this route this replaces the single not-found
    answer feature 163 recorded for the batch seam
    (`specs/163-product-data-scopes/contracts/consumers.md` row 13).
  - `refused`: the product resolved but the cart would not take the line. The
    entry has `code`, the API error code: `CART_PRODUCT_QUOTE_ONLY`,
    `CART_PRODUCT_UNPRICED`, `CART_PRODUCT_COMPOSITE` (a bundle or a grouped
    product), `PRODUCT_VARIANT_REQUIRED` or `PRODUCT_VARIANT_NOT_FOUND` (a
    product sold in variants without one, or with a variant it does not have),
    `CART_LINE_CAP_EXCEEDED` or
    `LINE_QUANTITY_EXCEEDED`.

  Each entry can also have a `message`: the reason as a sentence in the
  language of the response. A `refused` line is worded by the module that owns
  its code, so a client can show a refusal whose code it does not know. A code
  without a sentence comes without a `message`.

  The response also has `addedCount`, the number of lines added, so
  `addedCount + rejected.length` is the number of items sent. A build that adds
  nothing still answers `200`, with `addedCount: 0` and every line reported; if
  the customer had no cart on the channel, an empty one now exists. Before
  0.114.0 an unavailable line refused the whole build with
  `404 PRODUCT_NOT_FOUND`, and a quote-only or unpriced line answered its `422`
  after the earlier lines had been added. A module the build depends on being
  switched off (`carts`, `catalog`, pricing) still refuses the whole request
  with `503 MODULE_DISABLED`, and no line is reported. The reasons are machine
  tokens: the storefront and the Admin UI word them.
- Target `quote_request` is one quote request, not a batch: a buyer's build is
  refused below a minimum like any customer quote request, an operator's build
  is written with the lines flagged for the sales team (the Quote Requests
  module's page). It is still refused as a whole, as is one-click buy (§5).

**Under limited product visibility (the operator's screen).** With
`product_visibility_rules` on, an administrator whose role is mapped to a
visibility category, or whose role has none and so sees no products, is
answered for that category on the two admin routes. The administrator is the
one who makes the request; nothing is inferred from the kind of call.

- The **import** (`/api/v1/admin/quick-order/import`) answers a row whose
  product or variant the administrator cannot see — named by its SKU or by a
  variant SKU — exactly as a row whose SKU is unknown: rejected as
  `product_not_found`, in its place, counted as an unknown SKU is. Nothing in
  the answer tells a hidden SKU from an unknown one. Attribute columns are
  matched against the variants the administrator can see only: columns that
  name a hidden variant of a visible product answer `variant_not_resolved`, as
  a combination no variant has, and a hidden variant never makes a row
  `variant_ambiguous`. A product whose variants are all hidden answers
  `variant_not_resolved`. An administrator who sees no products gets every row with a SKU
  back as unknown.
- The **build** (`/api/v1/admin/quick-order/build`) checks every line, for both
  targets, after the item bound and before the basket or the quote request
  is asked. When any line is outside the category the whole build is refused
  with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`, each refused line named
  `{ path: 'items.<i>' }` by its index in `items`, and nothing is written: the
  customer's basket is unchanged and no quote request is created or numbered. A
  line naming a product or variant that does not exist is refused the same way,
  so the answer never tells a hidden product from a missing one. The refusal
  names no category, price or product.
- The **"Quick order on behalf" screen** shows the server's sentence once,
  marks each refused preview row "Outside your visibility category. Remove this
  row from the file or the pasted CSV and preview again.", with an icon, moves
  the focus to the first marked row, and keeps **Build cart**
  and **Build quote request** disabled — with the reason shown beside them —
  until a new preview replaces the rows. A row the import answered as unknown
  reads like any unknown SKU's row.

An unrestricted administrator, and everyone while `product_visibility_rules`
is absent, disabled or switched off, keeps the behaviour the paragraphs before
this one describe, and a
line the order's channel leaves out only because of a website rule is reported
by the basket as before. The buyer's own import and build — also when an
administrator impersonating the buyer uses them — check no category. The
Product visibility rules module's page (`product_visibility_rules`) lists every
surface it touches.

**The preview between the import and the build.** The storefront keeps the
buyer's preview here while the buyer reviews and edits it:
`GET /api/v1/quick-order/preview` answers `{ data: preview | null }`, `PUT`
replaces it, and `DELETE` drops it (`204`). The preview is the import's response
as the buyer has edited it. The module keeps **one preview per buyer session**,
in Redis, under a key made of the buyer's Organization, the buyer and a digest
of the session. A buyer of another Organization, or the same buyer signed in
from another session, reads nothing. All three need a signed-in buyer, and no
preview id travels in a URL. Writing needs the import's permission
(`carts.create` or `quote_requests.create`); reading and dropping one's own
preview need only the session. A line of a variant is read with
`variantLabel`, the variant's name in the request's language, which the page
shows in the *Variant* column. It is there only when the line's SKU stands for
that variant and the buyer is shown its product; otherwise the page shows the
SKU. The label is not stored, and a `PUT` that sends it has it ignored.

- **The line cap is `quick_order.import_max_rows`** as it stands when the
  preview is written (clamped to 1–10 000). It counts the rows the import read,
  recognised and rejected. The rows past the import's limit are not kept one by
  one: the preview keeps them as one `summary.overflowCount`, with the limit they
  were past in `summary.rowLimit`. The storefront shows a single message:
  *"Only the first 2000 rows of the file were read. Rows left out: 15. Split the
  file and import the rest separately."*
- So an import always fits. The cap limits only what adding from search adds:
  a write that grows a preview past it is refused `422 VALIDATION_FAILED`,
  `details: { code: 'too_many_lines', maximum }`, where `maximum` is the setting.
  A write that adds no line (an edit, a removal, the lines a cart build left) is
  accepted even when the setting has been lowered below the stored preview.
- A body over 2 MiB is refused `413`, whatever the setting. A refused write
  leaves the previous preview as it was.
- **A cart build takes at most 200 lines, a quote request 1,000.** When a
  preview has more than 200 recognised lines (rejected rows are not built and
  do not count), the cart is built in steps (below), and *Send as quote
  request* still sends every line as one quote request (issue #943). Past 1,000
  lines the storefront says so above the actions and disables *Send as quote
  request* until lines are removed or the file is split. The build's own
  `too_many_items` refusal stays as the guard.
- **Past 200 lines the cart is built in steps** (issue #943). A buyer who may
  build a cart is offered *Add the next 200 to cart* in place of *Add all to
  cart*, on the page and in the mobile action bar. A step sends the first 200
  recognised lines in preview order, leaving out any line that already carries
  a verdict (`notAdded`) from an earlier build: sending it again would only
  repeat the verdict. Afterwards the preview holds the lines the step did not
  add, each kept as after any partial build (below), followed by every line the
  step did not send. The import's rejected rows stay too. A status, which takes
  the focus, says how many lines were added and how many are still in the list,
  and lists each line that step did not add, with why. It never lists the
  import's rejected rows or a line an earlier step left out: the preview
  records the file lines the step gave a verdict (`stepVerdictLines`), and any
  other write of the preview drops them. As after the last build, the list
  holds at most the count the address carries, and *+N more* counts the lines
  it cannot name. Once 200 or fewer
  lines remain, *Add all to cart* is back and builds the rest. A buyer who may
  only request quotes sees no step, and no notice until the list is past 1,000
  lines. The admin *Quick order on behalf* screen works the same way: past 200
  lines *Add the next 200 to cart* replaces *Build cart*, and the screen says
  how many lines remain and lists the lines that step did not add. *Build quote
  request* builds up to 1,000 lines and is disabled with a notice past that.
  When every line left is one an earlier step left out, *Build cart* is
  disabled and the notice says to correct the file and import it again.
- **An answer that does not come back** (issue #943). When a cart build's
  answer does not come back (a network failure, a timeout, an answer that
  cannot be read, or a 5xx other than `MODULE_DISABLED`), the lines may already
  be in the cart, and the list is as it was, so trying again would add them
  twice. The storefront says the lines may already be in the cart, with a link
  to it, before the buyer adds them again (`problem=build_unknown`). The
  on-behalf screen says the same in the operator's words, with a link to the
  customer's cart an earlier build answered with, or else to the cart list, for
  an operator who holds `carts:read`. A clean refusal reads as before. Two
  builds sent at the same moment, from two tabs, are not held back.
- **A full cart does not end the list** (issue #943). The cart holds at most 200
  different products and refuses each further one with
  `CART_LINE_CAP_EXCEEDED`. Such a line gets no verdict: it stays in the list as
  a line not yet sent, is not listed among the lines not added, and the next
  step or *Add all to cart* sends it again. With 50 products already in the
  cart, a step adds 150 and the other 50 wait. A line of a product already in
  the cart still goes in, its quantity added. The status says once that the cart
  is full (place the order or request a quote, then add the next ones), links to
  the cart, and says the list is kept for 60 minutes after its last change; the
  address carries the count as `full`. The on-behalf screen says the same in the
  operator's words, with a link to the customer's cart for an operator who holds
  `carts:read`.
- It expires **one hour after its last write**. A read does not extend it. An
  expired preview reads as `null`, and the storefront tells the buyer to paste or
  upload the list again.
- After a cart build that did not add every line, the storefront keeps exactly
  the lines it did not add, matched to `rejected[]` by `index`, each where the
  buyer can act on it. A `below_minimum` line, or a `refused` line with a code
  other than `CART_LINE_CAP_EXCEEDED`, stays among the
  recognised lines with its verdict (`notAdded`), so the buyer can change its
  quantity, remove it or send it as a quote request. A `product_not_found` line
  moves to the rejected rows and reads *Product not found*, as an unknown SKU
  does at import. The lines that were added are dropped, so building again never
  sends them twice. The page says how many lines were added, lists every line
  that was not, and the address carries only the counts.
- The storefront drops it after a successful build and on sign-out. An expired
  session can no longer name it, so it expires on its own.
- While the module is switched off the three endpoints answer
  `503 MODULE_DISABLED`; stored previews are left as they are and are served
  again once it is switched back on, if their hour has not run out.

`.xlsx` parsing uses **`exceljs`** (backend-only, isolated to
`excel-importer.ts`); only the first worksheet is read. `exceljs` reads a
workbook whole, so `import-limits.ts` measures it first with `node:zlib`: the
bytes each part unpacks to, and each sheet's rows.

### 2. Quick search

`GET /api/v1/quick-order/search?q=` matches by SKU, product name, and the
values of attributes flagged **`quick_searchable`** (an independent boolean on
`product_attributes`, toggled in the admin Attributes manager). Values of
non-flagged attributes never match. Session-gated; channel-scoped.
A product sold in variants is found with `variantRequired: true`: the page leads
to its product page to choose one instead of adding it. It is also found by the
SKU of a variant, or a part of it. The result then carries `variants`: each
variant whose SKU matched, with its `variantId`, `sku` and `label` (such as
`Colour: Blue · Size: M`), at most 10 in SKU order. The page lists them below the
product, each with its own quantity and **Add**. While the text is a part of the
product's own SKU, no variant is listed, because every one of them would match;
the full SKU of a variant always lists it.
Availability and the hits' names follow the request's language: `Accept-Language`
is read as a q-weighted list matched against the sales channel's languages,
else the channel's default. The build, and one-click buy, judge their products
in the same language.

### 3. Default ordering preferences

`quick_order_default_preferences` stores four defaults — payment method,
delivery method, billing address, shipping address — per target
(`scope` = `organization` | `customer`). Resolution is most-specific-wins
(customer overrides organization, per field) with a use-time eligibility
re-check (active / org-allowed / address exists → otherwise dropped to null).

- Storefront: a customer manages their own defaults (`/preferences`); checkout
  pre-selects the resolved defaults. A member holding their Organization's
  *Administrator* role also manages the Organization scope and the defaults of
  the Organization's other members. That is reserved to *Administrator* — it is
  not a permission, no other role can be granted it, and anyone else is refused
  `403 FORBIDDEN`. On `/preferences` the Administrator of a company Organization
  sees a second form, *Organization defaults*, with its own Save; a personal
  (B2C) Organization is not offered it.
- Reading is wider than managing by one row: every member may read
  (`GET /api/v1/quick-order/preferences?scope=organization`) their own
  Organization's defaults, the values they inherit. The page names them in
  each field's empty choice ("Organization default: …", or "No organization
  default").
- A default address is always one of the Organization's own addresses — the
  only address book a customer has. When that address is deleted, the default is
  gone with it: the field reads as empty, and the organization screen says so
  beside it if the address was deleted there.
- Admin: `/api/v1/admin/quick-order/preferences` — a platform admin manages any
  scope; a salesperson only the organizations they reach (their assigned ones
  and every organization no other representative is assigned to) and those
  orgs' customers; a write naming an organization that does not exist answers
  `404 NOT_FOUND`. Every change is audited.
  In the admin the defaults are a panel on the organization screen and on the customer screen,
  and the panel has no Save of its own: a change is staged, counted by that screen's one Save and
  written by it after the organization's or customer's own changes. If the panel's write fails
  while the rest was saved, the screen says so, the defaults stay unsaved, and the next Save
  writes only them.

### 4. Reorder

"Order again" on a past order produces either a new Cart
(`POST /orders/:id/reorder`) or a new Quote Request
(`POST /orders/:id/clone-to-quote`) at current prices, reporting unavailable
lines and respecting the `orders.reorder_enabled` setting.

### 5. One-click buy

When the buyer's role holds **One-click purchase** (`quick_order.one_click`)
**and** **Place orders without approval** (`carts.order_without_approval`),
`quick_order.one_click_buy_enabled` is on for the buyer's sales channel
**and** the buyer has all four eligible defaults, the product page shows a
"Buy in one click" button. It skips Cart and Checkout: the order is placed from
the defaults and the buyer is routed by the payment `nextAction` (gateway
redirect, or the order / success page when no payment step is required).
When the only thing missing is a default (`missing_defaults`), the product page
shows a short hint linking to `/preferences` instead of the button; for any
other reason it shows nothing.

The buyer's basket is left alone. The product goes into a separate working
basket (the Carts module's *Working baskets*) through the cart's `addItems`
with `workingBasket: true` and `onBelowMinimum: 'throw'`, and
`OrderService.placeOrder` places the order from that basket. Whatever the
buyer had in their basket — including lines filled from an accepted quote
request — is still there afterwards. A line refused before the write (below
its minimum order quantity, without a price, or quote-only) writes nothing. A
refusal at placement, after the line was written (stock, the organization, a
payment or delivery method), deletes the working basket again.

Same validations as a normal order (org active, minimum value, credit limit,
stock, minimum order quantity).

**The quantity** is the one of the field on the product page, in the packaging
unit chosen there, with the chosen variant (issue #3810). An empty quantity, or
one that cannot be ordered, is not ordered: the page corrects the field, says so,
and waits for another press. `POST /api/v1/quick-order/one-click` takes
`quantity` and `packagingUnitId` as `POST /api/v1/cart/items` does. Without
`quantity` it orders one unit, or the minimum order quantity of a `simple` or
`configurable` product, or 1.

**Private customers.** For them the button reads *Order with obligation to pay*,
and a line under it says that it orders at once. It can be pressed only while the
total of the order is shown.

**The total before the order.** Under the button the product page shows what the
order costs, gross: the products, a discount, the delivery, a payment surcharge
and the total to pay (issue #3892). It is calculated for the variant, quantity and
unit chosen, with the buyer's saved delivery and payment method, by the code that
places the order, and again when any of them changes. While it is being
calculated, or when it cannot be, the button of a private customer is disabled
and the page says why; the button of a company keeps working.
An order that would cost more than the total shown is refused with
`409 ORDER_TOTAL_INCREASED`, as in the checkout, and the page shows the new
total; one that costs less goes through.

`GET /api/v1/quick-order/one-click/eligibility` answers it in `total` (`goods`,
`discount`, `delivery`, `paymentSurcharge`, `total` and `currency`) when it is asked
with `productId` and `quantity`, and `variantId` and `packagingUnitId` where they
apply. When the total cannot be calculated, `total` is `null` and `totalRefusal`
holds the error code. Nothing is written or reserved, and the buyer's basket is
not read. Stock, the credit limit and the minimum order value are checked when the
order is placed. `POST /api/v1/quick-order/one-click` takes the total shown as
`expectedTotal`, as `POST /api/v1/orders` does; without it nothing is compared.

**Who may buy in one click.** One-click purchase is an organization permission,
`quick_order.one_click`, declared by this module and member-default. It also
needs `carts.order_without_approval`: a member whose carts need approval cannot
buy round it. `GET /api/v1/quick-order/one-click/eligibility` judges the role
first, in this order:

| `reason` | When |
| --- | --- |
| `permission_required` | the role lacks `quick_order.one_click` (also when it lacks both) |
| `cart_approval_required` | the role holds it but lacks `carts.order_without_approval` |
| `setting_disabled` | the setting is off for the channel |
| `missing_defaults` | one of the four defaults does not resolve |

`POST /api/v1/quick-order/one-click` is refused on the same rule, before the
working basket is written: `403 ORGANIZATION_PERMISSION_REQUIRED` naming
`quick_order.one_click`, or `carts.order_without_approval` when only that one is
missing. A buyer the setting or the defaults refuse is answered
`422 ONE_CLICK_UNAVAILABLE`, with the eligibility reason as `details.code`
(`setting_disabled` or `missing_defaults`) and again as `details.reason`, in the
buyer's language. Until issue #641 this was `422 VALIDATION_FAILED` with
`details.code: 'one_click_unavailable'` and an English sentence. The storefront
hides the button whenever eligibility is disabled. When
the module is switched off, its permission leaves the role editor and every
member's effective permissions; the grants stay stored and apply again once it
is switched back on.

On upgrade, an Organization's *Member* role is granted `quick_order.one_click`
only where it is granted `carts.order_without_approval` — that is, only in an
Organization that did not require cart approval.

## Settings

| Code | Type | Default | Scope |
|------|------|---------|-------|
| `quick_order.one_click_buy_enabled` | boolean | `false` | per sales channel |
| `quick_order.import_max_rows` | number | `2000` (clamped to 1–10 000) | global |

## Data

- New table `quick_order_default_preferences` (migration `20260611T140359_quick_order_default_preferences.ts`).
- The buyer's preview lives in Redis only, under `b2b:quick_order:preview:*`,
  with a one-hour TTL; no table holds it.
- New column `product_attributes.quick_searchable` (migration `20260611T140400_catalog_attribute_quick_searchable.ts`, owned
  by `catalog`).

## Dependencies

Builds on `orders` (Core ordering engine), `carts`, `quote_requests`,
`organizations`, `payment_methods`, `delivery_methods`, `catalog`, `addresses`,
and `settings`. The `orders` module does **not** depend on `quick_order`; the
one-click flow receives `OrderService` through a lazy getter wired in
composition. It reads the administrator's visibility category from
`product_visibility_rules` (`adminProductVisibilityPort`) and degrades without
it: absent or off, the operator's build and import narrow and refuse nothing.

## When organizations are merged {#when-organizations-are-merged}

The organization that stays keeps its own quick-order defaults; if it has none, it takes the
duplicate's. See *Merging duplicate organizations* in the Organizations documentation.
