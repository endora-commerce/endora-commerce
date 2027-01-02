# @endora-commerce/mod-quote-requests

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/email-components@0.118.1
  - @endora-commerce/page-builder-core@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- f93e636: `GET /api/v1/quote-requests` takes an optional `section=current|closed` (spec 225). With it, the reply holds that section's quotes, in the list's order and shape, and gains `counts: { current, closed }`, counted under the same visibility rule as the rows: an unshared quote, or one the caller may not see, is neither listed nor counted. _Closed_ is _Canceled_, _Expired_ and _Superseded_; _Completed_ and every other status are current. Without `section` the reply is unchanged, closed quotes included and no `counts`. Any other `section` value is `400 VALIDATION_FAILED`; a client that sent an unknown `section` before, which was ignored, is now refused.

  **Upgrade note.** The storefront's quote list gains the _Closed_ section on upgrade: it opens on the current quotes, and quotes closed before the upgrade are under _Closed_ at once (`/quote-requests/closed`). Links to a closed quote and submitting it again keep working. Nothing to run.

- 869a9c4: `POST /api/v1/admin/quote-requests/bulk/assign` assigns up to 200 quotes to one person in one request, under `rfqs:handle` as a single assignment is. Each quote is its own `quote_request.assign` entry carrying the action's `operationId`, and still sends `rfq.assigned.v1`, so a paired opportunity follows. A quote that person already holds is answered `unchanged` and writes nothing; one held by somebody other than the person shown is `skipped` as `no_longer_held`; a hidden, deleted or unknown id is `not_available`. A recipient who is inactive, removed or without `rfqs:handle` is refused with `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` before anything is written. The recipient and each person replaced get one bell entry for the whole action, none while `admin_notifications` is off. The single assign route is unchanged.

  A quote's admin history shows its assignments: who held it, who holds it now, who made the change, and whether it was part of a bulk change. They are read from the audit log and are not quote events, so they move neither the expiry nor anything the customer reads.

  After upgrading: assignments now appear in a quote's history, earlier ones included — every `quote_request.assign` entry already in the audit log is shown as an entry, also for quotes assigned one by one before this release.

- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 179b5a8: **Breaking.** A head office without a payer link is no longer offered or preset as the payer of a branch's quote: a branch without a payer link pays for itself, as on any order. `GET /api/v1/admin/quote-requests/party-candidates` no longer answers the kind `root`, and naming such a head office is refused with `422 RFQ_PAYER_NOT_CANDIDATE`. A shop whose head office pays for its branches adds payer links in _Related payers_.

  A quote already sent to a customer keeps its payer. Where that is a head office without a link, its order is stopped until a payer link is added or a new quote is made with the right payer. Find such quotes with the payer filter of the quote list.

  The quote says that the VAT on the order may change with the billing address or the payer: on the customer page, on the admin detail and in the built-in PDF layout. An own PDF template keeps its text (#3309).

- dff033e: An open quote that shows another organization as its payer now shows that payer's VAT: its VAT status, and the country of the address the quote prints for it, else its registered country. Before, it was always the buyer's. This holds for the lists, the details in the admin and the storefront, and the PDF, so the gross total of such a quote can change; net prices stay. A request the customer sent keeps the buyer's VAT until its first response, because its payer is not shown before that. A quote that became an order keeps the rates of the order (#3309).
- c5385c8: The quote PDF's built-in layout prints the variant, the SKU and the packaging unit under the product's name instead of in columns of their own, so a long name takes four lines where it took nine. The variant was not printed before. Templates of your own keep their columns (#3418).
- c3f2714: **Breaking.** A product sold in variants (`configurable`) is ordered as one of its variants. A line that names none is refused with `422 PRODUCT_VARIANT_REQUIRED`, and one whose variant was deleted or belongs to another product with `422 PRODUCT_VARIANT_NOT_FOUND`; until now both were accepted and the order did not say what to ship. This applies to the basket, the batch add, quick order, one-click buy, shopping lists, a customer's quote request, an order created in the admin and an order sent through the API. A client that sends `productId` alone sends `variantId` as well; an integration that orders through `POST /api/v1/external/orders` sends the variant's SKU. `details` names the product, its SKU and every such line.

  - Lines already in a basket stay and are marked: `unavailableReason` has the new values `variant_required`, `variant_unavailable`, `no_variants` when the product has none left, and, on a line priced by a quote, `awaiting_seller`. Placing the order is refused until they are replaced.
  - A shopping list and a reorder leave such a line out with the reason `variant_required` or `variant_unavailable`. In quick order, a file row with the SKU of the product alone takes its variant when the product has exactly one and is rejected as `variant_ambiguous` when it has several.
  - The external order API finds a line's SKU among variants too, orders that variant and charges its price; the SKU of a product with exactly one variant orders that one. `POST /api/v1/external/catalog/prices` answers the price of a variant's SKU, which was `sku_not_in_assortment`.
  - `POST /api/v1/cart/items/batch` adds several lines together or, when one of them cannot be ordered, none. The storefront adds a grouped product or a bundle with it. In-process, `CartWritePort.addItems` with `onLineError` and `onBelowMinimum` both `'throw'` refuses the batch before the first line is written also for a line without a price and for a full basket.
  - A reorder says how many lines went into the basket (`addedCount`). A buyer's copy of an order to a quote request leaves such a line out and names it in the new `unavailableItems`; an operator's copy keeps it, and the quote waits for its variant.
  - A grouped product or a bundle whose member is sold in variants asks for that member's variant on its page, and adds nothing while one is missing. In the storefront's product reply such a member carries `variants` and, when they have prices of their own, `priceVariesByVariant`. A required member with no variant left makes the set not for sale.
  - The quick-order search marks a product sold in variants with `variantRequired`.
  - A quote whose line has no variant cannot be shared, approved or put into the customer's basket by an operator (`409 QUOTE_LINE_VARIANT_MISSING`), nor ordered by the customer (`409 QUOTE_AWAITING_SELLER`). The operator sets the variant of such a line on the quote's detail screen, or with `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant`, also on a quote the customer already accepted; the price, the quantity and the status stay. With it they may move the validity date to a later one. The customer gets one message when the last variant is set (new e-mail template `quote_request_customer_variant_completed`).
  - The quote replies carry `awaitingSeller` and, on each line, `needsVariant`.
  - A new order in the admin asks for the variant of such a line.

  **Closed sets that gain a member** (ruling D-307): code that switches over one of them without a default branch has to handle the new values.

  | Set                                                                                                | New members                                                                 |
  | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
  | Basket line `unavailableReason`                                                                    | `variant_required`, `variant_unavailable`, `no_variants`, `awaiting_seller` |
  | Dropped basket line, and `reason` of a line a seeded basket leaves out (`CartSeedUnorderableLine`) | `variant_required`, `variant_unavailable`                                   |
  | Reorder `unavailableItems[].reason`                                                                | `variant_required`, `variant_unavailable`                                   |
  | Shopping list `skipped[].reason`                                                                   | `variant_required` (`variant_unavailable` was there)                        |
  | Quote history entries                                                                              | `variant_completed`                                                         |
  | Quote events and notification changes                                                              | `variant-completed`, `variant_completed`                                    |

  `CatalogQuickSearchHit` gains the required `type`.

  Issue #3558.

- 3daab38: **Breaking.** An implementation of the port `CatalogProductReadPort` in an overlay adds the method `describeVariants(variantIds, languages)`, which is required; and `variantLabel` of a quote line reads `Colour: Red`, the names of the attributes and options, where it read their keys, `color=red`. An integration that takes the old form apart has to read `variantId` in its place. Lines stored before keep theirs.

  An order line of a product sold in variants names the variant that was ordered, in the shop, in the admin, in the confirmation e-mail, on the invoice and in a return.

  - `variantSnapshot` of an order line, until now always `null`, holds the `{ sku, label }` the variant had when the order was placed, for example `Colour: Red · Size: M`. `productSnapshot.sku` stays the product's.
  - The details of one order answer `variantCurrent` on a line placed before: the SKU and the label the variant has today, or `null` when it was deleted.
  - A cart line and a line of an organization's cart answer `variantSku` and `variantLabel`.
  - The name of an invoice line and of a return line ends with the variant's label. In the order confirmation e-mail the name of a line ends with it too, and its SKU is the variant's.
  - A line of the order confirmation's `order.items` has `productName`, `productSku` and `variantLabel` too, for a template of your own that prints them apart.

  Issue #3558.

- 5a4605f: The fields inside the quote blocks of the document template editor, and their choices, have texts in English and Polish (#3712).
- 584cd38: `QuoteRequestRecord` gains the optional `canceledByCustomerAccountId`: the customer account that cancelled the quote request, `null` for an administrator's cancellation (#3914).
- a597de1: The anonymisation of a customer account also removes the customer's own texts from quote requests (#3914): the note on a request, the notes on its lines, the reason of a declined offer, their copies in revisions, in the history and on requests made from the customer's, and the addresses in the _PDF sent_ entries of requests the customer is the contact of. The requests, lines, prices, statuses and dates stay, and so do the texts of colleagues and administrators, unless one contains the whole of the customer's. A daily pass does the same for accounts anonymised before the upgrade. The module's one new table is `quote_request_customer_erasures`.
- 94684fb: A quote request can hold up to 1,000 lines (issue #943). The customer's create and draft edit and the operator's create and edit accept up to 1,000 lines, and one more is refused with `400 VALIDATION_FAILED`. These four writes accept a request body of up to 4 MiB (the customer's) and 8 MiB (the operator's), where the server's default of 1 MiB refused a large quote request; an ordinary 1,000-line request with 200-character notes is about 0.31 MiB. A larger body is refused with `413 QUOTE_REQUEST_TOO_LARGE`, whose message, in English and Polish, tells the user to shorten the notes or split the quote. Every other route keeps the default. The customer's 4 MiB is the limit for the shop's own programs, integrations that call the API directly; the reference storefront's quote form sends a draft of up to 900 KiB (about 0.9 MB), because it submits through a Next.js server action and Next refuses an action body over 1 MB before the API is called. A larger draft is not sent: the form shows the same sentence and keeps the lines and the note.

  The reference prices of a new quote's lines are now asked for in one call for up to 1,000 lines, where a quote of 1,000 lines made ten. The admin quote detail's editor no longer looks up each line's position once per row on every render, and the admin quote screens build their number formatters once instead of once for every unit price.

  The admin quote detail asks for the customer's current prices of the lines with no stored reference in calls of up to 200 lines, where it asked once per line, and updates the screen once per call. The Modify tab prefills its agreed prices the same way, and no longer mounts twice on opening — the sidebar beside the tabs no longer remounts them when it appears, and a quote not shared yet no longer resets the form as it loads — so each request goes out once. A call that fails leaves only its own lines without a price. The Modify tab's product fields show the product names the quote already holds instead of asking the catalogue for each line.

- 70590d2: **Breaking.** A sales representative gets an organization above the one they look at by its name alone when they do not reach it. Answers to a platform administrator, and to a representative who reaches the whole tree, do not change.

  - `GET /api/v1/admin/organizations/:id/ancestors`: such an organization is `{ name, outOfReach: true }`, in its place in the chain. It has no `id`, `parentId`, `depth` or `status`.
  - `GET /api/v1/admin/organizations/:id/subtree` and `/ancestors`: an organization whose parent is out of reach has `parentId: null` and `parentOutOfReach: true`. A root has `parentId: null` alone.
  - `GET /api/v1/admin/quote-requests/branch-search`: the `root` of a branch is `{ name, outOfReach: true }` in place of `{ organizationId, name, taxId }`. A search that matches an organization out of reach lists only the branches in reach below it.

  A client that reads these answers checks for `outOfReach` before it uses an id. In `@endora-commerce/contracts` the items of `OrganizationAncestorsResponse` and the `root` of `AdminQuoteRequestBranchSearchResponse` are unions of the two shapes, so code that reads an id from them compiles only with that check.

  The hierarchy on the organization page shows such an organization as plain text.

- db53a97: A quote shows each line at the VAT rate an order placed now would charge for its product, so the gross a customer accepts is the gross the order charges. Before, an open quote used one rate, that of a simple product, for every line. The agreed net prices do not change and nothing stored is rewritten, but the gross of an open or accepted quote that holds products at other rates changes on the quote page, in the administration panel and in the PDF.

  In the API an open quote can now answer `taxRateStatus: 'mixed'`: `taxRate` is then `0` and each line carries its own rate. Until now only a quote that became an order did. A client that computes a gross as `total × (1 + taxRate)` must read the status first.

  `@endora-commerce/contracts` gains `taxRatesByProductType` and `createProductTypeRateReader`, the one rule that placement, the order previews, the basket, the catalogue and quotes now share. `QuoteRequestsModuleOptions.resolveTaxRate` is replaced by `productTaxRates`.

- f9808e0: A read-only admin role can now read quote requests and is no longer offered controls the server
  refuses (#3238).

  - A new permission, **View quote requests** (`rfqs:read`), opens the quote request list, a quote
    request's page, its history, the pending-quotes tile and quote requests in the global search.
    Every admin `GET` route of the module accepts `rfqs:read` or `rfqs:handle`, except the quote PDF
    and the three that serve only the create screen (`create-defaults`, `party-candidates`,
    `branch-search`), which stay on `rfqs:handle`. A role holding only `rfqs:read` sees no write
    controls on the list or the quote request page; it can choose and apply the shared saved views,
    and cannot save or delete one. The command palette's quote request entry stays on
    `rfqs:handle`. Existing roles made by an operator do not get `rfqs:read` automatically: add it on
    the Roles screen.
  - Product visibility treats `rfqs:read` as it treats `rfqs:handle`: an unmapped role holding
    either sees no products, on the quote's line data too, and the roles overview says so.
    `PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSIONS` lists both codes; the single
    `PRODUCT_VISIBILITY_FAIL_CLOSED_PERMISSION` stays as it was.
    The product visibility screens and the module's description now say "views or handles quote
    requests".
  - The CRM, Projects and Tasks panels and links on a quote request read it with `rfqs:read` or
    `rfqs:handle`. Linking a quote request, the pickers that offer one to link, creating an
    opportunity linked to one and adding a task from its panel stay on `rfqs:handle`. The task list's
    filter by a linked record offers and names quote requests with `rfqs:read` or `rfqs:handle`:
    `GET /api/v1/admin/tasks/lookups/records` takes `purpose=link` (the default, as before) or
    `purpose=filter` (`TaskRecordLookupQuerySchema.purpose`).
  - The saved-views control takes an `applyOnly` prop, `false` by default: the views are listed and
    applied, with no Save view or Delete view.
  - A customer's page offers block, unblock, password reset, delete and restore only with
    `customers:manage`, Reset 2FA only with `mfa:reset`, and impersonation only with
    `customers:impersonate`.
  - The Modules screen disables the module switch, with a reason, without
    `platform.modules.activate`, and no longer asks for the dashboard choices without it.
  - A read-only CMS page editor no longer offers section presets, the row bar's layout and
    add-column actions, or a content slider's add and remove slide.
  - The shared e-mail editor pane takes a `readOnly` prop, `false` by default. The transactional
    e-mail, block and template editors open it read-only, with a notice, for an operator without
    `transactional_emails:write`: no block palette, drag and drop, field edits, row layout actions,
    templates, Clear canvas, nor undo and redo shortcuts.

- 2867b5c: A quote request a customer submits again keeps the representative of the quote it is submitted from, instead of arriving unassigned, and in quote-led mode its opportunity belongs to the same person. When the Organization has representatives of its own who handle quotes and that person is not one of them, the request stays unassigned as before, for them or a routing module to take. A representative who is no longer active, may no longer handle quotes or no longer reaches the Organization is not kept. A `beforeCommit` hook on `quote_request.resubmit` still decides through `assign`; it may now find `assignedAdminUserId` already set.
- 48b15cd: The admin quote request list shows one status per quote — _Not shared_, _Awaiting customer_ or _Pending_ for an open quote, the stored status for a closed one — and who made the quote in a new **Origin** column (_Admin_ or _Customer_), with a filter beside the status filter that `?source=admin|customer` in the address also sets; a phone's card names the origin too. `GET /api/v1/admin/quote-requests` takes `source=admin|customer` and answers `source` on each row; it stays the same after the quote is approved, canceled or expired. The **Sharing** filter moved under _More filters_. Saved views store the new filter and column; a view saved earlier keeps its own columns.

### Patch Changes

- afb6d87: **Breaking.** `@endora-commerce/mod-returns` no longer exports `RETURNS_DEFAULT_TIME_ZONE`. The default
  zone is the sales channel's: read it with `salesChannelTimeZoneFor`, or take
  `DEFAULT_SALES_CHANNEL_TIME_ZONE`, both from `@endora-commerce/contracts`.

  Customers see dates in the time zone of the sales channel, set on the channel's page: in the store, in
  e-mails, and in quote and comparison PDFs (issue #2991). `returns.time_zone` is empty by default and only
  overrides the channel's zone. The quote PDF prints the day of the current revision, not of the download
  (issue #3423).

- 40c6236: Links to the shop follow the platform's one rule for its address. A _Storefront URL_ that is not a usable `http(s)` address no longer makes a broken link in quote requests, review requests and product feeds: `STOREFRONT_BASE_URL` is used, and the log names the channel.
- 60db89e: An empty column of a loaded record is compared in a way that also finds `undefined`, which is what the ORM puts there. No result changes (#3257).
- 8de0da1: E-mails and pushes about a quote request are written in the recipient's own language when the request's sales channel offers it, else in the channel's default one. _Send PDF to customer_ preselects the requester's language by the same rule.
- 1cd3bc8: The **Open RFQ inbox** command palette entry is also offered to a role holding `rfqs:read`, as the sidebar entry and global search are. Before, a role needed `rfqs:handle` to see it (#3451).
- 61d85b6: A screen that the operator's role may not open no longer reads "Page not found". It now says that the role lacks a permission. It names that permission by the label the role editor shows, or each one when any of several opens the screen, and tells the operator to ask an administrator who manages roles. An address that exists nowhere still says "Page not found". So does a screen of a module that is switched off or not installed (#3555).
- 00f2d65: What a full stock synchronisation leaves out counts as nothing, for a variant as for a product. A variant left out while others of its product are named is set to 0 in that warehouse and reported. A product that goes on sharing its stock although the run named variants of it has the sum of those variants, or the quantity sent under its own SKU. The e-mail about variants is sent again when there is a SKU the run before did not report.

  The history of a quote names a variant as the lines do, `Colour: Red · Size: M`, where it read `colour=red, size=m`.

  Issue #3558.

- 474bb84: Shorter admin field hints: every English `…Hint` text is now at most 80 characters, and its Polish counterpart is shortened to match. The keys and their interpolation placeholders are unchanged; the longer explanations remain on the modules' documentation pages (#3583).
- 6c79046: Typing on a quote request's edit form (the _Modify_ tab) answers faster on a long quote (issue #3700). A keystroke in a line's quantity or agreed price now redraws that line alone, and a keystroke in the header note or the validity days redraws none of the lines; before, every keystroke redrew every line, which at 1,000 lines took about a tenth of a second a key. What the form shows, checks and saves is unchanged.
- cb5fa7f: The quote detail page uses the admin kit's `DetailSidebarLayout` in place of its own copy (#3717).
- cf83a88: On the _New quote_ page, the prices of added lines are now fetched in batches instead of one request per line (issue #3742). Lines added together, such as one confirm of _Browse products_, go in one request of up to 200 lines, with at most two requests at a time, so 1,000 lines take about five requests instead of 1,000. Each price is matched to its own line, so a line never gets another line's price, and a line the server returns no price for shows "no price yet". The rules for failed requests stay the same, but now apply to a whole batch: a failed batch is asked again as a batch, only for its lines that still need that price, and if it keeps failing only its own lines say that their price could not be loaded.
- b51913d: On the _New quote_ page, a line whose price could not be fetched no longer looks like a product without a price (issue #3742). When the server refuses a price request because too many requests were made (429), the page waits as long as the server asks (`Retry-After`) and asks again; a server fault or a lost connection is asked again after a short, growing pause. Each line is asked at most four more times. A line that still has no price then says that its price could not be loaded and offers _Try again_. A refusal of any other kind goes straight to that state. _Create and share_ stays disabled while a line has no price, and its reason now says when prices could not be loaded. Adding 1,000 lines at once now prefills every line instead of leaving the last ones empty.
- da8aa8d: The amount, percentage and rate fields of the admin take a comma and a dot as the decimal sign in every browser (#3817). They were the browser's own number field, which drops the sign the browser's language does not use, so `150,50` became `15050`. Text that is not a number, or has too many decimal places, is refused at the field.

  `@endora-commerce/admin-kit/ui` gains `DecimalInput`, the field to use for an amount in a module's screen, and `focusInvalidDecimal` for a screen that saves without the browser's form validation. The controls `platform.number` and `platform.decimal`, a number in a custom field, a number setting and a product attribute of the type _number_ or _price_ use it.

- 8459177: The e-mails to a customer about a submitted, re-submitted, accepted or rejected quote request greet without a name, because the next sentence says who acted. A template you changed keeps its own text (#3822).
- 930e959: A module's check of a setting refuses in the language of the panel (#3869). Until now a refusal under `VALIDATION_FAILED`, such as the one for the address of the privacy policy, the sender's legal name or a time zone, was answered in English. `localizableError` of `@endora-commerce/platform/http` marks an `HttpError` with a sentence of the module's own bundle, and the error envelope answers `message` in the response language. The refusal of a setting whose module is switched off is answered the same way. The status, the code and `details` stay as they were; a refusal without the mark, also one of a module outside this repository, is answered as before.
- b8adcac: On a phone nothing of these is cut off any more (#3882, #3869): a page's description wraps instead of ending in "…"; the lines of an order and of a quote request show the product and the amount, with the other figures under the product; the _Refresh_ button of the webhooks screen and the address buttons of a new order wrap. A table wider than the screen shows a shadow on the side where more columns are.
- 3e7d693: The panel writes every amount, count and rate in its own language: `PLN 1,234.56` in English, `1234,56 zł` in Polish, on the quote request screens too. It used to follow the currency, the browser or the screen. A tax rate shows no trailing zero and keeps its decimals (`23%`, `5.5%`). Fields, exports and the API are unchanged (#3882).

  The history of a quote request writes each price with its currency (`PLN 110.00 → PLN 105.00`), and the difference from the reference price reads `−16.67%`. In the `core` bundle, `rfq.detail.history.change.line_agreed_unit_price` and `rfq.detail.history.change.line_proposed_unit_price` no longer have the `{currency}` placeholder: `{before}` and `{after}` carry it. An override that still has `{currency}` keeps working; there it is empty. `rfq.detail.history.money` is no longer used and is gone.

- f6be176: In the admin panel the keyboard focus is no longer lost when a control is pressed at the moment its data appears: removing a refused filter from the lists of orders and quote requests, adding a condition to a form's rule, removing the last condition of a website rule, saving a translation with errors, _Use all-channels value_ on the e-mail branding screen, and moving a task to another status.
- 6e0a100: The page that creates a quote request imports its price queue with the `.js` extension, as every other relative import does.
- 8b10357: A shutdown waits for the second look at an order whose commit was still in flight, at most about two seconds. It used to end with the warning _an order could not be read again after its commit_.
- 17c378b: _New quote based on this_ no longer copies the customer's own remarks into the new quote's note to the customer. A note an operator wrote, or changed in the customer's request, is copied as before.
- b007882: In quote-led mode the CRM names a quote's opportunity "Quote #2" on the board, the organization and order panels, the calendar and the analytics, says that number once, and no longer shows the opportunity's own number beside it. The quote page's sales panel follows the quote without a reload after it is shared, changed, approved or cancelled. The `quote_request.detail.sidebar` admin zone hands its contributions the request's version as the optional `quoteRequestVersion`.
- 2cfd4ee: An order shows the quote it was placed from, and a completed quote leads to its order. The quote's price columns say that they are net.
- 3c6508b: Many quote requests sent at the same time, new or submitted again, are all answered. The parties, the prefix and suffix of the number and the recipients of the notifications are read before the request is written.
- 007c233: The role editor no longer steers a read-only quote request role away from `rfqs:see_all`, and says
  when ticking a quote request code hides every product (#3238).

  - A permission declaration may carry `requiresAnyOf`: groups of codes of which a role holding the
    permission needs one each. `GET /api/v1/admin/permissions` returns it, `missingPermissionRequirements`
    advises the first offered code of a group the role holds none of, the role editor says on the
    permission's row that it needs one of them, and the module reference lists it under _Also needs_.
  - `rfqs:see_all` needs `rfqs:read` or `rfqs:handle`, where it needed `rfqs:handle`. A role holding
    `rfqs:read` and `rfqs:see_all` is advised nothing; a role holding `rfqs:see_all` alone is advised
    `rfqs:read`.
  - The role editor hosts a new read-only zone, `admin_users.roles.editor.permissions`, beside its
    permission list, with the codes the role holds before it is saved (`AdminRolePermissionsZoneProps`).
    Product visibility rules uses it to say, while `rfqs:read` or `rfqs:handle` is ticked, that a role
    not mapped there sees no products.

- 1d45ead: The price-negotiation and ordering-defaults panels report their unsaved or refused work to a folding section around them, from inside their own section.
- dc3ada2: A share of a quote that `quote_requests.visibility` hides from the administrator now answers its
  `404` before it takes any lock. The first read judged only the Organization reach, so the same `404`
  came only after the orders lock on the quote's base and both row locks had been taken. Nothing was
  revealed either way; the share no longer waits on, or holds, locks for a quote it will refuse.
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [a7a9bd6]
- Updated dependencies [6aebc20]
- Updated dependencies [64e5241]
- Updated dependencies [144eadd]
- Updated dependencies [288ff0b]
- Updated dependencies [d8b2d73]
- Updated dependencies [611d440]
- Updated dependencies [dfb73a8]
- Updated dependencies [bf8f9f4]
- Updated dependencies [bf8f9f4]
- Updated dependencies [5beb1b7]
- Updated dependencies [16ce667]
- Updated dependencies [16ce667]
- Updated dependencies [ec5cb3b]
- Updated dependencies [1a235b2]
- Updated dependencies [8b66036]
- Updated dependencies [33cb9fd]
- Updated dependencies [33cb9fd]
- Updated dependencies [acce14b]
- Updated dependencies [6231a3e]
- Updated dependencies [4b0fc24]
- Updated dependencies [d6d518d]
- Updated dependencies [f93e636]
- Updated dependencies [4263807]
- Updated dependencies [d8eb5d2]
- Updated dependencies [869a9c4]
- Updated dependencies [c73778c]
- Updated dependencies [80431b0]
- Updated dependencies [6595548]
- Updated dependencies [61a0340]
- Updated dependencies [5a03445]
- Updated dependencies [d7c3468]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [e3f494c]
- Updated dependencies [c7fbaf3]
- Updated dependencies [c55ccd8]
- Updated dependencies [6d038b3]
- Updated dependencies [9115b56]
- Updated dependencies [a5afebc]
- Updated dependencies [560a377]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [7cb6474]
- Updated dependencies [19515e3]
- Updated dependencies [a36bea7]
- Updated dependencies [55f63ea]
- Updated dependencies [2d89efd]
- Updated dependencies [facefdb]
- Updated dependencies [facefdb]
- Updated dependencies [e14e252]
- Updated dependencies [b1a95f1]
- Updated dependencies [57753f7]
- Updated dependencies [1d799cc]
- Updated dependencies [0561938]
- Updated dependencies [d9ae791]
- Updated dependencies [afb6d87]
- Updated dependencies [69618e9]
- Updated dependencies [a786e58]
- Updated dependencies [b506a8e]
- Updated dependencies [03d26a4]
- Updated dependencies [384e954]
- Updated dependencies [b7ef386]
- Updated dependencies [b7ef386]
- Updated dependencies [4b8e9e2]
- Updated dependencies [185593d]
- Updated dependencies [88c9803]
- Updated dependencies [73880cd]
- Updated dependencies [73880cd]
- Updated dependencies [5ca35c2]
- Updated dependencies [5ca35c2]
- Updated dependencies [b437d46]
- Updated dependencies [31be10b]
- Updated dependencies [ca6dc79]
- Updated dependencies [9559883]
- Updated dependencies [f7d0588]
- Updated dependencies [f7b5faf]
- Updated dependencies [cc92d64]
- Updated dependencies [cc92d64]
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
- Updated dependencies [36b6296]
- Updated dependencies [36b6296]
- Updated dependencies [a58ab17]
- Updated dependencies [40c6236]
- Updated dependencies [40c6236]
- Updated dependencies [6956eb4]
- Updated dependencies [ed24460]
- Updated dependencies [5a83c48]
- Updated dependencies [79e93a5]
- Updated dependencies [68482aa]
- Updated dependencies [e8b4e1c]
- Updated dependencies [82b1746]
- Updated dependencies [3a09150]
- Updated dependencies [26ac744]
- Updated dependencies [26ac744]
- Updated dependencies [fb771c8]
- Updated dependencies
- Updated dependencies [93983c2]
- Updated dependencies [93983c2]
- Updated dependencies [5c59e90]
- Updated dependencies [2515c60]
- Updated dependencies [485b5cb]
- Updated dependencies [3fbd7d0]
- Updated dependencies [5dc86af]
- Updated dependencies [3bd8666]
- Updated dependencies [57bfb3d]
- Updated dependencies [a4b5bfe]
- Updated dependencies [cbf8f61]
- Updated dependencies [b804746]
- Updated dependencies [02ea9ae]
- Updated dependencies [65a48a9]
- Updated dependencies [179b5a8]
- Updated dependencies [dff033e]
- Updated dependencies [fe6ec4d]
- Updated dependencies [bae5e94]
- Updated dependencies [1026cbb]
- Updated dependencies [c9c67e8]
- Updated dependencies [45d71ee]
- Updated dependencies [8de0da1]
- Updated dependencies [22b0faa]
- Updated dependencies [880bfd9]
- Updated dependencies
- Updated dependencies [df57155]
- Updated dependencies [eb771b2]
- Updated dependencies [f30aa02]
- Updated dependencies [fc367e3]
- Updated dependencies [c3ee7fe]
- Updated dependencies [20afdcc]
- Updated dependencies [8793642]
- Updated dependencies [c5385c8]
- Updated dependencies [6e2b3f5]
- Updated dependencies [fce937b]
- Updated dependencies
- Updated dependencies [8440cff]
- Updated dependencies [8440cff]
- Updated dependencies [69274a5]
- Updated dependencies [d6360a5]
- Updated dependencies [5761c03]
- Updated dependencies [4c01712]
- Updated dependencies [cce7e16]
- Updated dependencies [74aee09]
- Updated dependencies [38637b4]
- Updated dependencies [1cd3bc8]
- Updated dependencies [0f01448]
- Updated dependencies [a3e3b4d]
- Updated dependencies [442f3fd]
- Updated dependencies [ae21e58]
- Updated dependencies [da2268d]
- Updated dependencies [9af5841]
- Updated dependencies [1db1070]
- Updated dependencies [4196b7b]
- Updated dependencies [00f2d65]
- Updated dependencies [c3f2714]
- Updated dependencies [8ec73a1]
- Updated dependencies [3daab38]
- Updated dependencies [adde73b]
- Updated dependencies [711c615]
- Updated dependencies [f929574]
- Updated dependencies [7057cfc]
- Updated dependencies [1db4c9b]
- Updated dependencies [32ea4ec]
- Updated dependencies [86a2863]
- Updated dependencies [e10b09b]
- Updated dependencies [493b646]
- Updated dependencies [167c9e6]
- Updated dependencies [d243d97]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [f9916d1]
- Updated dependencies [88e2273]
- Updated dependencies [d9337f5]
- Updated dependencies [4214455]
- Updated dependencies [ffa8a0d]
- Updated dependencies [ee1c9ae]
- Updated dependencies [08626f9]
- Updated dependencies [82e26a9]
- Updated dependencies [995642e]
- Updated dependencies [b756dc9]
- Updated dependencies [fa139d3]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
- Updated dependencies [f430163]
- Updated dependencies [b51913d]
- Updated dependencies [b51913d]
- Updated dependencies [0316daf]
- Updated dependencies [f2a8165]
- Updated dependencies [f2a8165]
- Updated dependencies [901a4bf]
- Updated dependencies [d8246b9]
- Updated dependencies [c0e7d38]
- Updated dependencies [c5e5d64]
- Updated dependencies [5e0ca61]
- Updated dependencies [03417c4]
- Updated dependencies [82afc7d]
- Updated dependencies [25bd7b2]
- Updated dependencies [ef69b26]
- Updated dependencies [7fa14f1]
- Updated dependencies [b543368]
- Updated dependencies [7a8df9d]
- Updated dependencies [d3ee019]
- Updated dependencies [4fcbe37]
- Updated dependencies [9269990]
- Updated dependencies [146e19c]
- Updated dependencies [0823a44]
- Updated dependencies [ee15f0a]
- Updated dependencies [8ed48ca]
- Updated dependencies [e6d03c4]
- Updated dependencies [1f37cb9]
- Updated dependencies [da8aa8d]
- Updated dependencies [601e63a]
- Updated dependencies [601e63a]
- Updated dependencies [6823cea]
- Updated dependencies [5a7e023]
- Updated dependencies [470fd2f]
- Updated dependencies [509d4d5]
- Updated dependencies [78b63f2]
- Updated dependencies [f8c2122]
- Updated dependencies [0a6235e]
- Updated dependencies [79a5373]
- Updated dependencies [abc224b]
- Updated dependencies [224d6c3]
- Updated dependencies [69e57c0]
- Updated dependencies [0358cd9]
- Updated dependencies [04c84fe]
- Updated dependencies [7c930a2]
- Updated dependencies [930e959]
- Updated dependencies [88be8e6]
- Updated dependencies [b8adcac]
- Updated dependencies [3e7d693]
- Updated dependencies [fc43ef6]
- Updated dependencies [0df88b9]
- Updated dependencies [566b963]
- Updated dependencies [072dedb]
- Updated dependencies [9b3460e]
- Updated dependencies [dd161dd]
- Updated dependencies [9275328]
- Updated dependencies [300377d]
- Updated dependencies [584cd38]
- Updated dependencies [b65617f]
- Updated dependencies [aa4820c]
- Updated dependencies [9031b0e]
- Updated dependencies [2fae849]
- Updated dependencies [2b235ff]
- Updated dependencies [7069578]
- Updated dependencies [7069578]
- Updated dependencies [e72f6ed]
- Updated dependencies [f4d4643]
- Updated dependencies [59253be]
- Updated dependencies [ef8991f]
- Updated dependencies [6052e83]
- Updated dependencies [dd308c9]
- Updated dependencies [705d295]
- Updated dependencies [8f93222]
- Updated dependencies [850941a]
- Updated dependencies [974f6fd]
- Updated dependencies [2e3eea7]
- Updated dependencies [850941a]
- Updated dependencies [39685e7]
- Updated dependencies [ef03383]
- Updated dependencies [1ec84f0]
- Updated dependencies [53de46f]
- Updated dependencies [180a4cd]
- Updated dependencies [c237dff]
- Updated dependencies [d95825c]
- Updated dependencies [e4a91f0]
- Updated dependencies [3728817]
- Updated dependencies [0612654]
- Updated dependencies [563a5a6]
- Updated dependencies [5575762]
- Updated dependencies [5a41cdd]
- Updated dependencies [bfbcb1f]
- Updated dependencies [94684fb]
- Updated dependencies [6356ab7]
- Updated dependencies [760094a]
- Updated dependencies [343da23]
- Updated dependencies [fe32fc9]
- Updated dependencies [c25addc]
- Updated dependencies [f98209f]
- Updated dependencies [b5bf885]
- Updated dependencies [c7bf6fa]
- Updated dependencies [1ac6ec7]
- Updated dependencies [2c5e076]
- Updated dependencies [2c5e076]
- Updated dependencies [f6be176]
- Updated dependencies [6e0a100]
- Updated dependencies [7682b1b]
- Updated dependencies [70590d2]
- Updated dependencies [fbe8f7e]
- Updated dependencies [0202451]
- Updated dependencies [8b10357]
- Updated dependencies [c99c368]
- Updated dependencies [7859271]
- Updated dependencies [e8f2069]
- Updated dependencies [966adf5]
- Updated dependencies [a3e2976]
- Updated dependencies [b6755ca]
- Updated dependencies [aaabbde]
- Updated dependencies [37669bb]
- Updated dependencies [8e6737d]
- Updated dependencies [bae1050]
- Updated dependencies [1eebf22]
- Updated dependencies [ecf1624]
- Updated dependencies [f166b11]
- Updated dependencies [a6ba23e]
- Updated dependencies [6c4ce1d]
- Updated dependencies [b007882]
- Updated dependencies [2cfd4ee]
- Updated dependencies [db5257d]
- Updated dependencies [db53a97]
- Updated dependencies [f9808e0]
- Updated dependencies [9f6ddef]
- Updated dependencies [dd8467c]
- Updated dependencies [5dcdbf8]
- Updated dependencies [2867b5c]
- Updated dependencies [48b15cd]
- Updated dependencies [007c233]
- Updated dependencies [a948973]
- Updated dependencies [b617ea2]
- Updated dependencies [b29438e]
- Updated dependencies [38a4e8b]
- Updated dependencies [71d789a]
- Updated dependencies [0798444]
- Updated dependencies [d427a17]
  - @endora-commerce/admin-kit@0.118.0
  - @endora-commerce/contracts@0.118.0
  - @endora-commerce/platform@0.118.0
  - @endora-commerce/page-builder-core@0.118.0
  - @endora-commerce/email-components@0.118.0

## 0.117.0

### Minor Changes

- 82bf7f5: `POST /api/v1/admin/quote-requests/accessory-suggestions` (`rfqs:handle` and `catalog:read`) answers the accessories of a batch of 1–200 products: each accessory once, with the requested products that suggest it, ordered by the first suggesting product and then by link position. Inactive, archived and deleted accessories are left out, and only the requested products' own accessories are listed (one level). The route is narrowed to the requesting administrator's product visibility (`product_visibility_rules`): a requested product the administrator may not see suggests nothing, and an accessory they may not see is left out; with that module off nothing is narrowed, and while it is on and its rules cannot be read the route answers 5xx. The permissions are checked before the body, so an invalid body without `catalog:read` answers 403. Nothing is written. The route has no admin screen yet.

  For code that composes the module itself: `QuoteRequestsModuleOptions` gains the required `accessorySuggestions`; a composition outside this repository must add it.

- efa5304: Two admin routes answer the identification data of quote lines — product code (the variant's, else the product's), thumbnail (the product's primary image), the cells of the attributes configured in `quote_requests.line_attribute_columns` and the option of the `quote_requests.kind_attribute` attribute, in the admin's language:

  - `GET /api/v1/admin/quote-requests/:id/line-catalog` (`rfqs:handle`): the saved quote's lines, after the same scoped load as `GET /api/v1/admin/quote-requests/:id` (a quote outside the administrator's reach answers 404);
  - `POST /api/v1/admin/quote-requests/line-catalog` (`rfqs:handle` and `catalog:read`): lines not saved yet, 1–200 per request. The permissions are checked before the body, so an invalid body without `catalog:read` answers 403.

  Both answer the `quoteLineCatalogSchema` shape. A yes/no cell prints the module bundle's `documentTexts.booleans.yes` / `.no` for the admin's language and the request's sales channel, as the quote PDF does. They are narrowed to the requesting administrator's product visibility (`product_visibility_rules`): a hidden product, a hidden variant of a visible product, and every line of a role without a visibility category answer the same neutral entry as an unknown, deleted or archived product. With `product_visibility_rules` off nothing is narrowed; while it is on and its rules cannot be read, both routes answer 5xx. The routes have no admin screen yet.

  For code that composes the module itself: `QuoteRequestsModuleOptions` gains the required `lineCatalog`, and `QuoteLineVisibility` gains the required method `visibleLines(operator, lines)`; an implementation or a fake of either outside this repository must add it.

- 6d8d995: An operator creates a quote based on another one. `GET /api/v1/admin/quote-requests/:id/derivation-draft`
  answers the prefill (parties, channel, header note, custom fields, groups, lines with their agreed price,
  separators; never the customer's proposed prices or the validity); `POST /api/v1/admin/quote-requests`
  accepts `baseQuoteRequestId`, `baseQuoteOnShare` and `items[].baseLineId`, also through
  `quoteRequestCommandPort.create`. _Submit again_ now records its source as the base.

  Migration `Migration20261216T084045QuoteRequestsBaseQuoteChain` adds `base_quote_request_id`,
  `base_quote_on_share` and `superseded_at` to `quote_requests`, widens the status and event type checks
  (re-added `not valid`) and links earlier _Submit again_ requests to their source. It sets a three-second
  lock timeout: stop every API and worker process of the previous release before running it, and run it again
  after a timeout.

  Replies name the base and derived quotes a reader may open; for one they may not, the admin reply says only
  that one exists (`baseQuoteOutOfReach`, `derivedQuotesOutOfReach`), and the ids `sourceRfqId`, `newRfqId`,
  `baseRfqId` and `supersededByRfqId` are left out of event payloads. A quote with a base, or with derived
  quotes, keeps its buyer Organization (`409 RFQ_BASE_QUOTE_ORGANIZATION_FIXED`). The admin create and quote
  screens offer the action, the prefill, the panel of related quotes and the history links, in English and
  Polish.

  With `quote_requests.visibility` set to `own`, a related quote the setting hides from an administrator
  without `rfqs:see_all` reads exactly like one out of their reach: not named in the panel, the history or
  the share confirmation; a share never closes it, and the base-quote choice, the derivation draft and a
  create based on it answer the unknown quote's `404`.

- 6d8d995: Sharing a quote based on another one closes the base as `Superseded` in the same transaction, when its
  choice is _close_ (the default for an open base) and the base is open, of the same Organization and in the
  administrator's reach. `PUT /api/v1/admin/quote-requests/:id/base-quote-choice` changes the choice on an
  unshared draft (`If-Match`). An `Approved` base is closed only when the share body's
  `confirmedBaseQuoteStatus` says `Approved`, else `409 RFQ_BASE_QUOTE_ACCEPTED`: an API client that shares
  such a quote must send it. A base an Order already names counts as completed and is not closed. Once
  shared, a quote's `baseQuoteOnShare` says what its share did: `close` only when it closed the base,
  `keep_open` when it left open a base it could have closed (open, of the same Organization, in the
  administrator's reach), `null` otherwise.

  A `Superseded` quote is final: accept, reject, the customer's edit, modify, share, approve, cancel, a change
  of parties, the PDF send and both baskets answer `409 RFQ_SUPERSEDED`; the expiry sweep, the completion
  reactor and the parties fill leave it alone. The closure announces `rfq.superseded.v1` after commit (not
  offered to webhooks) and writes no notification. The PDF send no longer holds the quote's row lock while
  mail is sent.

- 4640c93: A new admin zone, `quote_request.create.origin`, is mounted at the top of the quote request create screen while the screen was opened from another record. It hands a contribution `{ originType, originId }`. The Projects module contributes a line naming the project the quote request is created from, by its number and title, and saying it is linked when its branch is one of the project's organizations.
- 1a96c2f: New platform-wide setting `quote_requests.visibility` (`everyone` by default, or `own`) and permission `rfqs:see_all`. With `own`, an administrator without the permission sees only the quote requests they created, are assigned to, or whose organization they are assigned to; any other answers as one that does not exist, on every admin route and through `quoteRequestReadPort` and `quoteRequestCommandPort`. Nothing changes until the setting is changed. `@endora-commerce/contracts` exports `QUOTE_REQUEST_VISIBILITY_SETTING_CODE`, `quoteRequestVisibilitySettingSchema` and `QuoteRequestVisibilitySetting`. A module that stores a figure derived from a quote request must read it in a system scope.

  While the setting is `own`, a quote request that an administrator without `rfqs:see_all` raises by cloning an order or by a quick order records them as its creator (`createdByAdminUserId`), so they can open it.

### Patch Changes

- a8b7e59: Issue #2604: the admin quote request list writes each total in the admin language's number conventions (`useRfqNumberFormat`, the same format as the quote request screens), for example `33.50 PLN` in English and `33,50 PLN` in Polish. It used to write Polish numbers for every admin.
- 2602687: The breadcrumb on a quote request's, an opportunity's and a project's page names the record.
- d8f51ba: Global search shows orders and quote requests the way their lists do, with `#` before the number, and a quote request made in the admin as _Shared_ or _Not shared_ instead of _Created from admin_. Dates of quote requests and orders in the results are written in the admin's language (_Nov 26, 2026_) instead of `2026-11-26`.
- bd7f4e8: A quote request that became an order shows the VAT its order was placed with, in the buyer's and the
  administrator's detail and list replies and in the PDF. It showed the buyer's present rate, so a later
  change of the organization's VAT status changed what an ordered quote said. Where the order charged
  several rates, the detail prints a VAT row per rate and the PDF each line at its own; where the
  order's rates cannot be read, the quote shows net amounts and no VAT.
- a1f84dc: The admin's order and quote pages label the VAT status of a private person who is charged VAT _VAT
  charged_ instead of _VAT payer_.
- 69124db: The admin quote request list's _My organizations_ scope (`assignmentScope=mine`) also returns the quotes the administrator raised themselves, or is assigned to, for an organization assigned to somebody else. They used to be missing from that administrator's default list. The scope still only narrows: a quote outside the administrator's reach stays out.
- Updated dependencies [52ff837]
- Updated dependencies [82bf7f5]
- Updated dependencies [9719001]
- Updated dependencies [efa5304]
- Updated dependencies [3cc73e1]
- Updated dependencies [fcdd0fc]
- Updated dependencies [9f3494e]
- Updated dependencies [0793f77]
- Updated dependencies [517ddeb]
- Updated dependencies [b1cd0d5]
- Updated dependencies [5beb916]
- Updated dependencies [9435d99]
- Updated dependencies [c0c2607]
- Updated dependencies [6c3bd36]
- Updated dependencies [334a426]
- Updated dependencies [ed3136a]
- Updated dependencies [8bc3c27]
- Updated dependencies [5a0ebd4]
- Updated dependencies [cdb5750]
- Updated dependencies [c05a398]
- Updated dependencies [544f9ef]
- Updated dependencies [0192828]
- Updated dependencies [8f69932]
- Updated dependencies [ea3b990]
- Updated dependencies [5651d98]
- Updated dependencies [5beb916]
- Updated dependencies [3bee2d4]
- Updated dependencies [6da0df0]
- Updated dependencies [d992447]
- Updated dependencies [f4db2ce]
- Updated dependencies [f4db2ce]
- Updated dependencies [09e352b]
- Updated dependencies [71cb327]
- Updated dependencies [78b7002]
- Updated dependencies [9192f49]
- Updated dependencies [2d74e2e]
- Updated dependencies [e559439]
- Updated dependencies [1b36f88]
- Updated dependencies [f4db2ce]
- Updated dependencies [b76747f]
- Updated dependencies [17115c6]
- Updated dependencies [41b6e87]
- Updated dependencies [6d8d995]
- Updated dependencies [1a230ce]
- Updated dependencies [005a6a2]
- Updated dependencies [16f6eaa]
- Updated dependencies [1a230ce]
- Updated dependencies [3cac530]
- Updated dependencies [4cab802]
- Updated dependencies [7f4bfee]
- Updated dependencies [15958b1]
- Updated dependencies [3bf88ff]
- Updated dependencies [20ae0f3]
- Updated dependencies [a6cbea7]
- Updated dependencies [f4367cd]
- Updated dependencies [8febbec]
- Updated dependencies [3f045c4]
- Updated dependencies [e2c26f5]
- Updated dependencies [d915c7e]
- Updated dependencies [b1d363e]
- Updated dependencies [7c5bfd7]
- Updated dependencies [29c025c]
- Updated dependencies [928318b]
- Updated dependencies [127fa65]
- Updated dependencies [f98cfe2]
- Updated dependencies [57bd7b6]
- Updated dependencies [6c940fc]
- Updated dependencies [9fa8af2]
- Updated dependencies [f160c0a]
- Updated dependencies [b65fdbf]
- Updated dependencies [e42de28]
- Updated dependencies [32cab32]
- Updated dependencies [058e1fd]
- Updated dependencies [00fed78]
- Updated dependencies [62074c4]
- Updated dependencies [5aa6ae0]
- Updated dependencies [e1ed942]
- Updated dependencies [5181a5a]
- Updated dependencies [bed8a2e]
- Updated dependencies [342e48a]
- Updated dependencies [77e1d33]
- Updated dependencies [52c8a1b]
- Updated dependencies [cd58730]
- Updated dependencies [c23145e]
- Updated dependencies [09527c1]
- Updated dependencies [572b331]
- Updated dependencies [dd80c03]
- Updated dependencies [02f3921]
- Updated dependencies [76c7bfd]
- Updated dependencies [4974914]
- Updated dependencies [faf4824]
- Updated dependencies [6f0a2f9]
- Updated dependencies [55d9e7d]
- Updated dependencies [738cd2a]
- Updated dependencies [1b29a77]
- Updated dependencies [0163748]
- Updated dependencies [e3a5cd1]
- Updated dependencies [c4331bf]
- Updated dependencies [1eb9eaf]
- Updated dependencies [d7985b1]
- Updated dependencies [b478396]
- Updated dependencies [bc7b1e9]
- Updated dependencies [ca55f0e]
- Updated dependencies [a6da94d]
- Updated dependencies [3319453]
- Updated dependencies [f0e033f]
- Updated dependencies [e892dfc]
- Updated dependencies [8976fb5]
- Updated dependencies [28f1de2]
- Updated dependencies [da5fb0a]
- Updated dependencies [d7c6070]
- Updated dependencies [5bb4750]
- Updated dependencies [54e30a6]
- Updated dependencies [c50ef90]
- Updated dependencies [1e0ebbf]
- Updated dependencies [63fb6f3]
- Updated dependencies [94784cb]
- Updated dependencies [0a34c8e]
- Updated dependencies [240920c]
- Updated dependencies [789e861]
- Updated dependencies [bd1a4d3]
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
- Updated dependencies [6916ca9]
- Updated dependencies [9af5fc7]
- Updated dependencies [86bf545]
- Updated dependencies [6dc6599]
- Updated dependencies [923fd56]
- Updated dependencies [3aa2bd8]
- Updated dependencies [8221ec4]
- Updated dependencies [32a4c01]
- Updated dependencies [032910f]
- Updated dependencies [ffdd547]
- Updated dependencies [6c2c49f]
- Updated dependencies [394b053]
- Updated dependencies [9e4b05e]
- Updated dependencies [bd7f4e8]
- Updated dependencies [ecd6d55]
- Updated dependencies [a1f84dc]
- Updated dependencies [4640c93]
- Updated dependencies [6cdd229]
- Updated dependencies [7978be2]
- Updated dependencies [1a96c2f]
  - @endora-commerce/admin-kit@0.117.0
  - @endora-commerce/contracts@0.117.0
  - @endora-commerce/platform@0.117.0
  - @endora-commerce/page-builder-core@0.117.0
  - @endora-commerce/email-components@0.117.0

## 0.116.0

### Minor Changes

- f3c2d7c: `@endora-commerce/mod-product-visibility-rules` gains its Admin UI (`specs/202-product-visibility-rules/`): an `./admin` layer with the configuration screen at `/product-visibility` (visibility categories, the price book designated for each currency's catalogue price, each admin role's mapping — read-only without `product_visibility:manage` or for a caller who is not unrestricted) and the website rules screen at `/product-visibility/website-rules` (product rules; attaching a rule to a sales channel through a preview the administrator confirms; detaching), a sidebar entry under _Access_, and a second palette action `open-website-rules`. The module's description on `/platform/modules` now says that switching it on applies at once to unmapped quote-handling roles and that switching it off lifts every product restriction. `@endora-commerce/contracts` adds two read-only zones, `admin_users.roles.list.columns` and `admin_users.roles.editor.aside` (props `AdminRoleZoneProps { roleId }`), which `@endora-commerce/mod-admin-users`' role screen now mounts; the visibility module contributes each role's effect to both. `@endora-commerce/mod-catalog`'s product list shows a banner when the list answer carries `visibility` (a restricted role's category, or that a role with no category sees no products); with the module off the field is absent and nothing changes.

  `@endora-commerce/mod-admin-users` refuses the start of an impersonation to an administrator whose product visibility is restricted — their role is mapped to a visibility category, or fail-closed (`specs/202-product-visibility-rules/` FR-099, FR-100): `403 FORBIDDEN` with `details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' }`, asked after the caller's own checks and before any customer is looked up, naming no category. With `product_visibility_rules` absent, disabled or switched off nobody is refused. Sessions already running are not ended. `GET /api/v1/admin/me` answers `productVisibilityRestricted: true` for such an administrator and leaves the field out otherwise, so an Admin UI can disable the actions the server refuses; a failure to read it omits the field and never blocks sign-in.

  For implementers and compositions:

  - `ImpersonationPort` in `@endora-commerce/contracts` gains `assertMayStart({ adminUserId }): Promise<void>` — the same refusal alone, for a route that looks the target up itself. An implementation of the port outside `admin_users` must add it.
  - `ImpersonationService`'s constructor takes two new required parameters after `auditLog`: before, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog)`; now, `new ImpersonationService(emFactory, sessionPort, customerAccounts, auditLog, restriction, log)`, where `restriction` is an `AdminProductVisibilityRestriction` (`{ isRestricted(adminUserId): Promise<boolean> }`) and `log` the module logger. It also gains `assertMayStart(adminUserId)`.
  - `AdminModuleOptions` gains the required `productVisibilityRestriction: AdminProductVisibilityRestriction`. The module's own composition answers it from `adminProductVisibilityPort` through `createDegradingAdminProductVisibility` and `isRestrictedAdmin`; a composition that builds the module itself passes the same, never a constant.
  - `adminMeResponseSchema` in `@endora-commerce/contracts` gains `productVisibilityRestricted: z.literal(true).optional()`.

  For the product visibility rules (`product-visibility-rules`), `@endora-commerce/mod-orders`' **Create order** and `@endora-commerce/mod-quote-requests`' **Create quote request** and quote **Modify** show a line refused with `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`: the server's sentence once (the order preview's polite status region, or the alert beside the actions, which drops it once no marked line would still be sent; any other refusal stays), and under each line the refusal names "Outside your visibility category. Remove this line to continue." (pl "Poza Twoją kategorią widoczności. Usuń pozycję, aby kontynuować.", `visibility.line.outside`) with an icon, tied to the line's field (`aria-invalid`, `aria-describedby`). After a refused save the focus moves to the first marked line, scrolled clear of the sticky action bar; a refused order preview moves nothing. Save and Create stay disabled while a marked line remains on the form, with the always-visible reason "Remove the marked lines to continue." (pl "Usuń oznaczone pozycje, aby kontynuować.", `visibility.refused.hint` in both modules) as the bar's note describing the button; **Modify**'s save cannot be started from elsewhere (the leave dialog) either. Removing the line (or, in **Modify**, choosing another product or setting its quantity to 0, which leaves it out of the request) lifts the mark; on **Create order** the next preview decides. The order preview's message — its failure or a refusal — is now said in a `role="status"` region mounted from the first render instead of an interrupting alert. Nothing else changes for an administrator the server does not refuse.

- f3c2d7c: Order and quote lines are checked against an administrator's visibility category (`specs/202-product-visibility-rules/`). `AdminProductVisibilityPort` in `@endora-commerce/contracts` gains `assertLinesInCategory(scope, lines)`, the one raise site of the new `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` (its `details` are `[{ path: 'items.<i>' }]`, one entry per refused line and nothing else), and `noFixedPrice(scope, productIds)`, the read behind the "no fixed price" marker; `createDegradingAdminProductVisibility` answers both and `checkLines` without the port for an absent module or a scope that narrows nothing. `@endora-commerce/mod-orders` refuses such a line on the admin create, preview, reorder and clone-to-quote before anything is written; the buyer's reorder and clone and the API-key order intake are unchanged. `@endora-commerce/mod-quote-requests` refuses it on the operator's create (before the business id is numbered) and on a modify for a new line or a line whose variant changes, through the admin route and `quoteRequestCommandPort` alike, and the share re-checks nothing. `quoteRequestCommandPort` now decides its caller as the first step of every method, before its input is parsed: an administrator — an impersonating one as the real administrator, never as the customer — is checked against their own category; an API key, a worker or another system context acts with the explicit system scope and is not checked; an administrator context with no administrator id fails; and a customer context that is not an impersonating administrator is refused `403 FORBIDDEN` (no `details`) for every method — create on behalf, line changes, approve, cancel, assign, send a document, custom fields — with nothing read or written, whatever the state of `product_visibility_rules`. A caller that used the port from a customer context must move that call to an administrator or system context. Both modules declare `adminProductVisibilityPort` `degrades-without`: with `product_visibility_rules` off nothing is checked. `@endora-commerce/contracts` adds `AdminLineCheckOperator` (`{ kind: 'system' }` or `{ kind: 'admin', adminUserId }`) and `lineCheckScope(shell, operator)`: a line check names the system scope explicitly and never infers it from a missing administrator id. An admin order route, an operator's reorder or clone-to-quote, or a `quoteRequestCommandPort` call made in an administrator's context without an administrator id fails rather than being checked as the system. For a restricted administrator the category refusal (`422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY`) now comes before `404 PRODUCT_NOT_FOUND` and `409 PRODUCT_ARCHIVED` on the operator's quote create and modify and on the admin order create, so a missing, hidden or hidden archived product answers alike; those codes stay for products the administrator may see and for lines already on a quote. `OrderCreationAdminService.create` in `@endora-commerce/mod-orders` now requires `adminUserId: string` (no `null`). A composition that builds the modules' services itself passes the new required `productVisibility` option: `OrdersModuleOptions.productVisibility: OrderLineVisibility` (`commerceModule(options)`) and `QuoteRequestsModuleOptions.productVisibility: QuoteLineVisibility` (`quoteRequestsModule(options)`), each built over the `degrades-without` shell — leaving it out does not turn the check off, it fails to compile. `OrderReorderService.reorder` and `OrderCloneToQuoteService.clone` take a required `lineCheck` option — `{ kind: 'admin', adminUserId }`, `{ kind: 'system' }` or `{ kind: 'buyer' }` — that says whose lines are checked; `operatorAdminUserId` is removed, `notifyCustomer` no longer decides the check, and a clone with `actor: 'operator'` and the buyer's line check is refused.
- 457f2e0: A quote line can carry the representative's description, and a quote can hold titled separators among its lines (`specs/208-quote-line-editing/`). Additive; nothing is renamed or removed.

  - The admin create and modify bodies (`POST` / `PATCH /api/v1/admin/quote-requests`) accept per line `lineDescription` (trimmed, up to 2 000 characters, `null` clears) and a `separators` list (`{ id?, title, groupKey, lineIndex }`, at most 100, the whole set). Without `separators` the stored ones are kept and re-anchored to their lines. A `lineIndex` past its section, a `groupKey` naming no group, an `id` that is not this quote's separator, and `separators` without `items` answer `400` at the field's path.
  - Every reply carries per line `lineDescription` and the top-level `separators` (`{ id, title, groupId, lineIndex, ordinal }`); the customer reply leaves out the separators of a group with no line. Customer writes are unchanged: a customer body carrying either stores nothing.
  - New table `quote_request_separators` (migration in this module). Revisions record the separators and each line's description; the history lists description and separator changes (new core bundle keys, en and pl). The `quote_request.modify` and `quote_request.create_on_behalf` audit states gain `separatorCount` and `lineDescriptionCount`, never the text.
  - The quote PDF's lines collection gains the `lineDescription` field and declares the separators as divider rows; the built-in layout prints the description after the customer's note.
  - Contracts: new `separatorInputSchema`, `QUOTE_SEPARATORS_MAX`, `SEPARATOR_TITLE_MAX`, `QUOTE_LINE_DESCRIPTION_MAX`, `quoteRequestSeparatorSchema`, `interleaveSeparators` (with `omitEmptyGroups`, which drops rather than re-homes the separators of a section holding no line), `separatorsInLineSections` and the history change kinds `line_description` and `separator_*`. A line description is trimmed before its length is checked.

  **Upgrade note.** Until the admin quote editing screens ship, descriptions and separators can be set through the admin API only (the create and modify bodies above); the admin quote screens do not edit them yet. The history reads a revision recorded before the upgrade as having no separators, so the first separator added to an older quote is listed as _separator added_.

- 7430f0e: Two new settings in the _Quote requests_ group, both edited with the catalogue's attribute picker and read for all sales channels only: `quote_requests.line_attribute_columns` (the attributes shown as columns on quote lines, in the chosen order; empty by default) and `quote_requests.kind_attribute` (one single-select attribute whose options group quote lines in the per-kind summary; empty by default, which shows no summary). A write that newly adds an attribute key no attribute has, chooses a kind attribute that is not single-select, or targets sales channels is refused with `400 VALIDATION_FAILED`; a stored key whose attribute was deleted is accepted on re-save until it is removed. The plugin options gain the optional readers `resolveLineAttributeColumns` and `resolveKindAttribute`, which read the all-channels value only (a per-channel value is never read). Both settings ship hidden (`hidden: true`): nothing reads them yet, so they are left off the Settings page and the generic settings routes answer `404 SETTING_NOT_REGISTERED` for them until the quote line table that uses them ships and un-hides them; the write rule above applies to writes through the settings service.
- fab39ea: `specs/209-quote-led-crm/`: `quote_request.change_parties` and `quote_request.fill_parties` emit
  `rfq.parties_changed.v1` (what changed: `contact`, `branch`, `payer`; the Organization before and
  after), and `quote_request.assign` — also as a child of a buyer create — emits `rfq.assigned.v1`
  (the assignee before and after). Once, after commit, ids only; nothing for a no-op or a refused
  write. In-process only: neither is offered to webhooks.
- dc7421e: `specs/209-quote-led-crm/`: _Submit again_ (`quote_request.resubmit`) emits
  `rfq.resubmitted.v1` once, after commit, naming the new request, its source and its
  Organization. `rfq.created.v1` is still not emitted for it. Not offered to webhooks.
- 642f348: `specs/209-quote-led-crm/`:

  - The operator's share (`quote_request.share`, also _Create and share_) emits `rfq.shared.v1`
    once, after commit. A refused or vetoed share emits nothing. Not offered to webhooks.
  - `quoteRequestReadPort` records carry `sharedAt` (when an operator shared the quote) and
    `canceledBy` (`customer` or `admin`, from the cancellation's history entry; `null` while not
    cancelled).

- bd05b02: Issue #2672 — a write through these modules' aggregate ports records the caller's `source` as the audit entry's `callerSource`, no longer as `stateAfter.source`. A record field named `source` keeps its value (a CRM Opportunity's origin on `crm.opportunity.create`), and a removal written through a port records a `null` after-state again. Each module's own `withCallerOptions` copy is gone in favour of `@endora-commerce/platform/commands`.

  - `quote_requests`: the admin Commands and the `assign` child of a buyer submission set `callerSource` (the hook's module id for `assign`); `source` is no longer a recorded audit key. A hook module id that is not a valid caller code is mapped to one (lower-cased, other characters replaced with `_`, leading non-letters dropped, at most 64 characters), so the buyer's submission is not refused for it.
  - `orders`: the status-authorship reader takes an entry's `callerSource`, and falls back to `stateAfter.source` for entries recorded before 0.116.0.
  - `customer_accounts`: `customer_account.set_preferred_language` keeps `source` in its state for `self_service` and `sign_in` only; another caller's code is the entry's `callerSource`.
  - `catalog`: `product.scoped_values.import` keeps `source` in its states and sets `callerSource` as well.
  - `projects`: the link a quote request's origin makes records `quote_request_origin` as `callerSource`.
  - `crm`: the Opportunity history's `withoutCallerSource` now matters only for entries recorded before 0.116.0.

- f3c2d7c: The "no fixed price" marker of the product visibility rules (`product-visibility-rules`) reaches the admin API. An administrator restricted to a visibility category sees `noFixedPrice: true` on a product they see only because a "≥ 0" condition of their category is met at price 0 — no condition of the category is met with a price above 0. The field is additive and optional, and it is **absent** for every unrestricted administrator (their answers are unchanged byte for byte), with `product_visibility_rules` off or absent, and in every customer reply.

  - `@endora-commerce/mod-product-visibility-rules`: `adminProductVisibilityPort.noFixedPrice(scope, productIds)` now answers the marked products in one read of the catalogue-price flags at the generations the scope is narrowed by (in-force designations only); it was an empty set. It is empty for every scope that is not restricted, and for a category with no "≥ 0" condition.
  - `@endora-commerce/mod-catalog`: `GET /api/v1/admin/catalog/products` rows and `GET /api/v1/admin/catalog/products/:id` carry `noFixedPrice: true` on a marked product, read once per page. Variant rows, `batch-by-id` and the write answers do not carry it. The detail, like the list, is now sent `Cache-Control: private, no-store`.
  - `@endora-commerce/mod-quote-requests`: every admin answer of the full quote — `GET`, `POST` and `PATCH /api/v1/admin/quote-requests[/:id]`, `PATCH /api/v1/admin/quote-requests/:id/parties`, the share, approve, cancel and assign answers — carries `noFixedPrice: true` on a line whose product (or its variant) is marked for the requesting administrator, read live, whatever the line's agreed price. It never affects `QUOTE_INCOMPLETE` or the share. When the read fails after a write has committed (create, modify, parties change, share, approve, cancel, assign), the write answers the quote without the field instead of an error, and the failure is logged in full at error level; `GET` still fails. `RfqAdminServiceDeps` gains the required `log: PlatformLogger`: a composition that constructs `RfqAdminService` itself must pass one (before: `new RfqAdminService({ …, productVisibility })`; now: `new RfqAdminService({ …, productVisibility, log })`). `quoteRequestsModule(options)` passes `options.log`, or a console logger when it is absent, so the failure is never swallowed. `QuoteLineVisibility` gains `noFixedPriceLines(operator, lines)`; a composition that builds `quoteRequestsModule(options)` with its own `productVisibility` must implement it (one built with `createQuoteLineVisibility` already does). `QuoteRequestAdminCommandDeps.productVisibility` now asks only for `assertLinesInCategory`.
  - `@endora-commerce/contracts`: `quoteRequestItemSchema` gains the optional `noFixedPrice: true` (admin replies only), and `adminProductNoFixedPriceSchema` / `AdminProductNoFixedPrice` describe the field on the admin product row and detail.

  The Admin UI shows the marker. A restricted administrator sees the words "no fixed price" (pl "brak ustalonej ceny", `productBrowser.marker.noFixedPrice` in `@endora-commerce/mod-i18n`) as a neutral outline badge under a marked product in the product picker and the product browser of the quote screens, and on a quote line — **Create quote request** and the quote's overview and **Modify** — while the line has no agreed price above 0; typing a price above 0 hides it. On **Modify** a kept or split line follows its stored agreed price until the operator edits the field (the field opens with the customer's desired price, which is not agreed); an added or switched line follows the typed price. The badge carries a small decorative tag icon and a darker border, so it is not read as the _Inactive_ outline badge. The order create screen never shows it. An unrestricted administrator sees nothing new.

- f3c2d7c: The sales team's purchase paths of the product visibility rules (`product-visibility-rules`): a product that a sales channel's website rule alone leaves out of the channel stays purchasable through an accepted quote and the administrator's order paths, judged as if it were on the channel. Its publication window, its audience and its channel status still apply; a status set for one language of the channel does not count. Nothing changes while `product_visibility_rules` is off, or for a channel no rule governs.

  - `@endora-commerce/contracts`: `ProductAvailabilityScope` gains the optional `admitRuleExcluded?: true`. `CartWritePort.addItems` options gain `admitRuleExcluded?: true`, and `CreateForCustomerOptions` gains `admitRuleExcluded?: true`. All additive.
  - `@endora-commerce/mod-catalog`: `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` also answers the products that `productRuleGovernancePort.excludedOnlyByRule` names for that channel. Those products are re-judged without the membership clause, with the channel status (the channel cell, else the global status) in place of the per-language one. Without the flag, the answer is unchanged.
  - `@endora-commerce/mod-product-visibility-rules`: `productRuleGovernancePort.excludedOnlyByRule` now reads each product's stored channel status through `catalogProductReadPort.listChannelStatuses`. A product whose stored channel status is `inactive` stays `false`. A product with an `active` stored status, or with none, can answer `true`.
  - `@endora-commerce/mod-carts`: the cart view (`GET /api/v1/cart`) and submit-for-approval keep a line seeded from an accepted quote whose product only the rule leaves out, while the line is bound to the basket's own source quote. The line reads available and is judged on its minimums, and its `productSlug` is `null`, because the product page still answers 404. `addItems` passes `admitRuleExcluded` to its availability read.
  - `@endora-commerce/mod-orders`: placement and the checkout total preview keep such a line when it is bound to the basket's source quote, and only once that quote vouches for the basket. The quote is now vouched before the basket's products are read. Admin order create accepts such a product, and so do the admin preview (`POST /api/v1/admin/orders/preview`) and the admin clone to a quote request. The option stays internal to placement: `OrderPlaceOptions`, `OrderPlacementPort` and `orderCommandPort.place` do not carry it.
  - `@endora-commerce/mod-quote-requests`: `createForCustomer` honours `CreateForCustomerOptions.admitRuleExcluded` on its create path only. It is never read from `minimums: 'warn'`.

  The buyer's own add, listings, search, the product page, `POST /api/v1/cart/from-quote-request/:id`, the one-click buy and the API order intake answer as before.

### Patch Changes

- 37645e9: Permissions that open a screen with a shared customer, organization, product, category,
  administrator or asset picker name, in their manifest `requires`, the read permission the picker
  lists through, so the role editor on `/admin-roles` lists it as missing with a one-click add.
  `rfqs:handle` adds `customers:read` and `catalog:read`; `orders:read` and `invoices:read`,
  `integrations:manage` (in `api_keys` and `webhooks`) and `credit_limits:manage` add
  `customers:read`; `orders:write` and `price_lists:read` add `customers:read` and `catalog:read`;
  `audit_log:read` adds `admin_users:read` and `customers:read`; `catalog:write` adds `assets.read`
  and `customers:read`; `megamenu.write` adds `catalog:read` and `assets.read`; `blog.write`,
  `cms.write`, `cms.brand`, `settings:write`, `transactional_emails:write`, `newsletter:write` and
  `document_templates:write` add `assets.read`. `orders`, `audit_logs`, `credit_limits` and `blog`
  now re-declare their core catalogue codes to carry them, which adds no owner and no label. The
  requirements are advisory: no route, guard or role save reads them.
- c8857d0: An operator's quote request write — create on a customer's behalf, modify, share, change parties, approve, cancel and assign — builds its answer before the change is saved. A write that cannot build its answer now saves nothing and answers the error, so retrying a create that answered an error makes one quote request rather than two; a write that was saved always answers success. The answer is the same full quote request as before, and the create's availability `warnings` are unchanged.
- 0493170: Built with TypeScript 6.0 (`typescript` `^6.0.3`, was `^5.9.3`). No exported symbol, signature
  or type changes. What the published files differ in:

  - **Declarations, `@endora-commerce/contracts` only.** A few `z.ZodEnum<…>` object types — in
    `megamenu`, `page-builder-props`, `product-feeds` and `promotions`, `megamenuPresentationSchema`
    among them — list their members in another order (`link` before `catalog`, for example).
    TypeScript treats the reordered object types as the same type, so code compiled against 0.115.0
    compiles unchanged. No other package's `.d.ts` changes.
  - **JavaScript, every package listed here.** TypeScript 6 drops comments written inside JSX
    expressions, such as an `eslint-disable-next-line` before an element. Nothing else in the emitted
    code differs.

  The declarations still compile under TypeScript 5.9, so a consumer does not have to move to read
  them. One thing a TypeScript 6 consumer can meet that it did not before, though the files are as
  0.115.0 shipped them: `PageBuilderEditor` (`@endora-commerce/mod-cms/admin-ui`) and the email
  editor (`@endora-commerce/page-builder-admin`) import `@puckeditor/core/puck.css` and
  `@endora-commerce/cms-components/styles.css` for their side effect, and `tsc` copies those imports
  into the emitted `.d.ts`. TypeScript 6 checks them (`noUncheckedSideEffectImports`), so a program
  compiling those declarations with `skipLibCheck: false` and no `*.css` declaration reports TS2882
  there. A Vite program has one through `vite/client`; any other declares
  `declare module '*.css';`.

  The four module admin layers that import a stylesheet for its side effect (`cms`,
  `document_templates`, `forms`, `newsletter`) declare it for their own build in a
  `src/admin/stylesheets.d.ts`, which `tsc` does not emit.

- 2c3993f: Messages composed outside a request follow every enabled language, not only English and Polish:
  the order status push (`pwa`) and the quote request push (`quote_requests`), the order
  confirmation written in code (`orders`), the contact-form e-mail (`cms`), the shop and submitter
  e-mails of a form (`forms`) and the sample values of the transactional e-mail preview
  (`transactional_emails`) are worded in the primary language of the reader's language when that is
  enabled, and in English otherwise. An order status in a push is named in the operator-text order:
  the push's language, the same primary language, the status's default name, English, then the
  code; the contact-form e-mail names the channel the same way. The invoice PDF labels take any
  enabled language too (`invoices`); invoices are still printed in Polish.
- 70dd83d: The quote request e-mail to operators is written in each administrator's admin language whenever
  that language is enabled on the Languages screen, not only in English or Polish, and names the sales
  channel in that language; an administrator with no saved language, or one that is not enabled, gets
  English. English and Polish e-mails are unchanged.
- 6c659b1: The values a template e-mail carries follow every enabled language, not only English and Polish.
  The role in an organization invitation (`organizations`) is named in the system-default sales
  channel's language when it is enabled. The kind of a return or complaint (`returns`) is read from
  the module's translations, new keys `notifications.kind.return` and `notifications.kind.complaint`,
  so an operator's translation applies; its status, and the sales channel in a quote request e-mail
  (`quote_requests`), are named in the e-mail's language, then by a name stored for the same primary
  language, then by the default name, then in English. A quote request e-mail names a channel with
  none of these by its code rather than by a name in a third language. A language that is not enabled
  reads English.
- bd6d622: The buyer's draft edit, their answer to an offer and their conversion to a basket, and the operator's _Prepare customer basket_, run as Commands: `quote_request.patch_draft`, `quote_request.respond_to_revision`, `quote_request.convert_to_order` and `quote_request.prepare_customer_basket`. Each records exactly one audit-log entry through the Command Bus, with the actor it resolves from the request. The action names, the object and the recorded state are unchanged, and none of them is declared hookable. A customer's entry still names the customer and leaves the address and user agent empty; the operator's _Prepare customer basket_ entry now also carries the request's address and user agent, which it left empty until now.

  The draft edit and the answer still take the request's row at the version the buyer read and refuse with `409 VERSION_CONFLICT` when it moved; the answer, its two history entries and its notification records still commit with the entry, and the draft edit's revision and history entry are still recorded after it. A conversion and _Prepare customer basket_ write nothing on the request: the basket is seeded in `carts`, which commits it on its own, and the Command's transaction holds the entry. A refused write records nothing, as before. `RfqService` and `RfqAdminService` no longer take an audit writer, and the module no longer resolves `auditLogService`.

- 52deae1: A record's history now carries its record's tenancy classification instead of none:
  `CartAuditEntry` is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestEvent` and
  `QuoteRequestRevision` are `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, and
  `OrderComment` is `@TransitivelyScoped('Order', 'orderId')`. They were `@GlobalEntity`. The
  classification attaches no query filter, so no table, column or reply changes: every history is
  still read only after its cart, quote request or order has been loaded through the module's
  scoped read, and only by that record's id.
- b4522a8: A record's child rows now carry their record's tenancy classification instead of none: `CartItem`
  is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestItem` is
  `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, `OrderItem` and `OrderAppliedPromotion`
  are `@TransitivelyScoped('Order', 'orderId')`, and `ReturnCaseComment`, `ReturnCaseItem`,
  `Refund` and `ReturnShipment` are `@TransitivelyScoped('ReturnCase', 'returnCaseId')`. They were
  `@GlobalEntity`. The classification attaches no query filter, so no table, column or reply
  changes: the rows are still read only after their cart, quote request, order or return case has
  been loaded through the module's scoped read, and only by that record's id. A guest return case's
  rows follow the case's empty organization.
- 21fd69d: A buyer's quote request detail (`GET /api/v1/quote-requests/:id`) and its conversion to an order (`POST /api/v1/quote-requests/:id/convert-to-order`) are answered in the request's language for every language enabled on the Languages screen, not only English and Polish: the quote store's name, and the `409 RFQ_CHANNEL_MISMATCH` sentence that names it, are read in German for a German reader, following the order used for other operator-entered names.
- ee78e70: The quote PDF's own words follow the document's language for every language enabled on the
  Languages screen: the header, parties, notes and details labels, the quote status, the line and
  total column names, yes and no for a boolean attribute, and the template editor's sample quote.
  They are read from the `quote_requests` bundle at the quote's sales channel, so the wording set on
  the Translations screen applies, and English and Polish stay the fallback. The template editor's
  canvas draws the same labels in the edited layout's language. `createQuoteRequestDocumentType`
  and `QuoteDocumentDataBuilder` take an optional `translate`, and `displayAttributeValue` an
  optional yes and no pair.

  The package publishes a new `./document` subpath: the React-free, dependency-free built-in texts
  of the quote PDF and the bundle key of each, which the module's own backend and admin both read.

- 6f34a6d: Admin screens name categories, products, attributes and sales channels in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see English names, and a channel named only in another language showed its first name or its code.

  - `catalog`: the category tree, the category editor's parent list, and the category and product content screens. A content screen opens on the tab of the admin language when a channel offers it. While the channels cannot be read, the fallback field is a stored code of the admin language, else the canonical tag English and Polish names have always been keyed by (`en-US`, `pl-PL`), else the admin language itself (`de`).
  - `meta_ads`, `google_analytics`, `linkedin_ads`: the channel column and the channel select. `salesChannelLabel` takes the `useAdminName()` picker in place of the language.
  - `_i18n`: the translation editor's channel names. `listSalesChannelNames` takes the `useAdminName()` picker in place of the language.
  - `price_lists`: `useLocalizedName` calls `useAdminName()`.
  - `forms`: the entry's channel name. `quote_requests`: the channel choice on the new quote request screen. `product_feeds`: the category and attribute names in the feed criteria.

- 6f584be: The admin quote request detail screen titles the header note after who created the request. A quote a sales rep created in the admin shows its note as "Note for the customer" ("Notatka dla klienta"), because that note is written to the customer. A request the customer submitted still shows "Buyer note" ("Uwagi kupującego").
- 8e42eb0: The quote request PDF links a line's product page only when the quote's organization can open that page on the quote's sales channel, in the scope language of the layout. A line whose product is archived, switched off in that language, outside its publication window or outside the organization's audience keeps its name, SKU and attributes and prints no link. The document's module page now says the link opens in the layout's language only when the channel offers it, otherwise in the channel's default language.
- 6e38802: Every audit-log entry a Quote Request Command writes now carries names and structure only:

  - `quote_request.create_on_behalf` no longer records `shareValidityDays`. A quote created with a share validity names it as `changedFields: ['shareValidityDays']`, without the number of days.
  - `quote_request.custom_fields.carry` records each value it could not carry by `key` and `reason` only. The custom field's `label` is no longer in the entry. The carry's receipt and the request's History still show it.
  - `quote_request.change_parties` and `quote_request.fill_parties` no longer record the quote's own `organizationId` and `customerAccountId`. They record `payerOrganizationId` and `version` on both sides, and `changedFields` in the after-state: the sorted names of the parties the write changed (`customerAccountId`, `organizationId`, `payerOrganizationId`). A move of the branch or the contact is therefore named, without the ids.

  No other entry changes. Entries recorded before the upgrade are not rewritten.

- e3242a0: Removes two unused internal helpers, `underRowLock` and `inTransaction`, from the quote request
  row-lock module. Every quote request transition already runs as a Command that takes the row with
  `lockUnchangedRow` inside the Command's own transaction, so nothing called them. No entry point
  of the package exported them, and no behaviour changes.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [7ee8d55]
- Updated dependencies [5831227]
- Updated dependencies [12847a1]
- Updated dependencies [9e65edd]
- Updated dependencies [e511c7a]
- Updated dependencies [e511c7a]
- Updated dependencies [abbf2c1]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [b1ee0f1]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [e5dcb66]
- Updated dependencies [2c3993f]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [eba135e]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [a202da3]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
  - @endora-commerce/page-builder-core@0.116.0
  - @endora-commerce/email-components@0.116.0

## 0.115.0

### Minor Changes

- cee926f: The quote request detail draws tabs other modules contribute to `quote_request.detail.tabs`, and
  its open tab is now part of the address (`specs/197-universal-record-tabs/`, WP-7). With no
  contribution the screen's tabs, their order and their behaviour are unchanged.

  - Contributed tabs sit between Modify and History, which stays last (after Overview on a closed
    request, which has no Modify), ordered by weight, then module id, each with its label, count and
    `data-module="<module>"`. Their panels receive `quoteRequestId` and save their own data
    immediately: the Modify draft and its unsaved-changes guard do not include them, and the draft
    is kept, hidden, while a contributed tab is open.
  - New: `?tab=<id>` selects a tab on first paint — `overview`, `modify`, `history` or a contributed
    tab's id — so a link can open the request on a given tab. Selecting a tab replaces the history
    entry and keeps `returnTo` and the other parameters. An address without `?tab=` opens Overview,
    as before. An id nobody may see now (module off on either axis, permission missing, Modify on a
    closed request) opens Overview and leaves the address alone.

- 7a8c0d3: New setting `quote_requests.consolidate_lines_on_conversion` (boolean, default off, per sales channel). When it is on for the basket's channel, converting an approved quote to a basket — by the customer or with the operator's _Prepare customer basket_ — seeds quote lines with the same product, variant, agreed unit price and currency as one basket line whose quantity is their sum in base pieces; lines in different packaging units merge too, and lines that differ stay separate. The quote, its revisions and its PDF never change, reorder and admin order creation never merge, and with the setting off conversion is unchanged. The conversion's audit entries (`quote_request.convert_to_order`, `quote_request.prepare_customer_basket`) gain `quoteLineCount` and `consolidateLines`; the response's `itemCount` still counts basket lines. The admin quote screen says when matching lines were merged into the prepared basket (new core bundle key `rfq.detail.convert.successMerged`, en and pl).
- 1474442: Backend consumers of operator-edited translations (`specs/206-module-translation-overrides/`, WP-6).

  - `contracts`: `GetAdminActionsQuerySchema`, the palette reply's `meta.language`,
    `AdminSearchCapabilityQuerySchema`, `AdminSearchQuerySchema` and
    `AdminSearchProviderQuery.language` take a `TranslationLanguage` instead of `'en' | 'pl'`. A
    global-search provider that switches on the two values must handle any language code.
  - `contracts`: `TranslationsChangedEventPayloadSchema` gains a second shape, `{ scope: 'all' }`, with
    no `language` and no `surface`; a consumer narrows on `scope` before reading them.
  - `mod-i18n`: every full drop of the translation snapshots — a subscriber reconnect, an unreadable
    message, a reset after a reconcile — announces `i18n.translations.changed` with `scope: 'all'`.
  - `platform`: `isEnabledTranslationLanguage(code)` on `./kernel` — whether a route may answer in a
    language code; the rule the `_i18n` bundle route applies to `?language=`.
  - `mod-admin-actions`: `GET /api/v1/admin/admin-actions` accepts any enabled translation language
    (400 for one that is not enabled). The palette asks for instance wording and, on
    `i18n.translations.changed` with `scope: 'instance'`, drops the snapshots of that language — every
    language's for English — and everything on `scope: 'all'`; channel and storefront changes leave it
    alone. A palette built while a change arrived is not kept, and a snapshot expires after five
    minutes (`ADMIN_ACTIONS_CACHE_TTL_MS`).
  - `mod-admin-search`: the capability, search and configuration routes accept any enabled translation
    language and hand it to providers.
  - `mod-cms`: the contact-form e-mail looks its sentences up with `translateRich` and renders them
    with the contracts' `renderHtml` (HTML part) and `renderPlain` (text part and subject), at
    instance scope: it is addressed to the shop's recipients.
  - `mod-customer-notifications`: an entry is worded for the reader's resolved channel.
  - `mod-forms`: the confirmation e-mail is worded for the entry's channel, the shop notification at
    instance scope; the notification dispatch's `translate` dependency takes the channel as a fourth
    argument.
  - `mod-pwa`: an order status push is worded for the channel it is sent on.
  - `mod-quote-requests`: a quote push is worded for the request's channel, or for the system default
    channel of a request raised with none.
  - `mod-organizations`: the new-registration e-mail to the shop's recipients asks for instance
    wording (it is sent inside the buyer's registration request); `organizationsProse` and
    `OrganizationsTranslate` take optional translate options. An invitation's role label is worded for
    the channel the invitation is for (its accept link's), also when an operator invites.
  - `mod-orders`: the in-code order confirmation is worded for the order's channel;
    `ordersProseTable` and `OrdersTranslate` take optional translate options.
  - `mod-catalog`, `mod-crm`, `mod-customers`, `mod-organizations`, `mod-projects`, `mod-tasks`: their
    global-search providers take any translation language.

- 5448b8a: The Organization screen's Sales tab gets a **New quote request** panel (`organization.detail.sales`, gated `rfqs:handle`) with **New quote request**: it opens the create screen with the Organization as the branch and a way back to the Sales tab. On return the panel says the quote request was created, naming its number when it can be read. The panel needs neither CRM nor Projects, and alone it makes the Sales tab available. The create screen reads its `returnTo` through the kit's `readReturnTo`, so it refuses the same addresses the detail screen does, control characters and whitespace included.
- 427d4e2: **The Node.js floor is 22.22.2** (issue #2326): every package's `engines.node` moves from
  `>=22.18.0` to `>=22.22.2`, so a deployment on Node.js 22.18 to 22.22.1 has to move to 22.22.2 or
  later before it takes this release. The admin and storefront
  test environment moved to jsdom 31, which supports Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`,
  and CI now runs on 22.22.2; the floor states the oldest release that is tested. No exported API
  changes with it.

  `@endora-commerce/cli` and `create-endora-commerce`: the installer refuses to start on a Node.js
  older than 22.22.2, and the root `package.json` that the installer and `endora new` write declares
  `engines.node` `>=22.22.2`. An existing instance raises its own root `engines.node` by hand;
  `endora upgrade` does not rewrite it. The upgrade notes for 0.115.0 list the steps.

### Patch Changes

- bd6b5ee: Each module's documentation page now says that other modules may add tabs to its record screen,
  names the record-tab zone (`product.editor.tabs`, `order.detail.tabs`, `organization.detail.tabs`,
  `customer.detail.tabs`, `quote_request.detail.tabs`, `project.detail.tabs`, `task.detail.tabs`),
  what the zone hands a contribution and where contributed tabs go, and points to the _Admin record
  tabs_ guide (`specs/197-universal-record-tabs/`, WP-10). The Projects page no longer says a project
  takes no contributed tab. Documentation only; no code changes.
- 87fe1f4: Counted sentences in these modules' admin screens select their plural form through the admin kit's
  `tPlural` (`specs/206-module-translation-overrides/`, WP-5): an admin language without the group
  reads the whole English group, with English rules, instead of an English form picked by its own
  rules. `quote_requests`' internal `translatePlural` helper and its `shareConfirmMessage(t, input)`
  signature change: `shareConfirmMessage(t, plural, input)` takes the kit's `tPlural` bound to
  `quote_requests`. Neither is exported from the package.

  `@endora-commerce/mod-admin-search`, `@endora-commerce/mod-admin-users` and
  `@endora-commerce/mod-settings` take any admin language: `admin_search`'s screens ask its endpoints
  in the admin language, and the permission and setting label
  resolvers accept a `TranslationLanguage`.

- edfc1fc: `request.responseLanguage()` answers any enabled translation language (#2437).

  - `platform`: **breaking for module and overlay code.** `request.responseLanguage()` now returns a
    `TranslationLanguage` — any language enabled on the Languages screen, as the error envelope
    already did — instead of `'en' | 'pl'`. Code that assigns it to a `SupportedLanguage` no longer
    compiles: pass it on as a `TranslationLanguage` where it only reaches module prose, read operator
    text with `pickOperatorText`, or keep the old answer with
    `supportedLanguageOf(await request.responseLanguage())`.
  - `contracts`: `pickOperatorText(texts, language, recordDefault)` reads operator-entered text in a
    language: the exact key, then the same primary language (`de-AT` for `de`), then the record's own
    default, then English — never a third language, and never a blank entry. `operatorTextIn(texts,
language)` answers the text with the language that supplied it, or `null`.
  - `contracts`: `CustomFieldValuePort.validateForCustomerInput` and
    `validateAndMergeForCustomerInput`, `QuoteRequestReadPort.statusName` and
    `TaskContextDescriptor.renderNote` take a `TranslationLanguage`. An implementation of
    `renderNote` or `statusName` must accept any language code.
  - `mod-custom-fields`: field and option labels on the buyer input surfaces and in
    `describeForCustomer` are read with `pickOperatorText`.
  - `mod-tasks`, `mod-projects`, `mod-organizations`, `mod-quote-requests`, `mod-cms`,
    `mod-customer-notifications`, `mod-transactional-emails`: replies worded from the module's own
    bundle follow any enabled language.
  - `mod-projects`, `mod-quote-requests`, `mod-returns`: project links, quote channel names and return
    labels still answer in English or Polish; the remaining sites are listed in #2437.

- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- Updated dependencies [e8de3cb]
- Updated dependencies [b752e4d]
- Updated dependencies [4115dc6]
- Updated dependencies [c1d7c84]
- Updated dependencies [18d8d1f]
- Updated dependencies [65c17f8]
- Updated dependencies [00c9f87]
- Updated dependencies [902205c]
- Updated dependencies [902205c]
- Updated dependencies [ab3b096]
- Updated dependencies [9aa4a71]
- Updated dependencies [c2fd547]
- Updated dependencies [a588bca]
- Updated dependencies [4c7775c]
- Updated dependencies [8bba200]
- Updated dependencies [a7bac1e]
- Updated dependencies [b0e5b36]
- Updated dependencies [0fa4833]
- Updated dependencies [4b64e71]
- Updated dependencies [e417e92]
- Updated dependencies [6aae166]
- Updated dependencies [227b229]
- Updated dependencies [8e24692]
- Updated dependencies [b259bef]
- Updated dependencies [898c25b]
- Updated dependencies [633dad8]
- Updated dependencies [8fba6df]
- Updated dependencies [85549e7]
- Updated dependencies [96f664f]
- Updated dependencies [02d7930]
- Updated dependencies [77f973e]
- Updated dependencies [87fe1f4]
- Updated dependencies [1474442]
- Updated dependencies [a1a36de]
- Updated dependencies [20892fb]
- Updated dependencies [47aeda4]
- Updated dependencies [23af52e]
- Updated dependencies [1c7c958]
- Updated dependencies [3cf4582]
- Updated dependencies [b7775f6]
- Updated dependencies [b7775f6]
- Updated dependencies [b921632]
- Updated dependencies [8099ebb]
- Updated dependencies [427d4e2]
- Updated dependencies [c06ba24]
- Updated dependencies [3f63dbd]
- Updated dependencies [edfc1fc]
- Updated dependencies [3519a41]
- Updated dependencies [e8e4564]
- Updated dependencies [b49f22b]
- Updated dependencies [299bc90]
- Updated dependencies [28d99dc]
- Updated dependencies [50b79e4]
- Updated dependencies [5c4e3d0]
- Updated dependencies [b49f22b]
- Updated dependencies [bfba6eb]
- Updated dependencies [8b26dd1]
- Updated dependencies [19d9ab3]
- Updated dependencies [19d9ab3]
- Updated dependencies [3828263]
- Updated dependencies [844253e]
- Updated dependencies [c68fde0]
- Updated dependencies [9e7f36e]
- Updated dependencies [c68fde0]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [6f75231]
- Updated dependencies [17bb992]
- Updated dependencies [ecb5878]
- Updated dependencies [ecb5878]
- Updated dependencies [b375985]
- Updated dependencies [55de05f]
- Updated dependencies [c68fde0]
- Updated dependencies [120680d]
- Updated dependencies [120680d]
- Updated dependencies [9b4c362]
- Updated dependencies [8a57286]
- Updated dependencies [24b69c8]
- Updated dependencies [c68fde0]
- Updated dependencies [908ecfc]
- Updated dependencies [744dcbd]
  - @endora-commerce/contracts@0.115.0
  - @endora-commerce/admin-kit@0.115.0
  - @endora-commerce/platform@0.115.0
  - @endora-commerce/email-components@0.115.0
  - @endora-commerce/page-builder-core@0.115.0

## 0.114.0

### Minor Changes

- 3b3dd90: **A quote an operator creates for a customer stays unshared until it is shared** (`specs/192-quote-request-draft-share/`). `POST /api/v1/admin/quote-requests` now creates a `Created from admin` quote the customer cannot see: it is left out of every customer list and every customer read and action answers `404`, as for a quote that does not exist. No customer notification is recorded, and the quote never expires. Lines may be saved without a price. The operator shares it with `POST /api/v1/admin/quote-requests/:id/share`, the audited Command `quote_request.share`, which makes it visible, writes its validity date and sends the existing _quote prepared_ notification (`quote_request_customer_prepared`), which no longer goes out on create. A share is refused with `409` when a line has no price (`QUOTE_INCOMPLETE`, `details.code: 'share'`), when the customer account is `not_member`, `inactive` or `blocked` (`RFQ_SHARE_CUSTOMER_UNAVAILABLE`) and when the quote is already shared (`RFQ_ALREADY_SHARED`). While a quote is unshared, `POST …/:id/pdf/send` answers `409 RFQ_NOT_SHARED`. Quotes that exist when the migration runs are marked shared, so customers keep seeing them. Customer-submitted requests, _Clone to quote_ and the quick-order build are unchanged.

  **Validity counts from the share.** The new setting `quote_requests.default_validity_days` (0–3650, default `0` = no deadline, read globally) prefills a new operator quote's days, and `GET /api/v1/admin/quote-requests/create-defaults` answers it. `0` and `null` now mean no deadline on every write; an absent `expiresInDays` keeps the current value on a patch and takes the default on a create. **Behaviour change:** a revision with `expiresInDays: 0` used to make the quote expire at once; it now removes the validity date. To close an offer, cancel it. `expiresInDays` above `3650` is now refused with `400 VALIDATION_FAILED`.

  **Other changes:**

  - The customer's quote list is ordered by the share moment, falling back to the creation moment.
  - The customer's history of a shared quote starts at the share.
  - The admin list takes `sharing=unshared|shared`.
  - `quoteRequestCommandPort` follows the same rules: a quote its `create` makes starts unshared and sends no notification, and `update` and `cancel` of an unshared quote tell the customer nothing. The port has no `share`; an operator shares the quote in the Admin UI.

  `@endora-commerce/contracts`:

  - **Validity:** `QUOTE_VALIDITY_DAYS_MAX` (3650) and `quoteValidityDaysSchema`, which now types `expiresInDays` on the admin create and patch bodies.
  - **Hookable action:** `QUOTE_REQUEST_HOOKABLE_ACTIONS.share` (`quote_request.share`, `beforeCommit` only) and its data type `QuoteRequestShareHookData` (`quoteRequestId`, `organizationId`, `customerAccountId`, `salesChannelId`, `currentRevisionNumber`, `expiresAt`). A hook may refuse a share. It runs while the quote is locked: budget one second, and the refusal text must be safe to show an administrator.
  - **Schemas:** `adminShareQuoteRequestSchema`, and `adminQuoteRequestCreateDefaultsSchema` with the type `AdminQuoteRequestCreateDefaults`.
  - **Error codes:** `ERROR_CODES.RFQ_ALREADY_SHARED`, `RFQ_SHARE_CUSTOMER_UNAVAILABLE` and `RFQ_NOT_SHARED`.
  - **Admin replies:** `sharedWithCustomer`, `sharedAt`, `sharedByAdminUserId` and `shareValidityDays`. Customer replies never carry them.
  - **Admin list:** the query field `sharing` and the row field `sharedWithCustomer`.
  - **History:** the event type `'shared'` and the change kind `validity_days`.
  - **Create lines:** `agreedUnitPrice` may now be absent or `null` on `adminCreateQuoteRequestLineSchema`.
  - **Required field:** `QuoteRequestRecord.sharedWithCustomer` is a new **required** field. An implementation of `quoteRequestReadPort` outside this repository must supply it.

  `@endora-commerce/mod-carts`: `POST /api/v1/cart/from-quote-request/:id` answers `404` for a quote that is not shared with its customer, before reading its lines.

  `@endora-commerce/mod-i18n`: the Admin UI strings for the share history entry, the _Validity after sharing_ change and the create screen (_Save without sharing_, _Open quote_) are added; the history entry `rfq.detail.history.entry.created` now reads _Request created_. `rfqCreate.field.expiresInDays` and `rfq.detail.validity.help.previewImmediate` are removed; a deployment that overrides either drops it.

  **Upgrade note** (for the release's page under `docs/docs/upgrading-an-instance/`): existing quotes are migrated as shared, so customers keep seeing them. An operator used to a quote reaching the customer when it is created now has to share it as well — tell your sales team. An integration that sent `expiresInDays: 0` to end a quote must call `POST /api/v1/admin/quote-requests/:id/cancel` instead.

- 653e1d6: **Quote request parties: the admin screens** (`specs/199-quote-request-parties/`, T044 – T048).

  The Admin UI of `@endora-commerce/mod-quote-requests` now shows and edits the quote's buyer, contact and payer:

  - **Create quote request**: the buyer is chosen first, by name or tax ID through the branch search (each branch named with its head office). The contact is then chosen from the buyer's accounts and its head office's, grouped. The payer is preset when the buyer has one preset; with several payer links nothing is preset and Save waits for a pick. A preset follows the sales channel chosen; a payer the operator picked stays while the channel still offers it, and the screen says when it does not. Only the buyer's own sales channels are offered. This replaces the customer picker.
  - **Quote detail**: a parties card shows buyer, payer (once, when it is the buyer) and contact, with their states in words (payer not set, payer fixed, deleted, head-office account, inactive, blocked, left). _Change customer_ changes what the quote's state allows, shows only the route's own refusals in the server's words, says before Save that a new contact on a shared quote is e-mailed the quote, and re-reads a quote changed meanwhile. A currency badge names the quote's currency.
  - **List**: _Payer_ and _Currency_ columns; _Buyer_ and _Contact_ column headers; filters by buyer, payer, contact and currency. Totals stay in their own currency. No raw ids are shown.
  - **History** names each party a change replaced and set; the PDF preview canvas prints the payer.
  - No party links to an Organization's card, so a representative may see a payer or head office they cannot open.

  The module's English and Polish bundles gain the `parties.*`, `list.column.*`, `list.filter.*` and `history.party*` keys these screens read. A deployment that overrides the module's admin strings should review them.

- bbcb794: **Quote request parties: a basket needs a branch user** (`specs/199-quote-request-parties/`, FR-009b fallback B).

  `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket` refuses `409 RFQ_PARTY_CHANGE_NOT_ALLOWED`, token `head_office_contact_basket`, when the quote's contact is not a member of the quote's branch: a head-office account, an account that has left the branch, or a deleted one. Nothing is prepared. An integration that calls this route for such a quote now gets the `409` and must change the contact first (`PATCH /api/v1/admin/quote-requests/:id/parties`). The new sentence (en, pl) tells the operator to change the contact to a branch account first, or to let the branch order itself.

- 2ee0a28: **Quote request parties: change the contact, branch or payer** (`specs/199-quote-request-parties/`, Phase 7).

  - `PATCH /api/v1/admin/quote-requests/:id/parties` runs `quote_request.change_parties`. A draft may change its contact and branch; a shared quote its contact; an empty payer is filled once in any status. An `Approved` quote whose contact is not a member of the branch (a head-office account, an account that left the branch, or a deleted one) may hand its contact over to an eligible branch member; nothing else changes after the customer's decision. Each write records `parties-changed` or `parties-filled`; a contact change on a shared quote tells the new contact "quote prepared".
  - The customer history shows a contact change without names, and never a payer fill or change.
  - A head-office contact holding roll-up opens, accepts and rejects a branch quote and is notified; converting it is refused with `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` (`head_office_contact`).

- cf63b2d: **Quote request parties: conversion on the quote's channel and the order currency guard** (`specs/199-quote-request-parties/`, T037 – T038, FR-024).

  `@endora-commerce/mod-quote-requests`: `POST /api/v1/quote-requests/:id/convert-to-order` seeds the buyer's basket of the quote's sales channel (a quote recorded on no channel keeps the request's channel). When that channel is not the request's, `checkoutUrl` is the absolute checkout on that channel's own `sales_channels.storefront_url`; `STOREFRONT_BASE_URL` is not used for it. A storefront that passes `checkoutUrl` to its own router must accept a full address. The URL must be an `https://` origin (`http://` outside production), with no user name, path, query or fragment; a channel with no such URL answers `409 RFQ_CHANNEL_MISMATCH` (`{ salesChannelId, salesChannelName }`, or token `unnamed` with `salesChannelName: null` for a channel with no name) and writes nothing. To keep cross-channel conversion working, set each channel's **Storefront URL**. On the request's own channel, `checkoutUrl` stays relative.

  `@endora-commerce/mod-orders`: `POST /api/v1/orders` for a basket made from a quote answers `409 ORDER_CURRENCY_MISMATCH` (`{ orderCurrency, lineCurrencies }`) when a line's currency differs from the order currency (the delivery method's), before totals and before stock is reserved. A basket counts as made from a quote when it is marked so or any of its lines names the quote it was agreed on. Other baskets are unchanged ([endora-commerce#2151](https://github.com/endora-commerce/endora-commerce/issues/2151)).

- b8c7ee2: **Quote request parties: stored payer and currency, set at create, checked at the share and the first response** (`specs/199-quote-request-parties/`).

  `@endora-commerce/contracts`: `QuoteRequestRecord` gains three fields: `payerOrganizationId` (`string | null`, `null` while the payer is still to be picked), `payerFixedAt` (`Date | null`, when the payer was fixed) and `currency` (the document currency).

  `@endora-commerce/mod-quote-requests`:

  - **Migration** `Migration20261202T082402QuoteRequestsQuoteRequestParties` adds `payer_organization_id`, `payer_fixed_at` and `currency` to `quote_requests`. `currency` is backfilled in one statement from the first line's currency (upper-cased), else the quote's channel's default, else the system-default channel's, else `PLN`. A shared quote an operator already answered gets `payer_fixed_at`. The history check accepts `parties-changed` and `parties-filled`.
  - **Organization merge:** the merge reference `QuoteRequest.payerOrganizationId` follows the merged Organization like the branch does. A quote whose branch and payer were both the merged Organization is named and counted once.
  - **Create:** every create path stores a payer.
    - The operator's create (`POST /api/v1/admin/quote-requests`) stores the named payer or the preset. A payer that is not a candidate is refused `422 RFQ_PAYER_NOT_CANDIDATE`. A branch with several payer links and no payer named is refused `422 RFQ_PAYER_REQUIRED`.
    - The contact may now be an account of the branch's head office, with or without roll-up. Any other account answers `404` "Customer does not belong to the organization or its head office".
    - `quoteRequestCommandPort.create` validates a named payer the same way. With several links and none named, it creates the draft with an empty payer.
    - The customer's submit, resubmit and both _Clone to quote_ routes store the preset, chosen anew on a resubmit, or no payer with several links.
  - **Share:** refused `422 RFQ_PAYER_REQUIRED` while the payer is empty, and `422 RFQ_PAYER_NOT_CANDIDATE` (token `stale`) when the payer is no longer a candidate. The contact is judged against the branch and its head office (`no_rollup`). A share fixes the payer.
  - **First response:** the operator's first `modify` or `approve` of a shared request whose payer is not fixed runs the same payer check and fixes the payer. Later responses do not check again.
  - **Currency:** line writes, the customer list and the admin list read the stored `currency`, not one derived from the lines or the channel. A line in another currency is an internal error.
  - **Messages:** the `RFQ_SHARE_CUSTOMER_UNAVAILABLE` sentences (en, pl) now name the contact and no longer say "cannot be shared", since a contact change raises the same code. `RFQ_PARTY_CHANGE_NOT_ALLOWED` token `status` speaks of the quote's parties.

### Patch Changes

- 7471f55: **Quote request parties: the sentences name the buyer** (`specs/199-quote-request-parties/`, checkpoint B item 20).

  The role a quote is for is called the buyer (pl: nabywca) in every sentence said for any buyer: the create form's contact, payer and loading notes, the _Change customer_ dialog's payer and contact notes, and the `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` and `409 RFQ_PAYER_NOT_CANDIDATE` messages (en, pl). The History entry of a parties change reads "Payer, buyer or contact changed" (`rfq.detail.history.entry.parties_changed` in `@endora-commerce/mod-i18n`). "Branch" (pl: oddział) stays only where the organization tree is meant: the hand-over of an accepted quote to a branch account, the branch group of contacts, the no-rollup hint and the branch search. A deployment that overrides these strings should review them.

- 72fae14: **Quote request parties: payer candidates and branch search** (`specs/199-quote-request-parties/`).

  `@endora-commerce/contracts`:

  - `OrganizationDetailsPort.listTree(rootId, { limit? })` answers the tree rooted at an Organization, pre-order, root included, deleted Organizations left out, each node with its company tax ID (`organizationTreeListNodeSchema`, type `OrganizationTreeListNode`). It is a new required method: a hand-written implementation of the port must add it.
  - `RelatedPayerLinkReadPort` (container name `relatedPayerLinkReadPort`) answers a buyer's payer links that are usable on a sales channel at an instant, with no person's permission asked.

  `@endora-commerce/mod-organizations` implements `listTree`. `@endora-commerce/mod-related-payers` registers `relatedPayerLinkReadPort`, judged by the same rule as order placement. A quote with no recorded channel is judged on the default channel.

  `@endora-commerce/mod-quote-requests` adds two admin routes, both gated on `rfqs:handle`:

  - `GET /api/v1/admin/quote-requests/party-candidates`: the payer candidates of a branch (linked payers, the root of its tree, the branch itself), the preset payer and the contacts of the branch and its root, with their eligibility.
  - `GET /api/v1/admin/quote-requests/branch-search`: Organizations found by name or tax ID, each tree expanded from its root and kept where the operator reaches.

  The module now declares `addresses` as a dependency and `related_payers` as `degrades-without`. Without `related_payers` a quote has no linked payers.

- d1db4dd: **Quote request parties: the create screen shows each channel's currency** (`specs/199-quote-request-parties/`, T044, FR-021).

  `@endora-commerce/mod-quote-requests`: the admin quote request create screen shows the currency beside each sales channel, from the option's `defaultCurrency` (issue #2001), and under the field the currency the quote will be priced in. Without `defaultCurrency` it shows the channel code alone, as before.

  `@endora-commerce/mod-i18n`: adds `rfqCreate.channelOption` and `rfqCreate.hint.salesChannelCurrency` (English and Polish).

- 9c0e686: **Quote request parties: the customer's quote detail names its sales channel** (`specs/199-quote-request-parties/`, FR-024).

  `@endora-commerce/contracts`: `quoteRequestSchema` gains an optional, nullable `salesChannelName`.

  `@endora-commerce/mod-quote-requests`: `GET /api/v1/quote-requests/:id` (customer) carries `salesChannelName`, the name of the sales channel the quote is ordered in, as `409 RFQ_CHANNEL_MISMATCH` gives it (`null` when no channel is recorded or the channel has no name). A storefront can name that sales channel when a conversion is refused without putting the name in a URL. The customer reply still carries no `salesChannelId`.

- 5b23acb: **Quote request parties: the contract vocabulary** (`specs/199-quote-request-parties/`). A quote request is gaining a stored payer, an explicit branch and contact, and a stored document currency. This release publishes the shapes; the routes and rules that use them follow.

  `@endora-commerce/contracts` (all additive; a reply written before it still parses):

  - **Admin create:** `adminCreateQuoteRequestSchema` takes an optional `payerOrganizationId`. `QuoteRequestCommandPort.create` documents the same field and its one difference from the route: with several payer links and none named, the port creates the draft with an empty payer instead of refusing.
  - **Change parties:** `adminChangeQuoteRequestPartiesSchema` (strict, at least one of `customerAccountId`, `organizationId`, `payerOrganizationId`) and the type `AdminChangeQuoteRequestParties`.
  - **Party candidates:** `adminQuoteRequestPartyCandidatesQuerySchema`, `adminQuoteRequestPartyCandidatesResponseSchema` and `quoteRequestContactEligibilitySchema`.
  - **Branch search:** `adminQuoteRequestBranchSearchQuerySchema` and `adminQuoteRequestBranchSearchResponseSchema`.
  - **Detail replies:** `quoteRequestSchema` gains optional `currency` and `parties` (`quoteRequestPartiesSchema`, with `quoteRequestPayerKindSchema`, `quoteRequestContactRoleSchema`, `quoteRequestContactStatusSchema` and `quoteRequestPayerChangeableSchema`).
  - **Admin list:** the query takes `payerOrganizationId`, `customerAccountId` and `currency`; the row gains `payerOrganizationId`, `payerName` and `contactDisplayName`.
  - **History:** the event types `'parties-changed'` and `'parties-filled'`, and the entry kinds `parties_changed` and `parties_filled`.
  - **Related payers:** the record type `LinkedPayer`.
  - **Error codes:** `ERROR_CODES.RFQ_PAYER_REQUIRED`, `RFQ_PAYER_NOT_CANDIDATE`, `RFQ_PARTY_CHANGE_NOT_ALLOWED`, `RFQ_CHANNEL_MISMATCH` and `ORDER_CURRENCY_MISMATCH`. `RFQ_SHARE_CUSTOMER_UNAVAILABLE` documents the new token `no_rollup`.

  `@endora-commerce/mod-quote-requests` and `@endora-commerce/mod-orders` declare the new codes with an English and a Polish sentence for each code and token. `@endora-commerce/mod-i18n` adds the Admin UI history labels for the two new entries.

- 7c8fec3: **Quote request parties: detail replies, the quote PDF and the History** (`specs/199-quote-request-parties/`, T034 – T036).

  `@endora-commerce/contracts` (additive):

  - `quoteRequestPartyPayerKindSchema` (`linked`, `root`, `self`, `stored`) types `quoteRequestPartiesSchema.payer.kind`. `stored` is a payer kept on the quote that is no longer a candidate of its branch (a fixed payer whose link was revoked, or an open one the operator has to re-pick).
  - `quoteRequestDocumentDataSchema` gains `payer` (`organizationName`, `taxId`, `address`, `sameAsBuyer`; `null` = nothing to print, the default).
  - `quoteRequestHistoryEntrySchema` gains optional `parties` (`quoteRequestHistoryPartyChangeSchema`: `party`, `before`, `after`, each `{ id, name }` or `null`).

  `@endora-commerce/mod-quote-requests`:

  - The admin and customer detail replies carry `currency` and `parties`: branch, contact (role and status; a deleted account stays named, `inactive`), payer (kind and address) and `payerFixedAt`. The admin reply also carries `payerChangeable`. A customer reads the payer only once it is fixed.
  - The quote PDF prints in the quote's stored currency and prints the payer first in the parties block (new `QuoteParties` fields `showPayer` and `payerHeading`), once when it is the branch, and not at all on a shared request whose payer is still open. An operator's draft preview prints it.
  - The admin History names, for each party change, the party it replaced and the one it set. A previous branch the operator does not reach is given by id with `name: null`; payers and the quote's current branch are always named.

- 114f490: **Quote request parties: the one-time payer fill and the documentation** (`specs/199-quote-request-parties/`, T041 – T042, FR-013).

  `@endora-commerce/mod-quote-requests`: the operator command `pnpm run cli quote_requests parties-fill [--apply]`. Without `--apply` it lists each quote with an empty payer and the payer it would get, and writes nothing. With `--apply` it sets the branch's preset through the new Command `quote_request.fill_parties` (system actor, one `parties-filled` History entry, no notification); a branch with several payer links stays empty. Each quote left empty is listed with its reason (several payer links, the branch no longer exists, a payer was set meanwhile). A quote that fails is listed with its id and error code, the others are still filled, and the command exits `1`. A second run changes nothing. The module page gains _Parties: branch, contact and payer_, and _What the PDF prints_ names the payer.

  `@endora-commerce/mod-related-payers`: the module page documents `relatedPayerLinkReadPort`.

- 653e1d6: **Quote request parties: `parties-fill` stops when a module it needs is off** (`specs/199-quote-request-parties/`, T041).

  `pnpm run cli quote_requests parties-fill [--apply]` no longer lists every quote as failed when a module it reads through is disabled: the `ModuleDisabledError` ends the command with that error, in a dry run and with `--apply`.

- c6b2b9c: **Quote request parties: review fixes** (`specs/199-quote-request-parties/`, fix round after Phase 7).

  - Every contact check (create, share, `change_parties`, preparing the customer's basket) reads the contact under the system scope through one rule, so a representative reaching only the branch is judged like any other operator. The basket is refused, writing nothing, for a contact who is not a member of the branch, whatever the reason.
  - The branch search lists the matched Organizations first, each with its root, then the rest of their trees; `limit` applies after that order. A soft-deleted root no longer makes a child the head office. At most 10 trees and 500 nodes are read per search.
  - The party candidates list every live branch account and only the eligible head-office accounts. With `quoteRequestId`, the quote's current contact is always listed while it is still a member, and named in the new `currentContact` field with its status (`AdminQuoteRequestPartyCandidatesResponse.currentContact`).
  - `QuoteRequestParties.contact.role` is `null` for a contact who left the branch and the head office.
  - A branch change is refused `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` while the quote's assignee does not reach the new branch.
  - A `change_parties` body that changes nothing writes no audit entry.
  - Converting or preparing the basket of a quote that is not approved answers `409 RFQ_NOT_QUOTED` first, before any contact refusal; the basket sentence (en, pl) is neutral.
  - A quote's amount (`quoteRequestReadPort.amountOf`, `amountsOf`, the quote desk list) carries the quote's stored currency.

- 6197d5e: **Quote request parties: the admin list filters by payer, contact and currency** (`specs/199-quote-request-parties/`, T033).

  `GET /api/v1/admin/quote-requests` applies `payerOrganizationId` (an empty payer never matches), `customerAccountId` and `currency`, and each row carries `payerOrganizationId`, `payerName` (`null` = payer not set) and `contactDisplayName`. The payer is named even when another sales representative governs it; the list's visibility is unchanged.

- ebd9a1c: **Quote request parties: fixes from the owner's manual test** (`specs/199-quote-request-parties/`).

  - The contact selects of _Create quote request_ and _Change quote parties_ name their groups "Branch accounts" and "Head-office accounts" ("Buyer accounts" when the buyer is itself a head office or a standalone company, new key `parties.contact.group.buyer`), stand at the full width of the create screen, and mark each head-office account as one in its own option, so a closed select still says which kind was chosen. The detail card's badge reads the same `contactRoleLabels` vocabulary (new key `parties.contact.role.branch`, "Buyer account").
  - The create screen's parties card is titled "Quote parties" (pl: "Strony oferty"), and _Change customer_ is now _Change quote parties_, its button, title, saved toast and re-read refusal alike (`parties.section`, `parties.change`, `parties.dialog.title`, `parties.dialog.saved`, `parties.dialog.closedAfterReread`). The create screen's two channel warnings say the buyer, from the module's new keys `parties.create.noChannelWarning` and `parties.create.channelsLoadError`; core's `rfqCreate.section.customer`, `rfqCreate.noChannelWarning` and `rfqCreate.channelsLoadError` had no other reader and are removed from `@endora-commerce/mod-i18n` (en, pl); a deployment that overrides them should move its override to the new keys.
  - _Change quote parties_ opens with focus on Cancel when the buyer search is its first field, and shows the current buyer, with its head office, in the buyer field instead of an empty, open search. A buyer the quote's payer does not pay for is said only as that refusal. A contact the dialog cannot keep is named in a neutral note that says why it cannot stay (new keys `parties.dialog.currentContactNeutral.*`, replacing the removed `parties.dialog.currentContact.*`); once the operator leaves the select blank, the error says only that a contact is required (`parties.contact.required`), with `aria-invalid`.
  - The empty buyer search says what to type: 2 characters of a name, or a full tax ID (`parties.branch.searchShort`).
  - The list's _Currency_ filter has the width of the other filters.
  - The confirmation of _Prepare the customer's basket_ is titled after its button (`rfq.detail.convert.title` in `@endora-commerce/mod-i18n`, en and pl).

  A deployment that overrides these strings should review them.

  **Breaking for translation overrides of `@endora-commerce/mod-i18n`, hence `minor`.** Three keys are removed (en, pl), so an instance override of one of them is no longer read. Move it to the `@endora-commerce/mod-quote-requests` key that replaces it:

  - `rfqCreate.section.customer` → `parties.section`
  - `rfqCreate.noChannelWarning` → `parties.create.noChannelWarning`
  - `rfqCreate.channelsLoadError` → `parties.create.channelsLoadError`

  `rfq.detail.convert.title` keeps its key; only its value changes, so an override of it keeps working. The upgrade note is `docs/docs/upgrading-an-instance/0.114.0.md` § _Quote request parties_.

- f922ce9: **Quote request parties: the PDF prints the buyer's billing address** (`specs/199-quote-request-parties/`, A-1).

  The quote PDF's buyer block prints the buyer's default billing address, as the quote card and the storefront show it, instead of its registered address. This holds whether or not the buyer is the payer; a payer that is the buyer still prints once, as the buyer. A buyer without a default billing address prints none.

- 653e1d6: **Quote request parties: the quote's sales channel is named in the reader's language** (`specs/199-quote-request-parties/`, FR-024).

  `GET /api/v1/quote-requests/:id` (`salesChannelName`) and `409 RFQ_CHANNEL_MISMATCH` (`details.salesChannelName`) name the quote's sales channel in the language the reply is answered in, else in the channel's default language. Before, they always used the default language.

  A failure to read the channel no longer fails the customer's quote detail: it is logged and `salesChannelName` is `null`.

  The `409 RFQ_CHANNEL_MISMATCH` messages (en, pl) say "sales channel" (pl: "kanał sprzedaży"), not "store", in the words the storefront uses: "This quote was prepared for the “{salesChannelName}” sales channel, which has no online store to order from.", or, with no name, "…for a sales channel that has no online store to order from."

- b0e02a5: The admin _Create quote request_ screen says its running total as money (issue #2001): two places
  in the admin language's conventions and the default currency of the chosen sales channel — the
  currency the server stamps on the request's lines — as the quote request detail does
  (`Total: 12,345.60 EUR`, `Razem: 12 345,60 EUR`). It was the bare decimal (`Razem: 11.49`). Until a
  channel is chosen the amount is shown alone, localised. A line group's section summary on the same
  screen now carries the currency too. No API, permission or translation key changes.
- 8bee8b6: The admin quote request _Modify_ tab's line grid fits its card (issue #2002). Its seven column
  tracks used to switch on at the viewport's `md` breakpoint, so on a medium window, or whenever the
  detail's sidebar zone was shown, the line value and the line actions rendered outside the card.
  The tracks are now keyed to the lines section's own width (a CSS container query): the full row
  where the section is at least 64rem wide, two columns of labelled cells from 30rem, one column
  below that, with a rule between lines where a line wraps. Nothing scrolls sideways, so the product
  picker's options are still not clipped. No API, permission or translation key changes.
- 2df2e42: The link in a customer quote request e-mail now points to the storefront page in the e-mail's
  language (issue #2003). The `quote.url` variable is built with `storefrontPagePathFor` from
  `@endora-commerce/contracts`, the same way the invoice, customer, MFA and newsletter e-mails build
  their links. It uses the request's sales channel and the language the e-mail is rendered in. On a
  Polish channel the link is now `<storefront>/pl/quote-requests/<id>`; before, it was
  `<storefront>/quote-requests/<id>` with no language prefix. A channel that does not prefix its
  default language still gets the unprefixed path. The customer notification centre entry and the
  push keep the unprefixed path, because the storefront adds the language prefix to those itself.
  No setting, permission, template or migration changes.
- b741697: An Organization merge now bumps the `version` of each quote request it moves from the merged-away
  Organization to the surviving one (issue #2111). Before, the move left `version` unchanged, so an
  operator who had opened a quote request before the merge could still save it with the old `If-Match`.
  Now that write is refused with `409 VERSION_CONFLICT`, the same as any other concurrent change, and the
  operator must reload first. The merge also sets the quote request's `updated_at`. Notification rows and
  the negotiation policy have no `version` column, so the merge moves them as before. The audit entry of
  `quote_request.merge_reassign` is unchanged. No setting, permission or migration changes.
- f90657c: **Quote request parties: follow-up fixes to the branch search, the payer preset and the create screen** (`specs/199-quote-request-parties/`, follow-up to #2291).

  - `GET /api/v1/admin/quote-requests/branch-search` no longer drops a direct match. An Organization matched by tax ID or name is listed from its own record, ahead of the 500-node cap, and the trees fill only what is left of the cap. Before, an exact branch tax ID in a head office with more than 500 branches could return nothing.
  - The same search resolves the operator's reach once per search, through the request's tenant scope (`orgScopeTest`), instead of one `canSeeOrganization` query per node: a sales representative's keystroke costs a constant number of reach queries, not up to 500. The reach rule is unchanged.
  - A quote request created on no sales channel, or on one that no longer exists, takes the system-default channel's currency, and `PLN` only when there is no system-default channel either. This is the fallback the parties migration backfills `quote_requests.currency` with; the create used to fall straight back to `PLN`.
  - The payer preset counts payers, not links: two links from a branch to the same payer preset that payer, where they used to preset nothing.
  - The quote detail no longer offers _Prepare the customer's basket_ when the quote's contact is not an account of its branch (a head-office contact, or one who left the tree); the backend refused that click with `409 RFQ_PARTY_CHANGE_NOT_ALLOWED` (`head_office_contact_basket`). The storefront already hid it.
  - After the create answers `RFQ_PAYER_NOT_CANDIDATE`, the create screen reads the payer candidates again, so the operator picks from the current list. A payer the new answer drops is reset, and the screen says so.

- Updated dependencies [b01d481]
- Updated dependencies [e4daf0c]
- Updated dependencies [3efb1be]
- Updated dependencies [5208d76]
- Updated dependencies [0caee01]
- Updated dependencies [a73c1bc]
- Updated dependencies [d8edeea]
- Updated dependencies [9ad3c39]
- Updated dependencies [9ad3c39]
- Updated dependencies [2ba9886]
- Updated dependencies [45e57a2]
- Updated dependencies [2ba9886]
- Updated dependencies [8fa4c6c]
- Updated dependencies [e78df9b]
- Updated dependencies [1ca6cce]
- Updated dependencies [dfe5374]
- Updated dependencies [3b3dd90]
- Updated dependencies [7f311d8]
- Updated dependencies [1283e79]
- Updated dependencies [1283e79]
- Updated dependencies [7f311d8]
- Updated dependencies [32c1fb4]
- Updated dependencies [32c1fb4]
- Updated dependencies [b616b85]
- Updated dependencies [67944e2]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [438e82a]
- Updated dependencies [034e150]
- Updated dependencies [034e150]
- Updated dependencies [3c513e2]
- Updated dependencies [3c513e2]
- Updated dependencies [62f4b98]
- Updated dependencies [2282300]
- Updated dependencies [2282300]
- Updated dependencies [24d46c6]
- Updated dependencies [ea46501]
- Updated dependencies [ad40d0c]
- Updated dependencies [ea46501]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [fe0c8a0]
- Updated dependencies [df70557]
- Updated dependencies [a983ff0]
- Updated dependencies [72fae14]
- Updated dependencies [9c0e686]
- Updated dependencies [5b23acb]
- Updated dependencies [b8c7ee2]
- Updated dependencies [7c8fec3]
- Updated dependencies [c6b2b9c]
- Updated dependencies [0e3f0cd]
- Updated dependencies [3194732]
- Updated dependencies [9bd0490]
- Updated dependencies [611092c]
- Updated dependencies [b0e02a5]
- Updated dependencies [575864d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [575864d]
- Updated dependencies [2dc4a1d]
- Updated dependencies [d12ef9a]
- Updated dependencies [f2715a9]
- Updated dependencies [57e97cc]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [c57bfcf]
- Updated dependencies [49e68e9]
- Updated dependencies [49e68e9]
- Updated dependencies [06fe853]
- Updated dependencies [74de9d9]
- Updated dependencies [9be0de8]
- Updated dependencies [f85c47b]
- Updated dependencies [f85c47b]
- Updated dependencies [438fdff]
- Updated dependencies [18549a1]
- Updated dependencies [08c7034]
- Updated dependencies [f61881c]
- Updated dependencies [de0e9c6]
- Updated dependencies [de0e9c6]
- Updated dependencies [38c65c7]
- Updated dependencies [abbb71e]
- Updated dependencies [a03438d]
- Updated dependencies [1333c0f]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [b225868]
- Updated dependencies [3180880]
- Updated dependencies [2c4a3ea]
- Updated dependencies [af68941]
- Updated dependencies [1762e6f]
- Updated dependencies [066ecba]
- Updated dependencies [378e716]
- Updated dependencies [9c76c7a]
- Updated dependencies [c5e298e]
- Updated dependencies [56c9c78]
- Updated dependencies [ffb5695]
- Updated dependencies [95150b2]
- Updated dependencies [faf8f38]
- Updated dependencies [fd8aede]
- Updated dependencies [5473501]
- Updated dependencies [8dbb5ac]
- Updated dependencies [e7df7d8]
- Updated dependencies [202a350]
- Updated dependencies [67727e7]
- Updated dependencies [67727e7]
- Updated dependencies [aa2ce81]
- Updated dependencies [aa2ce81]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/platform@0.114.0
  - @endora-commerce/admin-kit@0.114.0
  - @endora-commerce/page-builder-core@0.114.0
  - @endora-commerce/email-components@0.114.0

## 0.113.0

### Minor Changes

- 1837f4d: **`quoteRequestCommandPort` — server-side writes on a quote request** (issue #1824). Another module, an overlay or an integration worker creates, revises, assigns, approves and cancels a quote request, sets its custom-field values alone and e-mails its PDF through the published port, with the ambient actor (the system actor under `withSystemScope`) and an optional `source` code recorded in the audit entry. With `quote_requests` off, resolving the port answers `503 MODULE_DISABLED`; a consumer declares `quote_requests` in `dependencies` or as a `refuses-without` `nonBindingDependencies` edge.

  The operator's writes are now Commands run on the Command Bus (Principle XIII), and the admin routes and the port run the same ones: `quote_request.create_on_behalf`, `.modify`, `.approve`, `.cancel` and `.assign` (previously hand-audited inside their transaction), plus the new `quote_request.custom_fields.update` for the port's values-only write. The admin endpoints answer, audit, notify and emit exactly as before; command hooks now see these writes, though none is declared hookable yet. `quote_request.send_document` accepts a `source` and command-hook `extensions` too.

- ca23912: `QuoteRequestReadPort.findById`, `findByBusinessId` and `findByIds` accept a trailing `options?: EntityExtensionReadOptions` and return `WithEntityExtensions<QuoteRequestRecord>` (`specs/187-side-table-extensions/` B2). `include: ['extensions.<moduleId>']` attaches that module's side-table values for `quote_requests.QuoteRequest` to the quotes found under the caller's scope, through the platform's `entityExtensionReads`. Additive: without `include` every method answers exactly what it answered before.
- dae6119: **Breaking: MikroORM 7.** The platform and every module package now run on MikroORM 7.2.11
  (issue #1866). Their `@mikro-orm/core`, `@mikro-orm/postgresql` and `@mikro-orm/migrations` peers
  move from `^6` to `^7.2.11`, and every package that declares an entity gains a
  `@mikro-orm/decorators` `^7.2.11` peer: MikroORM 7 moved the entity decorators out of
  `@mikro-orm/core`, and the packages now import them from `@mikro-orm/decorators/legacy`. An instance
  raises its own `@mikro-orm/*` ranges to `^7.2.11` and adds `@mikro-orm/decorators` before upgrading;
  `docs/docs/upgrading-an-instance.md#mikro-orm-7` lists the API changes for an instance's own code.

  No migration comes with the switch, the migration history is read as before, and the platform's ORM
  configuration keeps MikroORM 6's `joined` loading, `forceUtcTimezone: false` and late `onCreate`
  hooks, so queries send the statements they sent on 6.

- 3a15aa6: The quote request PDF prints product names in the layout's language and can link them to the product page (issue #1904). The product name is now read from the catalogue when the PDF is produced — `catalogProductAvailabilityPort.effectiveTexts` at the quote's sales channel (the system default channel's for a quote without one) in the layout's language — as SKU and attributes already were; the name stored on the line is printed where the channel does not offer that language, the catalogue answers none, or the product was deleted. A new line field, **Product page URL** (`productUrl`), holds the product's page on the channel's storefront (`sales_channels.storefront_url`, else `STOREFRONT_BASE_URL`, plus `productPath` over the effective URL key from `catalogProductUrlKeyReadPort`), empty for a deleted product or one the channel does not carry; the product name field declares it as its link, so the Line items table's _Print as a link_ applies.
- 85bc834: **Route a buyer's quote request to a representative inside the submission** (issue #1906). The buyer's create-and-submit (`POST /api/v1/quote-requests` and every `RfqCustomerPort.createForCustomer` caller) and _Submit again_ (`POST /api/v1/quote-requests/:id/resubmit`) are now Commands, `quote_request.create` and `quote_request.resubmit`, run on the Command Bus (Principle XIII), and are declared hookable for both phases as `QUOTE_REQUEST_HOOKABLE_ACTIONS.create` and `.resubmit`. Their audit entries are the ones the hand audit recorded — same action, actor (impersonation included) and `{ status, itemCount, salesChannelId }` state — and the request, its lines, revision, history entries and notification records still commit together; `rfq.created.v1` is announced once on the create's commit, and a resubmit still announces nothing. Without a registered hook nothing changes.

  A `beforeCommit` hook sets the assignee with `data.assign(adminUserId)`: the module checks the administrator, runs its own `quote_request.assign` as a child Command — a second audit entry, `source` the hook's module id — and records the operators' notifications of the submission again, so they go to that assignee. The outbox row names the assignee at commit.

  **One assignee rule everywhere.** An administrator named as a quote request's assignee must be active, hold `rfqs:handle` and reach the request's Organization (their admin scope; for a sales representative the representative rule). `POST /api/v1/admin/quote-requests/:id/assign` and `quoteRequestCommandPort.assign` now refuse anyone else with `422 RFQ_ASSIGNEE_NOT_ELIGIBLE` before writing (previously any id was stored); clearing with `null` stays allowed. Inside a buyer's submission the refusal carries the token `submission`, worded for the buyer. Saving an offer, approving and cancelling still make the acting administrator the assignee, as before. The module now reads `organizations`' `adminTenantScopePort` for the assignee's reach. The buyer's other writes (`patch_draft`, `respond_to_revision`, `convert_to_order`) keep their hand audit and are not hookable.

- 533f9f8: Quote requests take part in an Organization merge (issue #1907): the duplicate's quote requests and
  their notification rows follow the organization that stays, and its negotiation policy fills the
  survivor's only when the survivor has none, through the audited, irreversible Command
  `quote_request.merge_reassign`.

### Patch Changes

- a0ffaf8: The module's manifest declares its two negotiation-policy side tables, `quote_request_org_policies` on `organizations.Organization` and `quote_request_account_policies` on `customer_accounts.CustomerAccount` (issue #1834, `specs/187-side-table-extensions/`), so the platform verifies their keys, cascades and tenancy at `migrate` and at boot. No schema or behaviour change.
- 9f8567e: Raw SQL no longer goes through `getKnex()` (issue #1864, preparing MikroORM 7). The modules'
  knex query builders and `getKnex().raw(…)` calls are now `em.execute(sql, params)` statements
  with `?` / `??` placeholders, which MikroORM 6 fills in client-side with escaping
  (`Platform.formatQuery`); a JavaScript array given to one `?` expands to a comma-separated list,
  so id sets use one placeholder per id or a PostgreSQL array literal. The two order-lock
  transactions (`invoices`' issuing lock and `returns`' settlement lock) use the connection API
  (`getConnection().transactional` with `execute(…, trx)`). Results are unchanged; reads that used
  to take a pooled connection of their own now run on the EntityManager's transaction context when
  one is open.

  `@endora-commerce/platform`: the foreign-schema guard now judges a package migration's
  `execute(sql, params)` as the ORM renders it (`Platform.formatQuery`), so a table named through
  a parameter is refused like a literal one.

- 9a4b898: `quoteRequestCommandPort.sendDocument` with an `input.templateId` that differs from the remembered
  template now refuses an unclaimed `extensions` key with `422 COMMAND_EXTENSION_UNCLAIMED` before
  the template is written (issue #1922). Before, it remembered and audited the new template first and
  then refused the send. The `quote_request.set_document_template` Command it runs first now receives
  the call's `source` and `extensions`, so both audit entries record `source`. The admin routes are
  unchanged: they give neither, so their entries stay as they were. The `sendDocument` JSDoc in
  `@endora-commerce/contracts` documents this, including that a template-changing call needs each
  key claimed on both actions should either become hookable.
- Updated dependencies [0fcda96]
- Updated dependencies [d6ef074]
- Updated dependencies [96cdc66]
- Updated dependencies [371fb4f]
- Updated dependencies [7db432c]
- Updated dependencies [1837f4d]
- Updated dependencies [5952a86]
- Updated dependencies [2bb1397]
- Updated dependencies [51bfa47]
- Updated dependencies [664454a]
- Updated dependencies [c829c9d]
- Updated dependencies [16901b6]
- Updated dependencies [16901b6]
- Updated dependencies [21c6326]
- Updated dependencies [d840c69]
- Updated dependencies [77387fc]
- Updated dependencies [ca23912]
- Updated dependencies [77387fc]
- Updated dependencies [76b51f4]
- Updated dependencies [76b51f4]
- Updated dependencies [ca23912]
- Updated dependencies [ca23912]
- Updated dependencies [21c6326]
- Updated dependencies [4a2d43b]
- Updated dependencies [ddc7558]
- Updated dependencies [8f34079]
- Updated dependencies [4ec838b]
- Updated dependencies [223cec6]
- Updated dependencies [9ba6c77]
- Updated dependencies [0de7d8b]
- Updated dependencies [9f8567e]
- Updated dependencies [dae6119]
- Updated dependencies [dae6119]
- Updated dependencies [8c4cf3b]
- Updated dependencies [abf09ea]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [d47ec87]
- Updated dependencies [130825d]
- Updated dependencies [a3e5547]
- Updated dependencies [3a15aa6]
- Updated dependencies [4ca3caf]
- Updated dependencies [4ca3caf]
- Updated dependencies [85bc834]
- Updated dependencies [bc3c341]
- Updated dependencies [3086641]
- Updated dependencies [533f9f8]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [3086641]
- Updated dependencies [b6bb058]
- Updated dependencies [9c4ffea]
- Updated dependencies [9a4b898]
- Updated dependencies [2206909]
- Updated dependencies [7150080]
- Updated dependencies [7150080]
- Updated dependencies [18c3122]
- Updated dependencies [a610930]
- Updated dependencies [beed028]
- Updated dependencies [5ab72ad]
- Updated dependencies [8b80bd6]
- Updated dependencies [8b80bd6]
- Updated dependencies [8c2920c]
- Updated dependencies [c03820a]
- Updated dependencies [c18ca59]
- Updated dependencies [ee5c111]
- Updated dependencies [dca8dc0]
- Updated dependencies [24ed8a1]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [a7ef81c]
- Updated dependencies [17a4fe7]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
- Updated dependencies [c57db86]
- Updated dependencies [6241fe0]
- Updated dependencies [b684fca]
- Updated dependencies [4aefc77]
- Updated dependencies [c197958]
- Updated dependencies [3b6b9cc]
- Updated dependencies [a99e377]
  - @endora-commerce/contracts@0.113.0
  - @endora-commerce/platform@0.113.0
  - @endora-commerce/admin-kit@0.113.0
  - @endora-commerce/page-builder-core@0.113.0
  - @endora-commerce/email-components@0.113.0

## 0.112.0

### Minor Changes

- 074f500: Admin zone contributions now choose a tab or a sidebar by naming the zone for that place (issues #1452 and #1526). Four zones are new: `organization.detail.sales` is the body of the organization's Sales tab, after the sales representatives, and carries `{ organizationId }` with no save session; `order.detail.sidebar`, `quote_request.detail.sidebar` and `opportunity.detail.sidebar` are sidebar cards, and each contribution is a section of the card. The order and quote request screens draw their sidebar only while something fills it. The organization's Sales tab is shown to someone who may assign sales representatives or who sees one of its panels. CRM opportunities and projects moved from the organization's Commerce tab to its Sales tab. The linked opportunity, the project and the tasks moved from the end of the order, quote request and opportunity screens into their sidebars. No zone was removed or renamed: contributions to the `.detail.after` zones keep working unchanged.
- bfab5bd: **Breaking:** `GET /api/v1/admin/quote-requests` now answers one page instead of every quote request. The server applies `assignmentScope`, `organizationId`, `status`, `q` (a fragment of the business id, the organization name or the customer's name, or a whole id), `sort` (`updatedAt:desc` by default, `updatedAt:asc`, `total:desc`, `total:asc`) and the page (`page`, default 1; `pageSize`, default 25, at most 200). The `pagination` block is now true for the response: it adds `page`, `pageSize` and `total`, and `limit` and `hasMore` describe the page returned (`nextCursor` stays `null`; ask for the next `page`). An invalid `pageSize`, `page`, `sort`, `assignmentScope` or `organizationId` is refused with 400.

  To migrate, a client that read the whole list from one call must page through it with `page` and `pageSize`, or read `pagination.total` when it only needs the count. The contracts publish the query and the envelope as `adminQuoteRequestListQuerySchema` and `adminQuoteRequestListResponseSchema`.

  `SalesRepAssignmentPort` gains `listOrganizationIdsWithAssignments()`; an implementation of the port outside this repository must add it. The admin Quote Requests list now asks the server for each page, filter and sort, and offers a lowest-total sort. The home page's pending-quotes tile and the project link picker read the paged list.

### Patch Changes

- c878440: Un-awaited Promises found by the typed lint rules now enabled for the whole repository (issue #1027) are awaited, handled or marked as deliberate fire-and-forget. No behaviour changes:

  - `resumeWorkersFor` no longer awaits BullMQ's synchronous `Worker.resume()`; the API interceptor pre-handler is typed as Fastify's async hook.
  - The breakpoint video hook ignores a refused autoplay through `Promise.resolve(video.play()).catch(...)`.
  - Admin screens wrap async form and button handlers in `void` (each handler catches its own errors), and the admin-search matchers of catalog, orders and quote requests are typed as returning `unknown`, because a Knex builder is thenable.

- e78d27d: Admin screens show translated labels (EN and PL) where they used to show raw codes:

  - Quote requests: the status badge in the list and the detail, the status filter and its chips. The status keys are now `rfq.status.<value>` in the `core` catalogue, which replace the unused `rfq.list.statusFilter.<value>` keys. `rfq.list.statusFilter.all` stays.
  - Cart detail: the actor, the action and both states in the history feed (`carts.audit.actor.*`, `carts.audit.actionLabel.*`).
  - Customer detail: the status of each order, quote request and cart in the history panels, and the address kind.
  - Availability notifications: the status badge. Asset detail: the kind of each record that references the asset.

  Technical values are gone from the order, quote request and cart screens. The order and quote request detail headers no longer repeat the UUID next to the copyable business ID. The order detail names the delivery and payment methods instead of showing their codes. When the Organization or customer details are missing, it says so instead of printing a UUID (`orderDetail.org.unavailable`, `orderDetail.customer.unavailable`). The carts list starts each row with the cart's owner, linked to the cart, instead of the first eight characters of its UUID. The cart detail header names the owner and the Organization, and an anonymous owner is now labelled "Guest" (`carts.owner.anonymous`). The `carts.column.id` key is removed.

- 988436f: Sales admin screens drop the page descriptions that repeated their title or addressed developers (issue #1436, UX audit 2026-11-17, DS-02). The Orders, Customers, Returns, Quote requests, Carts and Organizations lists, the order and quote-request create screens, Order statuses, Return statuses, Payment methods, Credit limits, the promotion editor, Promotion statistics, Order on behalf, New organization, Change tax ID and Convert to company no longer show a description. The payment and delivery method Integrations cards drop their one-line intro.

  Kept descriptions are now one line: Return delivery methods ("A return cost of 0 means the shop pays for the return."), Delivery methods ("Price changes don't affect orders already placed."), Promotion rules, Online customers and Customer groups ("A customer's own group overrides their organization's."). New organization says that members are invited from the organization's page beside its Save, as `create.hint.inviteMembers`.

  Translation keys removed from both `en` and `pl`: `core` `orders.page.description`, `orderCreate.description`, `orderStatusConfig.description`, `rfq.list.description`, `rfqCreate.description`, `organizations.page.description`, `returns.description`, `returns.statuses.description`, `legacyMethods.payment.description`, `legacyMethods.integrations.description`, `legacyMethods.integrations.shippingDescription`, `creditLimits.page.description`, `promotions.edit.description`, `promotionStats.description`, and the unused `rfq.detail.convert.description` and `rfq.detail.approveDescription`; customers `list.description`; carts `carts.page.description`; quick_order `onBehalf.page.description`; organizations `create.description`, `changeTaxId.page.description` and `convertToCompany.page.description`. A deployment that overrides one of these keys can drop the override.

- 932821f: Editor panels render as sections of the card they sit in, not as cards inside it (issue #1437, UX audit DS-03).

  New in `@endora-commerce/admin-kit/ui`: `EditorSection`, a heading (`h2` by default, `as` like `CardTitle`), an optional one-line `description`, an `action`, and a rule between consecutive sections. It has a `chrome` prop: `'section'` (the default) or `'card'` for a section that stands alone on a page. Also new: `EditorSectionChromeProvider`, `useEditorSectionChrome`, and the types `EditorSectionChrome`, `EditorSectionHeading`, `EditorSectionProps` and `EditorSectionChromeProviderProps`. `Section` now renders through `EditorSection` without the divider; it looks and reads as before.

  **Breaking visual change for modules (0.x, so released as a minor):**

  - `CustomFieldValuesPanel` no longer draws its own `Card`. It renders as a section of the host's card. A panel mounted on its own, between cards, must pass `chrome="card"` to keep its card: `<CustomFieldValuesPanel chrome="card" … />`. It also takes `titleAs` (`'h3'` inside a titled card).
  - `RecordHistory` and `CommentThread` list their entries as rows divided by a rule instead of a bordered box per entry. Both take `chrome="card"` to draw a titled card around themselves.
  - `<AdminZone>` takes `chrome`. A contribution built on `EditorSection` renders as a section by default, and as a card of its own under `<AdminZone … chrome="card" />`. Use that prop for a zone mounted at page level. A contribution that draws its own `Card` is unchanged.

  The CRM, Projects, Tasks, quote-request and quick-order panels contributed to the order, quote-request, opportunity, task, organization and customer screens are now built on `EditorSection`. Those screens mount their zones with `chrome="card"`, so the panels look as they did. The custom-field panels on the customer, organization, order-create, quote-request-create, opportunity-create, project-create and task screens keep their card. Project stages, template stages and project-create members are listed as divided rows.

- 28181ed: One card implementation with density tokens (issue #1438, UX audit DS-04; SHELL-18 #1502). This
  changes how every admin card looks, including the cards third-party modules render.

  - `theme.css` declares `--card-pad` (16px), `--card-pad-sm` (12px), `--card-gap` (16px),
    `--section-gap` (24px), `--fs-page-title` (20px), `--fs-section-title` (14px) and `--fs-hint`
    (12px). A client can redeclare them after the import like any other token.
  - `Card`, `CardHeader`, `CardContent` and `CardFooter` pad with `--card-pad` (16px) instead of
    `p-6` (24px). `CardContent` drops its top padding only when it follows a `CardHeader`, so a
    card without a header no longer needs `className="pt-6"`. Every part carries a `data-slot`.
  - `CardTitle` renders an `h2` by default and takes `as` (`h2`–`h6`, or `div` to stay out of the
    heading outline); its size is `--fs-section-title` (14px, was 16px). A `CardTitle` that wrapped
    its own `<h2>` now nests a heading in a heading: pass the `id` to `CardTitle` and drop the inner
    element. A test that found a card title with `getByText` still does; one that counted headings
    now counts the card titles too.
  - `<Card flush>` removes the content padding and clips the corners, for a table that runs to the
    card's edge. New types: `CardProps`, `CardTitleProps`, `CardTitleElement`.
  - `.b2b-card`, `.b2b-card--clickable` and `.b2b-card__head` / `__title` / `__sub` / `__body` /
    `__body--flush` / `__foot` are **deprecated** but still published; they read the same tokens.
    The only visible change there is the header's vertical padding, 14px to 12px. Use `Card`.

  Every module's card call sites drop the `pt-6` workaround and the redundant `text-base` on
  `CardTitle`, and the 14 titles that wrapped their own `<h2>` carry the `id` themselves.

- 61bdc2a: The order and quote-request detail screens draw their sections with the kit's `RecordTabs` instead of hand-written tab strips (issue #1445, UX audit DS-12). The strip is named ("Order sections", "Quote request sections"). Only the selected tab is in the tab order. ←/→ move between tabs and select them, Home/End jump to the first or last tab, and every tab is linked to its panel. The ids are `order-detail-tab-*` / `order-detail-tabpanel` and `rfq-detail-tab-*` / `rfq-detail-tabpanel`. The quote request's Modify draft still stays mounted across tab switches.

  `TabItem` gains `unsaved?: string`. It draws a dot after the label and adds the words to the tab's accessible name, so the colour is never the only signal. The Modify tab now uses it.

  The status-graph toolbar's Connect toggle and its layout buttons, and the order-create address source buttons (saved or new), now report their state with `aria-pressed`. The layout buttons are a group named "Layout". New copy: `core` `orderStatusConfig.graph.layout`, `orders` `detail.tabs.label`, `quote_requests` `detail.tabs.label`, in English and Polish.

- 58ae62f: The quote-request detail keeps the Modify (negotiation) draft across tab switches (issue #1469, UX audit SALES-03). The Modify card stays mounted while the other tabs are shown, its tab carries an "unsaved changes" mark, and while the draft differs from the stored request Approve, Prepare the customer's basket and the PDF export and send wait — they act on the stored revision — with a note that says so and leads back to the tab. A link away asks Save / Discard / Stay through the kit's unsaved-changes guard, and a reload after a save no longer blanks the screen. New `core` copy: `rfq.detail.modify.unsaved.body|blocked|open`, `rfq.detail.tabs.modifyUnsaved`, in English and Polish.
- e9af4f0: The bulk order-status dialog, the order-status delete confirmation, the quote-request cancel dialog, the organization moderation reason dialog and the credential configuration preview are the kit's `ModalDialog` / `ConfirmDialog` instead of hand-drawn overlays (issue #1474, SALES-09; #1444): each is named by its title, holds focus and returns it to the control that opened it, and closes on Escape. The bulk status dialog opens with no status chosen each time and announces a failure inside the dialog; the cancel dialog keeps a typed reason on a stray click on the scrim and shows a refused cancellation inside the dialog; the moderation reason field has a visible label, is marked required for a rejection, and a refusal is announced inside the dialog; the delete confirmation opens on _Cancel_; the credential preview's button reads _Close_.
- 89dc3b1: Screen readers now read the admin's visible labels, in the admin's language, instead of developer ids (issue #1475). Before, some controls had an `aria-label` that replaced their visible label, such as `customerNote`, `select-all` or `deliveryAddress-street`.

  - **New order** and **new quote request**: the customer, sales channel, payment and delivery method pickers, the customer note and the new-address fields are now named by their labels through `FormField`. Each address side is a group named "Delivery address" or "Billing address", and its saved-address picker carries the same name.
  - **Order detail**: the comment box has a visible label, "Add a comment".
  - **Orders** and **Returns** lists: the selection checkboxes read "Select all orders on this page" and "Select order ORD-…", with the returns equivalents.
  - **Order statuses**: the edit and delete icon buttons read "Edit status …" and "Delete status …". The actions column has a hidden heading, and the delete confirmation is named by its title.

  A new lint rule (`no-restricted-syntax` in the root `eslint.config.js`, admin sources only) rejects an `aria-label` or `ariaLabel` written as a camelCase or hyphenated id. The two sites left in the catalog attribute manager are tracked in #1590.

  Tests that found these controls by their developer ids now find them by their accessible name, or by `id` where two controls share a name.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
- 7329865: The order, invoice, quote request, organization and customer detail screens and the promotion editor no longer replace the whole page with "Loading…" when they re-read their record after an action (issue #1496, UX audit SALES-06). The first load shows a skeleton of the page; a status change, a payment change, a custom-field save, an approve or cancel, a regenerated PDF or a member change keeps the page, its open tab, the scroll position and the focus on screen and marks the content `aria-busy` while it re-reads. A first load that fails now shows its error and a Retry button instead of "not found", and the promotion editor no longer shows an empty form over a promotion it could not read. On the organization screen a member change refused as stale now keeps its explanation on screen after the re-read. New string: `orderDetail.errors.load` (en, pl).
- 447e829: The order and quote-request headers have one primary action (issue #1497, UX audit SALES-12).

  - `@endora-commerce/admin-kit/components`: `DetailHeaderActions` takes `moreBusy`, which disables the "More" trigger, marks it `aria-busy` and shows a spinner while an entry of the menu runs. An entry that opens a dialog (a `useConfirmDialog` question, a `ModalDialog`) now runs only after the menu has given focus back to its trigger, as `RowActionMenu` already did, so the dialog keeps focus and returns it to "More" when it closes. Before, focus went back to the trigger behind the dialog.
  - `@endora-commerce/mod-orders`: on the order detail, **Issue invoice** is the one filled button while the order has no invoice, and the header has no primary once it has one. **Reorder**, **Clone to quote**, the **Invoice PDF** download and a repeat **Issue invoice** are in the "More" menu. While one of these requests runs, every header action is disabled and the control that started it shows a spinner, so a double press no longer sends the request twice.
  - `@endora-commerce/mod-quote-requests`: on the quote-request detail, the next step of the status is the one filled button: **Approve** on a Pending request, **Prepare the customer's basket** on an Approved one, none otherwise. **Export PDF**, **Send PDF** and **Cancel RFQ** are in the "More" menu, with Cancel last, after a separator. **Approve** now asks for confirmation first, because it locks the agreed prices and notifies the customer.
  - `@endora-commerce/mod-i18n`: `core`'s `rfq.detail.approveConfirm.title` and `rfq.detail.approveConfirm.message`, in English and Polish.

- 0eae592: Sales screens draw no frame inside a card (UX audit SALES-13, #1498). On the order detail, the comments tab lists the comments as rows divided by a rule. The quote-request history tab does the same with its entries. Neither draws a bordered box per item any more. On order create, a new address's fields sit in the Parties card with no frame around them. The order's comment and note boxes use the kit `Textarea`.
- 2040ae9: Action results beside the control that caused them, and at most one banner above a detail screen (issue #1499, UX audit SALES-17; owner decision DEC-12 a).

  - `@endora-commerce/admin-kit/components`: `DetailHeaderActions` takes `status` — normally `useInlineStatus().props` — and mounts an always-present polite `InlineStatus` before the header's buttons, so the last header action's result is said there. Given `status`, the group renders even when the record has no action left. `@endora-commerce/admin-kit/ui`: `InlineStatus` gains a `warning` tone (icon and warning colour) for a result that went through only in part.
  - `@endora-commerce/mod-quote-requests`: the quote-request detail no longer stacks up to six banners. Approve, Cancel, the customer's basket, the PDF outcome and a copied number are said beside the header's buttons; a stored revision in the Modify save bar. The cancellation reason leads the header's meta line. Above the tabs there is at most one banner: an error, else the lapsed deadline with its remedy, else the unsaved draft — the last only away from the Modify tab, where the save bar already says "Unsaved changes".
  - `@endora-commerce/mod-orders`: Issue invoice (a warning when the e-mail was not sent), Reorder, Clone to quote and a copied order number are said beside the header's buttons. A status or payment-status change adds no banner: the control announces it and its badge shows it.
  - `@endora-commerce/mod-organizations`: "Saved" and the results of the header's dialogs are said beside the header's buttons, a member write right above the Members section.
  - `@endora-commerce/mod-i18n`: `core`'s `rfq.detail.validity.lapsed.remedyEditable` and `remedyLocked` shortened to one sentence; `orderDetail.messages.orderMoved` and `orderDetail.messages.paymentMoved` removed.

- fc7f669: The six sales lists now have one shape (issue #1500, UX audit SALES-24). Each is the kit `ListPage` with the kit `ListToolbar`, so the toolbar is a named `search` landmark in a plain row, not a card. Below it is one results card that holds the bulk bar, the table and the pager. The kit `EmptyState` tells "nothing here yet" apart from "nothing matches these filters", and the second one offers _Clear filters_.

  - **Orders**: _New order_ is in the header for an operator holding `orders:write`. The toolbar, bulk-bar and results cards are now one card. While rows are selected, the bulk _Change status_ button is outline, so _New order_ stays the one filled primary. Each row has a menu with _Change status…_ and _Print invoice_ for that one order, plus _Open organization_. The pager offers only the page sizes the endpoint serves.
  - **Quote requests**: the hand-built toolbar, filter toggle and chips are replaced by the kit toolbar, so the advanced filters sit behind _More filters (n)_. Each row's menu has _Open organization_.
  - **Returns**: the four configuration links (workflow, reasons, return methods, clauses) are one _Settings_ menu next to _Export CSV_. The search is no longer listed as a chip. _Clear all filters_ empties the search too. When a case has an order, its row menu has _Open order_.
  - **Customers**, **Organizations**, **Carts**: these use the kit toolbar and the kit empty state. Each filter is named by its label, and its first option says what it is ("All statuses"). Customers and Carts rows have _Open organization_.

  Removed unused translation keys: `orders.open`, `orders.loading`, `orders.empty`, `rfq.list.open`, `rfq.list.loading`, `rfq.list.filter.toggle`, `rfq.list.filter.clearAll`, `returns.loading`, `returns.empty`, `returns.action.open`, `returns.filter.clearAll`, `organizations.filter.all` (core); `list.search.chip` (returns); `list.clearFilters` and `list.filter.all` (customers); `list.clearFilters` (organizations); `carts.clearFilters` and `carts.filter.all` (carts). The admin-kit README documents how the two compose.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- 229856d: The Modify tab of the admin quote request is easier to scan (issue #1542). Its title, which repeated the tab name, is gone: the tab now holds two sections, _Terms_ (header note and validity) and _Lines_. The first line column reads "Product" and names each line's product picker, and the reference price and the typed price's difference from it share one cell ("120.00 PLN · −16.67 %"), so a line has seven columns instead of eight. The price-negotiation panels on the organization and customer screens have shorter descriptions and read-only hint.

  In the `core` bundle, `rfq.detail.modify.productId` is renamed `rfq.detail.modify.product`, `rfq.detail.modify.title` is removed, and `rfq.detail.modify.referenceDifference`, `rfq.detail.modify.section.terms` and `rfq.detail.modify.section.lines` are new. A deployment that overrides the old keys must rename or drop them.

- 306a659: The back link above an admin page title now names the screen it leads to, in the words that screen uses for its own title — _Organizations_, _Price books_, _CMS pages_ — instead of _Back to organizations_, _All warehouses_, _Back to list_ or a bare _Back_ (follow-up of issue #1549). A generic _Back_ remains only where a screen was opened from somewhere else and leads back there. The rule is described under `PageHeader` in the admin-kit README.

  The back-only translation keys these screens no longer read are removed: `categoryEditor.backToTree` and `postEditor.backToList` (blog), `bulkOperations.detail.back` and `categoryContent.action.back` (catalog), `common.back` (cms, megamenu), `detail.backToList` (comparisons), `entry.back` (forms), `priceBooks.common.backToList` (price lists), `detail.back` (returns), and `inventory.import.back`, `warehouses.editor.backToList`, `organizations.detail.back` and `rfqCreate.back` (core bundle). A deployment that overrides one of them overrides the destination screen's title key instead. `taxIdScope.back` (organizations) and `productContent.action.back` (catalog, now the fallback while the product name loads) keep their keys with new text; `runs.detail.feedFallback` (product feeds) is new.

- bfc21d3: Shorter admin copy on the order, quote-request, organization, promotion, invoice and return screens (UX audit text-to-cut pass, issue #1567):

  - Removed lines that repeated what the screen already shows: the description on the invoices list, the line under the customer's price-negotiation override, the line above the default payment / delivery / address fields, and the description of the organization's Roles section.
  - Shortened to one line: the read-only note on price negotiation, the warehouse-precedence hint, the order-confirmation e-mails hint, the parent-organization hint, the empty sales-reps note, the sales-channel hints on order and quote-request creation, the saved-rule copy hint on promotions, and the pending-effects notice on an order.
  - Shortened notices: the "carrier not contacted" shipment notice and the "different refund method" warning on a return.

  Removed translation keys (EN and PL): `invoices.description`, `defaultPreferences.description` (core bundle), `negotiation.customer.description` (quote requests), `roles.tab.description` (organizations). A theme or overlay that overrode them can drop the override.

- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 5fb3cd3: Six small Admin defects from the demo click-through are fixed (issue #1808).

  - The Inventory stock overview shows each product's name in the Product column, not its SKU.
  - Custom-field labels are shown in the admin's language. A host that does not set the language (order, customer and organization detail, among others) used to show a Polish operator the field's default label, which may be its code.
  - The "New channel" button no longer reads "+ + New channel". The blog category tree's "Add subcategory" button and the quote's "Add line" button show a plus icon instead of a typed "+".
  - On the opportunities list the two filters say what they filter: "Open and closed" (the outcome) and "All workflow statuses" (the stage in the workflow). The Number and Organization columns stay on one line; a long organization name is cut with an ellipsis.
  - The product editor's low-stock threshold placeholder reads "Inherited" and fits its input. The help text under it still explains the inheritance.
  - The newsletter subscriber search shows "Search by e-mail" in the box.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- 8cd03b3: A re-submitted quote request draws its number from the business-id generator like any other request. It used to keep the entity's `QR-<uuid>` placeholder, which then appeared in the admin notifications, the request lists, its PDF and its e-mails.

  **Behaviour change on upgrade.** A migration gives every request still named by a `QR-<uuid>` placeholder a number from the sequence, oldest first, wrapped in the configured prefix and suffix. Numbers that are not the placeholder are never touched. Texts already rendered from a placeholder — sent e-mails, downloaded PDFs, stored notification titles — keep it.

- Updated dependencies [c878440]
- Updated dependencies [c878440]
- Updated dependencies [65f9a7b]
- Updated dependencies [3fdbe86]
- Updated dependencies [bfc68c7]
- Updated dependencies [9eaa409]
- Updated dependencies [d908737]
- Updated dependencies [1042e2a]
- Updated dependencies [3872f3d]
- Updated dependencies [bbfcd80]
- Updated dependencies [41b598c]
- Updated dependencies [f5b8275]
- Updated dependencies [467b075]
- Updated dependencies [a56109e]
- Updated dependencies [84b89ed]
- Updated dependencies [b2cd2d3]
- Updated dependencies [e5b17ae]
- Updated dependencies [e78d27d]
- Updated dependencies [596ce81]
- Updated dependencies [b2b41eb]
- Updated dependencies [932821f]
- Updated dependencies [28181ed]
- Updated dependencies [c15eb60]
- Updated dependencies [33db45a]
- Updated dependencies [cec9beb]
- Updated dependencies [d4bda8d]
- Updated dependencies [8e7684c]
- Updated dependencies [87fb9c3]
- Updated dependencies [998ac87]
- Updated dependencies [d0a6c2c]
- Updated dependencies [35e0829]
- Updated dependencies [3f66b6f]
- Updated dependencies [61bdc2a]
- Updated dependencies [649d662]
- Updated dependencies [38adf84]
- Updated dependencies [7329865]
- Updated dependencies [84ed7b6]
- Updated dependencies [1064839]
- Updated dependencies [d2d9d79]
- Updated dependencies [f687479]
- Updated dependencies [074f500]
- Updated dependencies [7624db6]
- Updated dependencies [cec9beb]
- Updated dependencies [7be07f6]
- Updated dependencies [2614e4f]
- Updated dependencies [90320fd]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [3dab0be]
- Updated dependencies [e22b612]
- Updated dependencies [cb75825]
- Updated dependencies [a4455db]
- Updated dependencies [f3b2ec8]
- Updated dependencies [f093a02]
- Updated dependencies [d5a077f]
- Updated dependencies [86b9b39]
- Updated dependencies [42febee]
- Updated dependencies [447e829]
- Updated dependencies [2040ae9]
- Updated dependencies [fc7f669]
- Updated dependencies [40b76aa]
- Updated dependencies [eeed5c8]
- Updated dependencies [63a657b]
- Updated dependencies [0ecb287]
- Updated dependencies [9a27b93]
- Updated dependencies [2f0b69f]
- Updated dependencies [87b9b60]
- Updated dependencies [50d451b]
- Updated dependencies [98c0411]
- Updated dependencies [9f4eae3]
- Updated dependencies [a8261aa]
- Updated dependencies [f64646d]
- Updated dependencies [306a659]
- Updated dependencies [7ea72af]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [f6dda10]
- Updated dependencies [bfbcac2]
- Updated dependencies [ee6062c]
- Updated dependencies [820f089]
- Updated dependencies [f33ffed]
- Updated dependencies [4e668b5]
- Updated dependencies [843ed42]
- Updated dependencies [0d4c134]
- Updated dependencies [3f7b5ae]
- Updated dependencies [b98739c]
- Updated dependencies [6155f4b]
- Updated dependencies [bdcc9a4]
- Updated dependencies [7b8006e]
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
- Updated dependencies [ed3feda]
- Updated dependencies [99042ee]
- Updated dependencies [52d0617]
- Updated dependencies [f915a24]
- Updated dependencies [8688a1f]
- Updated dependencies [95e5082]
- Updated dependencies [31c0430]
- Updated dependencies [0686447]
- Updated dependencies [691414b]
- Updated dependencies [8a06dc5]
- Updated dependencies [e118ee4]
- Updated dependencies [5fb3cd3]
- Updated dependencies [9eee781]
- Updated dependencies [bd47236]
- Updated dependencies [bd47236]
- Updated dependencies [79d15cf]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [8b29aae]
- Updated dependencies [398e6d2]
- Updated dependencies [51c5072]
- Updated dependencies [0e81803]
- Updated dependencies [2e287a5]
- Updated dependencies [fbc6c7c]
- Updated dependencies [9d6f006]
- Updated dependencies [49328cf]
- Updated dependencies [b3d4843]
- Updated dependencies [f74fe34]
- Updated dependencies [19eb7c0]
- Updated dependencies [0fbf186]
- Updated dependencies [27b977d]
- Updated dependencies [5e2a12a]
- Updated dependencies [5518a09]
- Updated dependencies [5e380e3]
- Updated dependencies [bfab5bd]
- Updated dependencies [8a0ec92]
- Updated dependencies [81fcc3f]
- Updated dependencies [12c63fa]
- Updated dependencies [2d6d031]
- Updated dependencies [72637e0]
  - @endora-commerce/page-builder-core@0.112.0
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/email-components@0.112.0

## 0.111.0

### Minor Changes

- aa3e255: The `quote_request_operator_submitted` and `quote_request_operator_resubmitted` e-mails link into
  the admin panel (issue #1204, spec 179 OQ-1). With `ADMIN_BASE_URL` set, they send the new
  variable `quote.adminUrl`. That is `<ADMIN_BASE_URL>/quote-requests/<id>`, the address of the bell
  entry. The default templates, in English and Polish, show an **Open the quote request** /
  **Otwórz zapytanie ofertowe** button to it. With `ADMIN_BASE_URL` unset the variable is not sent
  and the button is left out. A relative or guessed link is never sent. A customised template that
  does not name `quote.adminUrl` renders as before. The manifest declares the variable for the
  template editor.
- f39d37f: The admin create on behalf accepts custom-field values (`specs/175-buyer-input-custom-fields/`).

  - `POST /api/v1/admin/quote-requests` validates `customFieldValues` with the administrator's rules before the request is numbered or anything is written, and stores them on the new quote request; a refusal answers the existing `422 CUSTOM_FIELD_VALUE_INVALID` (`details` entries `{ path, issue }`) and creates nothing, and the `quote_request.create_on_behalf` audit after-state names the stored keys, sorted, as `changedCustomFields` — never their values. The create on behalf now enforces `required` quote-request definitions, **also when the request sends no values**. A buyer's own submission is unchanged. With the module switched off the route answers as absent, as before.
  - The create-quote-request screen embeds the custom-field panel (shown with `custom_fields:read`), sends its bag as `customFieldValues` and shows a refusal at the field it names (read through `@endora-commerce/admin-kit`'s `customFieldErrorsOf`).
  - The manifest exports `customFieldWrites`: the create on behalf and the update `PATCH /api/v1/admin/quote-requests/:id`.

- 1ea60b3: Quote request changes now reach the buyer's storefront notification centre (issue #238,
  `specs/179-rfq-and-customer-notifications/` WP-08). A new delivery channel, `customer_in_app`,
  writes one entry per recipient into the `customer_notifications` module through its published
  `customerNotificationRecordPort`.

  - **Who gets an entry.** The requester and every member of the request's Organization who may
    open it, at every change except completion. The buyer whose own action caused the change
    (submitting, re-submitting, accepting or rejecting an offer) gets the e-mail but no entry.
  - **What it says.** One sentence that names the request by number only, with a link to the
    request's storefront page (`/quote-requests/<id>`). The sentence is stored in English and as
    the key `customerNotifications.<change>.title` of this module's bundle (new keys, en and pl),
    and the centre translates it into the language the buyer reads in.
  - **Where it shows.** On the request's own sales channel only, or on every channel when the
    request has none. The entry belongs to the request's Organization.
  - **Delivery.** The worker writes the entry in the delivery record's own transaction, so it is
    recorded exactly once. The 24-hour freshness window and the retry ladder are the same as for
    the other channels. A recipient who has been deleted, blocked or anonymised, has left the
    Organization or may no longer open the request is skipped (`skipped_no_recipient`).
  - **Module off.** A new `degrades-without` edge on `customer_notifications`. While the centre is
    switched off, quote requests keep working and the record closes as `skipped_module_off`. No
    entry is written then or later, after the centre is switched back on.

- eedda68: Quote request changes now push to the buyer's devices (issue #238, `specs/179-rfq-and-customer-notifications/` WP-10). A new delivery channel, `customer_push`, goes through `pwa`'s published `customerPushPort`. It is the last channel of the notification matrix to get a delivery, so every channel is now recorded.

  - **Who gets a push.** The requester and every member of the request's Organization who may open it, at every change except completion. These are the same people the customer e-mail and the notification centre reach. The buyer whose own action caused the change (submitting, re-submitting, accepting or rejecting an offer) gets the e-mail but no push.
  - **What it says.** The title is the new bundle key `customerPush.title` ("Quote request update", en and pl). The body is the notification centre's sentence, `customerNotifications.<change>.title`, which names the request by number only. Both are rendered in the request's sales channel default language, or the system default channel's for a request raised with none (Polish or English; English for any other language). The push opens `/quote-requests/<id>`.
  - **Delivery.** The worker re-checks the recipient as it does for the centre. It then hands `pwa` the push with the delivery record's id as the idempotency key, so a retry after a crash writes no second push. `pwa`'s answer closes the record: `sent`; `skipped_preference` (quote updates turned off); `skipped_no_subscription` (no device on the channel); `skipped_no_recipient` (account gone); `skipped_deactivated` (push or quote pushes switched off for the channel). The 24-hour freshness window and the retry ladder are the same as for the other channels. The History shows each push's outcome.
  - **Module off.** A new `degrades-without` edge on `pwa`. While `pwa` is switched off, quote requests keep working and the record closes as `skipped_module_off`. No push is sent then or later, after `pwa` is back.

- ac56d6d: The admin _History_ of a quote request lists the notifications each entry sent (issue #238,
  `specs/179-rfq-and-customer-notifications/` WP-06).

  - **API.** `GET /api/v1/admin/quote-requests/:id/history` now returns a `deliveries` array on
    every entry that has notification records. It still requires `rfqs:handle`. Each delivery has
    the recipient (kind, id, and a display name read when the History is loaded, or `''` once the
    person is gone), the channel, the status, the number of attempts, the last error and when it
    closed. An entry with no records has no `deliveries` key. The buyer's
    `GET /api/v1/quote-requests/:id` never returns any of this.
  - **Admin screen.** Under such an entry, the History tab shows who was told, through which
    channel, and the outcome: sent, pending, failed, or skipped with the reason. A failed delivery
    shows its last error behind _Show error_.
  - **Labels.** `rfq.detail.history.delivery.*` keys are added to the `core` bundle in English and
    Polish.

  Until the delivery worker ships in a later release, every new record shows as _Pending_.

- 2b90026: Quote request notifications are delivered (issue #238,
  `specs/179-rfq-and-customer-notifications/` WP-05). Until now the records were written and
  nothing read them. A new worker delivers them through the admin bell and e-mail, and every
  outcome is stored on the record and shown on the request's _History_.

  - **Worker.** It runs on the BullMQ queue `quote_requests.notifications.deliver`, on a schedule
    every minute and whenever a transition kicks it after committing. Each tick delivers up to 200
    due records. Each record is delivered in its own transaction, locked
    `for update skip locked`, so several worker processes can share the table. A tick with nothing
    due opens no system scope. The consumer is registered through `ctx.worker`, so while
    `quote_requests` is off nothing is delivered and the records stay `pending`.
  - **Outcomes.** A record whose change is more than 24 hours old closes as `skipped_stale` and
    nothing is sent. A record whose channel's module is off closes as `skipped_module_off`. A
    recipient who no longer qualifies closes as `skipped_no_recipient`: an inactive administrator
    or one without `rfqs:handle`, or a deleted, blocked or anonymised account, one that left the
    Organization, or one that may no longer open the request. A failed attempt is retried after
    1 minute, 5 minutes, 30 minutes and 2 hours. The fifth failure closes the record as `failed`
    with its last error.
  - **Admin bell.** Operators get a bell entry when a buyer submits or re-submits a request,
    accepts or rejects an offer, and when a request expires. The entry names the request by number
    only and links to its admin screen. It is written in the record's transaction, so it is
    recorded exactly once. The entry's title uses the new keys `notifications.<change>.title` (en,
    pl) of this module's bundle. A new `degrades-without` edge on `admin_notifications`: with the
    bell off, quote requests keep working and nobody gets a bell entry.
  - **E-mail.** Eleven new operator-editable e-mails, in English and Polish, in the
    _Quote requests_ group. The buyer side gets one at every change except completion:
    `quote_request_customer_submitted`, `_resubmitted`, `_offer_accepted`, `_offer_rejected`,
    `_expired`, `_prepared`, `_revised`, `_approved` and `_canceled`. These are written in the
    default language of the request's sales channel and link to the request on that channel's
    storefront address (`sales_channels.storefront_url`). Without a storefront address there is no
    link. The approval e-mail carries no PDF. Operators get `quote_request_operator_submitted` and
    `quote_request_operator_resubmitted`, in their preferred admin language, with no link for now.
    Each message uses the record's id as its message id, so a retry after a crash is refused by the
    transport as a duplicate. An e-mail switched off on the templates screen closes its records as
    `skipped_deactivated`. A platform with no mail server closes them as `skipped_no_transport` or
    `skipped_logged`.

  **Behaviour change on upgrade.** All eleven e-mails are switched on by default. From this release
  on, buyers and the operators who handle their requests are e-mailed about quote request changes.
  Switch off any e-mail you do not want on the e-mail templates screen before upgrading. The
  customer notification centre and push notifications follow in later releases.

- e0bc2b6: Quote request notification records name new recipients (issue #238,
  `specs/179-rfq-and-customer-notifications/` WP-03). The records are still not delivered; the
  delivery worker comes with a later release.

  - **Buyer side.** The account that raised the request, and every member of its Organization who
    may open the request on the storefront. Today that is a member holding the Organization's
    _Administrator_ role. A member who holds only _Member_ rights and did not raise the request is
    not recorded. Deleted, blocked and anonymised accounts are skipped. A requester who is also an
    _Administrator_ is recorded once per channel. In a personal Organization only the requester is
    recorded.
  - **Operator side.** The administrator the request is assigned to, plus the representatives
    assigned to the Organization. Each one is kept only while active and holding `rfqs:handle`. The
    full-access role counts. When nobody remains, every active administrator holding `rfqs:handle`
    is recorded. Before this change every administrator was recorded, whatever their permissions.
  - The storefront check that lets a member see every quote request of their Organization uses the
    same rule. It reads the Organization's _Administrator_ role through `organizationRoleReadPort`
    and no longer asks `organizationPermissionPort.isAdministrator`. Who sees what is unchanged.

  The module now resolves `organizationRoleReadPort` (`organizations`) and `permissionService`
  (`admin_roles`). Both owners are already among its dependencies.

- 8bab40b: Quote request notification records are redesigned (issue #238,
  `specs/179-rfq-and-customer-notifications/` WP-02). The migration
  `Migration20261113T081826QuoteRequestsNotificationsRedesign` drops the table
  `quote_request_notification_events` and creates `quote_request_notifications`, which holds one
  delivery record per history entry, recipient and channel. **The rows of the old table are
  discarded.** Nothing ever delivered them, and none of them would still be sent under the 24-hour
  limit. Its `down()` re-creates the old table, empty.

  The entity `QuoteRequestNotificationEvent` is replaced by `QuoteRequestNotification`. Its channel
  and status vocabularies are new: five channels (`customer_email`, `customer_in_app`,
  `customer_push`, `admin_in_app`, `admin_email`) and a `pending` status with one closing status per
  outcome.
  `RfqNotificationService.enqueue(input, within?)` is replaced by `record(within, { change,
sourceEvent, rfq, actor })`. It writes one record for each cell of the notification matrix and
  writes only into the caller's EntityManager.

  The channels each change records follow the notification matrix: the buyer's e-mail for every
  change except completion, and the admin bell and admin e-mail where the matrix names the operator
  side. A buyer now also gets a confirmation e-mail record for their own submission, re-submission,
  acceptance or rejection. A request an operator prepares is announced from its `created` history
  entry, no longer from the automatic note. A completed request records nothing. The recipients are
  the same people as before. Nothing delivers the records yet; the delivery worker comes with a
  later release.

- 4e2ed36: Quote request notification records now commit in the same transaction as the change they announce
  (issue #238, `specs/179-rfq-and-customer-notifications/` WP-04). If a transition fails, nothing it
  wrote is kept: not the status change, not its history entries, not its revision and not its
  records. If it commits, all of them are there. Before this change the status was committed first,
  and the history entry and the records were written after it on connections of their own. A failure
  in between left a changed request with no history entry or no records.

  - Submitting, re-submitting and creating a request on a buyer's behalf write the request, its
    lines, revision 1, its history entries and its records in one transaction.
  - Accepting or rejecting an offer, and an operator's approval, cancellation or revision, write
    their history entries, their revision (for a revision) and their records while holding the
    request's row lock. The approval's optional note is written there too, so a failed approval
    leaves no note.
  - An order completing its quote request writes the status and the `completed` history entry in one
    transaction. Completion still records no notification.

  After each such commit the module adds one job to the BullMQ queue
  `quote_requests.notifications.deliver` (fixed job id `quote_requests.notifications.kick`). The job
  wakes the delivery worker of a later release. It is added without waiting, and a failure to add it
  is logged at `warn` and never fails the transition. Without a module queue connection nothing is
  added. Until the delivery worker ships, at most one such job waits in Redis.

  `RfqRevisionService.record(input, within?)` accepts the caller's EntityManager. A
  `transition-lock.ts` helper, `inTransaction(em, change)`, runs a write with no row to lock in one
  transaction on `em`.

- 577e94c: On the customer detail screen, the price-negotiation panel is part of the page's one Save (issue #407, `specs/180-one-save-zone-editors/` FR-060), as it already is on the organization detail screen. Choosing "As organization", "Allowed" or "Not allowed" no longer writes at once. It stages the part "Price negotiation", and the page's Save writes it through the same `PUT /api/v1/admin/customers/:id/quote-price-negotiation`. While a change is staged, the "Effective: …" line is hidden, because it describes the stored option; the Save's answer brings it back. A holder of `customers:read` without `customers:manage` still sees the value and stages nothing. Neither panel writes on change any more, so the panel's own "Saved." status and its string `negotiation.saved` (English and Polish) are removed.
- 75027ef: On the organization detail screen, the price-negotiation panel is part of the page's one Save (issue #407, `specs/180-one-save-zone-editors/` WP-7). Ticking "Members may propose prices" no longer writes at once. It stages the part "Price negotiation" (`negotiation.partLabel`, English and Polish), and the page's Save writes it through the same `PUT /api/v1/admin/organizations/:id/quote-price-negotiation`. A holder of `customers:read` without `customers:manage` still sees the value and stages nothing.
- 65f7abc: Issue #455 — a Project's _Linked records_ tab and its link picker name each record's status the way the record's own module names it, in the reader's language, instead of showing the stored code (`new`, `proposal`, `Pending`).

  - **`@endora-commerce/contracts`** adds `statusName(code, language)` to `OpportunityReadPort` and `statusName(status, language)` to `QuoteRequestReadPort`, each answering a `Promise<string>`, and the optional `statusName` to `ProjectLinkSchema` beside `status`. A test double that implements either port in full needs the new method.
  - **`@endora-commerce/mod-crm`** implements `OpportunityReadPort.statusName` by its own rule: the configured name in that language, else the status's default name, else the code.
  - **`@endora-commerce/mod-quote-requests`** implements `QuoteRequestReadPort.statusName` in the wording its global-search results already use (a code outside the six statuses answers as it is), and each row of `GET /api/v1/admin/quote-requests` now also carries `statusName` in the response language.
  - **`@endora-commerce/mod-projects`** serves `statusName` on `GET` and `POST /api/v1/admin/projects/:id/links` (an Order's name from `orderReadPort.findStatusDefinition`), and the admin tab and picker show it.

  **On upgrade.** Nothing to migrate; `status` keeps answering the code.

- a998fee: Issue #457 — a Project with many linked Quote Requests and Opportunities no longer reads them one at a time.

  - **`@endora-commerce/contracts`** adds two batched reads to `QuoteRequestReadPort`: `findByIds(ids)`, which answers what `findById` answers for each id in one read (a missing, out-of-scope or malformed id is absent), and `amountsOf(quoteRequestIds)`, a `Map` keyed by quote id holding what `amountOf` answers for each (a quote `amountOf` answers `null` for has no entry). Every implementation of the port must provide both; consumers are unaffected.
  - **`@endora-commerce/mod-quote-requests`** implements both under the caller's tenant scope: `findByIds` in one statement, `amountsOf` in two (the quotes, then their lines), whatever the number of ids.
  - **`@endora-commerce/mod-projects`** reads a Project's linked Quote Requests through `findByIds` and `amountsOf`, and its linked Opportunities through `OpportunityReadPort.findByIds`, one batch per kind. `GET /api/v1/admin/projects/:id/links` now costs the same number of statements for one linked record of each kind as for many; what it shows is unchanged.

- 7124778: Issue #470 (D-288): a quote request's audit entries carry names and structure, never its values. The platform audit log is one table read under `audit_log:read` without organization reach, so a tenant's quote data no longer reaches it.

  - `quote_request.cancel` records `hasReason` instead of the free-text `reason`.
  - `quote_request.modify` and `quote_request.create_on_behalf` record `groups` as one `{ lineCount }` per group, without the group's `name`.
  - `quote_request.send_document` records `recipientCount` and `failedRecipientCount` instead of the `recipients` / `failedRecipients` addresses.
  - `quote_request.prepare_customer_basket` no longer records `customerAccountId` (the request's tenant anchor). It keeps `cartId` and `itemCount`.
  - `quote_request.custom_fields.carry` records the carried keys as `changedCustomFields` instead of the custom field values before and after.
  - `QUOTE_REQUEST_AUDIT_KEYS` lists the keys a quote request audit state may hold, and a sentinel test holds the recorded states to it.
  - No new value store: the values already live in the module's own revisions, history events and request row, which the request's **History** reads under its own visibility. Nothing read them back from the audit log. Audit entries written before the upgrade are not rewritten.

  **Behaviour change on upgrade.** On the platform **Audit log** screen and in `audit_logs read`, new quote request entries show names and counts instead of values. The **History** tab is unchanged. See _Quote request values leave the platform audit log_ in the upgrade guide.

- d4475e8: Only a sales representative is reach-scoped on the admin quote-request surfaces (issue #957, product-owner ruling 2026-11-08). The list, global search, the detail and history, every action, the create on a customer's behalf and the quote PDF used to narrow every role except `platform_admin` by the sales-representative assignment rule; a custom admin role holding `rfqs:handle` is now platform-wide there, as on every other surface. A sales representative's reach is unchanged.

  `RfqAdminService.searchForAdmin(query)` no longer takes an `AdminContext`: the request's tenant scope is the whole of its visibility.

  **Behaviour change on upgrade.** An administrator with a custom role holding `rfqs:handle` sees and handles the quote requests of every Organization, not only those assigned to them or to nobody.

- 42a9a4b: One sales-representative reach rule on every admin surface (issue #305, owner ruling 2026-11-07). A sales representative reaches every Organization not governed by another representative — the ones assigned to them (with `organizations:rollup`, their subtrees, the nearest assignment winning) and every Organization nobody is assigned to. `adminTenantScopePort` answers that reach as its complement, computed in one statement per request (`SalesRepAssignmentService.reachOf`), so the tenant-scoped reads and writes of every module, the Organizations list and its pickers, admin search and the Organization screens answer by the same rule. Every module that read the reach as a list of assigned ids now reads it through the platform's helpers.

  `mod-orders`: `resolveAdminOrdersScope` answers `{ allowAll: boolean }` (was `{ allowAll: false, allowedOrganizationIds }`); the list's reach is the ambient tenant context's. `mod-customers`: `ResolveModerationActor` answers `{ adminUserId, isPlatformAdmin }` (was with `allowedOrganizationIds`).

  **Behaviour change on upgrade.** Every sales representative gains the tenant data of every unassigned Organization — members, customers, orders, invoices, carts, returns, quote requests and customer-level settings — and, since no representative can be assigned to a personal Organization, of every B2C customer (confirmed by the owner on 2026-11-08). The Organizations list, its pickers and admin search stop showing Organizations assigned to other representatives. A sales representative with no assignment used to be treated as a platform administrator by the quick-order default-preference routes; they now manage only the Organizations they reach, and a write naming an Organization that does not exist answers `404 NOT_FOUND`. The read-only query in _Upgrading an instance_ ("One sales-representative reach rule on every surface") counts, per representative, what they gain and what leaves their lists.

- 8ae3f58: **Behaviour change: a line quantity has an upper bound, refused with a new error code, `LINE_QUANTITY_EXCEEDED`; and the quote request and return line arrays have a line-count bound** (issue #351). A quantity past the integer column it is stored in used to pass validation and answer `500`; it is now refused, in the reader's language.

  New in `@endora-commerce/contracts`: `LINE_QUANTITY_MAX` (`1 000 000`, the same value as `ORDER_MINIMUM_MAX`, so the largest minimum stays orderable), `lineQuantitySchema` (a whole number in 1…`LINE_QUANTITY_MAX`), `boundedLineQuantity(schema)`, `isLineQuantityExceededIssue(issue)`, `LINE_QUANTITY_EXCEEDED` (also in `ERROR_CODES`) and `REQUEST_LINE_ITEMS_MAX` (`200`). `ADMIN_ORDER_MAX_ITEMS` and `QUICK_ORDER_BUILD_MAX_ITEMS` are now that constant under their own names; their value does not change.

  **The new code.** Every request schema carrying a line quantity uses `lineQuantitySchema`: `addCartItemRequestSchema`, `updateCartItemRequestStrictSchema`, `createQuoteRequestSchema` / `patchQuoteRequestSchema` lines, `adminCreateQuoteRequestSchema` / `adminPatchQuoteRequestSchema` lines, `adminCreateOrderRequestSchema` / `adminOrderPreviewRequestSchema` items, `apiPlaceOrderRequestSchema` lines, `quickOrderBuildRequestSchema` items, `quickOrderOneClickRequestSchema`, `addShoppingListItemRequestSchema`, `updateShoppingListItemRequestSchema`, `createReturnCaseRequestSchema` lines, `catalogBulkPriceRequestSchema` lines, `cartSnapshotSchema` lines, and the packaging unit's `baseQuantity` in `createPackagingUnitRequestSchema` / `updatePackagingUnitRequestSchema`. A quantity past the bound is a Zod issue tagged `LINE_QUANTITY_EXCEEDED`. The error envelope in `@endora-commerce/platform` answers a request whose only failures are that issue with `400 LINE_QUANTITY_EXCEEDED` and a translated sentence (`@endora-commerce/mod-i18n` ships it in English and Polish), with `details` naming the field. A request that fails anything else as well stays `400 VALIDATION_FAILED`, with the issue among its details. `POST /api/v1/external/orders` and `POST /api/v1/external/catalog/prices` parse their bodies themselves and keep answering `422 VALIDATION_FAILED`; the detail's `issue` there is `LINE_QUANTITY_EXCEEDED`.

  `@endora-commerce/mod-carts`: two cases are refused with `422 LINE_QUANTITY_EXCEEDED`, `details: { quantity, maximum }`, and write nothing: an add onto an existing basket line whose sum would pass the bound, and a packaging-unit add whose pieces (`baseQuantity × units`) would pass it. This covers the single and batch add, reorder and shopping list to cart. Signing in sums the anonymous basket into the customer's and keeps a summed line at the bound instead of failing the sign-in. `updateCartItemRequestSchema` (the line edit) now accepts any quantity from `0` (remove) to the bound; it stopped at `999`.

  **Line counts.** The line arrays of `adminCreateQuoteRequestSchema`, `adminPatchQuoteRequestSchema` and `createReturnCaseRequestSchema` are bounded at `REQUEST_LINE_ITEMS_MAX`, as the customer's quote request create and edit already were: one line more is `400 VALIDATION_FAILED`. The value is shared but the refusal is not. The order intakes (admin create and preview, `POST /api/v1/external/orders`) and the quick-order build keep refusing more than 200 items with `422 VALIDATION_FAILED`, `details: { code: 'too_many_items', maximum: 200 }`, and the basket's own cap stays `422 CART_LINE_CAP_EXCEEDED`.

  `@endora-commerce/admin-kit`: `parsePositiveInt` returns `null` past `LINE_QUANTITY_MAX`, so the admin order and quote request create screens mark such a line invalid before sending it. `@endora-commerce/mod-quick-order`: an imported row past the bound, and every row of a duplicate whose sum passes it, is rejected as `quantity_invalid` instead of being recognised into a build that would be refused. `@endora-commerce/mod-quote-requests`: the Modify tab's quantity input carries the bound as its `max`.

### Patch Changes

- 4fd93ae: **A buyer's quote request judges its lines in the channel language `Accept-Language` asks for, read as a q-weighted list** (issue #1011). `POST /api/v1/quote-requests`, the draft edit `PATCH /api/v1/quote-requests/:id` and `POST /api/v1/quote-requests/:id/resubmit` took the header's first tag alone as the language a line's availability and snapshotted names are judged in, so `Accept-Language: en;q=0.2, pl-PL;q=0.9` asked about English and `de-DE, pl;q=0.5` about the channel default, and a request naming a product available only in Polish was refused with `404`. The language is now resolved through `requestScopeLanguage` from `@endora-commerce/contracts`, as the catalogue does since #397: the tags in descending `q`, each matched against the channel's languages (exactly, then by base language), the first one the channel offers winning, else the channel's default. The language messages are worded in is unchanged. A request without the header behaves as before.
- f8382b4: `Migration20260503T141344QuoteRequestsWorkflow` now creates `organization_sales_rep_assignments`
  with `create table if not exists`, and no longer creates the table's two indexes
  `orgsa_admin_user_idx` and `orgsa_organization_idx` (issue #1033,
  `specs/178-extensible-columns/` D-291 R-A8). The table belongs to `organizations`, which now
  creates the table and both indexes itself. On a platform that migrated `organizations` first and
  installs `quote_requests` later, this migration used to fail with
  `relation "organization_sales_rep_assignments" already exists`. It now leaves the table and its
  rows as they are. A database that has already applied the migration does not run it again. On a
  fresh database the table ends up with the same columns, constraints and indexes as before.
- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- b918cf6: Readers of an organization's tax ID handle a personal organization, which has no tax ID since this release (`taxId: null`). An order placed by a personal organization carries no `billingAddress.taxId`, a quote document prints no tax ID for its buyer, and the push-audience organization picker shows no hint for it — each as before, now by data rather than by recognising the old placeholder. The demo composition finds the demo organisation by its tax ID with the tree's root first, as `organizationDetailsPort.findByTaxId` does, so a branch sharing that tax ID is never taken for it.
- 307c5d5: `module:uninstall quote_requests --hard` no longer drops `organization_sales_rep_assignments` (`specs/178-extensible-columns/` D-291 R-A7). The table was created by `Migration20260503T141344QuoteRequestsWorkflow`, but `organizations` maps it and outlives `quote_requests`, so the migration's `down()` destroyed a live `organizations` table and its sales-representative assignments. The `drop table` is removed from that `down()`; no applied history changes.
- 0f96ced: The module page's _Notifications_ section now documents what is delivered, to whom and when
  (issue #238, `specs/179-rfq-and-customer-notifications/` WP-11), in English and Polish: the two
  recipient sides, the change-by-channel table, what each channel carries, the eleven e-mails and
  their variables, the 24-hour freshness limit, retries, switched-off e-mails and modules, the
  deliveries on the request's _History_, and the recording and delivery worker for developers. The
  _Background jobs_, _Data model_, _History_ and _Conversion to order_ sections are brought in line:
  a completed request notifies nobody, and `quote_request_notifications` replaces
  `quote_request_notification_events`.

  **Upgrading to the release that ships quote request notification delivery** (the changes of
  #238 taken together):

  - The migration `20261113T081826_quote_requests_notifications_redesign.ts` drops
    `quote_request_notification_events` and **discards its rows**. Nothing ever delivered them, and
    none would still be sent under the 24-hour limit. Its `down()` re-creates the old table, empty.
  - **Eleven new e-mails are switched on by default** — nine to the buyer side
    (`quote_request_customer_submitted`, `_resubmitted`, `_offer_accepted`, `_offer_rejected`,
    `_expired`, `_prepared`, `_revised`, `_approved`, `_canceled`) and two to operators
    (`quote_request_operator_submitted`, `_resubmitted`). From the first change after the upgrade,
    buyers and the operators who handle their requests are e-mailed. Switch off any you do not want
    on the e-mail templates screen. Bell entries, storefront notification centre entries and quote
    pushes start at the same time, each subject to its own module being on.
  - The other #238 entries in these release notes were written one work package at a time; where
    one says that delivery, the notification centre or push "follows in a later release", read it as
    the order the work landed in. They all ship in this release.
  - The buyer side's links point at `sales_channels.storefront_url`; set it per channel, or the
    e-mails go out without a link.

  **Follow-up, not in this release:** the two operator e-mails, `quote_request_operator_submitted`
  and `quote_request_operator_resubmitted`, carry no link to the request in the Admin UI. They name
  the request number, and the bell entry carries the link. The platform now offers the Admin UI's
  address (`ADMIN_BASE_URL`, read through `configuredAdminBaseUrl()`, issue #185), and the `crm` and
  `tasks` e-mails already use it. Adding the same link (`quote.adminUrl`) to these two e-mails is the
  next step.

- c684302: The buyer e-mails about a quote request now link to the request whenever the channel's storefront
  address resolves: the channel's `sales_channels.storefront_url` setting, then the
  `STOREFRONT_BASE_URL` environment variable when the setting is empty, blank, not registered or not
  readable for the channel. This is how the setting defines itself and how `seo` and `product_feeds`
  already read it. Before, an empty setting meant no link even with `STOREFRONT_BASE_URL` set. With
  neither configured the e-mail still carries no link; no local development address is ever guessed.
- 2e603f7: Admin screens confirm destructive and consequential actions in the kit's `ConfirmDialog` rather
  than the browser's `window.confirm()` (issue #313). This covers deleting, revoking, removing and
  resetting across these modules, switching a module off on the Modules screen, undoing a bulk
  edit, making a sales channel the default, and preparing a customer's basket from a quote. The
  dialog names the action on its confirm button (for example _Delete_, _Revoke_, _Unassign_), and a
  destructive question opens with focus on Cancel.

  The three native `alert()` calls are now notices on the page: deleting an attachment type that is
  still in use (`catalog`), unassigning a channel's default warehouse (`inventory`), and activating a
  megamenu binding that replaces another (`megamenu`, announced through a live region). Renaming a
  setting group (`settings`) uses a one-field dialog instead of `prompt()`. Removing a colour from
  the page builder's palette (`page-builder-admin`) is confirmed inline in its row, because the
  palette is already a modal.

  Several of these questions were untranslated English literals. They are now bundle keys in
  English and Polish: the country, currency and language deletes (`dictionaries`), the e-mail block
  and template deletes (`transactional_emails`), the setting-group delete and rename and the setting
  reset (`settings`), and the sales-channel delete and rebind questions (`sales_channels`). The
  assets-library folder delete no longer says "OK = … / Cancel = …". `mod-i18n` adds
  `common.confirm.title` and the subscription-cancel button labels.

  Two native dialogs stay on purpose: the unsaved-changes navigation guard
  (`use-unsaved-changes-prompt`), which has to answer synchronously inside the click it intercepts,
  and the settings screen's discard-on-channel-switch guard, which is the same kind of guard. They
  will be replaced together in a later change.

- 4d0a26d: Documentation only (issue #407). The shipped `docs/` pages, in English and Polish, now describe the one Save on every editor with zone panels. Each page says what Save covers, what is checked before anything is written, the order the parts are written in, what a partial save reports and that the next Save writes only the part that failed. It also says how the leave guard works and which sections carry the "Applies immediately" badge.

  - catalog: "Editing a product at a scope" covers the base prices and the Inventory tab's product settings under Save, plus the actions that apply immediately. A new "Editing a category" section on the module page covers the category editor's Save.
  - price_lists: the display-mode override saves with the organization and category editors. The base-price panel's **Discard changes** is described.
  - organizations, customers: a section on each screen's one Save and its immediate actions.
  - quick_order, quote_requests: their panels save with the host screen's Save.
  - sales_channels: the edit page's Save and its count. Deactivate and Re-activate keep unsaved edits, and warehouse routing applies immediately.

  No code, API or string changes.

- 4efb051: The module page documents custom-field values on the admin Create quote request screen. Documentation only.
- Updated dependencies [baa0dae]
- Updated dependencies [ee0698d]
- Updated dependencies [9c8efbe]
- Updated dependencies [3de70b4]
- Updated dependencies [2ee4923]
- Updated dependencies [e9df6b5]
- Updated dependencies [1937bed]
- Updated dependencies [3254098]
- Updated dependencies [7616ef1]
- Updated dependencies [ed57923]
- Updated dependencies [cffa0bf]
- Updated dependencies [644739b]
- Updated dependencies [c58acd1]
- Updated dependencies [fc91398]
- Updated dependencies [feaa40b]
- Updated dependencies [d2f179f]
- Updated dependencies [d16b343]
- Updated dependencies [34b3387]
- Updated dependencies [e283396]
- Updated dependencies [4ecb155]
- Updated dependencies [ff7bd10]
- Updated dependencies [097b599]
- Updated dependencies [761d9c4]
- Updated dependencies [8e7f794]
- Updated dependencies [8e7f794]
- Updated dependencies [f39d37f]
- Updated dependencies [f39d37f]
- Updated dependencies [3f95d1c]
- Updated dependencies [695636f]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [3f95d1c]
- Updated dependencies [27834f3]
- Updated dependencies [190986e]
- Updated dependencies [f5caa4e]
- Updated dependencies [d14a4fd]
- Updated dependencies [86a92af]
- Updated dependencies [ee2a111]
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
- Updated dependencies [52831b7]
- Updated dependencies [a2d306f]
- Updated dependencies [aaa50ff]
- Updated dependencies [6e528ad]
- Updated dependencies [eedda68]
- Updated dependencies [2e603f7]
- Updated dependencies [73e8e8c]
- Updated dependencies [bf257b8]
- Updated dependencies [d591709]
- Updated dependencies [577e94c]
- Updated dependencies [e435bad]
- Updated dependencies [7bdf512]
- Updated dependencies [5c148de]
- Updated dependencies [e435bad]
- Updated dependencies [5c148de]
- Updated dependencies [036865c]
- Updated dependencies [0beb869]
- Updated dependencies [37532da]
- Updated dependencies [bfdbeaf]
- Updated dependencies [65f7abc]
- Updated dependencies [a998fee]
- Updated dependencies [54ae028]
- Updated dependencies [20cda0c]
- Updated dependencies [48b2505]
- Updated dependencies [c24bd3c]
- Updated dependencies [6b664cd]
- Updated dependencies [cd05402]
- Updated dependencies [91272e6]
- Updated dependencies [eb4dbc6]
- Updated dependencies [e2669cd]
- Updated dependencies [aec841a]
- Updated dependencies [da2b459]
- Updated dependencies [77904b3]
- Updated dependencies [4ab926c]
- Updated dependencies [a3b1da5]
- Updated dependencies [28fc1c7]
- Updated dependencies [2b12d58]
- Updated dependencies [9110863]
- Updated dependencies [2905024]
- Updated dependencies [ae1cedf]
- Updated dependencies [6f0debc]
- Updated dependencies [d6e7a55]
- Updated dependencies [62d3e2d]
- Updated dependencies [0b2f558]
- Updated dependencies [dc9bbea]
- Updated dependencies [1acf873]
- Updated dependencies [edf46c9]
- Updated dependencies [ef656f9]
- Updated dependencies [71ec1f8]
- Updated dependencies [7a3673f]
- Updated dependencies [1c3366d]
- Updated dependencies [ea965bb]
- Updated dependencies [fc08f90]
- Updated dependencies [d34fe02]
- Updated dependencies [59b5246]
- Updated dependencies [c55dcf5]
- Updated dependencies [3e7b0b6]
- Updated dependencies [d68aa70]
- Updated dependencies [0b991d6]
- Updated dependencies [9af7a64]
- Updated dependencies [ecbebe2]
- Updated dependencies [e61a12b]
- Updated dependencies [d362c3c]
- Updated dependencies [ef9630f]
- Updated dependencies [b7a9c8e]
- Updated dependencies [75f89d2]
- Updated dependencies [ca66684]
- Updated dependencies [b6fd6df]
- Updated dependencies [6658f0f]
- Updated dependencies [877477b]
- Updated dependencies [767d5de]
- Updated dependencies [d0c5dc8]
- Updated dependencies [ac094f5]
- Updated dependencies [61a6edf]
- Updated dependencies [dd869ee]
- Updated dependencies [ff6b599]
- Updated dependencies [ac65359]
- Updated dependencies [49b43de]
- Updated dependencies [5f8eede]
- Updated dependencies [de28088]
- Updated dependencies [44529a4]
- Updated dependencies [af88938]
- Updated dependencies [9aff446]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/platform@0.111.0
  - @endora-commerce/email-components@0.111.0
  - @endora-commerce/page-builder-core@0.111.0

## 0.110.0

### Minor Changes

- 79a4554: Quote requests gated by organization permissions (`specs/170-organization-roles/`, WP-05). Breaking for a composition or a caller of the changed shapes:

  - The manifest declares the organization permission `quote_requests.create` (_Create quote requests_, held by the _Member_ role by default), with EN and PL labels. `POST /api/v1/quote-requests` and `POST /api/v1/quote-requests/:id/resubmit` require it, and `POST /api/v1/quote-requests/:id/convert-to-order` requires `carts.create`; a member lacking the code is refused `403 ORGANIZATION_PERMISSION_REQUIRED` before the body is validated.
  - Seeing every quote request of the Organization (`GET /api/v1/quote-requests`, the detail and every action on one) is judged by `organizationPermissionPort.isAdministrator` — the _Administrator_ role the member holds — instead of the legacy `role` column.
  - `CustomerContext` (the shape `CustomerContextResolver` answers) loses `isOrgAdmin: boolean` and gains the optional `organizationRoleId?: string | null`; the default `rfqCustomerContextResolver` no longer reads `customerAccountReadPort`.
  - `QuoteRequestsModuleOptions` and `QuoteRequestsCustomerDeps` gain the required `organizationPermissions: () => OrganizationPermissionPort`; `RfqServiceDeps` gains the required `organizationPermissions: () => Pick<OrganizationPermissionPort, 'isAdministrator'>`.
  - `RfqService.listForCustomer` (the `RfqCustomerPort` method) always answers the account's own quote requests; the storefront list is the new `RfqService.listVisibleForCustomer`.

- ff60e93: `quoteRequestReadPort.amountOf(id)` returns the quote's amount by the one rule of issue #456, and the admin quote list's rows carry `amount` and `agreement`.

  The admin list now shows that amount (per line, the agreed price or else the asked one) instead of the agreed total when every line was agreed and otherwise the asked total. It is marked:
  - "Partially agreed" while some lines are agreed;
  - "Not yet agreed" while none is.

  A quote without any price shows `—`.

  `totalAtAgreedPrice` and `totalAtCustomerPrice` are unchanged.

### Patch Changes

- 3f020ba: Product names, descriptions, alt texts, attachment and packaging-unit names are read at the document's sales channel and language — Channel × language → Channel → Global — through `catalogProductAvailabilityPort.effectiveTexts`, or as the Global string where there is no channel (feature 174). Basket, quote and order snapshots take the effective name when the line is created; a deliberately empty packaging-unit name at the scope keeps the Global name. The back-in-stock e-mail shows the Global name.
- b46ce21: Quote request lines carry the currency of the sales channel the request was raised on, instead of always `PLN` (issue #303). The currency is decided once, when the request is created by a customer or by an operator on their behalf (`createOnBehalf`), from the channel's default currency; a draft edit, a seller revision (`modify`) and a resubmission copy the currency the request already has, so one request never mixes currencies. `QuoteRequestLineRecord.lineCurrency` therefore names the channel's currency for anything that exports quote requests. The customer and admin list summaries of a request with no lines use the channel's currency; `PLN` remains only for a legacy request recorded on no channel. Existing rows are not backfilled: see _Quote request lines carry their channel's currency_ in the upgrade guide for a query that lists the requests raised on a non-PLN channel.
- 45c9893: The organization role form, on the storefront and in the admin Roles tab, heads the Addresses, Carts, Orders, Quote Requests and Returns permission groups in the reader's language. The five modules now ship `module.name` in English and Polish ("Adresy", "Koszyki", "Zamówienia", "Zapytania ofertowe", "Zwroty"); before this, Polish pages showed the English manifest name.
- b2db8c3: English module names and admin sidebar labels are now sentence case, like the rest of the UI. The manifest `name` changes for 22 modules and for the platform's `_lifecycle` module ("Quote Requests" becomes "Quote requests", "API Keys" becomes "API keys", "Module Lifecycle" becomes "Module lifecycle"). The English `module.name` for Quick order, Quote requests and Shopping lists changes the same way. That string heads their permission groups on the organization role form and appears on the modules screen. The admin sidebar labels in blog ("Blog posts", "Blog categories", "Blog tags"), cms ("CMS pages", "CMS blocks", "CMS templates", "CMS hooks"), custom_fields ("Custom fields"), import_export ("Import / export"), newsletter ("Tags & fields") and transactional_emails ("Transactional emails", "Email blocks", "Email templates") change the same way. Product names (Google Analytics, Google Tag Manager, LinkedIn Ads, Meta Ads) keep their capitals. Polish strings do not change. If your code compares a manifest `name` against the old title-case string, update the comparison. Better, compare the module `id`.
- 75b053f: A customer record read by an id that is not a UUID answers `404` with the route's own not-found code, exactly as a well-formed id that names nothing does, instead of `500` (issue #753). This covers `GET /api/v1/orders/:id` (`ORDER_NOT_FOUND`), `GET /api/v1/returns/:id`, `GET /api/v1/quote-requests/:id`, `GET /api/v1/shopping-lists/:id` and `GET /api/v1/organization/carts/:id` (`NOT_FOUND`), and every other route that reads its record through the same lookup.
- d591bbe: A personal (B2C) Organization is labelled for what it is rather than by its placeholder tax id (issue #767, owner ruling of 2026-11-05). The admin Organizations list and the Organization detail header show "Personal account" ("Konto osobiste") in place of the tax id. The admin order and quote request screens' _Organization_ panel show "Individual customer" ("Klient indywidualny") where the tax-id line was. The three strings are new core keys: `organizations.personalAccount`, `orderDetail.org.individualCustomer` and `rfq.detail.org.individualCustomer`.
- 5bbb389: A personal (B2C) Organization's placeholder tax id is no longer shown anywhere outside `organizations` (issue #767). The quote request PDF prints the person as the buyer, with no tax-id line and no placeholder head office. `GET /api/v1/admin/orders/:id` and `GET /api/v1/admin/quote-requests/:id` answer `organization.taxId: null` for it, and the admin order and quote request screens' _Organization_ panel then print no tax-id line. The price-book (`…/price-books/targets/organizations`) and push audience (`…/pwa/rule-targets/organizations`) organization pickers answer `taxId: null` for it, so the picker shows no hint. A company Organization's tax id is shown as before.
- 0b64c13: English page titles, dialog titles, command-palette action labels, settings group names and
  documentation page titles now use sentence case, like the module names and sidebar labels
  before them. For example, "Quote Requests" becomes "Quote requests", "CMS Pages" becomes
  "CMS pages" and the "Quick Order" settings group becomes "Quick order". Polish strings are
  unchanged. Product names keep their capitals: Page Builder, Google Analytics, LinkedIn and
  Meta among them.

  The admin search group labels change the same way: "Quote Requests" becomes "Quote requests"
  and "Sales Opportunities" becomes "Sales opportunities". The demo megamenu's English button
  label becomes "Quick order". The demo seed does not rewrite a menu it has already created, so an
  existing demo database keeps "Quick Order" until it is seeded afresh or the label is edited on
  the megamenu screen.

  The settings group names are updated in the database the next time the settings manifest
  reconciler runs at boot. Nothing has to be migrated.

- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- cc1496f: The remaining English Page Builder block labels now use sentence case: "Simple Text" becomes
  "Simple text", "Rich Content" becomes "Rich content", "Insert Block" becomes "Insert block",
  "Insert Template" becomes "Insert template" and "Spacer / Divider" becomes "Spacer / divider".
  The quote request field in the admin search configuration becomes "Quote request number".
  The Polish import and export navigation label and page title become "Import / eksport". Other
  Polish strings are unchanged. Product names keep their capitals: Page Builder among them.

  The documentation pages that quote these labels are updated to match, and the admin search
  page now writes its group labels as "Quote requests" and "Sales opportunities", as the screen
  has shown them since the previous release.

- ca120cc: Every settings group a module declares now has a translated heading on the Settings screen (#884). Each module's bundle gains `settingGroups.<group code>.name` in English and Polish, so a Polish operator no longer reads group headings such as _Orders_, _Carts_ or _Security / MFA_ in English. `@endora-commerce/mod-admin-notifications` and `@endora-commerce/mod-shipments` ship translation bundles for the first time: their manifests declare `i18n: { bundlesDir: 'i18n' }` and their tarballs carry `i18n/`.
- 3e31881: The quote template editor's canvas draws a label the template leaves out in the language of the tree being edited, as the PDF prints it, and no longer in the administrator's language (#902). It reads that language from `useBlockRenderEnvironment()` and, when it is not the administrator's, loads that language's bundle. A label the operator typed is drawn as typed. In the editor this takes effect once the document-template editor provides the edited language to its canvas (#888).
- Updated dependencies [18cce2e]
- Updated dependencies [18cce2e]
- Updated dependencies [9cfb28b]
- Updated dependencies [a206da9]
- Updated dependencies [34485ae]
- Updated dependencies [34485ae]
- Updated dependencies [0f1717c]
- Updated dependencies [86e8761]
- Updated dependencies [9bfb0b8]
- Updated dependencies [ed5cf6a]
- Updated dependencies [2da23d2]
- Updated dependencies [2da23d2]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [9d9c8df]
- Updated dependencies [5303aab]
- Updated dependencies [16f85f4]
- Updated dependencies [270aa2b]
- Updated dependencies [3f020ba]
- Updated dependencies [3f020ba]
- Updated dependencies [b59e5d5]
- Updated dependencies [b59e5d5]
- Updated dependencies [bf1cc2d]
- Updated dependencies [ff60e93]
- Updated dependencies [6f19230]
- Updated dependencies [06cf85b]
- Updated dependencies [77b8c37]
- Updated dependencies [65104b8]
- Updated dependencies [7acaa33]
- Updated dependencies [7019c71]
- Updated dependencies [4eee98b]
- Updated dependencies [14ac256]
- Updated dependencies [248bf1b]
- Updated dependencies [b2db8c3]
- Updated dependencies [4cf529d]
- Updated dependencies [5e4dd48]
- Updated dependencies [75b053f]
- Updated dependencies [54fc8f1]
- Updated dependencies [dac5795]
- Updated dependencies [5bbb389]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [a9398c8]
- Updated dependencies [0b56038]
- Updated dependencies [717e4c6]
- Updated dependencies [cea1470]
- Updated dependencies [cea1470]
- Updated dependencies [d46d414]
- Updated dependencies [73e2eec]
- Updated dependencies [29d7e90]
- Updated dependencies [7f2fa6e]
- Updated dependencies [57145f7]
- Updated dependencies [58a1632]
- Updated dependencies [e46d233]
- Updated dependencies [e46d233]
- Updated dependencies [58a1632]
- Updated dependencies [b476f44]
- Updated dependencies [14fe4fb]
- Updated dependencies [76d89ab]
- Updated dependencies [5cbffb9]
- Updated dependencies [6bd2ab7]
- Updated dependencies [a3502c0]
- Updated dependencies [7a73cc8]
- Updated dependencies [5ff8302]
- Updated dependencies [fc7db4c]
- Updated dependencies [c34b405]
- Updated dependencies [5af8c25]
- Updated dependencies [48f055e]
- Updated dependencies [bf50b85]
- Updated dependencies [2c6fba0]
- Updated dependencies [0801f69]
- Updated dependencies [d1c0d13]
- Updated dependencies [6d1d284]
- Updated dependencies [974be57]
- Updated dependencies [99c075e]
- Updated dependencies [32b4d0c]
- Updated dependencies [3355e60]
- Updated dependencies [7ce9b8a]
  - @endora-commerce/contracts@0.110.0
  - @endora-commerce/platform@0.110.0
  - @endora-commerce/admin-kit@0.110.0
  - @endora-commerce/email-components@0.110.0
  - @endora-commerce/page-builder-core@0.110.0

## 0.109.0

### Minor Changes

- e64ed74: **BREAKING — a `POST /api/v1/admin/quote-requests` that omits `salesChannelId`, for an Organization not assigned to the channel the admin request resolves to (the system default, or `X-Sales-Channel`), now answers `422 RFQ_SALES_CHANNEL_NOT_ALLOWED` where it answered `201`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range. The server is the sole enforcer of the channel (owner decision 2026-10-29 "A"): the channel the request lands on, named or not, must be one of the Organization's active channels. A caller with no request scope — a worker, a CLI script, an in-process call to `RfqAdminService.createOnBehalf` — has no resolved channel and must name `salesChannelId`; without it the call is refused with the same code (`details.code: 'no_channel'`).

  An operator names the sales channel a quote request is created on for a customer. `adminCreateQuoteRequestSchema` gains an optional `salesChannelId`; `POST /api/v1/admin/quote-requests` stores the request on that channel, snapshots its line names in the channel's default language, and reports `PRODUCT_UNAVAILABLE_IN_SCOPE` warnings for that channel, refusing — before anything is written — a channel that is not one of the Organization's active channels (read through the kernel's `SalesChannelMembershipPort.listChannelsForEntity`; `RfqAdminServiceDeps` gains `channelMembership`) with the new `422 RFQ_SALES_CHANNEL_NOT_ALLOWED`. Absent, the request is raised where the admin request resolves (the system default, or `X-Sales-Channel`) — and that channel is checked the same way, as above. The _Create quote request_ screen offers the customer's organization's active channels — preselecting the only one, else requiring a choice —, prefills agreed prices on the chosen channel (`PricePrefillRequest.salesChannelId`), and, when the answer warns, lists the unavailable products before leaving the screen. Until a channel is settled it neither prefills prices nor sends anything: a failed or refused read says so (`rfqCreate.channelsLoadError`) with a retry, inactive while it runs.

- 22604fa: Attachments per sales channel and language, packaging-unit names per language (product data scopes, FR-078, FR-079).

  - **Attachments:** create and update (`POST` / `PATCH /api/v1/admin/catalog/products/:productId/attachments…`) accept `nameTranslations` and `descriptionTranslations` (language → text; `''` removes a language) and `hiddenInChannels` (replaces the set). A newly hidden channel the product is not a member of is refused with `422 SCOPE_INVALID`; clearing is always allowed. The admin DTO carries all three. The product page leaves out an attachment hidden in the request's channel and serves its name and description in the request's language, else the global ones.
  - **Packaging units:** create and update accept `nameTranslations` (the admin schemas stay strict). The admin DTO and `CatalogPackagingUnitRecord` carry it. The product page's `packagingUnits[].name` is the name in the request's language, else the global name.
  - **Basket snapshot:** a basket line ordered by a packaging unit stores the unit's name in the basket's language (`effectivePackagingUnitName`) and keeps it after a rename; the order line copies it. A buyer's quote-request line (create and draft edit) appends the unit's name in the request's language on its channel, else the global name, and keeps it; a line naming its unit by name and base quantity is still matched on the global name.
  - **Auditing:** these writes run the existing Commands `product_attachment.create` / `.update` and `packaging_unit.create` / `.update`, one audit entry per request. The route-level `attachment.create`, `attachment.update` and `product_packaging_unit` rows are no longer written beside them. The projections carry `productId`, the translations and `hiddenInChannels`; re-sending `before` without `productId` restores the row. They emit `product.updated.v1` with `changedFields: ['attachments']` / `['packagingUnits']`; a request that changes nothing writes and emits nothing. EN/PL audit labels added.
  - **Scope overview:** lists `attachments:hidden` per channel and `attachments:name`, `attachments:description`, `packagingUnits:name` per language.
  - **Contracts:** `ATTACHMENT_DESCRIPTION_TRANSLATION_MAX`.
  - **Migration** `catalog` `attachment_packaging_translations`: columns `product_attachments.name_translations`, `.description_translations`, `product_packaging_units.name_translations`, table `product_attachment_channel_hidden`. No backfill.

- 145ab33: Quote requests refuse an archived product (product data scopes). A product archived with catalog's Archive action can no longer be put on a quote request through any path:

  - **Buyer:** create, draft edit and resubmit — and so cart conversion, the quick order build, shopping-list conversion and order clone, which all create through the same path — answer `404 PRODUCT_NOT_FOUND`, exactly as for a product that does not exist. This now also holds outside a request (no sales channel), where only the audience rule used to run.
  - **Behaviour change for API clients — operator:** `POST /api/v1/admin/quote-requests` and `PATCH /api/v1/admin/quote-requests/:id` refuse a line whose product is archived with `409 PRODUCT_ARCHIVED` ("Product is archived.") and write nothing; a product id that does not exist still answers `404 PRODUCT_NOT_FOUND`. Before, the create accepted it and answered a `PRODUCT_UNAVAILABLE_IN_SCOPE` warning; that warning still covers every other reason a line is unavailable.
  - **Convert:** converting an approved quote whose product has been archived since answers the existing `409 PRODUCT_NOT_FOUND` before the basket is touched (the line would have been refused at order placement anyway).

  Price lists are unchanged: an archived product can still be priced.

- d50b874: A discount that is real but rounds to no cent is no longer shown as 0,00 (issue #430).

  - **`DocumentValue`** (contracts): a `money` value may carry `belowMinorUnit: true`. `formatDocumentValue` prints it as `DOCUMENT_BELOW_MINOR_UNIT_TEXT` ("—"), and `sumDocumentValues` keeps the mark while the sum is zero.
  - **Quote document** (quote_requests): `lineDiscount` and `discountTotal` carry the mark when a line has a unit discount but its rounded line discount is 0.00, so the PDF prints "—"; the amount stays 0, so list value − discount = net.
  - **Admin quote screen** (quote_requests): the _Difference_ column keeps a difference of unit prices at four places (`referenceDifference(...).amount`) and shows its significant places (`RfqNumberFormat.signedUnitAmount`), instead of rounding it to 0.00.

### Patch Changes

- bdd04a7: The acquisition seams ask `catalogProductAvailabilityPort` (product data scopes per sales channel and language) instead of testing membership, audience or status themselves.

  - **Behaviour change for API clients — basket:** adding a product to the basket (single add and the batch add behind quick order, shopping-list and quote conversions) is refused with `404 PRODUCT_NOT_FOUND` — the answer an absent product gets — when the product is not effectively available at the basket's channel and the request's language (switched off there, outside its publication window, or outside the channel's audience rule). The add path used to test no status at all, so a `draft` member product could be put in a basket. A line whose product goes off after it was added stays in the basket and reads `unavailable` (`unavailableReason: 'not_purchasable'`); submitting the basket for approval and placing the order refuse it with `404 PRODUCT_NOT_FOUND` and its `cartItemIds`, and the checkout preview lists it as `product_unavailable`. The cart's up-sell strip shows only available products.
  - **Orders:** the admin order preview reports a member product that is not available in the chosen channel (at its default language) as `PRODUCT_NOT_IN_SALES_CHANNEL`. Reorder and quote conversion are unchanged (their lines are refused at placement as above).
  - **Quote requests:** a buyer's request (create, draft edit, resubmit) naming a product not available at the request's channel and language is refused with `404 PRODUCT_NOT_FOUND`. `POST /api/v1/admin/quote-requests` still accepts such a line and answers `warnings: [{ productId, code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }]` beside `data` (only when there is one).
  - **Comparisons and shopping lists:** a product not available at the request's channel and language cannot be added or saved (`404 PRODUCT_NOT_FOUND`); a comparison column reads `available` from the same answer; a saved line whose product went off is skipped on conversion as `product_not_found`.
  - **Quick order:** a pasted SKU of a product not available in the request's channel is rejected as `product_not_found`; the operator's import arm is unchanged.
  - **Effective names (FR-017):** basket line names and batch below-minimum outcomes, quote-request line snapshots (buyer: request language; operator: channel default) and comparison names and compared values follow the channel's overrides at the request language.

- 07f3764: Minimum order quantity and "returnable" per sales channel (product data scopes, FR-100).

  - **Behaviour change:** a product's channel override of its minimum order quantity or its returnable flag (`product_channel_scopes`, written through `PATCH /api/v1/admin/catalog/products/:id/scopes`) now applies in that channel. Adding to the basket (single, batch and quick-order build), the basket view, submitting a basket for approval, the checkout preview, placement, the admin order preview, quote requests (create, draft edit, resubmit, the operator's per-line warning) and the buyer's quick-order import judge the minimum of the basket's, order's or request's channel; a channel minimum of 1 means no minimum there. Placement stamps `order_items.returnable_at_purchase` from the order channel's flag, so returns follow it. Without an override nothing changes.
  - **Storefront read model:** `minOrderQuantity` on the product detail and listing summaries is the request channel's value.
  - **Contracts:** new `withChannelOrderRules(records, rules)` puts the rules of `catalogProductAvailabilityPort.effectiveOrderRules` into a set of product records for one seam; `CatalogProductRecord.minOrderQuantity` / `returnable` keep meaning the global values.

- d9a4759: An operator's quote create or edit refused with `409 PRODUCT_ARCHIVED` names the archived products in `details.productIds`; the message stays catalog's `Product is archived.`.
- df0a90e: A buyer's quote line is judged at the request's scope language, as a basket line is. `CreateForCustomerOptions` gains `languageTag` — the request's first `Accept-Language` tag, resolved against the channel's own languages — and `RfqService.createForCustomer`, `patchDraft` and `resubmit` ask `catalogProductAvailabilityPort` and snapshot line and unit names at it; absent, at the channel's default language. `language` is now a message language only: it used to decide the scope too, so a buyer asking in a language the message bundles do not carry (`de-DE` answered in Polish) was quoted a product switched off in that language. The customer quote routes, the basket's conversion to a quote request (`CartConversionService.convertToQuoteRequest`'s options gain `languageTag`) and the buyer's quick-order build to a quote request (`QuickOrderBuildOptions.languageTag`) pass the tag.
- dde1f3e: Creating a quote request in the admin no longer offers archived products: the product browser has no Archived tab and leaves archived products out of All, and the quick search lists them disabled with the reason — as on the order create screen.
- f148418: The storefront probes that take a bare product id follow product data scopes per sales channel and language.

  - **Behaviour change for API clients — price and stock probes:** `GET /api/v1/storefront/products/:id/resolved-price`, `GET /api/v1/storefront/pricing/display-mode/:productId`, `GET /api/v1/storefront/inventory/stock/:id` and both notify-when-available routes (`POST /api/v1/storefront/inventory/notify-when-available`, `POST /api/v1/catalog/products/:id/notify-when-available`) answer only about a product available at the request's channel and language to the caller now. A product that is switched off there, outside its publication window, sold on another channel or outside the channel's audience rule gets each route's existing `404`, the same body an id nobody sells gets; a notify-when-available request for such a product can no longer reach `409 PRODUCT_UNMANAGED_STOCK` or `422 PRODUCT_IN_STOCK`.
  - **Composition:** `price_lists`' plugin options and `inventory`'s plugin options take `catalogAvailability` (`catalogProductAvailabilityPort`), required; `AvailabilityNotificationService` takes it in place of the sales-channel membership port, and `SubscribeInput` gains `languageTag`.
  - **Caching:** `markPersonalisedPricing` now marks every response for an authenticated caller `private, no-store`, not only one naming an organisation; `GET /api/v1/catalog/filters` and `GET /api/v1/catalog/categories` call it, since their counts and tree follow the caller's audience. Anonymous responses stay unstamped.
  - **Product page:** an archived product answers `410` only where it would be available with the archive taken away; otherwise (switched off in that channel or language, outside its window) it answers the absent product's `404`.
  - **Buyer seams name their channel:** `CreateForCustomerOptions.salesChannelId` (and the draft-edit and resubmit options) carry the channel the buyer's route resolved; quick order's pasted-SKU lookup takes it too; the basket asks availability at its own channel. The audience-only answer remains only for callers outside a request.
  - **Helpers:** `@endora-commerce/contracts` exports `toScopeChannel`, `scopeLanguageOf` and `firstLanguageTag`. `BundleService.validateConfiguration` requires its availability filter.

- eba4fd8: A quote's validity date now binds order placement, not only the conversion into a basket (issue #167). A basket line filled by `convert-to-order` names its quote (`CartItemRecord.quoteRequestId`, column `cart_items.quote_request_id`, backfilled from the basket's `source_quote_request_id`), and placement refuses every line still priced at its agreement with `410 QUOTE_VALIDITY_ENDED` once that quote's `expiresAt` has passed (`details.code: 'lapsed'`), once it no longer applies — re-opened, cancelled, expired or gone (`'withdrawn'`) — or while `quote_requests` is off and nothing can confirm the prices (`'unavailable'`, fail-closed; this used to place the basket at the agreed prices). The order-total preview answers the same verdict as `quoteCommitmentRefusal` (`quoteCommitmentRefusalSchema` in `@endora-commerce/contracts`), `null` when nothing is refused. `QUOTE_VALIDITY_ENDED` declares the three reasons as refusal tokens, with sentences in English and Polish.
- bec2e83: Polish error messages are Polish sentences. 137 `errors.*` entries in these modules' `i18n/pl.json`
  bundles were placeholders — the word "Błąd:" followed by the error code lowercased, for example
  "Błąd: product not found." — and a request with `Accept-Language: pl` received them verbatim as
  `error.message`. Each is now a sentence in Polish, for example "Nie znaleziono produktu."

  Error codes, HTTP statuses and the English sentences are unchanged; a client matching on the code
  sees no difference.

- 1a88646: English error messages are English sentences. 137 `errors.*` entries in these modules'
  `i18n/en.json` bundles were the error code in Title Case with a full stop, for example
  "Product Not Found." or "Asset Legacy Locator Cannot Harden.", and a request in English received
  them verbatim as `error.message`. Each is now a sentence in sentence case, for example
  "Product not found." or "This file cannot be made private because it is stored at an address the
  platform did not issue. Upload it again first."

  Two Polish sentences were corrected to match what the code refuses: `CANNOT_MODIFY_SYSTEM_DEFAULT`
  (`mod-sales-channels`) now says the default sales channel can be neither deactivated nor deleted,
  and `MEGAMENU_TARGET_OUT_OF_SCOPE` (`mod-megamenu`) now names a page as well as a category.

  Error codes and HTTP statuses are unchanged; a client matching on the code sees no difference. A
  client that matched on the English message text must match the new sentences.

- b80812d: `QuoteRequestPdfDialog` (_Export PDF_ / _Send PDF to customer_) picks the language in the same update that loads the template choices or changes the template, instead of in a following effect. A click on _Download PDF_ or _Send_ the moment the dialog finished loading could otherwise go out with no `language` while the select already showed one, leaving the server to fall back to the channel's language even where the preselected template does not offer it.
- c99b4cd: The command-palette actions of the commerce modules (`carts`, `catalog`, `comparisons`, `credit_limits`, `customer_accounts`, `customers`, `custom_fields`, `delivery_methods`, `dictionaries`, `document_templates`, `import_export`, `inventory`, `invoice_ledger`, `invoices`, `payment_methods`, `price_lists`, `product_feeds`, `promotions`, `quote_requests`, `sales_channels`, `taxes`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560), and the ones that had been written without diacritics now carry them (`utwórz cennik`, `wyjaśnienie ceny`, `kolejność cen`). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
- Updated dependencies [42b1038]
- Updated dependencies [5d192d3]
- Updated dependencies [9b45768]
- Updated dependencies [d2acc82]
- Updated dependencies [22604fa]
- Updated dependencies [c3165da]
- Updated dependencies [0e33ca9]
- Updated dependencies [e64ed74]
- Updated dependencies [e03e6a9]
- Updated dependencies [50338a6]
- Updated dependencies [0e33ca9]
- Updated dependencies [22604fa]
- Updated dependencies [0e33ca9]
- Updated dependencies [9ff8307]
- Updated dependencies [0e33ca9]
- Updated dependencies [07f3764]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [ea892d5]
- Updated dependencies [678fed1]
- Updated dependencies [dcbd154]
- Updated dependencies [a76d6ee]
- Updated dependencies [22604fa]
- Updated dependencies [9a38360]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [0e33ca9]
- Updated dependencies [bdef54c]
- Updated dependencies [1b4f2b7]
- Updated dependencies [d560d58]
- Updated dependencies [dd6deb2]
- Updated dependencies [3f697a3]
- Updated dependencies [df0a90e]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [3ccf23b]
- Updated dependencies [774d23e]
- Updated dependencies [4cb0a7d]
- Updated dependencies [0e33ca9]
- Updated dependencies [f148418]
- Updated dependencies [3ea1249]
- Updated dependencies [476c5aa]
- Updated dependencies [8ef189b]
- Updated dependencies [4bc5c7f]
- Updated dependencies [eba4fd8]
- Updated dependencies [61fc321]
- Updated dependencies [9b3e7f0]
- Updated dependencies [ecdd2f7]
- Updated dependencies [ecdd2f7]
- Updated dependencies [b7baf8a]
- Updated dependencies [1b1c43e]
- Updated dependencies [56e237d]
- Updated dependencies [d50b874]
- Updated dependencies [a166cfd]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [eeed924]
- Updated dependencies [df95f59]
- Updated dependencies [1fd4822]
- Updated dependencies [9cb3c8d]
- Updated dependencies [0f5bcde]
- Updated dependencies [c72a83e]
- Updated dependencies [42189ce]
- Updated dependencies [d9053a7]
- Updated dependencies [23489bf]
- Updated dependencies [f40ce92]
- Updated dependencies [55864a1]
- Updated dependencies [ed85493]
- Updated dependencies [3174251]
- Updated dependencies [55864a1]
- Updated dependencies [11b0eb8]
- Updated dependencies [b8b6eed]
- Updated dependencies [2aa2c9b]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
- Updated dependencies [1846755]
  - @endora-commerce/admin-kit@0.109.0
  - @endora-commerce/platform@0.109.0
  - @endora-commerce/contracts@0.109.0
  - @endora-commerce/page-builder-core@0.109.0
  - @endora-commerce/email-components@0.109.0

## 0.108.0

### Minor Changes

- 0bd5a2b: Quote requests validate packaging units by id and apply minimum order quantities — refused for buyers, flagged for sales reps.

  - **Behaviour change for API clients — packaging validation.** A customer line (create, draft edit, cart → quote request) may carry `packagingUnitId`; it must be a current unit of the line's product, and the server stores that unit's catalogue name and base quantity. A line sending a packaging name and base quantity without an id is accepted only when both match one of the product's units. Anything else is refused whole with `422 PACKAGING_UNIT_MISMATCH`, `details.lines[]` with `index` and `reason`; every failure of an id has the single reason `unknown_unit` (a name gives `name_unknown` or `base_quantity_mismatch`). **A buyer request with a non-matching packaging label is now refused, including a draft edit of an existing request whose stored label no longer matches a catalogue unit.** `packagingUnitId` is returned on the admin and customer reads.
  - **Behaviour change for API clients — buyer writes refused below a minimum.** Customer create (`POST /api/v1/quote-requests`, also from the cart, quick order, a shopping list or an order clone), draft edit (`PATCH /api/v1/quote-requests/:id`) and resubmit answer `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` with `details.lines[]`. Order: hidden or unpublished products as unknown first, then packaging, then minimums. A draft edit does not refuse a line left unchanged; a line is matched to its stored row by the packaging unit's id first, so a unit renamed in the catalogue since does not make the line "changed" (it keeps its exemption and its stored reference price). Resubmit is judged as a new request; **a resubmit of a request whose product no longer exists now answers `404 PRODUCT_NOT_FOUND`**.
  - **Product names in the response language.** The minimum and packaging refusals of a buyer's create (also from the cart, quick order and a shopping list), draft edit and resubmit name products in the language their sentence is written in (q-sorted `Accept-Language`, else the channel default); `createForCustomer` takes `options.language`.
  - **Sales-rep writes warn.** Create on behalf, Modify, the admin's order clone and the admin quick-order build write below-minimum lines; `GET /api/v1/admin/quote-requests/:id` gives each such line `minimumWarning` (`{ kind, minimum, packagingUnitName? }`), shown as a _Below minimum_ badge on the quote request screen. It never reaches the customer read.
  - `RfqCustomerPort.createForCustomer` accepts `options.minimums` (`'enforce' | 'warn'`).
  - `mod-i18n`'s `core` bundle gains `rfq.detail.minimum.pieces`, `rfq.detail.minimum.packagingUnit` and `rfq.detail.minimum.packagingUnitUnnamed` in English and Polish.
  - Migration `20261018T122118_quote_requests_item_packaging_unit_id.ts` adds `quote_request_items.packaging_unit_id`.

- 73699ad: Custom-field filters on the admin Orders and Quote Requests lists. The fields marked as list filters appear among each list's filters, labelled in the operator's language, and are applied on the server. They are deep-linkable (`cf.<key>.<operator>` in the address), shown as removable chips and kept in saved views. A saved filter on a field that is no longer offered is dropped when the view is loaded, with a notice naming it. A filter the server refuses, for instance one carried in an old link, is reported by the field's name with a button that removes it. The Orders CSV export follows the same filters, and is not offered while a refused filter stands.
- 252b54b: The admin Quote Request list accepts `customFieldFilters`, a JSON object of filters keyed by Quote Request custom-field key, applied on the server and combined as AND with the organization, status and assignment filters. A key the list does not offer is refused with 400 `CUSTOM_FIELD_FILTER_UNAVAILABLE` naming it; a malformed value, more than 10 keys or 100 chosen values, or the parameter given twice is 400 `VALIDATION_FAILED`. An operator that does not apply to a field's type, or an inverted range (a minimum above its maximum, a start date after its end), is refused with 400 `VALIDATION_FAILED` rather than ignored or answered empty.

  `GET /api/v1/admin/quote-requests/custom-field-filters` (`rfqs:handle`) lists the Quote Request custom fields the list offers as filters.

  The module's Quote Request custom-field definitions now follow its activation: while `quote_requests` is switched off they are neither offered, served nor writable on the custom-fields admin, and they return unchanged with it.

- cf7a9c0: The Order and the Quote Request detail screens honour `?returnTo=`: opened with a path of the application, their _Back_ leads there and says only "Back" — the convention their create screens already had. Without it, _Back_ still leads to the list.
- 1df7a5e: The Line items table prints a document's groups.

  - **Contracts.** `DocumentCollectionDeclaration` gains an optional `sections(data)` answering `DocumentItemSection[]` (`{ key, kind: 'group' | 'ungrouped', label, itemIndexes, summary }`, with `documentItemSectionSchema` and `DOCUMENT_UNGROUPED_SECTION_KEY`); `isValidSectionPartition(sections, itemCount)` checks one. `itemsTableGroupingSchema` is now a union of `{ by: 'sections', otherItemsLabel, showItemCount }`, `{ by: 'none' }` and the existing field shape (with `by: 'field'` optional) — `itemsTableSectionsGroupingSchema`, `itemsTableNoGroupingSchema`, `itemsTableFieldGroupingSchema`; `itemsTableGroupingMode(raw)` reads a stored value. `documentCollectionDetailSchema` gains `sampleSections` (default `[]`). `documentSectionTexts(language)` answers the default _Other items_ heading and the plural item count in English and Polish.
  - **Changed meaning of a stored `grouping: null`.** It meant _No grouping_; it now means **the document's groups**, which is also what an absent setting means. A document with no group prints exactly as before (the flat definition is unchanged), so this changes nothing until a document has groups — then every template, including those saved before this release, prints them without being edited. A table that must stay flat whatever the document says stores `{ by: 'none' }` (_No grouping_ in the editor).
  - **Document templates.** In that mode, a document holding a group prints per section a heading row (the group's name, the item count when enabled), its rows and one subtotal row per totals row of the table over the section's totals, then _Other items_ and the document's totals. The renderer reads `sections()` once per collection per render; a host that throws, or answers a partition that does not cover its lines, is logged and the table prints flat. Route 2 serves `sampleSections`; the editor's _Grouping_ field offers _Document's groups_, _By field_ and _No grouping_, the _Other items_ heading and _Show item count_, and the canvas draws the sample's groups.
  - **Quote requests.** The quote's `lines` collection declares its sections (`quoteLineSections`), each with the quote's totals rule over its own lines; the editor's sample quote has two groups and an ungrouped line.

- c8aa175: Quote request lines can be arranged in named, ordered groups.

  - **Admin API.** `PATCH /api/v1/admin/quote-requests/:id` and `POST /api/v1/admin/quote-requests` accept `groups` (`{ key, id?, name }`, in display order) and a per-line `groupKey`. A body with `groups` replaces the grouping (an `id` keeps a group across a rename; a stored group not named is deleted; its lines become ungrouped); a body with `items` and no `groups` keeps every paired line in its group; `groups` without `items` answers 400; a group id of another quote answers `422 VALIDATION_FAILED` at `groups.<i>.id`. The grouping is written under the existing row lock and recorded on the `quote_request.modify` / `quote_request.create_on_behalf` audit entry (`stateBefore.groups`, `stateAfter.groups` as `{ name, lineCount }`). A save that only regroups is an ordinary revision.
  - **Replies.** Every quote reply answers `itemGroups` (admin: every group, empty ones included; customer: groups holding a line only) and each item's `groupId` and `position`, with `items` **in display order** — the reply read had no order before. The customer comparison may carry `{ kind: 'grouping' }`; the admin history lists the five new change kinds. Customer bodies accept no grouping (`PATCH` refuses `groups`; a create body's keys are stripped as before); a customer draft edit keeps every paired line's group; resubmission copies none.
  - **One product on several lines.** A quote may hold one product and variant on several lines, in different groups or in one. Lines without an id pair with stored lines by group and quantity first (draft edits, API clients, revision comparisons); the customer comparison pairs revision lines one to one instead of by product, and an entry about a product on several lines names its group (`groupName`), as the admin history's line reference does. A `PATCH` line may carry `splitFromId`: a new line split off a stored line keeps its variant, packaging unit, proposal, note, currency and reference. The _Modify_ tab offers _Split line_; the create screen lets a product be added again and keys its price prefill by line.
  - **Read port.** `quoteRequestReadPort.listItems` answers lines in display order with `position` and `group`.
  - **PDF data.** The document data carries `groups` and each line's `groupId` / `position`, lines in display order; the quote PDF prints them as sections (see the document-sections changeset).
  - **Admin screens.** The detail _Modify_ tab and the create screen group lines with the line groups editor, with a summary per group; _Overview_ shows the groups read-only.
  - **Migration** `20261020T171341_quote_requests_quote_request_item_groups.ts` creates `quote_request_item_groups` and adds `quote_request_items.group_id` (on delete set null) and `position` (default 0, no backfill).
  - `mod-i18n`'s `core` bundle gains `rfq.detail.history.change.{group_added,group_removed,group_renamed,line_group,line_order}`, `rfq.detail.history.ungrouped` and `rfq.detail.history.lineInGroup` in English and Polish.

- 14bcf1d: Every consumer prices on price books (feature 160, D-287 P1), through the one batched resolution chain.

  - **carts** — `cart_items.price_source` (migration `…_carts_cart_items_price_source`) records which tier priced a line (`agreed | base | catalogue | buyer | sale`). `CartLinePricing.orderablePrices` drops the product's own price step, passes the variant, and stores the source.
  - **orders** — `order_items.price_source` (migration `…_orders_order_items_price_source`) is copied from the cart line at placement. The admin order preview and the external order intake price through `resolveLinePrices` instead of one `resolveLinePrice` per line; a line no price book prices is refused, with no `defaultPrice` fallback.
  - **organizations** — the effective price lists of an organization are its effective **price books**: `PriceListReadPort.listForOrganization({ organizationChain, customerGroupId })` answers the books whose audience holds the organization, an ancestor or its group, each with `reason` and `depth`. Old: `listActive()` plus `evaluateApplicationRule` per list. New: one `listForOrganization` call.
  - **product_feeds** — a feed pinned to a price book publishes that book's rows over the channel's catalogue price (`namedListPrices` takes the feed's `salesChannelId`); a product the book does not price is absent.
  - **search** — hits and suggestions price through the batched listing resolution; suggestions pass the request currency.
  - **quote_requests** — reference prices are resolved in the request's currency; the RFQ create prefill and the reference probe call `POST /api/v1/admin/price-books/resolve` instead of `GET /api/v1/admin/products/:id/resolved-price`.

- b0e1abd: A custom-field value that was not carried is recorded with the field's label, so its history line can name the field.

  - **`customFieldCarryPort`** names every skipped key with the **source** definition's label as
    it reads at that moment — `label: { labelDefault, labels }` — a `target_missing` skip
    included.
  - **Records keep the label.** The Order system note (`systemNote.skipped`), the Quote Request
    `custom-field-carry-skipped` event and its `custom_field_carry_skipped` history entry, and the
    Sales Opportunity audit member `customFieldCarry.skipped` store each skip's label next to its
    key and reason. It is a snapshot: renaming the field later does not change history. Skips
    recorded earlier have no label and read as before.
  - An administrator who cannot read custom-field definitions can now be shown which field was
    not carried and why. The values themselves stay visible only to readers with
    `custom_fields:read`.

- 9e0d759: A Quote Request created from a Sales Opportunity receives the Opportunity's carried custom-field values.

  - **`quoteRequestCustomFieldCarryPort`** (`CustomFieldCarryReceiverPort` from
    `@endora-commerce/contracts`) carries a Sales Opportunity's values into a Quote Request's
    **empty** fields in one `quote_request.custom_fields.carry` Command, attributed to the system.
    A value the request already holds is kept. A missing request and one of another Organization
    both answer `not-found`, and nothing is written; when nothing is carried and nothing skipped,
    no audit entry is written.
  - **History.** A value that cannot be carried is named in one `custom-field-carry-skipped` event
    (new value of the `qre_event_type_check` constraint, migration
    `Migration20261021T164808QuoteRequestsQuoteRequestEventCarrySkipped`), shown in
    `GET /api/v1/admin/quote-requests/:id/history` as a `custom_field_carry_skipped` entry with
    `customFieldCarry` (the source Opportunity and every skipped key with its reason). It is
    admin-only: buyer replies leave the event out.

- 56b075d: The _Place order_ action on an approved Quote Request in the Admin UI works. It posted to the storefront's `POST /api/v1/quote-requests/:id/convert-to-order`, which is customer-only: an administrator's session answered `401`, which the Admin UI reads as an expired session, so the operator was signed out — and an accepted call would have seeded the administrator's own basket.

  `@endora-commerce/mod-quote-requests` adds `POST /api/v1/admin/quote-requests/:id/prepare-customer-basket`, behind the module's `rfqs:handle` permission and the sales-representative scope of the other admin actions. It puts the approved request's lines into the basket of the customer who owns the request, at the agreed unit prices — replacing what that basket held, exactly as the customer's own conversion does and under the same rules — and records `quote_request.prepare_customer_basket` in the audit log. The customer completes the order at checkout. `@endora-commerce/contracts` exports its response schema, `adminPrepareCustomerBasketResponseSchema` (`cartId`, `customerAccountId`, `itemCount`).

  The Admin UI button calls it after a confirmation that names the replaced basket, and is labelled _Prepare the customer's basket_ (`@endora-commerce/mod-i18n`, English and Polish).

- e6f3a78: A quote line's unit prices keep four decimal places (owner ruling of 2026-10-25). `quote_request_items.desired_unit_price`, `agreed_unit_price` and `reference_unit_price` are `numeric(14,4)` (`Migration20261025T031736QuoteRequestsUnitPriceFourPlaces`, lossless). A typed desired or agreed price is stored as typed, up to four places (`unitPriceText` now writes four places; a fifth is refused with `400 UNIT_PRICE_PRECISION_EXCEEDED`), a reference price is the resolver's four-place amount, and a cart line's four-place price handed over on conversion is a valid reference. The quote document marks its unit prices (`listUnitPrice`, `proposedUnitPrice`, `unitPrice`, `unitGrossPrice`, `unitDiscount`) as unit prices, carried at four places and printed with their significant places; a line's discount is its list value less its net. The admin screens show unit prices by the same rule, take a typed price at four places, and value a line as its unit price × quantity rounded once.

### Patch Changes

- ee26beb: Documentation for custom-field list filters, in English and Polish.

  - `@endora-commerce/mod-custom-fields` ships its first documentation page: the records that take
    custom fields, creating and editing a field and the limits of editing, the _Use as list
    filter_ option, how each type filters, and the list APIs.
  - The `orders`, `quote_requests` and `crm` pages describe the custom-field filters on their admin
    lists. The `quote_requests` page also says that its fields follow the module's activation. The
    `crm` page explains how the Opportunities list's filters differ from the board's card-field
    filters.

- 8d62ff8: Documentation only (feature 160, FR-048): the module pages describe how prices are determined with price books.

  - `price_lists` ships three pages instead of one: _Price books_ (what a book is, base prices, the four resolution steps, the default precedence, variants, where prices appear, the demo's worked examples, permissions, known limitations and a migration note), _The price-book editor_ (every admin screen) and _Pricing for developers_ (data model, resolver, the batched read path, caching, the price surface, the admin and storefront API, the ports and the conversion from the old model).
  - The pages of `catalog`, `carts`, `orders`, `organizations`, `product_feeds`, `quick_order`, `quote_requests` and `search` describe their prices as resolved from price books, with no product-owned price and no fallback. No code changes.

- 87ac085: A price is rounded to two places the same way everywhere: half-up on its decimal digits.

  - **`@endora-commerce/contracts`.** New `roundAmountHalfUp(value: string | number): string` — an amount at two places, half-up on its decimal digits (half away from zero when negative). A number is read as the shortest decimal that round-trips it.
  - **`@endora-commerce/mod-carts`.** The basket line stores the resolver's four-place amount through `roundAmountHalfUp`, and the placement drift check (`storedPriceDiffers`) compares with it. `Number(amount).toFixed(2)` rounded the binary double, so a 9.0450 price was stored and charged as 9.04 while the card showed 9.05, and 1.0050 as 1.00 against 1.01.
  - **`@endora-commerce/mod-orders`.** The admin order preview rounds its line prices the same way.
  - **`@endora-commerce/mod-quote-requests`.** A quote line's stored reference price is rounded the same way.
  - **`@endora-commerce/mod-product-feeds`.** Feed prices (`123.45 PLN`) are rounded the same way.

- f367838: A resolver amount stays the decimal string `price_lists` answers with until it is rounded, and it is rounded only by the decimal helpers (`roundAmountHalfUp`, `grossAmountHalfUp`).

  - **`@endora-commerce/mod-product-feeds`.** The feed's price ports carry decimal strings: `NamedListPriceResolver` and `SelectionPricePort` answer `Map<string, string>` (was `Map<string, number>`), `AnonymousPriceResolver` answers `{ amount: string; isSale }`, `NamedListPriceResolvers.one` answers `string | null`, and `FeedItemPrice.net` / `.gross` are strings (`gross` already rounded to two places). A custom item-field resolver or a decoration of these ports reads strings now; the file's figures do not change.
  - **`@endora-commerce/mod-quote-requests`.** A quote line's reference price is rounded from the resolver's decimal string, not from a JS number; anything but a non-negative decimal stores no reference.
  - **`@endora-commerce/mod-comparisons`.** The comparison PDF, its document table block and the admin comparison screen write a price at two places, half-up: a price of 9.0450 was shown as `9.045 PLN`, and 1900 as `1900 PLN`.

- 93f873e: The admin quote request's Modify tab pre-fills an empty agreed unit price with the customer's current price rounded half-up on its decimal digits (`roundAmountHalfUp`), as a stored reference price is. It wrote `toFixed(2)` of the binary double, so a price of 9.0450 was offered as 9.04 and, once accepted, charged as 9.04 against the 9.05 the storefront shows. The current reference price the screen asks for is held at those two places too, and a price already defined on the request is written by the same rule.
- 6f1e0ec: Custom-field carry review fixes.

  - **`@endora-commerce/contracts`** — every string of `customFieldCarrySkipLabelSchema` is at most 200 characters (`CUSTOM_FIELD_CARRY_SKIP_LABEL_MAX`, new export); a longer `labelDefault` or per-locale label is refused.
  - **`@endora-commerce/mod-custom-fields`** — the carry port cuts a skip's label snapshot to that limit, since a definition's per-locale labels are not capped, so every skip it plans parses.
  - **`@endora-commerce/mod-quote-requests`** — the Opportunity → Quote Request carry takes the request's row `for update` and plans over the bag it re-reads under the lock, so an administrator's concurrent edit is never overwritten. A carry that fills a field still raises the request's `version`.

- cec838d: The quote request's _History_ tab renders the `custom_field_carry_skipped` entry: under its title, the sales opportunity the values came from and one line per key not carried, with the reason, in English and Polish. A reason the screen has no sentence for reads "the value could not be carried", never its code.
- f376a45: The admin quote request list's `totalAtAgreedPrice` and `totalAtCustomerPrice` are exact sums, through the customer list's helper `listTotal` (issue #417).
- d34d96c: Quote amounts are computed in exact decimal arithmetic (issue #417). The rules are unchanged.

  - **The quote document** (PDF lines and summary): a line's net, VAT and gross, the unit gross, the list value, the discounts and their percentage, and the summary's net, VAT (on the net total, at the quote's one rate) and gross are computed on decimals and rounded half-up once — 29.50 at 23 % printed a unit gross of 36.28, now 36.29.
  - **Typed unit prices** — an operator's `agreedUnitPrice` and a buyer's `desiredUnitPrice` — are stored half-up on their decimal digits (new `unitPriceText`); `toFixed(2)` stored 1.005 as 1.00.
  - **The admin screens**: the quote's net, VAT and gross (new `quoteTotals`, `quoteNet` in `admin/quote-totals.ts`), the section summaries and the reference difference are exact; 0.70 at 5 % showed a VAT of 0.03, now 0.04.

- 2b8bd26: The quote request list's `totalAtCustomerPrice` and `totalAtAgreedPrice` are exact sums (issue #417, review of PR #423): 3 × 9.05 was published as `27.150000000000002`, now `27.15`. A typed `desiredUnitPrice` (`createQuoteRequestLineSchema`) and `agreedUnitPrice` (`adminCreateQuoteRequestLineSchema`, `adminPatchQuoteRequestLineSchema`) with more than two decimal places is refused with `400 AMOUNT_PRECISION_EXCEEDED` (`@endora-commerce/contracts`).
- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
- Updated dependencies [291ec86]
- Updated dependencies [20af5d5]
- Updated dependencies [cf7a9c0]
- Updated dependencies [cf7a9c0]
- Updated dependencies [c8aa175]
- Updated dependencies [c8aa175]
- Updated dependencies [1284428]
- Updated dependencies [1df7a5e]
- Updated dependencies [14bcf1d]
- Updated dependencies [789f917]
- Updated dependencies [d231c48]
- Updated dependencies [e47b84b]
- Updated dependencies [9434cbc]
- Updated dependencies [87ac085]
- Updated dependencies [87f673d]
- Updated dependencies [ad341ed]
- Updated dependencies [e1b173f]
- Updated dependencies [ef1318e]
- Updated dependencies [f42bbaf]
- Updated dependencies [c781cd6]
- Updated dependencies [301a69f]
- Updated dependencies [1377dc8]
- Updated dependencies [af57b55]
- Updated dependencies [49d82dd]
- Updated dependencies [72f9cec]
- Updated dependencies [172597c]
- Updated dependencies [6f1e0ec]
- Updated dependencies [0d0a1c6]
- Updated dependencies [61a1188]
- Updated dependencies [56b075d]
- Updated dependencies [53e88c7]
- Updated dependencies [53e88c7]
- Updated dependencies [8e10ba1]
- Updated dependencies [eda7da8]
- Updated dependencies [359ee2b]
- Updated dependencies [8f0fd0e]
- Updated dependencies [cc98507]
- Updated dependencies [ced7b20]
- Updated dependencies [f3598cd]
- Updated dependencies [6177c81]
- Updated dependencies [2effab9]
- Updated dependencies [c8b20f6]
- Updated dependencies [29180cd]
- Updated dependencies [0f09369]
- Updated dependencies [52884d6]
- Updated dependencies [0071cd7]
- Updated dependencies [3e949eb]
- Updated dependencies [403ccc1]
- Updated dependencies [2b8bd26]
- Updated dependencies [8a2fc1b]
- Updated dependencies [ec14b96]
- Updated dependencies [a4cd906]
- Updated dependencies [3a9dc6e]
- Updated dependencies [5bddd11]
- Updated dependencies [5bddd11]
- Updated dependencies [4a05f32]
- Updated dependencies [a8919dc]
  - @endora-commerce/contracts@0.108.0
  - @endora-commerce/platform@0.108.0
  - @endora-commerce/admin-kit@0.108.0
  - @endora-commerce/page-builder-core@0.108.0
  - @endora-commerce/email-components@0.108.0

## 0.107.0

### Minor Changes

- 70bb5e5: Customer draft edits and seller revisions keep line data they used to drop.

  - **Behaviour change — at most 200 lines.** Customer create (`POST /api/v1/quote-requests`) and draft-edit (`PATCH /api/v1/quote-requests/:id`) bodies accept at most 200 lines; a longer list, accepted before, is now refused with `400` and nothing is written. A client that sends more must split the request.
  - **Customer draft edits** (`PATCH /api/v1/quote-requests/:id`) are refused only once an administrator has modified the request (`409 RFQ_NOT_DRAFT`); a customer — or an organization administrator editing a colleague's draft — may now edit a pending draft repeatedly. An edit stores each line's packaging unit as sent. The route is rate-limited to 30 edits per minute per quote request (`429` beyond).
  - **Seller revisions** (`PATCH /api/v1/admin/quote-requests/:id`) keep each surviving line's customer proposal, variant, line note, packaging unit and stored reference price unless the request changes them; `lineNote: null` clears a note. A line the seller adds has no packaging unit.
  - **New peer dependency: `@fastify/rate-limit` (`^10`)**, needed for the route's rate-limit configuration. The platform host already registers it.

- 70bb5e5: New `GET /api/v1/admin/quote-requests/:id/history` (gated by `rfqs:handle` and the sales-representative scope) and a rebuilt History tab on the admin quote-request screen. The stored events are turned into readable, translated entries: records of one decision are merged, every entry names the person who acted (an administrator by name and role, a customer user by name and e-mail, _System_ for expiry and completion), and a modification lists what changed against the previous revision — lines added and removed, quantity, agreed and proposed price, line note, header note and validity date. The reply reads the most recent 100 events and says `truncated: true` when older ones exist. Names are on the admin surface only.

  An admin modification that changes the offer's validity date now records it in the `modified` event's payload as `validity`, and the customer's event payloads may carry that one key.

- 70bb5e5: A per-customer **price negotiation lock**. An administrator decides whether customers may propose prices on quote requests — on the organization (allowed by default) and, as an override, on a customer account (_as organization_, _allowed_, _not allowed_). The effective value is the account's override, else the organization's value, else allowed.

  - **Admin API**: `GET` / `PUT /api/v1/admin/organizations/:id/quote-price-negotiation` and `GET` / `PUT /api/v1/admin/customers/:id/quote-price-negotiation`. Reading follows `customers:read`, writing needs `customers:manage`; a sales representative reaches only organizations they may see (`404` otherwise). Every change is an audited Command with the old and new value.
  - **Admin UI**: panels on the organization and customer screens, shown to roles with `customers:read`; the control is disabled without `customers:manage`. A role with `customers:manage` but not `customers:read` sees no panel.
  - **Storefront API**: `GET /api/v1/quote-requests/price-negotiation` answers the signed-in customer's own effective value (`{ priceProposalsAllowed }`) and nothing else.
  - **Enforcement**: a customer create or draft edit whose lines carry a proposed price — `0` included — while the request owner's value is _not allowed_ is refused with `422 RFQ_PRICE_PROPOSAL_NOT_ALLOWED` (translated) and writes nothing. The lock binds the request's **owner**, not the acting user: an organization administrator editing a colleague's draft is judged by the colleague's value. Cart conversion and resubmission carry no proposal and keep working. The seller's side and proposals already stored are not affected.
  - While the module is switched off, the panels, the routes and the enforcement are absent; stored values are kept and apply again when it is switched back on.

- 70bb5e5: Every quote line now stores a **reference price** — the net unit price, per base unit, that the request's customer would pay on a normal order on the request's sales channel — captured server-side on every customer write (storefront form, cart conversion, draft edit, resubmit, quick order, shopping list, order copy) and kept for the life of the request. The admin detail shows it per line beside the customer's proposal, their difference (amount and percentage) and the agreed price; a line with no stored reference shows the customer's current price on the request's channel, labelled as such. The Modify tab shows the same with a live difference, and prefills an empty agreed price with the customer's own price rather than the administrator's storefront price.

  - **The module now depends on `price_lists`** (manifest `dependencies`): the reference is resolved through its `buyerLinePricePort`. `price_lists` cannot be switched off, so no activation control is affected.
  - **For ERP and connector readers of `quoteRequestReadPort.listItems`: a line converted from a cart now has `desiredUnitPrice = null`.** The cart's unit price is its reference — read it from the new `referenceUnitPrice` / `referenceCurrency`.
  - **Customer list totals**: `totalAtCustomerPrice` is `null` unless every line carries a proposal, the rule the admin list already applied. A cart-converted request therefore shows no customer-price total until it is priced.
  - **Admin list totals**: the customer-price total no longer turns `null` at the seller's first revision — a revision now keeps each line's proposal.
  - **CRM opportunity value**: a cart-converted request with no agreed price is valued `0` (it used to be valued at the cart prices recorded as proposals); a revised line the customer left unpriced is valued at the proposal carried from the customer's last draft edit until sales sets an agreed price.
  - A client cannot supply a reference price: an unknown key in the customer body is stripped. A failure to resolve a price stores no reference and never blocks the request.

- 70bb5e5: **A sales representative outside a quote request's organization now gets `404`, not `403`, on every admin quote-request route** — the detail, the new history and every action — the same answer as for an id that does not exist, so the response no longer reveals that the request exists. A client that branched on `403` for "not yours" should treat `404` as that case.
- 05d0650: `quoteRequestReadPort` records now carry `salesChannelId`: the channel the quote request was
  raised on, or `null` for one created outside a channel-resolved request.
- bf9881f: Each module contributes its record type to admin global search (`@endora-commerce/mod-admin-search`).

  | Package              | Record type                           | Fields offered (default in bold)                                                 | Permission                             |
  | -------------------- | ------------------------------------- | -------------------------------------------------------------------------------- | -------------------------------------- |
  | `mod-orders`         | `orders.order`                        | **number**, **organizationName**, **customer**, billingCompanyName, billingTaxId | `orders:read`                          |
  | `mod-quote-requests` | `quote_requests.quote_request`        | **number**, **organizationName**, **customer**, customerNote                     | `rfqs:handle`                          |
  | `mod-crm`            | `crm.opportunity`                     | **number**, **title**, **organizationName**, description                         | `crm:read`                             |
  | `mod-organizations`  | `organizations.organization`          | **name**, **taxId**, legalName                                                   | `customers:read` or `customers:manage` |
  | `mod-customers`      | `customers.customer`                  | **email**, **name**                                                              | `customers:read`                       |
  | `mod-catalog`        | `catalog.product`, `catalog.category` | **sku**, **name**, slug, quickSearchAttributes; **name**, **slug**               | `catalog:read`                         |

  Every provider applies its own admin list's visibility: sales representatives see only their
  organizations' orders, quote requests, opportunities and customers; organizations follow the
  Organizations list, with a representative's assigned organizations ranked first. Each module declares
  a `contributes-to` edge on `adminSearchProviderRegistry`, so none of them depends on global search and
  none loses its switch. `mod-quote-requests`, `mod-organizations`, `mod-customers` and `mod-catalog`
  now declare `_i18n` in `dependencies` (status labels in the admin's language), and each module's
  bundle gains `adminSearch.*` keys in English and Polish.

- d571d8c: Quote request PDF: export and send to the customer (`specs/153-quote-request-pdf-template/`).

  - The module registers the _Quote request_ document type (`quote_requests.quote_request`,
    per-document selection) with four blocks (`QuoteHeader`, `QuoteParties`, `QuoteNotes`,
    `QuoteDetails`), every general-purpose block, the line collection `lines` (list price, discounts,
    net, VAT, gross, product attributes …) and a built-in layout in English and Polish.
  - The quote request screen offers **Export PDF** and **Send PDF to customer** in every state while
    document templates are switched on. The template chosen for a quote is remembered on it and
    audited (`quote_request.set_document_template`); the language is chosen in the dialog.
  - **Send PDF to customer** e-mails the PDF to up to five addresses (the requester preselected)
    through the new transactional e-mail `quote_request_pdf`, editable and switchable like every
    other, with an optional personal message; each send is audited
    (`quote_request.send_document`) and shown on the quote's History.
  - New admin routes under `/api/v1/admin/quote-requests/:id/`: `document-templates`,
    `document-template`, `pdf`, `pdf/send`; new error codes `QUOTE_REQUEST_PDF_TOO_LARGE`,
    `QUOTE_REQUEST_PDF_EMAIL_UNAVAILABLE`, `QUOTE_REQUEST_PDF_SEND_FAILED`.
  - Schema: `quote_requests.document_template_id` (nullable, no foreign key) and the `pdf-sent`
    event type. The module now depends on `transactional_emails`.

- b96321c: Saved views on the admin Quote Request list (#290).

  - The Quote Request list's toolbar carries the admin kit's saved-views control beside the column picker: a selector of the admin's own views and every shared view, _Save view_ and _Delete view_. A view is named, private or shared, and stores the list's visibility scope, organization, status selection, search text, sort and visible columns. Loading a view replaces all six and goes back to the first page; a status or column the list no longer offers is dropped, an empty column selection loads the default columns, an unknown sort loads _Newest_, and a view without a scope loads the viewer's default (_All_ for a platform admin, _My organizations_ otherwise). Any admin who can open the Quote Request list (`rfqs:handle`) can use it.
  - Loading a view never widens what the loader sees: the list request that follows is the loader's own, narrowed to the organizations they reach, and a saved `scope: 'mine'` means the loader's assignments. A view stores an organization by id only, and the list never shows the name of an organization the loader cannot see — a captured organization outside their scope shows as an id prefix and an empty list.
  - Four new routes, gated by `rfqs:handle` and by the module's presence: `GET` and `POST /api/v1/admin/quote-requests/list-views`, `PATCH` and `DELETE /api/v1/admin/quote-requests/list-views/{id}`. A view stores the list's filters, and optionally its sort (`{ field, dir }`) and visible columns; `null` for either means the list's default. `GET` returns the caller's own views and every shared view, ordered by name; every item carries `ownedByCaller` and `canModify`. Another admin's private view answers `404`; a shared view is modified or deleted only by its owner or a platform admin (any role except `sales_representative`), `403` otherwise. All four routes answer `401 UNAUTHORIZED` when no admin session resolves.
  - A `PATCH` that changes nothing — an empty body, or every value as already stored — writes nothing and logs nothing; it answers `200` with the current view. It is still refused (`403`/`404`) to a caller who may not modify the view.
  - `PATCH` and `DELETE` answer an `id` that is not a UUID with the same `404 NOT_FOUND` as a view that does not exist.
  - While `quote_requests` is switched off, all four routes answer `503 MODULE_DISABLED` exactly as the Quote Request list does; saved views are kept and are served again once the module is back.
  - Names are trimmed, 1–160 characters, without control or format characters. One admin cannot hold two views on the quote request list whose names differ only by letter case or surrounding spaces: `POST`, and a `PATCH` that changes the name, answer `409 RFQ_SAVED_VIEW_NAME_TAKEN` with a translated message (English and Polish). The rule binds the view's owner.
  - New table `quote_request_list_saved_views`, created by the migration `Migration20261014T173236QuoteRequestsQuoteRequestListSavedViews`, with a unique index on the owner and the lower-cased name.
  - When a platform admin changes or deletes another admin's view, the `quote_requests` module logs one `info` record (`event: 'saved_view.updated' | 'saved_view.deleted'`, `list`, `viewId`, `ownerAdminUserId`, `actorAdminUserId`).

  `@endora-commerce/contracts` gains the `ERROR_CODES.RFQ_SAVED_VIEW_NAME_TAKEN` member.

### Patch Changes

- b4fbb1c: **Create quote request** adds lines through **Browse products** — the admin kit's shared product
  browser, many products at once — and a quick search by name or SKU beside it; the per-row product
  search and **Add line** are gone. Draft and inactive products can be added; grouped and bundle
  parents are shown with a reason and cannot; a product already on the request is marked as already
  added. Each line shows name and SKU, an editable whole-number quantity (default 1), an editable
  agreed unit price and remove.

  The agreed unit price is prefilled from the customer's price lists through a queue with at most
  four requests in flight, and a response is applied only while it still answers the line's current
  product, quantity and customer. **A hand-typed agreed price is no longer overwritten** — before,
  changing the quantity or the customer replaced it. A prefilled price answers one quantity, so
  once the quantity is no longer a valid one that price is cleared and the line is marked. On a
  customer change every price not typed by hand is cleared and resolved again for the new
  customer, so it may become empty; lines added before a customer is chosen are prefilled once one
  with an organization is.

  **Incomplete lines block submit instead of being dropped**: a line with no agreed price or an
  invalid quantity is marked and the request cannot be sent until it is fixed or removed; every line
  on screen is sent. The running total counts the lines with both a valid quantity and a price.

  The `core` bundle gains `rfqCreate.items.browse`, `rfqCreate.items.quickSearch`,
  `rfqCreate.items.empty`, `rfqCreate.line.priceMissing` and `rfqCreate.line.quantityInvalid` in
  English and Polish, and loses `rfqCreate.addItem`, which nothing reads any more.

- 64aabf5: The customer draft-edit rate limit (`PATCH /api/v1/quote-requests/:id`, 30 edits per minute per quote request) is now counted after the customer guard and keyed on the customer as well as the request. An unauthenticated caller naming a request's id is answered `401` without consuming the owner's budget, and one customer's edits no longer spend another's. Only a well-formed request id enters the key; any other `:id` counts against one bucket per customer, so varying the path no longer mints a fresh budget.
- 34f97ae: Callers of the cart ports name the basket's sales channel (`specs/154-sales-channel-access/`):
  quick-order builds and one-click buy fill the basket of the request's channel (one-click now
  always places on that channel), converting an approved quote request seeds the basket of the
  request's channel (`RfqService.convertToOrder` takes the channel), and converting a shopping list
  fills the basket of the request's channel (`ShoppingListService.convertToCart` takes the channel
  as its fourth argument).
- 53b3482: The Quote Request expiry sweep holds each request to `quote_requests.expiry_days` resolved for its own sales channel. It read the default channel's value and applied it to requests of every channel, so a channel set to `0` was not exempt and a channel with its own number of days was held to the default's. A request with no channel is held to the default channel's value, as before, and the `expired` history entry records the value that applied.

  **On upgrading:** a channel that already has its own value starts following it on the sweep's first runs. A channel with a lower value than the default expires its backlog of requests that have been quiet that long, and a channel set to `0` stops expiring. Read the per-channel values of _Auto-expire pending after (days)_ before upgrading if that matters.

  `@endora-commerce/mod-settings`: the setting's help text says so in English and Polish.

- Updated dependencies [97d24cf]
- Updated dependencies [fcf4d09]
- Updated dependencies [09e72a3]
- Updated dependencies [70bb5e5]
- Updated dependencies [cd272e5]
- Updated dependencies [76f9757]
- Updated dependencies [05d0650]
- Updated dependencies [bf9881f]
- Updated dependencies [8397b0f]
- Updated dependencies [8397b0f]
- Updated dependencies [dd939be]
- Updated dependencies [dd939be]
- Updated dependencies [d571d8c]
- Updated dependencies [34f97ae]
- Updated dependencies [f61fea3]
- Updated dependencies [afaa86a]
- Updated dependencies [248a9df]
- Updated dependencies [248a9df]
- Updated dependencies [b8adc7f]
- Updated dependencies [86a88fd]
- Updated dependencies [cb098b7]
- Updated dependencies [3d5a203]
- Updated dependencies [2933bf0]
- Updated dependencies [edac0be]
- Updated dependencies [fe48d6d]
- Updated dependencies [a57515b]
- Updated dependencies [4f9daef]
- Updated dependencies [5865c59]
- Updated dependencies [7d2d00f]
- Updated dependencies [e9a92b9]
- Updated dependencies [d76291d]
- Updated dependencies [1525d86]
- Updated dependencies [ad55813]
- Updated dependencies [4e82450]
- Updated dependencies [ecd23de]
- Updated dependencies [0472475]
- Updated dependencies [dd9ab59]
- Updated dependencies [30c61d9]
- Updated dependencies [30c61d9]
- Updated dependencies [3acae57]
- Updated dependencies [b96321c]
- Updated dependencies [9d8f8c5]
  - @endora-commerce/admin-kit@0.107.0
  - @endora-commerce/contracts@0.107.0
  - @endora-commerce/platform@0.107.0
  - @endora-commerce/page-builder-core@0.107.0
  - @endora-commerce/email-components@0.107.0

## 0.106.0

### Patch Changes

- Updated dependencies [fc23f9e]
- Updated dependencies [4be4642]
- Updated dependencies [9dd3b81]
- Updated dependencies [be99bb5]
- Updated dependencies [ddc9382]
  - @endora-commerce/contracts@0.106.0
  - @endora-commerce/platform@0.106.0
  - @endora-commerce/admin-kit@0.106.0

## 0.105.0

### Minor Changes

- 31a2c0b: A custom field declares who reads its values, and customer-facing order and quote-request replies
  stop naming administrators. **Three breaking changes**, all described below.

  **Every custom-field definition has an `audience`: `customer` or `internal`.** Until now a
  definition had none, and whatever an administrator stored on an order or a quote request was
  answered to the customer (`GET /api/v1/orders`, `GET /api/v1/orders/:id`, the replies to placing
  and cancelling an order, `GET /api/v1/quote-requests/:id`) and to integrations
  (`/api/v1/external/orders`) as `customFieldValues`. An operator who modelled an internal note, a
  credit assessment or a risk flag as an order custom field was showing it to the buyer.

  - `internal` values are answered on admin routes only. `customer` values are also answered on
    the non-admin replies above. A stored value whose definition no longer exists is treated as
    internal. Admin replies are unchanged and carry every stored value.
  - **Existing definitions keep today's behaviour.** The migration
    `Migration20261010T090000CustomFieldsDefinitionAudience` adds
    `custom_field_definitions.audience` and sets every existing row to `customer`, so upgrading
    hides nothing. Review your definitions after upgrading and move to `internal` whatever was
    never meant to be shown.
  - **Breaking: a new definition is `internal` unless it says otherwise.**
    `POST /api/v1/admin/custom-fields/definitions` without `audience` used to create a field whose
    values the customer could read; it now creates one they cannot. Send `"audience": "customer"`
    to keep the old behaviour. `PATCH …/definitions/:id` accepts `audience` and leaves it alone
    when the key is absent. The same patch no longer resets a definition's `config` to `{}` when
    the body does not name it (`updateCustomFieldDefinitionSchema` carried the create default).
  - The definition screen (Custom Fields) shows the choice with an explanation, defaulting to
    internal, and lets the audience of an existing field be changed. Six keys join the module's
    `en` and `pl` bundles under `customFields.audience.*`.

  In `@endora-commerce/contracts`: new `customFieldAudienceSchema` / `CustomFieldAudience`;
  `customFieldDefinitionSchema` and `CustomFieldDefinitionRecord` gain a required `audience`;
  `createCustomFieldDefinitionSchema` defaults it to `internal`, so the inferred
  `CreateCustomFieldDefinitionRequest` — the input of `CustomFieldDefinitionApplyApi.applyCreate` —
  now requires it; and `CustomFieldValuePort` gains
  `projectForCustomer(entityType, bag)`, which returns only the keys a non-administrator may read.
  An implementation of that port must add the method. A host module that answers custom-field
  values to a non-administrator calls it in its serialiser; `mod-orders` and `mod-quote-requests`
  do. `mod-catalog` creates product attributes with `audience: 'customer'`; the audience is not
  consulted for product attributes, whose storefront visibility stays with the catalog's own flags.

  **Breaking: buyer-facing and external order replies no longer carry
  `placedOnBehalfByAdminUserId`.** It was the UUID of the administrator who placed the order for
  the customer, answered to the customer and to API-key callers. Those replies now carry
  `placedOnBehalf: boolean` instead. Admin order replies carry both. In `orderSchema`,
  `placedOnBehalf` is a new required key and `placedOnBehalfByAdminUserId` becomes optional
  (present on admin replies only). Replace `order.placedOnBehalfByAdminUserId !== null` with
  `order.placedOnBehalf` in a storefront or an integration; the reference storefront did not read
  the field.

  **Breaking: customer-facing replies carry no administrator identifier at all.** The same rule,
  applied to the other places it was broken:

  - Quote-request replies to a customer (`GET /api/v1/quote-requests/:id` and the replies to
    creating, patching, resubmitting a quote and to accepting or rejecting a revision) no longer
    carry `createdByAdminUserId` and `assignedAdminUserId`, and their `events[]` no longer carry
    `actorAdminUserId` (it was already always `null` there; the key is now absent).
    `actorRoleLabel` still says who acted.
  - Order-comment replies to a customer (`GET` and `POST /api/v1/orders/:id/comments`) no longer
    carry `authorAdminUserId`. A comment whose `authorCustomerAccountId` is `null` was written by
    staff.

  Admin replies are unchanged. In `quoteRequestSchema`, `quoteRequestEventSchema` and
  `orderCommentSchema` those four keys become optional (present on admin replies only). No boolean
  replaces them: the reference storefront declared the fields and read none of them.

  **Re-creating a deleted field.** Deleting a definition keeps its stored values. A
  `POST …/definitions` with `audience: "customer"` for a key that still has stored values is now
  refused with `409 CUSTOM_FIELD_DEFINITION_INVALID`, because it would answer those old values to
  customers at once. Create the field as `internal`, then change its audience. Product attributes
  (created through the catalog) are not affected.

  The definitions cache no longer stores a list that was read before an invalidation and arrived
  after it. A change of audience still takes up to 5 seconds to reach an API process that missed
  the invalidation message; the docs page says so.

  In `mod-orders`, `serializeOrder` is replaced by `serializeOrderForAdmin` and
  `serializeOrderForCustomer` (internal to the module).

- fe96d30: The Quote Request expiry sweep runs. Until now nothing called it.

  `RfqExpiryWorker.sweep()` was built, exposed on the module's handle and documented as running every
  30 minutes, and no scheduler, timer or command ever reached it. With `quote_requests.expiry_days`
  set, a Pending or Created from admin Quote Request never became `Expired`, nobody was told, and
  `rfq.expired.v1` was never emitted.

  **This changes what a running instance does.** The module now installs a BullMQ Job Scheduler on the
  queue `quote_requests.expiry.sweep` and a consumer for it, in every process that consumes queues.
  It fires every 30 minutes and stops with the module.

  **Which requests it expires.** `quote_requests.expiry_days = 0`, the default, disables the sweep.
  Otherwise a request is expired when all three hold:

  - it is still `Pending` or `Created from admin`;
  - nothing has been added to its history for `expiry_days` — the clock is the request's latest
    history entry, so a submission, an edit, a revision or a note restarts it, and the customer merely
    opening the request, or an assignment, does not;
  - **it carries no offer that is still valid**: when the seller dated an offer (`expiresAt`), that
    date wins, and the request is never expired by inactivity while the date is ahead. The sweep does
    not expire a request because its validity date passed; that date is enforced on accept and
    convert, as before.

  **Turning the setting on expires the backlog — read this before upgrading or changing it.** The rule
  applies to everything that is open, not from the day it is set. Moving `expiry_days` from `0` to
  `N`, or lowering it, expires over the next ticks every open request that has been inactive for more
  than `N` days. Releases up to 0.104.0 never ran the sweep, so an instance that already has the
  setting set meets the same backlog on the first ticks after this upgrade:

  - they all become `Expired`, get their `expired` history entry, and `rfq.expired.v1` is emitted for
    each;
  - **no notification record is written for a request that became due more than 24 hours before the
    tick that reached it.** A property of every run, not of the first one;
  - at most 500 requests are expired per tick, oldest first.

  Set `quote_requests.expiry_days` to `0` before upgrading to review the open requests first. The
  sweep reads the value of the default sales channel and applies it to requests of every channel; a
  channel set to `0` is not exempt.

  **The sweep and an answer are mutually exclusive.** A buyer's accept or decline, a customer's edit,
  and a seller's approve, revise, cancel or assign now take the request's row and check its `version`
  before writing; the sweep skips a request that is held. A transition that loses to the sweep — or
  to any other concurrent transition — is refused with `409 VERSION_CONFLICT`, where it used to
  succeed and overwrite. Before this, an accept racing the sweep answered `200` and left a request
  `Approved` with `expiredAt` set and an `rfq.expired.v1` announced for it.

  Also fixed in the sweep itself:

  - **A request that fails is retried later, not first.** The worker process leaves a request whose
    expiry failed alone for two hours, so requests that keep failing cannot be the head of every
    batch.
  - **A failure no longer loses events.** The pass flushed every due request to `Expired` and then
    walked them; a throw on the second of three left three requests `Expired`, one announced, and
    nothing for the next pass to find. Each request is now one transaction — status, history row and
    notification rows together — and its event is emitted after that transaction commits. A request
    that fails stays due for the next tick and does not stop the others.
  - **`rfq.expired.v1` carries `organizationId`**, the Organization the request belongs to. An
    additive field.
  - **An idle tick writes no audit row.** The tick asks whether anything is due before it enters its
    system scope.

  `RfqExpiryWorker.sweep()` now resolves to `{ expiredCount, failedCount,
notificationsSuppressedCount, reachedBatchLimit }`; `expiredCount` is unchanged in meaning.
  `RfqEventService.append` and `RfqNotificationService.enqueue` accept an optional transactional
  EntityManager.

- 602e5ba: Six more events are delivered to webhooks: three product events, two quote-request events and the
  credit-limit adjustment.

  They were emitted on the in-process event bus and delivered to nobody. Each is now offered on the
  Webhooks screen, accepted by the API and delivered, while the module that owns it is present:

  | Event                      | Owner            | Payload, beside `eventId` and `occurredAt`                      |
  | -------------------------- | ---------------- | --------------------------------------------------------------- |
  | `product.created.v1`       | `catalog`        | `productId`, `sku`                                              |
  | `product.updated.v1`       | `catalog`        | `productId`, `changedFields` (field names only)                 |
  | `product.archived.v1`      | `catalog`        | `productId`                                                     |
  | `rfq.created.v1`           | `quote_requests` | `rfqId`, `organizationId`                                       |
  | `rfq.expired.v1`           | `quote_requests` | `rfqId`, `organizationId`                                       |
  | `credit_limit.adjusted.v1` | `credit_limits`  | `organizationId`, `amount` (the granted limit after the change) |

  **The owning module offers its own events.** `catalog`, `quote_requests` and `credit_limits` push
  their event names into `webhooks`' `webhookEventRegistry` from a boot hook and declare the edge as
  `contributes-to` — the mechanism `crm` already uses. `webhooks` names none of them, and its two
  built-in types are unchanged. With `quote_requests` or `credit_limits` switched off, their types are
  not offered and a new subscription to them is refused; stored subscriptions are kept and receive
  nothing until the module is back.

  **Who receives them.** Product events carry no `organizationId`, so they reach platform-wide
  subscriptions only. Quote-request and credit-limit events reach platform-wide subscriptions and the
  subscriptions bound to that Organization, never one bound to another.

  **The payloads are published contracts.** `@endora-commerce/contracts` exports a strict schema for
  each — `CATALOG_WEBHOOK_EVENT_SCHEMAS`, `QUOTE_REQUEST_WEBHOOK_EVENT_SCHEMAS`,
  `CREDIT_LIMIT_WEBHOOK_EVENT_SCHEMAS` — with the matching `*_WEBHOOK_EVENT_TYPES` and
  `*_WEBHOOK_EVENTS` constants and one `…EventV1Schema` and type per event.

  Three changes of behaviour in the owning modules:

  - **`catalog` now emits `product.archived.v1` when a product's status moves to `inactive`.** The
    event was emitted only by a deprecated method nothing called, so no path an administrator, an
    import or a PIM synchronisation takes ever announced it. It is emitted once per transition, after
    the `product.updated.v1` of the same write, on every update path. A subscriber on the in-process
    bus — the search indexer removes the product from the index on it — now receives it. The
    archiving write waits for the subscribers of both events before it returns, so a reactivation
    that follows at once cannot be undone by a removal still on its way; on the unaudited update
    path (the API-key upsert, a bulk edit) that makes an archiving write as slow as its subscribers,
    where it used to return without waiting.
  - **`rfq.expired.v1` carries `organizationId`.** Without it the event could reach no subscription
    bound to an Organization. An additive field.
  - **`CreditLimitService` constructed without a Command Bus emits `credit_limit.adjusted.v1` after
    its transaction has committed**, not from inside it, so an adjustment whose commit fails is not
    announced. The composed module always has a Command Bus and was not affected.

  **A contributed event type is delivered only while its owner is present.** `webhooks` asked for
  its own presence before delivering and not for the contributing module's, so an event carrying the
  name of a switched-off module was still delivered to the subscriptions stored for it. The bridge
  now asks per event, for every contributed type — the `crm` ones included. The two built-in order
  events are unaffected.

  Not delivered, and documented as such: a product being deleted (`product.deleted.v1` stays
  in-process), and a product being reactivated (there is no un-archive event; it shows as `status` in
  `changedFields`). `rfq.expired.v1` is sent only by the quote-request expiry sweep, so it occurs
  only on an instance where that sweep runs.

  **Volume.** Nothing is batched: a bulk edit, an import or a PIM synchronisation writes products one
  by one, so a subscription to `product.updated.v1` receives one delivery per product written. An
  event type no subscription names enqueues nothing.

### Patch Changes

- Updated dependencies [18ae962]
- Updated dependencies [1190180]
- Updated dependencies [a65b215]
- Updated dependencies [9260c36]
- Updated dependencies [3383720]
- Updated dependencies [202f0d9]
- Updated dependencies [0184be5]
- Updated dependencies [560f2e3]
- Updated dependencies [60cfd18]
- Updated dependencies [79bd849]
- Updated dependencies [31a2c0b]
- Updated dependencies [266cd38]
- Updated dependencies [bdb823b]
- Updated dependencies [8d4440f]
- Updated dependencies [8ca54eb]
- Updated dependencies [6b2ba06]
- Updated dependencies [be5b3ce]
- Updated dependencies [82ca6dd]
- Updated dependencies [38e8818]
- Updated dependencies [335750c]
- Updated dependencies [602e5ba]
- Updated dependencies [8ee69de]
  - @endora-commerce/contracts@0.105.0
  - @endora-commerce/platform@0.105.0
  - @endora-commerce/admin-kit@0.105.0

## 0.104.0

### Minor Changes

- 32775d5: Two additive seams for other modules; an instance in which nobody uses them behaves as before.

  - **A new in-process event, `rfq.created_by_admin.v1`** (`rfqId`, `organizationId`,
    `adminUserId`, `origin | null`), emitted once per quote request created through
    `POST /api/v1/admin/quote-requests`, which accepts an optional opaque `origin: { type, id }`
    and hands it on unread. `rfq.created.v1` is still emitted for a customer's own submission
    only, so nothing that listens to it starts seeing requests an administrator prepared.
  - **The create screen (`/quote-requests/new`) can be opened by another screen**: it reads
    `originType`, `originId`, `organizationId`, `customerAccountId` and `returnTo` from its query
    string. Opened without them it behaves as before.
  - **A new admin zone, `quote_request.detail.after`**, mounted once at the end of a quote
    request's screen with `{ quoteRequestId }`. The module names no contributor; with nothing
    contributed the screen is unchanged.

- 85793d6: A quote request that a customer orders is now completed by that order.

  `POST /api/v1/quote-requests/:id/convert-to-order` has always seeded the basket at the agreed
  prices; it now also marks the basket with the quote request, so the order placed from it
  records `sourceQuoteRequestId` (see `@endora-commerce/mod-orders`). The module's existing
  `order.created.v1` subscriber — which sets `Completed`, `converted_order_id` and sends the
  `completed` notification — had nothing to react to until now, so **on upgrade, accepted quote
  requests start being completed when they are ordered, and a completed one can no longer be
  converted a second time** (`409 RFQ_NOT_QUOTED`). Quote requests ordered before the upgrade
  stay `Approved`; nothing is backfilled.

  Two changes to that subscriber:

  - It waits for the order's commit. The event is announced from inside the placing
    transaction, so the order is sometimes not readable yet; the subscriber now looks again —
    off the event bus, for a little over two seconds — instead of giving up at the first read.
    An order that is still not readable after the last look is **logged at `warn`**, naming the
    order: almost always a placement that rolled back, and otherwise an order whose quote request
    was left `Approved`.
  - It never completes a quote request for an order of another organization.

  **Breaking for anyone composing `quoteRequestsModule(...)` by hand**: `QuoteRequestsModuleOptions`
  gains two required members, `deferAfterCommit(work)` and `isStillPresent()`. The packaged
  composition (`registerModule`) supplies both.

  The response of `convert-to-order` is unchanged, and so is every other route.

### Patch Changes

- 8820b6f: **A quote request is accepted, approved and ordered only once the seller has priced it.**

  A quote line is sold at the unit price the seller agreed, and a line the seller has not priced has
  no price at all. Three operations now hold that rule, and each answers `409` when it is not met:

  - `POST /api/v1/quote-requests/:id/accept-revision` answers `RFQ_NOT_QUOTED` when the seller has
    made no offer to accept — the request is neither `Created from admin` nor awaiting the customer's
    acceptance of a seller revision — and `QUOTE_INCOMPLETE` when the seller's offer leaves a line
    without an agreed unit price.
  - `POST /api/v1/admin/quote-requests/:id/approve` answers `QUOTE_INCOMPLETE` while any line has no
    agreed unit price. An operator who wants to approve a request as the customer raised it prices
    every line first (`PATCH /api/v1/admin/quote-requests/:id`), then approves.
  - `POST /api/v1/quote-requests/:id/convert-to-order` answers `QUOTE_INCOMPLETE` while any line has
    no agreed unit price, whichever way the request came to be approved.

  `QUOTE_INCOMPLETE` was already one of the module's declared error codes and nothing raised it; it
  and `RFQ_NOT_QUOTED` now carry a real sentence in English and Polish in place of the generated
  placeholder.

  What an instance should expect:

  - The rules are about a **missing** price. An agreed unit price of exactly `0` that an operator
    entered is an agreed price like any other, and such a request is accepted, approved and ordered
    as before.
  - `reject-revision` is unchanged: a customer can still withdraw a request the seller has not
    answered.
  - **A request that is already `Approved` with an unpriced line can no longer be converted into an
    order — that is intended.** Its lines cannot be edited in that status, so the way forward is
    `resubmit`, which raises a new request for the seller to price. To find them:

    ```sql
    select distinct qr.id, qr.business_id
      from quote_requests qr
      join quote_request_items it on it.quote_request_id = qr.id
     where qr.status = 'Approved' and it.agreed_unit_price is null;
    ```

  - Orders already placed are not touched. An order placed from such a request before this release
    carries the unit price it was placed at; the same query with `qr.status = 'Completed'` lists the
    requests to review.

- Updated dependencies [32775d5]
- Updated dependencies [2f95785]
- Updated dependencies [32775d5]
- Updated dependencies [dbf6778]
- Updated dependencies [2d39d97]
- Updated dependencies [fcf6daa]
- Updated dependencies [5e2ade8]
- Updated dependencies [85793d6]
- Updated dependencies [d5ab69f]
- Updated dependencies [32775d5]
- Updated dependencies [f02494f]
- Updated dependencies [7af6470]
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/platform@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Patch Changes

- Updated dependencies [d0e76fd]
- Updated dependencies [d0e76fd]
- Updated dependencies [08192f0]
- Updated dependencies [f052b7f]
- Updated dependencies [2b339d3]
- Updated dependencies [9eb7ed9]
- Updated dependencies [11c0962]
  - @endora-commerce/admin-kit@0.103.0
  - @endora-commerce/contracts@0.103.0
  - @endora-commerce/platform@0.103.0

## 0.102.0

### Patch Changes

- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/admin-kit@0.101.1
  - @endora-commerce/contracts@0.101.1

## 0.101.0

### Patch Changes

- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1

## 0.11.7

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.11.6

### Patch Changes

- Updated dependencies [0af8db8]
- Updated dependencies [7b1f09e]
- Updated dependencies [8418b7d]
- Updated dependencies [a12d4bf]
- Updated dependencies [6738f35]
- Updated dependencies [9ef7f4b]
- Updated dependencies [1b3fb93]
  - @endora-commerce/contracts@0.17.0
  - @endora-commerce/admin-kit@0.9.7
  - @endora-commerce/platform@0.13.3

## 0.11.5

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.11.4

### Patch Changes

- 32fdf20: The `LICENSE` file in each package now names the copyright holder as Endora sp. z o.o.

  The MIT licence text is unchanged; only its copyright line moves from `Copyright (c) 2026 Endora`
  to `Copyright (c) 2026 Endora sp. z o.o.`, the registered legal entity. Nothing a package exports,
  declares or depends on changes. `@endora-commerce/contracts` and
  `@endora-commerce/mod-invoice-ledger` also carry a one-sentence rewording in an already-published
  `CHANGELOG.md` entry, with no change to what that entry says about the code.

- Updated dependencies [43f445d]
- Updated dependencies [b9c6686]
- Updated dependencies [f89d305]
- Updated dependencies [32fdf20]
- Updated dependencies [07f1e8c]
- Updated dependencies [67dfca3]
- Updated dependencies [f89d305]
- Updated dependencies [7392332]
  - @endora-commerce/contracts@0.15.0
  - @endora-commerce/admin-kit@0.9.5
  - @endora-commerce/platform@0.13.1

## 0.11.3

### Patch Changes

- Updated dependencies [d5778af]
- Updated dependencies [e267293]
- Updated dependencies [d6bfea0]
- Updated dependencies [8a05249]
- Updated dependencies [e67a074]
- Updated dependencies [b3b4286]
  - @endora-commerce/contracts@0.14.0
  - @endora-commerce/platform@0.13.0
  - @endora-commerce/admin-kit@0.9.4

## 0.11.2

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3

## 0.11.1

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2

## 0.11.0

### Minor Changes

- 6b2ed26: `QuoteRequestReadPort` gains `findByBusinessId(businessId)`, answering the quote carrying a
  human-facing business id or `null`.

  It exists because `comarch_xl` needs it: an ERP offer names the quote it answers by the
  reference a person read off the document, never by the uuid. The connector had been reading
  `quote_requests` with a raw `select`, which crosses the module boundary without any
  specifier naming it and keeps returning rows after an operator has switched
  `quote_requests` off. Consumers resolve it through the container name
  `quoteRequestReadPort`, as they do the other three methods.

### Patch Changes

- 8f61a6b: Every published package now ships its own `LICENSE` and `README.md`.

  npm force-includes a file named `LICENSE` into the tarball exactly as it does `README.md`,
  whatever `files` says, so the text has to be in the package directory and not only at the
  repository root — `LICENSE-COMMERCIAL.md` states that rule and, until this release, no package
  obeyed it. Measured on `master`: **0** of the 82 publishable packages carried a `LICENSE` and
  **14** carried a `README.md`, so every tarball shipped without licence text and 68 registry
  pages would have rendered empty.

  Both files are **generated**, by `pnpm --filter backend run manifests:generate`, and refused
  when stale by `manifests:check` in the `quality` job:
  - the `LICENSE` is the repository's root `LICENSE`, copied verbatim — the same single source
    the `license: MIT` field is already rendered from. A package that declares a licence of its
    own in the `SEE LICENSE IN <file>` form is skipped and keeps the file it names.
  - the `README.md` is rendered from what the package's own manifest declares: its description,
    its module id where it has one, every published subpath with what that layer holds, its peer
    dependencies with the optional ones marked, the locales its `i18n/` carries and what the
    tarball ships. A `README.md` **without** the generated marker on its first line is a human's
    and is never rewritten — the fourteen that existed are untouched.

  Five module packages also get their npm description back. `@endora-commerce/mod-blog`,
  `mod-credit-limits`, `mod-dhl-parcel`, `mod-google-analytics` and `mod-quote-requests` carried
  the note written when they were moved out of `backend/src/modules` — _"the first module to
  leave backend/src/modules … the manifest id stays identity of record"_ — as the sentence a
  registry shows under the package name. Each now carries the sentence its own module manifest
  declares, which is where `descriptionFor` seeds one from in the first place.

  No API changes, no new dependency, no behaviour change: what moves is what the tarball carries
  and what a package page says.

- Updated dependencies [4915024]
- Updated dependencies [8f61a6b]
- Updated dependencies [6b2ed26]
- Updated dependencies [55fc950]
  - @endora-commerce/contracts@0.12.0
  - @endora-commerce/admin-kit@0.9.1
  - @endora-commerce/platform@0.11.1

## 0.10.0

### Minor Changes

- 0eeb9b5: Require Node >= 22.18.0.

  The previous floor was 22.17.0, which MikroORM 7 sets. 22.18.0 is the first release that
  strips TypeScript types without a flag, and that is what loads a deployment's overlay module:
  in a scaffolded instance `apps/` is outside every compiled member, so the unit the platform
  `import()`s is the client's own `.ts`. On 22.17.x that import throws
  `ERR_UNKNOWN_FILE_EXTENSION` and the process dies before it listens. Emitting a `.js` beside
  the client's source was measured and refused — the overlay loader resolves `.js` before `.ts`
  while the divergence derivation admits both, so the sibling doubles every seam site in the
  report.

  Derived by probing 22.17.0, 22.17.1, 22.18.0 and 22.19.0 against a `.ts` module imported with
  no flag; 22.18.0 is the lowest that loads it.

  If you run 22.17.x, upgrade to 22.18 or later. Nothing else in these packages changed.

### Patch Changes

- Updated dependencies [c7b3512]
- Updated dependencies [c9a64de]
- Updated dependencies [0eeb9b5]
  - @endora-commerce/platform@0.11.0
  - @endora-commerce/admin-kit@0.9.0
  - @endora-commerce/contracts@0.11.0

## 0.9.1

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2

## 0.9.0

### Minor Changes

- 6c8d958: Eight migration statements move to the module whose dependency closure guarantees the table they
  name (D-226, `specs/120-migration-closure-bridge-ownership/` Phase 3).

  A migration may name a table only if its own module creates it, a module in its transitive manifest
  `dependencies` closure creates it, or the platform creates it. Where that did not hold, an instance
  that omitted the creating module could not migrate a fresh database at all — the failure this rule
  was ruled from was `relation "cms_pages" does not exist`.

  **No class is renamed and no stamp moves.** `mikro_orm_migrations` persists the migration class name
  and holds no checksum (measured on `@mikro-orm/migrations@6.6.13`), so a database that has applied
  one of the reduced bodies is offered nothing from it. What an upgrading consumer receives is the
  five new migrations below, each written idempotently, each a no-op against a database that already
  has the object and the real change against a fresh one. Measured on a database migrated at the
  previous revision: exactly five pending, every table's `pg_class` OID unchanged after applying
  them, and the resulting schema byte-identical to the previous revision's fresh schema.

  **`@endora-commerce/platform`** — two frozen bodies lose statements they could never have been
  ordered for, the platform declaring no dependencies and so never being orderable after a module's
  table. `Migration20260430T170044CoreSalesChannelsPromote` no longer adds `quote_requests.sales_channel_id`,
  its foreign key or its index. `Migration20260717T134752CoreTenantScopeIndexes` is now **empty** —
  all three of its indexes were on module-owned tables — and the class stays, because its name is on
  `BASELINE_MIGRATIONS` and removing it would move seventy frozen positions.

  **`@endora-commerce/mod-quote-requests`** — new `Migration20260912T125614QuoteRequestsQuoteRequestChannelAttribution`:
  the `sales_channel_id` column, its `ON DELETE RESTRICT` foreign key and its index, `add column if not exists`
  with the constraint add guarded by a `pg_constraint` probe. The column is still NULLABLE.

  **`@endora-commerce/mod-analytics`** — new `Migration20260912T125655AnalyticsEventsTenantScopeIndexes`:
  the two tenant-key indexes on `analytics_events`, verbatim and `if not exists`.

  **`@endora-commerce/mod-newsletter`** — new `Migration20260912T125702NewsletterSubscriberTenantScopeIndex`:
  the tenant-key index on `newsletter_subscribers.customer_account_id`, verbatim and `if not exists`.

  **`@endora-commerce/mod-cms`** — new `Migration20260912T125709CmsPageBodyAssetRefIndex`: the GIN
  index on `cms_pages.body`. It exists for `assets_library`' reference-protection scan and now lives
  with the table it is on; `cms` declares `assets_library` and not the other way round, so this is the
  only direction in which the closure holds.

  **`@endora-commerce/mod-assets-library`** — `Migration20260505T102206AssetsLibraryInit` no longer
  creates that index. An instance installing this package without `cms` no longer carries a migration
  that indexes a table nothing builds.

  **`@endora-commerce/mod-inventory`** — new `Migration20260912T125716InventoryOrganizationWarehouses`:
  the `organization_warehouses` bridge, `create table if not exists`, verbatim columns, primary key and
  both foreign keys. This is D-226's bridge rule one namespace over — an always-present near side
  (`organizations`) and a switchable far side — and it has a visible consequence:
  `module:uninstall --hard inventory` now reverts this table, a hard uninstall reverting by registry
  module id.

  **`@endora-commerce/mod-organizations`** — `Migration20260611T140349OrganizationsConsolidation` no
  longer creates `organization_warehouses`. Its `warehouses` foreign key named a table this module
  neither owns nor declares, and could not declare: `inventory` already declares `organizations`.

- 8e86e55: Eleven container names a module read and nothing defaulted are now defaulted by
  the module that reads them, so a composition that contributes nothing can
  resolve every one of them.

  `@endora-commerce/platform` — `composeApp` registers two more names:
  `customerOrganizationIdResolver`, the tenth actor-shaped name, whose value
  expression reads `request.actor` and nothing else; and `newsletterTokenSecret`,
  the resolved `NEWSLETTER_TOKEN_SECRET`.

  `@endora-commerce/mod-newsletter` — `newsletterModule`'s `defaultChannelId`
  option becomes `resolveDefaultChannelId: () => Promise<string | null>`. A
  consumer composing the module through `registerModule` is unaffected; a consumer
  calling `newsletterModule` directly passes `async () => null` where it passed
  `null`. The `NewsletterBridge` interface is removed — the module reads its nine
  members itself.

  `mod-catalog`, `mod-customers`, `mod-ksef`, `mod-orders`, `mod-quote-requests` —
  each registers the names it reads. No published shape changes; a composition
  that contributes one of them still overrides the default, which is what the
  contribution window is for.

  `mod-catalog`, `mod-customers` and `mod-orders` declare new manifest edges for
  ports they now resolve themselves: `catalog` -> `search:searchReindexPort`,
  `customers` -> `admin_roles`, `orders` -> `admin_users` and `admin_roles`. Every
  one of those owners declares `activation.nonDeactivatable`, so no operator loses
  an activation control.

### Patch Changes

- Updated dependencies [10a17f0]
- Updated dependencies [471defd]
- Updated dependencies [e6f053a]
- Updated dependencies [6c8d958]
- Updated dependencies [30430d1]
- Updated dependencies [6bd9ae9]
- Updated dependencies [c1d281f]
- Updated dependencies [bd596a9]
- Updated dependencies [def780b]
- Updated dependencies [97f9233]
- Updated dependencies [8e86e55]
- Updated dependencies [2fe0b8d]
- Updated dependencies [ee80d6b]
- Updated dependencies [52c2bfd]
  - @endora-commerce/platform@0.9.0
  - @endora-commerce/contracts@0.9.0
  - @endora-commerce/admin-kit@0.8.1

## 0.8.0

### Minor Changes

- e27bf6c: Every package that ships scannable UI now publishes its own Tailwind `@source`
  declarations at a new `./tailwind.css` subpath.

  A host compiling this package's utility classes no longer has to know where the
  package's sources are. Import the subpath from the stylesheet that builds your
  admin, and the package names its own layers:

  ```css
  @import 'tailwindcss';
  @import '@endora-commerce/mod-blog/tailwind.css';
  ```

  `@source` resolves relative to the stylesheet that declares it, so the paths hold
  wherever the package is installed. The file is generated from the package's layer
  inventory, ships in the tarball beside `package.json`, and its `dist` line is the one
  that matters to you — the `src` line beside it is inert in a published package and
  exists so that a checkout of this repository keeps scanning source in `dev`.

  **Nothing is removed or renamed**: every existing subpath resolves exactly as before.
  What is new is the obligation on the _host_ side, and it is a build error rather than a
  silent one. Before this, a host reached these packages with a glob over the monorepo
  (`@source "../../packages/**"`), which named a directory no installed tree has —
  and Tailwind reports nothing at all about a source that matches nothing, so such a host
  built green and rendered every screen unstyled. A host that now names a package that is
  not installed gets `Can't resolve`, and one whose tarball omits the file gets
  `ERR_PACKAGE_PATH_NOT_EXPORTED`.

  `@endora-commerce/cms-components` deliberately does **not** publish this subpath. It
  ships a finished, prefixed stylesheet at `./styles.css` and must not also be scanned by
  its host.

### Patch Changes

- Updated dependencies [16a9a6d]
- Updated dependencies [5394b8f]
- Updated dependencies [0c9a799]
- Updated dependencies [e20276c]
- Updated dependencies [9f7591b]
- Updated dependencies [142fcdd]
- Updated dependencies [eb01958]
- Updated dependencies [4eeb5cd]
- Updated dependencies [a6a9d30]
- Updated dependencies [016524f]
- Updated dependencies [fb2659a]
- Updated dependencies [9eb0cb6]
- Updated dependencies [7e80824]
- Updated dependencies [e1748da]
- Updated dependencies [ca43192]
- Updated dependencies [fd7db00]
- Updated dependencies [6521134]
- Updated dependencies [089d2d4]
- Updated dependencies [e83be80]
- Updated dependencies [74a4797]
- Updated dependencies [9a5d4d2]
- Updated dependencies [a655909]
- Updated dependencies [1beac89]
- Updated dependencies [7fb0567]
- Updated dependencies [304f6d8]
- Updated dependencies [db1ec0b]
- Updated dependencies [f7147b0]
- Updated dependencies [72013ed]
- Updated dependencies [e27bf6c]
- Updated dependencies [ec09593]
- Updated dependencies [dcface9]
- Updated dependencies [40e6e96]
- Updated dependencies [d321c67]
- Updated dependencies [03dec57]
- Updated dependencies [8249bb7]
- Updated dependencies [5ba2e97]
- Updated dependencies [0222f04]
- Updated dependencies [0ab2044]
  - @endora-commerce/admin-kit@0.8.0
  - @endora-commerce/contracts@0.8.0
  - @endora-commerce/platform@0.8.0

## 0.7.0

### Minor Changes

- a28c796: `invoices`, `ksef` and `quote_requests` ship their admin surfaces, and the first zone whose
  host is a module package.

  **New `./admin` subpath on three packages.** `@endora-commerce/mod-invoices`,
  `@endora-commerce/mod-ksef` and `@endora-commerce/mod-quote-requests` each export
  `contributions` — an `AdminContributions` object — from `@endora-commerce/mod-<id>/admin`, and
  nothing else. Eight routes and three sidebar entries between them, all at the paths and codes
  the hand-written host registrations carried:
  - `mod-invoices` — `/invoices` (the landing route), `/invoices/templates`,
    `/invoices/templates/:id` and `/invoices/:id`, all on `invoices:read`, which is the code
    every `GET` behind those four screens enforces; each screen keeps gating its own writes on
    `invoices:write` inside itself. One sidebar row, in the `sales` section at weight 500. The
    two template screens deliberately have no row: they are reached through
    `InvoiceSectionTabs`, which this package already owned.
  - `mod-ksef` — `/ksef` on `ksef:read`. One sidebar row, `sales`, weight 600. Its glyph is
    `Receipt` rather than the `ReceiptText` the host table rendered by hand, because
    `KnownIconNameSchema` does not carry the second and `Receipt` is what this module's
    `open-ksef` palette action has always named.
  - `mod-quote-requests` — `/quote-requests` (the landing route), `/quote-requests/new` and
    `/quote-requests/:id`, all on `rfqs:handle`, which is the module's only code and the one
    its admin routes build a single guard from. One sidebar row, `sales`, weight 400.

  Route components are dynamic-import factories, so a consumer's bundler emits one chunk per
  screen, and every screen resolves its design system through `@endora-commerce/admin-kit`.

  **`@endora-commerce/contracts` gains one zone member and its props.**
  `AdminZoneNameSchema` carries `'invoice.detail.after'` and `AdminZonePropsMap` maps it to the
  new exported interface `InvoiceDetailZoneProps { invoiceId: string; kind: InvoiceKind;
ksefReferenceNumber: string | null }`. Additive: no existing member, props type or export
  changes. A host mounts it with

  ```tsx
  <AdminZone name="invoice.detail.after" props={{ invoiceId, kind, ksefReferenceNumber }} />
  ```

  and a contributor declares
  `zoneComponent('invoice.detail.after', () => import('./MyPanel.js'), { weight, requiredPermission })`,
  whose module's default export is constrained to `ComponentType<InvoiceDetailZoneProps>`.

  **`@endora-commerce/mod-ksef` publishes the first contribution into another package's screen.**
  `InvoiceKsefPanel` is a zone component now — same rendering, same `ksef:read` gate, same
  proforma guard — and `@endora-commerce/mod-invoices` renders the place rather than importing
  the panel. Neither package names the other in any specifier. It is a zone and not a published
  component because the panel's signature is three values in and nothing out; and it carries no
  `match`, because the place has a single host and a single mount, and `match` has no negation to
  write "not a proforma" with.

  **`@endora-commerce/mod-i18n` loses four keys nothing renders any more** —
  `appShell.nav.invoices`, `appShell.nav.ksef`, `appShell.nav.quoteRequests` and
  `appShell.palette.sub.customerRfqs`. Each module's sidebar label is module-relative now
  (`nav.invoices.label`, `nav.ksef.label`, `nav.quoteRequests.label`) and ships in that module's
  own `i18n/` bundle in both shipped languages.

- 0ec3f95: A permission declares what it depends on, and a catalogue row says who owns it.

  **`@endora-commerce/contracts`.** `modulePermissionDeclarationSchema` gains an
  optional `requires: string[]` — the codes a role holding this one also needs
  before the surface it opens is whole. It is advisory: no guard reads it, no role
  upsert is refused, and it is **not** a lifecycle edge, so declaring it does not
  put the named code's owner into your module's `dependencies` and does not stand
  in the way of an operator switching that owner off.

  ```ts
  // packages/modules/<id>/src/manifest.ts
  permissions: [
    { code: 'rfqs:handle', label: 'Handle quote requests', requires: ['price_lists:read'] },
  ],
  ```

  `permissionCatalogueEntrySchema` — the row `GET /api/v1/admin/permissions`
  returns, and the return type of `PermissionCataloguePort.listAssignable()` —
  gains `owners: string[]` (required) and `requires?: string[]`. `owners` is the
  set of modules whose presence keeps the code grantable, and it is **not** the
  existing `module` field, which is a display grouping: `_lifecycle` files its
  codes under `module: 'module_lifecycle'`, which is no module id, and a shared
  code such as `integrations:manage` has two owners and one grouping.

  Readers need no change — the two fields are additive on the wire. **If you
  construct a `PermissionCatalogueEntry`** (a test double, a second implementation
  of `PermissionCataloguePort`), add `owners`:

  ```ts
  // before
  const row: PermissionCatalogueEntry = { code: 'blog.read', module: 'blog', label: 'View' };
  // after
  const row: PermissionCatalogueEntry = {
    code: 'blog.read',
    module: 'blog',
    label: 'View',
    owners: ['blog'],
  };
  ```

  New export `missingPermissionRequirements(granted, catalogue)`: the codes a role
  holding `granted` is advised to add, over the catalogue rows the platform
  already merged. It skips a requirement naming a code the given rows do not
  offer, and advises a `'*'` role nothing. It exists so that the role editor and
  the permission inventory read one function rather than two.

  **`@endora-commerce/mod-admin-roles`.** `PermissionCatalogueService` puts
  `owners` and `requires` on every row it merges, unions `requires` across every
  declarer of a shared code, and gains `listRequirementsByCode()`.

  **`@endora-commerce/mod-admin-users`.** The role editor renders the shortfall for
  the codes currently ticked, with a one-click add, and shows a row's owner set
  wherever it says something the display grouping does not.

  **`@endora-commerce/mod-quote-requests`.** Declares `rfqs:handle` with
  `requires: ['price_lists:read']` — the RFQ create screen prefills a price from a
  `price_lists` route, so a role holding only `rfqs:handle` falls back to manual
  entry.

  **`@endora-commerce/mod-i18n`.** Six `adminRoles.*` keys for the above, in both
  shipped languages.

- d5f7022: The validity deadline an operator sets on a Quote Request is enforced again.

  `expiresAt` — written from `expiresInDays` by `RfqAdminService.modify` and
  `createOnBehalf`, serialised into `QuoteRequest`/`QuoteRequestSummary`, and shown to both
  parties as `expires <date>` — was read by no rule. The feature-008 workflow rewrite
  (`4f24dc948`) dropped the live check `accept()` carried and nothing replaced it, so a
  customer could accept a revision and convert an approved quote to a cart at its agreed
  unit prices for ever. `RFQ_EXPIRED` and `QUOTE_VALIDITY_ENDED` stayed enumerated in
  `ERROR_CODES` with sentences in both shipped languages, raised by nothing.

  **Two customer transitions now refuse**, both with `410`, both only when the operator
  actually set a deadline (`expiresAt` absent still means no deadline):
  - `POST /api/v1/quote-requests/:id/accept-revision` → `RFQ_EXPIRED`
  - `POST /api/v1/quote-requests/:id/convert-to-order` → `QUOTE_VALIDITY_ENDED`

  The two codes are the split
  `specs/001-b2b-platform-foundation/contracts/quote_requests.contract.md` already made —
  the offer that lapsed undecided, and the accepted quote that ran out — restored rather
  than invented. Neither is redundant: they carry different remedies, and a client
  discriminating on `error.code` can say which happened.

  **Nothing else changes.** `reject-revision` and `resubmit` stay open — declining a lapsed
  offer consumes no committed price, and resubmit is the buyer's way forward; it raises a
  new request carrying no deadline. Every admin path is untouched, so the operator can
  re-quote a lapsed request with a fresh `expiresInDays` and the customer can then accept.
  The expiry worker is a different concept and is not touched: it sweeps `updatedAt` against
  a settings-wide `expiryDays` and never reaches `Approved`.

  **If you consume the customer routes**, handle `410` on those two paths. The envelope
  carries the code and the module's own translated sentence; the placeholder strings under
  `errors.RFQ_EXPIRED` and `errors.QUOTE_VALIDITY_ENDED` are replaced with real prose in
  `en` and `pl`.

  There is no data migration. A request whose `expiresAt` is already in the past refuses on
  both paths from the moment this lands — that is the rule, not an accident of deployment.

- f1ff167: New package: the Quote Requests (RFQ) module, the second to leave `backend/src/modules/`
  (feature 080, T040b).

  Three subpaths, no root wildcard, every one of them compiled output (D-164):
  - `@endora-commerce/mod-quote-requests` — the manifest. Isomorphic,
    `@endora-commerce/contracts` its only import, and where the generated manifest index reads
    the module's identity, settings, palette action and activation control from.
  - `@endora-commerce/mod-quote-requests/backend` — `registerModule(ctx)`, the two ports it
    publishes (`quoteRequestReadPort`, `rfqService`), and the `entities` array the host's ORM
    registry spreads. **No entity class is exported by name** (D-168): the five
    `QuoteRequest*` classes are imported by the barrel to build that array and nothing else,
    so `import type { QuoteRequest } from '@endora-commerce/mod-quote-requests/backend'` does
    not compile in a consumer's tree, whoever the consumer is.
  - `@endora-commerce/mod-quote-requests/migrations` — the `migrations` array the platform's
    package loader reads, plus the six migration classes by name for the host's migration
    registry. The names are contract in a way an entity class name is not: they are what
    `mikro_orm_migrations` persists, so every already-migrated database holds them as strings.

  `@endora-commerce/platform` is a `peerDependency` (D-160.2), and so are `@mikro-orm/*`,
  `fastify` and `zod`. Unlike `mod-blog` this package declares no `ioredis` peer, because it
  imports none: it keeps no cache of its own, and `RfqExpiryWorker` is a plain `sweep()` a
  caller drives — the name is historical, there is no BullMQ consumer behind it.

  The manifest id stays `quote_requests` — identity of record for the lifecycle registry, the
  settings store, the `rfqs:handle` permission code, the i18n bundle paths and the ownership of
  all six migrations (D-142). The npm name is only how npm keeps names unique.

  **What this package proves that `mod-blog` could not.** It ships six migrations rather than
  one, so the per-module ordering chain has more than one link, and its `ctx.subscribe`
  subscriber **writes** — `order.created.v1` completes the originating quote request — so a
  test can tell a registered subscriber from an unregistered one, which is the obligation the
  first module package left uncovered.

### Patch Changes

- 73da94f: Each of these packages now carries the unit tests that cover its own sources,
  and a `vitest` configuration and `test` script to run them.

  For a consumer the manifest is what changed: `vitest` joins `peerDependencies`
  and `devDependencies`, and `scripts.test` is `vitest run`. Both are rendered by
  `manifests:generate` from the package's own layer inventory, so they follow the
  test files rather than being declared by hand. Nothing exported moves: the test
  files are excluded from `tsconfig.build.json`'s emit and from the `files` list,
  so the published tarball is byte-identical apart from the manifest.

  Running them needs nothing but the package — that is the property that decided
  which files moved. A test that composes a backend server, reads a live Postgres
  or Redis, or names anything under `backend/` stayed where it was.

- 67eeced: `quote_requests` declares the nine error codes it owns.

  `manifest.ts` gains an `errorCodes` array — feature 090 Phase 3
  (`specs/090-module-owned-error-codes/`). Nothing the package exports changes
  shape. The observable difference for a consumer is that this module's error
  sentences are now routed by its own declaration rather than only by the
  `RFQ_`/`QUOTE_` prefix rule in `@endora-commerce/mod-i18n`, which continues to
  answer identically for every one of them: the list is the chain's own answer,
  copied from the frozen capture, and is asserted equal to it in both directions.

  No `tokens` are declared: none of the nine carries a refusal discriminator —
  all ten raise sites of the three codes anything raises pass no `details.code`,
  and the other six are raised by nothing at all.

- Updated dependencies [73d0887]
- Updated dependencies [0a08996]
- Updated dependencies [93a300c]
- Updated dependencies [68044b1]
- Updated dependencies [a85b425]
- Updated dependencies [4c9892c]
- Updated dependencies [972e7ed]
- Updated dependencies [b1589fd]
- Updated dependencies [316f44b]
- Updated dependencies [45e77bb]
- Updated dependencies [ebc08af]
- Updated dependencies [47c958f]
- Updated dependencies [b2552d5]
- Updated dependencies [7140eed]
- Updated dependencies [cebad9c]
- Updated dependencies [1d84094]
- Updated dependencies [196fbfa]
- Updated dependencies [543151a]
- Updated dependencies [e5ae42c]
- Updated dependencies [f11ccdb]
- Updated dependencies [21dac4f]
- Updated dependencies [43e1968]
- Updated dependencies [a28c796]
- Updated dependencies [727cbf5]
- Updated dependencies [f66359f]
- Updated dependencies [81726cf]
- Updated dependencies [1ba52e1]
- Updated dependencies [86359f8]
- Updated dependencies [b0df9c1]
- Updated dependencies [4ed4b84]
- Updated dependencies [4db867c]
- Updated dependencies [11fc9f3]
- Updated dependencies [f66ce9b]
- Updated dependencies [a80e2bb]
- Updated dependencies [d23bce2]
- Updated dependencies [2f04481]
- Updated dependencies [04cba90]
- Updated dependencies [fbf1bf8]
- Updated dependencies [469a5f4]
- Updated dependencies [7e71642]
- Updated dependencies [ee02c59]
- Updated dependencies [cb44af0]
- Updated dependencies [cc9c2f4]
- Updated dependencies [eeb6a47]
- Updated dependencies [cd013dd]
- Updated dependencies [214cbdb]
- Updated dependencies [3c8102e]
- Updated dependencies [4e964e0]
- Updated dependencies [dc5c19d]
- Updated dependencies [c53fef3]
- Updated dependencies [c94c52d]
- Updated dependencies [4013a8b]
- Updated dependencies [fc34995]
- Updated dependencies [1050b9a]
- Updated dependencies [32cc6e4]
- Updated dependencies [63be98c]
- Updated dependencies [9ce0b40]
- Updated dependencies [07b2715]
- Updated dependencies [9b2a43e]
- Updated dependencies [c4703f9]
- Updated dependencies [49164fb]
- Updated dependencies [284276b]
- Updated dependencies [d59f846]
- Updated dependencies [566f233]
- Updated dependencies [0ec3f95]
- Updated dependencies [13e12bd]
- Updated dependencies [f2fa9ea]
- Updated dependencies [28c7f22]
- Updated dependencies [30a5475]
- Updated dependencies [1f4475e]
- Updated dependencies [ce1d197]
- Updated dependencies [028d8b4]
- Updated dependencies [81f4b08]
- Updated dependencies [31975ca]
- Updated dependencies [e1465e0]
- Updated dependencies [e7bbadc]
- Updated dependencies [a84ad28]
- Updated dependencies [a47dcc8]
- Updated dependencies [a47dcc8]
- Updated dependencies [31975ca]
- Updated dependencies [456ffa7]
- Updated dependencies [49164fb]
- Updated dependencies [49164fb]
- Updated dependencies [7f02d62]
- Updated dependencies [2cd9c14]
- Updated dependencies [aab1f32]
- Updated dependencies [764b379]
- Updated dependencies [bbf9258]
- Updated dependencies [0a2bbd4]
- Updated dependencies [e3a6a02]
- Updated dependencies [184fa9f]
- Updated dependencies [2c8635b]
- Updated dependencies [aab5273]
  - @endora-commerce/contracts@0.7.0
  - @endora-commerce/admin-kit@0.7.0
  - @endora-commerce/platform@0.7.0
