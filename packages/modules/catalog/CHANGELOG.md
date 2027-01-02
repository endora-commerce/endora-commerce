# @endora-commerce/mod-catalog

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/mod-custom-fields@0.118.1
  - @endora-commerce/page-builder-core@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- c55ccd8: **Breaking.** The platform runs on `ioredis` 6 (6.2.0). `@endora-commerce/platform` depends on `ioredis` `^6.2.0`, and the `ioredis` peer range of every package that uses Redis moves from `^5` to `^6` (#2662), so an application that installs one of these packages must resolve `ioredis` 6. BullMQ uses the same copy.

  An instance declares `ioredis` in its root `package.json`, and `endora upgrade` does not move that range: set it by hand before this upgrade (`pnpm pkg set 'devDependencies.ioredis=^6.2.0'`), or two copies are installed.

  An overlay module that uses `ioredis` itself moves its own range to `^6`, so it shares the platform's copy. Three defaults differ in version 6, and the platform keeps the new ones:

  - **RESP3.** A connection starts with `HELLO 3`. Replies keep the shape they had. Redis 6 and newer answer it; a proxy in front of Redis that refuses `HELLO` needs a look before the upgrade.
  - **Reconnecting.** The wait between attempts doubles from 50 ms up to 5 s, with a random part, instead of growing by 50 ms up to 2 s. After a long outage of Redis a process may come back up to about 5 s after Redis does.
  - **Keep-alive.** TCP keep-alive is on, after 30 s.

- 6d038b3: `GET /api/v1/catalog/products?sort=-rating` lists the best rated products first, then those without a rating, newest first (#2678). The scores come from a source another module registers with the new `catalogListingRatingSourceRegistry`. Without a source, with its module off or on a channel that shows no ratings, the answer is in the default order and `capabilities.ratingOrdering` is false. The order is worked out in PostgreSQL at each request, so its cost grows with the number of rated products. No migration.
- 19515e3: The assets library names a product and a category that uses a file in the administrator's language (#2730).
- b1a95f1: **Breaking.** The platform runs on BullMQ 6 (6.9.2). `@endora-commerce/platform` depends on `bullmq` `^6.9.2`, and the `bullmq` peer range of every module package that runs a queue moves from `^5` to `^6`, so an application that installs one of these packages must resolve `bullmq` 6. `ioredis` stays at 5: the platform still depends on `^5.10.1`, the modules' peer range is still `^5`, and BullMQ 6 uses that same `ioredis` 5.

  An overlay module that uses BullMQ itself changes three things:

  - its own `bullmq` range, to `^6`, so it shares the platform's copy;
  - `await worker.resume()`: `Worker#resume()` now returns a Promise (it restarts the stalled-job check before it settles). A worker registered through `ctx.worker` needs nothing: when a module comes back on, the platform now waits for each of its workers to resume, and a resume that rejects is logged rather than left unhandled, as a pause already was;
  - the legacy repeat API is gone: `queue.add(name, data, { repeat })`, `addBulk` with `repeat`, `getRepeatableJobs()`, `removeRepeatable()`, `removeRepeatableByKey()` and the `Repeat` class. Use job schedulers instead: `queue.upsertJobScheduler(id, { pattern, tz } | { every }, { name, data, opts })`, `queue.getJobSchedulers()` and `queue.removeJobScheduler(id)`. `repeat.utc: true` becomes `tz: 'UTC'`. Every core module already schedules this way, so nothing changes for them.

  `@endora-commerce/cli`'s command-coverage check no longer lists `removeRepeatable` and `removeRepeatableByKey` among the queue writes it recognises, because BullMQ 6 has neither.

- 185593d: Page Builder blocks and e-mails that name a category by its Global key keep the category after the key changes. The catalog records the earlier key with every change — in the editor, through the API, by an import or an integration — and the category tree lists it in `formerSlugs`; `filter[category]` accepts it. A key that a category has now always wins, and deleting a category removes its earlier keys. The earlier key is not an address: what the storefront answers there does not change. Adds the table `category_former_slugs`, filled once from the audit log; keys changed earlier by a categories file are not covered.
- 88c9803: Page Builder blocks and e-mail templates that name a product by its Global key keep the product after the key changes. The catalog records the earlier key with every change — in the editor, through the API, by an import or an integration. `GET /api/v1/catalog/products/:idOrSlug?formerSlug=accept` finds a product by it, and `GET /api/v1/admin/catalog/products?slugs=a,b` lists the products of up to 50 stored slugs, with `formerSlugs`. A key that a product has now always wins, and deleting a product removes its earlier keys. The earlier key is not an address, and without the parameters nothing changes. Adds the table `product_former_slugs`, filled once from the audit log, together with `category_former_slugs`. A new product drops the storefront's cached reads of its key. `product.deleted.v1` also names the earlier keys in `formerUrlKeys`.
- 26ac744: A product is no longer added to a sales channel where another product has its URL key, or where the key is another product's former address: a channel has one product per address. The product editor refuses it with `409 URL_KEY_TAKEN`, names the key and the other product, and lets the administrator set a key on that channel and add the product in one step. A bulk edit adds the others and reports each product it left off (`url_key_taken`). A URL key can now be set on a channel the product is not on. Products already sharing an address stay as they are; the page _URL keys and redirects_ has a read-only query that lists them. A new product and a copy get their sales channels in the same transaction as the product itself. A create, a join or a URL key write that waits 5 seconds for another one is refused with `409 PRODUCT_URL_KEYS_BUSY`, writes nothing and can be sent again.
- fb771c8: A sales channel cannot take on a language in which one of its products would share a URL key with another product there, a key stored for that language included: the save is refused with `409 CHANNEL_LANGUAGE_URL_KEY_CONFLICTS`, which gives the number of products, names the first five and lists up to 50. A redirect of another product does not stop a language: it is removed where a product uses its key. Redirects now follow the channel's languages: a Channel or Global key that only a removed language used leads to its product instead of answering "not found", and a key a new language uses answers 307 instead of 308 in the other languages.
- 93983c2: Serves the new `catalogStorefrontLinkPort`: the full addresses of product and category pages in a sales channel's shop.
- 1026cbb: **Breaking.** `productPricedWithinCondition` (`ListingPriceRangePort`) can be asked with `amountRange.grossAtRate`, a VAT rate as a fraction. The two bounds are then gross prices at that rate, rounded as `grossUnitPriceHalfUp` rounds them. An implementation of your own still compiles, but one that ignores the field compares net prices and **drops products that belong in the list**. Compare the gross price when the field is there, or answer `null`, which keeps the old walk without a total. A caller, and a module that wraps the platform's own implementation, change nothing.

  The storefront's price filter compares the prices the cards show (issue #3340). On a shop that shows gross prices, "from 100 to 200" now keeps the products whose gross price is in the range, and the filter is headed "Gross price". It used to compare the net prices under them. **A saved or shared link with a price range finds other products there**, because its two numbers are now read as gross. A shop that shows net prices, or both, compares net prices as before; where it shows both, the filter is now headed "Net price".

  - `GET /api/v1/catalog/products`, `/product-count` and `/filters` take `priceBasis`: `displayed` compares the prices the caller is shown, gross at each product's own VAT rate where the shop shows gross ones only; `net` compares net ones. **Without the parameter the two bounds compare net prices, as they did**, so a storefront of your own changes nothing until it sends `priceBasis=displayed`. Another value is refused with `400 VALIDATION_FAILED`.
  - The list names the basis in `capabilities.priceRangeBasis` (`net` or `gross`), with and without a range, so a page can label its fields.

- d6360a5: **Breaking.** `pricingService` gains the required method `productPricedWithinCondition` (`ListingPriceRangePort`). An overlay that binds, fakes or wraps the whole pricing service in a class of its own no longer compiles until it has the method; one that wraps it with a spread or a proxy keeps it, and a caller needs no change. An implementation that has no stored prices answers `null`, which keeps the old walk.

  A product listing under a price range answers full pages (issue #3437). It used to walk the newest products and drop those out of range, so a narrow range gave empty pages that said more follow. It now finds the matching products from the stored prices, and a range nothing matches says so on the first request.

  - `GET /api/v1/catalog/product-count` and `GET /api/v1/catalog/filters` read `minPrice` and `maxPrice` as the listing does, over the caller's own prices. They used to ignore both, so **facet counts sent with a price range are now smaller**, and match the list. Both refuse a range on a page that hides prices (`400 PRICE_ORDERING_UNAVAILABLE`) and one whose minimum is above its maximum (`400 PRICE_RANGE_INVALID`).
  - While a buyer's prices are not stored yet, right after the first visit to a new channel, currency or price book, the listing is walked as before, the total is `null` and the facet counts leave the range out.
  - Stored prices are renewed within a minute or so of a change. Until then a product whose price has just moved into the range can be missing, and the total can differ from the list. When very many prices have just moved out, a page can hold no card and still name a next one.

- 5761c03: Price sort follows the prices the cards show (issue #3438). On a shop that shows gross prices and sells at more than one VAT rate, "lowest price first" ordered by the net prices under them, so a card with 123.00 could stand before one with 115.50. **Only such a shop sees another order.** A shop with one VAT rate, and one that shows net prices or both, keeps the order it has. The order compares the gross before rounding, so two cards with the same price can have different places.

  - `GET /api/v1/catalog/products` reads `priceBasis` for `sort=price` and `sort=-price` too. **Without the parameter the order is by net prices, as it was**, so a storefront of your own changes nothing until it sends `priceBasis=displayed`. Endora's storefront sends it.
  - **After the upgrade the order stays by net prices until the stored prices are rebuilt.** The rebuild starts by itself within about five minutes of the start of the backend, and needs the queue worker, as every price refresh does. It rebuilds every price profile: 84 s for 202 profiles of 50 000 products when last measured. Prices are shown throughout, and sorting and filtering work.
  - **An older backend that still serves the shop during the upgrade waits with every listing sorted or filtered by price.** The migration adds a column to `price_profile_prices` and one to `price_profiles`, which locks both tables for reads and writes, and the lock is held until all migrations of the same upgrade have committed. This one takes 1.7 s of that with 50 000 products and 202 price profiles (1.13 million rows); the later migrations of the upgrade come on top. Other pages are served as usual.
  - `ListingPriceOrderPort.orderByUnitPrice` can be asked with `gross`: the rate of each product type and, for a price range, the gross bounds. An implementation of your own that ignores it keeps working and orders by net prices. `CatalogProductPricingRef` has the product's `type`, optional.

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

- adde73b: **Breaking.** The stock of each variant can be set in the product editor and by a stock synchronisation from an ERP, so the SKUs of variants that an ERP already sends are used from this release on.

  - **An ERP that already sends the SKUs of variants.** Until now they were reported as unknown and skipped. A run that names every variant of a product with shared stock now gives each variant its own stock, in every warehouse, and the quantity of the product itself then counts nowhere. It does so only when no other warehouse has stock of the product. Otherwise, and when the run names only some of the variants, the product goes on sharing its stock and has the sum of the variants named, or the quantity sent under its own SKU. If the variants should go on sharing the stock, leave their SKUs out of the synchronisation.
  - **Products that count stock per variant.** The own quantity of such a product is no longer written. A quantity above 0 sent only for the product is not used and is reported. When the run leaves the product out, or sends it with 0, all its variants are set to 0 in that warehouse; before, they kept their quantity. A variant that is left out while others of its product are named is set to 0 as well.
  - The summary of a synchronisation has the new `variantStock`, which names the products and variants that need attention. _Inventory_ shows them with the last synchronisation, and the new transactional e-mail `stock_sync_variants` tells the recipient of the low-stock alerts, and again when there is a SKU the run before did not report.
  - The _Inventory_ tab of a product with variants has a section _Stock by variant_. _Give each variant its own stock_ takes the quantities of all variants and writes them in one go, and _Return to shared stock_ asks for the quantities the product has now. New: `GET /api/v1/admin/inventory/products/:productId/variant-levels` and `POST /api/v1/admin/inventory/products/:productId/split-stock`, with the event `inventory.product_stock_split.v1`.
  - `PUT /api/v1/admin/inventory/levels` takes an optional `expectedStockMode` and answers `409 STOCK_MODE_CHANGED` when the product counts its stock another way by now.
  - `split-stock` answers `409 STOCK_VARIANTS_CHANGED` and changes nothing when a variant of the product was created or deleted while the request was on its way.
  - The product editor asks about quantities typed on the _Inventory_ tab and not applied before the product is left, and keeps them when the tab is switched.
  - `inventory.adjusted.v1` for a variant changed by a synchronisation carries `cumulativeBefore`.
  - Migration: `stock_sync_items.variant_id` and `stock_syncs.variant_stock`.

  Issue #3558.

- 09b04bd: **Breaking.** `structuredDataJsonLd.offers` of `GET /api/v1/catalog/products/:idOrSlug` no longer has `availability`. A storefront of its own that reads it takes the availability from `GET /api/v1/storefront/inventory/stock/:id` instead: `isOutOfStock`, and `backorderEnabled` for a product that may be ordered with no stock left. The catalogue does not know the stock and said `InStock` for every product. The reference storefront adds the availability its product page shows: `InStock`, `OutOfStock` or `BackOrder`; none while the module `inventory` is off (#3572). No migration.
- f929574: A product listing that reaches its 5-second time limit in the database answers `503 CATALOG_LISTING_TIMED_OUT` with `Retry-After: 10` instead of `500 INTERNAL`: a numbered page, and a list with a `q` in the default ordering or by name. The filter counts (`GET /api/v1/catalog/filters`) are now under the same limit and answer the same way. They had none, so a slow count held a database connection until it finished. The answer carries `Cache-Control: private, no-store` (#3576).

  A storefront of its own should show the products when only the counts were refused, and must not read either refusal as an empty list. No migration.

- 7057cfc: **Breaking.** The values of a variant are checked when they are written, and a value the product does not have is refused.

  - `POST` and `PATCH /api/v1/admin/catalog/products/:productId/variants` and `createVariant` / `updateVariant` of `catalogProductCommandPort` refuse a value whose key is no variant axis of the product, or that its axis does not have, such as an option that does not exist: `400 ATTRIBUTE_VALUE_REJECTED`, with the key or the value in the details. A client that sent other keys or free text sends the value of an existing option of a variant attribute instead, and creates a missing option first. A product whose attribute set has no variant attribute refuses every value. A number sent as text (`"42"`) is stored as the number on a number attribute, and a number as its text on a text attribute. A missing axis is still accepted, and so is a value that is already stored and sent back unchanged.
  - The two endpoints refuse a second complete variant with the same values: `409 VARIANT_COMBINATION_EXISTS`. The port stores it, so that a connector can exchange the values of two variants in two writes.
  - `GET /api/v1/admin/catalog/products/:productId/variants` answers `problems` for each variant, and the _Variants_ tab shows them: no value for an axis, a value that is gone, a key that is no variant attribute of the product, the same values as another variant.
  - The shop no longer offers a variant that is incomplete or has the same values as another, unless the product has no other. Each variant of a product in `GET /api/v1/catalog/products/:slug` says so in the new field `offered`; it can still be ordered by its SKU.

  Issue #3579.

- e10b09b: **Breaking.** A product create or update writes every field it accepts or refuses it by name (#3600). This holds for `POST` and `PATCH /api/v1/admin/catalog/products`, for `PUT /api/v1/catalog/products/by-sku/:sku` and for `create` and `update` of `catalogProductCommandPort`:

  - `assetIds` and `initialStock` are refused with `422 VALIDATION_FAILED`; `details.field` names the field and `details.endpoint` the endpoint to use. An empty `assetIds` and `null` are accepted and do nothing; `initialStock: 0` is refused.
  - An update that sends a `type` other than the stored one is refused with `409 FIELD_IMMUTABLE`.
  - An update writes `downloadAssetId` and `downloadUrl`, which it used to ignore. The product must have exactly one of them if it is virtual and none otherwise, checked only when the request sends one of them. In the upsert by SKU, naming one clears the other, and a request for a known virtual product may now leave out both, which keeps what is stored.
  - A create writes `manageStock`, `backorderEnabled`, `lowStockThreshold`, `lowStockThresholdMode`, `fulfilmentStrategy` and `fulfilmentStrategyWarehouseOrder`, which it used to ignore.

- 493b646: **Breaking.** `description: null` or an empty text in a product update removes the description; it used to keep the old one. This holds for `PATCH /api/v1/admin/catalog/products/:id`, `PUT /api/v1/catalog/products/by-sku/:sku` and `catalogProductCommandPort.update`. A request without the field leaves the description alone, and the `PUT` may now leave it out: a known product keeps its text, a new one is created without (#3601).

  New in `@endora-commerce/contracts`: `upsertProductRequestSchema` and `UpsertProductRequest`, the body of that `PUT`.

- 03417c4: A variant can have its own images. The Variants tab of the product editor has a section "Variant images": choose the variants an image shows, or all of them at once. The product page, a link preview of a variant's address and a feed with one item per variant show the images chosen for the variant; a variant without any shows all images of the product, as before.

  - `PUT /api/v1/admin/catalog/products/:productId/gallery/:itemId/variants` writes the variants of an image. The variants of a product, in the admin and in the shop's product detail, answer `galleryItemIds`.
  - In a feed with one item per variant the `link` is now the address of the variant, `…?variant=<sku>`.

  Part of #377.

- 82afc7d: A buyer chooses a variant by its attributes. The product page shows a group of options for each variant attribute, with its label in the language of the page, above the buttons to buy. Until the choice is complete it shows the lowest price the choice leaves; then the price, the stock, the SKU and "notify me" are the variant's. It works without JavaScript.

  - `GET /api/v1/catalog/products/:slug` answers `variantAxes`, the attributes with the values that are offered, and for each variant its `values` and the `price` this buyer pays, `null` when prices are not shown.
  - `GET /api/v1/storefront/inventory/stock/:id` answers `variants` when every variant has its own stock.
  - A grouped product and a bundle answer `variantAxes` and `values` for a member that is sold in variants, too. The shop names variants by the labels of their attributes and values, or by the SKU, and no longer by keys and stored values.
  - The structured data of the page says of a chosen variant whether that variant is available.

  Part of #377.

- 69e57c0: The quick search finds a product sold in variants by the SKU of a variant, or a part of it, in any letter case, and names the variants that matched (#3855). Which products a buyer finds is judged as before.
- c73fc55: In a product's inventory tab, the _Sent, not yet taken off_ figure of a warehouse now links to the screen that settles the stock of orders sent before the 0.118.0 upgrade (#3898). The link shows where pieces are sent, for a role holding `inventory:write`, to an administrator who sees every customer.
- 9031b0e: The strategy `defined_order` is not saved without a warehouse in its list (`422 FULFILMENT_WAREHOUSE_ORDER_REQUIRED`), in the settings, on an organization and on a product (issue #3920). One that is stored so already takes stock as `default_first` does instead of refusing every order.
- 3728817: The consumer's withdrawal, from the shop's side (issue #905).

  - The admin warns when private customers can order and no product is marked as returnable, because then nobody can withdraw from a contract in the shop: on the empty list of returns and on _Statuses_. New: `GET /api/v1/admin/returns/withdrawal-readiness`.
  - The e-mail about an authorised return no longer asks for a parcel when the customer withdrew before the order was completed. New variables of that e-mail: `goodsExpected` and `goodsNotExpected`. A template you saved yourself keeps its text.
  - After a customer's data was erased, an account number for the refund is recorded only while money is still owed to them.
  - The storefront's footer keeps the link to withdraw from a contract while a private customer has an account, also when private registration is off. `GET /api/v1/storefront/settings/customer-registration` answers `personalAccountExists`.
  - New ports: `catalogReturnableReadPort` and `personalOrganizationReadPort`.

- ecf1624: The product editor and the products bulk edit honour a product attribute's admin access level (issue #1336).

  - `@endora-commerce/contracts`: `scopedValuesDataSchema`'s attribute entry and `adminProductContentAttributeSchema` gain an optional `adminAccess` (`edit`, `read` or `hidden`; absent means `edit`).
  - `@endora-commerce/mod-catalog`: `GET …/products/:id/scoped-values`, `GET …/products/:id/content` and `GET …/attributes/by-flag` answer each attribute's `adminAccess`. In the product editor a read-only attribute shows its value with no input and says "This attribute can only be read in the admin panel.", a read-only Page Builder card offers no Edit content, and a hidden attribute is left out of the Attributes tab, the content cards and the scope map. The product content screen, reached by URL, shows a read-only attribute's summary with that sentence and no editor or Save, and says a hidden attribute's content is neither shown nor edited there. When the only values that no longer apply belong to hidden attributes, the scope map says so instead of saying there are none. A required attribute stays editable whatever its level. Bulk edit offers only editable attributes. A save sends only the fields the operator changed, so read-only and hidden values are kept. Every write path, the product import and the API still accept values for read-only and hidden attributes. Variant axes are unaffected.
  - `@endora-commerce/admin-kit`: `ScopedField` takes an optional `readOnlyReason`, said below the control and in its description at every scope.

- 6c4ce1d: Issue #3410: the quick-order import matches a SKU regardless of letter case when only one product matches.

  - `CatalogProductReadPort.findBySkus` and `findVariantsBySkus` take an optional `matchCase` (`CatalogSkuMatchOptions`). Without it, or with `'exact'`, the lookup is exact as before, so every existing caller answers what it did. With `'insensitive'` it answers every live product or variant whose SKU equals a requested one ignoring letter case, each with its stored SKU and not collapsed to one per SKU, so a caller can tell one match from several, and each row then carries `matchedSkus` (`CatalogSkuMatch`): the requested SKUs it matched as Postgres `lower()` compares them, which a caller groups by instead of JavaScript's `toLowerCase()`. An exact answer carries no new field. A SKU is still unique case-sensitively.
  - A catalog migration indexes `lower("sku")` among live rows on `products` and `product_variants`. It builds them inside the migrate transaction; on a large catalogue they can be built beforehand with `create index concurrently if not exists` under the same names, which the migration's header gives, and the migration then skips them.
  - The quick-order import, for the buyer and for the operator, asks exactly first. A SKU still unmatched is asked again ignoring letter case: one candidate is the match, and the recognised row shows the product's real SKU; two or more stay `product_not_found`, and the rejected row carries the new optional `ambiguousLetterCase: true` (`rejectedQuickOrderItemSchema`). A deleted product or variant holding the SKU as written, which only the operator's lookup answers, does not block the second pass: the row answers `product_archived` only when no single live candidate fits. A deleted variant named by its own SKU now answers `product_archived` in the operator's import, where it used to be recognised. The rejection reasons are unchanged. Only candidates the buyer or the administrator may see are counted.
  - The operator's import preview names the reason for such a row: "More than one product has this SKU in a different letter case. Enter the SKU exactly as it is written.", in English and Polish. The storefront's quick-order page, which is not published as a package, says the same.

### Patch Changes

- d9a0e86: The audit log entry of a category edit now names the custom fields whose value changed, in `changedCustomFields`, without their values. Until now an edit of custom fields alone recorded an entry that showed no change.
- c2dba55: The category editor and the customer detail hand the admin kit's custom-field panel the stored values beside the draft (`storedValues`), so the link of a field marked as a web address follows the saved address, not the text being typed, and moves after a save (`specs/223-project-value-and-parties/`).
- 4263807: An `afterCommit` handler is no longer told about a write that did not happen (issue #2252). When a Command changes nothing, for example an edit that sets the values already stored, the Command Bus writes no outbox row for it. Until now it wrote one with an empty `changedFields`. The `beforeCommit` hooks still run, and when one of them notes a write of its own (`noteAuditChanges`), the handlers are told as before.

  **If a deployment has its own `afterCommit` handlers:** one that relied on being called for an edit without changes is not called any more. This includes `product.update`, whose documentation promised such a call. A `beforeCommit` hook on the same action still sees every such edit. No handler that ships with the platform relied on it, and rows already waiting are delivered.

- e3f494c: The product editor names a slot field by the operator's English label where the reader's language has none, as every other declared form does (#2599).
- 0b1b3c4: Sorting a very large category by name is several times faster (#2851). The effective names are now read by one join instead of by subqueries for every product. The order and the page cursors stay as they were, so a page loaded before the upgrade goes on in the same order. No migration. A name sort combined with a price range is as slow as before.
- 1d799cc: Assigning a category to a sales channel, or removing it, now checks the addresses for automatic redirects on that channel only, not on every channel. An address source's `changedIds` can answer `{ channelId }`, every entity of its type on one channel; the type of the answer is `ChangedAddresses`.
- f469633: The _URL keys and redirects_ page describes how the reference storefront answers a category's other key without a language prefix: it asks `GET /api/v1/catalog/categories/resolve/:key` in the language the visitor is sent to, and answers one redirect to the category's address there, with the filters kept, instead of two. Nothing the package emits besides that page changes.
- 50661cf: A search suggestion and a product of a comparison now carry `vatRate`, so a store that shows gross prices
  shows them gross there too, and in the comparison PDF. An up-sell of the basket carries its price instead
  of none. A product page reads the buyer's tax profile once instead of up to three times (issue #3195).
- 6956eb4: The former addresses products and blog keep are shown as they work. While SEO is off they do not redirect, and the redirect list and the export now show them as off, with the health `kept_by_owner_inactive`; before, they were shown as working. The redirect tester's simulation follows them as the storefront does, and says when one does not redirect.

  A redirect whose target is such an address is still refused, and the message now says what the address is and to choose the product or blog post as the target. The check before saving names a chain once.

  In the redirect tester, a live row passes only when its final page answers with a status below 400: a redirect to the expected address that is not found was counted as passed. Both modes name the same result the same way: the live results gained `gone` and `not_an_address`, which were reported as `redirected` or `not_redirected`, and as `error`.

  For module authors: `UrlAddressSource` gained two optional methods, `redirectsFormerKeys` and `formerKeyTargets`. A source without them behaves as before. A simulated row's `formerKey` also says whether the owner redirects it (`redirects`), and a hop of its `chain` can carry the id of a read-only former-address row.

- ed24460: Listings link a renamed product's new address at once. A change of a product's URL key now drops the
  storefront's cached listings; before, the first visitor after the change still got the old address,
  however long ago it was made. An import that renames many products drops them at most once in 30
  seconds, and once after its end.
- 5a83c48: A product's page description that is derived from its description is cut at the end of a word, with an
  ellipsis, and no longer in the middle of one. The same holds for the description a shared link shows,
  and for the first words of the product content in the product editor.
- 4ada2f5: The product editor lists a product's former addresses again after each save, so the address that a changed URL key replaced shows at once and not only after the page is reloaded.
- 63ae3c6: A product's URL key for a whole sales channel no longer answers "not found" once every language of the channel has a key of its own. While `seo` is on, the old address leads to the product's new address with a permanent redirect, in every language of the channel. The same holds for the Global key when the languages get their own keys one save after another: until now only the language changed last kept a redirect. The key stays the product's, so no other product of the channel can use it.

  **An address that already answers "not found" for this reason is not repaired by the upgrade.** For a Channel key that can be the case since 0.117.0, for a Global key also from earlier releases. To repair one, let one language of the channel use the shared key again ("Use value from _parent scope_"), save, then give it its own key again and save. The address then leads on in every language. A rule in URL redirects does it too. The upgrade does not add these redirects itself, because it cannot tell them from the ones an operator removed on purpose.

- 42903d7: Where two products of a sales channel have the same URL key, the sitemap and the checks of URL redirects now name the product whose page opens. Until now it could be either of the two. This happens when one product has the key set for the channel and the other, with the same Global key, was assigned to the channel later. A product of the channel also opens again where a product outside the channel has its key set there: until now its page answered "not found". No other address changes with the upgrade. The page _URL keys and redirects_ of the catalog documentation has a read-only query that lists such products: give the hidden one its own URL key on that channel.
- 3fbd7d0: Saving a product's texts, images, stock or attributes no longer recompiles the redirects of every sales channel. They are recompiled after a change that can move an address or change who may see it. A module that registers an address source can say the same for its own events through the optional `mayChangeCompiled`; without it, every change event compiles, as before.
- d7d5ae9: A categories import that changes the name, parent, order or visibility of an existing category is now followed by the shop at once, as a save in the category editor is. Before, the category pages, the lists and the menus showed the old state for several minutes, and the search index kept it until the next full reindex. The import announces `category.updated.v1` once for each category that really changed; a file that repeats what the categories hold announces nothing. The search index, the price surface and the page directives answer the whole import once instead of once per category.
- 899b3f0: A categories import now announces `category.created.v1` once for each category it creates, as the admin panel does. When two category changes are saved at the same moment, each save is answered only once its own prices are marked and its cached pages are dropped.
- bae5e94: The price list editor no longer calls the line of a deleted category inactive. Such a price still applies to the products assigned to the category, so the line now says that and how to remove it. The dialog that deletes a category says it too. No price changes. In the API, `inactiveReason` of such a row is now `null`, while `targetDeleted` stays `true`.
- a0c64ca: A categories import that also writes URL keys now announces a category that was saved in the admin panel while the import ran. The import could put such a category back to the value in the file without saying so, and menus, search and the storefront kept showing the other value.
- 1e85c62: A bulk edit of sales channels or categories no longer offers an undo. The undo reported every product as restored and left all of them on the channel or in the category. The operation's page now says that such an edit cannot be undone, for operations finished before the upgrade too. An operation of this kind that was already undone put back only its other fields, such as the status: check its products and, where needed, take them off with another bulk edit.
- 067c630: Packaging units in the product editor: the table stays on screen while it is read again after a save,
  so a refused minimum stays in its field with its message, and the focus stays where it was. A refused
  number of pieces is marked too, with a message of its own.
- 8440cff: The API description publishes what the routes of this module accept where they parse the request themselves, among them every route of the partner API (`/api/v1/external/*`) (#3432). What they accept and answer has not changed.
- 6a3a378: The number of products of a listing narrowed by an attribute no longer takes seconds in a large catalogue (issue #3480). Over 50,000 products, one attribute filter reached the 5-second limit and the page showed no number; it now takes 0.4 s. A category with two attribute filters took 2.5 s and now takes 0.6 s.
- f0dc4a9: Keyboard focus is no longer lost when the page redraws late (issue #3498). After a return was rejected, a customer deleted, or a former spelling of a category's URL key switched off or on again, the page looked for its next control one moment after it had read the record again. When the page had not been drawn by then, focus fell to the start of the page. It now moves once the control is there.
- 29045af: Deleting a product deletes its URL keys on sales channels, so another product can have them; before, giving one to another product was refused with `409 URL_KEY_TAKEN` and an empty `conflicts`. A migration deletes the keys that products deleted earlier left behind. An archived product keeps its keys, and a deleted product's Global key stays taken.
- 9045a60: A text search inside a large category no longer takes a minute in PostgreSQL (#3552). It was slow whenever the search index did not answer: with the search engine down, with the Search module off, and always on `GET /api/v1/external/catalog/products`. The matching products of the category are now found first and the channel is joined to them after that. The filter counts beside a text search are found the same way, with or without a category. The products, their order, the counts and the page cursors stay as they were. No migration.

  A product list with a `q`, in the default ordering or by name, now runs under the 5-second statement time limit a numbered page already has. One that reaches it answers `503 CATALOG_LISTING_TIMED_OUT` instead of holding a database connection. An integration that walks pages sends the same request with the same `cursor` again after a pause; the list ends only with a `200` answer whose `pagination.cursor` is `null`. A text search combined with a price range or a price ordering is unchanged.

- 8ec73a1: The _Inventory_ tab of a product that counts stock per variant shows the totals of its variants and takes no quantity for the product itself, which would not count (#3558).
- c5e5d64: The external catalogue API, the product feeds and the back-in-stock message go by the pieces an order can still take, on hand less reserved, in the warehouses that orders on the channel are placed against. The product page does so already.

  **Other systems receive other values.** `availability` of the external catalogue API and the availability of a feed item turn to `out_of_stock` as soon as every piece is reserved, not when the pieces leave the warehouse, and back when a reservation is released. A warehouse that is switched off no longer counts, and a channel without a warehouse is answered for the default one, not for all. The fields and their possible values stay the same. An API key bound to an organization is answered by the warehouses that organization's orders take stock from. `inventoryAvailabilityPort` answers accordingly, and `resolveAvailabilityBands` takes an optional `organizationId`.

  A customer who waits for a product is told when an order can take it again: after new stock, after a cancelled order and after a stock synchronisation that releases reservations. Nobody is told while every piece is reserved. `POST /api/v1/storefront/inventory/notify-when-available` asks the same warehouses as the product page, so every product whose page offers the message accepts a request.

  `InventoryReservationApplyPort` gains `announceRelease({ productIds })`, called after the transaction of `releaseForOrderItems` has committed. An overlay that replaces the port has to add it.

  Part of #377.

- da8aa8d: The amount, percentage and rate fields of the admin take a comma and a dot as the decimal sign in every browser (#3817). They were the browser's own number field, which drops the sign the browser's language does not use, so `150,50` became `15050`. Text that is not a number, or has too many decimal places, is refused at the field.

  `@endora-commerce/admin-kit/ui` gains `DecimalInput`, the field to use for an amount in a module's screen, and `focusInvalidDecimal` for a screen that saves without the browser's form validation. The controls `platform.number` and `platform.decimal`, a number in a custom field, a number setting and a product attribute of the type _number_ or _price_ use it.

- 509d4d5: Six admin screens (#3838). `Combobox`, and with it every country field, takes text that names one option when the field is left ("PL"), and the only option left by the text on Tab; a list filtered by the server is unchanged. The refusal to issue an invoice names the one seller field that is missing (`details.fields`, and `details.code` when it is one). `/dictionary` asks for the translated languages of a whole list at once: `GET /api/v1/admin/dictionary/translations/:entryType`. The asset library puts an asset's details above the list on a narrow screen and moves the reader there. The new-product form no longer says that the SKU cannot be changed later. A structured setting whose default holds nothing says "Default: empty" instead of `{}`.
- 781d05c: The product's _Inventory_ tab names the sent pieces it counts _Sent, not yet taken off_, and its hint says to type what is on the shelf plus the pieces already sent that on hand still counts, until their order is settled or the ERP's next stock run (#3841).
- 79a5373: The product's _Inventory_ tab shows the reserved pieces not sent yet, those already sent or completed, and what can be ordered, for each warehouse and each variant. Where pieces are already sent, the quantity field says to type what is on the shelf plus that number, also in the two stock-mode dialogs (#3841).
- d2fc964: An admin screen no longer offers what a switched-off module serves. The product editor has no _Inventory_ tab without Inventory; the order rules and the packaging units are then at the end of _Details_. The order page has no _Delivery_ tab without Shipments, no _Clone to quote_ without Quote Requests and no invoice action without Invoices. The customer page has no quote requests on _Activity_ without Quote Requests and no _Reset two-step verification_ without two-step verification (#3845).
- efe9127: On a phone, the lists of redirects and of products have a box that selects the whole page, above the cards (#3869). The redirects list uses the admin kit's `selectionColumn` and `SelectionBar`; its texts `bulk.selected`, `bulk.selectPage`, `bulk.selectRow` and `bulk.clear` are gone.
- 88be8e6: A value a path cannot name answers `400` or `404`, never `500` (issue #3870).

  - `404`: an id that is not a UUID on a product's channel settings and values, a category's page content and an organization's credit limit and two-factor policy. A credit limit for an organization that does not exist answers the same. The two-factor policy of such an organization is no longer stored: it answers `404`, where it answered `200`.
  - `400`: a language or currency code of another form than `en`, `en-GB` or `EUR` (`PUT`), and a display-mode override for a scope other than `organization`, `category` or `product`.
  - An id that is not a UUID when coupons are switched on or off together changes none and answers `updated: 0`, as an unknown promotion does.
  - Answers to a form whose id is not a UUID are refused with `409 FORM_NOT_ACCEPTING`, as for an unknown form, instead of `400`.
  - The refund account of a return that does not exist answers `404` whatever number is sent.

- 3e7d693: The panel writes every amount, count and rate in its own language: `PLN 1,234.56` in English, `1234,56 zł` in Polish, on the quote request screens too. It used to follow the currency, the browser or the screen. A tax rate shows no trailing zero and keeps its decimals (`23%`, `5.5%`). Fields, exports and the API are unchanged (#3882).

  The history of a quote request writes each price with its currency (`PLN 110.00 → PLN 105.00`), and the difference from the reference price reads `−16.67%`. In the `core` bundle, `rfq.detail.history.change.line_agreed_unit_price` and `rfq.detail.history.change.line_proposed_unit_price` no longer have the `{currency}` placeholder: `{before}` and `{after}` carry it. An override that still has `{currency}` keeps working; there it is empty. `rfq.detail.history.money` is no longer used and is gone.

- 0df88b9: The shop's stock answer, the basket check, the placement, the feeds and the external catalogue API use one rule for a product that may be ordered below zero (issue #3884). The external catalogue API marks such a product with `backorder: true` when nothing is left; `inStock` keeps its meaning.
- d8c11f4: The _URL keys and redirects_ page describes how the reference storefront answers a product address it is about to redirect to a language, such as the `x-default` address `/p/<key>` on a channel whose default language carries a path prefix: it first asks `GET /api/v1/catalog/products/resolve/:key` in that language, and when the answer is a redirect with `permanent: true` it sends the visitor straight to the product's address with one `308`, instead of a language redirect followed by the product's own redirect. Nothing the package emits besides that page changes.
- 325e04d: The audit log entry of a category edit now shows the main image before and after. Until now an edit that changed only the image recorded an entry that showed no change.
- 6e0a100: In Polish, the note that ordering below stock is switched off names the setting and the _Ustawienia_ page as the panel does.
- cc95d45: A product address with a character no product key can hold, such as a control character, now answers `404 PRODUCT_NOT_FOUND` on every public and external product read, as the category resolve does.
- cac7c8f: The audit log entry of a product edit now shows every field the edit can write, before and after. Until now a changed SKU was missing from the state after the edit, and the attribute set, the categories, the stock settings and the fulfilment strategy were only named, without their values. The entry of a variant edit now shows the variant's attribute values after the edit too, and a variant edit that changes nothing records none.
- dd8467c: A blog address, a tag, a content block or a content hook looked up with a control character in it is
  answered as not found. Any other request with a character the database does not store is answered
  with `400 VALIDATION_FAILED` and logged as a warning.
- 25b730c: The fields for a warehouse code, a channel's theme code and an attribute option's value again check what is typed: browsers ignored their pattern. In the assets library the button that adds a folder to the root has a name and is no longer inside another button.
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
- Updated dependencies [4a45acc]
- Updated dependencies [50661cf]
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
- Updated dependencies [fa139d3]
- Updated dependencies [cb5fa7f]
- Updated dependencies [2c680f0]
- Updated dependencies [0941166]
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
  - @endora-commerce/mod-custom-fields@0.118.0
  - @endora-commerce/page-builder-core@0.118.0

## 0.117.0

### Minor Changes

- 9719001: Products can be linked as **accessories**, an admin-only link kind beside related, up-sell and cross-sell. A migration widens the `product_links` kind check; its `down()` deletes accessory links before restoring the old check.

  - The admin link routes (`GET`, `POST`, `DELETE` and `PUT …/links/:kind/order` under `/api/v1/admin/catalog/products/:id/links`) read and write `accessory` with the same permissions and audit entries as the other kinds. The same target may be both a cross-sell and an accessory of one product. Product duplication copies accessory links.
  - Accessories never leave the admin: the public `GET /api/v1/catalog/products/:idOrSlug/links` (where `?kind=accessory` answers 400), the product detail `links`, the API-key external detail, the cart up-sell strip, `catalogProductReadPort.listLinksBySourceIds` and the `productLinkService` port all read through one positive allow-list of the three public kinds.
  - The published `productLinkService` port writes the public kinds only: its `bulkCreate` refuses a batch naming any other kind with `400 VALIDATION_FAILED` at `links[<i>].kind`, before anything is written.
  - `catalogProductReadPort.listAccessoryLinksBySourceIds` answers them for admin features such as quote accessory suggestions.
  - The product editor's links tab has an _Accessories_ sub-table and offers _Accessory_ in the kind select; an empty list says that accessories are kept for the admin panel and never shown to customers. No admin screen suggests accessories yet; `POST /api/v1/admin/quote-requests/accessory-suggestions` (`@endora-commerce/mod-quote-requests`) answers them through the admin API.

  The admin product list (`GET /api/v1/admin/catalog/products`) filters by attribute values with repeatable `filter[attr.<key>]=<value>` parameters: OR within a key, AND across keys and with every other filter. The key must be a filterable attribute (else `400 FILTER_NOT_ALLOWED`) and each value must fit its type (else `400 VALIDATION_FAILED` at `filter[attr.<key>]`); a number value is a plain decimal — an optional sign, digits with an optional fraction, an optional exponent — and finite, so `0x10`, `0b1` or `Infinity` is refused. The list's statements run with a 5-second `statement_timeout` while the filter is present; a filter running past it answers `400 VALIDATION_FAILED` with `details: [{ path: 'filter', issue: 'attribute_filter_too_broad' }]`, asking to narrow it (a search term, a category, fewer values). No admin screen offers the filter yet. A variant-axis attribute is matched on the product's live variants, every such key on one and the same variant, and a variant hidden from the administrator by product visibility rules never makes its product match. The page and `pagination.total` honour the filter; the tab `counts` ignore it, as they ignore every other filter. "Select all matching" (`POST …/products/resolve-ids`) takes the same filter as `attributeFilters: [{ key, values }]`. `GET /api/v1/admin/catalog/attributes/by-flag` additionally answers `isVariantAxis` on every row and `options: [{ value, label, labelDefault }]` on select, multiselect and enum rows.

  **Upgrade note — two GIN indexes.** Two migrations create `products_attribute_values_gin` on `products (attribute_values jsonb_path_ops)` and `product_variants_variant_attribute_values_gin` on `product_variants (variant_attribute_values jsonb_path_ops)`. Each build runs inside the migrate transaction and blocks writes to its table until the migrate run ends. To avoid that on a large catalogue, create them beforehand, under these exact names, after which the migrations do nothing:

  ```sql
  create index concurrently if not exists "products_attribute_values_gin" on "products" using gin ("attribute_values" jsonb_path_ops);
  create index concurrently if not exists "product_variants_variant_attribute_values_gin" on "product_variants" using gin ("variant_attribute_values" jsonb_path_ops);
  ```

- 3cc73e1: The `galleryService` registration implements the new `CatalogGalleryPort.primaryImageUrls`, over the same thumbnail → base_image → first by position → legacy `product_assets` chain the catalogue's own listings use, scoped by sales channel and language as the gallery is.
- 0ff5a26: `catalog` contributes a `category` address source to `url_redirects`' `urlAddressSourceRegistry`, beside the `product` source. A redirect rule can name a category as its target, and a category whose URL key changes leaves an automatic redirect from its old address.

  - The source answers a category's effective address per sales channel and language through spec 214's category path functions. It answers on every channel, whether or not the category is assigned to it, and every address is public. An inactive category, one under an inactive parent and a deleted one have no address.
  - It tracks moves (`tracksMoves: true`) with `addressesOf(ids, { includeDependents })` and `listAddresses(channelId, cursor, limit)`. Both answer one address per category, channel and language. `includeDependents` adds the category's live descendants, and `listAddresses` pages by category id and always answers whole categories.
  - It recompiles and reconciles on `category.updated.v1`, `category.url_keys.updated.v1`, `category.created.v1` and `category.deleted.v1`. `changedIds` answers the category the event names.
  - `classifyPaths` answers `live` for every current key of a category at the channel and language, whether it is the effective key, the Channel key or the Global key, and never `former`. `formerAddresses` is empty.
  - An administrator sees categories as on the admin category list: every live category, with `catalog:read`. `visibleToAdmin`, `resolveKeys` (a slug path such as `tools/drills`, or a bare Global key) and `labels` (the category's name in the language asked for, else its slug) apply that rule.

  The registration is a contribution made at boot, so `catalog` works the same with `url_redirects` switched off.

- 1a230ce: **Breaking.** `CatalogCategoryReadPort` gains the required method `reachableStorefrontPaths(categoryIds, channelId)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

  `CatalogCategoryReadPort.reachableStorefrontPaths(categoryIds, channelId)` answers, per category, the logical storefront path in every channel language where an anonymous visitor reaches it (category id → language code, the channel's spelling → path, no language prefix); a category not reached is absent. Only categories the channel shows count, by the rule of `servedOnChannel`, which the category tree and listings follow too.

- 4cab802: **Breaking.** `SeoProductMetaPort` gains the required method `readDirectivesScoped(productId, scope)`, and each row `listScopesForProduct` answers gains the required `directives` (an empty array for a scope with no page directive). An implementation or a test double of that port outside this repository no longer compiles until it has both; a caller needs no change.

  A product's robots directive and canonical override, at Global, a sales channel or a channel language, saved with the product.

  `@endora-commerce/contracts`:

  - `SEO_PRODUCT_DIRECTIVE_FIELDS` (`robots`, `canonical`) and `SeoProductDirectiveField`, a field set of its own beside `SEO_PRODUCT_META_FIELDS`; `PRODUCT_FIELD_SCOPE_SETS` gains `seo:robots` and `seo:canonical` (Global, Channel, Channel × language, no empty override); `FieldPath` is unchanged (the two ports that answer it carry no page directive).
  - `scopedValueChangesSchema.seo` (the product scoped-values save) accepts `robots` (a `SeoPageRobotsToken`) and `canonical` (a canonical cell, as written) in the scoped write encoding. A `null` (empty override) is refused `not_emptyable`, `{ inherit: true }` at Global `inherit_at_global`; at Global, _Index, follow_ and `self` stand for no directive.
  - `SeoProductMetaWritePort.readWithin` / `applyWithin` accept the two fields (`SeoProductWritableField`). A canonical cell with a problem, one naming the product being written, or one naming a page that does not exist is refused `422 SCOPED_VALUE_INVALID` with `details.fields[] = { field: 'seo:canonical', reason: 'invalid' }` and `details.code` `canonical_<reason>` (a `SeoCanonicalProblem`, `target_self` or `target_missing`). A row is deleted only when every column, the directives included, is empty.
  - `SeoProductMetaPort.readDirectivesScoped(productId, scope)` → `SeoProductDirectivesScoped`: the two fields' scoped views (the canonical as its cell) and the canonical override's `SeoDirectiveStatus[]` on the scope's channels.
  - `SeoProductMetaPort.listScopesForProduct` answers, additively, each row's `directives`.
  - `SeoDirectiveStatus.pageNoindex` (optional): the page's own robots directive in force there is `noindex`, so an active canonical has no effect. The editors show such a row as not applying.

  `@endora-commerce/admin-kit`:

  - `CategorySelect` and `CmsPagePicker` accept the optional `invalid` and `ariaDescribedBy`, as `ProductPicker` does, so a host can tie its error to the field.

  `@endora-commerce/mod-seo`:

  - `GET /api/v1/admin/seo/meta/product/:entityId` answers, additively, `directives: { scoped: { robots, canonical }, status }`.
  - The product editor's SEO tab has an _Indexing_ group: the robots directive and the canonical page at the editor scope, where the canonical applies per channel and language, and a warning when a `noindex` page names a canonical page.
  - `CanonicalTargetField`'s `onChange` reports `undefined` for an unfinished choice (a kind with no page picked, an emptied path), so a host keeps what it had rather than reading it as _Not set_.
  - A refused robots directive or canonical page is shown on its own field, and the status list says when it shows saved settings while a change is staged.
  - A path canonical held by a page now names that page's own address, not the path as typed: another letter case or a trailing slash no longer puts a redirecting address into the page head. The stored path is not rewritten.
  - Duplicating a product does not copy the two settings.

  `@endora-commerce/mod-catalog`:

  - The product save writes `seo.robots` and `seo.canonical` through `seo` in its one transaction and audit entry (`seo:robots@<scope>`, `seo:canonical@<scope>` cells); `product.updated.v1` names `seo`, as for the other SEO fields. With `seo` off such a save is `503 MODULE_DISABLED`.
  - The scope overview lists the two fields; `SCOPED_VALUE_INVALID` has a sentence per canonical refusal token.

- 4efdd33: The SEO screen's editor of a category or CMS page has an _Indexing_ section per language: the robots directive and the canonical page of the language row, saved with its metadata by `PUT /api/v1/admin/seo/meta/:entityType/:entityId`.

  - Only what the operator changed is sent, the metadata fields included: a save never re-checks a stored canonical, and never writes an old title or description over one somebody else has saved since.
  - A canonical refused with `422 SEO_CANONICAL_INVALID` shows its `details.reason` beside the field; an unknown reason is shown as refused, without a reason. After a refusal the screen says that nothing was saved, and the focus moves to the refused control.
  - A warning when a `noindex` page names a canonical page; where the canonical applies, per channel and language, from the `GET`'s `directives.status`, and an alert when the CMS page is the home page, whose directives have no effect; where it is the home page on some sales channels only, the alert names them. The two fields are stacked, without source badges: the screen edits one row.
  - While the form has unsaved changes the status list says it shows the saved settings; a validation refusal of `robots` is the robots select's error, worded by the screen (`directives.problem.robots_invalid`), not by the server.
  - _Use inherited_ names the two directives among what it removes. Without `catalog:write` the section is read-only.
  - New bundle keys `directives.screen.title`, `.hint`, `.home`, `.homeOn`, `.refused`, `.readOnly` (English and Polish).

  In both directive editors (this screen and the product editor's SEO tab):

  - The robots choices say what they do in plain words, with the stored token in brackets (`Keep out of search, follow links (NOINDEX, FOLLOW)`).
  - `CanonicalTargetField`: a refusal under _This page_ or _Not set_ is the kind select's error (`aria-invalid`, `aria-describedby`) rather than a paragraph beside it.
  - A kind of canonical page chosen without its page or path says that nothing is chosen yet and the saved setting stays (new key `directives.canonical.pending`).
  - The product tab's _In force here_ note names an inherited canonical page by its name (new key `directives.canonical.named`).
  - No channel id is shown while the channel names load: one placeholder row per status row, in a busy region (`DirectiveStatusSkeleton`).
  - A refused robots choice reads `directives.problem.robots_invalid` in the product tab too.
  - `CanonicalTargetField` takes `source` and shows where the canonical in force comes from, as `RobotsSelect` does. Both take `describedBy`, and both badges describe their control, as the product tab's _In force here_ notes do.
  - `DirectiveStatusList` takes `labelledBy`: the host's heading names the list instead of a second copy of its text.

  `@endora-commerce/mod-catalog`: the Polish label of the scope overview's robots field is _Dyrektywa dla robotów_, the name the SEO editors use.

  In Polish, the _Default robots_ setting is named _Domyślna dyrektywa dla robotów_ (`settingLabels.seo.default_robots.name`), and the texts that quote it follow.

- 15958b1: `SitemapSource` gains the optional `entitiesAtPaths(channel, items)`: which of the source's entities holds each (language, logical path) on the channel, as its current address (`live`) or as a former key its owner still redirects (`former`), keyed by `addressClassKey`. It applies no availability and no audience. A source that does not implement it is unaffected; its paths stay unverified. The built-in `products`, `categories` and `cms` sources implement it over the same lookups their URL address sources already run for `classifyPaths`.

  SEO now checks a path canonical override against these sources every time it is evaluated. A path that is a page's current address on that channel and language is evaluated as that page, with every reason that can make it inactive. A path that is a former key reports that the target redirects. A path that no page holds stays active and unverified. Whether a path is the page's own address is now compared as the storefront router compares paths: letter case, trailing slash, percent-encoding and the default language's prefix are ignored. The stored path is never rewritten.

  The editors' status list can name the page a path resolves to. When a product, category or CMS page changes, the storefront's cached directives of every page that names it by identity are dropped at once; a change of a product's own SEO fields also drops its own.

- 9225636: **Breaking.** A product's URL key set for a whole sales channel is now its address there. Until now the key was saved and reserved, but the store went on using the Global key, so on upgrade the address of every product with such a key changes without anyone's doing. The address used until now leads to the new one with a permanent redirect while the `seo` module is on. The upgrade guide has a read-only query that lists these products with both addresses.

  - The product list, product page, search, product links, carts, comparisons, feeds, documents, `canonical` and `hreflang`, and `CatalogProductUrlKeyReadPort.effectiveKeys` answer the Channel key wherever the product has no key for the language. The sitemap of this release does so already.
  - `GET /api/v1/catalog/products/resolve/:key` answers the product for its Channel key, and one redirect to it for an earlier key. It used to redirect the Channel key to the Global one.
  - The product editor and `GET /api/v1/admin/catalog/products/:id/scoped-values` show the key as the channel's own, and as inherited from the channel in each language. The scope overview no longer lists it among the values that no longer apply, and the completeness check counts it.

  Keys set for one language of a channel, names, descriptions and SEO values were not affected.

- 29c025c: **Breaking.** The product detail response's `paths.xDefault` (`productPagePathsSchema`) is now `string | null`. The catalog sends `null` when the product is not available to anonymous visitors in the channel's default language: that address answers 404, so no `hreflang="x-default"` should point at it. The sitemap already left it out in that case.

  **Breaking (ruling D-307).** Code that assigns `paths.xDefault` to a `string` no longer compiles against this release of `@endora-commerce/contracts`. That includes the product page of a storefront scaffolded before it: `alternateLanguages` in `app/(catalog)/p/[slug]/resolution.ts` returns `Record<string, string>` and holds `'x-default': paths.xDefault`. Replace that line with a guard:

  ```ts
  ...(paths.xDefault !== null ? { 'x-default': paths.xDefault } : {}),
  ```

  A storefront already built against the previous release keeps working, because Next skips a `null` entry in `alternates.languages`. An older backend always sends a string.

- f98cfe2: **Breaking.** Every sales channel gets a sitemap index with files of about 10,000 addresses, built in the background and stored, in place of one document built in a request.

  **Breaking for custom storefronts: `GET /api/v1/catalog/sitemap.xml` answers another document.** It answered a `<urlset>` with every page; it now answers a `<sitemapindex>` that names files at the storefront's own address, such as `https://shop.example.com/sitemap-products-1.xml`. A storefront that proxies this route must also serve those files, from `GET /api/v1/storefront/seo/sitemap/files/:name`. The index does not name the file of the storefront's fixed pages: a storefront that wants it builds its index from `GET /api/v1/storefront/seo/sitemap` and serves the file from `GET /api/v1/storefront/seo/sitemap/pages?path=/&path=/catalog`. The route answers `404` for a channel that advertises no sitemap (closed to anonymous visitors, inactive, `NOINDEX`, or without a storefront address) and `503 SITEMAP_NOT_BUILT` with `Retry-After` until the first build. It answers on a channel closed to anonymous visitors as well, with that `404`.

  - **`@endora-commerce/contracts`**: `SitemapSource`, `SeoSitemapSourceRegistry`, `createSitemapChangeRelay` and the shapes they use, through which a module adds a type of page to the sitemap; an optional `SitemapSource.seoEntityType` names the SEO entity type its pages have. The schemas of the storefront and administrator sitemap reads. The storefront crawler-files response gains `sitemapUrl`, `null` when the channel advertises no sitemap. New error code `SITEMAP_NOT_BUILT`.
  - **`@endora-commerce/mod-seo`**: the registry `seoSitemapSourceRegistry`, the three storefront routes above, and administrator reads with the state of each channel's build, its last failure and its files. `POST /api/v1/admin/seo/sitemap/:channelCode/regenerate` answers `202` when the rebuild is queued. `SeoMetaOverride` is joined by `SitemapChannelState`, `SitemapFile` and `SitemapChannelHostCheck`; `SitemapCache` is removed and its table dropped, its content being derived. `sitemapOptions` keeps `baseUrl`, at which a sitemap is no longer advertised, and `staleAfterMs`, which now applies only without a queue. `bullmq` and `ioredis` are new peer dependencies.
  - **`@endora-commerce/mod-seo` works without `cms`.** It no longer declares `cms` among its dependencies: with `cms` off, the sitemap leaves CMS pages out and the metadata of a CMS page answers `404`.
  - **`@endora-commerce/mod-catalog`, `@endora-commerce/mod-cms`**: contribute the `products`, `categories` and `cms` sources. A channel's sitemap lists the categories assigned to it, or every category when none is assigned.
  - **`@endora-commerce/mod-product-feeds`**: comments only.

- 058e1fd: New module `filter_landing_pages` (`@endora-commerce/mod-filter-landing-pages`): filter landing pages — chosen filter combinations of a category, each with its own address, title, description, heading and content, per sales channel and language. It is on by default and changes no storefront answer until a landing page is defined.
- 5aa6ae0: `catalogCategoryReadPort.reachableStorefrontPaths(categoryIds, channelId)` answers the storefront paths of the categories the sales channel shows: on a channel with assigned categories, those assigned together with every parent category; on a channel with none, every category. The channel's sitemap lists categories by the same rule.
- 5181a5a: Issue #2670 — a large categories file that cannot start is refused as a whole, and a write that changes no URL key does not wait for one.

  - **`@endora-commerce/mod-catalog`**: a categories file with more than 64 keys waits at most 30 s for the category URL-key namespace, held by another such file or by key writes in flight. A file whose wait runs out is now refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing, where it answered `500 INTERNAL`; the import route answers that refusal, as it answers every other whole-file refusal. The sentence is in English and Polish.
  - **`@endora-commerce/mod-catalog`**: a category key write whose keys all equal the stored ones — the category editor's save of a name, which always sends the URL key, a `PATCH …/categories/:id` with the same `slug` and `channelUrlKeys`, or `setUrlKeys` with the stored keys — takes no namespace or key lock. So it no longer waits for a large categories file, and is never refused `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`. A write that changes a key waits as before. The admin create always writes a key, so it always waits.
  - **`@endora-commerce/contracts`**: `ERROR_CODES` gains `CATEGORIES_IMPORT_IN_PROGRESS`.

- bed8a2e: Issue #2670 — disabling a category's former spelling can now be undone by an operator.

  - **`@endora-commerce/mod-catalog`**: new route `POST /api/v1/admin/catalog/categories/:id/former-spellings/:renameId/disable/undo` (`catalog:write`). It runs the Command `category.former_spelling.disable.undo`, after which the old spelling answers its 308 again. It answers 200 with `{ data: { undoStatus, reverted, conflicts } }`, the shape of the catalogue's bulk-operation undo; `404 NOT_FOUND` when there is nothing to undo (never disabled, already undone, or another category's record), and for a malformed category or record id, as for an unknown one; `409 VERSION_CONFLICT` when the record changed after it was disabled, in which case nothing is written. In the category panel, a disabled former spelling stays under _Former spellings (upgrade)_, marked as off with the date it was disabled, and has an _Undo_ control. The new labels are in English and Polish.
  - **`@endora-commerce/contracts`**: new `categoryFormerSpellingUndoResponseSchema` and its type `CategoryFormerSpellingUndoResponse`. Each `upgradeRenames` entry of `GET …/categories/:id/url-keys` gains the optional `legacyRedirectDisabledAt` (when an operator disabled the redirect, else `null`) and `legacyRedirectUndoable` (the disable can be undone). A response without either field still parses.

- 342e48a: Issue #2670 — a category URL-key write that waits too long for another save of the same category or key says so, and a smaller categories file that cannot start is refused as a whole.

  - **`@endora-commerce/mod-catalog`**: a category key write waits at most 5 s for the category's row and for each URL key it writes, while another save holds them. A write whose wait runs out is now refused `409 CATEGORY_URL_KEY_WRITE_CONTENDED`, with nothing written, where it answered `500 INTERNAL`: the admin create, update and delete (`POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id`, `DELETE …/categories/:id`) and `catalogCategoryCommandPort.setUrlKeys`. Sending it again in a moment succeeds. The sentence is in English and Polish.
  - **`@endora-commerce/mod-catalog`**: a categories file with at most 64 keys whose wait for a larger file runs out is now refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing, like a larger file, where it reported `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS` as the row error of the row that waited. A categories file whose row or key wait runs out is refused as a whole with `409 CATEGORY_URL_KEY_WRITE_CONTENDED` and imports nothing. The admin and port writes keep `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`.
  - **`@endora-commerce/contracts`**: `ERROR_CODES` gains `CATEGORY_URL_KEY_WRITE_CONTENDED`.

- 2dd069e: Issue #2670 — the category panel edits a category's URL keys per sales channel and language.

  - **`@endora-commerce/mod-catalog`**: the category editor calls the slug field "URL key" (the Global key). Below it, a collapsed section "Different address per sales channel or language" lists every sales channel with its Channel key and each of its languages with its Channel × language key, the storefront address in effect there and where that key comes from. A cell either uses the key above it or holds a key of its own; clearing it makes it use the key above again. Key edits count in the panel's unsaved changes and are saved by the panel's one Save, in the same `PATCH …/categories/:id` (`channelUrlKeys`). A key another category already uses is shown under its cell with that category's name, and nothing is saved. A key kept for a language its channel no longer offers is listed as "No longer applies" and can be removed. Without `catalog:write` the URL key and the section are read-only. A category the upgrade renamed shows which key it had before and why it changed, with a warning where the storefront's order between two categories was undefined; spellings the upgrade replaced are listed read-only with the address each one leads to on every channel, and an operator with `catalog:write` can switch one off. Every new label is in English and Polish.

- 77e1d33: **Breaking.** Issue #2670 — the categories file carries each category's URL keys per sales channel and language, and matches rows by `id`.

  - **`@endora-commerce/mod-import-export`**: the categories export writes `id` first, then the existing columns, then one `urlKey@<channel code>` column per sales channel followed by one `urlKey@<channel code>/<language>` column per language the channel offers, channels by code. A cell holds the category's own key at that scope and is empty where the category inherits. On import the same columns are read with the products file's header grammar (channel codes and languages compared ignoring case): a key sets it, `INHERIT` removes the own key, an empty cell changes nothing and `NULL` or a key outside the grammar is a row error. An unknown channel code, a language the channel does not offer, a scope named twice, or `slug` together with `urlKey` refuses the whole file with `400 VALIDATION_FAILED`. A bare `urlKey` column is accepted as the Global key column in place of `slug`, and a refused Global key is then reported under `urlKey`. `ProductsFileError` now extends the new `ImportFileError`, which every file-level refusal of an adapter throws.
  - **`@endora-commerce/mod-catalog`**: `catalogBulkImportPort.importCategories` writes every key through the category URL-key writer, inside the file's one `catalog.categories.import` Command. A row with `id` is matched by it (an unknown id is a row error) and its `slug` renames the Global key; any other row is matched by its slug after normalisation (NFC, lower case), among live categories only. A taken Channel or Channel × language key, a rename to a taken Global key, and each new key beyond the file's 1 000th are reported in `fieldErrors` (`CATEGORY_URL_KEY_TAKEN`, `CATEGORY_SLUG_TAKEN`, `limit_reached`) and the rest of the file applies; a slug outside the key grammar, or a new category whose Global key another live category holds (`CATEGORY_SLUG_TAKEN`), is a row error and the file applies nothing. New categories are created before the file's renames and key changes. A key equal to the stored one is not written, so a file exported and imported unchanged writes no key and announces nothing. The audit entry's after-state gains `urlKeys: { written, skipped }` when the file wrote or refused a key. Each category whose keys changed emits `category.url_keys.updated.v1` once, and `category.updated.v1` too when its Global key changed. New `exportCategoryUrlKeys()` answers every live category's own Channel and Channel × language keys.
  - **`@endora-commerce/contracts`**: `CategoryImportRow` gains the optional `id` and `urlKeys` (`CategoryImportUrlKey[]`: a `CategoryUrlKeyWrite` on a channel, with the file `column` echoed in `fieldErrors`). `CatalogBulkImportPort` gains `exportCategoryUrlKeys(): Promise<CategoryUrlKeyExportRow[]>`. The doc comment of `BulkImportReport.fieldErrors` names the categories codes.

  **Breaking change.** A categories file is now held to the URL-key grammar: a `slug` that is not lower-case words joined by hyphens (at most 160 characters) after NFC and lower-casing — `akcesoria_ogrod`, `wiertarki.html` — is a row error, and the file applies nothing; rename such a row's slug in the file before importing it. A slug in another case names the existing category instead of creating a second one, and a row no longer matches a deleted category. The export has more columns than before, so a tool that reads it by position must read it by header. An implementation of `CatalogBulkImportPort` outside this repository must add `exportCategoryUrlKeys`. The upgrade note is _Categories get URL keys per sales channel and language_ on the 0.117.0 upgrade page.

- 52c8a1b: Issue #2670 — a category URL-key write that runs out of time waiting for a categories file says so.

  - **`@endora-commerce/mod-catalog`**: while a categories file with more than 64 keys imports, it holds the category URL-key namespace, and every other category key write that changes a key waits for it for at most 30 s: the admin create, update and delete (`POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id` with a changed `slug` or `channelUrlKeys`, `DELETE …/categories/:id`), `catalogCategoryCommandPort.setUrlKeys`, and a smaller categories file. A write whose wait runs out is now refused `409 CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`, with nothing written, where it answered `500 INTERNAL`; sending it again once the file has finished succeeds. A smaller categories file whose wait runs out is refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS` and imports nothing. The category panel shows the refusal's sentence, in English and Polish, and keeps the unsaved edits.
  - **`@endora-commerce/contracts`**: `ERROR_CODES` gains `CATEGORY_URL_KEYS_IMPORT_IN_PROGRESS`.

- cd58730: **Breaking.** Issue #2670 — categories get URL keys per sales channel and language, the model products already have. A category's `slug` is its **Global key**; a new `category_url_keys` table holds its **Channel** key and its **Channel × language** keys, and the effective key at a channel and language is the narrowest one present. One writer holds the rules: a key text names at most one live category — among Global keys everywhere, among a channel's keys on that channel, and never another category's Global key. The admin create and update (`POST /api/v1/admin/catalog/categories`, `PATCH …/categories/:id`) accept `channelUrlKeys` (and `confirmRedirectShadows`, reserved for the URL redirects warning); `GET …/categories/:id/url-keys` answers the Global key, the own keys, the effective key and its path for every sales channel and language, and what the upgrade changed on the category; `POST …/categories/:id/former-spellings/:renameId/disable` switches off one old spelling's redirect without deleting its record. `catalogCategoryCommandPort.setUrlKeys` writes keys in integration mode (a taken key is skipped and reported, the rest written) and `catalogCategoryReadPort.effectiveUrlKeys` reads effective keys per channel language. Both are required methods: an implementation or a test double of `CatalogCategoryCommandPort` or `CatalogCategoryReadPort` outside this repository must add them. A key write emits the new internal event `category.url_keys.updated.v1`, and `category.updated.v1` as well when the Global key changed. New error codes: `CATEGORY_URL_KEY_TAKEN` and `CATEGORY_NOT_FOUND`; `BulkImportReport.warnings` gains the `url_key_shadows_redirect` kind (see the second breaking change below). New contracts: `category-url-keys` (the key grammar, `categoryPath` and `categoryLogicalPath`, the resolve, admin and write-outcome shapes).

  **Breaking change.** A Global key is now unique among **all** live categories, not per parent: a slug equal to another live category's slug, or to one of its Channel or Channel × language keys, is refused `409 CATEGORY_SLUG_TAKEN` where a duplicate under another parent used to be accepted (the admin routes and the command port; `details.conflicts[]` names each holder, `details.slug` is kept, and **`details.parentCategoryId` is removed** — the key is no longer unique per parent, so a client that read it must read `details.conflicts[]` instead). The upgrade migration renames duplicate live slugs — the category the storefront showed at that address keeps it, every other one becomes `<parent slug>-<slug>` (then `-2`, `-3` …) — and those renamed duplicates were unreachable at their address before, since the storefront showed the first match. It also respells every live slug outside the key grammar (upper case, `_`, `.`, diacritics) with the platform's one slug builder; the old spelling keeps answering a permanent redirect to the category once the storefront resolve ships. Every change is recorded in `category_upgrade_slug_renames` (category, old and new slug, reason, whether the storefront's order between two holders was undefined) and raised as a migration `NOTICE`; after the upgrade, catalog announces each changed category once, so search, menus and sitemaps catch up. Rolling the migration back keeps the renamed slugs and the record.

  **Breaking change (ruling D-307).** The import report that `CatalogBulkImportPort.importCategories`, `CatalogBulkImportPort.importProducts` and `InventoryStockImportPort.importStockLevels` return carries its `warnings` as the new `BulkImportWarning[]`: a `kind` and the optional fields `index`, `column`, `locale`, `sourceChannel`, `products`, `key` and `ruleIds`, each kind filling the fields it names. Before, each kind was its own object type with required fields, so code that read a field after narrowing on `kind` must now handle `undefined`. The kinds gain `url_key_shadows_redirect` (a categories import wrote a URL key whose address is the exact source of an enabled URL redirects rule; it carries `index`, `column`, `key` and `ruleIds`), so a consumer switching exhaustively over the warning kinds must handle it. `BulkImportWarningKind` is now marked `@extensible`: a later release may add a kind without a break, and a consumer keeps a default branch that shows the row and column a warning names, otherwise a generic warning, and ignores fields it does not know. The admin products import screen does the same for a kind it has no sentence for. The upgrade note is _Import report warnings are one flat type with an extensible kind_ on the 0.117.0 upgrade page.

- c23145e: Issue #2670 — a category URL key whose new address is where a URL redirects rule starts is asked about or reported, while the URL redirects module is on.

  - **`@endora-commerce/mod-catalog`**: before a category key write, catalog asks `urlRedirectRuleReadPort.rulesAtSources` which enabled exact-address rules start at the addresses the write gives the category (a new key at its scope, a new Global key on every channel), on that channel or on all channels, in that language or in none, leaving out rules that lead to the category itself. The admin `POST` and `PATCH …/catalog/categories` refuse such a write with `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT`, `details.shadows[]` listing `{ channelId, channelCode, languageCode, key, path, ruleId, applies }`, and write nothing; the same request with the keys in `confirmRedirectShadows` saves, and its audit entry's after-state carries `confirmedRedirectShadows: [{ key, ruleIds }]`. `catalogCategoryCommandPort.setUrlKeys` writes the key and adds `warnings: [{ kind: 'shadows_redirect', ruleId, applies }]` to its outcome. The categories file writes the key and adds `{ kind: 'url_key_shadows_redirect', index, column, key, ruleIds }` to the report's `warnings`, asking once per sales channel for the whole file, in lookups of at most 1,000 addresses; in the file, a rule that leads to the row's own category is reported too. The category editor turns the refusal into a confirmation naming each address with its sales channel and whether its rule applies always or only when no page is found, and says that a rule that always redirects gives way to the category on a channel that requires signing in or when its target is not public: Cancel saves nothing, Save anyway sends the request again with the keys confirmed. The manifest declares `urlRedirectRuleReadPort` as a `degrades-without` edge on `url_redirects`: while that module is off the port is not resolved, nothing is asked and nothing is reported. The error code `CATEGORY_URL_KEY_SHADOWS_REDIRECT` has an English and a Polish message.
  - **`@endora-commerce/mod-import-export`**: a categories file that names its Global key column `urlKey` reads that column in a redirect warning too.
  - **`@endora-commerce/contracts`**: `ERROR_CODES.CATEGORY_URL_KEY_SHADOWS_REDIRECT`; `categoryUrlKeyShadowsRedirectDetailsSchema` entries carry `channelCode`.

  **Behaviour change.** With URL redirects on, an admin category save whose new key lands on a redirect rule's address answers `409 CATEGORY_URL_KEY_SHADOWS_REDIRECT` until it is sent again with `confirmRedirectShadows`. An API client that saves category keys should read `details.shadows` and confirm, or choose another key.

- 09527c1: **Breaking.** Issue #2670 — the storefront serves and links every category on its effective URL key at the request's sales channel and language.

  - **`@endora-commerce/mod-catalog`**: new public route `GET /api/v1/catalog/categories/resolve/<key>` (optional `?channel=` and `?language=`). It answers `{ kind: 'category', categoryId, key, globalKey, paths: { canonical, alternates, xDefault } }` for the effective key; a `308` redirect for another current key of the category at that channel and language, a case variant of one, or a spelling the upgrade respelled; a `307` redirect for the effective key of another channel language; and `404 CATEGORY_NOT_FOUND` for a key of no reachable category (inactive, under an inactive ancestor, deleted or unknown). A respelled spelling whose redirect was switched off, or whose category is no longer reachable, answers that 404 too — never a redirect to another category that holds the same key in lower case. `?channel=` naming another channel than the one the request resolved answers `400 VALIDATION_FAILED`; a `?language=` the channel does not offer answers in the channel's default language. The route is the named parameter `:key`, and a key of up to 160 characters in any script reaches it. `GET /api/v1/catalog/categories` nodes and the product detail's `categories[]` carry `urlKey`, the effective key at the request's channel and language; `slug` stays the Global key, which `filter[category]` keeps narrowing by. Neither carries a path: a consumer builds the category's link with `categoryLogicalPath(urlKey)` from `@endora-commerce/contracts`.
  - **`@endora-commerce/contracts`**: `CategoryNode` / `categoryNodeSchema` and `productDetailSchema.categories[]` gain the required `urlKey`. `categoryLogicalPath(key)` (`/c/<encoded key>`, before the language prefix) is the way to build a category's storefront link from it; the storefront localises the result.
  - **`@endora-commerce/mod-seo`**: the sitemap lists each member category once per channel language on its effective key there, through `catalogCategoryReadPort.effectiveUrlKeys`. A member category under an inactive or deleted ancestor is no longer listed, since its key answers 404. `category.url_keys.updated.v1` and `category.updated.v1` mark every sitemap stale.
  - **`@endora-commerce/mod-megamenu`**: category links and category trees link each category on its effective key at the menu's channel and language. `category.created.v1`, `category.updated.v1`, `category.deleted.v1` and `category.url_keys.updated.v1` drop every cached menu and post the storefront revalidation. The `categories` member of `MegamenuCrossModulePorts` now also picks `effectiveUrlKeys`.
  - **`@endora-commerce/cms-components`**: the category list and grid blocks link each category on `categoryLogicalPath(urlKey)`, and on its Global key when the tree has no `urlKey`. `CmsCategoryNode` and `CatalogCategoryItem` gain an optional `urlKey`; `filterCategories` and `flattenCategories` carry it, and `categoryItemPath` builds the link. Selection by stored Global keys is unchanged.

  **Breaking change.** `CategoryNode` / `categoryNodeSchema` and `productDetailSchema.categories[]` in `@endora-commerce/contracts` gain the required `urlKey`. An integrator that builds these values by hand — a theme's fixtures, a mock, a proxy that assembles a tree — must add it, or the value no longer type-checks or parses. One that only reads them needs nothing, and builds a category's link with `categoryLogicalPath(urlKey)`. The upgrade notes are _Category reads carry each category's URL key_ and _Categories get URL keys per sales channel and language_ on the 0.117.0 upgrade page.

- 572b331: Issue #2670 — when the upgrade could not tell which of two categories the storefront showed at a shared address, the category panel now names the other category.

  - **`@endora-commerce/mod-catalog`**: the upgrade record `category_upgrade_slug_renames` gains `tie_category_id`, the other category of a tie, written by the upgrade migration (`null` when there was no tie). The category panel's tie warning names that category, and a link opens it in the panel. Once that category has been deleted, the warning says so and has no link. The new labels are in English and Polish.
  - **`@endora-commerce/contracts`**: each `upgradeRenames` entry of `GET …/categories/:id/url-keys` gains the optional `tieWith`: the other category's id, and its names and Global key while it exists (`null` once it is deleted). `tieWith` is `null` when the rename was no tie. A response without the field still parses.

- 76c7bfd: SEO metadata columns in the products file (`specs/216-seo-metadata-import-export/`, PR-1 step B and the products export). Products only: no other entity gains SEO columns.

  - `@endora-commerce/mod-import-export`: a products file can carry `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription` and `seo:ogImageUrl` at every scope of the products grammar (`seo:<field>`, `seo:<field>@<channel>`, `seo:<field>@<channel>/<language>`, `seo:<field>[<locale>]`). They are imported only through a profile with `allowSeoColumns` (**Allow SEO metadata columns**). The setting defaults to `false`, and every existing profile reads `false` after the migration, so an existing profile imports no SEO value until it is switched on. Through a profile without it, the columns are ignored and the report carries one `seo_columns_ignored` warning. Through a profile with it while `seo` is off, the whole file is refused with `400 VALIDATION_FAILED`, one header issue per SEO column. Each issue carries `code: 'seo_switched_off'` and its `column` beside `path` and `issue`, and the admin import screen words the refusal in the operator's language. A refused SEO cell is a field error with its own code (`too_long`, `unsafe_url`, `inherit_at_global`, `not_supported`), and the rest of the row is imported. These are new codes for new columns: no code the API already returned changes from `invalid`. A title over 60 characters or a description over 160 characters is imported with a `seo_display_length` warning (`column`, `limit`, `rows`, `firstRows`).
  - `@endora-commerce/mod-import-export`: the products import hands rows to `catalogBulkImportPort.importProducts` in calls of at most 1 000 rows instead of one call per row. Each product is still its own transaction, so a refused row is reported on its own and the other rows are written.
  - `@endora-commerce/mod-import-export`: `GET /api/v1/admin/export/products.csv?columns=all|catalog|seo` (default `catalog`). Existing callers see no byte change: the default export is the file as before, with no SEO column and no byte order mark, whether `seo` is on or off. `all` adds the SEO columns where any product holds its own SEO value, and `seo` is `sku` plus the SEO columns only. Both start with a UTF-8 byte order mark. The Global SEO columns come after the fixed columns, and a product without a Global value gets an empty cell there, not `INHERIT`. The scoped ones come after the catalog columns. `seo` answers `400` while `seo` is off, and `all` then carries no SEO column. When the SEO columns would take the file past 500 columns, the export answers `422 IMPORT_EXPORT_TOO_MANY_COLUMNS`, `details: { columns, limit }`. `catalog` is never refused for its width.
  - `@endora-commerce/mod-import-export`: import profiles carry `allowSeoColumns: boolean` in every answer, and `POST` / `PATCH …/import-export/profiles` take it. The setting is audited like the profile's other settings.
  - `@endora-commerce/contracts`: `importProfileSchema` gains `allowSeoColumns: boolean`. `createImportProfileRequestSchema` takes it as optional, default `false`, and `updateImportProfileRequestSchema` takes it alone. Code that builds an `ImportProfile` value by hand has to add the field. New exports: `importExportImportReportSchema` and `ImportExportImportReport` for the import centre's report, `importExportReportWarningSchema` for its warning kinds (`unmapped_locale`, `url_key_shadows_redirect`, `seo_columns_ignored`, `seo_display_length`), `IMPORT_REPORT_FIRST_ROWS_MAX`, `productsExportQuerySchema`, `PRODUCTS_EXPORT_COLUMNS_MAX` (500), `importExportTooManyColumnsDetailsSchema`, and `ERROR_CODES.IMPORT_EXPORT_TOO_MANY_COLUMNS`.
  - `@endora-commerce/contracts`: `CatalogBulkImportPort.importProducts(rows, { dryRun, writeSeo })` adds the optional `writeSeo` option, and `exportScopedValues({ columns })` adds the optional `columns` option (`'all' | 'catalog' | 'seo'`). `ScopedValuesExport` gains the optional `globalColumns` and `seoScopedColumns`. Existing callers and implementations compile unchanged.
  - `@endora-commerce/contracts`: `SeoMetaOverrideReadPort` (container name `seoMetaOverrideReadPort`) with `listProductOverrides(cursor, limit)`, and `SeoProductOverrideRow`.
  - `@endora-commerce/contracts`: the product editor's save body (`scopedValueChangesSchema.seo.ogImageUrl`) uses `ogImageUrlSchema`. It now accepts a path on the site, such as `/media/drill.jpg`, and refuses writing an address with a user name or password, such as `https://user:pw@host/x`, which it accepted before. That address is refused with `400 VALIDATION_FAILED`, as other invalid values are. Only a save that writes `ogImageUrl` is checked: a value already stored like that does not block saving the product's other fields.
  - `@endora-commerce/mod-seo`: provides `seoMetaOverrideReadPort`. `listProductOverrides` pages every stored product override, own values only, in (product, channel, language) order, using a keyset cursor of at most 1 000 rows a page. Resolving it while `seo` is off throws `ModuleDisabledError`.
  - `@endora-commerce/mod-catalog`: `exportScopedValues` adds each product's own SEO values from `seoMetaOverrideReadPort` while `seo` is present. Values at a channel the product left, or in a language the channel dropped, are not exported. The new `degrades-without` edge on `seoMetaOverrideReadPort` reads: "the products export carries no SEO columns".

- 4974914: **Breaking.** `SeoProductMetaWritePort` gains a required method, `checkCells(input: { cells: readonly SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]>`. A caller of the port is unaffected. A class that implements the port outside `@endora-commerce/mod-seo`, such as an overlay's or a test double, no longer compiles until it adds the method. An implementation with no checks to make answers `{ ok: true, op: cell.op }` for each cell, in order. Ruled under D-307.

  The seams for SEO columns in the products file (`specs/216-seo-metadata-import-export/`, PR-1 step A). Products only. No import or export adapter turns them on yet, so an import or an export behaves exactly as before.

  - `@endora-commerce/contracts`: `SEO_PRODUCT_FILE_COLUMNS` lists the products file's SEO value columns as `SeoFileColumn` rows (`field`, `column`, `position`, `displayLength`, `nullCell`): `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`. `SEO_TITLE_DISPLAY_LENGTH` (60) and `SEO_DESCRIPTION_DISPLAY_LENGTH` (160) are the lengths a title and a description are displayed at. `SeoColumnFamily` is the open `seo:${string}` family. `SeoProductCellCheck` and `SeoCellCheckAnswer` are the input and the answer of `checkCells`.
  - `@endora-commerce/contracts`: `ProductImportCell.field` accepts `FieldPath | SeoColumnFamily`. It only widens what a caller may pass. `FieldPath` is unchanged. An implementation of `CatalogBulkImportPort.importProducts` that switches exhaustively on `cell.field` needs a branch for the other `seo:` names.
  - `@endora-commerce/mod-seo`: `checkCells` answers a refusal code for each cell before anything is written, with the same codes a product save refuses with (`too_long`, `unsafe_url`, `inherit_at_global`, `invalid`) and `not_supported` for a field it does not know. It looks up whether each page exists once per page type per call, reading at most 1 000 ids at a time, and a page whose owning module (`catalog`, `cms`) is off counts as not existing. If `checkCells` itself throws, the products import call fails before anything is written. No code a product save already returns changes.
  - `@endora-commerce/mod-catalog`: the composed products import service takes `importProducts(rows, { dryRun, writeSeo })`. With `writeSeo` set and `seo` present, a row's SEO cells are checked once per call and written in the row's own `product.scoped_values.import` Command, beside its other cells and in the same audit entry (`seo:<field>@<scope>` before and after). A refused cell becomes a field error for that cell, and the rest of the row applies. A cell equal to what is stored writes nothing. Without `writeSeo`, or with `seo` off, every SEO cell is still refused `not_supported`. `CatalogBulkImportPort` itself is unchanged.
  - `@endora-commerce/mod-seo`: `readWithin` and `applyWithin` of `seoProductMetaWritePort` throw a plain `Error` for a field outside `title`, `description`, `ogTitle`, `ogDescription` and `ogImageUrl`, instead of answering it as inherited or dropping it. `applyWithin` refuses an op other than `set`, `empty` or `inherit` as `invalid` (422) instead of clearing the stored value. A caller that sends only those five fields and those three ops sees no change.
  - `@endora-commerce/mod-catalog`: `product.updated.v1`, the product Commands' audit `changedFields` and their hook data now also list `seo:<field>` for each SEO field written, beside `seo` (for example `['name', 'seo', 'seo:title']`). This applies to the editor's save and to the products import. External webhook receivers of `product.updated.v1` get the same entries. A reader that looks for `seo` keeps working. A reader that compares the whole list exactly sees the extra entries.
  - `@endora-commerce/mod-catalog`: the `seoProductMetaWritePort` absence sentence in the manifest now covers the products import.
  - `@endora-commerce/mod-search`: a `product.updated.v1` whose every changed field is `seo` or `seo:<field>` no longer re-indexes the product, because search indexes no SEO field. An event without `changedFields`, or naming any other field, re-indexes as before.

- 0d34baf: The `category` address source that `catalog` contributes to `url_redirects` follows the sales-channel category rule: a channel with category assignments shows a category only when it and every one of its ancestors are assigned there, and a channel with none shows every category. A category a channel does not show has no address there.

  - `@endora-commerce/mod-catalog`: `compileAddresses`, `visibleAddress`, `addressesOf` and `listAddresses` answer a category only on the channels that show it, and `classifyPaths` no longer answers `live` for the path of a category the channel does not show, so a manual rule from that path is served while the storefront answers `404` for the category. A category that a channel stops showing, or shows again, has not moved: no automatic redirect is recorded for it. The source now also names `sales_channels.membership_changed`. Its `changedIds` answers `'*'`, the whole type, for a category's membership change and for `category.deleted.v1`, because either can switch the channel between showing every category and showing only the assigned ones. It answers `[]` for another member type's membership change. `classifyCategoryPaths` takes an optional `scope`, as `listCategoryStorefrontPaths` does.
  - `@endora-commerce/mod-url-redirects`: a membership change that an address source names asks for the reconcile of that source's type, and compiles only the channel the change names, as any membership change does, rather than every channel.

- 1b29a77: **Breaking.** A sales channel with category assignments now shows only the categories assigned to it. A category is shown on such a channel when it and every one of its ancestors are assigned there. A channel with no category assignments still shows every category.

  - `@endora-commerce/contracts`: `CatalogCategoryReadPort.servedOnChannel(categoryIds, channelId)` answers which of the given categories a channel shows: live, active, every ancestor active, and assigned under the rule above. A channel id that names no channel shows nothing. **It is a new required method**: an implementation of `CatalogCategoryReadPort`, and a test double of it, must add it.
  - `@endora-commerce/mod-catalog`: the storefront category tree (also served by `GET /api/v1/external/catalog/categories`), the category page content, the `/c/` key resolve, the listing's `filter[category]` and its facets, the categories named on product cards and on the product page all follow the rule. A category the channel does not show answers `404 CATEGORY_NOT_FOUND`, and narrows a listing to nothing. The tree and content reads accept a `channel` query parameter and refuse one that differs from the channel the request resolved to. A child category created in the admin or by the bulk import copies its parent's channel assignments, and a root category keeps the binding to the default channel. On upgrade, a migration assigns every live category that is on no sales channel to the system-default channel; a category already on another channel is left where it is. A change to a category's channel assignment flushes the cached category reads.
  - `@endora-commerce/demo-composition`: the demo category tree is assigned to the system-default channel, as its products are, and those assignments are withdrawn on reset.

- 0163748: **Breaking.** `CatalogCategoryReadPort` gains the required method `channelRestrictsCategories(channelId)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

  The category editor's _Sales channels_ section sits after the editor's Save row and says more about what a channel shows, and an assignment of a deleted category no longer counts towards a channel's category assignments (issue #2680).

  - `@endora-commerce/contracts`: a new admin zone, `category.editor.immediate`, for the category editor's sections that write at once, after its Save row. Its props are `CategoryEditorImmediateZoneProps`: the category editor's props without `saveSession`, which such a section never joins. `categoryChannelVisibilityEntrySchema` gains `assignedCategoryCount`, the number of live categories assigned to the channel. `CatalogCategoryReadPort.channelRestrictsCategories(channelId)` answers whether a channel has any assignment of a live category, that is whether it shows only its assigned categories.
  - `@endora-commerce/mod-catalog`: the category editor renders `category.editor.immediate` after the main image, outside what Save covers, with `openCategory`. Which categories a channel shows now counts only assignments of live categories: deleting a category leaves its channel assignments in place, but they no longer count, so deleting a channel's last assigned category makes that channel show every category again, and a channel with one live and one deleted assignment shows only the live one's subtree. `GET /api/v1/admin/catalog/categories/:id/channel-visibility` answers `assignedCategoryCount` for every channel, counting live categories only and reading every channel's count in one statement; `channelHasCategoryAssignments` is `false` on a channel whose only assigned categories are deleted.
  - `@endora-commerce/mod-search`: `category.deleted.v1` also compares the category scope of each channel the deleted category was assigned to, as a category leaving the channel does: a channel whose scope flips, because its last live assignment was deleted, has every product re-projected, any other channel the deleted category's subtree, and the new scope is recorded only once the marks are stored. Whether a channel has category assignments is asked of `catalog` (`channelRestrictsCategories`) instead of read from the membership rows.
  - `@endora-commerce/mod-sales-channels`: the category editor's channel membership is contributed to `category.editor.immediate` instead of `category.editor.after`, under an `h3`. Removing a channel's only assigned category asks first, naming the channel, because the channel then shows every category again; the question also opens when that count is unknown. The section's description adds that removing a category from a channel also hides its subcategories there, unless it was the channel's only assigned category, and a line names the channels the category is not assigned on ("Not assigned on: …", in Polish "Nieprzypisana w kanałach: …") among those with category assignments. Each _Remove_ button is named by its channel ("Remove from retail", in Polish "Usuń z kanału retail"), on the product editor too. `EntityChannelMembership` gains the optional `confirmRemove` and `headingLevel` props.

- e3a5cd1: The category editor shows and edits a category's sales channels, and says which storefronts show the category (issue #2680).

  - `@endora-commerce/mod-sales-channels`: the category editor gains a _Sales channels_ section, after the price display mode, for operators holding `sales_channels:read`; adding and removing a channel takes `catalog:write` and `sales_channels:write` and applies immediately. The section explains that a channel with no category assigned shows every category, and that a channel with at least one shows only the assigned categories whose parent categories are all assigned there too; a category in no channel says it is shown on every channel that has no category assigned. Under an assigned channel where the category is still not shown, it names the parent categories that are not assigned there, root first, at most three by name followed by how many more; each name opens that category in the category editor, asking once about unsaved edits, and links to it in the category tree where the editor cannot open it in place. Adding a category to a channel that has no category assigned yet asks first, because every other category then disappears from that channel's storefront; an add made while the channel's state is still loading waits for it, and an add whose state is unknown (the read failed, or the operator lacks `catalog:read`) asks as well. The question opens with focus on _Cancel_. The notes need `catalog:read`; without it the list is shown without them. On the product editor and the category editor alike, "Applies immediately" sits right-aligned beside the section heading, the channel picker shrinks beside an _Add_ button that keeps its width, adding or removing a channel is announced to screen readers, and focus moves to the channel list, which shows a focus ring, while the list stays in place as it reloads instead of showing the loading text. `EntityChannelMembership` accepts optional `description`, `rowNote`, `confirmAdd` and `emptyText` props.
  - `@endora-commerce/mod-catalog`: the category editor hands `category.editor.after` an `openCategory` callback that opens another category in the editor through its unsaved-changes guard. `GET /api/v1/admin/catalog/categories/:id/channel-visibility`, behind `catalog:read`, answers for every sales channel whether the category is assigned there, whether the channel has any category assignment, and which ancestors of an assigned category are not assigned there, root first. An unknown category answers `404`.
  - `@endora-commerce/contracts`: `categoryChannelVisibilityResponseSchema`, with `categoryChannelVisibilitySchema`, `categoryChannelVisibilityEntrySchema` and `categoryChannelVisibilityAncestorSchema` and their types, describe that response. `CategoryEditorZoneProps` gains an optional `openCategory(categoryId)`, which opens that category in the editor through the editor's unsaved-changes guard.

- 8f788d0: New storefront read `GET /api/v1/catalog/product-count` (issue #2698): how many products a listing holds for the caller, so a storefront can number its listing pages. It reads the listing's `filter[category]` and `filter[attr.<key>]` and refuses an attribute that is not filterable with `400 FILTER_NOT_ALLOWED`, as the listing does. It answers `productCountResponseSchema` from `@endora-commerce/contracts`: `{ totalItems }`, the number of products the caller may see in the active Sales Channel and language. `totalItems` is `null` when the count does not finish within its 5-second statement time limit.

  A count is kept in Redis for five minutes per listing, Sales Channel, language and audience. The audience is a guest, a signed-in buyer, or an organization that an allow-list in the channel names. A count that reached the time limit is remembered as unknown for one minute. Concurrent requests for a count that is not cached share one computation in each process. Without Redis, or when Redis fails, every request computes its count. The answer for a signed-in caller carries `Cache-Control: private, no-store`.

- 7243536: `GET /api/v1/catalog/products` accepts `page` (issue #2698): page N of the listing in its default ordering, newest first, with `limit` products a page (1 to 96 beside `page`, 50 when absent). The answer adds `pageInfo: { page, pageSize }` (`productListPageInfoSchema` from `@endora-commerce/contracts`). Its `pagination.cursor` continues after the page, and `hasMore` says whether a product follows. A page past the end answers `200` with no product. A request without `page` answers exactly as before.

  `page` is refused with `400 VALIDATION_FAILED`, on path `page`, when it is not an integer from 1 to 25 000, when it is repeated, and beside `cursor`, `q`, `ids`, `changedSince`, a `sort` other than `relevance` or `-createdAt`, `minPrice` or `maxPrice`. A `limit` above 96 beside `page` is refused on path `limit`, before the listing's cap of 200 applies. Numbered pages are read from PostgreSQL whatever `CATALOG_SEARCH_BACKEND` says. The page statement runs under a 5-second statement time limit, and reaching it fails the request with the ordinary server error. When the product count is cached for the caller and the page starts at least one full page beyond it, the page is answered empty without reading products.

- 6c2c49f: The public product listing answers `capabilities.priceDisplayMode`, the display mode its prices are resolved under for the caller. It is absent when no price list module answers.

### Patch Changes

- 5651d98: `catalog`, `cms` and `blog` contribute their storefront addresses to `url_redirects`' `urlAddressSourceRegistry`, so a redirect rule can name a product, a CMS page, a blog post or a blog category as its target and follow it when its address changes.

  - `@endora-commerce/mod-catalog`: the `product` source. It answers a product's address per channel and language, whether anonymous visitors may see it, and, for one signed-in customer, the address when that customer may open the product page. It recompiles on `product.created.v1`, `product.updated.v1`, `product.archived.v1` and `product.deleted.v1`.
  - `@endora-commerce/mod-cms`: the `cms_page` source, for published pages per channel and served language. It recompiles on `cms.content_changed.v1`.
  - `@endora-commerce/mod-blog`: the `blog_post` and `blog_category` sources, under the channel's blog address prefix, with former keys from `blog_url_redirects`.

  Each registration is a contribution made at boot, so a module works the same with `url_redirects` switched off.

- 9435d99: The URL redirects rule list shows the former keys products and blog keep, read-only.

  - **`GET /api/v1/admin/url-redirects/rules?origin=product`** and **`?origin=blog`** list the former keys `catalog` and `blog` keep, read through their address sources' `formerAddresses`. Each comes as a rule row: `origin` `product` or `blog`, `matchType: 'exact'`, `applies: 'if_not_found'`, `statusCode: 308`, an entity `target`, `tier: 'none'`, `health: 'kept_by_owner'`, `createdAt` and `updatedAt` from when the owner recorded the key, and a stable `id` that is no rule's, so `GET`, `PATCH` and `DELETE /rules/:id` answer `404`. The other filters apply; the rows come in the owners' order.
  - `@endora-commerce/contracts`: `URL_REDIRECT_LISTED_ORIGINS`, `urlRedirectListedOriginSchema` and `UrlRedirectListedOrigin` (the stored origins plus `product` and `blog`, marked `@extensible`: show an unknown value read-only) type a listed row's `origin`, the list query's `origin` filter, the CSV row's export-only `origin` and `UrlRedirectExportFilter.origin`; `URL_REDIRECT_ORIGINS` is unchanged. `URL_REDIRECT_HEALTH` gains `kept_by_owner`, and `UrlRedirectHealth` types it, marked `@extensible` (show an unknown value as neither in force nor a problem). `FormerAddress` gains `createdAt` (ISO 8601), which an address source's `formerAddresses` fills.
  - `catalog`'s product source and `blog`'s post and category sources fill `createdAt` on each former key.

- 648a6cb: Module pages (English and Polish) describe how they meet the URL redirects module.

  - `mod-cms`: renaming or moving a page now leaves an automatic permanent redirect from its old address, and from each nested page that moved with it, while URL redirects is on.
  - `mod-catalog`: a category slug change leaves no redirect, and a URL redirects rule keeps the old address working; a URL redirects rule on a product's old address answers before the product's own redirect, and the two are switched separately.
  - `mod-seo`: the product and blog redirects follow `seo`'s switch and the URL redirects rules do not; the two switches are independent.
  - `mod-sales-channels`: how the default-language prefix switch affects a URL redirects rule with and without a language.

- c05a398: The URL redirects rule list and the single rule read name an entity target — a product, a CMS page, a blog post or a blog category — for an administrator who may see it.

  - `@endora-commerce/contracts`: `UrlAddressSource` gains the optional `labels(ids, viewer, languageCode)`, answering the entities' names (never an address) for the ids the administrator may see under the owner's own admin read rule, the same rule as `visibleToAdmin`. `parseUrlAddressSource` refuses a `labels` that is not a method. Additive: a source without it keeps working, and its type has no `targetLabel`.
  - `@endora-commerce/mod-url-redirects`: `targetLabel` on a row of `GET /api/v1/admin/url-redirects/rules` (rule rows and read-only former-key rows) and on `GET /rules/:id` is the entity's name from its owner, asked once per entity type on a page (in chunks of at most 100 ids). The language asked for is the rule's language for a single read, and the list's `languageCode` filter for a page; otherwise the default language of the channel, else of the system-default channel. It is absent when the owner is switched off, its source supplies no names, or the entity is hidden from the caller or missing. `resolvedTarget` is unchanged. In the admin, the rule list shows the name above the target's address, and the rule form shows a stored blog post or category in its search picker by that name rather than empty.
  - `@endora-commerce/mod-catalog`: the `product` source names a product by its Global name, and answers a product visible, named or resolved from its SKU only to an administrator with `catalog:read` who sees it under the product visibility rules.
  - `@endora-commerce/mod-cms`: the `cms_page` source names a page in the language asked for (else its own name), and answers a page visible, named or resolved from its slug only to an administrator with `cms.read`. The module now declares `admin_roles` in its dependencies, whose `permissionService` answers that; `admin_roles` cannot be switched off.
  - `@endora-commerce/mod-blog`: the `blog_post` and `blog_category` sources name an entity in the language asked for (else a name it has, else its slug), and answer it visible, named or resolved from its slug only to an administrator with `blog.read`.

  Since the three sources answer `visibleToAdmin` and `resolveKeys` by those permissions, a URL redirects import naming a product, a CMS page or a blog entity by id or business key is refused, as for an entity that does not exist, for an administrator without the owner's read permission; and the export leaves out, for that administrator, the rules and kept former keys pointing at such a target.

- b9fe607: A products import, or a scoped write through `catalogProductCommandPort`, reads a product's gallery, attachments and packaging units only when a cell names one. A file without such cells is checked and applied faster.
- d949c40: The reference storefront resolves a category address outside ASCII. A former spelling such as `Śruby_M8`, which the upgrade to 0.117.0 respells, now answers its 308 there; before, the storefront encoded the key twice and answered "not found". The upgrade page says which storefront changes come before the storefront is built and serves this release.
- a0e2094: The built-in home page and the "not found" page of the reference storefront no longer show the demo departments in a shop without categories; the links led to pages that do not exist (issue #3042).
- 3bff709: The reference storefront finds a product, a blog entry and a blog tag whose key holds characters outside ASCII, such as one an integration wrote. Before, it encoded the key twice and answered "not found".
- b1d363e: Issue #2600 — the catalogue, payment and delivery name editors offer one field per language the sales channels offer, instead of exactly English and Polish.

  - **Catalogue**: an attribute's label, a new attribute set's name, a new attachment type's name and a new bundle slot's name. A bundle slot used to be English only. The attachment type list shows one _Name_ column in the admin's language instead of the `en-US` / `pl-PL` pair. A new attachment type's Polish name no longer copies the English one when it is left empty; the storefront's own fallback covers it. The category name fields are the kit's `LocalizedTextFields` now.
  - **Payment and delivery methods**: the method name.
  - An update keeps every stored language the form does not change, a language no channel offers included. It used to rebuild the map from the two fields and drop the rest.
  - Catalogue bundle keys replaced: `attributes.field.labelEn` / `labelPl` → `attributes.field.labelIn`, `attachmentTypes.column.nameEn` / `namePl` → `attachmentTypes.column.name`, `productEditor.bundle.field.slotName` → `slotNameIn`. Removed: `attributeSets.field.nameEn` / `namePl`, `attachmentTypes.field.nameEn` / `namePl` / `namePlPlaceholder`, `productEditor.bundle.field.slotNamePlaceholder`, `contentLanguages.loading` / `outside.badge` / `outside.hint` (now `core`'s `localizedTextFields.*`).

- 7921c67: Deleting a category refreshes every sales channel's whole categories sitemap, not only that category's file: its channel assignments go with it, which can change what else a channel shows.
- beae4b4: The documentation describes the sitemap index as it ships, in English and Polish.

  - **`@endora-commerce/mod-seo`** — the SEO page describes the index and its files, their names and limits, what is listed per type and where each type's `lastmod` comes from, the channels without a sitemap, the cache headers, the storefront host check and the `x-sitemap-request-host` header, `robots.txt` and `llms.txt`, the custom-storefront routes, the log events behind the SEO screen's messages, and contributing a sitemap source. Its off-state section warns that switching SEO off withdraws every channel's sitemap and the `Sitemap:` line in `robots.txt`. The `llms.txt` example no longer lists the search page.
  - **`@endora-commerce/mod-catalog`** — the product detail's `paths.xDefault`, and when it is `null`.
  - **`@endora-commerce/mod-cms`** — switching CMS off keeps the sitemap, without CMS pages.
  - **`@endora-commerce/mod-sales-channels`** — the _Storefront URL_ setting, and that a channel without a storefront address advertises no sitemap.
  - **`@endora-commerce/mod-url-redirects`** — the sitemap files among the addresses a rule may not use, and one backend sitemap in place of two.

- bc2c4c7: The sitemap follows changes within two minutes: only the files that hold a changed page are rendered again, and only those whose content changed are written.

  - **`@endora-commerce/mod-catalog`, `@endora-commerce/mod-cms`** report the changes of their products, categories and pages to the sitemap themselves, a bulk import and a changed home page included.
  - **`@endora-commerce/mod-seo`** follows the storefront address, languages, default robots and redirect rules of a channel, and the modules switched on or off. The whole sitemap is still refreshed every 6 hours, which repairs a change that was missed.

- 738cd2a: **Breaking.** `CatalogCategoryReadPort` gains the required method `listProductIdsInSubtrees(categoryIds)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

  A write that assigns many categories to sales channels at once, such as a categories bulk import, no longer does a separate step for each category (issue #2680).

  - `@endora-commerce/mod-search` collects the category channel changes of one commit and handles each channel once: one read of whether the channel shows only its assigned categories, then one read of the products under all the changed categories, or of the channel's products when that answer changed. A category deletion takes the same path.
  - `@endora-commerce/mod-catalog` posts the storefront's category tag once per commit for such changes, not once per category.
  - `@endora-commerce/contracts`: `CatalogCategoryReadPort` gains `listProductIdsInSubtrees(categoryIds)`, which is `listProductIdsInSubtree` over a set in one read. `catalog` implements it.

- 667c673: The storefront product resolve answers a key that differs from a product key only in letter case with a permanent redirect to the effective key, or with the temporary redirect a key of another channel language already has, instead of not found. A key of no product in any case is still not found.
- 492b4e1: The admin category screen is read-only without `catalog:write` (#2800). The panel shows every field, including the main image, with nothing to change and no Save, and the actions to create, (de)activate and delete a category are not offered. Before, only the URL key and its section were read-only, and the server refused the rest. A panel contributed to `category.editor.after` keeps its own permission: Save appears once it has a change to write.
- 3319453: Moving a category no longer waits without limit while a categories file with a `parent_slug` column is imported (#2811). A move waits for up to 30 seconds and is then refused with `409 CATEGORY_TREE_BUSY`; nothing is changed, and it can be repeated. A categories file with that column waits as long for a move or another such file, and is then refused as a whole with `409 CATEGORIES_IMPORT_IN_PROGRESS`.
- ba3cd2c: Listing pages of a large category no longer evaluate the availability of the whole catalogue. The availability condition read `products` a second time, which the database planner misestimated, so every page cost about 2 s on a catalogue of 300 000 products; a page now stops once it is full and takes a few milliseconds. The buyer quick search gains the same way. The filter counts beside a listing (`GET /api/v1/catalog/filters`) read the same products in about half the time or less. Which products a buyer sees is unchanged, and there is no migration.
- fcd94c2: Two filter options whose values the sort order holds equal, such as `é` written in its two Unicode encodings, now always come in the same order. Before, their order followed the order in which the products were read.
- 1ed2f6f: `GET /api/v1/catalog/filters` counts its options and ranges in PostgreSQL and no longer loads every matching product into the backend process (issue #2853). The memory a request takes now follows the number of options, not of products. The shape of the answer is unchanged. One value differs: a number, price or date attribute emptied for a channel or language is left out of that attribute's range, where it used to count as `0` and could pull the minimum down to it.
- 302800b: Saving a category no longer waits without limit while another transaction, usually a categories file, holds the same category (#2949). Every category write waits up to 30 seconds and is then refused with `409 CATEGORY_TREE_BUSY`, whose message now covers any change of the category or the tree; nothing is changed, and the write can be repeated. URL key writes keep their shorter wait and their own codes.
- 54e30a6: `GET /api/v1/catalog/categories` and `GET /api/v1/admin/catalog/categories` name the slugs the 0.117.0 upgrade replaced as `formerSlugs`. `filter[category]` (product list, product count, filters), the external API's `categorySlug` and the admin product list's `categorySlug` accept such a slug, so a product block of a renamed category keeps its products (#3087).
- 4ad6af7: The price in a product's structured data (`structuredDataJsonLd.offers` on `GET /api/v1/catalog/products/:idOrSlug`) is now the main price the product page shows: the gross in the display modes `gross_only` and `both`, the net in `net_only`. The offer says which one it is in `priceSpecification` (`UnitPriceSpecification` with `price`, `priceCurrency` and `valueAddedTaxIncluded`). The gross is the catalogue's net at the product's VAT rate for the viewer (`vatRate`), rounded as the page rounds it. Without a VAT rate, and in the external API, the offer carries the net with `valueAddedTaxIncluded: false`. Where the viewer is shown no price there is still no offer (issue #3160).

  **Behaviour change for API clients:** on a channel that shows gross prices, `offers.price` is now the gross. It used to be the net in every mode.

- 6916ca9: Wordings of the admin:

  - _URL redirects_: the target type of a filter landing page is named _Filter landing page_ / _Strona filtrów_; its code was shown. The Polish Modules screen calls the module _Przekierowania URL_, as every other screen does.
  - _Import profiles_: the examples of a file locale read `en-US` and `pl-PL`. `en_US` is accepted as before.
  - Counts that read _product(s)_ or _produkt(ów)_ (undoing a bulk edit, the prompt actions panel, two messages of _Settings → Cache_) name the thing and give its number. The keys are the same, so an operator's own text for them still applies.
  - Page builder: the hint under _Scope settings_ says what it refers to, and three Polish labels are clearer.

- 34e7023: The documentation of a category's page describes the links to its subcategories, which the reference storefront now shows under the heading on the first page of the listing.
- aabae67: A dump of the database restores with its products. The function behind the admin's product name keys no longer looks its helper up by a bare name, which `pg_restore` could not find. A migration replaces the function; it does not rewrite the products table.
- ffdd547: A related or up-sell product, a line of a set and an up-sell of the basket now carry `vatRate`, the VAT
  rate the buyer is charged for that product. On a store that shows gross prices only, their tiles on the
  product page show the gross price instead of the net one (issue #3164).
- e61fc6a: The product editor refuses a URL key outside the key grammar (lower-case letters a–z, digits and hyphens) on the key's field, in the operator's language, saying what is allowed, before the save is sent. A `400 VALIDATION_FAILED` answer for `changes.urlKey` is shown on the same field instead of the generic "Request failed validation." alone. The key grammar is unchanged.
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
  - @endora-commerce/mod-custom-fields@0.117.0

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

- f3c2d7c: `@endora-commerce/mod-catalog`'s attachment types answer a restricted administrator over the products they may see (`specs/202-product-visibility-rules/` FR-031): `usageCount` in `GET /api/v1/admin/catalog/attachment-types` and in the `PATCH /api/v1/admin/catalog/attachment-types/:id` answer counts the attachments of visible products only, and the delete refused because attachments still use the type (`409 ATTACHMENT_TYPE_IN_USE`) — still refused while any product, hidden ones included, uses it — carries no count in its message and no `details`. The platform administrator, unrestricted roles and everyone while `product_visibility_rules` is off keep today's answers. `AttachmentService.listTypesCounting(visible)` is added for the admin list (`listTypes()`, the `CatalogAttachmentPort` read, still counts every product); `updateType` takes the visibility clause and `deleteType` whether to disclose the count.
- f3c2d7c: `@endora-commerce/mod-catalog`'s attribute delete refused because products still use the attribute (`409 ATTRIBUTE_IN_USE`) no longer gives a restricted administrator a product count (`specs/202-product-visibility-rules/` FR-031): the guard still counts every product, hidden ones included, so the number would disclose them. Such a caller gets `details: { code: 'products_uncounted', attributeKey }` and its own translated sentence; the platform administrator, unrestricted roles, the attribute command port and everyone while `product_visibility_rules` is off keep `{ code: 'products', attributeKey, productCount }`. `CatalogAdminService.deleteAttribute` takes the admin product scope as its first parameter (`deleteAttribute(scope, idOrKey, caller?)`).
- f3c2d7c: `@endora-commerce/mod-catalog`'s attribute option delete refused because products still carry the option (`409 ATTRIBUTE_OPTION_IN_USE`) no longer gives a restricted administrator a product count (`specs/202-product-visibility-rules/` FR-031): the guard counts every product, hidden ones included, so the number would disclose them. Such a caller gets the token-less refusal — `details: { attributeKey, value }` and the count-free sentence the custom-fields probe's refusal already uses; the platform administrator, unrestricted roles, the attribute command port and everyone while `product_visibility_rules` is off keep `{ code: 'products', attributeKey, value, productCount }`. `CatalogAdminService.removeAttributeOption` takes the admin product scope as its first parameter (`removeAttributeOption(scope, optionId, caller?)`).
- f3c2d7c: `@endora-commerce/mod-catalog`'s bulk product update never switches on a product that is on a sales channel a `product_visibility_rules` website rule governs (`specs/202-product-visibility-rules/` FR-059). Each product write of a bulk edit runs `product.bulk_update.item`, which is not hookable, so the rule's reactivation hook cannot take such a product off the channel until it re-admits it. A bulk edit — inline, queued, and the assistant tools that write through it — that would move such a product's global status from inactive to active (not archived), or its channel status to active on that governed channel, now fails that product with reason `governed_reactivation` and `details.code` `PRODUCT_REACTIVATION_GOVERNED` and writes nothing for it; the other products of the batch proceed. The operator changes the status in the product editor, whose write the rule sees. Governed is the kernel membership governor's answer: with the module off or absent nothing is refused. A bulk channel status of a product not on the channel (stored pending admission) and the bulk undo are unchanged; a bulk restore from the archive is refused the same way (see the changeset on the bulk restore and channel status actions). `ProductUpdateGate.beforeReactivation` is added (only the bulk edit passes it).

  `@endora-commerce/contracts` adds `ERROR_CODES.PRODUCT_REACTIVATION_GOVERNED` and the bulk result reason `governed_reactivation` (`bulkUpdateProductResultSchema`). A consumer switching exhaustively over `reason` gains one case.

- f3c2d7c: `@endora-commerce/mod-catalog`'s bulk product update no longer runs a hookable action for a restore from the archive or a channel status (`specs/202-product-visibility-rules/` FR-059, `specs/193-admin-form-extensions/` FR-113): the run is reversible, so no module hook may act on it. Each product's restore now runs `product.bulk_update.restore` and each channel / channel × language status `product.bulk_update.scoped_status`, on the inline and the queued path; neither is declared hookable, and the per-product audit entries are recorded under those actions (they were `product.restore` / `product.scopes.update`). The product editor's and the API's single restore and scope write stay the hookable `product.restore` and `product.scopes.update`.

  A bulk restore of a product whose global status is active, while it is on a sales channel a `product_visibility_rules` website rule governs, now fails that product with reason `governed_reactivation` (`PRODUCT_REACTIVATION_GOVERNED`) and writes nothing for it, as a bulk status to active already does; the check runs inside the restore's own Command. The bulk channel status to active on such a channel is refused inside its scope Command as well as before it. With the module off nothing is refused. Added: `CatalogAdminService.restoreProductForBulkEdit(id, gate?)`, `ProductScopesService.writeStatusForBulkEdit(productId, request, options?)` (with a `beforeWrite` callback asked after the row lock), and `BulkScopedStatusWriter.writeStatusForBulkEdit`, which replaces `BulkScopedStatusWriter.writeStatus`. The reason sentence of `PRODUCT_REACTIVATION_GOVERNED` (en, pl) now asks to make the change in the product editor.

- f3c2d7c: `@endora-commerce/mod-catalog`'s bulk product update refuses a sales-channel edit naming a channel a `product_visibility_rules` website rule governs with `409 CHANNEL_MEMBERSHIP_GOVERNED` before anything is applied or queued (`specs/202-product-visibility-rules/` FR-054), and its membership writes pass `onGoverned: 'refuse'`, so a replace that would take a product off a governed channel fails that product instead. With the module off nothing is governed and the edit behaves as before. `CatalogBulkUpdateService.assertNoGovernedChannel(fields)` is added.
- f3c2d7c: `@endora-commerce/mod-catalog` narrows its admin product reads by `product_visibility_rules`' admin scope while that module is on (`specs/202-product-visibility-rules/`): the product list (page, `total` and the tab badges, cut in the statement that pages), `resolve-ids`, `batch-by-id`, a product's variants and the admin global search (`hasMore` over visible rows) answer only the products and variants the caller's role may see, and the list answers `visibility: { restricted: true, reason?: 'no_category', categoryName? }` to a restricted caller (absent otherwise). Every route addressed by a product id answers a hidden product (soft-deleted or not) — and a hidden variant of a visible product — exactly as one that does not exist, writes nothing, and no API pre-interceptor sees its id; to a restricted caller a missing product gets the route's not-found before any check the route makes on the request itself, except on the routes that parse their own body or query before reading the product (content, scoped values, scopes, editor preference, URL keys, links and their order), which answer a hidden product at their own lookup. An id in any form other than hyphenated 8-4-4-4-12 answers a restricted caller as a missing one, and a hyphenated id is matched in either case. The list, selection, batch and variant answers are sent `Cache-Control: private, no-store` whatever the module's state. With the module off or absent nothing is narrowed. `CatalogAdminService` list reads and `CatalogAdminSearchService.searchProducts` take the scope as a required first parameter; `adminProductVisibilityPort` is declared `degrades-without`.

  `@endora-commerce/contracts` adds `adminProductListVisibilitySchema`, `AdminProductListVisibility` and `adminProductListVisibility(scope)`.

  Also narrowed for a restricted caller : bulk updates (a hidden id goes the way a missing one does, before it is applied or queued; a queued run re-checks each product for its requester at its write), the bulk-operation list, detail and undo (an operation touching a hidden product is, to them, an unknown one), a product's links, grouped items and bundle options (a hidden target is left out, and naming one answers target-not-found), an attribute set's `productCount` and its in-use refusal, an attribute's usage and scope-change preview, and the assistant tools (scope resolved for the invoking admin at preview and again at confirm). In all of these a soft-deleted product the rules hide counts as hidden: an operation naming one is unknown to the caller, and a tool preview never shows it. `URL_KEY_TAKEN` and `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` name a holder hidden from the caller by key and channel only: `@endora-commerce/contracts`' `heldByProductId` / `heldByProductName` and `losingProductId` / `losingProductName` become optional. The published `productLinkService`, `groupedService`, `bundleService` and `attributeSetService` ports answer as the system, unchanged.

  **Type change for consumers of `@endora-commerce/contracts`:** `UrlKeyTakenDetails.conflicts[].heldByProductId` / `heldByProductName` and `UrlKeyRedirectTakeoverRequiredDetails.takeovers[].losingProductId` / `losingProductName` were `string` and are now `string | undefined` (optional). Code that reads them must handle their absence — absent means the holder is hidden from the caller, and the answer names the key and channel only (the catalog admin's own readers, `product-url-keys-api.ts` and `ProductEditor.tsx`, already do). `minor`, as the package is in `0.x` (D-225); HTTP error shapes are versioned under Principle II, not by `specs/conventions/contract-surface.md`.

  A URL key held by a hidden product's **redirect** is, to a restricted operator, simply taken (owner ruling 2026-11-26): `PUT …/products/:id/url-keys` (and the scoped-values save) answers `409 URL_KEY_TAKEN` by key and channel, never `URL_KEY_REDIRECT_TAKEOVER_REQUIRED`, and a `confirmTakeover` naming the key is refused the same way; the hidden product's redirect is kept. Unrestricted operators keep the takeover.

- f3c2d7c: `@endora-commerce/mod-catalog` declares its status writers hookable `beforeCommit` (`specs/202-product-visibility-rules/` FR-092): `product.update`, `product.restore`, `product.bulk_update.undo`, `product.scopes.update`, `product.scoped_values.save` and `product.scoped_values.import`. `@endora-commerce/contracts` exports the refs as `CATALOG_HOOKABLE_ACTIONS` and their hook data `ProductStatusHookData` — per addressed product, its global status, archive and deletion flags before and after the write and each channel-scoped status cell the write moved (`productStatusChanges` builds it). Three of the actions — `product.update`, `product.scoped_values.save` and `product.scoped_values.import` — are also `PRODUCT_HOOKABLE_ACTIONS`: `@endora-commerce/contracts` declares the three once, in `PRODUCT_HOOKABLE_ACTIONS`, with both phases, and `CATALOG_HOOKABLE_ACTIONS.productUpdate`, `.productScopedValuesSave` and `.productScopedValuesImport` are aliases of those refs (`PRODUCT_HOOKABLE_ACTIONS.update`, `.scopedValuesSave` and `.scopedValuesImport`), whose hook data is the intersection: `products` beside that ref's own keys (`ProductStatusHookData & ProductUpdateHookData`, or `ProductStatusHookData & ProductScopedValuesHookData`). `product.scopes.update` carries `ProductStatusHookData & ProductScopedValuesHookData` too: it is a scoped writer of the product field set, whose field-rule check reads the scopes it wrote. No behaviour changes until a module registers a hook.
- f3c2d7c: `@endora-commerce/mod-catalog` stores channel-scoped and channel × language values written for a sales channel a `product_visibility_rules` website rule governs, while the rule has not admitted the product yet (`specs/202-product-visibility-rules/` FR-093): the admin save, copy to channels, the scopes update, URL keys, the products CSV import and a connector's `catalogProductCommandPort.applyScopedValues` accept such a channel instead of answering `SCOPE_INVALID`, and none of them adds the product to the channel. The admin scoped-values read answers the pending values at that scope. On admission the product appears on the channel with them. `productRuleGovernancePort` is declared `degrades-without`: with the module off or absent a non-member channel is `SCOPE_INVALID`, as before.
- f3c2d7c: `catalogProductReadPort.listChannelStatuses` is implemented: one statement over `product_channel_scopes` for the channel and the ids, on the caller's entity manager when `options.em` is given (`specs/202-product-visibility-rules/` R-11 — `product_visibility_rules` records a product's effective channel status at admission).
- f3c2d7c: The price book grid (`GET /api/v1/admin/price-books/:id/lines`) is narrowed by `product_visibility_rules`' admin scope while that module is on (`specs/202-product-visibility-rules/`): a restricted administrator's product lines — page, search and `totalLines` — hold only the products their role may see, cut inside `catalog`'s statement, and a visible configurable product keeps only its qualifying variant lines. Row reads and edits are unchanged (FR-038). With the module off or absent nothing is narrowed. `@endora-commerce/mod-price-lists` declares `adminProductVisibilityPort` `degrades-without`.

  `CatalogAdminNamePageQuery` (`catalogProductReadPort.pageProductsByAdminName`) gains an optional `scope: AdminProductVisibilityScope`, applied inside the statement (page and total); absent, the page is the system's, as before — a compatible addition.

  The price history is narrowed the same way (FR-084): `GET …/price-history/products/:productId` answers a product hidden from the caller as a product with no history, and `GET …/price-history/:changeId/lines` leaves out a hidden product's lines in the statement that pages (lines naming no product are kept).

  Every other number a book publishes follows the same rule for a restricted administrator (owner ruling 2026-11-26, FR-094): `rowCount` and `tierStarts` of `GET /api/v1/admin/price-books/:id`, of the book list and of the answers of the book writes (create, patch, activate, draftify, duplicate), and `lineCount` of `GET …/price-history`, are recomputed over the rows (lines) the caller can list. Unrestricted callers read the stored values unchanged. `PriceBookReads.get` / `list` and `PriceBookHistory.changes` take the caller's product scope (predicate) as a required parameter.

- 23468de: `catalog` contributes the attribute picker to the `settings.setting.input` zone (`match: { referenceSource: 'catalog.attribute' }`, `catalog:read`): a reference setting whose source is the catalogue's attributes is edited by choosing attributes by their label in the admin's language, never by typing keys. A list setting keeps the chosen order, reordered by drag or by Up/Down buttons named with the position; a single setting declaring `referenceFilter: 'single_select'` offers only single-select attributes and has a Clear action. A stored key that no longer resolves stays in place as "Unavailable attribute" until it is removed. Copy `settingsAttributeInput.*` in en and pl. While the attributes load, a chosen entry says so, and if they cannot be read its name is shown as not available with a Try again action; only a loaded list marks an entry unavailable. After an add, focus returns to the search; after a remove, it moves to the next entry's Remove; both are announced. At 50 entries nothing more is offered.
- 7de9f52: **Breaking change for module and overlay authors.** The admin routes for attachment types, gallery items, packaging units, product links, grouped items, bundle slots and bundle slot options record one audit-log entry per request: the entry their service's Command writes together with the change. The second entry the route wrote after the change is no longer recorded — the same action about the same object for most of them, and `gallery.create`, `grouped_item.create`, `bundle_slot_option.create`, `bundle_slot_option.delete`, `product_link.create` (one per link), `packaging_unit.delete` about `product_packaging_unit`, and `packaging_unit.reorder` and `product_link.reorder` about the `product` for the others. A bulk edit's summary entry (`product.bulk_update` about the run) is a Command of its own, run after the per-product Commands have each committed, with the same object and state as before; the bus names the operator the run acts for and records the request's IP address and user agent. `CatalogBulkUpdateService.bulkUpdate` no longer takes an actor context from its caller (its options are now the third argument), its audit-log writer argument is unused, `CatalogAdminService` gains `runBulkEditSummary`, and `registerCatalogAdminRoutes` no longer takes `auditLogService`. Code that calls `bulkUpdate` with an actor context as its third argument passes its options third instead; HTTP and prompt-tool callers are unaffected.
- bd05b02: Issue #2672 — a write through these modules' aggregate ports records the caller's `source` as the audit entry's `callerSource`, no longer as `stateAfter.source`. A record field named `source` keeps its value (a CRM Opportunity's origin on `crm.opportunity.create`), and a removal written through a port records a `null` after-state again. Each module's own `withCallerOptions` copy is gone in favour of `@endora-commerce/platform/commands`.

  - `quote_requests`: the admin Commands and the `assign` child of a buyer submission set `callerSource` (the hook's module id for `assign`); `source` is no longer a recorded audit key. A hook module id that is not a valid caller code is mapped to one (lower-cased, other characters replaced with `_`, leading non-letters dropped, at most 64 characters), so the buyer's submission is not refused for it.
  - `orders`: the status-authorship reader takes an entry's `callerSource`, and falls back to `stateAfter.source` for entries recorded before 0.116.0.
  - `customer_accounts`: `customer_account.set_preferred_language` keeps `source` in its state for `self_service` and `sign_in` only; another caller's code is the entry's `callerSource`.
  - `catalog`: `product.scoped_values.import` keeps `source` in its states and sets `callerSource` as well.
  - `projects`: the link a quote request's origin makes records `quote_request_origin` as `callerSource`.
  - `crm`: the Opportunity history's `withoutCallerSource` now matters only for entries recorded before 0.116.0.

- db66572: An organization merge preview counts only the products the requesting administrator sees.

  - `MergePreviewInput` gains an optional `viewer: MergeViewer` (`{ adminUserId }`), and `MergeParticipantPreview` and the preview's participants (`recordMergePreviewSchema`) an optional `narrowed: true`. A participant may narrow `counts` and `deletedCounts` to what the viewer sees; its refusals, conflicts and warnings are never narrowed. A participant that ignores the viewer is unaffected.
  - `RecordMergeService.preview(hostType, survivorId, loserId, options?)` takes an optional `{ viewer }`, passed to the participants only, never to the host. The runner's re-count and `organizationDetailsPort.previewMerge` pass none and keep totals.
  - The `catalog` participant counts, for a viewer whose product visibility scope narrows, only the product audience lists of products they see, and answers `narrowed: true`; without a viewer, or for an unrestricted one, its statements and counts are unchanged. Its merge batches still move every row.
  - `POST /api/v1/admin/organizations/:id/merge-preview` and the merge start count for the requesting administrator. The `organization.merge.start` audit entry records the counts that administrator was shown in `participantCounts`, and adds `participantCountsNarrowed`, the sorted module ids that narrowed, only when one did.

- db66572: A merge record read by an administrator whose product visibility is restricted names the `catalog` step without its moved count.

  - New `recordMergeStepViewSchema` and `recordMergeRecordViewSchema` (types `RecordMergeStepView`, `RecordMergeRecordView`): a merge record as an admin route answers it, where a step may leave out `movedCount` and carry `narrowed: true`. `organizationMergeViewSchema` (`OrganizationMergeView`) now extends `recordMergeRecordViewSchema`, so code that reads its steps' `movedCount` as a `number` must allow for its absence. `recordMergeStepSchema`, `RecordMergeRecord` and every port that returns a merge record keep the count.
  - `MergeParticipant` gains the optional `countsNarrowedFor(viewer)`, and `RecordMergeService` gains `narrowForViewer(records, viewer)`: a step whose present participant answers `true` is answered without `movedCount` and with `narrowed: true`. The stored record keeps the full count.
  - `GET /api/v1/admin/organization-merges/:mergeId`, the merge list and the start, resume and cancel answers apply it for the requesting administrator. Unrestricted administrators, and everyone while `product_visibility_rules` is off, get the records as before. The organization merge screen shows such a step without a count.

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

- 838c498: `GET /api/v1/catalog/filters` counts the facets of the listing it sits beside. It accepts the listing's own `filter[category]=<slug>` and repeated `filter[attr.<key>]=<value>`, read by the same parser as `GET /api/v1/catalog/products`: the category narrows the counts to its active subtree on the PostgreSQL path (an unknown or inactive category leaves no product facet), and a key that is not filterable is refused `400 FILTER_NOT_ALLOWED`, as the listing refuses it. Each facet is counted under every selected filter except its own — OR within a facet, AND across facets — so an option's count is the number of products that carry it among those matching every other facet's selection: what the listing shows with that option as its facet's only selected value. A selected option that no product carries any more is still returned, with `count: 0`, when it is a value the attribute can take — one of its defined options, or `true` / `false` for a boolean; for an attribute with no option list, at most 50 such values of at most 200 characters are returned. Options are listed by value, numbers in numeric order. The price range does not narrow the counts. A request with none of these parameters is answered as before; a client that already sent one of them, ignored until now, gets narrowed counts, or the `400` for a key that is not filterable.

  `SearchMatchingIdsParams` (`@endora-commerce/contracts`) gains an optional `categorySlug`, and `search`'s `matchingProductIds` applies it, so a search page's ids are the category's. An implementation that ignores it stays correct: `catalog` narrows the ids to the category itself. `matchingProductIds` never applies attribute filters.

  Two differences remain where the search index answers, tracked separately: the index records only a product's direct categories, so with `q` and a category the counts (like the listing) cover the category's direct products only, and with `CATALOG_SEARCH_BACKEND=meilisearch` a category listing without `q` covers direct products while its counts cover the active subtree; and the index's attribute filter matches base attribute values while the counts apply the selection to channel-effective values, so a product with a channel override of a filterable attribute can be counted under a value the listing does not return it for.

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
- 00347c3: A variant create, update or delete — through the admin variant routes or through `catalogProductCommandPort.createVariant`, `updateVariant` and `deleteVariant` — announces `product.updated.v1` with `changedFields: ['variants']` as part of the write: once the variant is saved, and before the write answers, so a subscriber always finds the saved variant and has finished when the caller gets its answer. A write that fails announces nothing. The event's payload and the write's audit entry are unchanged.
- e511c7a: Issue #1989 — documentation only. The JSDoc on `CommandOutcome.after` states that `null` is not a removal marker: a removal's after-state may come out as `{ source }` or `{ extensions }`, and a reader tells a removal by the entry's action. Each module's `withCallerOptions` notes that it turns a `null` after-state into `{ source }`. Behaviour is unchanged.
- abbf2c1: `catalogCategoryCommandPort` follow-ups from #1997:

  - **A malformed `expectedVersion` is refused.** The port still ignores `expectedVersion`, since a
    category has no version, but a value that is not a non-negative integer is now refused with
    `422 VALIDATION_FAILED` (detail path `expectedVersion`) before anything is read or written, as
    `catalogProductCommandPort` refuses it. Drop the option or pass a valid integer.
  - **`setInventoryThresholds` takes what the threshold write took before the port.** A key other
    than `high`, `medium` and `low` is ignored, and an integer written as a string (`"5"`) is
    accepted and stored as the integer. A non-integer is still refused with
    `422 VALIDATION_FAILED`.
  - **`update` leaves a custom field alone when its value is `undefined`.** A
    `customFieldValues` key whose value is `undefined` counts as absent instead of clearing the
    field; `null` still clears it.
  - **Moves in the category tree run one at a time.** `move`, an `update` that sets a parent, the
    admin `PATCH …/categories/:id` and a categories import that sets a parent take one
    transaction-scoped lock on the tree before they read it, so two moves at once — A under B and B
    under A — cannot both pass the cycle check: the second waits, then is refused with
    `409 CATEGORY_MOVE_CYCLE`. The tree has no depth limit.

  The `CatalogCategoryCommandPort` documentation in `@endora-commerce/contracts` states the
  `expectedVersion` refusal and the two input rules; its types are unchanged.

- f3c2d7c: Admin UI fixes to the product visibility screens (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-product-visibility-rules`: a second sidebar entry, _Website rules_, after _Product visibility_ (same permission; absent while the module is off); threshold labels read "catalogue price above zero" and "has a catalogue price, including zero (“no fixed price”)"; a role mapping stays focusable while it saves, asks before a mapped role is left with no mapping, and says what the role now sees; the website-rule preview moves focus to Confirm when ready, says refusals in its live region, offers a new preview after about 75 s and retries once after a transport error; the rule editor starts with one condition and offers "Load the current version" after a conflict; only active currencies are offered in the category and rule dialogs; the configuration screen re-reads while catalogue prices are rebuilt, says when sales channels could not be loaded, and focuses the role row a role-editor link points at. `@endora-commerce/mod-catalog`: the product list's visibility banner names the category in one sentence, or says it without a name.
- f3c2d7c: `@endora-commerce/mod-catalog`'s attribute set delete refused because products still use the set (`409 ATTRIBUTE_SET_IN_USE`) no longer gives a restricted administrator a product count (`specs/202-product-visibility-rules/` FR-031): the guard counts every product, hidden ones included, so the number in the message ("referenced by N Product(s)") disclosed them, and the `productCount` detail named the caller's visible ones. Such a caller now gets the refusal with a count-free message and no `details`; its translated sentence was already count-free. The platform administrator, unrestricted roles and everyone while `product_visibility_rules` is off keep the message and `details: [{ path: 'productCount', issue: '<n>' }]`, the count of every product using the set.
- f3c2d7c: `@endora-commerce/mod-catalog`'s bulk product update no longer lets the governed-channel check of a channel status edit (`specs/202-product-visibility-rules/` FR-059) abort the whole inline request or queued run when the sales-channel governor cannot answer: that product fails as `validation_failed` and nothing of it is written, as the global status path already answers the same failure; the other products of the run are written.
- 341a28b: `@endora-commerce/mod-catalog`'s bulk product update re-checks each product's visibility for the requester inside each of its writes (`specs/202-product-visibility-rules/` FR-033, threat model TM-1), not only in the batched read of its chunk of 25: the `product.bulk_update.item` Command, the archive, the restore and the channel-status Command ask it on their own transaction, first, before any other refusal; the sales-channel membership write, which runs through `salesChannelMembershipPort` one committed statement per channel and has no catalog transaction, asks it on a fresh read immediately before its first channel write. A product hidden after its chunk was read is skipped as `product_not_found` and nothing of that write is stored, audited or announced. A product refused this way after an earlier write of the same edit had committed keeps that write, and its result's `changedFields` names it. For a scope that narrows nothing — the system scope, an unrestricted administrator, or `product_visibility_rules` off or absent — nothing changes and no statement is added; a restricted scope costs one indexed statement per product write.

  `ProductUpdateGate` gains the optional `beforeWrite`, asked on the write's em right after the product row is read; `CatalogAdminService.archiveProduct(id, caller?, gate?)` takes it as an optional third argument, `restoreProductForBulkEdit`'s gate accepts it, and `CatalogAdminService.isProductHidden(scope, productId, em?)` runs on the given em. Existing calls are unchanged.

- f3c2d7c: `@endora-commerce/contracts` adds `canonicalUuidSchema` — a UUID lower-cased at parse, still refusing any form other than hyphenated 8-4-4-4-12 — and the catalog's write requests take product ids through it: `bulkUpdateProductsRequestSchema.productIds`, the assistant's product tools (`catalog.set_product_status`, `catalog.set_products_visibility`, `catalog.archive_product`, `catalog.restore_product`, `catalog.assign_products_to_category`, `catalog.remove_products_from_category`), and a link's target, a grouped child and a bundle option on create (`specs/202-product-visibility-rules/`). A product named in upper case is now stored, audited, announced and undone under its lower-case id, so a queued bulk edit named that way can be undone; a selection naming one product in two spellings writes it once. The generated JSON Schema of these requests is unchanged. `inventory` and `price_lists` no longer read a visible product named in upper case as hidden.
- f3c2d7c: The admin product list of an administrator narrowed by a visibility category (`specs/202-product-visibility-rules/`), with no search, category, channel, stock or type filter, takes its total from the tab badge counts it already reads, so the visibility predicate runs twice per request instead of three times. The answer is unchanged.
- f3c2d7c: A product joining or leaving a sales channel that a website rule governs (`specs/202-product-visibility-rules/`) now shows on the storefront from the next request in product listings and category pages read from the database; storefront search and type-ahead follow once `@endora-commerce/mod-search`'s queued index has caught up (see that package's note on queued index updates), and a product that left the channel is never shown by them meanwhile. `@endora-commerce/mod-catalog`: when a batch of `sales_channels.membership_changed` events touches a governed channel, the storefront revalidation also drops the listing and search reads (`catalog:products`) once for that batch. The governed channels come from `productRuleGovernancePort`, read once per batch. A channel no rule governs keeps the 60 s cache window, and so does every channel while `product_visibility_rules` is off or absent. `@endora-commerce/contracts`: `CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS.listings` (`'catalog:products'`) is added, the tag of every storefront product listing and search read.
- 530ef9e: Fixes to the product visibility rules (`specs/202-product-visibility-rules/`):

  - `@endora-commerce/mod-product-visibility-rules`: the website-rule worker runs its membership passes (`apply`, `evaluate`, `reconcile`) one at a time across processes, under a Postgres advisory lock. A pass that finds another running does not wait: an evaluation is skipped until the next 30 s poll, an apply or a reconcile is put back on the queue for 15 s. Each is logged at info. `startWebsiteRuleWorker` takes a required `lock` (`createWebsiteRulePassLock(emFactory, log)`), and `runWebsiteRuleJob` takes it as a sixth argument and answers `'ran' | 'skipped' | 'deferred'`. The steady-state evaluation no longer clears a product's mark when a flags generation swap or a flag refresh re-marked the product while the evaluation ran, so such a product no longer keeps a stale channel membership until the hourly reconcile.
  - `@endora-commerce/mod-price-lists` and `@endora-commerce/mod-inventory`: a composition that passes `productVisibility` without `resolveAdminUserId` is refused on the first admin request that needs the caller's product scope, as `@endora-commerce/mod-catalog` already refuses it, instead of answering with the system's unrestricted scope. The modules' own compositions pass both and are unaffected.
  - `@endora-commerce/mod-catalog`: a bulk edit's Restore (`product.bulk_update.restore`) shows on the dashboard's Recent Activity card again, as "restored product". The restricted bulk-operation list matches selections to products by primary key, and a bulk edit reads the requester's product visibility and a channel status's governance once per 25 products instead of once per product.

- f3c2d7c: Storefront search index updates are queued (`specs/202-product-visibility-rules/`). `@endora-commerce/mod-search`: where the composition has a queue connection (`moduleQueueRedis`), every per-product index update — `product.created.v1`, `product.updated.v1`, `product.archived.v1`, `product.deleted.v1`, a `category.updated.v1` subtree, `sales_channels.membership_changed` and `SearchReindexPort.reindexProducts` — marks the product in a Redis sorted set (`search:index_sync:pending`) and returns; the BullMQ queue `search.index_sync` drains it in batches of 500 under a lease, writing each channel index with one add and one delete task per batch. **A search worker process must run** (a process in the worker role): an API-only process with a queue connection marks and never drains, and logs one `warn` at boot with `searchIndexSyncNoWorker: true`. `reindexProducts` now queues and returns once the products are marked. Every full reindex (the admin _Reindex products_ action, the CLI, the `search_reindex` bulk operation, the periodic sweep) and the attribute-settings rewrite take the drain's lease: the admin action waits 30 s then answers `503`, the CLI waits 10 min then exits 1, the bulk operation waits 5 min then fails, the sweep retries in 60 s, the settings rewrite is deferred to the next pass; a reindex that loses the lease part-way stops writing and fails. A document Meilisearch refuses on its own is quarantined in `search:index_sync:poison` and logged with the full Meilisearch error. Requires one standalone Redis ≥ 6.2 database per deployment (no Cluster). New peer dependencies `bullmq` and `ioredis` `^5`. Without a queue connection the index is written at once, as before. `@endora-commerce/contracts`: the event `search.index.products_synced` (`SEARCH_INDEX_PRODUCTS_SYNCED_EVENT`, `SearchIndexProductsSyncedEventSchema`: `channelIds`, `productCount`), announced by the drain for the channels a membership change named once their products are indexed — a hint only. `@endora-commerce/mod-catalog`: on `search.index.products_synced` naming a channel a website rule governs, the storefront revalidation drops the listing and search reads (`catalog:products`) again, so a search answer cached before the index caught up is not kept; an unparsable announcement is logged (bounded to 8 KB and redacted) and counts as every channel; channel ids match whatever their case. The event is dispatched in the draining process, so **the worker process needs `STOREFRONT_BASE_URL` and `REVALIDATE_SECRET`** as the API process does; a process without them logs one `warn` ("search.index.products_synced received but storefront revalidation is not configured in this process") and drops nothing. `STOREFRONT_BASE_URL` must not embed credentials (`https://user:password@…`); the shared secret is `REVALIDATE_SECRET`.
- f3c2d7c: `@endora-commerce/contracts` adds `createDegradingAdminProductVisibility({ isPresent, port })`, `DegradingAdminProductVisibility`, `narrowsAdminProducts(scope)`, `visibilityPredicateClause(predicate)` and `SYSTEM_ADMIN_PRODUCT_SCOPE` (`specs/202-product-visibility-rules/`): the one `degrades-without` shell in front of `adminProductVisibilityPort` — owner absent ⇒ every scope is `system` and the port is never resolved; a scope that narrows nothing ⇒ no predicate and no port call; present ⇒ a failing call is not caught. `catalog`, `price_lists` and `inventory` now wrap it instead of each carrying a copy; their behaviour is unchanged.
- 7dd4562: Add optional `ready` to `useRecordTabZone` so a host can defer count loaders until its
  zone props are filled in. Omit it or pass `true` for the previous behaviour. The product
  editor passes `ready: type !== null`, so a contributed tab without `match` no longer runs
  its count twice on first load (`productType: ''` then the real type).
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

- ddf86ac: A finished or failed bulk operation tells its requester in their language. The bell entry carries
  `titleMessage` and `bodyMessage` keys from this module's bundle
  (`bulkOperations.notification.*`), so the Admin UI shows it in the reader's language, with the
  English sentence kept beside them. The e-mail is written in the requester's saved admin language
  through `messageLanguageOf`, and is English when none is saved or that language is not enabled. A
  failure's error detail is passed through as written. English and Polish wording ships in the
  bundle. `CatalogModuleOptions` gains an optional `bulkOperationTranslate`.
- 6f34a6d: Admin screens name categories, products, attributes and sales channels in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see English names, and a channel named only in another language showed its first name or its code.

  - `catalog`: the category tree, the category editor's parent list, and the category and product content screens. A content screen opens on the tab of the admin language when a channel offers it. While the channels cannot be read, the fallback field is a stored code of the admin language, else the canonical tag English and Polish names have always been keyed by (`en-US`, `pl-PL`), else the admin language itself (`de`).
  - `meta_ads`, `google_analytics`, `linkedin_ads`: the channel column and the channel select. `salesChannelLabel` takes the `useAdminName()` picker in place of the language.
  - `_i18n`: the translation editor's channel names. `listSalesChannelNames` takes the `useAdminName()` picker in place of the language.
  - `price_lists`: `useLocalizedName` calls `useAdminName()`.
  - `forms`: the entry's channel name. `quote_requests`: the channel choice on the new quote request screen. `product_feeds`: the category and attribute names in the feed criteria.

- 89fe864: Admin lists, pickers and filters name sales channels, payment and delivery methods, blog posts, tags and categories, attribute sets, attributes, attachment types and comparison attributes in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see the English or Polish name although a German one was stored, and a record named only in another language showed its code.

  The order is the language's own name, a name of the same primary language, the record's default where it has one, English, any stored name, then the code.

  - `catalog`: the bulk-edit dialog's channels, attribute sets and attributes (an attribute's `labelDefault` comes before English), and the product's attachment types.
  - `organizations`: the restrictions' payment and delivery methods, and the sales-channel checklist and panel.
  - `payment_methods`, `delivery_methods`: the default list renderer. The stored `default` name comes before English, and a method with no name shows its code.
  - `blog`: the post and tag lists, the tag and related-post pickers and the category tree.
  - `sales_channels`: the channel list and an entity's channel membership.
  - `orders`: the channel, payment-method and delivery-method filters and their chips.
  - `settings`: the channel context. `document_templates`: the _New template_ scope choice. `quick_order`: the ordering-defaults panel. `pwa`: the push audience picker. `comparisons`: the comparison detail's attribute rows.

- 18e5e64: Admin responses name sales channels, products and order statuses in the language the admin reads the response in, any enabled one. A German admin used to read the English or Polish name although a German one was stored, and a record named only in another language showed its code.

  The order is the language's own name, a name of the same primary language, English, any stored name, then the code or SKU.

  - `audit_logs`: the recent-activity card's product names, from the catalog's live name and from the entry's own per-language name.
  - `catalog`: the product editor's channel names and, at the Global scope, the media library's alternate text; a product's name on the recent-activity card.
  - `document_templates`: a template's channel name in the list, the detail and every write's answer.
  - `invoices`: the channel named when an issued invoice number is already used by another channel.
  - `settings`: the channel names a setting's write check reads, such as the invoice numbering pattern's refusal.
  - `orders`: an order's status in the admin search results.

- 3a298f2: Issue #2657 — a categories import refuses a file whose parent links, applied together with the existing tree, would form a cycle: two categories named as each other's parent, a category named as its own parent, or a category put under one of its own subcategories. The file applies nothing, like a file with any other rejected row, and each row whose link closes a cycle is reported with `code: 'CATEGORY_MOVE_CYCLE'` and a `reason` starting `CATEGORY_MOVE_CYCLE: `, the code a category move is refused with. The file is judged by the tree it leaves, so a re-parenting that is acyclic once every row applies is still accepted. The check runs inside the category-tree lock the import already takes.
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
  - @endora-commerce/mod-custom-fields@0.116.0
  - @endora-commerce/page-builder-core@0.116.0

## 0.115.0

### Minor Changes

- 00c9f87: A tab other modules add to the product editor can join the editor's one Save
  (`specs/197-universal-record-tabs/`, WP-12, layer 2a). A contributed panel that does not take part
  behaves as before.

  - The panel receives the editor's `saveSession` beside `productId`, `productType` and `scope`. A
    participant it registers with `useSaveParticipant` is counted in the editor's Save, unsaved-change
    count and guard. Its write runs after the product's own write.
  - The tab shows the unsaved marker (a dot, and "unsaved changes" in its accessible name) while its
    participant holds a change.
  - In the save summary, **Show** for that participant opens its tab and focuses the first invalid
    field.
  - **Reload** after a version conflict discards the participant's change with the rest, and the
    open panel remounts and reads its values again.

- 902205c: A tab other modules add to the product editor can declare the editor scopes it supports
  (`specs/197-universal-record-tabs/`, WP-13, layer 2b). A tab that declares none renders at every
  scope with the scope in its props, as before.

  - Outside a tab's declared `scopes`, the tab stays in the strip and its body is the editor's
    global-only notice: "This tab is not available at {scope}.", in English and Polish. An operator
    who may write also gets **Edit at Global**. The panel is not mounted.
  - New translation key `productEditor.contributedTab.notAtScope`.

- 307ea3c: The product editor draws tabs other modules contribute to `product.editor.tabs`
  (`specs/197-universal-record-tabs/`, WP-3). With no contribution the editor's tabs, their order and
  their behaviour are unchanged.

  - Contributed tabs follow the editor's last tab (SEO), ordered by weight, then module id, each with
    its label, count and `data-module="<module>"`. Their panels receive `productId`, `productType`
    and the editor `scope`, render at every scope, and save their own data immediately: the editor's
    one Save, its unsaved count and its guard do not include them.
  - `?tab=<id>` selects a contributed tab on first paint and keeps `?scope=` and the other
    parameters; selecting one replaces the history entry. An id nobody may see now (module off on
    either axis, permission missing, `match` disagreeing) opens Details and leaves the address alone.
  - The create form offers no contributed tab.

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

- 5c4e3d0: **A comparison product carries its base image's asset id.** `comparisonProductSummarySchema` gains `primaryAssetId` (uuid, nullable, optional): the assets-library id behind `primaryAssetUrl`, `null` with it. `CatalogGalleryPort` gains `baseImages(productIds, channelId, languageCode?)`, answering `Map<productId, CatalogBaseImage | null>` with `{ assetId, url }` — the same holder and the same one entry per requested id as `baseImageUrls`, which `catalog` now answers from it.

### Patch Changes

- ea0a637: Linking a missing or hidden main image now answers `404 ASSET_NOT_FOUND` with `details.assetId`, matching `assets_library` and Page Builder content refusals instead of a bare `NOT_FOUND`.
- 09a6cd6: The product editor keeps the navigation state it was opened with (for example the product list it came from) when a tab is selected, when a missing field opens its tab at the same scope, and on every other in-place address change: scope, Scope map, a retired tab alias (spec 197 RT12).
- bd6b5ee: Each module's documentation page now says that other modules may add tabs to its record screen,
  names the record-tab zone (`product.editor.tabs`, `order.detail.tabs`, `organization.detail.tabs`,
  `customer.detail.tabs`, `quote_request.detail.tabs`, `project.detail.tabs`, `task.detail.tabs`),
  what the zone hands a contribution and where contributed tabs go, and points to the _Admin record
  tabs_ guide (`specs/197-universal-record-tabs/`, WP-10). The Projects page no longer says a project
  takes no contributed tab. Documentation only; no code changes.
- 9123465: The product editor renders a contributed record tab inside the product's declared form, so a
  module's slot fields anchored to its own tab render there with `ContributedTabFields`
  (`specs/197-universal-record-tabs/` WP-14, FR-050 – FR-052), and a refusal of such a field, or
  Show on the host part, opens that tab and focuses the field.
- e417e92: Categories announce their creation and deletion. The category create (the admin `POST …/categories` and `catalogCategoryCommandPort.create`) emits `category.created.v1`, and the category delete (the admin `DELETE …/categories/:id` and `catalogCategoryCommandPort.delete`) emits `category.deleted.v1`, each on commit with the category id as `categoryId`. Their payload schemas are the new `categoryCreatedEventSchema` and `categoryDeletedEventSchema` (types `CategoryCreatedEvent`, `CategoryDeletedEvent`) in `@endora-commerce/contracts`. Both events flush the storefront's `catalog:categories` cache, so a created or deleted category reaches the navigation at once; on `category.deleted.v1`, `mod-search` re-indexes the products of the deleted category (issue #1971).

  `CatalogCategoryReadPort.listAssignmentsForProducts(ids, { activeOnly: true })` now also leaves out assignments to a soft-deleted category, so a re-indexed product no longer carries a deleted category's slug.

  A new category is bound to the default sales channel inside the create's own transaction rather than after it commits: a create that fails leaves no category, no channel membership and no record of the membership in the change history, and repeating it with the same slug succeeds instead of answering `409 CATEGORY_SLUG_TAKEN` (issue #1970).

  Scoped product writes (`catalogProductCommandPort.applyScopedValues`, the admin scoped-values save, the product scopes write, URL-key writes and the completeness gate) issue their reads on the transaction's connection one at a time instead of concurrently, so they no longer depend on the database driver to queue statements that share one connection; pg 8.20 warns about concurrent queries on one client and pg 9 refuses them (issue #1634).

- b259bef: The documentation of `CatalogProductCommandPort` in `@endora-commerce/contracts` and the catalog module's integration page now name the codes `setCustomFieldValues` (and the admin product `PATCH` with `attributeValues`) actually refuses with: a key outside the product's attribute set is `400 ATTRIBUTE_VALUE_REJECTED`, not `400 VALIDATION_FAILED`, and a merge that drops a required attribute of the set is `400 ATTRIBUTE_VALUES_REQUIRED`. They also state that only a key new to the product is held to its attribute set: a key the product already holds outside the set, such as one left behind by an attribute set swap, may still change. Behaviour is unchanged; a caller that matched `VALIDATION_FAILED` for an attribute outside the set never saw it and should match `ATTRIBUTE_VALUE_REJECTED` (issue #1989).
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

- 46c651a: The category edit panel on wide screens is sized to the admin content area, so its last fields stay on screen while it is sticky (issue #2295).
- aeb4dac: The carousels' **Scroll end** and **Last slide at place** fields have English and Polish labels. The CMS module guide describes them, with its Polish page.
- fe9af2b: A category import now binds each category it creates to the default sales channel inside the import itself, as a single create does. If one bind fails, no row of the file is applied, and a retry creates and binds every category again. A re-import also binds an existing category the file names when that category is in no sales channel. A `category.deleted.v1` event whose payload does not match its schema is now logged by `search` under the event name, with the reasons, instead of being dropped without a trace.
- 48b4f15: The module hands its admin routes `deferRequireAdmin(() => cradle.requireAdmin)` (and `deferRequireAdminAny` where it uses the any-of guard) instead of a bare forwarding closure, so every admin route it registers carries a marked admin guard and passes the platform's registration check. Behaviour is unchanged. `admin_users` also declares `config: { adminGuard: 'none' }` on `POST /api/v1/admin/impersonation/end`, which authenticates the request from its cookies.
- c68fde0: `%` and `_` in a search text are matched as characters in the storefront catalogue listing, the quick-order product search and the admin lists of products, orders, returns, customer accounts, organizations, administrators, stock, CMS pages, blog posts and tags, newsletter subscribers, assets and taxonomy nodes. `@endora-commerce/contracts` exports `escapeLikePattern(text)`, which escapes `\`, `%` and `_` with PostgreSQL's default `\` escape so the pattern can be bound as a parameter, `$like` / `$ilike` included. `CustomerAccountAdminSearchCriteria.q` is now matched literally with or without `qFields`.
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
- Updated dependencies [1451b5c]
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
  - @endora-commerce/mod-custom-fields@0.115.0
  - @endora-commerce/platform@0.115.0
  - @endora-commerce/page-builder-core@0.115.0

## 0.114.0

### Minor Changes

- 3efb1be: **The owner modules stop registering the narrow write ports deprecated in 0.113.0** (`specs/186-aggregate-ports/` US12), together with the implementations that delegated to the aggregate ports.

  **Breaking change.** Resolving one of these container names now fails, as for any name nobody registers; resolve the replacement and rename the manifest dependency edge that named the old port:

  - `organizations`: `organizationWritePort` → `organizationCommandPort` (`create`, `update`) and `organizationDetailsPort` (`findByTaxId`); `organizationCustomFieldWritePort` → `organizationCommandPort.setCustomFieldValues`.
  - `customer_accounts`: `customerAccountLifecycleWritePort` keeps only `setOrganization` and `detachToPersonalOrganization`, and `customerAccountMemberWritePort` only `attachToOrganization`; every other method is `customerAccountCommandPort`'s, and `listDueForAnonymization` / `hasDueForAnonymization` are `customerAccountReadPort`'s.
  - `orders`: `orderTransitionPort` → `orderCommandPort.applyStatus` and `orderReadPort.isTerminal`; `orderExternalReferencePort.set` → `orderCommandPort.setExternalReference` (the port keeps its reads).
  - `catalog`: `catalogProductWritePort` → `catalogProductCommandPort`, `catalogAttributeCommandPort` and `catalogAttributeReadPort`; `catalogProductScopeWritePort.applyScopes` → `catalogProductCommandPort.applyScopedValues`; `catalogCategoryWritePort` → `catalogCategoryCommandPort` and `catalogCategoryReadPort.listAll({ liveOnly: true })`.
  - `crm`: `opportunityTransitionPort` → `opportunityCommandPort.transition`.
  - `tasks`: `taskWritePort` → `taskCommandPort.createMany` / `.deleteInContext`.

  `organizations` itself now creates the account of an accepted invitation with `customerAccountCommandPort.create` and stamps a verified e-mail with `customerAccountCommandPort.markEmailVerified`, the Commands the removed methods delegated to; the entries are unchanged.

- c0e77bc: **The product editor's _Content_ section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P2, T062 – T064, T110, T111; FR-121, FR-122, D-300.35, D-300.37).

  - The manifest lists `adminForms: [PRODUCT_FORMS.edit]`.
  - The _Details_ tab's _Content_ section (name, URL key, description) is laid out by the admin kit's `DeclaredFormSection`, so a deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved, hidden or read-only field, and a module's slot field at its anchor. Each field is still the editor's own scoped field — scope, inheritance and the one Save are unchanged — and with no override and no slot the section is unchanged. The other sections adopt in later releases and accept no override until then.
  - **`product.editor.field.after` is unchanged.** It still renders after the name and the description, inside each field's notes, under the same zone name and with the same props (`productId`, `fieldPath`, `scope`, `languageCodes: null`, `saveSession`), whatever override applies. A contributor needs no change.
  - **Three more writes are held to the product field rules**, as rule-check-only writers (they are not hookable, and no module hook sees them): `product.duplicate` — a create at every scope it copies, so a copied Channel or Channel × language override and the URL key the duplicate derives are held to a tightened rule at their own scope; `product.scoped_values.copy_to_channels`, at each target scope; and `product.url_keys.update` (`PUT …/url-keys`, the URL-key import and the connector port), at each scope it writes a key. A write refused by a rule answers `422 FIELD_RULE_VIOLATION` and rolls back. A duplicate never meets a `writePermission`: the values it copies and the key it derives are not the actor's choice.
  - **A slot field in the _Content_ section is saved by the editor's one Save** (FR-127, FR-016). Its value is the product's, written at Global on `product.update`: the Save sends the changed slot values first, as `extensions` on `PATCH …/products/:id` under the editor's version, then the scoped changes under the version that answer moved to, so a value the slot's module refuses is shown at its field and nothing else is written. The editor reads the slot values with `?extensions=` for exactly the modules whose slots it renders; a staged value survives a tab switch, and Discard drops it. Below Global a slot field shows the product's value read-only with a note; if the read fails the section says so with a retry, and the slots stay read-only.
  - **The admin product create and `PATCH` accept `extensions`** and hand them to `product.create` / `product.update` in the product's transaction; a key no present hook module claims answers `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. A `PATCH` carrying `extensions` alone runs the update, checks and moves the editor `version`, and the `PATCH` now answers the version it moved to as `version`, beside `data` and `warnings`. `GET` and `PATCH …/products/:id` answer `data.extensions` for `?extensions=<moduleId>[,…]`, from the modules' `adminReads` loaders; without the parameter the answer is unchanged. The API-key upsert by SKU hands no module a slice.
  - `catalogProductCommandPort.create` / `.update` and the deprecated `catalogProductWritePort` take their input without `extensions`; a caller hands them as `options.extensions`, as before.

- 8479525: **The product editor's _Availability_ section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P3, T062 – T064, T112; FR-121, FR-122, D-300.35, D-300.36).

  - The _Details_ tab's _Availability_ section (status, visibility, publication window) is laid out by the admin kit's `DeclaredFormSection`, as _Content_ has been since the previous release. A deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved, hidden or read-only field, and a module's slot field at its anchor, saved at Global by the editor's one Save. Each field is still the editor's own scoped field — scope, inheritance and the one Save are unchanged — and with no override and no slot the section is unchanged. A section whose every field is hidden, holding no slot, is not shown.
  - **No zone changes.** `product.editor.details.before` and `product.editor.field.after` render where they did, under the same names and with the same props; the _Availability_ section mounts no zone, as before. A contributor needs no change.
  - The notice that slot values could not be read, and the note that slot values are set at Global, now show in the section that holds the slot field, rather than always in _Content_.
  - **`product.scopes.update` is held to the product field rules**, as a scoped rule-check-only writer of `status`, `audience` and `window` (not hookable, and no module hook sees it): one check per scope it changes — the Global window, each Channel, each Channel × language status. It is the write behind `PATCH …/products/:id/scopes` and, per product, the bulk edit of a channel status. A status a tightened rule does not allow answers `422 FIELD_RULE_VIOLATION`, a status change by an operator without a `writePermission` the status carries answers `403 FIELD_WRITE_FORBIDDEN`, and either rolls that write back. A bulk edit is not one write: in the bulk edit of a channel status a refusal is per product and covers that product's status write alone. The product is reported as failed, and what the same request changed on it first — its own fields, through `product.bulk_update.item`, and its sales channels — is already committed and stays.

- ce0bb91: **The product editor's _Identity_ section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P4, T062 – T064; FR-121, FR-122, D-300.35).

  - The _Details_ tab's _Identity_ section (type, attribute set) is laid out by the admin kit's `DeclaredFormSection`, as _Content_ and _Availability_ already are. A deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved or read-only field, a hidden attribute set, and a module's slot field at its anchor, saved at Global by the editor's one Save. Each field is still the editor's own global-only field — below Global it shows the Global value read-only, as before — and with no override and no slot the section is unchanged.
  - The SKU is no field of the product field set: it stays first in the section, outside the form, and accepts no override. It keeps the section shown whatever the form hides.
  - **No zone changes.** `product.editor.details.before` and `product.editor.field.after` render where they did, under the same names and with the same props; the _Identity_ section mounts no zone, as before. A contributor needs no change.
  - **No rule changes.** `type` keeps `label`, `help` and `position`; `attributeSetId` stays presentation only (D-300.35: no case asks for a rule on it). No writer is added.

- 6c6e964: **The product editor's _Categories_ section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P5, T062 – T064; FR-121, FR-122, D-300.35).

  - The _Details_ tab's _Categories_ section is laid out by the admin kit's `DeclaredFormSection`, as _Identity_, _Content_ and _Availability_ already are. A deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved, hidden or read-only field, a field of another section moved into it, and a module's slot field at its anchor, saved at Global by the editor's one Save. The field is still the editor's own global-only field — the category tree picker at Global, the product's categories by name, read-only, below it, as before — and with no override and no slot the section is unchanged.
  - A read-only override shows the categories by name, without the tree. A section whose only field is hidden and which holds no slot is not shown, its heading included.
  - **No zone changes.** `product.editor.details.before` and `product.editor.field.after` render where they did, under the same names and with the same props: the `categories` mount stays in the field's notes, after the picker, at Global. A contributor needs no change. Hiding the field hides its notes, the mount with them, as hiding the description already does.
  - **No rule changes.** `categories` stays presentation only (D-300.35: no case asks for a rule on it), though every writer of it is registered. No writer is added.

- 050bc81: **The product editor's _Media & files_ tab renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P6, T062 – T064; FR-121, FR-122, FR-128, D-300.81, D-300.82).

  - _Gallery_ and _Attachments_ are each a whole section, laid out by the admin kit's `DeclaredFormSection` as the _Details_ tab's sections already are. A deployment's or an operator's overrides apply to them at Global, Channel and Channel × language alike: a label replaces the section's heading (its badge kept), a help text is the section's description line, a position puts one section before the other, and a hidden section is not shown. Neither accepts `readOnly`. The images, the files, their scoped fields and the add, remove and reorder actions are unchanged, and with no override the tab is unchanged.
  - With both hidden, the _Media & files_ tab is not offered, and `?tab=media` opens _Details_.
  - **A position moves a field within its own tab only.** A field placed on another tab keeps its declared section and place. Another module's field placed on _Media & files_ or _Attributes_, or next to a field moved there, is shown after the last _Details_ field. Each tab shows one static notice naming every field it kept and the section the layout placed it in. Before this, a field moved onto _Media & files_ was shown on no tab at all.
  - **No zone changes.** `product.editor.field.after` renders before each section, as before, under the same name and with the same props (`fieldPath` `gallery` and `attachments`). A contributor needs no change. Hiding a section hides its zone with it, as hiding a _Details_ field already does.
  - **No rule changes.** `gallery` and `attachments` stay presentation only (D-300.35). No writer is added.

- 3c513e2: **Attribute values are held to a deployment's field rules** (`specs/193-admin-form-extensions/` WP-P7b, T113, T113a; D-300.35, D-300.50, D-300.88, D-300.92).

  - `product.update` and the bulk edit's `product.bulk_update.item` fill `ProductUpdateHookData.changedAttributeKeys`, and list the attribute family in the writes they register. `changedAttributeKeys` compares values canonically, so a language map re-sent with its keys in another order is no change. A tightened attribute is held only on a write that changes it: a stored value that breaks a later rule stays, and the product stays editable in every other field and attribute. A changed attribute is held in all its languages, because the attribute is one key.
  - Every projection of the product field set returns a language-scoped attribute (`{ "<lang>": value }`, a multiselect's `{ "<lang>": [..] }` included) as one list of its non-empty values, so a length cap or a pattern is held on each language's value, and an attribute blank in every language has no value. A cap or a pattern binds text values only: a number, yes/no or date attribute is never held to one. A product whose attribute set lacks the attribute holds no value for it, so its create, its API-key upsert and its duplicate are never refused by the attribute's rule.
  - A refused write answers `422 FIELD_RULE_VIOLATION` at `attributeValues.<code>`. The product editor shows it on that attribute's field, with the server's sentence, and keeps the change. The same holds for a refusal at any other field the editor shows, such as `name`, which was a message above the form until now; a refusal at a field the editor does not show stays one.
  - `catalogAttributeValueKeyPort.renameValueKey` is unchanged: it re-keys stored values outside the Command Bus, and no rule refuses it (D-300.50).

### Patch Changes

- 438e82a: **The Attributes tab renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P7a, FR-123, D-300.82 to D-300.89). With no override the tab is unchanged.

  - The attribute family `attributeValues.*` renders the attribute grid. Its label and help, when set, are a heading and a description above the grid. Each attribute takes its served label and help, and a position before or after another attribute; without one it keeps the attribute set's order. Each attribute keeps its `product.editor.field.after` mount with the same props.
  - An override of an attribute the product does not carry changes nothing. When the attribute no longer exists (`GET /api/v1/admin/catalog/attributes/:code` answers `404`, asked once per editor session), the tab's form-layout notice names its code, and names an attribute kept in its place because the one it was placed next to no longer exists. A failed lookup says nothing.
  - The family moved to another tab stays on Attributes, and the notice says so.
  - `ctx.fieldSets` registers the family's live members (`familyMembers`), read through the attribute read model, for the operator screen's detail.
  - New strings, in `en` and `pl`: `productEditor.formLayout.membersIgnored`, `productEditor.formLayout.memberMissing` and `productEditor.formLayout.memberAnchorMissing`.

- 62f4b98: A products-import row that a field rule refuses now reports which field
  (`specs/193-admin-form-extensions/` D-300.93, SC-002). `catalogBulkImportPort.importProducts` sets
  the row error's `code` to `FIELD_RULE_VIOLATION` and its `details` to the rule's entries (path, code,
  params), each with the CSV `column` of the row's one cell that maps to the path. Its `reason` is
  unchanged. The refusal is not listed in `fieldErrors`: the rule discards the whole row, so nothing of
  it is written.
- fe0c8a0: Every page-builder block wrapped by `withHideOn` gains a **Custom CSS** field (`customCss`), last, on a
  new **Advanced** settings tab. The text applies to that block only: `withHideOn` renders it as
  `<style>@scope ([data-pb-css="<hash>"]) { :scope { … } }</style>` inside the block's wrapper, keyed by
  a hash of the text, so the same snippet pasted into another block works there. A block without custom
  CSS renders the markup it rendered before.

  - `@endora-commerce/page-builder-core` exports `scopeBlockCss`, `blockCssHash`, `BLOCK_CSS_ATTRIBUTE`
    and `BLOCK_CSS_MAX_LENGTH` from the main entry (no dependency), and a new backend-only subpath
    `@endora-commerce/page-builder-core/block-css` with `validateBlockCss` and
    `findBlockCssRefusalInTrees`, which parse with `postcss` (a new dependency of this package). Do not
    import the subpath into a browser bundle. `HideOnProps` gains `customCss`; `SettingsTab` gains
    `'advanced'`; `componentHasAdvancedFields` and `CUSTOM_CSS_FIELD_KEY` are exported from
    `editor/field-tabs`.
  - `@endora-commerce/contracts` adds `ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID` (422, declared by the
    i18n module). The cms page, template and block content writes, the blog post and category writes,
    and the catalog product and category content writes refuse custom CSS that does not parse, leaves
    the block's rule, loads a resource or paints another element (`url()`, `image()`, `image-set()`,
    `src()`, `element()`, `@import`, `@font-face`), sets `position: fixed`,
    registers a page-wide name (`@keyframes`, `@layer`, `@property`, …), contains `<` or `\`, or exceeds
    4,000 characters. A module of your own that stores page-builder content should call
    `findBlockCssRefusalInTrees` before its write.
  - `@endora-commerce/cms-components`: the hero reads `--cmsc-hero-media-max-h` (default `none`) to cap
    the height of its media above the text, cropping around the focal point. The hide-on rules are now
    `!important`, so a block's own `display` cannot reveal it where it is hidden.

- 2dc4a1d: The manifests list their rule-check-only actions in the new `ruleCheckActions` (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). `organizations`: `organization.merge.finalize`, `organization.personal.provision` and `organization.update`. `customer_accounts`: `customer_account.register_standalone` and `customer_account.register_social`. `catalog`: `product.bulk_update.item`, `product.duplicate`, `product.scoped_values.copy_to_channels`, `product.scopes.update` and `product.url_keys.update`. No behaviour changes; the field-rule seal now finds each action's owner from the manifest instead of from its namespace.
- 42f8f9c: **The product editor's _Status_ offers only the values a field rule allows** (issue #2114, a follow-up of `specs/193-admin-form-extensions/` WP-P3).

  - When a deployment narrows the product `status` (`validation.options` on `product.status`, served on the effective form `product.edit`), the _Availability_ section's _Status_ select lists only the allowed values, at Global, Channel and Channel × language alike. The value the field holds stays in the list while it is selected, so a status stored before the rule is shown as it is; once another value is picked, the refused one is no longer offered. With no rule the select is unchanged. A refused status the server still answers with `422 FIELD_RULE_VIOLATION` is shown at the field, as before.

- ed5a7a8: Restore the product create form at `/catalog/products/new` (issue #2134). Since D-221 that URL is a static route of its own with no `:id`, and the product editor recognised the create form only by the id `new`, so the page rendered blank and operators could not create a product from the admin. The editor now opens the create form when the route carries no id as well.
- 5e2bc7a: Translates the carousel's new **Transition duration (ms)** and **Transition easing** fields (English and Polish) on `cms.ContentSlider`, `catalog.ProductSlider` and `blog.LatestPosts`, and documents both options in the CMS module's page-builder guide.
- 1762e6f: A products-import dry run now holds field rules (`specs/193-admin-form-extensions/` D-300.95, issue
  #2156). `catalogBulkImportPort.importProducts` with `dryRun` asks `CommandBus.checkFieldRules` for
  the hook data the row's `product.scoped_values.import` Command would hand the check. A row a rule
  refuses gets the same row error as on the real import, `code` and `details` included, and no field
  errors. The dry run and the run build that hook data with one plan, which drops cells that write
  what their scope already holds. An unchanged re-import of a value stored before the rule existed is
  therefore not refused. The dry run still does not run other modules' `beforeCommit` hooks, does not
  ask `admit` middleware, and does not check whether a URL key is free.
- c5e298e: A `403 FIELD_WRITE_FORBIDDEN` on a save is shown on the field its `details[].path` names, like the
  `422 FIELD_RULE_VIOLATION` (issue #2204). A field the administrator may not write already renders
  read-only, so this refusal means the permissions changed while the form was open; the field now says
  so and asks for a reload, instead of the server's "You do not have permission to change this field."

  - `@endora-commerce/admin-kit`: `DeclaredForm`'s `applyError` puts the `core` sentence
    `declaredForm.error.permissionChanged` on each field a `FIELD_WRITE_FORBIDDEN` entry names, marked
    `aria-invalid` and described by it as before. It returns `false`, as before, when no entry names a
    field of the form, so the host keeps the message above the form. An inline slot save still shows
    the platform sentence (`field-slots.md` §3.1).
  - `@endora-commerce/mod-catalog`: the product editor shows the refusal on the product field it names
    (`name`, `attributeValues.<code>`), keeps the change, counts the field in the summary and focuses
    it. A path the editor does not show keeps the server's message above the form.
  - `@endora-commerce/mod-i18n`: the `core` bundle gains `declaredForm.error.permissionChanged` in
    English and Polish.

  No API, permission, setting or migration changes.

- be2d2b9: Translates the product grid's and product slider's new card look fields, and the Carousel's **Align captions**, in English and Polish, and documents them in the catalog and CMS module guides (with their Polish pages).
- e7df7d8: The page builder's action bar gains a tab switcher (`TabsActionBarExtras`) on a `cms.Tabs` block and on any block inside one of its panels. **Previous tab** and **Next tab**, with the tab's number and name translated in the cms bundle (`pageBuilder.tabs.*`), change only the editor's preview, and a switch made from a block inside a panel selects the tabs block. `PuckDispatchBridgeSlot` mounts `EditorTabsPreviewSync`, so selecting a block in a hidden panel opens its tab. The carousels' new **Scroll by** and `newsletter.Signup`'s new label, topic, consent and footnote text options and its **Email field style** are translated in English and Polish. All of this is documented in the CMS and newsletter module guides, with their Polish pages.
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
- Updated dependencies [e8f7a3c]
- Updated dependencies [e4ba192]
- Updated dependencies [32c1fb4]
- Updated dependencies [32c1fb4]
- Updated dependencies [b616b85]
- Updated dependencies [b616b85]
- Updated dependencies [67944e2]
- Updated dependencies [c0e77bc]
- Updated dependencies [67944e2]
- Updated dependencies [8479525]
- Updated dependencies [438e82a]
- Updated dependencies [034e150]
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
- Updated dependencies [c984a29]
- Updated dependencies [061df61]
- Updated dependencies [fd6382c]
- Updated dependencies [3df8495]
- Updated dependencies [01c8a0b]
- Updated dependencies [01c8a0b]
- Updated dependencies [8b82f19]
- Updated dependencies [8b82f19]
  - @endora-commerce/contracts@0.114.0
  - @endora-commerce/platform@0.114.0
  - @endora-commerce/mod-custom-fields@0.114.0
  - @endora-commerce/admin-kit@0.114.0
  - @endora-commerce/page-builder-core@0.114.0

## 0.113.0

### Minor Changes

- 223205d: `catalog` registers `catalogProductCommandPort` and `catalogAttributeCommandPort` (issue #1825, `specs/186-aggregate-ports/`). Each method calls the service method the admin route for the same operation calls, so a server-side write records the same audit entry and announces the same `product.*` event; the caller's `source` code is recorded in the entry beside the ambient actor (the `system` actor in a worker under `withSystemScope`), and `extensions` are refused `422 COMMAND_EXTENSION_UNCLAIMED` because no catalog action is hookable. `update` runs without the completeness check, as the integration ports always have. `setCustomFieldValues` writes the product's attribute values through the admin `PATCH`'s `product.update`, removes a key the merge drops, and checks the result against the product's attribute set.

  `catalogProductWritePort` and `catalogProductScopeWritePort` now delegate to the new ports and are deprecated since 0.113.0. A searchable flip through the published attribute port now queues the same search reindex the admin route queues (it queued none before) — this includes the deprecated `catalogProductWritePort.updateAttributeByIdOrKey`, which now queues the reindex when `isSearchable` flips. `catalogProductWritePort.updateProduct` refuses a `version` that is not a decimal token with `422 VALIDATION_FAILED` instead of reading it as a number (`''`, `'0x1F'`).

- 2bb1397: `catalog` registers `catalogCategoryCommandPort`, the Category aggregate's write port (issue #1826, `specs/186-aggregate-ports/` US8). Its methods run the Commands the admin category routes run, from one set of factories, so a port call writes the same audit entry and emits the same `category.updated.v1` (search re-index, storefront navigation refresh) as the admin edit. A worker calls it under `withSystemScope`, naming itself with `options.source`, which is recorded in the entry.

  `catalogCategoryWritePort` is deprecated and delegates. A category's inventory thresholds are now the audited Command `category.inventory_thresholds.set` (object type `category`, the three columns before and after; a patch that changes nothing records nothing), from either port. See _Writing categories from server code_ in the Catalog documentation.

- 21c6326: `CatalogProductReadPort.findById`, `findByIds`, `findBySku`, `findBySkus` and `listAll` accept `EntityExtensionReadOptions` beside their `CatalogProductLookupOptions`, and `CatalogCategoryReadPort.findById`, `findByIds`, `listAll` (beside `liveOnly`), `findBySlug` and `ancestorsOf` (a trailing `options?`); each returns `WithEntityExtensions<…>` (`specs/187-side-table-extensions/` B2). `include: ['extensions.<moduleId>']` attaches that module's side-table values for `catalog.Product` / `catalog.Category` to the records the lookup answered — after `liveOnly` / `activeOnly`, so a product or category the narrowing excludes never reaches a loader; `ancestorsOf` loads its whole chain at once — through the platform's `entityExtensionReads`. `CatalogProductReadService`'s options gain an optional `extensionReads`, and `CatalogCategoryReadService` an optional second constructor argument. Additive: without `include` every method answers exactly what it answered before.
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

- 533f9f8: The catalogue takes part in an Organization merge (issue #1907): in every product audience
  allow-list, global and per sales channel, the duplicate is replaced by the organization that stays
  (never listed twice), through the audited, irreversible Command `catalog.product.merge_reassign`.
  The changed products' storefront pages are revalidated and, with `search` on, their search documents
  re-read.

  Copying a product's channel scopes asks the merge freeze first: an audience naming an Organization
  being merged or merged away refuses the copy.

- 753b15f: **`catalog` declares four hookable actions** (`specs/193-admin-form-extensions/` FR-112 – FR-114, issue #2006), so a deployment's overlay module or an installed package can take part in a Product write through a command hook: `product.create`, `product.update`, `product.scoped_values.save` and `product.scoped_values.import`, each for both phases (`beforeCommit` inside the write's transaction, with a veto that rolls it back; `afterCommit` through the platform's outbox).

  `@endora-commerce/contracts` exports the refs as `PRODUCT_HOOKABLE_ACTIONS` (`create`, `update`, `scopedValuesSave`, `scopedValuesImport`) and their data types: `ProductCreateHookData` (the product record and its categories), `ProductUpdateHookData` (the after-state record, `changedFields`, and `categoryIds` when the write named its category set), `ProductScopedValuesHookData` (`productId` and one `ProductScopedValuesHookScope` per saved scope: the scope, the values the write left there and the fields it changed), and `ProductOutbox` (`productId` and `changedFields` — ids and field names only; no row is pinned to an Organization).

  **A bulk edit's product writes are now audited as `product.bulk_update.item`** (`specs/193-admin-form-extensions/` D-300.8), on the inline and the queued path, instead of `product.update`. It is the same write with the same audit state (`stateBefore`, `stateAfter`, `changedFields`) and the same `product.updated.v1`; the bulk edit's summary entry `product.bulk_update` and its undo are unchanged. The bulk edit is reversible, so neither `product.bulk_update` nor `product.bulk_update.item` is hookable: a `product.update` hook runs for every product write except a bulk edit's and its undo. To observe bulk edits, listen to `product.updated.v1`. An audit-log filter or report that counted a bulk edit's products under `product.update` now finds them under `product.bulk_update.item`, which the Recent Activity card does not list.

  `catalogProductCommandPort`'s `create`, `update`, `setCustomFieldValues` and `applyScopedValues` hand their `extensions` to those Commands; a key no present hook module claims is still refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. Nothing changes for a deployment that registers no hook, nor for a caller that passes no `extensions`.

- de08084: **`catalog` declares the product field set** (`specs/193-admin-form-extensions/` WP-P1, FR-120), the declaration the product editor's sections adopt from the next releases on. Nothing renders differently.

  `@endora-commerce/contracts` exports `PRODUCT_FIELD_SET` (field set `product`, owner `catalog`) with the keys `type`, `attributeSetId`, `name`, `urlKey`, `description`, `status`, `audience`, `window`, `categories`, `gallery`, `attachments` and the family `attributeValues.*`, and `PRODUCT_FORMS.edit` (form `product.edit`, sections `identity`, `content`, `availability`, `categories`, `media`, `attributes`). The keys are the existing `product.editor.field.after` zone `fieldPath` strings wherever a zone had one, so a contributor to that zone changes nothing. Every field invites presentation overrides only: `label`, `help` and `position` everywhere; `readOnly` on every field except `type`, `gallery`, `attachments` and the attribute family; and `hidden` on every field not required on create (so not `type` or `name`) except the attribute family. In full: `type` invites `label`, `help` and `position`; `name` adds `readOnly`; `gallery` and `attachments` add `hidden`; `attributeValues.*` invites `label`, `help` and `position` alone, because an attribute's definition may require a member; every other field invites all five. A server-enforced kind is added in the release whose editor section adopts the field, once every bus write of it is a registered writer.

  `catalog`'s manifest lists the field set in `fieldSets`, and its backend registers the writers with `ctx.fieldSets`: `product.create` (which also projects the URL key it derives), `product.update`, `product.scoped_values.save` and `product.scoped_values.import` (the two scoped ones per saved scope), and `product.bulk_update.item` as a rule-check-only writer. `product.edit` is not listed in `adminForms` yet: a slot field or an override cannot target it until the editor renders it.

### Patch Changes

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
- Updated dependencies [051e2e0]
- Updated dependencies [ee5c111]
- Updated dependencies [dca8dc0]
- Updated dependencies [24ed8a1]
- Updated dependencies [753b15f]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [c947da0]
- Updated dependencies [de08084]
- Updated dependencies [a7ef81c]
- Updated dependencies [17a4fe7]
- Updated dependencies [0e6a7d8]
- Updated dependencies [c57db86]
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
  - @endora-commerce/mod-custom-fields@0.113.0
  - @endora-commerce/admin-kit@0.113.0

## 0.112.0

### Minor Changes

- 3fdbe86: **Breaking change:** the two Page Builder content refusals that answer `400 ATTRIBUTE_VALUE_REJECTED`
  now carry a token and an object in `details` instead of a list of `{ path, issue }`, so each gets a
  sentence in English and Polish that says why and names the key (issue #1223). Before, both were
  answered with the code's one sentence, "Some attributes do not belong to this product's attribute
  set.", which is false for them. Code and status do not change.

  | Route                                                                                                                                                                | `details` was                                                   | `details` is                                                      |
  | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ----------------------------------------------------------------- |
  | `POST`/`PATCH /api/v1/admin/catalog/products`, `PUT /api/v1/catalog/products/by-sku/:sku`, the catalogue write port (a content attribute's key in `attributeValues`) | `[{ path: 'attributeValues.<key>', issue }]`, one entry per key | `{ code: 'page_builder_content', attributeKeys: '<key>, <key>' }` |
  | `PUT /api/v1/admin/catalog/products/:id/content/:attributeKey` (the key is not a content attribute of the product's set)                                             | `[{ path: 'attributeKey', issue }]`                             | `{ code: 'not_content_attribute', attributeKey }`                 |

  To migrate, a caller that read `details[].path` for these refusals reads `details.code` and the
  key(s) from `details.attributeKeys` (comma-separated) or `details.attributeKey`. A key outside the
  product's attribute set keeps the old sentence and `details: [{ path, issue }]`. The `catalog`
  manifest declares both tokens on `ATTRIBUTE_VALUE_REJECTED`; the module's documentation lists them.
  No setting, permission or migration changes.

- 9eaa409: Storefront search filters now count the search results, not the whole catalog (issue #1326). Before, a search with no results still showed counts such as "Color (40)".

  - `GET /api/v1/catalog/filters` accepts `q`. With `q`, each option count covers only the products that text query matches, and an empty result returns no filters. The matching products are the same ones `GET /api/v1/catalog/products?q` lists: from the search index when it answers the listing, from the database text match when the listing falls back to it. Counts are still computed in the database, over the products the caller may see. Without `q` nothing changes.
  - `CatalogQueryService.getFilterDefinitions(ctx, narrowing?)` takes an optional `FilterNarrowing` (`{ q }` or `{ ids }`; `ids: []` means no products).
  - **Breaking change** for anyone who implements `SearchQueryPort` outside this repository: the port has a new required method, `matchingProductIds({ q }, ctx)`. It returns `{ status: 'ok', ids }` (at most `SEARCH_MATCHING_IDS_MAX`, 1000, in relevance order) or `{ status: 'index-unavailable', reason }`. **What to do:** add the method, applying the same filter as your `listProducts` for the same `q`. Callers of the port need no change.

- d7d1f10: **Breaking change:** in Page Builder content, an asset id now counts as a reference to a library file only when it is stored under a key ending in `assetId`, such as `assetId`, `iconAssetId` or `mainImageAssetId`. The key match ignores case (issue #1359). This covers CMS pages, blocks and templates, a category's page content, a product's content attributes, a blog post's content and a blog category's description. Before, any string equal to an asset id counted, whatever its key. A file hidden from an administrator could then be stored under another key, which the save check does not read, and the file appeared in the library for every reader.

  An id under any other key was never rendered. It no longer protects the file from deletion and no longer makes a hidden file visible. A page's sharing image column counts as before.

  The catalog and blog content saves now refuse an asset id the administrator cannot see with `404 ASSET_NOT_FOUND` and `details.assetId`, like the CMS and the other modules. They answered `404 NOT_FOUND` before. The category, post and blog category main-image refusals are unchanged.

  **What to do:** content that places a library file in a custom component must store its id under a key ending in `assetId`. That is also the only key the storefront renders a file from. A client that reads `NOT_FOUND` from a catalog or blog content save should read `ASSET_NOT_FOUND`.

- 6155f4b: **Products list: real Category, Channel and Stock filters, and "select all matching" honours them (issue #1624).**

  - **Admin.** The products list toolbar has a **Category** select (the category and every category below it), a **Sales channel** select (shown when there is more than one channel) and a **Stock** select with **Low stock** and **Out of stock** (shown while the Inventory module is on). Saved views remember them. "Select all matching" resolves the selection under the same filters, so a bulk edit or delete never reaches a product outside them.
  - **API.** `GET /api/v1/admin/catalog/products` takes `categoryId`, `salesChannelId` and `stock` (`low` | `out`) as query parameters, and `POST /api/v1/admin/catalog/products/resolve-ids` takes them as body fields; both apply them through one clause. A malformed value answers `400 VALIDATION_FAILED` naming the field. `resolve-ids` now also honours the category, which it used to ignore. The list answers `stockFilterAvailable` beside its page; while `inventory` is off it is `false`, and a request naming `stock` answers `503 MODULE_DISABLED` instead of ignoring the filter.
  - **Stock definitions** are the Inventory list's: _out_ is a product with managed stock whose cumulative on-hand is 0 or less; _low_ is a product with managed stock and a low-stock threshold whose cumulative on-hand is above 0 and at or below it. A product with no stock row is neither.
  - **`@endora-commerce/contracts`:** new `productStockFilterSchema` and `adminProductListFiltersSchema`; `resolveProductIdsRequestSchema` gains `categoryId`, `salesChannelId` and `stock`; `InventoryStockReadPort` gains `stockStatePredicate()`, the Inventory list's low / out definitions as a SQL predicate the products list embeds, so the database filters and pages. A third-party implementation of that port must add the method.
  - **`@endora-commerce/mod-catalog`:** declares `inventoryStockReadPort` as `refuses-without` on `inventory`.

- 8b29aae: Pricing can name an Organization other than the viewer's. `@endora-commerce/platform/http` exports `pricedAudienceOf(request)` and `providePricingSubjectResolver(resolver)` (type `PricingSubjectResolver`): without a contributed resolver `pricedAudienceOf` equals `productAudienceOf`; with one it adds `ProductAudience.pricingOrganizationId`, which visibility never reads. `ListingPriceViewerContext` gains an optional `displayModeOrganization`, so the price display mode can be resolved for the viewer while the price is resolved for another Organization. The catalogue listing and product page, cross-sell tiles, search hits and type-ahead, comparisons and the storefront resolved-price and display-mode endpoints now price for `pricingOrganizationId ?? organizationId` and resolve the display mode for the viewer. Nothing changes for a request no resolver names a pricing subject for; no new cache key is introduced.
- 49328cf: **Breaking change:** a write that newly stores an asset id is now refused unless the administrator can see that file in the asset library. This covers a file that does not exist as well (issue #544). Before, these writes stored the id without checking it. A file hidden from the administrator, for example one attached only to a Task they cannot read, then appeared in the library for every reader or in public output.

  The check applies to:

  - CMS page, block and template content, and a page's sharing image (`shareImageAssetId` on page create and update).
  - A category's page content and a product's Page Builder content attributes.
  - A blog post's content and a blog category's description.
  - Document template content and the template preview. The preview renders the image bytes into the PDF, so it checks every image it names.
  - These settings: `shop.logo_asset_id`, `pwa.icon_asset_id` and `cms.default_share_image_asset_id`.
  - A sales channel's `logoAssetId`, on create and update.

  A refused write answers `404` and stores nothing. A hidden file and a missing one get the same answer. The cms, document template, settings, pwa and sales channel paths answer `ASSET_NOT_FOUND` with `details.assetId`. The catalog and blog paths answer `NOT_FOUND` with `Asset <id> not found.`, as their main-image refusal already does.

  Ids the record already stores are not checked, so existing content saves as before, including a body that still embeds a file that has since been purged. Only an id the write adds is checked.

  **What to do:** an integration or import that writes content bodies, logos or these settings must use asset ids that exist. When it runs as an administrator, that administrator must be able to see the files in the library. `sales_channels` now declares `assets_library` as a dependency. `settings` already did, so module order does not change.

### Patch Changes

- c878440: Un-awaited Promises found by the typed lint rules now enabled for the whole repository (issue #1027) are awaited, handled or marked as deliberate fire-and-forget. No behaviour changes:

  - `resumeWorkersFor` no longer awaits BullMQ's synchronous `Worker.resume()`; the API interceptor pre-handler is typed as Fastify's async hook.
  - The breakpoint video hook ignores a refused autoplay through `Promise.resolve(video.play()).catch(...)`.
  - Admin screens wrap async form and button handlers in `void` (each handler catches its own errors), and the admin-search matchers of catalog, orders and quote requests are typed as returning `unknown`, because a Knex builder is thenable.

- b2b41eb: Page headers are shorter and every page has a heading (issue #1436). Home, Profile, the products list, product create and edit, the inventory and warehouse screens and Pricing settings now draw their title as a real page heading. Page descriptions that repeated the title or described the implementation are removed (categories, bulk operations, new price book, SEO, assets library, dictionary, products list, inventory, warehouses, home, profile); the rest are one short line, in English and Polish. Longer explanations — warehouses, Pricing settings, import/export and category taxonomy revisions — moved behind an ⓘ beside the title.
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

- 8e7684c: One primary action per view (issue #1441, UX audit DS-07), and the product editor's Inventory tab brought to it (issue #1454, CAT-01).

  - `@endora-commerce/admin-kit/components` publishes `DetailHeaderActions({ primary?, secondary?, children?, moreLabel?, moreDisabled?, moreTitle?, className? })`, the actions of a record's detail header: the one primary action drawn last, one or two `outline` secondary actions before it, and a labelled "More" menu drawn first whose entries are `RowActionMenuItem` / `RowActionMenuSeparator`. The menu trigger is not rendered when it would be empty, and the group renders nothing without an action. The kit README documents the rule: one filled button per view, "Add …" as `outline`, row actions as `ghost` icon buttons or a `RowActionMenu`, destructive actions in a menu and confirmed.
  - `@endora-commerce/mod-i18n`: `core`'s `common.action.more` ("More" / "Więcej").
  - `@endora-commerce/mod-catalog`: on the Inventory tab, each warehouse row's filled **Save** and **Save threshold** become an `outline` **Apply** (translated; named after the warehouse; busy while the write is in flight; available once the value differs from the stored one), so the editor's one Save is the only primary. The per-warehouse inputs are named after their warehouse, a result is announced through an always-mounted status region and a failure is an alert. "Disable stock management" becomes a positive **Track stock** switch, and backorders are a switch too. The per-warehouse writes still apply immediately. Catalog keys removed: `inventoryTab.stockMgmt.disableManageStock`, `inventoryTab.stockMgmt.disableManageStockHelp`, `inventoryTab.lowStock.save`, `inventoryTab.lowStock.saving`.

- 35e0829: `ContentLanguageTabs` (`@endora-commerce/admin-kit/components`) is now drawn by the kit's `Tabs` (issue #1445): one tab in the tab order (roving `tabindex`), ←/→ select and wrap, Home/End jump to the ends, and the `.b2b-tabs` look of every other strip instead of filled and outline buttons.

  It gains an optional `idBase` prop. Pass it and wrap the per-language content in `TabPanel`, and every tab names that panel through `aria-controls`; leave it out for a strip that switches page state spread over the screen, which then names no panel:

  ```tsx
  <ContentLanguageTabs languages={languages} activeLanguage={language} onChange={setLanguage} idBase="product-content-language" />
  <TabPanel idBase="product-content-language" value={language} tabIndex={-1}>{fields}</TabPanel>
  ```

  `Tabs` gains the matching optional `controlsPanel` prop (default `true`); `false` omits `aria-controls`.

  With no language to offer the strip draws the kit's `EmptyState` (issue #1448) instead of a grey sentence, with the new `core` key `contentLanguageTabs.emptyHint` (EN and PL) as its line. The catalog's product and category content screens, the CMS block and template editors (their canvas) and the returns clause dialog name their language panel; the CMS page editor and the blog editors, whose language also switches settings fields, keep a strip with no panel.

- 3f66b6f: `@endora-commerce/admin-kit/ui` publishes `Tabs`, `TabPanel` and `RecordTabs` (issue #1445), with the helpers `tabId`, `tabPanelId` and `nextTabValue`.

  `Tabs` is the kit's in-page tab strip: the WAI-ARIA tabs pattern with automatic activation — one tab in the tab order, ←/→ select and wrap, Home/End jump to the ends, disabled tabs are skipped — drawn with `.b2b-tabs` / `.b2b-tab` like `RouteTabs`. It is controlled through `value` and `onValueChange(next)`; every tab's `aria-controls` names the strip's one `TabPanel`, which is labelled by the selected tab. `RecordTabs` frames a record's sections in one card, strip on top and panel as its body; an item's `count` is drawn as a badge and spoken as "{label}, items: {count}" (the new `core` key `common.tabs.counted`, EN and PL), or as the item's own `countLabel`.

  ```tsx
  <Tabs items={items} value={tab} onValueChange={setTab} idBase="dictionary" aria-label={t('tabs.label')} />
  <TabPanel idBase="dictionary" value={tab}>{panel}</TabPanel>
  ```

  Tabs inside tabs are not allowed: a second level inside a panel becomes `Section`s, and in development a `Tabs` rendered inside a `TabPanel` logs a warning. `.b2b-tab` now draws a visible focus ring and a disabled state. The product editor's tabs are `RecordTabs`; their ids, keys and behaviour are unchanged.

- 84ed7b6: Empty lists now tell "nothing here yet" apart from "your filters match nothing" (issue #1448). The products, inventory, warehouses, back-in-stock and pricing-override lists used to show one sentence for both. Now a list that its filters emptied offers _Clear filters_, and a list with no records offers its create action, if the operator may use it. The sales channels, credentials, online customers, invoice ledger deliveries, dictionary audit and command hooks screens show the kit's empty state instead of a plain grey sentence.

  - **`EmptyState`'s documentation** says where the block belongs. Use it for the page's or the tab's primary region. Keep a one-line sentence for pickers, inline sub-lists and side widgets.
  - **Header create buttons.** While a list is empty, its header no longer repeats the create button that the empty state carries: products, warehouses, inventory import, sales channels and credentials.
  - **Removed keys.** `catalog` drops `productsList.empty.prefix`, `.button`, `.suffix` and `.readOnly`. The empty catalog now uses `productsList.empty.noData.*`.
  - **Peer dependencies.** `mod-sales-channels`, `mod-credentials` and `mod-invoice-ledger` gain an optional peer dependency on `lucide-react` `^1`, which their admin screens now import.

- cec9beb: The products list (`/catalog/products`) no longer shows controls that do nothing (issue #1455). The header's **Import** and **Export** buttons, which had no action, are replaced by one **Import / export** link to the import–export centre. `import_export` contributes the link to a new admin zone, `product.list.actions`, which the products list mounts in its header, so the link is shown only while that module is on and the operator holds `catalog:read` or `catalog:write`. The **Category** and **Channel** chips are removed because clicking them did nothing. The **Stock** chip is removed too: the list has no stock data, so choosing it always showed an empty list. Use the Inventory list to filter by stock. The always-disabled **Edit price** button and the per-row "more" icon, which opened nothing, are removed.

  The filter row is now the kit's list toolbar. It has a labelled search box and a labelled **Type** select that lists every product type, which replaces the chip that moved to the next type on each click. The clear-selection icon has an accessible name, and load and selection errors are shown as alerts.

- 957112c: The product editor's Variants tab chooses a variant's attribute values from the product's variant axes (issue #1457). It offers one field per attribute of the product's attribute set marked as a variant axis, with the attribute's options, instead of a free-text `key=value, key=value` field that nothing checked. Every axis needs a value, two variants of a product cannot have the same values, and values are stored in the attribute's own type. The table shows one column per axis with the option labels in the admin language. A variant's axis values can now be edited. The create row no longer asks for stock, which the Inventory tab holds per warehouse, and the remove button is an icon button named for the variant's SKU. When the set has no variant axis the tab says so and links to the attribute sets. The API is unchanged.
- 7be07f6: Shorter copy on the catalog screens (issues #1458 and #1459, UX audit CAT-13 and CAT-14), in English and Polish.

  - **Product editor:** the sentences under Gallery, Attachments, Attributes, Categories and SEO that repeated the _Applies immediately_, _Unsaved_ and _Global only_ badges are gone, and so are the notes under _Minimum order quantity_ and the packaging units' minimum. Field notes are one clause; the longer explanation of _Status_, _Publication window_ and _Returnable_ moved behind an ⓘ beside the label. The confirmations for duplicate, archive and restore, the unsaved-changes question and the inventory and order-rules notes are shorter. The SKU field is labelled _SKU_; the create form says once, under it, that it cannot be changed later. The base-price panel explains what a base price is only while the product has none.
  - **Products list:** shorter bulk-edit hints and archive / restore confirmations.
  - **Attributes, price lists, warehouses, custom fields, product feeds, import/export, assets:** shorter help texts and notices; the product feed FTP passive mode, the only supported one, is shown as text instead of a disabled one-option select.
  - **Settings and SEO:** the descriptions of _Completeness check when switching a product on_ and of the LLM search toggle are one or two short sentences, the same English text in the manifest (what the API serves) and in the admin bundle, and so are the two notices above the robots.txt preview.

- 89dc3b1: Screen readers now read the admin's visible labels, in the admin's language, instead of developer ids (issue #1475). Before, some controls had an `aria-label` that replaced their visible label, such as `customerNote`, `select-all` or `deliveryAddress-street`.

  - **New order** and **new quote request**: the customer, sales channel, payment and delivery method pickers, the customer note and the new-address fields are now named by their labels through `FormField`. Each address side is a group named "Delivery address" or "Billing address", and its saved-address picker carries the same name.
  - **Order detail**: the comment box has a visible label, "Add a comment".
  - **Orders** and **Returns** lists: the selection checkboxes read "Select all orders on this page" and "Select order ORD-…", with the returns equivalents.
  - **Order statuses**: the edit and delete icon buttons read "Edit status …" and "Delete status …". The actions column has a hidden heading, and the delete confirmation is named by its title.

  A new lint rule (`no-restricted-syntax` in the root `eslint.config.js`, admin sources only) rejects an `aria-label` or `ariaLabel` written as a camelCase or hyphenated id. The two sites left in the catalog attribute manager are tracked in #1590.

  Tests that found these controls by their developer ids now find them by their accessible name, or by `id` where two controls share a name.

- 87fb9c3: On the Settings screen a boolean setting is a switch instead of a `true` / `false` list, and an enum setting's options read as labels in English and Polish instead of machine codes (issue #1479). The switch changes the draft like every other field; the page's one Save still writes it. The default and global values under a field read as "On" / "Off" and as option labels too.

  A module labels its enum setting's options in its own bundle, under `settingLabels.<setting code>.options.<option value>`; an option without a label is shown as its value. Every enum setting shipped in the platform now has those labels, except `seo.default_robots`, whose directive pairs are the vocabulary.

- 998ac87: Banners that appear as the result of an action keep being announced now that the kit's `Alert` no longer interrupts for every variant (issue #1484). A refused or partly rejected action (activating a price book, a stale price-book save, a taxonomy revision, quick-order lines, quote-request lines unavailable on the channel) is announced at once, and so is the shell's notice to an administrator without a role. An import, undo, PDF or save result, a template-preview verdict, a brand contrast warning, a changed refund method, the organization-attribution scope notice and the information notices after an action are announced politely. Static banners present when a page loads, such as the modules screen's degraded-mode warning or a quote request's lapsed validity, are shown but no longer announced as an interruption.
- e22b612: The product editor's tabs are sections of the editor card, not cards inside it (issue #1488, UX audit CAT-06).

  `@endora-commerce/admin-kit/field-protection`: `FieldProtectionSummary` is now an `EditorSection` and no longer draws its own bordered box. It takes `chrome` (`'section'` by default, or `'card'`) and `titleAs`, like `CustomFieldValuesPanel`. The heading names the source, so two integrations on one record render as two labelled sections. **Breaking visual change for integration modules (0.x, so released as a minor):** a summary mounted on its own, outside a card, must pass `chrome="card"` to keep a frame: `<FieldProtectionSummary source={…} chrome="card" />`.

  `@endora-commerce/admin-kit` theme: the `.b2b-hr` class is removed. The product editor's Details tab was the last thing that rendered it; a rule between sections is now drawn by `EditorSection` itself. A module that still uses it can write a `<Separator />` from `./ui` instead.

  `@endora-commerce/mod-catalog`: on Variants, Related products, Grouped items, Bundle slots, Inventory (stock management, low-stock threshold, fulfilment strategy, stock by warehouse, order rules, packaging units), Details, Media and Attachments, each group is an `EditorSection` with an `h2` heading and a rule between sections. The Pricing and Channels tabs no longer put a heading of their own, repeating the tab's name, above their contributors' sections. Bundle slots, gallery images and attachments are listed as rows divided by a rule instead of one bordered box per item. The Inventory summary (cumulative on hand, active warehouses) is now a stat line under the _Stock by warehouse_ heading, and the Inventory tab no longer has the extra "Stock" heading above its sections. The catalog's `SectionHeading` is gone. Its badge logic remains in the editor as `SectionBadge`.

  `@endora-commerce/mod-sales-channels`: the product editor's Channels panel (`EntityChannelMembership`, the `product.editor.channels` contribution) is an `EditorSection` instead of a `Card`. Its heading carries "Applies immediately", and its channels are rows divided by a rule.

- 602e92e: The product editor's one Save is its only filled button (issue #1489, UX audit CAT-07).

  - Every "Add …" in a tab section — Add variant, Add to gallery, Add attachment, Add link, Add child, Add slot, Add option and the packaging units' Add — is an `outline` button with a `Plus` icon; the copy loses its leading "+ ".
  - Every row removal — a variant, an image, an attachment, a related product, a group child, a bundle slot or option, a packaging unit — is a `ghost` icon button in the destructive tone, named after its row, instead of a filled red button. Removing a packaging unit now asks first, in the same dialog as the editor's other structural removals. An edited variant's in-row Save is `outline`.
  - Catalog keys added: `productEditor.links.action.removeFor`, `productEditor.grouped.action.removeFor`, `productEditor.bundle.action.deleteSlotFor`, `productEditor.bundle.action.removeOptionFor`, `packagingUnits.action.removeFor`, `packagingUnits.removeConfirm`. Removed: `productEditor.links.action.remove`, `productEditor.grouped.action.remove`, `productEditor.bundle.action.deleteSlot`, `productEditor.bundle.action.removeOption`, `packagingUnits.action.remove`.

- 31b5403: The product editor has one heading outline: the page `h1`, each tab's sections as `h2`, their sub-sections as `h3`, with no level skipped (issue #1490, UX audit CAT-11).

  `@endora-commerce/mod-catalog`: the Scope map tab no longer opens with a "Scope map" `h3` that repeated the tab's name. The map is an `h2` section, _Values by channel and language_, with the help line as its description, and _No longer applies_ (an `h4` before) is the `h2` section after it. A reset still returns focus to the map's heading. A content attribute's card on the Attributes tab captions its label like the fields beside it instead of using an `h3` with no `h2` above it. A bundle slot's heading is an `EditorSection` at `h3`, styled like every other sub-section.

  `@endora-commerce/mod-seo`: the SEO tab no longer opens with an "SEO meta tags" heading. Its fields are two `h2` sections, _Search results_ (title, meta description) and _Social sharing_ (the Open Graph fields). The `productSeo.title` message is removed.

  `@endora-commerce/mod-price-lists`: the Pricing tab's _Base prices_ and _Price books pricing this product_ are `EditorSection`s divided by a rule, like the other tabs' sections, instead of headings with extra space above the second one.

- 44c09b1: Four more tab strips are the admin kit's `Tabs` (issue #1491): the products list's status tabs (All / Active / Inactive / Archived), the price book's Settings / Prices, the product feed's Overview / Runs / Delivery / Settings and the taxonomy-updates screen's provider tabs. Each is a named tab list with one tab stop, ←/→ and Home/End, and the content below it in the one panel the selected tab labels; they all look like the design system's strip. The products list's status still opens from `?status=`, the price book's tab still lives in `?tab=`, and both price-book sections stay mounted, so unsaved prices survive a look at the settings. A count of zero on a products-list tab is no longer drawn, and a count is read out with what it counts ("Active, items: 12").

  On a feed's schedule, _Custom…_'s two input methods (choose a schedule / write a cron expression) are a radio group rather than a second tab strip inside the Settings tab.

- 48169e4: The catalog's bulk edit dialog and the Bulk actions screens now use one visual system: the admin kit's `ui/*` primitives and Tailwind utilities instead of the legacy `b2b-*` classes and inline styles (issue #1492, UX audit CAT-17).

  - Bulk actions list: the screen is now the kit's list page (issues #1439 and #1448). The status filter is a labelled select, not a row of buttons. The list has a pager, because it used to show only the first 100 operations. The operation name is a link, so the keyboard can reach it; before, the row opened only on a mouse click. An empty list says where operations come from and links to the products. A status filter that matches nothing offers _Clear filters_.
  - Bulk operation page: _Undo_ is a kit button. The per-element filter is a labelled select. When there are no results, or when the filter matches nothing, the list shows the kit's empty state, the second with _Clear filters_. The table no longer has a second border inside its card.
  - Bulk edit dialog: _Add_ / _Replace_ is a radio group, and each sales channel is a labelled checkbox. Before, both were buttons that showed which one was chosen only by colour. Visibility options are shown in words, not as stored codes. A mass-editable attribute's checkbox and text box are named after the attribute. Errors appear in the kit's alert. In the result tiles, the colour is now a border beside the label rather than the colour of the number.

- bdd9e47: The product editor and the new-product form now use one visual system: the admin kit's `ui/*` primitives and Tailwind utilities instead of the legacy `b2b-*` classes and inline styles (issues #1492 and #1502, UX audit CAT-17 and SHELL-18). The whole catalog admin is now held to that rule.

  - New product: the form is a kit card. Each field uses the kit's form field. If the SKU or the name is missing, the error now appears under that field and the cursor moves to it. Before, the error appeared only in a banner above the form. The name error now says _Enter a name._ The categories tree is labelled as a group.
  - Product editor: _Save_ and each field's _More_ menu are kit buttons. In the scope map drawer the table uses the kit's rows and cells, and it still scrolls with the keyboard. The order-rules note, the Attributes tab's empty line and the content card's attribute key use the kit's muted text.

- f3b2ec8: The products list, the product editor's Inventory tab and packaging units, the inventory list, the sales-channel warehouses panel and the pricing settings page draw one visual system: the admin kit's `ui/*` primitives and Tailwind utilities, instead of kit components next to the legacy `b2b-*` classes and inline styles (issue #1492, UX audit CAT-17).

  `@endora-commerce/admin-kit` theme. **Breaking for a module that renders these classes (0.x, so released as a minor).** Nothing in the platform renders them any more, so they are removed from `theme.css`:

  - `.b2b-bulkbar` (and its `.count`, `.actions` and button rules): the products list's bulk-action bar was its only renderer. Draw the bar with `Button` from `./ui` inside a Tailwind row, for example `<div className="flex items-center gap-3 rounded-md border bg-muted px-3 py-2"><Button size="sm">…</Button></div>`.
  - `.b2b-table`: a table class one screen used. Use `Table`, `TableHeader`, `TableBody`, `TableRow`, `TableHead` and `TableCell` from `./ui`.
  - The `.b2b-tbl` row and cell modifiers `tr.is-selected`, `tr.is-clickable` and `.col-cb`. `.b2b-tbl` itself stays. With the kit `Table`, mark a selected row with `<TableRow data-state="selected">`, make a clickable row `className="cursor-pointer"`, and size a checkbox column with `className="w-8"`.

  `@endora-commerce/mod-catalog`: the products list is a kit `Card` with kit buttons, checkboxes and table. The page and row checkboxes now have accessible names, and the bulk-action bar is a light row with one filled primary, where it used to be a dark inverted bar. The row thumbnail placeholder is one neutral tile instead of a colour derived from the product id. On the Inventory tab, the two low-stock threshold modes form one radio group named after their section, and the inputs and the per-warehouse table come from the kit. Packaging units use kit inputs, which were unstyled before because the class they used was never defined, and icon buttons to reorder.

  `@endora-commerce/mod-inventory`: the inventory list's KPI tiles and per-warehouse totals are kit cards, each KPI marked up as a term and its value. The sales-channel warehouses panel uses the kit table, select and buttons. Its _Add_ is an outline button now, because it applies at once and the channel editor's Save is the page's one primary.

  `@endora-commerce/mod-price-lists`: the pricing settings page switches scope through kit tabs instead of three hand-coloured buttons. Its saved and failed results are kit `Alert`s: a saved change is announced politely, a failure as an alert. The override search has an accessible name, and in the _Add override_ drawer each candidate is a keyboard-reachable button.

- b276d8c: The catalog's admin screens show an action's result beside the control that caused it, not as a success banner (issue #1499, UX audit SALES-17 and CAT-09; owner decision DEC-12 a). Each result is an `InlineStatus`, a polite status region that is mounted before it has any text, so screen readers announce it. Errors are still a banner, and an error clears the result.

  - Product editor: "Saved N changes" appears beside Save, and "Archived" / "Restored" beside the Product menu. The banner between the header and the tabs, which pushed the form down after every save, is gone.
  - Product and category content screens: "Saved" appears beside Save; the next edit in the canvas clears it.
  - Categories: a create, save, activation, deactivation or delete is reported beside "New root category" in the page header, because the form or row that did it is closed or gone by then.
  - Attributes: a created or updated attribute is reported in the attribute form's header, and saved list flags above the table.
  - Attachment types: a created type is reported beside Add, and a deleted one in the list's header.
  - Bulk operation detail: the undo result appears in the summary header where Undo was, as a warning when some products could not be reverted. An operation undone earlier is a plain note there.

- 79e4b6a: The category tree is a master-detail screen (issue #1507, UX audit 2026-11-17, CAT-05). The editor and the new-category form open in a panel beside the tree instead of inside a table cell. A row keeps three controls: the category name, which opens the editor; a "+" for a new subcategory; and one actions menu with Edit, Content, Activate / Deactivate and, last, Delete, which still asks for confirmation. The main image shows as a 32 px thumbnail in the row and is changed in the editor panel, where it applies at once. In the new-category form the slug follows the name until the operator types one. Opening another category, a new form, or closing the panel over unsaved changes asks through the shared unsaved-changes dialog (issue #1606).

  Translation keys removed from both `en` and `pl`: catalog `categories.action.newChild`, `categories.create.under`, `categories.guard.save`, `categories.guard.discard`, `categories.guard.stay` (the dialog's buttons now use `core` `form.unsavedChanges.*`). New keys: `categories.action.newChildOf`, `categories.action.menu`, `categories.column.actions`, `categories.panel.editTitle`, `categories.panel.createChildTitle`, `categories.panel.close`, `categories.field.slugHint`, `categories.field.slugEditHint`, `categories.mainImage.title`, `categories.mainImage.unavailable`. A deployment that overrides a removed key can drop the override.

- 2f0b69f: Categories are named in every language the active sales channels offer, instead of a fixed English and Polish pair (issue #1507). The category content and product content screens offer the same languages. A stored name or document in a language no channel offers stays visible, read-only and flagged, and a save keeps it unchanged. The kit publishes `useChannelLanguages`, `loadChannelLanguages`, `offerContentLanguages` and `contentLanguageName`; the hook moved from the newsletter module's admin.
- 87b9b60: The product editor states the scope once (issue #1508, UX audit CAT-08). `ScopedField` no longer shows an "Inherited", "Not translated" or "No value" badge on an inheriting field while its "Use value from <parent>" checkbox is shown, and its source line appears only when it adds a fact the field does not already show: no value at any scope above, a value inherited from further up than the checkbox's parent, an untick with nothing staged yet, what a staged tick will use, or what an own empty value means. "Set at this scope" no longer repeats the "Overridden" badge. Without write access, where there is no checkbox, the badge and the line stay as before. The product editor's scope bar drops its "Editing: <scope>" column — the channel and language selects and the banner already name the scope — and moves the Scope map link beside the language select; the `productEditor.scope.editing` string is removed.
- d160516: The product editor no longer stacks notices between its header and its tabs (issue #1509, UX audit CAT-09).

  - An archived product says so in the header: the Archived pill beside the title and a Restore button beside the Product menu. The warning banner above the tabs is gone; its sentence ("This product is archived. Only Restore brings it back.") is now Restore's description for screen readers. After a restore, focus moves to the Product menu, beside which "Product restored." appears.
  - Related products, Grouped children and Bundle slots report an add or a remove in the panel header, in a polite status region that screen readers announce, instead of a notice above the panel's content. A refused action is still an error banner, and it clears the last result.
  - "Link added" names the link kind in the admin's language ("Up-sell", "Cross-sell") instead of its internal code.

- 50d451b: The product editor has fewer tabs (issue #1510, UX audit CAT-10). Media and Attachments are one **Media & files** tab with the gallery and the attachments as its two sections, and the Scope map is no longer a tab: it opens as a side drawer from the Scope map link in the scope bar and from the completeness line, and its address is `?scopeMap=1`. Old addresses keep working — `?tab=scopes` opens the drawer and `?tab=attachments` the Media & files tab, each rewritten to the current address; the bulk-edit result links to `?scopeMap=1`. A simple product now has eight tabs at most. `ModalDialog` gains `placement="end"` (exported type `ModalDialogPlacement`), a full-height panel docked to the inline end of the viewport, with the same modal behaviour.

  The Pricing tab's base-price panel (issue #1529, CAT-19) says "No base price in …" and "Not orderable below …" in the warning token with an icon instead of a hard-coded amber, so it reads in every theme, and it drops its own **Discard changes** button: the editor's one Save and its Save / Discard / Stay question are the one way to keep or drop the changes. The `basePrices.discard` string is removed.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- 98c0411: The Admin UI sidebar's _System_ section, which had 18 entries, is now two sections (issue #1519, UX audit SHELL-11, owner decision DEC-02):

  - **Access**: Users, Roles, API keys, Credentials, Audit log.
  - **Platform**: Modules, Settings, Custom fields, Import/export, Bulk operations, Webhooks, Global search, PWA, Command hooks, API description.

  Host rows are now sorted by weight together with the contributed rows. Before, they always came first, so the API description sat above Settings.

  An administrator's own two-step verification is no longer in the sidebar. It is the **Security** tab of **My profile** (`/profile/security`), opened from the avatar or from the palette's _Account security_ action, which now targets that tab. `/security` redirects there, so old bookmarks still work. With `mfa` off, the profile has no tab strip and `/profile/security` opens the profile.

  **For module authors.** `AdminNavSectionNameSchema` gains `'access'` and `'platform'`, and `AdminZoneNameSchema` gains `'profile.security'`, the body of the Profile's Security tab, with empty props. `'system'` is deprecated but still accepted: the shell puts such an entry under _Platform_, so a module that ships separately keeps its row. It will be removed in a major release.

  **Upgrade notes.**

  - An administrator who had collapsed _System_ sees both _Access_ and _Platform_ collapsed. The preference is rewritten the next time they toggle a group.
  - A pin of `/security` in the sidebar's Pinned section no longer shows, because that destination is no longer a sidebar entry. The stored pin is kept but not displayed.

- 011a04b: The attributes screen opens on the list (issues #1527 and #1590). The list has a search over key and labels, a type filter, and _New attribute_ in the header. Create and edit open one dialog whose Save is the only save on the screen: the eight checkbox columns and the separate "unsaved flag changes" bar are gone. An attribute's capabilities are edited in the dialog and listed as badges in the row. Labels follow the admin language, value types are named in words, Edit and Delete sit in the row menu, and a deleted row hands focus to its neighbour. Option label inputs and Remove buttons are named "Label for option {value}" and "Remove option {value}" in English and Polish, not by developer ids.
- 306a659: The back link above an admin page title now names the screen it leads to, in the words that screen uses for its own title — _Organizations_, _Price books_, _CMS pages_ — instead of _Back to organizations_, _All warehouses_, _Back to list_ or a bare _Back_ (follow-up of issue #1549). A generic _Back_ remains only where a screen was opened from somewhere else and leads back there. The rule is described under `PageHeader` in the admin-kit README.

  The back-only translation keys these screens no longer read are removed: `categoryEditor.backToTree` and `postEditor.backToList` (blog), `bulkOperations.detail.back` and `categoryContent.action.back` (catalog), `common.back` (cms, megamenu), `detail.backToList` (comparisons), `entry.back` (forms), `priceBooks.common.backToList` (price lists), `detail.back` (returns), and `inventory.import.back`, `warehouses.editor.backToList`, `organizations.detail.back` and `rfqCreate.back` (core bundle). A deployment that overrides one of them overrides the destination screen's title key instead. `taxIdScope.back` (organizations) and `productContent.action.back` (catalog, now the fallback while the product name loads) keep their keys with new text; `runs.detail.feedFallback` (product feeds) is new.

- 7ea72af: The way back from a detail, create or settings screen is now always the page header's back link above the title (issue #1549). Organization, New organization, Tax ID scope, Change tax ID, Convert to company, Order statuses, Return, Form entry, Category content, Product content and Comparison drew it as an outline Back button among the header actions, an arrow link above the header, or a button at the bottom of the page. Order statuses now goes back to "Orders" rather than a bare "Back". A form entry that is missing or cannot be loaded shows a "Form entry" heading with the same back link. The admin-kit README names `PageHeader` `back` as the one pattern.
- b98739c: The product editor and the Email branding page ask about unsaved changes through the admin kit's one unsaved-changes guard (issue #1606), so the dialog, its focus (Stay here first) and its buttons — **Save and continue**, **Discard changes**, **Stay here** — are the same as on every other admin editor. Each screen keeps its own question: the product editor's "Save your changes at <scope>?" with the number of unsaved changes, and Email branding's "Unsaved branding changes", with the scope-switch message when the scope is switched. A link elsewhere in the admin (the sidebar, for instance) is now asked about in that dialog rather than in the browser's two-button confirmation; on the product editor, **Stay here** after the browser's Back between scopes still puts the scope back in the address.

  Translation keys removed from both `en` and `pl` (the buttons now use `core` `form.unsavedChanges.*`): catalog `productEditor.guard.save`, `productEditor.guard.discard`, `productEditor.guard.stay`; transactional_emails `branding.switchScope.save`, `branding.switchScope.discard`, `branding.switchScope.stay`. A deployment that overrides a removed key can drop the override. On Email branding the buttons now read _Save and continue_ / _Discard changes_ / _Stay here_ instead of _Save and switch_ / _Discard and switch_ / _Stay_.

- 94e68f9: The product editor no longer sends redundant writes of the operator's scope preference (issue #1610). It sent a `PUT …/editor-preference` 500 ms after every load, including the first load at the scope that preference already held and a reload after Save. Now it writes only when the opened scope differs from the one it knows is stored. A scope read that finished after the editor had closed also started that write. Now it starts no write. A scope switch is still remembered, and so is a scope named in the URL.
- 95e5082: The admin products list now uses the kit `ListPage` (issue #1749), the last catalog list to move. The status tabs sit under the header, the toolbar is a plain row with the matching-product count at its end, and the bulk bar, the table and the pager share one results card. The first load shows the kit skeleton; a page turn, a filter change or a refresh after a bulk action keeps the rows on screen, so the focused control keeps its focus. A load failure shows the kit error with **Retry**. Each product's name is now a link to its editor, so the keyboard can open a product; the row is no longer a click target of its own. Saved views, bulk edit, _select all matching_, every filter (stock included, and its absence while inventory is off) and the empty states work as before.

  - `@endora-commerce/admin-kit`: `ResponsiveTable` takes `isRowSelected`, which marks selected rows and cards with `data-state="selected"` (drawn in the selected tint).
  - `@endora-commerce/mod-catalog`: new `en` / `pl` key `productsList.count`; the unused `productsList.loading` is removed.

- 2d0537e: The admin products list (`GET /api/v1/admin/catalog/products`, with and without a search), the batch-by-id read and the bulk-operations history now order by `id` after the creation time, so rows created in the same instant no longer repeat or go missing across pages (#1760).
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

- 79d15cf: The Admin UI has one, light theme (issue #1810). `@endora-commerce/admin-kit/theme.css` no longer declares the `.dark { --background: … }` token block: nothing applied it, and applied by hand it was incomplete, with a light page under dark cards and unreadable outline buttons. An instance that set `.dark` on an element by itself now gets the light tokens; to restyle the admin, redeclare the `:root` tokens instead.

  The `dark:` utilities are gone too: `Badge`'s `success` and `warning` variants, the `ScopedField` "unsaved" badge, the shell's not-found notice, and the amber and emerald notices and icons in the admin screens of admin users, catalog bulk operations, the page-builder translate action and header actions, CRM propagation outcomes, custom-field carry drift, document-template item tables, tax-ID scope, product feeds and settings. Without a `dark` variant definition, Tailwind 4 compiles `dark:` to `@media (prefers-color-scheme: dark)`, so on an operating system set to dark these elements turned dark on a light page. They now render the same on every system.

- 14ea619: The **Attachment types** and **Attribute sets** admin screens use the standard list page (UX audit, issues #1439, #1441 and #1448):

  - _New attachment type_ and _New attribute set_ sit in the page header and open a dialog. The create form drawn under or above the list is gone.
  - Row actions are in the row's "…" menu. _Delete_ is no longer a filled red button in every row and still asks for confirmation; when a set or a type cannot be deleted, choosing _Delete_ says why instead of being a disabled item whose reason only a tooltip held. A set's attributes are managed in a dialog, opened from the menu, instead of an expanded table row.
  - An empty list shows an empty state with its one action, a load failure offers _Retry_, and results are shown beside the _New …_ button instead of in a banner.
  - Without the catalogue write permission neither screen offers _New_ or _Delete_; the attribute-set menu offers _View attributes_.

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
- Updated dependencies [7be07f6]
- Updated dependencies [2614e4f]
- Updated dependencies [90320fd]
- Updated dependencies [bb21b86]
- Updated dependencies [79a17a3]
- Updated dependencies [998ac87]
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
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
- Updated dependencies [f915a24]
- Updated dependencies [c56895b]
- Updated dependencies [8688a1f]
- Updated dependencies [95e5082]
- Updated dependencies [31c0430]
- Updated dependencies [0686447]
- Updated dependencies [691414b]
- Updated dependencies [8a06dc5]
- Updated dependencies [e118ee4]
- Updated dependencies [fa6959b]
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
- Updated dependencies [72637e0]
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/mod-custom-fields@0.112.0

## 0.111.0

### Minor Changes

- d16b343: The two refusals that feature 172 added for Page Builder content attributes have error codes of
  their own instead of `VALIDATION_FAILED`, and a sentence in English and Polish that names the
  values in `details` (issue #1218, part of #86). **A caller that matches on `VALIDATION_FAILED` for
  these refusals, or reads `details` as a list of `{ path, issue }` on the update, now sees the
  specific code and an object.** No status changes: both stay as they were (`409` and `400`).

  | Route                                                                                                             | Was                                                                                              | Is                                                      | `details`                                             |
  | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | ----------------------------------------------------- |
  | `PATCH /api/v1/admin/catalog/attributes/:idOrKey` (type changed to or from `page_builder`)                        | `409 VALIDATION_FAILED`, `The value type of a Page Builder content attribute cannot be changed.` | `409 ATTRIBUTE_VALUE_TYPE_LOCKED`, token `page_builder` | `attributeKey`                                        |
  | `PATCH /api/v1/admin/catalog/attributes/:idOrKey` (a stored content attribute switches on a setting it holds off) | `400 VALIDATION_FAILED`, `details: [{ path, issue }]` per setting                                | `400 CONTENT_ATTRIBUTE_CAPABILITY_LOCKED`               | `attributeKey`, `capabilities` (the settings, joined) |

  On create, where the request itself names the `page_builder` type, a locked setting stays
  `400 VALIDATION_FAILED` with one detail per setting. The other sites features 172 and 174 added
  were reviewed and keep their answers: the content size ceiling, an unknown attribute set or
  category, a malformed scope, URL key or import call stay `VALIDATION_FAILED`, and the scoped
  editor's refusals already have codes. `CONTENT_ATTRIBUTE_CAPABILITY_LOCKED` is a new member of
  `ERROR_CODES` in `@endora-commerce/contracts`, declared by the `catalog` manifest, which also
  declares the token `page_builder` on `ATTRIBUTE_VALUE_TYPE_LOCKED`; the module's documentation
  lists both. No setting, permission or migration changes.

- f39d37f: Product attributes carry an admin access (`specs/175-buyer-input-custom-fields/`, FR-036). `POST` and `PATCH /api/v1/admin/catalog/attributes` accept an optional `adminAccess` (`edit`, `read` or `hidden`), passed to the backing custom-field definition through the apply seam, and every attribute response answers it (`edit` by default). A required attribute that is not `edit` is refused with `400 VALIDATION_FAILED`. The attributes screen offers the selector on create and edit, with the sentence that it only changes the admin panel, and keeps read-only and hidden unavailable while the attribute is required.
- f39d37f: The admin category create accepts custom-field values (`specs/175-buyer-input-custom-fields/`).

  - `POST /api/v1/admin/catalog/categories` validates `customFieldValues` with the administrator's rules inside the `category.create` Command and stores them on the new category; a refusal answers the existing `422 CUSTOM_FIELD_VALUE_INVALID` (`details` entries `{ path, issue }`) and creates nothing, and the audit after-state carries the stored values. The create now enforces `required` category definitions, **also when the request sends no values** — a deployment with a required category field must supply it on every category create through this route or `catalogCategoryWritePort.create`.
  - The category tree's create and edit forms embed the custom-field panel (shown with `custom_fields:read`): the create sends its bag in the `POST`, the edit in the same `PATCH /api/v1/admin/catalog/categories/:id` as the rest of the form, and a refusal is shown at the field it names (read through `@endora-commerce/admin-kit`'s `customFieldErrorsOf`).
  - The manifest exports `customFieldWrites`: the category create and update, and the `product` create and update exemption (a product's values are catalog attribute values, written by the attribute surfaces).

- 98cbe0f: The product editor's Inventory tab now saves its product-row settings with the editor's one Save (issue #407, owner ruling OQ-7 = B): stock management, backorders, the low-stock threshold and its mode, and the fulfilment strategy.

  - These settings are staged as Global changes and counted by the editor's Save.
  - They are written in its `PUT …/scoped-values` call, in `changes.product`, instead of through `PATCH …/products/:id`. The tab now reads them from the editor's scoped read.
  - The tab's _Save threshold_ and fulfilment _Save_ buttons are removed.
  - Changing the threshold mode no longer saves on its own.
  - Per-warehouse stock levels and thresholds still save immediately, under an "Applies immediately" badge on the _Stock by warehouse_ table. The tab's _Stock_ heading no longer carries the badge.
  - `ProductInventoryTab` takes an optional `editable` prop.
  - The unused `inventoryTab.*.saved` and `inventoryTab.lowStock.success` strings are removed.

- e435bad: The product editor's one Save now covers the panels contributed to its zones (issue #407, `specs/180-one-save-zone-editors/`).

  **mod-catalog:**
  - The editor runs a save session keyed on the scope it opened, and passes the session to every product-editor zone except SEO.
  - Save counts the product's staged changes plus every panel's.
  - Save writes the product's own changes first and the panels after, each through its own module.
  - If a panel's write fails after the product saved, the editor reports what was saved and what was not, and the next Save writes only what is left.
  - One guard covers every unsaved change on the page, including a scope switch. The browser's leave prompt covers panel changes too.
  - Save is shown to an operator who may write the product or any panel.
  - The Pricing tab heading no longer says "Applies immediately".
  - The editor context carries `saveSession`.

  **mod-price-lists:**
  - The product's base-price panel saves with the product editor's Save. It no longer has a _Save prices_ button or a leave prompt of its own.
  - `PUT /api/v1/admin/price-books/base-prices/:productId?dryRun=true` runs every rule of the write and writes nothing (no Command, no audit entry). The editor's Save calls it before anything is written.
  - The admin client gains `checkBasePrices(productId, body)`.
  - The `basePrices.save`, `basePrices.saving` and `basePrices.status.*` strings are removed; `basePrices.partLabel` is added.

- 036865c: The category editor's Save now covers the panels contributed to `category.editor.after` (issue #407, `specs/180-one-save-zone-editors/` WP-6).

  **mod-catalog:**
  - The category editor runs a save session, one per open category, and passes it to `category.editor.after`.
  - The zone is mounted above the Save / Cancel row instead of below it.
  - Save reads "Save" or "Save n changes", counting the category's own field changes plus every panel's. It does nothing while there is nothing to save.
  - Save writes the category first, then the panels. If the category write is refused (a slug that is taken, an invalid custom field), no panel is written. If a panel fails after the category saved, the editor stays open and reports what was saved and what was not; the next Save writes only what is left.
  - Opening another category with unsaved changes asks _Save and continue / Discard changes / Stay here_. Cancel discards every change without asking, as before. Leaving the page or closing the browser tab with unsaved changes asks too.
  - A refresh of the tree after a write no longer unmounts the open editor.
  - New strings in English and Polish: `categories.save.hostPartLabel` and `categories.guard.*`.

  **mod-price-lists:**
  - `DisplayModeOverrideRow` takes an optional `saveSession`. With one, changing the select stages the mode as the part "Price display mode" (`displayModeRow.partLabel`, English and Polish) and the host's Save writes it through the same `PUT /api/v1/admin/pricing/display-mode-overrides/:scope/:targetId`. There is no write on change and no "saved" suffix. Without `saveSession` the row saves on change as before.
  - The category editor contribution passes the editor's session, so the category's display mode saves with the category. The organization detail is unchanged for now.

- e30c1cb: Issue #409 — after a bulk write, the owning module now runs `VACUUM (ANALYZE)` of the tables it wrote in the background, so the admin's index-only reads (the product list's ordered walk and search count, a price book's lines and searches) have fresh statistics and a visibility map before autovacuum's first pass, which for a write below autovacuum's scale factor may never come.

  - **`@endora-commerce/mod-catalog`** adds the BullMQ queue `catalog.table-maintenance` and its consumer: a products import that wrote (`catalogBulkImportPort.importProducts`, not a dry run) asks for `products` and `product_variants`. `import_export` reaches it through that port and names no table.
  - **`@endora-commerce/mod-price-lists`** adds `price_lists.table-maintenance`: a price-book row batch (the editor's save and its CSV import), a base-price write (`priceBookWritePort`, the PIM price import) and a book duplicate ask for `price_list_matrix_entries` and `price_list_product_lines`.

  Each request is a job delayed by one minute and deduplicated by its table (BullMQ `deduplication` with `keepLastIfActive`), so a burst of writes costs one vacuum per table, and a write while one runs keeps exactly one follow-up. The consumers run one job at a time where the host consumes queues, stop with their module, and log a failure; the write itself never waits for or fails on the request. Without a worker nothing changes — autovacuum remains the fallback. No migration, no new dependency.

- 7a3673f: `catalog` refusals that the stored state makes have error codes of their own instead of
  `VALIDATION_FAILED`, and a sentence in English and Polish that names the values in `details`
  (issue #624, part of #86). **A caller that matches on `VALIDATION_FAILED`, or on a token in the
  message (`sku_in_use`, `option_in_use`, `missing_required_attribute_values`), now sees the specific
  code.** Two statuses move, marked below. Until now the operator read the English message or the
  machine token whatever their language, because the error envelope never replaces the message of
  `VALIDATION_FAILED`.

  | Route                                                                                                                   | Was                                                                                                         | Is                                                                                                              | `details`                                                                  |
  | ----------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
  | `POST /api/v1/admin/catalog/attributes`                                                                                 | `409 VALIDATION_FAILED`, `Attribute key "<key>" already exists.`                                            | `409 ATTRIBUTE_KEY_TAKEN`                                                                                       | `attributeKey`                                                             |
  | `PATCH /api/v1/admin/catalog/attributes/:idOrKey` (type change)                                                         | `409 VALIDATION_FAILED`, the custom-fields message                                                          | `409 ATTRIBUTE_VALUE_TYPE_LOCKED`                                                                               | `attributeKey`                                                             |
  | `PATCH /api/v1/admin/catalog/attributes/:idOrKey` (`displayAsSlider` on a stored non-numeric type)                      | `400 VALIDATION_FAILED`, `displayAsSlider is only valid for …`                                              | `400 ATTRIBUTE_SLIDER_NOT_SUPPORTED`                                                                            | `attributeKey`, `valueType`                                                |
  | `DELETE /api/v1/admin/catalog/attributes/:idOrKey`                                                                      | `409 VALIDATION_FAILED`, `Attribute is still referenced by N attribute set(s) …` / `… N product(s) …`       | `409 ATTRIBUTE_IN_USE`, token `attribute_sets` / `products`                                                     | `attributeKey`, `attributeSetCount` / `productCount`                       |
  | `POST /api/v1/admin/catalog/attributes/:attributeId/options`                                                            | `409 VALIDATION_FAILED` (duplicate value, second default), `400 VALIDATION_FAILED` (type takes no options)  | `409 ATTRIBUTE_OPTION_VALUE_TAKEN`, `409 ATTRIBUTE_DEFAULT_OPTION_TAKEN`, `400 ATTRIBUTE_OPTIONS_NOT_SUPPORTED` | `attributeKey`, `value` / `valueType`                                      |
  | `PATCH /api/v1/admin/catalog/attributes/:attributeId/options/:optionId` (`isDefault`)                                   | **`400`** `VALIDATION_FAILED`                                                                               | **`409`** `ATTRIBUTE_DEFAULT_OPTION_TAKEN`, as on create                                                        | `attributeKey`, `value`                                                    |
  | `DELETE /api/v1/admin/catalog/attributes/:attributeId/options/:optionId`                                                | `409 VALIDATION_FAILED`, `option_in_use: N product(s) …`                                                    | `409 ATTRIBUTE_OPTION_IN_USE`, token `products`                                                                 | `attributeKey`, `value`, `productCount`                                    |
  | `PATCH /api/v1/admin/catalog/products/:id` (`sku`)                                                                      | **`400`** `VALIDATION_FAILED`, `sku_in_use { conflictingProductId / conflictingVariantId, conflictingSku }` | **`409`** `SKU_ALREADY_EXISTS`, as on create; token `held_by_product` / `held_by_variant`                       | `sku`, `conflictingProductId` / `conflictingVariantId`                     |
  | `PATCH /api/v1/admin/catalog/products/:id` (attribute set or values)                                                    | `400 VALIDATION_FAILED`, `missing_required_attribute_values: <keys>`                                        | `400 ATTRIBUTE_VALUES_REQUIRED`                                                                                 | `attributeKeys` (joined)                                                   |
  | `POST`, `PATCH /api/v1/admin/catalog/products[/:id]`, `PATCH …/products/:id/scopes` (minimum on a type that takes none) | `422 VALIDATION_FAILED`                                                                                     | `422 MIN_ORDER_QUANTITY_NOT_SUPPORTED_FOR_TYPE`                                                                 | `field: 'minOrderQuantity'` (kept), `productType`; per channel `channelId` |
  | `POST /api/v1/admin/catalog/products/:productId/variants` (parent not configurable)                                     | `400 VALIDATION_FAILED`                                                                                     | `400 PRODUCT_TYPE_MISMATCH`, token `variants_need_configurable`                                                 | `productId`, `productType`                                                 |
  | `POST /api/v1/admin/catalog/products/:id/grouped-items` (the group itself)                                              | `400 VALIDATION_FAILED`                                                                                     | `400 SELF_LINK_NOT_ALLOWED`, token `grouped`                                                                    | `productId`                                                                |
  | `POST /api/v1/admin/catalog/products/:id/grouped-items` (child already in the group)                                    | `409 VALIDATION_FAILED`                                                                                     | `409 GROUPED_ITEM_ALREADY_EXISTS`                                                                               | `parentProductId`, `childProductId`, `childSku`                            |
  | `POST`, `PATCH /api/v1/admin/catalog/categories[/:id]` (slug a sibling holds)                                           | `409 VALIDATION_FAILED`                                                                                     | `409 CATEGORY_SLUG_TAKEN`                                                                                       | `slug`, `parentCategoryId`                                                 |
  | `DELETE /api/v1/admin/catalog/categories/:id` (subcategories left)                                                      | `409 VALIDATION_FAILED`                                                                                     | `409 CATEGORY_HAS_CHILDREN`                                                                                     | `categoryId`, `childCount`                                                 |
  | `PATCH /api/v1/admin/catalog/categories/:id` (beneath a descendant)                                                     | `409 VALIDATION_FAILED`                                                                                     | `409 CATEGORY_MOVE_CYCLE`                                                                                       | `categoryId`, `parentCategoryId`                                           |

  The product editor already reads `SKU_ALREADY_EXISTS` onto the SKU field, so a rename onto a taken
  SKU is now shown there too. Malformed requests stay `VALIDATION_FAILED`: an invalid key, option
  value or SKU, options or a slider on a type the same request names, a value out of range, an
  unknown attribute set or category, a reorder list that does not match. Fourteen codes are new
  members of `ERROR_CODES` in `@endora-commerce/contracts`, declared by the `catalog` manifest with
  the tokens above; the module's documentation lists them. No setting, permission or migration
  changes.

### Patch Changes

- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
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

- 5c148de: The product editor, the category editor, the sales-channel editor and the organization and customer detail screens now pass `saveSession: INERT_SAVE_SESSION` to their zones (issue #407). None of these editors runs a save session yet, so nothing changes for operators. The `core` catalogue adds the save-session notices and the "switched off" message in English and Polish (`saveSession.notice.moduleOff`, `saveSession.notice.crashed`, `saveSession.error.moduleOff`).
- 577e94c: The product editor, the customer and organization detail screens and the sales-channel editor's warehouse routing panel draw their "Applies immediately" badges with `@endora-commerce/admin-kit`'s `ImmediateBadge` instead of a local copy each (issue #407). The badge looks and reads the same. The module strings it replaces are removed in English and Polish: `productEditor.immediate.badge` (catalog), `detail.immediate.badge` (customers, organizations) and `warehouses.channel.immediateBadge` (inventory).
- 4d0a26d: Documentation only (issue #407). The shipped `docs/` pages, in English and Polish, now describe the one Save on every editor with zone panels. Each page says what Save covers, what is checked before anything is written, the order the parts are written in, what a partial save reports and that the next Save writes only the part that failed. It also says how the leave guard works and which sections carry the "Applies immediately" badge.

  - catalog: "Editing a product at a scope" covers the base prices and the Inventory tab's product settings under Save, plus the actions that apply immediately. A new "Editing a category" section on the module page covers the category editor's Save.
  - price_lists: the display-mode override saves with the organization and category editors. The base-price panel's **Discard changes** is described.
  - organizations, customers: a section on each screen's one Save and its immediate actions.
  - quick_order, quote_requests: their panels save with the host screen's Save.
  - sales_channels: the edit page's Save and its count. Deactivate and Re-activate keep unsaved edits, and warehouse routing applies immediately.

  No code, API or string changes.

- 2d95d4a: `CatalogQueryService.listProducts` now refuses a price sort or a price range (`minPrice` /
  `maxPrice`) with `400 PRICE_ORDERING_UNAVAILABLE` when the viewer's page-level display mode is
  `none`, before it reads anything (issue #420). The public route already refused it; the service
  now holds the rule itself, so a caller that skips the route cannot narrow a price range step by
  step to infer prices the page withholds. A caller that has already resolved the mode for the
  viewer may pass it as `CatalogQueryContext.pageDisplayMode`; otherwise the service resolves it.
- c24bd3c: Issue #501 — bulk operations and language tags in the catalog admin.

  - **Undo refusals have their own codes.** `POST /api/v1/admin/catalog/bulk-operations/:id/undo` used to refuse every case with `409 VERSION_CONFLICT`. It now answers `409 BULK_OPERATION_RUNNING` while the operation is pending or running, `409 BULK_OPERATION_ALREADY_REVERTED` once it has been undone, and `409 BULK_OPERATION_NOT_REVERSIBLE` when there is nothing it can restore. All three are added to `ERROR_CODES` in `@endora-commerce/contracts` (additive), declared by `catalog` and translated (en, pl). A client that matched `VERSION_CONFLICT` on this route should match the new codes. The admin still hides Undo until an operation completes.
  - **"Unchanged" on the bulk operation detail page.** A product already in the requested state stays `succeeded` with empty `changedFields`, so the API contract is unchanged. The detail page now shows it as _Unchanged_ / _Bez zmian_, using the same rule as the bulk edit dialog's summary. The succeeded count is untouched.
  - **Language tags in canonical case.** The scope map, the bulk status dialog's language list and the scope and URL-key messages show a language tag as stored (`de-DE`) instead of upper-cased (`DE-DE`). The scope map's language column headers opt out of the table header's upper-case style.

- 86a6a0c: Issue #501 — three admin defects from the spec 163 acceptance walk. In ⌘K, `archived` (and the Polish `archiwum`) now ranks _Archived products_ first: `open-products` no longer carries those words and keeps the verbs it runs (`archive`, `restore`; Polish `archiwizuj`, `przywróć`). On the product list, the Type and Visibility cells and the Type chip's value now use the product editor's translated labels (`productEditor.type.*`, `productEditor.visibility.*`), and the Updated cell uses the new bundle keys `productsList.updated.{justNow,minutesAgo,hoursAgo,yesterday,daysAgo}`, with dates older than a week formatted in the admin's language. These cells used to be English in every language. On the product editor's scope map, body cells and row headers now have vertical padding, so their content no longer touches the next row's border.
- e2669cd: Attribute-option admin replies are described by their contract (issue #599, section 6):

  - `@endora-commerce/contracts` publishes `attributeOptionListResponseSchema` / `AttributeOptionListResponse` for `GET /api/v1/admin/catalog/attributes/:attributeId/options`, `{ data: { items: AttributeOption[] } }`. The rows (`attributeOptionSchema`) were already described, but the list envelope was not.
  - `mod-catalog` builds every option reply as the contract's `AttributeOption` instead of `Record<string, unknown>`. The list handler returns `AttributeOptionListResponse`, and the create and patch handlers return `{ data: AttributeOption }`. Nothing on the wire changes.

- edf46c9: `catalog` now creates `categories.main_image_asset_id`, its `categories_main_image_fk` foreign
  key to `assets` and `categories_main_image_asset_id_index` itself, in the new
  `Migration20261114T000706CatalogCategoryMainImage` (issue #611). Until now only
  `assets_library`'s `Migration20260505T102206AssetsLibraryInit` created them, although the column
  belongs to `catalog`'s `Category` entity. That migration keeps its class name and no longer
  names `categories` in `up()` or `down()`. The new migration uses `if not exists` and a
  `pg_constraint` check, so a database that has already applied the old migration does not change.
  Its `down()` is empty: the `categories` rows outlive `catalog`, so a hard uninstall keeps their
  main images. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `assets_library` writing
  `categories`.
- 3ba42a1: The product editor's Save now sits in the sticky scope bar (issue #717). At 1024 px and wider it
  stays in view while an operator scrolls a long product, beside the channel and language it applies
  to, instead of scrolling away with the page head; below 1024 px it is still the fixed bottom bar.
  The editor renders exactly one Save at every width, carrying the staged-changes count as before,
  and keyboard focus now reaches it after the scope controls and before the tabs. No export, route,
  permission, API shape or translation key changed.
- 51b4e5c: Documentation only: the module pages now give the attribute-option and attribute-set-preview routes as registered, list the bulk-operation routes with their undo refusal codes, describe category custom-field values on create and update, `PRICE_ORDERING_UNAVAILABLE`, the attribute admin access, `ATTRIBUTE_VALUE_TYPE_LOCKED` for a type change and `CUSTOM_FIELD_HOST_MANAGED`, in English and Polish.
- 65cdd0e: **Behaviour change for API clients: the catalogue now reads `Accept-Language` as a q-weighted list matched against the sales channel's languages** (issue #397). The public catalogue (`/api/v1/catalog/*`) and the external catalogue (`/api/v1/external/catalog/*`) used to take the header's first entry verbatim, `;q=` parameter included. They now take the tags in descending `q`, match each against the channel's languages (exactly, then by base language, so `pl` reaches a `pl-PL` channel language), use the first tag the channel serves, and fall back to the channel's default language when it serves none. So `Accept-Language: en;q=0.1, pl-PL;q=0.9` is answered in Polish (it was English), `pl` on a `pl-PL` channel hits the `pl-PL` values and overrides directly, and a language the channel does not offer (one that is still stored on a category name, an attribute label or an asset alt text, for example) is no longer served: the response uses the channel default. A client that wants a language must ask for one the channel offers. A request with no `Accept-Language` header behaves as before.

  New in `@endora-commerce/contracts`: `parseAcceptLanguage(header)`, which returns the header's tags heaviest `q` first, bounded to 512 characters and 10 tags. It moved here from the platform's internal `kernel/i18n/request-language.ts`, which now imports it. Also new: `requestScopeLanguage(channel, header)`, the header form of `scopeLanguageOf`. Prefer it to `scopeLanguageOf(channel, firstLanguageTag(header))`.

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
- Updated dependencies [c7ec2fa]
- Updated dependencies [bfa1ac4]
- Updated dependencies [8a4ca9c]
- Updated dependencies [c7ec2fa]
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
- Updated dependencies [51b4e5c]
- Updated dependencies [42a9a4b]
- Updated dependencies [8ae3f58]
- Updated dependencies [65cdd0e]
  - @endora-commerce/admin-kit@0.111.0
  - @endora-commerce/contracts@0.111.0
  - @endora-commerce/platform@0.111.0
  - @endora-commerce/mod-custom-fields@0.111.0

## 0.110.0

### Minor Changes

- 5303aab: Product content attributes (`specs/172-product-content-attributes/`).

  - A new attribute type, **Page Builder content** (`page_builder`): one Page Builder document per language and product, stored in the new `product_content_values` table (migration `catalog_product_content_values`). The type is always language-scoped and every other capability is held off — setting one on create or update is refused with `400 VALIDATION_FAILED`, and the type cannot be changed to or from (`409`).
  - New admin routes: `GET /api/v1/admin/catalog/products/:id/content`, `GET` and `PUT /api/v1/admin/catalog/products/:id/content/:attributeKey` (`catalog:read` / `catalog:write`; the save runs the audited command `product.content.update` and emits `product.content.updated.v1`). A content attribute's key in `attributeValues` is refused with `400 ATTRIBUTE_VALUE_REJECTED` on every write path.
  - The product page read `GET /api/v1/catalog/products/:idOrSlug?include=content` carries `contentAttributes`, and carries none while the CMS module is off. Without `include` the response is unchanged.
  - Admin: a content card on the product's Attributes tab, the product content screen `/catalog/products/:id/content/:attributeKey` (its editor is the `product.content.editor` zone), and a **Delete** action with a usage dialog for every attribute type on the attributes screen.
  - Duplicating a product copies its content; assets embedded in content are reported as in use (`product_content`).
  - New: `GET /api/v1/admin/catalog/attributes/:idOrKey/usage`.

  **Behaviour change for API callers of `DELETE /api/v1/admin/catalog/attributes/:idOrKey`**:

  - a per-sales-channel override (`product_value_overrides`) or a variant value now **refuses** the delete with `409`, as a value on the product always did — such rows were previously left orphaned;
  - a value held only by a **soft-deleted** product **no longer** refuses it;
  - a `page_builder` attribute's content rows are deleted with it, counted in the audit row's `before.productContentCount`;
  - the delete now emits `attribute.updated.v1` with `isSearchable: false` and `isFilterable: false` after commit.

  Promotion conditions, price-list rows and feed rules naming the deleted key are neither refused nor removed; their owners already treat an unknown key as matching nothing.

- 3f020ba: **Breaking — the product editor edits one scope at a time: Global, a sales channel, or a channel and language (feature 174).**

  - **New routes.** `GET|PUT /api/v1/admin/catalog/products/:id/scoped-values` (`catalog:read` / `catalog:write`) read and save every scoped field of one scope in one audited Command (`product.scoped_values.save`), with a `version` precondition (`409 VERSION_CONFLICT`); `POST …/scoped-values/copy`; `GET …/editor-preference`. A save that changes nothing answers 200, leaves the version and writes no audit entry. Each view carries `inheritedValue` at Channel and Channel × language.
  - **Retired routes.** `GET …/products/:id/scope-context`, `GET` and `PATCH …/products/:id/value-overrides`, and `GET` / `PUT …/gallery/channel-roles`. The gallery, attachment and packaging-unit `PATCH` routes keep their collection fields only (position, type, base quantity, default flag, minimum); alt text, hidden flags, gallery roles and names are scoped fields written through `PUT …/scoped-values`.
  - **`null` means "deliberately empty"** in every scoped write, in place (FR-116): send `{ "inherit": true }` to remove an override. This includes `PATCH …/products/:id/scopes`, `PUT …/url-keys` (where `null` is now refused, the key being required) and the minimum order quantity.
  - **URL keys** follow the three scopes: a Channel key and a Channel × language key replace 163's language key, and a key text belongs to at most one product per sales channel across its languages. The `scope_model_url_keys` migration enforces this with an exclusion constraint and runs `CREATE EXTENSION IF NOT EXISTS btree_gist`: **the database role that runs migrations needs the right to create that extension** (it ships with PostgreSQL), or a superuser creates it once beforehand.
  - **Migrations** (`scope_model_texts`, `scope_model_order_rules`, `scope_model_url_keys`, `scope_model_media`) turn `products.name` / `description` into text holding the Global value — the `en-US` text, else the first non-empty language, else the SKU for the name — and **drop the other languages and every language-only value**, since that scope no longer exists (FR-020); they also replace the per-channel gallery and attachment tables and the `*_translations` columns with scope-override tables. Re-enter translations at Channel × language after the upgrade. `down` restores the 163 schema without its data.
  - **The save writes SEO** through `seo`'s `seoProductMetaWritePort` in the same transaction; with `seo` off, a save naming SEO fields answers `503 MODULE_DISABLED`. Duplicate copies every scope, SEO included.
  - **`PATCH /products/:id`** takes `name` / `description` as strings, compares an optional `version` (`409 VERSION_CONFLICT`), and refuses an attribute set or a category that does not exist with `400 VALIDATION_FAILED` (`unknown_attribute_set`, `unknown_category_ids: …`) instead of a 500.
  - **Connector port v2.** `catalogProductScopeWritePort.applyScopes` takes cells `{ scope, field, value }` in the write encoding, applies them per cell and reports refusals (`not_supported`, `SCOPE_INVALID`, `FIELD_NOT_AT_SCOPE`, `required_empty`, `not_emptyable`, `inherit_at_global`, `subject_not_found`, `invalid`); a cell whose op is not exactly `set`, `empty` or `inherit` is `422 VALIDATION_FAILED`. URL keys from an integration are never forced. `catalogProductValueOverrideWritePort` is retired; an external connector must move to v2.
  - **Products import.** A re-imported unchanged file writes nothing (FR-114); a cell that writes what the scope already holds is dropped.
  - **Page Builder content attributes** (`page_builder`, released with `172-product-content-attributes`) are never `scopable` and hold no scoped value: `scopable: true` on one is refused with `400 VALIDATION_FAILED`, the scoped read does not list one, and `PUT …/scoped-values` (also when it switches the attribute set) and `applyScopes` refuse its key. The `scope_model_texts` migration keeps an existing content attribute not scopable.
  - `editor-preference` without a resolved admin answers `403 FORBIDDEN`.
  - `POST /api/v1/admin/catalog/products/:id/duplicate` writes one audit entry, the `product.duplicate` Command's (it names `sourceProductId`, `sku` and what was copied); the second, route-level entry is gone.
  - **One vocabulary in the editor, en + pl.** The product's scope overview tab and table are the **Scope map** (`Mapa zakresów`), the publication window is `Okres publikacji` in Polish everywhere, and a reset on the Scope map reads "Use value from <scope>" naming the scope the value then comes from (Global for a channel, the channel for a channel and language). The `productEditor.scopeOverview.reset`, `resetAria`, `confirmReset.title` and `confirmReset.body` values take a new `{parent}` parameter.

- 14fe4fb: A product's gross price uses that product's own VAT rate for the buyer, not a flat 23 % (issue #852).

  - `@endora-commerce/contracts`: `productSummarySchema` (and so `productDetailSchema`) gains the optional `vatRate` — the buyer's VAT rate for the product as a fraction, `null` where it could not be resolved. Additive: a reply without it parses as before. New `createProductTaxRateResolver` / `ProductTaxRateResolver`: the rate rule the cart applied since issue #436 — the product's tax class against the Organization's VAT status and registered country through `OrganizationTaxProfilePort` and `TaxServicePort`, `0` for a VAT-exempt or reverse-charge Organization, a buyer with no Organization a VAT payer in PL — moved here so the cart and the catalogue resolve one rule.
  - `@endora-commerce/mod-catalog`: `GET /api/v1/catalog/products` and `GET /api/v1/catalog/products/:idOrSlug` answer `vatRate` on every product. It depends only on the viewer's Organization, so it follows the price's cache rule: a reply for a caller naming an Organization is `private, no-store`, and the shareable anonymous reply carries the guest's rate. A failed resolution answers `vatRate: null` rather than refusing the listing. The module now declares `taxes` as a dependency (it resolves `taxService`) and acknowledges `organizations`' `organizationTaxProfilePort`.
  - `@endora-commerce/mod-carts`: the cart's rates come from the contracts' `createProductTaxRateResolver`; the module's own `cart-tax-rates.ts` is gone. No change to what the cart answers.
  - `@endora-commerce/mod-price-lists`: the display-mode documentation says how a gross price is derived.

### Patch Changes

- c06e6d2: `GET /api/v1/catalog/products` no longer drops products created within the same millisecond when you page through it with its cursor (issue #234). The listing pages by `(created_at, id)`, and its cursor carries `created_at` in milliseconds. A product whose `created_at` came from SQL `now()`, such as an import, a seed or a bulk insert, was stored with microseconds, so the next page skipped the rest of that millisecond. Of six products 100 µs apart, three came back. The price-range path and the unpriced tail of a price ordering were affected the same way. `products.created_at` is now `timestamptz(3)` (`Migration20261107T120008CatalogProductCreatedAtMilliseconds`, and `columnType` on `Product.createdAt`), so PostgreSQL rounds every stored value to the millisecond, whoever writes it. The cursor format is unchanged, and cursors already issued stay valid.

  **Upgrade note: plan the migration for a quiet window.** Changing the column's precision rewrites `products` and its indexes under an `ACCESS EXCLUSIVE` lock, which blocks every read and write of the table, storefront listings included, until the rewrite ends. How long that takes grows with the size of the table. Existing values are rounded to the nearest millisecond. Rounding can move a `created_at` by up to half a millisecond, or give two products the same value; `id` already breaks such ties.

- e80113d: A product bulk edit now writes each product through the `product.update` Command, the same one a single-product edit runs. Each product gets its own audit entry in the same transaction as its write, and the actor is the admin, or the requester a queued operation acts for. Before this change the entry was recorded by hand after the write.

  A product update that changes nothing no longer writes an audit entry and no longer emits `product.updated.v1`. This applies to the bulk edit, the admin product update, the API-key update by SKU and the catalog write port. A field now counts as changed only when its stored value moves, so `changedFields` no longer lists a field that was sent with the value it already had. The product's editor version still moves on such a write.

  `CatalogAdminService.updateProduct` no longer takes an audit context: it is the unaudited path, reached only when no Command Bus is composed. Its signature is now `(id, req, gate?)`.

  A bulk edit now refuses to run when no Command Bus is composed, rather than writing products unaudited. `CatalogBulkUpdateService.bulkUpdate` throws an internal error, and `CatalogAdminService.hasCommandBus()` reports whether a bus is present. Without a bus, the assistant is offered no catalog mutation tool. Before this change it lost only Archive and Restore.

- 59cb01c: The product editor's Variants tab reads `GET /api/v1/admin/catalog/products/:productId/variants` instead of the storefront's channel- and status-filtered product read, so an inactive product, or one outside the request's sales channel, shows its variants instead of a load error (issue #410).
- 613a563: Catalog → Attributes in the admin now handles `select` (dropdown single-select) attributes. When
  you edit one, the locked Type field shows `select` instead of `string`, and the options editor is
  shown so you can add, rename and remove its options, as for `enum` and `multiselect`. `select` can
  also be chosen when you create an attribute, with its initial options entered as comma-separated
  values.
- f9eba37: `GET /api/v1/catalog/products?filter[attr.<key>]=<option>` answers every product whose multiselect attribute `<key>` holds `<option>` among its options, on both listing backends. With `CATALOG_SEARCH_BACKEND=meilisearch` such a filter answered `[]`: the search document stored a multiselect as its JSON text (`"[\"s-146\"]"`), which no option filter can match. On the Postgres backend a multiselect was compared as its comma-joined text, so a one-option value matched and a value holding `a` and `b` matched neither `a` nor `b`.

  A multiselect now matches when any of its options is among the requested values; several values for one key stay OR-ed (`filter[attr.k]=a&filter[attr.k]=b`), and an empty multiselect matches nothing. Scalar values (string, number, boolean) are compared exactly as before. The search document's `attributes.<key>` holds a multiselect as `string[]` (each option as `String` renders it), and `IndexedDocument['attributes']` admits `string[]`.

  **Upgrade step:** run one reindex per sales channel (the `search_reindex` bulk operation or the reindex CLI). Documents indexed before the upgrade still hold the JSON text, and a multiselect filter on the Meilisearch backend matches none of them until they are rewritten.

- 4eee98b: `GET /api/v1/catalog/products` refuses a `filter[attr.<key>]` whose key no attribute could have (`isAttributeKey`) before either listing backend sees it, with the same `400 FILTER_NOT_ALLOWED` an undeclared key already answers (issue #687).
- 14ac256: Deleting a product now frees its SKU and the SKUs of its variants, so a new product or variant
  can take them (issue #693). Until now the SKU of a deleted product stayed taken for good, and the
  only remedy was SQL. This includes products deleted before the upgrade.

  - A new catalog migration replaces the table-wide `products_sku_unique` and
    `product_variants_sku_unique` constraints with partial unique indexes
    (`products_sku_live_unique`, `product_variants_sku_live_unique`, `where deleted_at is null`).
    `product_variants` gains a nullable `deleted_at`, which the `product.delete` Command sets on the
    product's variants. The migration back-fills it from products that are already deleted.
  - The deleted row keeps its real SKU, for audit and ERP/PIM reconciliation. Order lines keep the
    SKU they snapshotted.
  - Every SKU check and lookup in `catalog` now ignores deleted rows: create, PATCH, duplicate
    (`-copy` allocation), variant create, the product bulk import, and
    `PUT /api/v1/catalog/products/by-sku/:sku`. For a SKU that only a deleted product holds, that
    route now creates a new product (`201`) instead of addressing the deleted one.
  - **The read port's default lookup now prefers the live row.** `CatalogProductReadPort.findBySku`,
    `findBySkus` and `findVariantsBySkus` answer the live product or variant when one holds the
    SKU, otherwise the most recently deleted one, and return at most one record per SKU. Without
    `liveOnly`, a SKU that only a deleted product holds still resolves, as before. With duplicates
    now possible, the previous default would have picked an arbitrary row. The inventory CSV stock
    import and the stock-level import therefore write the live product.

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
- 987a7e9: The product editor's gallery puts focus where a move or a removal ends even when the button is pressed right after the gallery renders: on the moved image's button for the same direction, or its other one at an end, and on the gallery heading after a removal. Before, an effect still pending from the earlier render could take the focus target too early, leaving focus on a button that the move had disabled.
- bb77ac3: Adding a variant to a deleted product now answers `404 PRODUCT_NOT_FOUND`, the same as for an unknown product, and writes nothing (#869). Before this, `POST /api/v1/admin/catalog/products/:productId/variants` read the parent without excluding soft-deleted products and created the variant.
- fd70455: The publication-window sweep no longer enters the system scope on an idle tick. Each tick
  first asks, outside any tenant scope, whether a product's publication window (global, or an
  overridden channel window) was crossed since the last sweep, and opens the system scope only
  when one was. An instance where no window is crossed therefore stops writing a
  `tenant.escape_hatch` audit row every five minutes. A probe that fails counts as "yes", so a
  failure can cost an audit row but never skip a sweep.

  `PublicationWindowSweep` gains `hasDueTransitions()` and `crossedRows()`, and the tick
  (`runPublicationWindowSweepTick`) now needs `hasDueTransitions` beside `sweep`.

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
- Updated dependencies [0b64c13]
- Updated dependencies [d69e765]
- Updated dependencies [dbc1cef]
- Updated dependencies [d69e765]
- Updated dependencies [a6bc891]
- Updated dependencies [8ad737c]
- Updated dependencies [d24be0e]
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
  - @endora-commerce/mod-custom-fields@0.110.0

## 0.109.0

### Minor Changes

- e03e6a9: **BREAKING — the admin screens follow the `active` | `inactive` status model, with Archive / Restore and an Archived filter.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range.

  - **admin-kit product browser.** `ProductBrowserStatusFilter` is `'all' | 'active' | 'inactive' | 'archived'` (was `'all' | 'active' | 'draft' | 'inactive'`) and `ProductBrowserCounts` is `{ all, active, inactive, archived }` (was `{ all, active, draft, inactive }`). The browser no longer sends `includeArchived=1`: its first three tabs list products that are not archived, and the new Archived tab sends `archived=only`.
  - **admin-kit `ProductBrowserItem`** gains an optional `archivedAt` (absent reads as not archived), and **`ProductBrowserRules`** gains `blockArchived`: an archived product is then shown but not selectable, with the reason `archived` (`productBrowser.reason.archived`), whatever its status, and the browser offers no Archived tab. `ProductSelectabilityReason` gains `'archived'`; the new `isProductArchived(row)` reads `archivedAt`. With `rules`, `ProductPicker` names an archived product beside its status.
  - **`@endora-commerce/mod-i18n` (`core`)**: `productBrowser.tab.draft` and `productBrowser.status.draft` are removed; `productBrowser.tab.archived`, `productBrowser.status.archived` and `productBrowser.reason.archived` are added, in English and Polish.
  - **page-builder-admin** `CatalogPickers`' product status filter offers All, Active and Inactive; `Draft` is gone.
  - **catalog admin.** The product editor's status selector and the scope controls offer Active and Inactive; a new product starts Inactive and the create request carries the selected status. The editor offers **Archive** or **Restore** (with `catalog:write`) behind a confirmation, shows an archived product's state beside its status, and says that setting Active does not restore it. The product list has _All · Active · Inactive · Archived_ with the counts above, hides archived products unless the Archived tab is chosen, shows an Archived badge beside the status, and asks `resolve-ids` for the same population; a saved view stores the Archived tab as `archived: 'only'`, and a view saved with `status: 'draft'` opens as All. The bulk dialog's _Set status_ offers Active and Inactive, and the dialog offers bulk **Archive** (or **Restore** on the Archived tab) as its own confirmed action, with a per-product result and a link to the operation, where it can be undone.
  - **orders** — creating an order refuses archived products in the browser and the quick search. **blog** — the related-products picker names inactive and archived products separately. **product feeds** — the criteria's status rule no longer offers `draft`.

- 50338a6: The admin assistant can archive and restore products (product data scopes).

  - **New assistant tools** `catalog.archive_product` and `catalog.restore_product` (`catalog:write`), with the parameter schemas `ArchiveProductsParamsSchema` and `RestoreProductsParamsSchema`. Like every assistant change they are planned first and run only after the operator confirms. Each product runs the same audited Archive / Restore as the admin screens, recorded in the audit log under the confirming admin. More than 50 products run as the bulk Archive / Restore in the background, which can be undone from its operation page.
  - `catalog.set_product_status` still only switches products on or off. Its description now tells the assistant that it does not archive or restore, and names the new tools.
  - **Behaviour change — assistant search:** `catalog.search_products` now includes archived products and returns `archived` beside `status`, so an archived product can be found to restore it.
  - **prompt_actions documentation:** the tool catalogue lists every catalog tool, the two new ones included, and says that archiving is not a status.

- ff1c5da: A queued product bulk operation re-checks its requester when the worker starts it: the admin who queued it must still be an active administrator holding `catalog:write`, else the operation fails without writing any product. `catalog` now declares `admin_roles` in `dependencies` and resolves its `permissionService` port; `CatalogModuleOptions.permissionChecker` is the new optional option. A product bulk write with no known requester is refused when it is queued (the admin bulk-update route answers `401`), and a queued product write whose requester is empty or the all-zero placeholder fails at worker start instead of running as the system; `search_reindex`, which writes no product, is exempt.
- 36cdf11: The admin product editor sets a product's availability per sales channel and per channel × language.

  - **Scope controls** (Details tab, under the scope editor's channel switcher): status per channel and per channel × language with **Use inherited** and the source of the value shown, a publication window per channel (entered in the operator's local time, both ends included) and an audience rule per channel (mode and organization list as one value, with a warning naming organizations that are not members of the channel — the names come with the scopes answer, so an operator without `customers:read` sees them too). One **Save availability** sends every changed channel through `PATCH /api/v1/admin/catalog/products/:id/scopes`, carrying only the keys that changed; a refusal keeps the edits. A language setting the channel no longer offers is shown as ignored, with a way to remove it.
  - **Global publication window** on the Details tab, saved with the page Save through the product `PATCH` (`publishFrom` / `publishUntil`) only when it changed.
  - **Order rules per channel** (Inventory tab): minimum order quantity and **Returnable** per member channel, inheriting the global values; an empty minimum inherits and `1` means no minimum in that channel.
  - Scope controls and the order-rules card are **read-only without `catalog:write`** — the card's global controls included, which previously stayed editable and were refused on save.
  - The `open-products` palette action also answers to "scope", "zakres", "visibility per channel" and "publication window".

- b12a2a1: The admin product editor shows a product's scopes in one table, and the attribute form shows and narrows an attribute's scope.

  - **Scopes tab** (product editor): one row per sales channel and one column per language. Each cell says the status there, whether the product is live there now and where the status comes from, lists the values set for that channel and language and the channel and language values that apply there, and — where the completeness check would refuse switching the product on — what is missing ("Incomplete — missing: Name, Material"), with an icon and text rather than colour alone. Each value is reset to inherited where it is set: a channel value from its row, a language URL key from its column, a channel × language value from its cell; the reset calls the owning endpoint (`…/scopes`, `…/value-overrides` deletes or `…/url-keys`) with `null` for that one value. A product's own text in a language (its German description) is not an override and has no reset. Values that no longer apply (the product left the channel, the channel dropped the language, the attribute is no longer set per channel or language) are listed below the table with a reason and a **Delete** each. A product in no sales channel shows its values per language only. Read-only without `catalog:write`.
  - **Attribute form** (Attributes screen): **Value can differ per sales channel** and **Value can differ per language** for a user-defined attribute. Turning one off first asks `GET …/attributes/:key/scope-change-preview` and confirms with the number of values that will stop applying, in total and per channel ("No values … are affected" when none); cancelling sends nothing, and widening saves at once. A built-in attribute's scope is shown fixed. Read-only without `catalog:write`. The section appears only when the attribute answer carries both flags.
  - The attribute edit form now opens with the chosen attribute's stored values — it could keep the previous form's input, since both forms are the same component at the same place.

- 22604fa: Attachments per sales channel and language, packaging-unit names per language (product data scopes, FR-078, FR-079).

  - **Attachments:** create and update (`POST` / `PATCH /api/v1/admin/catalog/products/:productId/attachments…`) accept `nameTranslations` and `descriptionTranslations` (language → text; `''` removes a language) and `hiddenInChannels` (replaces the set). A newly hidden channel the product is not a member of is refused with `422 SCOPE_INVALID`; clearing is always allowed. The admin DTO carries all three. The product page leaves out an attachment hidden in the request's channel and serves its name and description in the request's language, else the global ones.
  - **Packaging units:** create and update accept `nameTranslations` (the admin schemas stay strict). The admin DTO and `CatalogPackagingUnitRecord` carry it. The product page's `packagingUnits[].name` is the name in the request's language, else the global name.
  - **Basket snapshot:** a basket line ordered by a packaging unit stores the unit's name in the basket's language (`effectivePackagingUnitName`) and keeps it after a rename; the order line copies it. A buyer's quote-request line (create and draft edit) appends the unit's name in the request's language on its channel, else the global name, and keeps it; a line naming its unit by name and base quantity is still matched on the global name.
  - **Auditing:** these writes run the existing Commands `product_attachment.create` / `.update` and `packaging_unit.create` / `.update`, one audit entry per request. The route-level `attachment.create`, `attachment.update` and `product_packaging_unit` rows are no longer written beside them. The projections carry `productId`, the translations and `hiddenInChannels`; re-sending `before` without `productId` restores the row. They emit `product.updated.v1` with `changedFields: ['attachments']` / `['packagingUnits']`; a request that changes nothing writes and emits nothing. EN/PL audit labels added.
  - **Scope overview:** lists `attachments:hidden` per channel and `attachments:name`, `attachments:description`, `packagingUnits:name` per language.
  - **Contracts:** `ATTACHMENT_DESCRIPTION_TRANSLATION_MAX`.
  - **Migration** `catalog` `attachment_packaging_translations`: columns `product_attachments.name_translations`, `.description_translations`, `product_packaging_units.name_translations`, table `product_attachment_channel_hidden`. No backfill.

- 514cbf7: Bulk status per sales channel and language, and the completeness check when a product is switched on (product data scopes).

  - **Bulk scoped status:** `POST /api/v1/admin/catalog/products/bulk-update` accepts `fields.scopedStatus: { channelId, languageCode, value }` (`active`, `inactive` or `inherit`). Only that scope changes on each product, through the audited `product.scopes.update` Command (`product.updated.v1` `['scopedStatus']`); a product not in the channel, or a language the channel does not offer, is skipped as `scope_invalid`. It cannot be combined with `status`. The queued path records the scope's before-state and the bulk undo puts it back.
  - **New setting `catalog.scope_completeness_gate`** (`warn` by default, or `refuse`; one value for the platform) in a new `catalog` settings group. When an operator's status change — global, per channel or per channel × language, single or bulk — switches the product on where its name, URL key or a required language-dependent attribute is missing in that language, `warn` saves it and answers `warnings: [{ kind: 'completeness', channelId, languageCode, missing }]`; `refuse` answers `422 SCOPE_INCOMPLETE` with every failing pair and saves nothing, and a bulk edit skips such products as `completeness_gate`. Imports, connectors and the API-key upsert are never checked.
  - **API shape (additive):** `PATCH /api/v1/admin/catalog/products/:id` answers `{ data, warnings }`; the scopes `PATCH` carries completeness warnings in its existing `warnings`.
  - **Scope overview:** every cell of a member channel in a language it offers carries `missing` — what the check would report there, whatever the cell's status.
  - **Fix:** undoing a queued bulk Restore re-archives the products again; its revert record used to read a stale archived time, so every product was reported as changed since.

- 0e33ca9: The page editor's preview of a product listing shows the same line under each product name as the storefront, and the option says what each line is.

  - `@endora-commerce/contracts` exports `productSummaryText(description)` and `PRODUCT_SUMMARY_MAX_LENGTH`, moved from `@endora-commerce/mod-catalog`, which re-exports them from the same module path. The rule is unchanged.
  - `@endora-commerce/mod-cms`' admin preview maps a product's description to its card `summary` through it (`mapAdminProductToCmsSummary`), in the language its name is picked in. The summary line, and a Showcase card's default line, were always empty in the editor.
  - `catalog.ProductGrid` and `catalog.ProductSlider` label `cardTextLine` **Text under the product name**, with **Card style default (SKU; summary on Showcase)**, **Short description (from the product description)**, **SKU** and **None**, in English and Polish. The stored values are unchanged.

- 9ff8307: The product gallery per sales channel and its alt text per language (product data scopes, FR-076, FR-077).

  - **New admin routes:** `GET` / `PUT /api/v1/admin/catalog/products/:productId/gallery/channel-roles` (`catalog:read` / `catalog:write`) read and set a channel's own holder of `base_image`, `small_image` and `thumbnail` — keyed `baseImage`, `smallImage` and `thumbnail` in `roles` (`null` = use the global holder). `PATCH …/gallery/:itemId` accepts `altText` (language → text; `''` removes a language) and `hiddenInChannels` (replaces the set). These writes run as the Command `product.media.update` — one audit entry per request whose `before` restores the item — and emit `product.updated.v1` with `changedFields: ['media']`. A channel the product is not a member of is refused with `422 SCOPE_INVALID`; clearing an override there is always allowed. The route-level `gallery.update` audit row is no longer written beside the Command's.
  - **Admin DTO:** gallery items carry `altText` and `hiddenInChannels`.
  - **Storefront reads:** the product page's `gallery`, the listing card's image (also for related products and grouped / bundle children) and the OG image follow the request's channel: a hidden image is never served there, also not through its legacy `product_assets` twin, and a role resolves to its channel holder. `gallery[].altText` is the product's alt text at the request's language, else the asset's.
  - **Contracts:** `translationAt`, `applyTranslationPatch`, `translationMapPatchSchema`, `effectivePackagingUnitName`, `galleryChannelRolesSchema`, `putGalleryChannelRolesRequestSchema`, `GALLERY_ALT_TEXT_MAX`, `SCOPED_CHANNELS_MAX`; `sameLanguage` now lives in `scoped-translations.ts` and is re-exported unchanged.
  - **Scope overview:** lists `media:roles` and `media:hidden` per channel, `media:altText` per language, and `seo:<field>` overrides at L, C and C × L (none while `seo` is off).
  - **Migration** `catalog` `product_media_scopes`: tables `gallery_item_channel_labels`, `gallery_item_channel_hidden`, column `gallery_items.alt_text`. No backfill.

- d560d58: Product data scopes per sales channel and language.

  - New error sentences in both bundles for `SCOPE_INVALID`, `SCOPE_INCOMPLETE`, `URL_KEY_TAKEN`, `URL_KEY_REDIRECT_TAKEOVER_REQUIRED` and `URL_REDIRECT_NOT_FOUND`, declared in the module's `errorCodes`.
  - Migration `20261022T035133_catalog_product_scopes.ts` adds `product_channel_scopes` (per-channel status, publication window, audience, minimum order quantity and returnable flag; `NULL` inherits), `product_channel_language_scopes` (status per channel × language) and the global window `products.publish_from` / `products.publish_until`, with no backfill — with no rows, every product behaves as before. Both tables cascade on product hard delete and on sales channel delete. `CatalogProductRecord` now carries `publishFrom` / `publishUntil`.
  - **New admin routes** `GET|PATCH /api/v1/admin/catalog/products/:id/scopes` (`catalog:read` / `catalog:write`): read and write a product's status, publication window, audience, minimum order quantity and returnable flag per sales channel, and its status per channel × language. `null` removes an override; a value for a channel the product is not in, or a language the channel does not offer, is refused with `422 SCOPE_INVALID` (removing an orphaned override is always allowed); a window that does not start before it ends with `422 VALIDATION_FAILED` (`details.field = 'window'`). Each write is the audited Command `product.scopes.update`, whose before-state re-sent through the same route restores it, and emits `product.updated.v1` with `changedFields` among `scopedStatus`, `publicationWindow`, `audience`, `orderRules`. An audience override naming organizations outside the channel is saved with an `audience_non_members` warning. Both answers name the organizations the channel audience rules name (`data.organizations`, read through `organizationDetailsPort`; an unreadable one is left out). These values are stored and audited, and applied by the storefront reads below.
  - **Behaviour change for API clients:** `PATCH /api/v1/admin/catalog/products/:id` accepts `publishFrom` / `publishUntil` (the global publication window; `422 VALIDATION_FAILED`, `details.field = 'window'`, when it does not start before it ends), and its `product.update` audit states carry both bounds.
  - **Effective availability on the storefront reads.** The product listing (every ordering and the price range), the facet counts, the category tree counts, the product page, the links of a product, the children of a grouped product and the options of a bundle (including `POST …/bundle-configuration/validate`, which answers an unavailable option as `UNKNOWN_OPTION`) and the buyer quick search show a product only where it is effectively available: a member of the request's sales channel, effectively `active` at (channel, request language), inside its effective publication window (inclusive at both ends), and admitted by its effective audience rule. The request language is the first `Accept-Language` tag resolved against the channel's languages (else the channel default).
  - **Behaviour change for API clients:** a member product that is switched off there is no longer reachable by its URL — `GET /api/v1/catalog/products/:idOrSlug` answers `404 PRODUCT_NOT_FOUND`, the same answer as a product that does not exist. An archived product answers `410 PRODUCT_ARCHIVED` only to a caller inside its channel and audience, and `404` to anybody else.
  - New port `catalogProductAvailabilityPort` (`filterAvailable`, `describeChannelAvailability`, `effectiveNames`, `effectiveOrderRules`) for the other modules' acquisition seams. `CatalogQuickSearchService` now takes the membership and channel-resolution ports.
  - **Publication-window sweep:** a Job Scheduler `catalog.publication-window.sweep` (every 5 minutes, where the process consumes queues) emits `product.updated.v1` with `changedFields: ['publicationWindow']` for each product whose global or overridden channel window bound was crossed since the last sweep (watermark in Redis). No status is written.
  - `catalogProductFilterPort.listSellable` / `countSellable` accept `scope: { channelId, languageTag }`; with it the floor is effective availability there for the anonymous audience.
  - **Behaviour change for API clients — listing (Postgres path):** `sort=name` orders by the effective name shown at the request's channel and language (ties by id), no longer by slug; cursors issued under the old name ordering are discarded. Free text `q` also matches the effective name and the effective values of searchable attributes; `filter[attr.*]` and the facet counts use the effective values of the channel (feature 022 overrides) at the request language. The buyer quick search matches the effective name and returns it as `effectiveName`.

- 0e33ca9: Products carry a short plain-text summary, and the product listing blocks gain a showcase card for marketing pages.

  - `@endora-commerce/mod-catalog` derives `summary` from the product description already on the row — markup stripped, entities decoded, at most 160 characters cut at a word boundary with `…`, in the request language with the same channel override as the product page — and returns it on the storefront product list and product reads; `null` when there is no description. No extra query per product. `@endora-commerce/contracts` adds the optional `summary` to `productSummarySchema`.
  - `catalog.ProductGrid` and `catalog.ProductSlider` (rendered by `@endora-commerce/cms-components`, declared by `@endora-commerce/mod-catalog`) keep every option and default they had and add a header (heading, lead, button), `cardVariant` (`default` or `showcase`), a card link label `ctaLabel` and a `footerButton`. The slider takes the Carousel's options; a stored slider keeps its look through `productSliderFromLegacy` (arrows over the edges, dots below, pixel gap). The new texts are translatable, and the field labels ship in English and Polish.
  - `CmsProductCardView` accepts `variant: 'showcase'`: image on a neutral backdrop, name, summary and a "more" link labelled by `ctaLabel`, without price or SKU. `CmsProductSummary` gains the optional `summary`; `PRODUCT_CARD_VARIANTS` and the shared listing fields are exported from `components/catalog/product-listing-parts`.

- 634edd0: Scope overview and attribute scope-change preview (product data scopes).

  - **New admin route** `GET /api/v1/admin/catalog/products/:id/scope-overview` (`catalog:read`): a product's channels × languages. Each cell carries its effective status and where it comes from (`channel_language`, `channel`, `global`), whether the product is available there now (a member, the language offered, effectively on, inside its effective window, not archived — the audience is shown as a rule, not evaluated) and every field overridden at that cell with the level it comes from. Field names are the owning write's: `status`, `window`, `audience`, `minOrderQuantity`, `returnable`, `name`, `description`, `attribute:<key>`, `urlKey`. The channel rows and language columns list their own overrides; a value in a language other than the platform default is a language-level override. Overrides the resolution ignores are listed under `orphans` with a reason: `not_a_member`, `language_not_offered` or `attribute_scope_changed`. A product in no sales channel answers no channels and every active platform language. `cells[].missing` is not filled yet.
  - **New admin route** `GET /api/v1/admin/catalog/attributes/:idOrKey/scope-change-preview?channelScoped=&languageScoped=` (`catalog:read`): how many value overrides a change of a user-defined attribute's scope flags would orphan, in total and per sales channel. An absent flag keeps the current one; a widening answers 0; a system attribute or an unknown one answers `404 NOT_FOUND`; a flag other than `true` / `false` answers `400 VALIDATION_FAILED`. The attribute update itself is unchanged and keeps every override row.
  - **Behaviour change for API clients:** `PATCH /api/v1/admin/catalog/products/:id/value-overrides` now accepts a **delete** of an orphaned override — one on a sales channel the product is no longer in, in a language the channel no longer offers, of an attribute that is no longer channel-scoped, or of an attribute that no longer exists — instead of refusing it with `422 VALIDATION_FAILED`. Upserts are refused exactly as before; the delete is audited as `product.overrides_apply`.

- dcbd154: Scoped writes for connectors and importers.

  - New port `catalogProductScopeWritePort.applyScopes(productId, input, { source })`: writes only the scopes named — status per sales channel or channel × language, the global or a channel publication window, a channel audience, channel order rules, and URL keys per language or channel × language — so a connector writing global values removes no operator override. Status, window, audience and order rules go through the `product.scopes.update` Command. URL keys run in import mode: a key another product holds as a current key or a redirect is not written, the product keeps its previous key, and the outcome names the language, key and holder (`kind: 'current' | 'redirect'`); a redirect is never taken over. One `product.url_keys.update` audit entry per call (`source` recorded in its after-state). No completeness gate runs.
  - `catalogBulkImportPort.importProducts` takes `scopedStatus` cells and writes them in the same all-or-nothing Command (an empty cell removes the override; a value for a channel the product is not in, a language the channel does not offer or an unknown channel code rejects the file), announcing `product.updated.v1` `['scopedStatus']` per changed product after commit. New `catalogBulkImportPort.exportScopedStatuses()`.
  - New page _URL Keys and Redirects_ in the catalog documentation, with which scope every integration field is written at.

- 678fed1: Storefront resolution of product URL keys at the request's sales channel and language.

  - **New public route** `GET /api/v1/catalog/products/resolve/:key`. A key is valid only in its own language: the product's effective key at (channel, language) answers `{ kind: 'product', productId, key }`; any other of its current keys in that language, and its redirect keys there (a language-less redirect — a former global key — counts in every language), answer `200 { kind: 'redirect', key, languageCode, path }`, `path` built by `productPath()`. A key of no product, a key of another language, and a product unavailable to the caller there (out of the channel, outside the audience, off in the scope, outside its window) all answer the same `404 PRODUCT_NOT_FOUND`; an archived product answers `410 PRODUCT_ARCHIVED`. Redirects are served only while `seo` is effectively present. Signed-in callers' answers are `private, no-store`.
  - `GET /api/v1/catalog/products/:idOrSlug` now answers an id, a current key of the request language, else a product's global key (the handle CMS product blocks store) — never a redirect key.
  - The product detail carries `paths: { canonical, alternates }` — the page's URL at the request's channel and language, and one per channel language where the product is available to anonymous visitors.
  - `slug` on the listing, the product detail, grouped and bundle children and product-link tiles is the product's effective URL key at the request's channel and language.
  - New port `catalogProductUrlKeyReadPort.effectiveKeys(productIds, channelId)`.
  - `GET /api/v1/admin/catalog/products/:id/url-keys` omits `redirects` while `seo` is not effectively present; the rows stay and keep reserving their keys.

- ed54c82: Product URL keys per language and per sales channel × language, with permanent redirects.

  - Migration `20261022T054223_catalog_product_url_keys.ts` adds `product_url_keys` (a product's key per language, or per sales channel × language) and `product_url_redirects` (a former key and the product it redirects to; a language-less row is a former global key). The global key stays `products.slug`; no backfill. `product_url_keys` is indexed by product. Both tables cascade on product hard delete; channel keys also on sales channel delete.
  - **New admin routes** `GET|PUT /api/v1/admin/catalog/products/:id/url-keys` (`catalog:read` / `catalog:write`) and `DELETE /api/v1/admin/catalog/products/:id/url-redirects/:redirectId` (`catalog:write`). A key is unique per language across every sales channel, the global key counting in every language where the product has no language key; a key another product holds is refused with `409 URL_KEY_TAKEN` naming it, and a key that is another product's redirect needs the operator's confirmation (`confirmTakeover`) after `409 URL_KEY_REDIRECT_TAKEOVER_REQUIRED` naming the product that loses it. A soft-deleted product's global key stays taken (`products.slug` is unique across deleted rows) while its language and channel keys are released; a non-UUID `:id` is answered 404. A changed key stays as a redirect in its language; redirects store the product and never chain. Writes are the audited Commands `product.url_keys.update` (whose before-state re-sent through the route restores the keys) and `product.url_redirect.delete`, and emit `product.updated.v1` with `changedFields: ['urlKeys']`. Storefront resolution of these keys is not wired yet.
  - A new product's slug, on create and on duplicate, is now chosen free of every live product's language, channel and redirecting keys, under the keys' locks inside the create or duplicate Command; deleting a product removes its redirects.

- 22604fa: **BREAKING — `CatalogGalleryPort.listForProducts` and `CatalogGalleryPort.baseImageUrls` gain a required second parameter, `channelId: string | null`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range. A caller passes the sales channel it serves, or `null` for the previous, global answer: `listForProducts(ids)` → `listForProducts(ids, channelId)`, `baseImageUrls(ids)` → `baseImageUrls(ids, channelId)`. An implementer of the port (an overlay replacing catalog's gallery) adds the parameter and leaves out the items hidden in that channel; with `null` it answers as before.

  A gallery image hidden in a sales channel no longer reaches that channel's product feeds or comparisons (product data scopes).

  - **Contracts:** `CatalogGalleryPort.listForProducts(productIds, channelId)` and `CatalogGalleryPort.baseImageUrls(productIds, channelId)` take the channel the caller serves; `null` keeps the global answer.
  - **catalog:** `listForProducts` leaves out the items hidden in the channel. `baseImageUrls` answers the channel's own `base_image` holder, else the global one, and `null` when that holder is hidden there. Each is still one statement per batch.
  - **product_feeds:** a feed's images are read in the feed's channel.
  - **comparisons:** the base-image column is read in the viewer's resolved channel.

- 0e33ca9: Alignment, gaps and text weights are set per breakpoint, beside each other on the Responsive tab, in every block that has them.

  Nothing changes for a stored page: a value stored as one alignment, one gap or one weight applies at every width and renders as before.

  - **Alignment** of `cms.Icons`, `cms.Social`, `cms.LogoStrip`, `cms.FeatureList`, `cms.Stats`, `cms.Statement`, `cms.Hero` and `cms.Tabs` is per breakpoint and reads **Left / Center / Right** (the tabs' third is **Stretch**). Alignments that differ write `data-align-md` / `data-align-lg` (and the classes the stylesheet reads); one alignment keeps today's markup.
  - **Gaps** of `cms.Social`, `cms.LogoStrip`, `catalog.ProductGrid` and `catalog.CategoryGrid` are a spacing step or **Custom gap (px)**, per breakpoint. A gap stored as a number reads as Custom with that number (`numericGapAsCustom`, carried by `resolveData`); gaps that differ go on `cmsc-pb-gap-tiers`. The grids' **Equal items height** is per breakpoint too, next to the columns and the view.
  - **Weights** — every block heading's, the feature list's and the hero's title weight and the media-and-text item title weight — are per breakpoint, right after the size. Weights that differ wrap the text in one `cmsc-pb-item-weight` span (`responsiveWeightProps`, `WeightSpan`); one weight stays the inline `font-weight`.
  - The registry's and the manifests' `responsiveFields` list the new responsive props.

- 0e33ca9: The page builder's settings panel speaks one language: one switch for every on/off setting, and every label translated — the settings every block shares translated once.

  Nothing stored changes: a switch stores the same `true` / `false` the Yes/No choices stored.

  - `@endora-commerce/page-builder-core` exports `createToggleField({ label, defaultValue?, metadata? })` — a `role="switch"` button inside its label, operable by pointer and keyboard, showing the block's default while the prop is unset; with the responsive metadata it edits the breakpoint the Responsive tab selects — and `ToggleSwitch` for a custom control's own on/off setting. Every Yes/No radio of the bundled blocks, the row's "Clip content", a video's autoplay, muted, loop and controls, a carousel's loop, autoplay and equal heights, its arrows and dots (now **Show arrows** / **Show dots**), the border's **Show border**, the section reveal's desktop-only, a media-and-text video's autoplay and a link's **Open in new tab** are switches.
  - Shared fields carry their key: `withSharedFieldLabel(key, field)`, `sharedFieldLabel(field)` and `PAGE_BUILDER_SHARED_FIELD_KEYS` (editor name, Hide on, order in the column, box spacing, border, background, rounded corners, shadow, colour, typography, minimum height). The admin translates such a field from the `core` bundle's `pageBuilder.sharedFields.<key>` after the block's own key and before the English; a block that relabels a shared field keeps its own key. `applyPageBuilderTranslations` takes the shared resolver as a fifth argument, and translates the options a custom field carries.
  - The words inside the page builder's controls — spacing, border (a border side now labels its **Width (px)**, **Style** and **Color**), the per-breakpoint hints, the editor's name, the background control and the asset picker — come from the `core` bundle in English and Polish.
  - `withHideOn` puts **Hide on** back when a block's own `resolveFields` returns a field set without it (the heading, row, table and map had lost it).
  - Every bundled block's field and option labels resolve in Polish; the block keys are in the declaring module's bundle (`cms`, `catalog`, `blog`, `newsletter`), the shared ones in `core`. Labels use US spelling (**Color scheme**, **Center**), one wording (**Email**, **Alt text**, **Minimum height**, "Custom … (px)", **Rounded corners**), and side choices read **Left / Right**.

- 3aba2e1: New command-palette action "Archived products" (product data scopes). It needs `catalog:read` and opens `/catalog/products/archived`, the product list's Archived tab. Search for it with "archived", "archive", "restore", "archiwum", "zarchiwizowane" or "przywróć".
- 1b4f2b7: A product's storefront page follows its availability at once. `catalog` now drops the storefront's cached product-page reads of a product — tagged by its id, slug, URL keys and former keys — after `product.updated.v1`, `product.archived.v1` and a product's `sales_channels.membership_changed`, and its keys after `product.deleted.v1`, through the storefront revalidate endpoint it already uses for categories (`STOREFRONT_BASE_URL` + `REVALIDATE_SECRET`; a no-op without them). Any `product.updated.v1` counts — a gallery, attachment, packaging-unit or name change drops the product's page as well, since the event does not say which writes change availability. A short trailing debounce (150 ms, at most 1 s) gathers a bulk operation into one call, chunked at 200 tags; past 500 pending products the shared `catalog:product` tag is dropped once instead; one call is in flight at a time. `product.deleted.v1` now carries `formerUrlKeys`, the redirect keys the deletion removed, so a deleted product's pages are dropped by key too (the shared tag only when its keys cannot be read). Best-effort: a failed key read or call is logged and never fails the write. Next keeps only a `200` in its Data Cache, so a product switched off, archived or moved out of a channel used to go on showing until the storefront restarted. The tag vocabulary is `CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS` (`product`, `productKey(key)`, `maxLength`), shared by both sides.
- dd6deb2: **BREAKING — the product status is `active` | `inactive`, and archiving is its own action.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range.

  - **`productStatusSchema`** narrows from `draft | active | inactive` to `active | inactive`, and so do `ProductStatus`, `PRODUCT_SCOPE_STATUSES` / `productScopeStatusSchema` and the bulk `fields.scopedStatus.value` (still with `inherit`). `draft` is removed with no alias: send `'inactive'` where you sent `'draft'`.
  - **`coerceProductStatusWrite` and `productStatusWriteSchema` are removed.** Use `productStatusSchema`. The legacy `archived` write alias is gone with them: `status: 'archived'` is refused like `draft`, with `400 VALIDATION_FAILED`, on `POST` / `PATCH /api/v1/admin/catalog/products`, on the bulk update, on `POST …/products/resolve-ids` and on the API-key upsert `PUT /api/v1/catalog/products/by-sku/:sku`.
  - **`inactive` no longer archives.** It is plain off at every scope; a status write neither sets nor clears `archivedAt`, and setting `active` never restores an archived product. To archive, call `POST /api/v1/admin/catalog/products/:id/archive` (and `…/restore` to bring it back), both behind `catalog:write`, or the bulk update with `fields: { archived: true }` (`false` restores) as the only field of the request. Each is an audited `product.archive` / `product.restore` Command; repeating one answers `200` and changes nothing.
  - **`product.archived.v1`** now means "archived by the Archive action", not "status moved to `inactive`": it is sent after `product.updated.v1` with `changedFields: ['archivedAt']`. Restore sends `product.updated.v1` with `['archivedAt']` only. A bulk-operation undo now announces every product it reverts (`product.updated.v1` with the restored fields, and `product.archived.v1` where it re-archives).
  - **Admin product list:** `counts.draft` → `counts.archived` (`counts` is `{ all, active, inactive, archived }`, the first three over products that are not archived); the `status=archived` filter → `archived=only` (`archived=exclude|include|only`, default `exclude`; `includeArchived=1` still means `include`); `status=draft`, `status=archived` or any unknown status answers `400 VALIDATION_FAILED`. `resolveProductIdsRequestSchema` gains the same `archived` mode (`productArchivedModeSchema`), whose default stays "include".
  - **New and duplicated products are `inactive`** (and a duplicate is never archived), where they used to be `draft`.
  - **`pairsTurningOn`** compares the effective status only: setting an archived product `active` turns its pairs on, and a Restore turns nothing on.
  - **`SetProductStatusParamsSchema`** (the assistant's `catalog.set_product_status`) and **`quickOrderSearchResultSchema.status`** take `active | inactive`; the assistant's status tool switches products on or off and never archives.
  - **Migration `product_status_drop_draft` (catalog).** Every product that is `inactive` at the upgrade stays archived — it keeps its `archived_at`, or gets its `updated_at` when it had none — and **needs an explicit Restore**: setting it `active` alone leaves it archived. `draft` becomes `inactive` in `products` and in both scope tables without archiving anything. The status column now refuses any other value (`products_status_check`) and defaults to `inactive`. Product-feed criteria stored with `status = draft` are not rewritten; they match nothing, as before.
  - **`errors.PRODUCT_ARCHIVED`** reads "Product is archived." / "Produkt jest zarchiwizowany.".

- 61fc321: The storefront language is part of the URL path (`/pl/p/wiertarka`, `/en/p/drill`, issue #396).

  **Upgrade note for operators: existing sales channels keep their addresses.** The migration
  `Migration20261029T152922CoreSalesChannelsPrefixDefaultLanguage` adds the per-channel setting
  _Prefix the default language in URLs_ and switches it **off** on every channel that exists when it
  runs, so default-language URLs stay unprefixed; channels created later start **on**. To adopt
  prefixes for the default language too, switch _Prefix the default language in URLs_ on in
  _Sales channels_ → the channel. Other languages are prefixed either way: a former
  `/p/<key>?lang=<L>` link answers a permanent redirect to `/<prefix>/p/<key>`. A CMS page whose slug
  starts with a channel language prefix can no longer be saved.

  `@endora-commerce/contracts`:

  - New: `channelUrlLanguages`, `channelUrlLanguageAliases`, `storefrontPagePath`,
    `storefrontPagePathFor`, `storefrontDefaultPath`, `channelUrlLanguageSchema`,
    `channelUrlLanguageAliasSchema`, `URL_LANGUAGE_PREFIX_PATTERN`, types `ChannelUrlFacts`,
    `ChannelUrlLanguage`, `ChannelUrlLanguageAlias`; `productDefaultPath(key)`.
  - **`productPath` takes the channel's URL facts and never appends `?lang=`:**
    `productPath({ key, languageCode, channelDefaultLanguage })` (`/p/drill?lang=en-US`) becomes
    `productPath({ key, languageCode, channel })` (`/en/p/drill`), where `channel` is any
    `{ languages, defaultLanguage, prefixDefaultLanguage }` — the cached channel satisfies it.
  - `productKeyResolutionSchema`'s `redirect` requires `permanent` (`false` for a key of another
    channel language, answered 307); `productPagePathsSchema` requires `xDefault`.
  - Sales channel shapes carry `prefixDefaultLanguage` (create defaults to `true`); the public
    channel read answers `prefixDefaultLanguage`, `urlLanguages` and `urlLanguageAliases`.
  - `cmsPageUrl` (163 R24) takes the channel's URL facts and composes the prefixed path:
    `cmsPageUrl({ path, languageCode, channelDefaultLanguage })` (`/about-us?lang=en-US`) becomes
    `cmsPageUrl({ path, languageCode, channel })` (`/en/about-us`). The resolved CMS page's `url` and
    `alternates`, and the storefront page index, therefore carry each language's own slug under its
    prefix.
  - `CmsPageRecord` gains optional `languages` and `translations` (the `seo` sitemap lists each
    language at its own slug); `cmsPageSummarySchema` gains an optional
    `shadowedByLanguagePrefix` (any of the page's slugs, per-language ones included).

  Emitters (catalog, seo sitemap, product feeds, organizations, customers, newsletter, comparisons,
  mfa, invoices) compose prefixed storefront URLs; the product feed `link` uses the product's key in
  the feed language; the invoice e-mail links the storefront order page; the admin password reset
  links `/password-reset/confirm`. `cms-components` localizes block links through the render
  context's `localizePath`.

- f261ed3: The sales channel's `isPublic` flag is retired in favour of the pricing display-mode chain
  (issue #492; closes #467). The flag was documented as anonymous-price visibility, but every read of
  it withheld prices from **everyone** on the channel, signed-in buyers included, beside a chain that
  already says "prices after sign-in" per channel: `pricing.unauthenticated_display_mode = none`.

  **Behaviour change.** Signed-in buyers on a channel that had `isPublic = false` now see prices
  according to the display-mode chain (their organization's override, else the channel's
  `pricing.default_display_mode`), where they used to see none — on the catalogue listing, the product
  page, product links, search, comparisons, and the price sort and range, which are no longer refused
  to them. Anonymous visitors on such a channel still see no prices: the migration below carries that
  half of the flag over. A channel that had `isPublic = false` **and** its own value for
  `pricing.unauthenticated_display_mode` keeps that value, so its anonymous visitors now see prices if
  that value is a priced mode. A new channel, the boot-time default channel included, no longer starts
  with prices hidden from everyone; it follows the chain like any other.

  The display-mode chain itself is unchanged (owner ruling of 2026-10-28): a product or category
  override takes precedence over the channel's `pricing.unauthenticated_display_mode`, also for
  anonymous visitors, so a product overridden to `gross_only` shows its price to guests on a channel
  whose guest mode is `none`. An organization override still applies to signed-in buyers only.

  - **`@endora-commerce/platform`.** New migration `Migration20261028T173317CoreSalesChannelsRetireIsPublic`
    (core): every channel with `is_public = false` and no value of its own for
    `pricing.unauthenticated_display_mode` gets `"none"` as its per-channel value, then
    `sales_channels.is_public` is dropped. It refuses — rather than migrating into showing prices — a
    database that has a non-public channel but no registered `pricing.unauthenticated_display_mode`
    setting; start the platform once on the previous release, so the settings reconciler registers
    it, and migrate again. Because the column is dropped, stop processes running the previous release
    before migrating. `SalesChannel.isPublic` and `CachedChannel.isPublic` are removed;
    `SALES_CHANNELS_CACHE_KEY_PREFIX` moves from `sales-channels:v3:` to `sales-channels:v4:`, so no
    process reads an entry cached in the other shape. The default-channel reconciler no longer sets
    the flag.
  - **`@endora-commerce/contracts`.** `ResolvedSearchChannel.isPublic` is removed — drop it from the
    context you hand `SearchQueryPort`. No public HTTP shape carried the flag, so no response changes
    shape. The `SALES_CHANNEL_AUDIT_ACTIONS` documentation now says who writes each row: the identity
    Commands (with `stateBefore` / `stateAfter` snapshots) since #484.
  - **`@endora-commerce/mod-catalog`.** `CatalogResolvedChannel.isPublic` and the `isPublic` field of
    `ProductLinkService`'s storefront context are removed. The catalogue no longer skips pricing on
    a channel: prices follow the viewer's display mode (a viewer whose mode is `none` gets the
    withheld answer, `resolvedPrice.displayMode: 'none'`, where the channel used to answer
    `resolvedPrice: null`). The price controls are refused only where the page's display mode is
    `none`; the reason "This sales channel does not publish prices…" is gone.
  - **`@endora-commerce/mod-search`.** The service's `ResolvedSearchChannel.isPublic` is removed, and
    hits are always resolved for the viewer.
  - **`@endora-commerce/mod-comparisons`.** A comparison is priced for the viewer on every channel.
  - **`@endora-commerce/mod-sales-channels`.** The channel form's _Open to anonymous visitors_ hint
    gains a second line pointing to the guest display mode, with a link to _Pricing settings_
    (`identity.anonymousAccess.pricesHint`, `identity.anonymousAccess.pricesLink`, English and
    Polish). New channels are no longer written with the flag.
  - **`@endora-commerce/mod-price-lists`, `@endora-commerce/mod-i18n`.** _Pricing settings_ states,
    under the two default modes, that a channel's own value wins over them and that a product or
    category override takes precedence over both, for anonymous visitors too
    (`priceLists.displayModes.settings.precedenceHint`).
  - **`@endora-commerce/demo-composition`.** The `pl_b2b_vip` channel is created without the flag and
    a new step, _the VIP channel hides prices until sign-in_, sets its
    `pricing.unauthenticated_display_mode` to `none`; its signed-in buyers see prices. `pl_retail`
    publishes prices to everyone, as before.
  - **`@endora-commerce/mod-settings`, `@endora-commerce/cli`.** Comments only: the cache-clear
    namespace names the new key prefix, and the channel-resolution rule no longer cites the flag.

- 302e5ce: A price-sorted or price-filtered catalogue cursor no longer reveals anything about a product the
  viewer may not see (issue #497). Such a cursor was base64 of JSON. A page cut by its scan budget
  continues from where its scan stopped, which can be a product hidden from the viewer, and under a
  price sort that position held the product's resolved price and id; a full page ended on its last
  card, whose price the viewer's display mode may withhold while the price order still ranks it.

  - **`@endora-commerce/mod-catalog`.** Every cursor the price walks issue —
    `GET /api/v1/catalog/products` and the external catalogue API with `sort=price`, `sort=-price`,
    or `minPrice` / `maxPrice` under another sort — is sealed: it decodes to nothing and cannot be
    altered or forged. Paging is unchanged: a budget-cut page is still short or empty with
    `hasMore: true`, the walk still moves forward, and it still meets every product it shows once.
    The module now resolves the container value `cursorSeal` (`CatalogCradle.cursorSeal`), and
    `CatalogQueryService` takes it as a new last constructor argument; a price walk without it
    throws. The default listing's cursor is unchanged.
  - **Cursors in flight.** A price-walk cursor of the old, readable format — a storefront link held
    across the upgrade — no longer continues the walk: it is discarded like any cursor that does not
    parse, and the listing answers its first page (`200`, not `400`). So does a cursor that was
    altered, and every price-walk cursor issued before the instance's `SESSION_COOKIE_SECRET` changes.
  - **`@endora-commerce/platform`.** New `createCursorSeal(secret)` on `./composition`: AES-256-GCM
    from `node:crypto`, its keys derived with HKDF from the secret, the purpose bound as additional
    data, the plaintext padded to 128-byte blocks so a token's length does not follow an amount's
    digits. Deterministic (a synthetic IV, an HMAC of purpose and payload): one position seals to
    one token, so a storefront's next-page link stays one URL a cache and a crawler can reuse.
    `composeApp` registers `cursorSeal: createCursorSeal(process.env.SESSION_COOKIE_SECRET)`; no new
    environment input. The key is derived on first use, so a composition without a session
    key is not refused, and a seal or an open without one throws.
  - **`@endora-commerce/test-kit`.** `composeTestServer` registers a `cursorSeal` with a pinned test
    key; a harness's own `values.cursorSeal` overrides it.

- b25d8be: A blog post's related products are shown as product cards priced for the viewer (issue #590).

  - **`@endora-commerce/contracts`** — `productListQuerySchema` gains an optional `ids`
    (`productListIdsSchema`: a comma-separated list of distinct uuids, at most
    `PRODUCT_LIST_MAX_IDS` = 24). `blogResolvedPostSchema` gains an optional `relatedProductIds`:
    the post's related products by id, in the editor's order, with no price. Additive; a payload
    without either still parses.
  - **Deprecated, removed in a later minor:** `blogProductCardSchema`, the `BlogProductCard` type and
    `blogResolvedPostSchema.relatedProducts`. No shipped composition ever filled them, and their
    `price` could not be a correct one: the post payload is cached per channel and language for
    every visitor. Read `relatedProductIds` and fetch the products from
    `GET /api/v1/catalog/products?ids=…` as the viewer instead.
  - **`@endora-commerce/mod-catalog`** — `GET /api/v1/catalog/products?ids=<id>,<id>` restricts the
    listing to the named products: the subset the viewer may see, priced like any listing card for
    that viewer, in the listing's order, always from PostgreSQL. More than 24 ids or a value that is
    not a uuid is `400 VALIDATION_FAILED`.
  - **`@endora-commerce/mod-blog`** — the storefront post payload carries `relatedProductIds`.
    `BlogStorefrontDeps.resolveProductCard` is deprecated: nothing reads what it produces any more,
    and it is removed in a later minor.

### Patch Changes

- 9b45768: `ModalDialog` takes two optional props: `widthClassName` replaces the panel's default `max-w-lg`, and `dismissOnScrim={false}` keeps a press on the scrim from closing a dialog that holds unsaved input (Escape and the dialog's own buttons still close it). Existing callers are unaffected. The product browser draws an archived product's status as a neutral outline beside the catalogue's Archived pill.

  The catalog's bulk edit is one `ModalDialog`: bulk Archive / Restore is confirmed in a second step of the same dialog, focus moves to the outcome's heading, an inline result no longer links to an operation page that does not exist, and a queued Archive / Restore says so and links to its operation. The product list keeps the archived empty-state copy for an unfiltered Archived tab, offers to repeat an empty search among archived products, and shows one coloured pill — Archived — on an archived row; the editor's archived notice carries its Restore action.

- f91e55f: The products list has its own address for the Archived tab, `/catalog/products/archived`, and follows the address after it has loaded: opening that address or a `?status=` link while the list is already on screen switches the tab. A saved view that held the removed Draft status still opens on All, and now says so once, until a tab is chosen or the note is dismissed.
- e4d86da: On the products list's Archived tab, a selection's action bar is **Restore** (primary), Bulk edit and Delete. Restore goes straight to the existing confirmation and summary; Bulk edit opens the form without repeating Restore. The placeholder Edit price is not offered there. Other tabs are unchanged, and Archive stays in the bulk edit dialog.
- 22604fa: The admin attribute response carries `channelScoped` and `languageScoped` (create, update, read and list), so the attribute editor shows the stored scope flags. `adminAttributeResponseSchema` declares both.
- cdf36fd: The products bulk edit offers **Set status in one channel**: a sales channel, optionally one of its languages, and Active, Inactive or Use inherited. It cannot be combined with Status — each is disabled while the other is chosen, and says why. The result names the scope it set, lists the products skipped because they are not in the channel (never added to it) or refused by the completeness check, and those switched on with values missing; the result table's headings and statuses are translated.
- 9d71126: The product editor says what the completeness check found when a Save changes the status. Where the change switched the product on with values missing, the page names them by sales channel and language ("B2C shop · DE: name, attribute material") instead of "Saved."; where the check refuses the change, it names every channel and language that blocked it, says the product's details were not saved and keeps the edits in the form. The error code never reaches the operator.
- 1a6c47e: The product editor's SEO tab gains a **URL keys** panel: the global key, a key per language and a key per sales channel and language (an empty field uses the inherited key; a key left behind by a channel the product left is shown as no longer used and can be removed), the storefront URL each channel and language ends up with, and — while the SEO module is on — the redirects old keys keep, each deletable after a confirmation. A key another product uses is refused naming that product; a key that is another product's redirect asks first, naming the product that loses it.
- bf60414: Product editor review fixes for product data scopes:

  - A save refused by the completeness check writes nothing — the staged channel overrides and gallery edits are written only after the product itself is accepted.
  - Staged gallery edits survive switching tabs and count as unsaved changes; while any are staged, adding or removing an image waits for Save. Removing an image and the image preview use the admin dialog.
  - The scope overview asks before resetting a text value or deleting a value that no longer applies; channel and language values sit in their own column and row; focus returns to the overview after a reset.
  - One vocabulary: **Use inherited** returns a value to the inherited one, **No longer applies** names a value the resolution ignores.
  - The URL keys panel works when the product's channels cannot be read, asks again when a confirmed takeover meets another redirect, marks a refused key's field and shows the inherited key as text.
  - Packaging units are read-only without `catalog:write`; the attachment and packaging-unit dialogs share their error wording, a saving state and a question before unsaved edits are dropped.
  - The bulk result names products by name and SKU and links a scoped-status row to the product's Scopes tab (`?tab=scopes` opens it); the scoped status has no preselected value.

- a76d6ee: - The product detail's `seo` block is `seo`'s per-field resolution at the request's sales channel and language (`seoProductMetaPort`, declared `degrades-without`): operator overrides — including per-language overrides saved before this release, which were stored but not shown — are now served; with `seo` switched off the derived metadata is served as before.
  - The product page answers `410 PRODUCT_ARCHIVED` only for an archived product (`archived_at` set). A product that is `inactive` and not archived answers the absent product's `404`.
- fd2ac2d: A sales channel's default language now counts as offered on every catalog write and admin read, as it already did on the storefront: a value override, a per-language scope status or a channel URL key in the channel's default language is accepted even when the channel's `languages` list omits it, and the product scopes, scope overview, URL keys and scope context responses list that default among the channel's languages instead of reporting rows in it as orphaned.
- 07f3764: Minimum order quantity and "returnable" per sales channel (product data scopes, FR-100).

  - **Behaviour change:** a product's channel override of its minimum order quantity or its returnable flag (`product_channel_scopes`, written through `PATCH /api/v1/admin/catalog/products/:id/scopes`) now applies in that channel. Adding to the basket (single, batch and quick-order build), the basket view, submitting a basket for approval, the checkout preview, placement, the admin order preview, quote requests (create, draft edit, resubmit, the operator's per-line warning) and the buyer's quick-order import judge the minimum of the basket's, order's or request's channel; a channel minimum of 1 means no minimum there. Placement stamps `order_items.returnable_at_purchase` from the order channel's flag, so returns follow it. Without an override nothing changes.
  - **Storefront read model:** `minOrderQuantity` on the product detail and listing summaries is the request channel's value.
  - **Contracts:** new `withChannelOrderRules(records, rules)` puts the rules of `catalogProductAvailabilityPort.effectiveOrderRules` into a set of product records for one seam; `CatalogProductRecord.minOrderQuantity` / `returnable` keep meaning the global values.

- 0e33ca9: The Carousel gains arrow placement per breakpoint, an arrow look, a grid layout and a category filter; carousel images gain a caption scrim, link tiles a ratio per breakpoint, and `cms.Tabs` a tab bar look.

  Nothing changes for a block that does not use them: the default markup and look are the ones the blocks had.

  - **Arrow placement per breakpoint.** `controlsPlacement` (`'below' | 'header' | 'overlay'`, or one per breakpoint) is a top-level, responsive prop on the Responsive tab of the Carousel, `catalog.ProductSlider` and `blog.LatestPosts`. It replaces the `placement` key inside `controls`. A placement stored there is still honoured, and the editor's `resolveData` moves it to `controlsPlacement` (`carouselPlacementMoved` in `carousel/carousel-parts`). For a stored slider, `contentSliderFromLegacy` now also writes `controlsPlacement`. `CarouselShell`'s `controlsPlacement` prop accepts a responsive value. Each placement in use is rendered once, and the stylesheet removes it where it does not apply (`cmsc-pb-carousel__controls--off-sm|md|lg`).
  - **Arrow look.** `controls.arrowVariant` (`default | outline | solid`), `arrowShape` (`round | square`), `arrowSize` (`s | m | l`, 32/36/44 px) and `arrowColor` (a brand token or a hex). They map to the `CarouselShell` props of the same names, rendered as root classes and `--pb-arrow-color`.
  - **Grid layout.** On the Carousel, `layout: 'carousel' | 'grid'` and `columns` (1–6, responsive). `CarouselShell` takes `layout` and `columns`: the grid is a list of items in `--pb-cols(-md|-lg)` columns, with no controls and no autoplay. In the editor, the action bar has no page navigation for a grid.
  - **Filter.** The Carousel's `filter` prop is `{show, allLabel, tags: [{tag, label}]}`. Every item block and `cms.Slide` take `tags` (comma-separated keys), written as `data-pb-tags`. The new `carousel/carousel-filter` module exports `parseItemTags`, `itemTagsAttribute`, `ITEM_TAGS_FIELD`, `carouselFilterFromProps` and `CarouselFilterBar`, and `CarouselShell` takes a `filter` prop. The bar is a `toolbar` of `aria-pressed` buttons with a single tab stop and a polite count. Filtering hides items in the browser only, so every item stays in the server HTML. `filter.allLabel` and `filter.tags[].label` are declared translatable. `CmsCarouselLabelText` gains `filter`, `filterAll` and `filterCount`.
  - **Caption scrim.** `cms.CarouselImage` gains `captionScrim: {kind: 'none' | 'gradient' | 'solid', strength}`, for captions placed over the image.
  - **Link tile ratio.** `cms.LinkTile.ratio` may differ per breakpoint, and is listed in the block's `responsiveFields`.
  - **Tab bar look.** `cms.Tabs` gains `tabStyle: {size, barBackground, barBorderColor, activeBackground, activeColor, inactiveBackground, inactiveColor}`. The colours are written as `--cmsc-tabs-*` custom properties, which fall back to today's colours. A bar background or border draws the bar, as a capsule around pills. On a narrow screen the tabs still wrap.
  - **`BoxStyled`** takes an `attributes` prop for `data-*` attributes.

  The `cms`, `catalog` and `blog` bundles carry the English and Polish field labels. The `controls.fields.placement` keys are replaced by `controlsPlacement`.

- 473ef09: Storefront links on the basket, the search results, comparisons and the quick-order type-ahead use the product's effective URL key at the request's sales channel and language (product data scopes), as the product page and the catalogue listing already did.

  - **Behaviour change for API clients:** `productSlug` of a basket line and of an up-sell candidate, `slug` of a Meilisearch result card, of a comparison column and of a quick-order search hit is the channel × language key, else the language key, else the global key. A product with its own key in a language used to be linked by its global key, which answers 404 in that language when `seo` is off. A basket line whose product is unavailable still has `productSlug: null`.
  - **Also:** a Meilisearch result card and a comparison column report the request channel's `minOrderQuantity`.
  - `search` and `comparisons` resolve `catalogProductUrlKeyReadPort`; `catalog` is already a dependency of both.

- 6789af2: Gallery labels and order are audited like the rest of a gallery item. A `PATCH …/gallery/:itemId` body carrying `labels` runs the Command `product.media.update`: the labels are replaced on the Command's transaction under the product row lock (a refused label rolls the whole write back), and the audit entry's `before` / `after` carry `labels`. With `?replace=true` the entry restores this item only, not the label another item lost. `PUT …/gallery/order` runs as `product.media.update` in one transaction, with `orderedGalleryItemIds` before and after, and announces `product.updated.v1` `['media']`; an unchanged order or label set writes nothing. Deleting a gallery item or an attachment writes one audit entry (`gallery_item.delete`, `product_attachment.delete`); the route-level `gallery.delete`, `gallery.reorder` and `attachment.delete` rows are no longer written beside them.
- 9a38360: **BREAKING — `cartViewLineSchema.productSlug` is `string | null | undefined`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range. A basket line whose product is unavailable carries `productSlug: null`, so a reader that typed it as `string | undefined` must handle `null` (render the line without a product link); `productSku` is new beside it.

  Product data scopes reach the basket view and the two external API seams that did not follow them yet.

  - **Basket view:** a line whose product is no longer available at the basket's sales channel and language keeps its `productName` and `productSku`, reads `unavailable: true` (`unavailableReason: 'not_purchasable'`), and has `productSlug: null`, so the storefront shows it without a link to a product page that answers `404` there. Placing the order still refuses it. `cartViewLineSchema` types `productSlug` as nullable and gains `productSku`.
  - **External order intake** (`POST /api/v1/external/orders`): after the existing per-line checks, every line's product must be available at the key's sales channel (its default language) to the calling key's Organization — not switched off there, inside its publication window, admitted by the channel's audience rule. A product that is not answers what a product hidden from the bound Organization already answered: `404 PRODUCT_NOT_FOUND`, no name, nothing placed. An unknown or unpublished SKU keeps its per-line `422 VALIDATION_FAILED` (`SKU_NOT_IN_ASSORTMENT`), which takes precedence. The availability rule decides the status, so the SKU read no longer drops a product that is off globally: one that is on in the key's channel is orderable, one that is off there answers the `404`. `OrderApiIntakeService` takes `catalogAvailability`, and `place` takes the caller's `audience`.
  - **External bulk prices** (`POST /api/v1/external/catalog/prices`): a product not available to the calling key's Organization at the key's channel gets no price and reads `sku_not_in_assortment` — before, a product restricted away from that Organization was priced. `resolveBulkPrices` takes the caller's `audience`; the external catalogue namespace is mounted only with `catalog`'s own availability port.

- 0e33ca9: The dark scheme's decorative backdrop can be given as a URL, `cms.Tabs` can keep its tab bar in one scrolling line, and a `cms.Column` can distribute its blocks vertically and reorder them per breakpoint.

  Nothing changes for a page that does not use them: the default markup and look are the ones the blocks had.

  - **Backdrop by URL.** The brand tokens' schemes gain an optional `decorativeUrl`, validated by the new `brandMediaUrlSchema` and `BRAND_MEDIA_URL_RE` in `@endora-commerce/contracts`. It accepts an `https:` URL, or a path starting with `/`, of up to 2048 characters, with no quotes, parentheses, backslashes, angle brackets or whitespace. The library asset (`decorativeAssetId`) wins when both are set. `brandTokensToCss` takes a new `mediaUrl` option, which rebases a `/path` (the storefront and the admin pass their API origin). It checks the stored value again and writes it as an escaped CSS string. The brand screen has a **Decorative backdrop URL** field under the dark scheme's asset picker. `@endora-commerce/page-builder-core/brand-tokens` re-exports `BRAND_MEDIA_URL_RE`.
  - **Scrolling tab bar.** `cms.Tabs` gains `barOverflow: 'wrap' | 'scroll'`. Unset, it wraps as before. `scroll` adds `cmsc-pb-tabs--scroll` and keeps the bar in one line that scrolls sideways inside the block, with scroll snapping and no page overflow. The roles and the keyboard model are unchanged. A tab chosen with the pointer is scrolled into the bar's view. The tab focus ring (`.cmsc-pb-tabs__tab:focus-visible`), lost in an earlier stylesheet edit, is restored.
  - **Column distribution.** `cms.Column` gains `distribute`: `'start'` (the default), `'center'`, `'end'`, `'space-between'` or `'last-to-bottom'`. It is written as `data-pb-distribute`. The column's published block slot now carries the class `cmsc-pb-column-stack`.
  - **Block order per breakpoint.** `withHideOn` offers `stackOrder`: `'auto'`, `'first'`, `'1'`–`'6'` or `'last'`, one value per breakpoint, on the Responsive tab. The field appears only when the block's parent is in the new `BLOCK_ORDER_PARENTS` export (`['cms.Column']`), through a `resolveFields` it now adds to every wrapped block, so no block's static fields change. The value is written on the wrapper as `data-pb-order` and `--pb-order(-md|-lg)`, and the stylesheet reads it as the CSS `order`. Only the visual order changes: the DOM and focus order stay the stored order. `STACK_ORDER_VALUES` and the `StackOrder` type are exported.

  The `cms`, `catalog`, `blog` and `newsletter` bundles carry the English and Polish labels.

- 0e33ca9: Product cards in listings can take an image box colour and a divider, a rich-text "read more" can open with a bare chevron, and buttons can span the full width per breakpoint.

  Nothing changes for a block that does not use them: the default markup and look are the ones the blocks had.

  - **Card image box and divider.** `catalog.ProductGrid` and `catalog.ProductSlider` gain `cardImageBackground` (a brand colour token or a hex value), `cardDivider` (`'none' | 'line'`) and `cardDividerColor`, which is shown only for a line. A colour is written as the image box's inline background. A line adds `cmsc-pb-product-card--divider`, a 1 px bottom border in the chosen colour or the neutral border colour; a showcase card also gets 16 px of padding above the line.
  - **Read more as a chevron.** The rich-text `readMore` node gains `summaryStyle` (`'text' | 'chevron'`, `'text'` by default). `chevron` adds the class `cmsc-read-more--chevron` to the `<details>`, the same through the DOM-free serializer and TipTap's, and is parsed back from it. The sanitiser is unchanged. The stylesheet turns the summary into a 44 px chevron control: its text stays as the accessible name, out of view. The rich-text toolbar gains **Read more as a chevron**.
  - **Full-width buttons per breakpoint.** `cms.Button` gains `fullWidth` (`'auto' | 'full'`, or one per breakpoint), a top-level prop on the Responsive tab. `cms.Hero`, `cms.MediaText`, `cms.CtaCard`, `cms.BackgroundPanel` and `cms.CarouselSplit` gain the block-level `buttonsFullWidth`, which stacks their buttons at the full width; `ButtonSpec` is unchanged. Both are listed in `responsiveFields`. The phone's width writes `cmsc-btn--full` on a button or `cmsc-btn-list--full` on a list; a larger breakpoint whose width differs adds a `--md-*` or `--lg-*` class.

  The `cms` and `catalog` bundles carry the English and Polish field labels.

- 0e33ca9: Carousels can stop at their ends instead of wrapping around, carousel image captions and link tile texts can change colour on hover, and a responsive value saved without a mobile value now applies from the breakpoint that has one.

  Nothing changes for a block that does not use the new options: no option is in any `defaultProps`, and the default markup and look are the ones the blocks had.

  - **Carousel ends.** `loop` (`boolean`) on the Carousel, `catalog.ProductSlider` and `blog.LatestPosts`, hidden for a grid. Unset or `true` keeps today's wrap-around: the previous arrow on the first page goes to the last page, and the next arrow on the last page back to the first. With `false`, `CarouselShell` stops at the first and last page. The arrow at an end gets the native `disabled` attribute and keeps its name, so a screen reader announces it as unavailable. On the first page the previous arrow is already disabled in the server HTML. The arrows follow the scroll position. An arrow disabled while it has focus passes the focus to the other arrow. Autoplay stops on the last page.
  - **Disabled arrow look.** `controls.disabledArrowLook` (`'dim' | 'outline-light' | 'color'`) and `controls.disabledArrowColor` (a brand colour token or a hex value). `dim` is the default (`opacity: 0.4`). The other two looks set the root class `cmsc-pb-carousel--arrow-off-light` or `--arrow-off-color` (with `--pb-arrow-off-color`), and only a carousel that does not loop gets one.
  - **Hover colours.** `cms.CarouselImage.captionHoverColor` and `cms.LinkTile.titleHoverColor` / `labelHoverColor` take a brand colour token or a hex value. The colour applies on hover and on keyboard focus, with a 0.2 s colour transition, or none under reduced motion. Only an item given a colour gets the class (`cmsc-pb-carousel-image--hover-caption`, `cmsc-pb-link-tile--hover-title`, `--hover-label`) and the custom property.
  - **Responsive values without `base`.** `isResponsiveProp` now also accepts an object that holds only `tablet` and/or `desktop`. `normalizeResponsive` gives such a value the caller's fallback as its base, so the breakpoints below the first one with a value render as unset. Before, the whole value was read as unset. The editor's scoped field readers, `ResponsiveRatioControl` and the hand-rolled readers in `cms.Button`, block alignment and `cms.FeatureList` read it the same way. An object with any other key is still a plain value.

  The `cms`, `catalog` and `blog` bundles carry the English and Polish field labels.

- 0e33ca9: The Carousel's filter bar gains an underlined-tabs style and an alignment, the controls below a carousel gain an alignment per breakpoint and the next arrow a style of its own, and carousel images and link tiles gain a text size and font, with a label style for link tiles.

  Nothing changes for a block that does not use them: the default markup and look are the ones the blocks had.

  - **Filter bar style and alignment.** The Carousel's `filter` gains `style: 'pills' | 'underline'` and `align: 'start' | 'center' | 'end'`. `carouselFilterFromProps` passes both through, `CarouselFilterBar` takes `variant` and `align`, and the new `filterBarClassName` writes `cmsc-pb-carousel__filter--underline` and `--align-center|end`. Both looks are the same `toolbar` of `aria-pressed` buttons with a single tab stop.
  - **Controls alignment.** `controlsAlign` (`'center' | 'start' | 'end' | 'between' | 'split'`, or one per breakpoint) is a top-level, responsive prop on the Responsive tab of the Carousel, `catalog.ProductSlider` and `blog.LatestPosts`, hidden for a grid. `CarouselShell` takes `controlsAlign` and writes root classes `cmsc-pb-carousel--ctl-<value>` and `--ctl-md|lg-<value>` only where the value changes. `split` puts the previous and next arrows at the two ends of the row with the dots centred between them. The DOM order of the controls does not change.
  - **The next arrow's own style.** `controls.nextArrowVariant` (`'same' | 'default' | 'outline' | 'solid'`) maps to `CarouselShell`'s `nextArrowVariant`, a root class `cmsc-pb-carousel--next-arrow-<variant>`. Both arrows keep their markup; shape, size and colour stay shared.
  - **Carousel caption typography.** `cms.CarouselImage` gains `captionSize` and `captionSizePx` (a type token or Custom px, per breakpoint, on the Responsive tab) and `captionFont` (`'default' | 'heading' | 'body'`). A chosen size or font wraps the caption's text in `cmsc-pb-carousel-image__caption-text`.
  - **Link tile typography and label style.** `cms.LinkTile` gains `titleSize`/`titleSizePx`/`titleFont`, `labelSize`/`labelSizePx`/`labelFont` and `labelStyle` (`'link' | 'button' | 'none'`). A button label is a `span` carrying the primary button's classes (`cmsc-pb-link-tile__button`) inside the tile's single link.
  - **Shared helper.** The new `components/item-text` module exports `ItemText`, `itemFontField` and `itemFontFamily`.

  The `cms`, `catalog` and `blog` bundles carry the English and Polish field labels.

- 0e33ca9: More layout and typography choices on existing page-builder blocks; with none of them chosen, every block renders as before.

  - `cms.Hero` gains `order`, a list of its elements (eyebrow, title, subheading, statement, text, buttons, social proof) rendered in that order, with the unlisted ones following in the default order, and `mediaWidth: 'content' | 'viewport'`, which lets image or video media reach the window's edges while the texts stay in the hero. Buttons or the social proof placed before another element keep a 20 px space below them.
  - `cms.Accordion` gains `titleLevel` (`none`, `h2`–`h6`: the trigger button inside that heading) and `titleSize` / `titleSizePx` (a type-scale token or Custom px, per breakpoint). Unset, the triggers are bare buttons with today's title.
  - `cms.Text`, `cms.Statement` and `cms.RichContent` gain `textMaxWidth` / `textMaxWidthPx`: a narrow, medium or wide measure or a Custom px per breakpoint, which follows the text's alignment. Unset, the text spans its column.
  - `catalog.ProductGrid` and `catalog.ProductSlider` gain `cardTextLine` (`default`, `summary`, `sku`, `none`), the one line under each card's name; `default` keeps the card style's own (the SKU, or the summary on the showcase card). `CmsProductCardView` accepts `textLine`.
  - The dark scheme's decorative backdrop is documented and tested as an animated SVG: each Section paints its own copy, and reduced motion is the SVG's own media query.

  `@endora-commerce/mod-cms` and `@endora-commerce/mod-catalog` add the field labels in English and Polish; in the page editor, a list whose item is a single choice is summarised by that choice's translated label.

- 0e33ca9: The tab size can differ per breakpoint, carousel arrows can be drawn arrows, inline rich text can hold an icon, and rich-text headings follow the brand type scale.

  Nothing changes for a block that does not use them: the default markup and look are the ones the blocks had.

  - **Tab size per breakpoint.** `cms.Tabs` gains `tabSize` (`'s' | 'm' | 'l'`, or one per breakpoint), a top-level prop on the Responsive tab, listed in the block's `responsiveFields`. It replaces the `size` key of `tabStyle` in the editor. A size stored in `tabStyle.size` still applies, and the editor's `resolveData` moves it to `tabSize` (`tabSizeMoved`). The phone's size writes the existing `cmsc-pb-tabs--size-s|l` class; a larger breakpoint whose size differs adds `cmsc-pb-tabs--size-md-*` or `cmsc-pb-tabs--size-lg-*`.
  - **Arrow icon.** `controls.arrowIcon` (`'chevron' | 'arrow'`) on the Carousel, `catalog.ProductSlider` and `blog.LatestPosts`, and the `CarouselShell` prop `arrowIcon`. `arrow` draws the icon catalog's arrows as inline SVG hidden from assistive technology; the chevron glyphs stay the default.
  - **Inline icon.** `InlineRichText` accepts an `inlineIcon` node (`{type: 'inlineIcon', attrs: {name}}`, the name matching `INLINE_ICON_NAME_RE`), an icon of the page builder's catalog. `InlineRich` renders it as `1em` inline SVG with `aria-hidden`; an unknown name renders nothing. `inlineRichTextToPlain` drops it. The inline rich-text field gains an **Insert icon** button. `inlineIconNode` (in `rich-content-shared`) serializes it as an empty `span.cmsc-inline-icon[data-cms-icon]`, the same through the DOM-free serializer and TipTap's. Page translation carries it as one atomic tag.
  - **Rich-text headings follow the type scale.** For each heading level `h1`–`h6` whose type style is set, `brandTokensToCss` writes one rule giving the headings inside rich text (`cms.RichContent` and the blocks' rich bodies) that level's size, line height, weight and letter spacing. With no brand tokens it writes nothing.

  The `cms`, `catalog` and `blog` bundles carry the English and Polish field labels. The `blocks.tabs.fields.tabStyle.fields.size` keys are replaced by `blocks.tabs.fields.tabSize`.

- 0e33ca9: Block headings and item texts gain a weight, block headings and the hero title gain a maximum width per breakpoint, the controls below a carousel can line up with its first slide, and carousels and product cards now use the brand body font.

  Nothing changes for a block that does not use them: no option is in any `defaultProps`, and the default markup and look are the ones the blocks had.

  - **Brand body font on carousels and product cards.** `.cmsc-pb-carousel` and `.cmsc-pb-product-card` join the zero-specificity group that sets `font-family: var(--cmsb-font-body, inherit)`. The filter bar, the header lead, the controls and the card texts used to keep the storefront's font next to brand-font headings. With no brand font set they inherit the page's font, as before.
  - **Text weight.** `headingWeight` (`'default' | 300 | 400 | 500 | 600 | 700 | 800`) on every block whose heading is a `BlockHeading` with a size: `cms.MediaText`, `cms.BackgroundPanel`, `cms.CtaCard`, `cms.LinkList`, `cms.FeatureList`, `cms.Stats`, `cms.Statement`, and the carousel header of `cms.ContentSlider`, `catalog.ProductGrid`, `catalog.ProductSlider` and `blog.LatestPosts`. `cms.Hero` gains `titleWeight`, and `cms.FeatureList` gains `titleWeight` for its item titles. Item texts gain `cms.CarouselImage.captionWeight` and `cms.LinkTile.titleWeight`/`labelWeight`, as a property of the `ItemText` span. The product listings gain `cardTitleWeight`, which becomes `CmsProductCardView`'s new `nameWeight`. The new `textWeightField` and `textWeightCss` helpers are in `components/typography`.
  - **Heading measure.** `headingMaxWidth`/`headingMaxWidthPx` (a named measure or Custom px, per breakpoint, on the Responsive tab and in `responsiveFields`) on the same blocks except `cms.Statement`, whose `textMaxWidth` already holds its heading. `cms.Hero` gains `titleMaxWidth`/`titleMaxWidthPx`. `BlockHeading` takes `weight`, `maxWidth`, `maxWidthPx` and `align`. A held heading in a centred block stays centred (`data-align`). `section-parts` exports `blockHeadingStyleFields`, `blockHeadingStyle` and `isUnusedHeadingMaxWidthPx`.
  - **Controls aligned to the first slide.** `controlsAlignTo` (`'container' | 'slide'`) on the Carousel, `catalog.ProductSlider` and `blog.LatestPosts`, hidden for a grid. It maps to `CarouselShell`'s `controlsAlignTo` and the root class `cmsc-pb-carousel--ctl-to-slide`. The rows below the track then take one slide's width, so with a bleeding track the controls end where the first slide ends.

  The `cms`, `catalog` and `blog` bundles carry the English and Polish field labels.

- bdef54c: The product editor's SEO tab ends with a new admin zone, `product.editor.seo.after` (props: the product id). `seo` contributes the link to its meta-tag editor there, shown while `seo` is on and the admin holds `catalog:write`; `catalog` no longer names `seo`. The tab's former "Page title (preview)" input, which saved nothing, is gone.
- 3f697a3: The assistant's product mutation tools take at most `PROMPT_PRODUCT_IDS_MAX` (10 000, the bulk product route's cap) product ids: `AssignProductsToCategoryParamsSchema`, `RemoveProductsFromCategoryParamsSchema`, `SetProductStatusParamsSchema`, `SetProductsVisibilityParamsSchema`, `ArchiveProductsParamsSchema` and `RestoreProductsParamsSchema` refuse a longer `productIds`. `PROMPT_PRODUCT_IDS_MAX` is exported. Catalog's tools treat a repeated id as one product, so its preview no longer answers 404 and it is written once; a per-product failure reported to the assistant names only an `HttpError`'s message, `failed` otherwise.
- 3ccf23b: Carousel controls gain scheme-aware dots, an arrow glyph colour, per-breakpoint visibility and a place inside split slides.

  Nothing changes for content that does not use them: unset, every carousel renders the markup it had.

  - **Dots.** The dots of the Carousel, the product slider and the latest posts carousel follow the colour scheme: in a dark scheme the current dot is the scheme's text colour over faint dots (before, both were fixed greys and the current dot was hard to tell apart).
  - **Solid arrows.** `controls.arrowGlyphColor` sets the icon colour of a solid arrow (white by default), so a white solid arrow can carry a dark icon.
  - **Per breakpoint.** `controls.hideArrowsOn` and `controls.hideDotsOn` (the "Hide on" control: mobile, tablet, desktop) hide the arrows or the dots at those widths; a row of controls left empty there is removed.
  - **Header without a heading.** Arrows placed in the header of a carousel with no heading now stand at the header's end, as they do beside a heading (before, at its start).
  - **Inside split slides.** The Carousel's `controlsPlacement` accepts `slide`: each split slide draws the arrows and dots at the end of its text column, and only the slide on screen has operable controls. A carousel of other items keeps its controls below the slides there. `CarouselSlideControls` is exported for blocks that want to draw them.
  - **Markup.** A new root custom property (`--pb-arrow-glyph`) and classes (`cmsc-pb-carousel--arrows-off-*`, `--dots-off-*`, `cmsc-pb-carousel__controls--slide`, `--slide-fallback`); the editor fields carry English and Polish labels.

- 3ccf23b: The button below a product grid or product slider can be centred or aligned right.

  `catalog.ProductGrid` and `catalog.ProductSlider` take `footerButtonAlign` (`start`, `center` or `end`, labelled Left, Center and Right), offered once the footer button has a label. Unset, the button stays at the start as before; the other values add `cmsc-pb-product-listing__footer--center` or `--end`.

- 3ccf23b: Carousel controls: the dots at the start with the arrows at the end, an aligned row inside split slides, and arrows that stay when every slide fits.

  Nothing changes for content that does not use them: unset, every carousel renders the markup it had.

  - **Dots at the start, arrows at the end.** `controlsAlign` accepts `dots-start` per breakpoint (root `cmsc-pb-carousel--ctl(-md|-lg)-dots-start`) on the Carousel, the product slider and the latest posts carousel. The markup and its reading order are unchanged; the stylesheet moves the dots row first.
  - **Inside split slides.** A chosen `controlsAlign` now also aligns the controls drawn inside a split slide (`cmsc-pb-carousel__controls--al-*`, every breakpoint written). Unset, that row keeps its start alignment.
  - **Arrows when everything fits.** `controls.arrowsWhenFit` keeps the controls when every slide is already on screen: both arrows disabled (taking the disabled arrow look, on a looping carousel too) and the dots hidden with their space kept. Off, the controls hide as before. `CarouselShell` takes `keepArrowsWhenFit`.
  - The editor fields carry English and Polish labels.

- 3ccf23b: The product listings' header lead look.

  Nothing changes for content that does not use them: every new option is optional, and a block saved before renders the same markup.

  - **Product grid and product slider.** `leadSize` / `leadSizePx` (per breakpoint), `leadWeight` and `leadColor` for the header's lead, as the latest posts block's lead.
  - The editor fields carry English and Polish labels.

- 3ccf23b: Line heights, weights, sizes and spacing for the call-to-action card, stats, media and text, rich content, carousel headers, the link list, latest posts and the testimonial.

  Nothing changes for content that does not use them: every new option is optional, and a block saved before renders the same markup.

  - **Call-to-action card.** `headingSpace` (a spacing step) sets the space below the heading. `bodyWeight` and `textMaxWidth` / `textMaxWidthPx` (per breakpoint) style the text.
  - **Stats.** `valueLineHeight` (per breakpoint, with a Custom value size).
  - **Media and text.** `featureBodySize` / `featureBodySizePx` (per breakpoint) and `featureBodyWeight` for every feature item's text.
  - **Rich content.** `textWeight`.
  - **Carousel headers.** `headingLineHeight` (per breakpoint, with a Custom heading size) on the carousel, the product slider and grid, and latest posts.
  - **Link list.** `titleLineHeight` (per breakpoint, with a Custom title size) for the row titles.
  - **Latest posts.** `leadWeight` for the header's lead.
  - **Testimonial.** `quoteSize` / `quoteSizePx` (per breakpoint).
  - The editor fields carry English and Polish labels.

- 4cb0a7d: Product data scopes — checkpoint C/E/Q review fixes.

  - **Platform:** new `withSystemScopeActingFor(adminUserId, reason, fn)` in `@endora-commerce/platform/tenancy` — a worker's system scope acting for the admin who queued the work, so its Commands are audited with that admin.
  - **Catalog — audit:** a queued bulk Archive / Restore and a queued bulk scoped-status edit audit each product with the admin who requested the operation (it was a null actor). The API-key upsert `PUT /api/v1/catalog/products/by-sku/:sku` of an existing product is now the audited `product.update` Command, its entry naming the key (`apiKeyId` in the after-state); it is still never checked by the completeness gate.
  - **Catalog — Archive / Restore** lock the product row, so a concurrent single and bulk Archive transition the product once: one audit entry, one `product.archived.v1`.
  - **Catalog:** a composition that cannot build the completeness gate logs one warning instead of running unchecked silently.
  - **SEO:** the cached sitemaps are marked stale on a change of the global status, archive, visibility or organization list, and on `product.archived.v1`, as they already were on the scoped values and URL keys.
  - **Behaviour change for API clients (contracts, SEO):** an override's `ogImageUrl` must be an `http(s)` URL or a path starting with a single `/` (`ogImageUrlSchema`); `javascript:`, `data:` and other schemes are refused with `400 VALIDATION_FAILED`. The read shape accepts any stored string.
  - **Contracts:** `effectiveOrderRules` and `effectiveKeys` are documented as applying no availability — a buyer-facing caller filters with `filterAvailable` first.

- f148418: The storefront probes that take a bare product id follow product data scopes per sales channel and language.

  - **Behaviour change for API clients — price and stock probes:** `GET /api/v1/storefront/products/:id/resolved-price`, `GET /api/v1/storefront/pricing/display-mode/:productId`, `GET /api/v1/storefront/inventory/stock/:id` and both notify-when-available routes (`POST /api/v1/storefront/inventory/notify-when-available`, `POST /api/v1/catalog/products/:id/notify-when-available`) answer only about a product available at the request's channel and language to the caller now. A product that is switched off there, outside its publication window, sold on another channel or outside the channel's audience rule gets each route's existing `404`, the same body an id nobody sells gets; a notify-when-available request for such a product can no longer reach `409 PRODUCT_UNMANAGED_STOCK` or `422 PRODUCT_IN_STOCK`.
  - **Composition:** `price_lists`' plugin options and `inventory`'s plugin options take `catalogAvailability` (`catalogProductAvailabilityPort`), required; `AvailabilityNotificationService` takes it in place of the sales-channel membership port, and `SubscribeInput` gains `languageTag`.
  - **Caching:** `markPersonalisedPricing` now marks every response for an authenticated caller `private, no-store`, not only one naming an organisation; `GET /api/v1/catalog/filters` and `GET /api/v1/catalog/categories` call it, since their counts and tree follow the caller's audience. Anonymous responses stay unstamped.
  - **Product page:** an archived product answers `410` only where it would be available with the archive taken away; otherwise (switched off in that channel or language, outside its window) it answers the absent product's `404`.
  - **Buyer seams name their channel:** `CreateForCustomerOptions.salesChannelId` (and the draft-edit and resubmit options) carry the channel the buyer's route resolved; quick order's pasted-SKU lookup takes it too; the basket asks availability at its own channel. The audience-only answer remains only for callers outside a request.
  - **Helpers:** `@endora-commerce/contracts` exports `toScopeChannel`, `scopeLanguageOf` and `firstLanguageTag`. `BundleService.validateConfiguration` requires its availability filter.

- 4bc5c7f: Every asset reference these modules report is tagged with the `assetId` it points at, and each descriptor answers a batch of assets in one statement (`specs/166-asset-reference-visibility/`). The catalog's category content, CMS content and blog content scans used to run one JSON-path query per asset; each is now one query per batch, walking a document once however many assets are asked. Their references stay unrestricted: they never hide a library file.
- 91dfab5: Linking an existing library file by id refuses a file the administrator may not see in the library exactly as a missing one, and links nothing (`specs/166-asset-reference-visibility/` FR-006). This covers a product's gallery item, attachment and download file (on create), a category's main image, a blog post's and a blog category's main image, and a menu item's asset target and icon. Before, these links made such a file visible to every library reader. A file id that names no file now answers `404 NOT_FOUND` for the product download, the category image and the blog images, where it used to fail with a server error; the menu keeps its `400 MEGAMENU_ASSET_KIND_MISMATCH`.
- 9b3e7f0: The megamenu becomes the storefront's navigation bar (`specs/168-megamenu-navigation-bar/`, issue #522).

  **Breaking** (owner ruling: no backward compatibility for stored menus or the megamenu wire contract):

  - A top-level item is a **tab** and must carry a `presentation` — `link`, `dropdown`, `mega` or `catalog` — and may carry an `alignment` (`start`, `end`); no other item may carry either. `PUT /api/v1/admin/megamenu/menus/:id/items` refuses a tab without one, a tab of kind `asset`, `cms-block-embed` or `category-tree` (`400 MEGAMENU_KIND_NOT_ALLOWED_AS_TAB`), a `link` tab with children or of kind `group` (`400 MEGAMENU_LINK_TAB_INVALID`), and an `external-link`, `button` or `group` with no label (`400 MEGAMENU_LABEL_REQUIRED`).
  - `ResolvedMenuItem.id` and `parentId` are strings, not uuids: a category a `category-tree` expands to has the id `<tree item id>:<category id>`. Tabs carry `presentation` and `alignment`. A `category-tree` never appears in a resolved tree.
  - The migration `20261029T162855_megamenu_navigation_bar` adds `presentation`, `alignment` and `audience` to `megamenu_items` and makes every stored top-level item a start-aligned `mega` tab; nothing else is converted. The Redis prefix moves to `megamenu:v2:`.
  - The storefront header renders the menu's tabs and nothing else: the hard-coded _Wszystkie kategorie_ trigger and Quick Order button are gone, and so is the mobile drawer's Quick Order promo. A deployment that wants them configures them as tabs; the demo menu does.

  Added:

  - `@endora-commerce/contracts`: item kinds `group` (a heading; a column of a `mega` panel) and `category-tree` (`{ rootCategoryId, depth: 1–3 }`); `megamenuPresentationSchema`, `megamenuAlignmentSchema`, `megamenuAudienceSchema`, `MEGAMENU_TAB_KINDS`, `MEGAMENU_LABEL_INHERITING_KINDS`; `CmsPageReadPort.findStorefrontLinks`; `effectiveCustomerGroupId`, moved from `@endora-commerce/mod-price-lists`, which re-exports it.
  - `@endora-commerce/mod-megamenu`: a `category-tree` expands to the catalogue's live categories on every resolution, from one catalogue read; an empty label on a category link, page link or tree inherits the target's name; a page link follows the page's name, slug and parent path per language. Every item has an audience — everyone, guests, signed-in customers, or customers whose effective customer group is one of the chosen ones — and the storefront API answers each visitor only their items, with `Cache-Control: private, no-store` for an identified caller. Every write runs as a Command with one audit entry (`megamenu.*`), and the module joins the Command Bus coverage check. New dependencies on `customer_accounts` and `organizations`, both non-deactivatable. The editor shows a tab's presentation and alignment, offers the kinds a level allows, sets audiences with customer groups, configures category trees, and marks hidden items in the tree.
  - `@endora-commerce/mod-megamenu`: a tab with a link of its own and a panel can follow its link on click (`clickNavigates`, migration `20261029T190956_megamenu_tab_click_navigates`); the storefront renders it as its link plus a separate toggle for the panel. The `catalog` presentation is named _Panel with side list_ in the editor, and its _All in …_ link appears only for a category.
  - `@endora-commerce/mod-cms`: `findStorefrontLinks(ids, { salesChannelId, language, channelDefaultLanguage })` on the page read port — a page's localised name and its URL in the channel's tree for that language.
  - `@endora-commerce/mod-settings`: the cache flush names `megamenu:v2:*`.
  - `@endora-commerce/mod-catalog`: the demo categories carry Polish names.
  - `@endora-commerce/demo-composition`: the demo menu is a _Wszystkie kategorie_ catalogue tab over the demo category tree, and a Quick Order button at the end of the bar.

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

- 0a816a0: Display mode `none` now withholds every amount on the server (issue #491). Until now it hid prices
  in the storefront only: the API still sent the price, the base, the sale, the list price and every
  tier — a buyer's own included — so a shop configured to show prices only after sign-in
  (`pricing.unauthenticated_display_mode = none`) disclosed them to anyone reading the network tab.

  - **`@endora-commerce/mod-price-lists`.** Where the viewer's display mode resolves to `none`,
    `resolveListingPriceDetails` answers `price: { source: 'none' }`, `basePrice` and `salePrice`
    `null`, no `listPrice` and every `tiers` entry `null`; `resolveListingPrices` answers the `none`
    arm; `resolveEngine` names no book, bracket, sale, source or compare-at. `displayMode: 'none'`
    stays, so the storefront still renders "price on request". The catalogue listing, product page,
    home cards, search hits and suggestions, comparisons, product links and
    `GET /api/v1/storefront/products/:id/resolved-price` therefore send no amount. A line
    (`resolveLinePrices`) keeps its amount beside the mode — it is the charging path, which the cart,
    the admin order preview and order intake refuse as quote-only.
  - **Price sort and range.** A product whose own display-mode step (its override, else its
    category's) is `none` is left out of the price surface: a price-sorted listing shows it after the
    priced products, in both directions, and a price range leaves it out. This replaces spec 086's
    clarification 2, under which such a product kept its position in the order. A product or
    category display-mode override now marks the products it concerns for the surface worker, so the
    order follows it at the worker's turnaround, like a price change. `PriceListService` gains
    `anyProductStepWithholds()`; `BookPricingDeps` gains the optional `anyProductStepWithholds`.
  - **`@endora-commerce/contracts`.** New `displayModeWithholdsAmounts(mode)`, the one statement of
    the rule for a consumer that publishes a line amount. The documentation of
    `productResolvedPriceSchema`, `resolvedPriceEngineSchema`, `ListingPrice`, `ListingPriceDetail`
    and `LinePriceResult` says what each carries under `none`; no shape changes.
  - **`@endora-commerce/mod-catalog`.** The external catalogue API (`/api/v1/external/catalog/*`)
    withholds a bound key's price, tier ladder and bulk price for a product whose display mode is
    `none` for the bound Organization: `price: null` with `priceUnavailable: true`, no `priceTiers`
    rung, and `reason: 'price_unavailable'` in a bulk answer.

  **Behaviour change for API consumers.** A client that read amounts under `displayMode: 'none'` —
  none should have — now reads `null`. Product feeds are unchanged: a feed publishes deliberately.

- bd7968e: Every sidebar screen of these eight modules can now be found from the command palette (⌘K / CTRL+K), with English and Polish labels and search keywords. Each action carries the permission code of the screen it opens, so the palette never offers a screen the operator is refused.

  - `@endora-commerce/mod-catalog` declares `open-attribute-sets`, `open-attachment-types` and `open-bulk-operations` (`catalog:read`).
  - `@endora-commerce/mod-crm` declares `open-crm-tags` and `open-crm-workflow` (`crm:configure`).
  - `@endora-commerce/mod-inventory` declares `open-warehouses`, `open-low-stock` and `open-stock-notifications` (`inventory:read`), and `import-stock` (`inventory:write`).
  - `@endora-commerce/mod-newsletter` declares `open-newsletter-tags` and `open-newsletter-blocks` (`newsletter:read`), and `open-newsletter-provider` (`newsletter:write`).
  - `@endora-commerce/mod-orders` declares `new-order` for the order-entry form (`orders:write`).
  - `@endora-commerce/mod-projects` declares `open-project-roles` and `open-project-loss-reasons` (`projects:configure`).
  - `@endora-commerce/mod-promotions` declares `open-promotion-rules` (`promotions:read`).
  - `@endora-commerce/mod-settings` declares `open-setting-groups` (`settings:read`) and `clear-cache` (`settings:write`).

- c99b4cd: The command-palette actions of the commerce modules (`carts`, `catalog`, `comparisons`, `credit_limits`, `customer_accounts`, `customers`, `custom_fields`, `delivery_methods`, `dictionaries`, `document_templates`, `import_export`, `inventory`, `invoice_ledger`, `invoices`, `payment_methods`, `price_lists`, `product_feeds`, `promotions`, `quote_requests`, `sales_channels`, `taxes`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560), and the ones that had been written without diacritics now carry them (`utwórz cennik`, `wyjaśnienie ceny`, `kolejność cen`). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
- c72a83e: A bulk operation's log trail is readable in each administrator's language.

  - `@endora-commerce/contracts`: `bulkOperationLogEntrySchema` gains an optional `messageKey`
    (`{ key, params? }`, a key in `catalog`'s bundle and the values that fill it) beside
    `message`, which stays the finished English sentence.
  - `mod-catalog`: new log entries store `messageKey` and an English `message` where they stored
    a Polish sentence; the bulk-operations detail screen draws the key in the reader's language
    and falls back to `message` — so entries written before this release still show as they
    did. A Polish reader sees the same sentences as before. New bundle keys:
    `bulkOperations.log.*`.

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
- Updated dependencies [24ef6aa]
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [c99b4cd]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
- Updated dependencies [df95f59]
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
- Updated dependencies [55864a1]
- Updated dependencies [883d192]
- Updated dependencies [5114576]
- Updated dependencies [8f7c38e]
- Updated dependencies [1846755]
  - @endora-commerce/admin-kit@0.109.0
  - @endora-commerce/platform@0.109.0
  - @endora-commerce/contracts@0.109.0
  - @endora-commerce/mod-custom-fields@0.109.0

## 0.108.0

### Minor Changes

- 0bd5a2b: Products carry a minimum order quantity and a **Returnable** flag; packaging units carry a minimum number of units.

  - **Upgrade note (FR-034): every existing product becomes not returnable for new orders.** The new `products.returnable` column defaults to `false`, so lines of orders placed after the upgrade are not returnable until their products are marked. Mark them in bulk: select the products on the product list and use **Bulk edit → Returnable → Yes — returnable**. Orders placed before the upgrade are unaffected — their lines carry no recorded value and stay returnable.
  - **Behaviour change for API clients.** `POST`/`PATCH /api/v1/admin/catalog/products[/:id]` accept `minOrderQuantity` (integer 1–1 000 000, or `null` to clear) and `returnable`; the admin product response carries both. `minOrderQuantity` on a `grouped`, `bundle` or `virtual` product is refused with `422 VALIDATION_FAILED`; a value outside the range with `400`. `POST /api/v1/admin/catalog/products/bulk-update` accepts `returnable` and writes one audit entry per product it changes. Packaging-unit create/update accept `minOrderUnits` (same range), and the response always carries it; the in-process `CatalogPackagingPort` accepts the same optional field.
  - **Storefront reads:** product detail and product list summaries carry `minOrderQuantity` (`null` when none or when the type takes no minimum); the product detail's `packagingUnits[]` carry `minOrderUnits`.
  - **Read port:** `CatalogProductReadPort` records gain `minOrderQuantity`, `returnable` and `minOrderUnits`, and the port gains `listPackagingUnitsByProductIds(productIds)`. **Implementers of typed `CatalogProductReadPort` stubs must add it**, and its callers must pass only product ids they have already vetted for visibility.
  - **Duplicate** does not copy either rule: the copy starts with no minimum and not returnable.
  - The admin product editor gains an **Order rules** card (Inventory tab), the packaging-unit editor a **Minimum (units)** column, and the bulk edit a **Returnable** section. The card is built from the admin kit's `Checkbox`, `Input` and `Button`; a refused unit minimum stays marked invalid (`aria-invalid`, with its message) until its value changes, even across another save on the editor. New error sentences in both bundles for `PRODUCT_BELOW_MINIMUM_QUANTITY`, `PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` and `PACKAGING_UNIT_MISMATCH`.
  - Migration `20261016T082008_catalog_order_rules.ts` adds `products.min_order_quantity`, `products.returnable` and `product_packaging_units.min_order_units`.

- 14bcf1d: A product has no price of its own any more (feature 160, FR-042, FR-043): prices are rows of price books.

  - **Removed, not converted.** Migration `20261022T111811_catalog_price_fields_removed` drops `product_variants.price_override` and strips the `defaultPrice` and `price` keys from `products.attribute_values`. The `ProductVariant.priceOverride` property and the `priceOverride` field of the variant DTOs, the admin variant read and `CatalogProductVariantRecord` are gone.
  - **Refused.** `POST`/`PATCH /api/v1/admin/catalog/products[/:id]` naming `attributeValues.defaultPrice` or `attributeValues.price` (or either at the top level), and `POST`/`PATCH …/products/:productId/variants[/:variantId]` naming `priceOverride`, answer `400 PRICE_SET_IN_PRICE_BOOKS` and write nothing. Old: `PATCH …/products/:id` with `{ attributeValues: { defaultPrice: 49.99 } }`, or a variant with `{ priceOverride: 49.99 }`. New: `PUT /api/v1/admin/price-books/base-prices/:productId` with the product's tiers and its variants' rows, per currency.
  - **Admin.** The product editor's _Default unit price_ field and the variant table's _Price override_ column and field are removed; the attribute-set swap no longer keeps a `defaultPrice` key.
  - **Listing.** Price sort and the price range read the price surface; the unpriced tail has no `defaultPrice` arm. Listings, product detail, product links and the external catalogue API pass variants to the pricing port and render the source, compare-at and "from" prices.
  - **Demo.** The catalogue demo writes no `defaultPrice`; `price_lists`' demo step prices the demo products (_Screws 0200_ at 100 PLN).

- 301a69f: An admin read of a product's variants (feature 161, Checkpoint 5 review).

  - **`GET /api/v1/admin/catalog/products/:productId/variants`** (`catalog:read`): every variant of the product by SKU, serialized as the variant writes answer them (`id`, `parentProductId`, `sku`, `variantAttributeValues`, `stockLevel`, `createdAt`, `updatedAt`), whatever the product's status, sales channels or audience; an unknown or deleted product is `404`. `CatalogAdminService.listVariants(productId)` is new. The storefront's `GET /api/v1/catalog/products/:id`, which answers an inactive product `410` and an out-of-channel one `404`, is unchanged.
  - **Contracts:** `adminProductVariantSchema`, `adminProductVariantsResponseSchema` and their types.
  - **The price-book grid** expands a product line through this read (the action is absent without `catalog:read`).

- af57b55: Feature 161 (G14, G15) on the catalogue.

  - **List price on the cards and the product page (G14).** `GET /api/v1/catalog/products` and `GET /api/v1/catalog/products/:idOrSlug` carry `resolvedPrice.listPrice: { amount, currency }` when the pricing engine answers one (`pricing.show_list_price` on and the channel's everyone price above the buyer's). Absent otherwise; nothing else in the summary changes.
  - **Stored admin name and search keys (G15, `specs/161-price-book-editor/research.md` R14).** Migration `20261022T182523_catalog_admin_name_keys` adds `create extension if not exists pg_trgm`, the IMMUTABLE SQL functions `catalog_admin_fold`, `catalog_admin_display_name` and `catalog_admin_name_key`, the generated stored columns `products.admin_name_key_en|pl` (collation `"C"`) and `admin_search_key_en|pl`, the btree `products_admin_order_en|pl` and the GIN trigram indexes `products_admin_search_en|pl_trgm` and `product_variants_sku_lower_trgm`. Postgres maintains the columns on every write; `Product` maps them read-only (`adminNameKeyEn`, `adminNameKeyPl`, `adminSearchKeyEn`, `adminSearchKeyPl`: generated, lazy, hidden). The migration rewrites `products` (seconds at 50 000 rows).
  - **`CatalogProductReadService.pageProductsByAdminName({ membership, language, search?, offset, limit, withTotal? })` (G15)** — one page of the products a caller's membership subquery names, by the stored key of the admin language (`en`, `pl`; others read `en`), then SKU, then id, with the total; `search` matches the folded shown name, the SKU or a variant's SKU, literally. One statement without a search, two with one. **Replaces `pageProductIdsByName`**, which is removed. Old: `pageProductIdsByName({ ids, search, language, offset, limit })` → `{ ids, total }`. New: `pageProductsByAdminName({ membership: { sql, params }, search, language, offset, limit })` → `{ ids, total }` (`total` is `null` with `withTotal: false`). The constructor takes an optional `{ sparseSearchLimit }` (default 2 000).

- d2d3d9a: Catalogue reads are priced once and on the customer's own group (D-287 P0).

  - **`ProductSummary.resolvedPrice`** (`basePrice`, `salePrice`, `displayMode`) is emitted on every listing card and on the product detail, from the same resolution as `price` — `CatalogQueryService` now prices through `ListingPriceDetailPort.resolveListingPriceDetails` (its fifth constructor argument is typed `ListingPriceDetailPort`). The product page no longer needs `GET /storefront/products/:id/resolved-price`. `null` where the channel withholds prices.
  - **Customer group.** Listing, product detail and product-link prices pass the signed-in customer's `customerAccountId`, so a customer whose own group overrides their organization's is priced on it — a behaviour change for such customers.
  - **External catalogue API.** `CatalogOrgPriceDecorator` prices summaries, bulk lines and the tier ladder with one `resolveLinePrices` call each, instead of one `resolveLinePrice` per summary, line and rung; its `pricingService` dependency (and `CatalogModuleOptions['pricingService']`) is now `OrgLinePricePort & LinePricesPort & …`.

### Patch Changes

- 8d62ff8: Documentation only (feature 160, FR-048): the module pages describe how prices are determined with price books.

  - `price_lists` ships three pages instead of one: _Price books_ (what a book is, base prices, the four resolution steps, the default precedence, variants, where prices appear, the demo's worked examples, permissions, known limitations and a migration note), _The price-book editor_ (every admin screen) and _Pricing for developers_ (data model, resolver, the batched read path, caching, the price surface, the admin and storefront API, the ports and the conversion from the old model).
  - The pages of `catalog`, `carts`, `orders`, `organizations`, `product_feeds`, `quick_order`, `quote_requests` and `search` describe their prices as resolved from price books, with no product-owned price and no fallback. No code changes.

- e358ccb: Documentation only (feature 160): the module pages follow the targeted refresh of the price surface and the pinned-feed rules of 2026-10-23.

  - `price_lists` — _Pricing for developers_ describes the two kinds of mark (a (profile, product) mark in `price_profile_stale_products`, a whole-profile mark), what each write marks, the worker's pass, `namedListPublishability` and the reference a pinned book's percentages are taken off, and the unpriced shape of `resolved-price`; _Price books_ says how soon a price change shows in a price-sorted listing — within a minute for a targeted change, within five minutes at about 200 profiles for a catalogue-wide one (SC-005, owner ruling 2026-10-24) — and that a list a feed was pinned to is retired, not deleted, by the upgrade. The demo is loaded with `demo seed`, not `demo reset`.
  - `product_feeds` — a pinned price book publishes only while it is active or scheduled within its dates, on the feed's channel and for everyone; the feed page warns otherwise, and a run ends `withdrawn` and withdraws the published file (not a failure: no notification, no delivery; the old file stays downloadable from its run). A feed is pinned through the admin API (issue #414).
  - `catalog` — product, category and attribute events mark on the price surface the products they concern. No code changes.

- 6865b14: Pricing strings (feature 160): the product editor's _Pricing_ tab label is translated (`productEditor.tab.pricing`, _Ceny_ in Polish); `price_lists`' Polish hint names the attribute flag _Reguły cennika_, as the catalogue's attribute screen does; a comment on the cart read's pricing chain no longer describes a product price of its own.
- a2cfed7: A price-sorted listing with no price surface built yet pages to its end.

  While no price order exists for the viewer (right after the 0.108.0 upgrade, on a new channel, before the surface worker has run), `sort=price` is served in the default order. That fallback dropped the cursor too, so every page was page 1 with `hasMore: true` and an infinite scroll never ended. The fallback now returns the default listing's cursor wrapped in the price cursor, and a later page honours it: the walk meets every product once and ends, also when the surface is built in the middle of it.

- 0194c0c: A price-sorted listing walk whose price order goes missing midway (its price surface retired or being rebuilt) no longer starts again at the default listing's first page, which showed the buyer products already served. It carries on from the last price it served: the products still to come — those whose live price sorts after it in the walk's direction, then the unpriced ones — in the default order, to the end, so nothing already served is served again from the start. A product whose price changes during the walk may still be met twice or not at all, as on any walk over a live price; every other product is met exactly once. A page that loses the order between two chunks ends with the products it collected. The listing's response shape does not change.
- 528aec6: A price-sorted listing page on a cursor of a walk begun in the default order (no price order existed) is handed to the default listing before anything else is read: it no longer resolves the viewer's pricing context, the category tree or the search's attribute keys only to discard them, and issues exactly the statements the default listing's page does.
- 5001ba1: A malformed cursor on a price-sorted product listing — a price that is not a four-place decimal, an id that is not a uuid, a date that does not parse — is discarded and the listing answers its first page, as the default listing does with a cursor it cannot read, instead of failing with a 500. A default-listing cursor naming an id that is not a uuid is discarded the same way.
- 84f4165: A price range (`minPrice`, `maxPrice`) on the product listing selects the same products under every sort. The bounds are read once, exactly — a minimum rounded up and a maximum rounded down to the four places a price has — and compared as decimals on every path; the price-sorted path rounded them with `toFixed(4)` and the other sorts compared binary numbers, so `minPrice=9.04504` kept a product at 9.0450 when sorted by price and dropped it otherwise. It is now dropped on both.
- 2b9689b: A price-sorted or price-filtered listing page builds the viewer's pricing context (including the organization lookup) and reads the category tree once per page, instead of once per chunk it scans — up to eight times on a page that skips many products.
- 0ef7316: The catalogue and pricing documentation now state what a price-sorted walk guarantees: every product whose price does not change during the walk is met exactly once, including when the price order goes missing midway; a product repriced meanwhile may be met twice or not at all, as with any cursor over a live price. They no longer claim that nothing is ever repeated or lost, and they say that a page may be short or empty and still have more after it.
- ceeab70: A price-sorted or price-filtered product listing page that runs out of its scan budget (it reads at most eight times the page size of rows) no longer ends the walk and loses the products after it: it answers `hasMore: true` with a cursor that continues from where its scan stopped. Such a page can be short, or empty where every row it read was hidden from the viewer or already served; the walk still reaches the end, since every page moves the scan forward.
- 456b948: The remainder of a price-sorted walk whose price order went missing no longer drops every product on a sales channel that publishes no prices: the walk decides on the viewer's own price whether or not the channel shows it, unpriced products are served as before, and the cards still show no price on such a channel.
- eda7da8: Storefront product reads show a product's per-sales-channel value overrides.

  - **Behaviour change for API clients — channel overrides are now visible on the storefront.** `GET /api/v1/catalog/products/:idOrSlug` (name, description, `seo`, `structuredDataJsonLd`, `attributeValues`, `visibleAttributes`, grouped children and bundle options) and every `GET /api/v1/catalog/products` card name now return the override written in the product scope editor for the request's sales channel and language. The resolver's override slots are walked over the storefront's own baseline language order — the `Accept-Language` language, the channel's default language, `en-US`, `en`, the first stored language — taking the (channel, language) override at each language until the baseline has text for one, so an override never replaces baseline text of an earlier language in that order; the channel-only slot is asked last. Product-link tiles (in the product page's `links` and `GET /api/v1/catalog/products/:idOrSlug/links`) show overrides too, walked over their own pick, which has no channel-default leg. Channel-scoped user attributes return their channel override. A product without an override for that channel answers exactly as before.
  - Override rows are read for the request's sales channel only, once per read section, never per card.
  - **Search result cards show the same name.** Every card of the Meilisearch-served listing (`GET /api/v1/catalog/products?q=…` and `GET /api/v1/search/suggest`) now shows the name the catalogue's listing card shows for the request's sales channel and language, rather than the baseline text. The indexed name is still what the index ranks and sorts by. The request channel's override rows are read once per results page.
  - `@endora-commerce/contracts` exports the slot choice both modules share (`overrideLanguages`, `channelOverrideFor`, `effectiveSystemText`, `StorefrontOverrideContext`) and the resolver's `isNonEmpty` presence test the walk reuses, and `CatalogProductReadPort.listValueOverridesByProductIds` takes an optional `{ channelId }` that narrows the read to one sales channel's rows. Existing callers and implementations are unaffected.

- 359ee2b: `CatalogProductReadPort` answers products the way pricing resolves them, without building a record of each (issue #416).

  - **New, required on every implementation of the port:** `listPricingRefs()` and `findPricingRefsByIds(ids)`, answering `CatalogProductPricingRef` (`{ id, attributeValues }`, exported from `@endora-commerce/contracts`). `listPricingRefs()` answers the products `listAll()` answers, ordered by id; `findPricingRefsByIds(ids)` answers the ones `findByIds(ids)` answers. Soft-deleted and inactive products are included in both. An implementation outside this repository has to add both methods. It can map `listAll()` and `findByIds()` to `{ id, attributeValues }`.
  - `@endora-commerce/mod-catalog` answers each with one statement and no entity hydration. The price surface's worker reads the catalogue at the start of every whole build. On a 50 000-product catalogue, `listAll()` took 3.8 s for that, most of it hydrating `Product` entities whose fields the build does not use.

- Updated dependencies [0bd5a2b]
- Updated dependencies [4da88fd]
- Updated dependencies [291ec86]
- Updated dependencies [20af5d5]
- Updated dependencies [1846a38]
- Updated dependencies [b124db8]
- Updated dependencies [ee26beb]
- Updated dependencies [44c1615]
- Updated dependencies [3d1e47c]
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
- Updated dependencies [b0e1abd]
- Updated dependencies [0d0a1c6]
- Updated dependencies [55d957b]
- Updated dependencies [9a2d1f8]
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
  - @endora-commerce/mod-custom-fields@0.108.0

## 0.107.0

### Minor Changes

- 76f9757: `catalogProductReadPort` implements `listProductIdsByAttributeValue({ key, value, match })`: the ids
  of products whose own attribute value equals `value` (`scalar`), contains it (`array`) or is the
  boolean it names (`boolean`), structurally — soft-deleted and inactive products included, like
  `listProductIdsInCategory`. The _Attributes_ documentation now describes what the _Price list
  rules_ flag does: it lets an attribute select products in a price list's price matrix.
- bf9881f: The admin category tree accepts `/catalog/categories?focus=<id>`: once the list has loaded, the
  category's row is marked `aria-current="true"`, highlighted, scrolled into view and focused, once. It
  is where a global-search Category result lands. An id the tree does not hold changes nothing.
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

- 8397b0f: Page Builder translation. A **Translate** action in the Page Builder toolbar translates the canvas of the language tab being edited — or only the selected component or text — with the LLM configured in Settings → Page Builder (`cms.page_builder.translation.enabled`, `…llm_credentials`, `…max_source_characters`; off by default), behind the new permission `cms.translate`, through `GET /api/v1/admin/cms/page-builder/translation` and `POST /api/v1/admin/cms/page-builder/translate`. The result is an unsaved change with _Restore previous content_; every request that sent text is audited as `cms.page_builder.translate`.

  For block authors: `BlockDefinition` gains an optional `translatable: [{ path, format? }]` (`format` `plain` | `tiptap` | `html`, paths like `items[].title`) naming the props that are prose; it is served on the Page Builder descriptor. A block without it is never sent to a model. Every CMS-context block of `cms` and `catalog` declares it. `PageBuilderHeaderActions` gains an optional `extraActions` slot, and the blog post and category editors pass the editor what the action needs.

- e9a92b9: Saved views on the admin product list (#289).

  - The Product list's toolbar carries the admin kit's saved-views control: a selector of the admin's own views and every shared view, _Save view_ and _Delete view_. A view is named, private or shared, and stores the list's status tab, type chip and search text — only the ones not at their default. The Stock, Category and Channel chips are not saved. Loading a view replaces status, type and search, returns Stock to _All_, goes back to the first page and clears the row selection; a status or type the list no longer offers loads as _All_, and keys the list does not know are ignored. Any admin who can open the Product list (`catalog:read`) can use it.
  - Four new routes, gated by `catalog:read`: `GET` and `POST /api/v1/admin/catalog/products/list-views`, `PATCH` and `DELETE /api/v1/admin/catalog/products/list-views/{id}`. A view stores the list's filters only (`sort` and `visibleColumns` in a request body are ignored). `GET` returns the caller's own views and every shared view, ordered by name; every item carries `ownedByCaller` and `canModify`. Another admin's private view answers `404`; a shared view is modified or deleted only by its owner or a platform admin (any role except `sales_representative`), `403` otherwise. All four routes answer `401 UNAUTHORIZED` when no admin session resolves.
  - A `PATCH` that changes nothing — an empty body, or every value as already stored — writes nothing and logs nothing; it answers `200` with the current view. It is still refused (`403`/`404`) to a caller who may not modify the view.
  - `PATCH` and `DELETE` answer an `id` that is not a UUID with the same `404 NOT_FOUND` as a view that does not exist.
  - Names are trimmed, 1–160 characters, without control or format characters. One admin cannot hold two views on the product list whose names differ only by letter case or surrounding spaces: `POST`, and a `PATCH` that changes the name, answer `409 PRODUCT_SAVED_VIEW_NAME_TAKEN` with a translated message (English and Polish). The rule binds the view's owner.
  - New table `product_list_saved_views`, created by the migration `Migration20261014T170531CatalogProductListSavedViews`, with a unique index on the owner and the lower-cased name.
  - When a platform admin changes or deletes another admin's view, the `catalog` module logs one `info` record (`event: 'saved_view.updated' | 'saved_view.deleted'`, `list`, `viewId`, `ownerAdminUserId`, `actorAdminUserId`).

  `@endora-commerce/contracts` gains the `ERROR_CODES.PRODUCT_SAVED_VIEW_NAME_TAKEN` member.

- d76291d: Storefront catalogue reads can be priced in the currency the shopper selected. `GET /api/v1/catalog/products`, `GET /api/v1/catalog/products/:idOrSlug` and `GET /api/v1/catalog/products/:idOrSlug/links` accept `?currency=` (an ISO 4217 code, any case). The listing price, the price ordering, the price-range filter, the link tiles and the Meilisearch-served listing are all resolved in that currency when the request's sales channel lists it in its `currencies`, and in the channel's `defaultCurrency` otherwise. A malformed code answers `400 VALIDATION_FAILED`. Without the parameter, every read asks the pricing engine exactly what it asked before.

  `@endora-commerce/contracts` exports the pieces both modules use: `listingCurrencyQuerySchema` (the parameter), `resolveListingCurrency(requested, channel)` (requested if the channel offers it, else its default) and `listingPriceChannelContext(channel, currency)` (the `salesChannel` and `currencyCode` half of a `ListingPriceViewerContext`, with the default currency left implicit). `SearchQueryContext` gains an optional `currency`.

  `@endora-commerce/mod-price-lists`: a listing priced in a currency other than the channel's default no longer falls back to the Product's own `defaultPrice` / `price` attribute. That attribute has no currency of its own and was entered in the default one, so the fallback would have quoted, for example, 100 PLN as 100 EUR; such a product now has no listing price in that currency (`source: 'none'`). In the default currency nothing changes.

### Patch Changes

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
  - @endora-commerce/mod-custom-fields@0.107.0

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
  - @endora-commerce/mod-custom-fields@0.106.0

## 0.105.0

### Minor Changes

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

- 202f0d9: The storefront product list cuts its page from the products that match. On the default listing
  path of `GET /api/v1/catalog/products` — no price ordering, no price range, not served by the
  search engine — sales-channel membership, the caller's audience (`visibility` and the organisation
  allow-list), `filter[category]` and every `filter[attr.<key>]` were applied to a page **after**
  `limit + 1` rows had been fetched and `hasMore` and the cursor read off that cut. A page whose rows
  were all filtered away was answered `data: []` with `hasMore: true`, and one where some were was
  simply short: with two sales channels and the newest hundred products on one of them, the other's
  first page of a hundred was empty.

  All four are now conditions of the statement the page is cut from, so a page holds `limit` matching
  products whenever that many exist, `hasMore` is `true` only when another matching product exists,
  and walking the cursors yields each matching product exactly once. The response shape, the
  ordering and the cursor format are unchanged, and a cursor issued before the upgrade still resumes
  at the same row.

  Two visible differences beyond the page size:

  - `filter[category]` naming a category that does not exist, is inactive or is deleted answers one
    empty page with `hasMore: false`. It used to answer a run of empty pages with `hasMore: true`,
    one per `limit` rows of the catalogue.
  - A consumer that worked around the defect by requesting further pages after an empty one keeps
    working; it simply never meets an empty page before the last.

  `filter[attr.<key>]` matches what it matched before: the stored value is compared as the string
  JavaScript prints for it, numbers included (`1e+21`, `1e-7`, `1.5` for a stored `1.50`), and an
  array as its comma-joined elements. Two stored shapes no attribute type produces compare
  differently from the previous release: an array nested inside an array (it used to be flattened into
  the join), and a number in `[1e15, 1e21)` or `[1e-6, 1e-4)` that was written with more than 17
  significant digits by something other than JavaScript.

  The two price-ordered paths (`sort=price`, `sort=-price`, `minPrice` / `maxPrice`) are not changed
  by this release: they already collect matching rows before cutting a page, bounded by their scan
  budget.

  `@endora-commerce/platform`: `SalesChannelMembershipPort` gains
  `entityIdsInChannelSubquery(channelId, entityType)`, which returns the membership set as a
  `{ sql, params }` subquery (`select <entity id> from <bridge> where sales_channel_id = ?`) for a
  module to place inside its own statement as `<id column> in (…)`. It executes nothing. Use it where
  a listing has to be channel-scoped before its page is cut; `filterEntityIdsInChannel` remains the
  accessor for narrowing ids already held.

  **Breaking, hence `minor`: a hand-written implementation of `SalesChannelMembershipPort` no longer
  type-checks until it adds `entityIdsInChannelSubquery`.** That is a test double or an overlay's own
  stand-in typed as the port; code that only _calls_ the port is unaffected, and the platform's own
  `SalesChannelMembershipService` already implements it. A minimal addition for a double that is
  never asked for it:

  ```ts
  entityIdsInChannelSubquery: () => {
    throw new Error('entityIdsInChannelSubquery is not stubbed');
  },
  ```

  No setting, permission or migration changes.

- 0184be5: An e-mail that was only written to the server log is no longer reported as sent. On an instance
  with no `SMTP_URL` the console mailer logs the message and used to answer `{ status: 'sent' }`,
  and the transactional e-mail service answered a constant `sent` of its own, so every module that
  records or reports a delivery recorded one that did not happen.

  **Breaking for a consumer of the two port types — three unions gain a member:**

  - `EmailMailerSendOutcome` gains `{ status: 'logged' }`. The console mailer answers it instead of
    `sent`; the SMTP mailer and `InMemoryMailer` still answer `sent`.
  - `TransactionalSendOutcome` gains `{ status: 'logged' }`, and `TransactionalEmailSender.send`
    passes the transport's `logged` on. A transport's `suppressed` (an already accepted message id)
    is still answered as `sent`, as before.
  - `emailDeliveryStatusSchema` / `EmailDeliveryStatus` gain `'logged'`, and
    `invoiceEmailNotSentReasonSchema` / `InvoiceEmailNotSentReason` gain `'logged'`.

  What to do: code with an exhaustive `switch` over one of these unions, or that passes
  `outcome.status` into a closed union of its own, stops compiling until it handles `logged`; code
  that reads `outcome.reason` after `outcome.status !== 'sent'` must narrow to
  `outcome.status === 'suppressed'` first, because `logged` carries no reason. Code that compares
  with `=== 'sent'` keeps compiling and now treats a logged message as not sent. `logged` is not a
  failure and there is nothing to retry: the same call would log the message again. An own
  implementation of `EmailMailerPort` or `TransactionalEmailSender` needs no change.

  What changes on an instance without a mail server:

  - `email_deliveries` rows are written with `status = 'logged'` instead of `'sent'`. The column is
    a plain `varchar(16)`, so there is no migration; rows written earlier keep `sent`.
  - The order, return, payment-status, shipment and invoice e-mail results answer
    `{ sent: false, reason: 'logged' }`, each with its usual "was not sent" log line. Issuing an
    invoice or re-sending its e-mail from the Admin UI says the e-mail was not sent because no mail
    server is configured, in English and Polish (`invoices.emailNotSent.logged`).
  - A CRM Event reminder is recorded as delivered to the bell alone — or as undeliverable when the
    bell is unavailable too — instead of "bell and e-mail".
  - `POST /api/v1/organizations/register` answers `emailVerificationSent: false` when the
    verification e-mail went through the in-code builder and was only logged.

  No setting, permission or migration changes.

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

- bdb823b: `demo reset` withdraws a demo that has been used, in one transaction, and refuses to delete
  financial records unless it is told to.

  **What was wrong.** `demo reset` exited 1 as soon as the demo buyer had placed one order on credit
  (`credit_limit_reservations_credit_limit_fk`) or saved one address (`addresses_organization_fk`).
  The refusal came after the demo payment methods, the delivery methods and the buyer were already
  gone, so checkout was left broken. A reset that did go through left the demo organisation's
  orders, carts and quote requests naming an organisation that no longer existed.

  **A reset is now one transaction** (`@endora-commerce/platform`). The dispatcher opens it, builds
  the composition over it and hands it to every module's demo body as that body's own
  `EntityManager`. A refusal anywhere in the run — the composition's withdrawal, a module's, a
  foreign key from a table of your own — changes nothing. `demo seed` is unchanged.

  - **Breaking for a module's `demo.reset` body and for a composition's `withdraw`**: write through
    the `EntityManager` you are handed (`em.nativeDelete`, `em.execute`), not through
    `em.getConnection().execute(…)`. The bare connection carries no transaction: the statement runs
    on a second connection, cannot see what the reset has already deleted, and waits on rows the
    reset has locked. `@endora-commerce/mod-catalog`'s reset and every statement of
    `@endora-commerce/demo-composition` were moved accordingly.
  - **Breaking for a demo composition**: declare `withdrawsInsideTransaction: true` on the object
    `createDemoComposition` returns. A reset over a composition that does not is refused before it
    starts — which is what happens to `@endora-commerce/demo-composition` 0.104 under this platform;
    the two are released in lockstep and the composition's peer range is the exact platform version.
  - The transaction is `REPEATABLE READ`, so what the reset counts and what it deletes are one
    snapshot; `lock_timeout` (60 s) and `idle_in_transaction_session_timeout` (120 s) are set on it;
    and while it runs, anything in its async context that asks the pool for a second connection is
    refused immediately with "a reset body wrote outside the reset transaction". A body that brings a
    database client of its own is ended by the idle bound instead of hanging.
  - Every refusal — the composition's, a module's, the database's (an integrity constraint, a
    snapshot conflict, a lock wait) — is printed as a message saying what refused and that nothing
    has been changed, without a stack. An unanticipated failure keeps its stack and says the same.
  - `DemoRunFailedError` says "nothing was changed" for such a run instead of telling the operator
    to clear half-written rows away.

  **What using the demo left behind is withdrawn first** (`@endora-commerce/demo-composition`):
  orders with their shipments, stock allocations (the stock they held is released) and credit
  reservations, return cases, carts, quote requests, shopping lists, comparisons, addresses, API
  keys, webhooks, sessions, two-factor enrolments, newsletter and push subscriptions, analytics
  events, price-list assignments, promotion uses (the usage counters they spent are given back),
  promotions restricted to that organisation, Sales Opportunities opened for it, and the accounts
  that joined it. **These rows are deleted, not re-pointed.** Only rows of the demo organisation
  are matched — it is found by the tax id the demo gives it — so another organisation on the same
  instance loses nothing, and neither does a row with no organisation, such as a guest's cart. The
  audit trail, the e-mail delivery log and administrators' notification history are kept.

  A module that is **switched off** does not exempt its rows: they are withdrawn when the module's
  tables exist, whether or not it is active. A reset with CRM off used to stop at `organizations`;
  it now completes, and leaves only CRM's three demo tags, which a reset with CRM on removes.

  **Breaking: the reset refuses when the demo organisation holds financial records.** It exits 1
  before deleting anything and prints how many of each it found. What counts:

  - a payment whose status is `paid`, `refunded` or `partially_refunded`;
  - an invoice of kind `invoice` or `correction`, or of any kind that carries a KSeF reference
    number or an external document reference, or that has an accounting-system row;
  - any row of `invoice_ledger_deliveries`, `invoice_ledger_document_maps` or
    `invoice_ledger_client_maps`;
  - a refund, and a refund settled against the credit limit (`credit_limit_return_topups`).

  A payment still `awaiting_payment`, `deferred` or `failed`, and a pro-forma invoice or delivery
  note with no external reference, do not count: they are what an order placement opens and are
  withdrawn with the order, so a demo on which orders were placed and nothing was paid resets
  without the flag. To delete the financial records with the rest:

  ```
  pnpm run cli demo reset --force-delete-financial-records
  ```

  The flag is read from that command line only — no environment variable, no setting — and forces
  nothing else: the production guard and every foreign key apply as before. An automated job that
  resets a used demo needs the flag on its command line.

  The reset also stops before touching anything when another organisation has been filed under the
  demo one — detach or delete the sub-organisation and run it again.

  New exports of `@endora-commerce/platform/demo`: `DemoResetRefusedError` (thrown by a composition
  to decline a reset; printed as its message, without a stack) and
  `DEMO_FORCE_DELETE_FINANCIAL_RECORDS_FLAG`. `DemoCompositionInput` gains the optional
  `deleteFinancialRecords`.

  `organizations`' own demo withdrawal now removes the invitations sent from the demo organisation
  and the sales representatives assigned to it before removing the organisation, and reports both
  counts beside `Organization`.

  Promotion counters: a redemption made before its promotion had a global limit bumped no counter,
  and nothing records that, so it is subtracted like the others; a real promotion's counter can end
  up lower than the real uses made since, never below zero.

  `@endora-commerce/cli`: the install and `new instance` closing messages mention the refusal and
  the flag beside `demo reset`.

  The getting-started, upgrade and CRM documentation pages say what the reset now does.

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
  - @endora-commerce/mod-custom-fields@0.105.0

## 0.104.0

### Minor Changes

- 2d39d97: A product attribute carries a new flag, **`isPriceRule`** — whether the attribute may be used as a
  price-building rule in a Price List. It is the pricing sibling of `isPromoRule` and travels the
  same way: `false` by default, set on create, hot-toggled through
  `PATCH /api/v1/admin/catalog/attributes/:key`, and shown as a column and a checkbox on the admin
  Attributes screen.

  - **`@endora-commerce/contracts`** — `createAttributeRequestSchema` and
    `updateAttributeRequestSchema` accept an optional `isPriceRule`;
    `adminAttributeResponseSchema` and `CatalogAttributeView` always carry it; `CatalogAttributeFlag`
    and `CatalogAdminAttributeFlag` gain `'isPriceRule'`, so
    `catalogAttributeReadPort.listByFlag('isPriceRule')` answers the attributes a price rule may name.
    **If you build a `CatalogAttributeView` yourself** — a test double of `CatalogAttributeReadPort`
    is the usual case — add `isPriceRule: false`; the field is required, which is why this is a
    minor in a `0.x` series.
  - **`@endora-commerce/mod-catalog`** — a migration adds `product_attributes.is_price_rule`
    (`boolean not null default false`), and `GET /api/v1/admin/catalog/attributes/by-flag` accepts
    `flag=isPriceRule`.
  - **`@endora-commerce/demo-composition`** — `createAttributeFixture` accepts `isPriceRule`.

  Nothing prices from the flag yet: a Price List's application rule still matches on sales channel,
  customer group, organization, category and currency only. This release records the flag and
  publishes it for the price-rule work to consume.

- fcf6daa: A category can carry content for its storefront page, authored in the Page Builder.

  - **`@endora-commerce/mod-catalog`** — new nullable `categories.content` column (migration
    `Migration20261008T092714CatalogCategoryContent`; run your instance's migrations) holding one
    Page Builder document per language. New routes: `GET` / `PUT
/api/v1/admin/catalog/categories/:id/content` (`catalog:read` / `catalog:write`) and the
    storefront read `GET /api/v1/catalog/categories/:id/content`. New admin screen
    `/catalog/categories/:id/content`, reached from a **Content** action on the category tree. A save
    runs the `category.content.update` command and emits `category.content.updated.v1`, which flushes
    the storefront's `catalog:categories` cache tag and — unlike `category.updated.v1` — does not
    re-index the category's products. The category list, the category tree and
    `CatalogCategoryRecord` are unchanged and do not carry the content.
  - **`@endora-commerce/contracts`** — new `categoryContentEnvelopeSchema`,
    `putCategoryContentRequestSchema`, `adminCategoryContentSchema`, `categoryPageContentSchema`,
    their inferred types and `CATEGORY_CONTENT_MAX_BYTES` (1 MiB). New admin zone
    `category.content.editor` with `CategoryContentEditorZoneProps`
    (`{ categoryId, language, data, onChange }`): the catalog owns the document and mounts the zone,
    and a module that owns a Page Builder contributes the editor. `assetReferenceKindSchema` gains
    `'category_content'`: a library asset embedded in a category's content cannot be deleted while
    the content references it.
  - **`@endora-commerce/mod-cms`** — contributes its Page Builder to `category.content.editor`
    (gated on `cms.read`). With the CMS module off the catalog's **Content** action is not offered;
    stored content is kept.

  A storefront has to render it to show it: read `getCategoryPageContent(node.id, ctx)` beside the
  listing and render the result through the Page Builder render boundary, as the reference
  storefront's `/c/[slug]` page and `components/CategoryContent.tsx` do.

### Patch Changes

- fd640a0: **A misspelled search phrase now finds products on the search results page**, as it already did in
  the typeahead popup.

  `GET /api/v1/catalog/products` — the listing the storefront's `/search` page reads — answered every
  request from the database unless `CATALOG_SEARCH_BACKEND=meilisearch` was set, and a default
  instance does not set it. The database matches a substring, so `helmest` found nothing where
  `helmets` found the product, while the popup beside it, which always reads the search index,
  offered the product for both.

  A request that carries a search phrase (`q`) is now answered by the `search` module whenever that
  module is switched on, with nothing to configure. A listing without a phrase — browsing a category —
  stays on the database, exactly as before.

  `CATALOG_SEARCH_BACKEND` keeps its meaning and gains a value:

  - unset — a search phrase goes to the search module, everything else to the database (**new
    default**; it used to be the database for everything);
  - `meilisearch` — every listing goes to the search module (unchanged);
  - `postgres` — every listing goes to the database. Set this to keep the previous behaviour.

  What an instance should expect from the change: a text search is ranked by relevance and forgives
  one typo in a word of five letters or more and two in a word of nine or more; it matches whole
  words and the beginning of the last word typed, so a fragment taken from the middle of a SKU
  (`ELMETS-01`) no longer matches where the substring match found it. A search combined with a price
  ordering or a price range is still answered by the database, because the index carries no price,
  and so still tolerates no typo. The fallback to the database when the index is unreachable or
  `search` is switched off is unchanged.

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
- Updated dependencies [32775d5]
- Updated dependencies [7af6470]
- Updated dependencies [1a15fdc]
  - @endora-commerce/admin-kit@0.104.0
  - @endora-commerce/contracts@0.104.0
  - @endora-commerce/mod-custom-fields@0.104.0
  - @endora-commerce/platform@0.104.0

## 0.103.1

### Patch Changes

- @endora-commerce/admin-kit@0.103.1
  - @endora-commerce/contracts@0.103.1
  - @endora-commerce/mod-custom-fields@0.103.1
  - @endora-commerce/platform@0.103.1

## 0.103.0

### Patch Changes

- a609ce3: `CatalogAdminService.createProduct` now persists `categoryIds`. The field is required by
  `createProductRequestSchema` and was accepted and discarded: `POST /api/v1/admin/catalog/products`,
  the creating call of `PUT /api/v1/catalog/products/by-sku/:sku` and
  `CatalogProductWritePort.createProduct` all returned a product in no category, and only a later
  update assigned the ones the caller had named. The `product_categories` rows are now written
  inside the `product.create` Command, so they commit or roll back with the product, appear as
  `categoryIds` in that Command's audit entry, and are in place before `product.created.v1` is
  emitted. A category id that does not exist now fails the create instead of being ignored, and a
  repeated id in `categoryIds` is treated as one membership on both create and update.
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
  - @endora-commerce/mod-custom-fields@0.103.0

## 0.102.0

### Patch Changes

- 489a0b6: Documentation: migrations are now named by the file that actually ships. The pages cited
  migrations by a retired numbering (`024_settings_init.ts`, "migration 102", `080_returns_init.ts`
  and others), which matches no file in any package. Each reference now gives the real
  timestamped filename, such as `20260611T140346_catalog_product_value_overrides_init.ts`, and
  says which module owns it where that is a different module. The organizations page also no
  longer claims that the `suspended` → `blocked` migration writes an audit-log entry: it writes
  an explanatory `blocked_reason` on each remapped row.
- Updated dependencies [3f7f481]
- Updated dependencies [e29093b]
- Updated dependencies [e7fd44a]
- Updated dependencies [d8b4e1b]
  - @endora-commerce/platform@0.102.0
  - @endora-commerce/admin-kit@0.102.0
  - @endora-commerce/mod-custom-fields@0.102.0
  - @endora-commerce/contracts@0.102.0

## 0.101.1

### Patch Changes

- 69a3717: The `fastify` peer is now `^5.11.0` instead of `^5`, so an install can no longer resolve Fastify 5.0–5.10. On those versions an async route handler that calls `reply.send()` without `return` throws `ERR_HTTP_HEADERS_SENT` as an uncaught exception from Fastify's onSend hook runner, and the process crash-loops; Fastify 5.11.0 catches that error and the server keeps running. An instance scaffolded by `endora new instance` now declares `fastify@^5.11.0` as well. Nothing to do on upgrade unless your project pins Fastify below 5.11 — move it to `^5.11.0` (the repository itself runs 5.12.5).
- Updated dependencies [69a3717]
  - @endora-commerce/mod-custom-fields@0.101.1
  - @endora-commerce/platform@0.101.1
  - @endora-commerce/admin-kit@0.101.1
  - @endora-commerce/contracts@0.101.1

## 0.101.0

### Patch Changes

- 5749604: Endora Commerce can be served from **one host with paths** — the storefront at `/`, the admin under `/admin`, the API under `/api` — as well as from one address per component.

  `@endora-commerce/cli`
  - **`endora install --public-url <origin>`** selects that layout. It stands for `--api-url <origin>`, `--storefront-url <origin>` and `--admin-url <origin>/admin`, each applied where the run has a use for it (so it works with `--only` on each machine in turn), and is refused beside any of the three. The API's address in this layout is the host itself — its routes already begin with `/api/v1` — so `--api-url` and `--storefront-url` still refuse a path, and now say why.
  - **`--admin-url` accepts a base path** after its origin (`https://example.com/admin`, or any other plain path; no trailing slash, query or fragment) and is accepted by a run that stands the admin up without the API, where it used to be refused. The path is written as `ADMIN_BASE_PATH=<path>/` into `admin/.env`.
  - **The scaffolded `admin/vite.config.ts` reads `ADMIN_BASE_PATH` as Vite's `base`** (default `/`). An instance scaffolded before this release gets the same by adding `base: env['ADMIN_BASE_PATH'] || '/'` to its own configuration.
  - With the API in the run, `ADMIN_BASE_URL` is the admin's whole address, path included, and `CORS_ALLOWED_ORIGINS` holds origins, each once. A port in an origin two components share is the proxy's, and is no longer written as either component's `PORT`.
  - The wizard, for a run that stands up only some components, asks how the three are reached before it asks any address: _one address each_, or _one address, with paths_ — which is then one question.
  - The closing block of such a run lists the routing the host owes: `/api/` and `/assets/file/` to the API unchanged, `/api/revalidate` exactly to the storefront, `/admin/` to the admin with its `index.html` as the fallback, everything else to the storefront.
  - **`deploy/nginx.paths.example.conf`** (single-host topology) is that routing for nginx, and `deploy/README.md` gains a section on it. `Dockerfile.admin` says how the image is built for a base path: a committed `admin/.env.production` holding `ADMIN_BASE_PATH=/admin/`.
  - **Both nginx examples forward `$http_host`** — the host with its port — as `Host` and `X-Forwarded-Host`, where they forwarded `$host`. Behind a proxy on any port but 80 or 443 the storefront refused every form submission (`x-forwarded-host … does not match origin`), because Next compares the two.
  - The storefront this CLI carries: its service worker leaves requests under `/admin` to the network, as it leaves `/api/`.

  `@endora-commerce/admin-shell`
  - **`AdminRoot` mounts its router under the bundle's base path.** New optional prop `basename`; by default it is derived from Vite's `import.meta.env.BASE_URL`, so a project built with `base: '/admin/'` gets a router under `/admin` with nothing else to set. With the default base nothing changes. New export `routerBasename(base)`.

  `@endora-commerce/mod-blog`, `@endora-commerce/mod-catalog`
  - Two admin screens linked with a raw absolute `href` (the _new category_ button of the blog category tree; the product links in the bulk-edit result list). Under a base path a raw `href` leaves the admin, and at the root it reloaded the application; both are the router's `Link` now.

- Updated dependencies [89b0de3]
- Updated dependencies [667e9e1]
- Updated dependencies [be758bb]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d9cf1ad]
- Updated dependencies [d919418]
  - @endora-commerce/platform@0.101.0
  - @endora-commerce/mod-custom-fields@0.101.0
  - @endora-commerce/admin-kit@0.101.0
  - @endora-commerce/contracts@0.101.0

## 0.100.2

### Patch Changes

- 54c7417: Documentation comments only: the demo-data notes in these modules now point at `@endora-commerce/demo-composition`, where the cross-module demo wiring they describe lives, instead of a file path in the platform repository's host. No behaviour or export changes.
- Updated dependencies [54c7417]
- Updated dependencies [54c7417]
  - @endora-commerce/platform@0.100.2
  - @endora-commerce/mod-custom-fields@0.100.2
  - @endora-commerce/admin-kit@0.100.2
  - @endora-commerce/contracts@0.100.2

## 0.100.1

### Patch Changes

- Updated dependencies [f988e26]
  - @endora-commerce/platform@0.100.1
  - @endora-commerce/mod-custom-fields@0.100.1
  - @endora-commerce/admin-kit@0.100.1
  - @endora-commerce/contracts@0.100.1

## 0.11.3

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0
  - @endora-commerce/mod-custom-fields@0.9.8

## 0.11.2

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
  - @endora-commerce/mod-custom-fields@0.9.7
  - @endora-commerce/platform@0.13.3

## 0.11.1

### Patch Changes

- cbe6b7f: Two `EntityManager`-taking seams for renaming an attribute key after create, both additive and both run on the caller's transaction so a definition key and the values stored under it move together.
  - `@endora-commerce/mod-custom-fields/ports`: `CustomFieldDefinitionApplyApi.applyRenameKey(em, id, expectedKey, newKey)`, served by the existing `customFieldDefinitionService` registration. It is not an edit — `UpdateCustomFieldDefinitionRequest` still omits `key` — and it refuses a definition whose key is no longer `expectedKey` (`key_changed`), a key another definition of the same entity type holds (`duplicate_key`) and a key outside the grammar (`invalid_key`). It flushes before it returns, dispatches no command and publishes no invalidation: call `publishInvalidate` after your transaction commits. A test double implementing `CustomFieldDefinitionApplyApi` needs the new method.
  - `@endora-commerce/mod-catalog/ports` (new, type-only subpath): `CatalogAttributeValueKeyApi.renameValueKey(em, fromKey, toKey, { occupied })`, registered as `catalogAttributeValueKeyPort`. It moves the key in `products.attribute_values` and `product_value_overrides.attribute_key` and answers how many rows of each moved. `occupied` is required and decides what happens to data already stored under `toKey`, which it reads and locks first: `'refuse'` throws `target_occupied` with both counts before anything is written; `'displace'` removes those values and override rows — on every product holding them — and returns them in `displaced.values` / `displaced.overrides` before the key moves, so nothing is merged over and no unique index is hit. `name`, `description` and keys outside the attribute grammar are refused before any statement runs.

- Updated dependencies [cbe6b7f]
- Updated dependencies [8a88460]
  - @endora-commerce/mod-custom-fields@0.9.6
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.11.0

### Minor Changes

- e915c1e: `catalog` now creates the nine stock-management columns its entities map, in `Migration20260925T125527CatalogInventoryColumns`: `products.{manage_stock, backorder_enabled, low_stock_threshold, low_stock_threshold_mode, fulfilment_strategy, fulfilment_strategy_warehouse_order}` and `categories.inventory_threshold_{high,medium,low}`, together with `products_fulfilment_strategy_check` and `products_low_stock_threshold_mode_check`.

  Until now only `@endora-commerce/mod-inventory`'s migrations created them. `inventory` is switchable and `catalog` does not depend on it, so an instance assembled without `inventory` — the default free set — could not read or insert a product or a category, and a hard uninstall of `inventory` dropped the columns. The new migration uses `add column if not exists` with the original types and defaults, and adds each constraint behind a `pg_constraint` check: on every database that already has them it is a no-op that keeps every value, and on a fresh one it creates them. Its `down()` is deliberately empty, because `products` and `categories` are the platform's tables and their rows outlive `catalog`.

  Regenerate the migration registry (`pnpm --filter backend run composer:generate` in this repository, `endora generate` in an instance) so the migration runs.

### Patch Changes

- b9c6686: These modules derive an attribute's API type from `@endora-commerce/contracts`' `apiAttributeTypeOf` instead of each carrying its own copy of the rule. `catalog`'s `dbToApiAttributeType` keeps its `numericKind`; `pim_ergonode` checks a binding candidate against the shared function (`pim_unopim` made the same move and has since left this repository; its version with the change is released separately). The internal `endoraApiAttributeTypeOf` helper is removed from `pim_unopim`, `pim_ergonode` and `pim_pimcore`; no published subpath exported it.

  Behaviour is unchanged. The modules require a `@endora-commerce/contracts` release that exports `apiAttributeTypeOf`.

  `@endora-commerce/mod-pim-pimcore` carries this change as well; it has left this repository, and its next version is released separately.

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
  - @endora-commerce/mod-custom-fields@0.9.5
  - @endora-commerce/platform@0.13.1

## 0.10.4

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
  - @endora-commerce/mod-custom-fields@0.9.4

## 0.10.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3
  - @endora-commerce/mod-custom-fields@0.9.3

## 0.10.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2
  - @endora-commerce/mod-custom-fields@0.9.2

## 0.10.1

### Patch Changes

- 4915024: Comarch ERP XL integration (feature 119): shared ERP connector layer and Comarch XL adapter.

  **`@endora-commerce/contracts`** adds `erp-connector.ts` and `comarch-xl.ts` (admin and wire
  schemas), `erpConnector` on `ModuleManifestSchema`, and `COMARCH_XL_*` / `ERP_CONNECTOR_*`
  error codes.

  **`@endora-commerce/mod-erp-connector`** is a new non-deactivatable infra package: mutual
  exclusion registry (`erpConnectorRegistryPort`), activation lock entity, and shared job/run
  vocabulary. Subpaths: `.`, `./backend`, `./migrations`.

  **`@endora-commerce/mod-comarch-xl`** is a new switchable connector package: OpenAPI v0.1.0
  REST client, identity mapping, BullMQ detect/sync pipeline, domain apply services, admin UI,
  and documented overlay ports. Subpaths: `.`, `./backend`, `./migrations`, `./admin`. Ships
  `i18n/` and operator documentation under `docs/`.

  **`@endora-commerce/mod-invoices`** extends the module with `erpSaleDocumentWritePort`,
  ERP-imported sale document entities, B2B customer routes, and attachment handling for XL
  sale documents.

  **`@endora-commerce/mod-inventory`** extends `inventoryStockImportPort` for Comarch XL stock
  apply wiring (warehouse snapshot import).

  **`@endora-commerce/mod-catalog`** honours `createProduct` request `status` instead of
  always defaulting new products to `draft`.

  Activation is gated by `comarch_xl.enabled` (default off). Only one `erpConnector: true`
  module may be operator-active at a time.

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
  - @endora-commerce/mod-custom-fields@0.9.1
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
  - @endora-commerce/mod-custom-fields@0.9.0

## 0.9.1

### Patch Changes

- 7698fae: The attribute page's "See also" refers to `promotions` by name instead of
  linking `../promotions.md`. `promotions` is not in the module set
  `endora new instance` writes, so the relative link named a page that is not in
  an instance's documentation tree and `onBrokenLinks: 'throw'` refused the whole
  site. The sentence now says the same thing whether or not the reader installed
  the sibling.
- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/mod-custom-fields@0.8.2
  - @endora-commerce/admin-kit@0.8.2

## 0.9.0

### Minor Changes

- 02838b7: Nine modules now declare the environment inputs they own, in `manifest.env`, so a
  client who installs them can be told what to put in their `.env`. Each declaration
  carries an English and a Polish sentence, a requirement, and — for an `optional`
  one — what is lost without it.

  `health_checks` was the tenth until D-229 dissolved it into the platform; its two
  declarations went with it, and `search`'s `MEILISEARCH_URL` went with them,
  because the platform now declares that name and a module may not describe a
  platform input a second time.

  Nothing changes at runtime: no module reads a new variable and none changes how it
  reads an existing one. What changes is that the requirement is now on the wire, in
  the manifest the platform already carries, and reaches a consumer through the
  package's own `exports` map.

  Every module here declares only what it **owns**. The seven platform-owned names
  these modules read — `NODE_ENV`, `BACKEND_ROLE`, `STOREFRONT_BASE_URL`,
  `PUBLIC_API_BASE_URL`, `BACKEND_PUBLIC_URL`, `REVALIDATE_SECRET` and
  `SETTINGS_SECRET_ENCRYPTION_KEY` — are declared by `@endora-commerce/platform` and
  are deliberately not repeated here.

- bd596a9: The sales-channel bridge tables are declared by the modules that own them, not by the platform.

  **`@endora-commerce/platform`** — `SalesChannelMembershipService` no longer holds a map total over
  `ChannelMemberEntityTypeSchema`. It resolves `{ table, entityIdColumn }` through a new
  `ChannelBridgeRegistry`, which each owning module fills at compose time, and a composition root
  contributes as the container name `salesChannelBridgeRegistry`. `composeSalesChannelsKernel` takes
  an optional `bridgeRegistry` and returns the one it used on `SalesChannelsKernel.bridgeRegistry`.

  For a consumer the visible change is at the call site: a membership call for an entity type **no
  installed module registered** now refuses with `503 MODULE_DISABLED`, naming the entity type in
  `error.details`, **before** it reaches the database. It previously executed SQL against the table
  the map named, which on an instance that never installed the owning module is a relation that does
  not exist — inside whatever transaction the caller had already opened. `ChannelMemberEntityType`
  is unchanged and stays the published vocabulary; the registry decides which of its members are
  live.

  `SalesChannelMembershipService`'s constructor takes the registry as an optional fourth argument,
  defaulting to the process-level one, so an existing construction site compiles and runs unchanged.

  **The module packages** — each now exports `salesChannelBridges`, the bridge or bridges it owns,
  from its `./backend` subpath, and registers them from a boot hook. `catalog` owns two (`product`
  and `category`); the other seven own one each. The registration is a contribution and carries no
  presence probe: the rows outlive an operator switching the module off, so the bridge stays
  readable, exactly as the asset-reference and language-reference registries state for their own
  contributions.

  **`@endora-commerce/mod-sales-channels`** — `SalesChannelsService` held a second copy of the same
  nine triples, read by the channel-delete sweep, justified by a circular import that had not existed
  since the membership service moved into the kernel. It is gone; the service takes the registry as a
  new required constructor argument, in fifth position, and the delete sweep iterates the bridges
  that are actually registered — so a channel can be deleted on an instance that never installed
  `cms`.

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

- 2fe0b8d: Each sales-channel bridge table is now created by the module that owns its far side.

  Under D-226 a bridge between an always-present near side and a switchable far side belongs to the
  far side. All nine `sales_channel_*` tables move accordingly, so an instance that does not install
  `cms` no longer carries a migration corpus naming `cms_pages`.

  **Nothing is re-offered to a database you have already migrated, and no reset is required.**
  `mikro_orm_migrations` stores the migration class **name** and no checksum — measured on
  `@mikro-orm/migrations@6.6.13`: `MigrationStorage.ensureTable()` builds `id`, `name` and
  `executed_at`, `logMigration` inserts `{ name }`, and `getPendingMigrations()` is `umzug.pending()`
  over those names. No class is renamed and no stamp moves, so the two edited bodies are not pending
  anywhere.

  **`@endora-commerce/platform`** — two frozen migrations lose statements and keep their class names.
  `Migration20260430T170044CoreSalesChannelsPromote` loses eight `create table "sales_channel_*"`
  statements with their indexes from `up()` and the matching eight `drop table` from `down()`;
  `Migration20260424T165847CoreFoundationInit` loses `create table "sales_channel_products"`, its
  index and its `drop table`. Everything those migrations do to a kernel table is untouched — the
  channel identity columns, the backfills, the one-system-default partial unique index and the
  `quote_requests.sales_channel_id` column all stay exactly where they were. `BASELINE_MIGRATIONS` is
  byte-identical, so no position in the frozen prefix moves.

  **Each far-side module** gains one migration (`@endora-commerce/mod-catalog` gains two, for
  `sales_channel_products` and `sales_channel_categories`). Each is a `create table if not exists`
  carrying the frozen statement's own column list, primary key, both foreign keys and index, plus a
  `create index if not exists`, and each drops its own table in `down()`. On a database that has
  applied the frozen migrations every one of them is a no-op: measured on a throwaway database
  migrated at the previous release and then upgraded, all nine relations keep their `pg_class` OID,
  so no table is recreated and no row is touched. On a fresh database they are the creation, later in
  the computed order than before — which is where they have to be for an instance that omits one of
  these modules to migrate at all.

  **One behaviour changes on purpose.** A hard uninstall reverts by registry `moduleId`, so
  `module:uninstall --hard cms` now drops `sales_channel_cms_pages` along with the rest of that
  module's schema. That is the ownership rule doing what it says, and it is what an operator would
  expect of a table whose far side has just been removed.

  The published `ChannelMemberEntityTypeSchema` vocabulary is unchanged, and no wire shape moves.

### Patch Changes

- f20bc38: Documentation: these packages' pages no longer link Endora's own documentation
  site by relative path.

  A page each package ships under `docs/` linked `../architecture/…` or
  `../integrations/…` — a page above the modules category, which is site content
  and travels with no package. Installed anywhere but the Endora repository, the
  link named a page that is not there, and a documentation build over the
  installed set therefore failed under Docusaurus's `onBrokenLinks: 'throw'` —
  whatever else was installed alongside. The guides are now named in prose.

  No exported symbol, schema, route or translation key changes.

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
  - @endora-commerce/mod-custom-fields@0.8.1
  - @endora-commerce/admin-kit@0.8.1

## 0.8.0

### Minor Changes

- 83ffe79: The product create form is a declared admin route on `catalog:write`, and the two
  _New product_ affordances on the product list are gated on the same code (D-221).

  `contributions.routes` gains `/catalog/products/new` before the existing
  `/catalog/products/:id`, which keeps `catalog:read`. Both entries resolve the same
  `ProductEditor` component — the id `new` is what its own `params.id === 'new'` reads — so
  this splits one screen's two entry points rather than adding a screen.

  **What changes for an operator.** A role holding `catalog:read` and not `catalog:write`
  can no longer open the product create form, and no longer sees a button offering it. That
  role could not create a product before either: the save refused. What it had was a form it
  could fill in and not submit, and since feature 091 the admin router enforces a route's
  declared code, so once this route exists an ungated button would send that role to the
  admin's not-found page — which says nothing about permissions. The affordance therefore
  moves with the route.

  **The manifest declares `{ code: 'catalog:write', requires: ['catalog:read'] }`.**
  `ProductEditor`'s loader fetches `/api/v1/admin/catalog/categories` and
  `/api/v1/admin/catalog/attribute-sets` unconditionally — before any `isNew` branch, with
  the create path using the second to select the new product's default attribute set — and
  both are `requireAdmin('catalog:read')`. So the write code alone opens the route and
  cannot render the form. `requires` is advisory (D-175): nothing is refused at the gate, and
  the role editor renders the shortfall with a one-click add. The requirement is attached to
  the code rather than to the screen, so every holder of `catalog:write` is advised to add
  `catalog:read`, including holders of gates other modules enforce with it.

  **If you consume this package's `./admin` contributions**, the `routes` array is one entry
  longer and its order changed; nothing was removed and no `requiredPermission` on an
  existing entry moved. `i18n/{en,pl}.json` gain `productsList.empty.readOnly`, the
  empty-state sentence a role without the write code sees in place of the one that carried
  the create link.

- 034f190: The module declares its demo data: `manifest.demo` creates the demo's three-level category tree,
  200 generated products, three composites and the composites' own structure, and withdraws them
  again.

  `endora demo seed` now reports `catalog` by name with what it created, and `endora demo reset`
  removes it. Both bodies are reached by a relative `await import()` from the manifest, so nothing
  is loaded by the processes that merely compose the platform, and the module gained no `exports`
  subpath, no `files` entry and no manifest `dependencies` entry.

  **The catalogue is generated, not shipped.** The products, their descriptions and their images
  are built in process, so this package ships no non-`.ts` demo asset at all: 200 products cost
  the same bytes as 10 000.

  **Three things the block used to hold are not this module's demo data.** A product attribute is a
  `custom_fields` definition paired to one of this module's extension rows; a placeholder image and
  a sample attachment each mint an `assets_library` asset and hand its id to one of this module's
  tables. Each writes two modules' rows in one statement, so each belongs to whoever owns the
  instance. A consumer that seeds through this body alone gets a catalogue with no attributes, no
  images and no attachments — a coherent shop, and a plainer one.

  **The withdrawal changed, and it is the largest repair in the series.** The host's demo reset
  cleared `products`, `categories`, the composites' three structure tables and eleven more with a
  `truncate … cascade`. It now deletes only the slugs and the slug prefix `seed` assigns, deepest
  first, so a catalogue an operator has been building survives a demo reset — as do their uploaded
  assets and their own product-host attributes, which the same cascade had been taking.

  Seeding twice creates nothing the second time and reports the same counts.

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

- 0ab2044: Publish the object store, the availability port and the batched category and
  asset reads `product_feeds` reached through a composition root.

  `@endora-commerce/contracts` gains four exports and one method, all additive:
  - `ObjectStoragePort` (container name `objectStoragePort`, owner
    `assets_library`) with `ObjectStore`, `ObjectStoragePutInput`,
    `ObjectStorageBackendCode` and `AssetByteStream`. A byte store for a module
    that keeps its own objects under its own locator prefix and creates no `Asset`
    row. `getForBackend` is **total** — `legacy` is a URL resolver for pre-013
    rows, not a store, so it is not in the code union and a consumer has no arm to
    probe for.
  - `InventoryAvailabilityPort`, the shape `inventoryAvailabilityPort` has always
    answered. The registration carried no type argument, so there was no name to
    import.
  - `CatalogCategoryReadPort.expandCategoryProductIds(categoryIds)` — the batched,
    live-narrowed, cycle-tolerant subtree walk. It is **not** a batched
    `listProductIdsInSubtree`: that one is structural by contract and is a
    recursive CTE with no cycle guard.
  - `AssetReadPort.resolvePublicUrls(assetIds)` — the stable public URL of each
    live, public asset, and nothing for the rest. Absence is the answer rather
    than an exception, because only the owner can tell a stable URL from an
    expiring signed one.

  Breaking, `@endora-commerce/mod-product-feeds`:
  - `ProductFeedsBridge` is **removed**. The module resolves the four ports above
    itself; a composition contributes nothing to it beyond deployment values.
  - `ProductFeedsModuleOptions.storageAdapters: ArtefactStorageAdapterProvider`
    becomes `objectStorage: ObjectStoragePort`. Pass the container's
    `objectStoragePort` instead of an adapter registry.
  - `ArtefactStorageAdapter` and `ArtefactStorageAdapterProvider` are removed from
    `services/artefact-store.js`; `ArtefactStorageBackend` is now
    `ObjectStorageBackendCode` and `ArtefactStorePort.open` returns a
    `node:stream` `Readable` rather than a `NodeJS.ReadableStream`.

  Breaking, `@endora-commerce/mod-catalog`:
  - `CatalogQueryService.expandCategoryProductIds` is **removed**. The same walk,
    unchanged, is `CatalogCategoryReadService.expandCategoryProductIds`, published
    on `catalogCategoryReadPort`. It is a category read and it now has one home.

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
- Updated dependencies [034f190]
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
  - @endora-commerce/mod-custom-fields@0.8.0

## 0.7.0

### Minor Changes

- 543151a: `catalog` and `orders` ship their admin screens, and one icon name joins the allowlist.

  **`@endora-commerce/mod-catalog` gains an `./admin` subpath and `@endora-commerce/mod-orders`
  gains routes and nav on the one it had.** `catalog`'s new entry point exports `contributions`
  with eight `routes` and six `nav` declarations — the product roster and editor, the category
  tree, the attribute and attribute-set registries, the attachment types and the two
  bulk-operation screens. `orders`' entry point exported `contributions` with a `zones` array and
  nothing else since P4d; it now declares four routes and three nav entries beside it. A consumer
  that composes either package's `./admin` gets those screens without editing an application file.

  **`@endora-commerce/mod-catalog` declares three new manifest actions**: `open-products`,
  `open-categories` and `open-attributes`, each with the destination, permission code and keywords
  the admin's hand-written palette row carried, and with the labels and descriptions those rows
  rendered. `@endora-commerce/mod-orders`' manifest is unchanged — its palette row duplicated the
  `open-orders` action it had declared all along.

  **`@endora-commerce/contracts` adds `'ClipboardCheck'` to `KnownIconNameSchema`** and
  `@endora-commerce/admin-kit` adds the matching entry to `resolveIcon`'s map. A module
  declaration names its icon rather than importing it, and `orders`' three sidebar rows render
  that glyph.

  **Breaking for a consumer that imports these two modules' screens from the admin application.**
  Twenty-seven files moved out of `admin/src/modules/{catalog,orders}/` and four re-export shims
  were deleted with them:
  - `admin/src/modules/catalog/components/ProductPicker` — import `ProductPicker` from
    `@endora-commerce/admin-kit/components`.
  - `admin/src/modules/orders/Section` — import `Section` from `@endora-commerce/admin-kit/ui`.
  - `admin/src/modules/orders/StatusTransitionGraph` — import `StatusTransitionGraph` from
    `@endora-commerce/admin-kit/components`.
  - `admin/src/modules/orders/orderStatusColor` — `ORDER_STATUS_COLOR_PRESETS` and
    `ORDER_STATUS_DEFAULT_COLOR` are `@endora-commerce/contracts`'; `readableTextColor` and
    `statusBadgeStyle` (which that file also re-exported as `orderStatusBadgeStyle`) are
    `@endora-commerce/admin-kit/lib`'s.

  **`@endora-commerce/mod-i18n` drops fifteen keys** — nine `appShell.nav.*`, four
  `appShell.palette.sub.*`, `appShell.nav.quickOrder` and `appShell.crumb.detail` — from the
  shared bundle in both shipped languages, nothing rendering them any more. Their replacements are
  module-relative keys in `@endora-commerce/mod-catalog`'s and `@endora-commerce/mod-orders`' own
  bundles.

  **One route tightens.** `/orders/new` was declared by the admin application and therefore
  ungated, while the sidebar row that advertised it carried `orders:write`; the route is
  `@endora-commerce/mod-orders`' own now and takes that code. A read-only operator who could
  previously open an order-entry form whose save would refuse now meets the admin's not-found
  treatment instead.

- 3583e78: `catalog` is a package: `@endora-commerce/mod-catalog`, with three subpaths (`.` for the
  manifest, `./backend` for composition, `./migrations` for the twenty-one migration classes) and
  an `i18n/` bundle directory beside `dist`. It is the largest module in the tree — 18 entities,
  35 services and four route surfaces — and nothing about its behaviour, schema or HTTP surface
  changes with the move.

  **`./backend` exports an `entities` array and no entity class by name** (D-168). Eighteen
  classes are reachable only through that array, which is the value the host's ORM registers, so
  there is exactly one of each in a process. That number is why the array's shape matters more
  here than anywhere else: a consumer that picks a class out of it with a `find` gets the union of
  eighteen constructors, which TypeScript collapses to one member that is almost certainly not the
  one asked for. Take the class by **name**, never by index. If you want a row's _shape_, the
  contract is in `@endora-commerce/contracts`.

  **Three names leave `./backend` on purpose**, all of them for host programs that construct
  catalogue state rather than serve it:

  ```ts
  import {
    CatalogProductReadService, // the read surface price-list migration is driven from
    legacyToCfType, // legacy attribute value type -> unified custom-field triple
    type CatalogQueryService, // the cradle slot a composition root declares
  } from '@endora-commerce/mod-catalog/backend';
  ```

  `CatalogProductReadService` and `legacyToCfType` are a service and a pure function, so D-168 —
  which bars _entity_ classes from this door — does not reach them; `CatalogQueryService` is a
  type and evaluates nothing. A host program cannot name this package's source instead: a
  compiled build sets `rootDir`, and a `.ts` outside it is a compile error even under
  `import type`.

  **Two `fastify` request properties this module reads are not its own.** `request.actor` and
  `request.apiKeyBinding` are `declare module 'fastify'` augmentations owned by `auth` and
  `api_keys`. Inside one program they are ambient; a package is its own program, so the two reads
  narrow locally rather than importing an interface neither owner publishes. An overlay wrapping
  `routes.external.ts` should expect the same.

  The twenty-one migration classes keep their names, so a database that has applied them sees
  nothing pending.

- 7af67c0: Declared as `peerDependencies` the packages these seven already publish types from (D-181).

  Each of them emits a `.d.ts` that imports a specifier its manifest declared only as a
  `devDependency`, which a consumer's install does not resolve. The consequence is silent:
  the type becomes `any`, and under `skipLibCheck: true` — what `tsc --init` writes — there
  is **no diagnostic at all**. Measured on `@endora-commerce/mod-catalog` with
  `@endora-commerce/mod-custom-fields` not installed: the exported
  `CatalogCradle.customFieldDefinitionService` typed as `any`, clean compile; with it
  installed, the correct `CustomFieldDefinitionApplyApi` and a refused assignment.

  Eleven peers, in two shapes:
  - **A published port interface of another module package** — `mod-catalog` →
    `mod-custom-fields`, `mod-customer-accounts` → `mod-organizations`, `mod-orders` →
    `mod-carts` / `mod-credit-limits` / `mod-inventory` / `mod-invoices` / `mod-promotions`,
    `mod-payments` → `mod-orders`. All are `import type … from '<pkg>/ports'` and all appear
    in the emitted declarations, so a consumer type-checking the package resolves them.
  - **A `@types/*` companion whose library reaches the declarations** — `@types/pdfmake`
    for `mod-invoices` and `mod-comparisons` (`pdfmake/interfaces.js` has no types without
    it), `@types/ssh2-sftp-client` for `mod-product-feeds`.

  **If you install one of these packages**, its peers are now install-time requirements
  rather than something your own tree happened to provide. `@types/nodemailer` and
  `@types/web-push` are deliberately _not_ among them: their libraries are imported inside
  function bodies and reach no published signature. Neither is `@types/react` or any other
  types package that contributes global declarations — those exist once in a program by
  construction, and forcing our copy is a conflict you could not fix.

  `minor` rather than `major`: nothing here changes an exported symbol or a call, and the
  requirement is one a consumer that type-checks these packages already had to satisfy for
  the types to mean anything. It is more than a patch because a resolver that was silently
  succeeding will now report an unmet peer.

- afedd32: Six modules declare the Page Builder blocks they own — all 74 of them.

  Each package's exported `manifest` gains `blocks` and `blockCategories`, and each
  ships the `blocks.<local>.label`, `blocks.<local>.description` and
  `blocks.category.<key>` entries for them in `i18n/en.json` and `i18n/pl.json`:

  | Package                    | Blocks              | Category declarations  |
  | -------------------------- | ------------------- | ---------------------- |
  | `mod-cms`                  | 30                  | 8 CMS sections         |
  | `mod-catalog`              | 8 (5 CMS, 3 e-mail) | 2                      |
  | `mod-orders`               | 8 e-mail            | 1 (`order`)            |
  | `mod-transactional-emails` | 17 e-mail           | 4                      |
  | `mod-invoices`             | 10 invoice          | 1 (`invoice`)          |
  | `mod-ksef`                 | 1 invoice           | 1 (`invoice`, joining) |

  **Nothing reads these declarations yet.** The Page Builder registry is still
  populated from the single hand-written `register('cms', …)` call, the three Puck
  configs are still keyed by the bare names, and no stored document changes. Read
  the block `name`s as the names those blocks will have, not as names anything
  resolves today.

  Two `(key, context)` sections are declared by two modules each and **merge**:
  the e-mail `content` section (`mod-transactional-emails` names it,
  `mod-catalog` joins) and the `invoice` section (`mod-invoices` names it,
  `mod-ksef` joins). A joining declaration carries its own `titleKey` and omits
  `weight` and `visible`, so it cannot take a presentation its author did not
  intend to take while still being able to title the section on its own when the
  namer is switched off.

  Three sections change owner or gain a member, which is the point of the exercise
  rather than a side effect: the CMS `catalog` section is `mod-catalog`'s (`cms`
  hand-writes it and owns no block in it); the e-mail `order` section is
  `mod-orders`'; `cms.InsertTemplate` and `transactional_emails.EmailInsertTemplate`
  gain a section, having had none; and `transactional_emails.EmailColumn` moves into
  a new hidden `internal` section.

  `mod-cms`' bundles rename one key: `pageBuilder.categories._internal` becomes
  `pageBuilder.categories.internal`, following the category key in
  `@endora-commerce/cms-components`. The rendered title is unchanged.

### Patch Changes

- f66359f: The stored Page Builder block names are namespaced, once, by five migrations.

  Each of the five table-owning modules rewrites **its own** columns — `cms` three, `blog`
  two, `transactional_emails` three, `newsletter` two, `invoices` one — with a recursive
  `pg_temp` function generated from `FROZEN_BLOCK_RENAMES`. A migration belongs to the module
  that owns the **table**, never to the module that owns the new name, so no new manifest
  `dependencies` edge arises: a block name is a string value inside a JSONB document, not a
  foreign key.

  The rewrite is **structural**: it replaces the value of a `type` property in a node position
  and nothing else. Twelve of the 74 names are ordinary English words (`Row`, `Text`, `Image`,
  `Map`, `Button`, …) that occur throughout shop content, so a textual substitution would
  corrupt a `RawHtml` block's markup and every `alt` attribute in the shop.

  It is **idempotent by construction** — every key of the map is bare and every value is
  dotted, so a second run finds nothing — and it **cannot fail on its input**: a name the map
  does not hold is left byte-identical and reported, never quarantined. `down()` applies the
  inverse over the identical walk.

  `cms` gains an operator command for the pre-flight:

  ```
  pnpm --filter backend run cli -- cms block-names
  ```

  Read-only, across all eleven columns, classifying every stored name as _will be renamed →
  new name_, _already namespaced_ or _unrecognised_. Run it before upgrading, resolve or accept
  the unrecognised set, take a backup, upgrade, and run it again: every _will be renamed_
  becomes _already namespaced_ and the unrecognised set is unchanged.

  `catalog`, `orders` and `ksef` are patch-bumped because their block declarations are now what
  the registry serves — the eight `catalog` blocks, the eight `orders` ones and
  `ksef.InvoiceSection` were previously registered as `cms`' and `invoices`'.

- e969343: `catalog` declares the forty-seven error codes it owns.

  `manifest.ts` gains an `errorCodes` array — feature 090 Phase 3
  (`specs/090-module-owned-error-codes/`). Nothing the package exports changes
  shape. The observable difference for a consumer is that this module's error
  sentences are now routed by its own declaration rather than only by the prefix
  chain in `@endora-commerce/mod-i18n`, which continues to answer identically for
  every one of them: the list is the chain's own answer, copied from the frozen
  capture, and is asserted equal to it in both directions.

- 5d9bb88: Error-code ownership: Tier B's six already-bundled modules declare the codes they own, and eight
  placeholder sentences leave the platform bundle.

  `manifest.errorCodes` gains seven codes on `@endora-commerce/mod-customer-accounts`
  (`ACCOUNT_BLOCKED`, `CANNOT_DEMOTE_LAST_ADMIN`, `CANNOT_REMOVE_LAST_ADMIN` and the four
  `CUSTOMER_*` record codes), six on `@endora-commerce/mod-catalog` (`BULK_TOO_LARGE`, the three
  `PACKAGING_UNIT_*` codes, `SELECTION_TOO_LARGE`, `SYSTEM_ATTRIBUTE_SET_IMMUTABLE`), three on
  `@endora-commerce/mod-orders` (`CURRENCY_MISMATCH`, `IDEMPOTENCY_KEY_REQUIRED`,
  `IDEMPOTENCY_KEY_REUSED`), two on `@endora-commerce/mod-mfa` (`TWO_FACTOR_REQUIRED`,
  `TWO_FACTOR_REQUIRED_BY_ROLE`), one on `@endora-commerce/mod-newsletter`
  (`ALREADY_SUBSCRIBED`) and one on `@endora-commerce/mod-promotions` (`PROMOTION_INVALID`);
  `@endora-commerce/mod-i18n` drops the same twenty from its own declaration, which is what
  decides where the error envelope looks for a sentence (D-129's remaining sweep, MR 4 of eight;
  D-121 tiers T1 and T2; D-186 §1 and §2 in `specs/080-f4-real-scope/rulings.md`;
  `specs/090-module-owned-error-codes/d129-sweep.md`).

  `@endora-commerce/mod-customer-accounts`, `@endora-commerce/mod-newsletter` and
  `@endora-commerce/mod-promotions` declare an error code for the first time. No wire shape moves:
  `error.code` is unchanged for all twenty.

  **Eight sentences are deleted from `@endora-commerce/mod-i18n`'s bundle, and this is
  operator-visible.** Each was the error code rewritten twice — `"Currency Mismatch."` in `en` and
  `"Błąd: currency mismatch."` in `pl` — which D-186 §2 refuses to carry into a module's own
  bundle, where it would read as that module's answer rather than as an unwritten sentence. Four
  of the eight are replaced by real prose in both languages in the receiving module's own bundle:
  - `errors.SYSTEM_ATTRIBUTE_SET_IMMUTABLE` in `@endora-commerce/mod-catalog`
  - `errors.CANNOT_DEMOTE_LAST_ADMIN` and `errors.CANNOT_REMOVE_LAST_ADMIN` in
    `@endora-commerce/mod-customer-accounts`
  - `errors.CURRENCY_MISMATCH` in `@endora-commerce/mod-orders`

  The other four — `TWO_FACTOR_REQUIRED`, `TWO_FACTOR_REQUIRED_BY_ROLE`, `ALREADY_SUBSCRIBED` and
  `PROMOTION_INVALID` — are codes nothing in the platform raises, so there was no refusal to
  describe and the placeholder is deleted without a replacement. A consumer that reads those keys
  out of `@endora-commerce/mod-i18n`'s bundle directly will no longer find them; nothing in the
  platform produced the codes they belonged to.

- eeb6a47: Four zone members for the category editor, the product editor and the sales-channel editor.

  `@endora-commerce/contracts` adds four members to `AdminZoneNameSchema`, each with its
  entry in `AdminZonePropsMap`:

  | Member                         | Props                                       | Rendered by                                           |
  | ------------------------------ | ------------------------------------------- | ----------------------------------------------------- |
  | `category.editor.after`        | `CategoryEditorZoneProps { categoryId }`    | the category editor's form, after its save/cancel row |
  | `product.editor.pricing.after` | `ProductEditorZoneProps` (reused)           | the end of the product editor's Pricing tab           |
  | `product.editor.channels`      | `ProductEditorZoneProps` (reused)           | the body of the product editor's Channels tab         |
  | `sales_channel.editor.after`   | `SalesChannelEditorZoneProps { channelId }` | below the sales-channel editor's identity form        |

  `CategoryEditorZoneProps` and `SalesChannelEditorZoneProps` are new exported interfaces.
  `ProductEditorZoneProps` is reused for the two product members rather than aliased: a props
  type is the shape the mount carries, and two places in one editor that both carry a product
  id carry the same shape.

  ```tsx
  import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';

  // A tab whose body is a zone shows its button by counting the zone, never by
  // naming the module that fills it.
  const contributions = useAdminZone('product.editor.channels', { productId });
  // …
  <AdminZone name="product.editor.channels" props={{ productId }} />;
  ```

  `@endora-commerce/mod-price-lists` gains an `./admin` subpath declaring two zone
  contributions — `category.editor.after` and `product.editor.pricing.after`, both at
  `price_lists:read` — and takes `DisplayModeOverrideRow` and `LinkedPriceListsPanel` with it.

  **`DisplayModeOverrideRow` loses its `label` and `inheritHint` props**, and that is a copy
  change an operator will see. A host cannot hand its own wording to a contributor it does not
  know, so the control renders `priceLists.displayMode.rowLabel` in every place it appears.
  Two screens read different words than before: the category editor, which passed `catalog`'s
  `categories.priceDisplayMode.label` / `.help` (both keys are removed from `catalog`'s
  bundle — hence its `patch`), and the product editor's Pricing tab, which passed this
  module's own `priceLists.linked.displayModeLabel` / `.displayModeHint`. Those two `core`
  keys are now read by nothing; they are left in place because the same props are still passed
  by `organizations`' detail screen, whose conversion is a separate merge request.

  `@endora-commerce/mod-sales-channels` gains an `./admin` subpath declaring one contribution,
  `product.editor.channels` at `sales_channels:read`, and takes `EntityChannelMembership` with
  it. Its four calls are rebuilt from the published `apiClient` rather than moving
  `sales-channels-client`, so the package reaches nothing in the admin application.

  `@endora-commerce/mod-inventory` gains an `./admin` subpath declaring one contribution,
  `sales_channel.editor.after` at `inventory:read`, and takes the panel formerly at
  `admin/src/modules/warehouses/ChannelMembershipPanel.tsx`. Its own
  `isVisible({ module: 'inventory', requiredPermission: 'inventory:read' })` gate is gone —
  the zone renderer applies presence and that code before the chunk is fetched — while the
  `inventory:write` half stays, because a contribution declares one code and the panel offers
  a read view and write actions behind two.

  No contribution declares a `match`: each names a member exactly one host mounts, and `match`
  narrows the mounts of one place.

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
- Updated dependencies [27ca81d]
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
- Updated dependencies [3786732]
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
- Updated dependencies [73da94f]
- Updated dependencies [e637f56]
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
  - @endora-commerce/mod-custom-fields@0.7.0
  - @endora-commerce/platform@0.7.0
