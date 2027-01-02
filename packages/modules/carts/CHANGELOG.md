# @endora-commerce/mod-carts

## 0.118.1

### Patch Changes

- @endora-commerce/admin-kit@0.118.1
  - @endora-commerce/contracts@0.118.1
  - @endora-commerce/email-components@0.118.1
  - @endora-commerce/platform@0.118.1

## 0.118.0

### Minor Changes

- 16ce667: The lines a cart left out (from a quote request, a shopping list, a rejected basket or a former Organization) carry a translated `message` beside their reason (#2143).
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

- 22b0faa: Issue #3375: the cart in use belongs to the buyer's current organization. After a join request, an assignment or a detachment, the next cart read closes the cart of the organization the buyer left (`abandoned`, no notification) and opens one for the current organization with the same products, checked and priced again. A cart made from a quote is not carried over. A cart that is already in the wrong organization corrects itself on the next read.

  - `GET /api/v1/cart` answers `previousOrganization`, `null` in every other case.
  - An order placed from the old cart is refused with `409 VERSION_CONFLICT`, `details.code` `cart_organization_changed`.
  - The cart history has two new actions, `closed_organization_changed` and `lines_carried_over`.

  Issue #3378: the cart opened after a rejection and the restored lines are written together, so no read answers it empty first. The audit log has one `cart.lines_restored_from_rejection` entry for them instead of one more per line; the cart's own history still lists every line.

- 880bfd9: **Breaking.** A bundle or a grouped product can no longer be put into a cart as one line of the set itself. `POST /api/v1/cart/items`, one-click buy, an order created in the admin and an order sent through the API answer `422 CART_PRODUCT_COMPOSITE` (`details.productId`, `details.productType`); until now the line was accepted and the order did not say what to ship. A client that sent the set sends a line for each product it contains, as the storefront's product page does. Lines already in a cart and lines from an accepted quote stay.

  - Quick order reports the line as `refused` with this code and adds the others.
  - A shopping list, a reorder and a quote turned into a cart leave the line out with the new reason `composite_product`; `CartWritePort.replaceItemsForCustomer` answers the reason `composite`.

  A buyer whose role in their new organization does not allow creating a cart is told so on the cart page: `previousOrganization` has a new field `creationNotAllowed` (issue #3375).

  Issue #3376.

- 1db1070: **Breaking.** `CartPlacementApplyPort` gains the required method `closeForOrder(em, { judged, orderId })`. It locks the cart, compares it with `judged`, the cart as `readActiveForPlacement` or `readWorkingForPlacement` answered it, and closes it, or throws `409 VERSION_CONFLICT` (`details.code: 'cart_changed'`) when the cart is another by now, or with `'cart_ordered'` when another order was placed from it. An implementation or a test double of the port outside this repository no longer compiles until it has the method. It replaces `completeForOrder`, which closes the cart without the comparison and is deprecated for one release. A caller of that one moves to `closeForOrder` and calls it before it starts a payment.

  An order no longer fails with `500` after its payment was started because the cart changed while it was being placed, and two orders placed from one cart at once no longer start two payments (#3526). A product added meanwhile goes into the buyer's next cart. Any other change is refused with `409` before a payment is started, and the buyer can order again. A second order from the same cart is told that the order is already placed. The abandonment sweep skips a cart that is being ordered from.

  For gateway adapters: `onStorefrontOrderCreated` is called after the cart was compared and locked, so never for a changed cart and never for two orders of one cart. The shipping adapter, the credit reservation, a `beforeCommit` hook and the commit still follow and can roll the order back. So a payment started for an order that then fails is still possible: that order does not exist, and the buyer's next attempt calls the adapter again with a new `orderId`. An adapter recognises it by that: a payment whose `orderId` has no order. The cart stays locked while the adapter runs. A buyer's or an operator's change of the cart waits for it for at most 10 seconds and is then refused with `409 VERSION_CONFLICT` (`details.code: 'cart_busy'`).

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

- 167c9e6: **Breaking.** `CartPlacementApplyPort` gains the required method `dropUnusableCoupon({ cartId })`. It takes a coupon that no longer counts off the cart, moves the cart's approval back one step, and answers what it took off. Where the cart has no such coupon, it answers `null` and changes nothing. An implementation or a test double of the port outside this repository no longer compiles until it has the method. One that knows no coupons answers `null`.

  An approved cart goes back to its approver, who gets the approval request by e-mail again, when the system takes its coupon off, because the coupon expired, was withdrawn or no longer reaches its minimum spend. A cart still awaiting its first decision goes back to `not_required`. Placement asks the same: `CartPlacementApplyPort.awaitsApproval` answers `true` for an approved cart whose coupon no longer counts, and `dropUnusableCoupon` takes the coupon off after such a refusal. A coupon that is gone when the approver approves comes off with the approval (#3610).

- d243d97: **Breaking.** `CartPlacementApplyPort` gains the required method `judgeApproval(input, em)`. It answers `awaits`, whether the cart may not be ordered yet, and `automatic`, the approval the limit gave, or `null`. An implementation or a test double of the port outside this repository no longer compiles until it has the method. One that knows no limit answers `{ awaits, automatic: null }` with what its `awaitsApproval` answers. `awaitsApproval` is deprecated since 0.118.0: a caller calls `judgeApproval` instead and passes its `automatic` to `closeForOrder`.

  An organization can set an amount up to which its members' carts need no approval. The net value of the goods after discounts is compared, on every read of the cart and again when the order is placed. A cart within the limit keeps `approvalStatus: "not_required"`, answers `primaryCta: "checkout"` and cannot be sent for approval. Its history gets `approval_auto_granted` when it is ordered. With no limit set, nothing changes.

  Members who hold both `carts.approve` and `carts.order_without_approval` set the limit through `PUT /api/v1/organization/cart-approval-limit`. Members who hold `carts.approve` read it through `GET`. Operators who hold the new permission `carts:approval_limit:write` set it on the **Commerce** tab of the organization, or through `/api/v1/admin/organizations/:id/cart-approval-limit`.

  `GET /api/v1/cart` answers the limit as `approvalLimit` to a buyer whose role needs approval (#3611).

- 4214455: **Breaking.** An approved cart that its buyer changes, or whose payer can no longer be used, goes to `not_required`, no longer to `pending`. The buyer sees that the approval was withdrawn and sends the cart again when it is ready; the approver gets the request by e-mail then, and no longer finds a cart in the pending list that nobody sent. An integration that waited for `pending` after such a change reads `not_required` with `primaryCta: "submit_for_approval"` and `approvalReturn.cause: "cart_changed"`.

  An approved cart whose prices the system brings up to date still goes to `pending`, and its approvers now get the request by e-mail at once, one for each change. The history names `system` and the cause. A change that leaves the cart as it was (the same coupon, the same payer, current prices) no longer withdraws an approval. Carts that wait for approval on the day of the upgrade stay as they are (#3633).

- ffa8a0d: `GET /api/v1/organization/carts/:id` answers the coupon, the discount and the amount to pay of the cart (`discount`, `grandTotal`, `vat`), computed as on the cart of its buyer. `total` stays the net of the lines (#3634).
- ee1c9ae: **Breaking.** `CartPlacementApplyPort` gains the required method `unusableCoupon(em, { cartId })`. It answers the cart's coupon and the reason when the coupon no longer counts, and `null` otherwise. An implementation or a test double of the port outside this repository no longer compiles until it has the method. One that knows no coupons answers `null`. `dropUnusableCoupon` answers the coupon's `code` and `reason` beside the approval status.

  The cart takes off a coupon that is used up or that its sales channel no longer offers, and says so in `couponDroppedThisRead`. `POST /api/v1/cart/coupon` refuses such a coupon with `422 CART_COUPON_REJECTED` and the reason `usage_limit_reached` or `wrong_channel` (#3638).

- 995642e: A coupon that is meant for another organization or customer group leaves the cart, and `couponDroppedThisRead` says why: `wrong_organization` or `wrong_customer_group`. This happens after an operator restricts the promotion, or after the buyer moves to another group or organization or chooses another payer. Until now the code stayed on the cart and gave nothing. An approved cart returns to its approver, as for any other coupon that no longer counts (#3663).
- ee15f0a: `GET /api/v1/cart` answers `productThumbnailUrl` on every line: the picture a listing of the basket's sales channel and language shows of the product, or `null` when it has none or is not available there. The pictures of all lines are read at once. The answers to adding, changing and removing a line do not resolve it and carry `null`, as they do for the name (#3799).
- abc224b: The cart says on each line whether it is sold out or asks for more than can be ordered, with and without variants (#3842). A reported batch (quick order, a saved list) and a basket seeded by ordering again leave a sold-out line out, name it and add the rest. While the inventory module is off, nothing is said and orders are placed as before.
- a339cef: The product page shows what a one-click order costs before it is placed: the products, a discount, the delivery, a payment surcharge and the total, all gross, for the variant, quantity and unit chosen. The total is calculated by the code that places the order. The button of a private customer can be pressed only while the total is shown; the button of a company keeps working while it loads or when it cannot be calculated. An order that would cost more than the total shown is refused, and the page shows the new total.

  - `GET /api/v1/quick-order/one-click/eligibility` takes `packagingUnitId`, and with a `quantity` its answer has the new `total`, or `total: null` and `totalRefusal` with the error code. Nothing is written or reserved.
  - `POST /api/v1/quick-order/one-click` takes an optional `expectedTotal`, as `POST /api/v1/orders` does, and answers `409 ORDER_TOTAL_INCREASED` when the order costs more.
  - The guide no longer advises shops that sell to consumers to leave `quick_order.one_click_buy_enabled` off.

  Issue #3892.

- c7bf6fa: **Breaking.** A coupon or a promotion now lowers the VAT of the goods it applies to (issue #926). A discount is a gross amount, as before, and the buyer pays the same total, except for a grosz where rounding allows no other. What changes is the VAT inside it: 10 % off goods of 100.00 net at 23 % and 50.00 net at 5 % leaves 90.00 and 45.00 net with 22.95 VAT, 157.95 together. Until now the whole VAT stayed on the order, and the invoice took the discount off on a line at 0 %.

  **An integration that reads invoice lines has to change.** The separate discount line at 0 % is gone, and a goods line's `netValue` is now after the line's discount. One that sends `unitNetPrice x quantity` to an external system loses the discount, or sends lines that do not add up to the invoice. Send `netValue` as the line's net, with `discountNet` as its discount: `quantity x unitNetPrice - discountNet = netValue`. Example: 1 x 100.00 at 23 % with 10 % off is `unitNetPrice` 100.00, `discountNet` 10.00, `netValue` 90.00, `grossValue` 110.70.

  An order placed before the upgrade keeps its discount without VAT, on its pages and on every invoice, correction and return, whenever they are issued.

  What changes in the data:

  - `taxTotal` of an order is the VAT after the discount.
  - **To add up the net rows, take off `discountNet`, not `discountTotal`.** `subtotal - discountNet + deliveryNet + paymentSurchargeNet + taxTotal` makes `total`. The gross rows still take off `discountTotal`. Every order reply and both total previews carry `discountNet`.
  - Each order line carries `discountAmount` and `discountNet`, what the discount takes off it, gross and net. `lineTotal` stays the line's gross before the discount. `orders.vat_method` is `per_rate_discount`.
  - An invoice of an order placed under the new rule has no line of the kind `discount`. One of an order placed before still has it.
  - The delivery and the payment surcharge are split over the VAT rates by the goods' net **after** the discount.
  - A discount never goes beyond the lines it applies to. A promotion on products that an earlier promotion made cheaper takes only what is left of them, and its amount in `appliedPromotions` is what it really took. It used to take the rest off other products. `DiscountResult.lineWeights` names the lines.
  - A free unit's gross is computed on its line's net rounded to two places, as the order stores it. This can move a discount by 0.01 where unit prices have four places.
  - The basket's `grandTotal` is the goods' net after the discount's net, and its `vat` carries `discountNet`. The basket used to take the gross discount off the net subtotal. The admin basket's `total` changes in the same way.
  - In the orders CSV export `tax_total` is the VAT after the discount, and `vat_method` says `per_rate_discount`.
  - `PromotionApplication` gains the optional `lineDiscounts`, the discount of each line of the snapshot, gross. An overlay's own promotion engine that does not answer it keeps working: the order spreads its discount over the lines by their gross. `DiscountResult` gains the optional `lineWeights`.

  A buyer who sees net prices reads the discount net in the basket, the checkout, the order pages and the confirmation e-mail, with the coupon's gross amount beside its code. A buyer who sees gross prices reads it gross.

- 194a67f: Changing and removing a basket line (`PATCH` and `DELETE /api/v1/cart/items/:itemId`) answer the basket as `GET /api/v1/cart` shows it: the discount, the applied promotions, the total and the VAT, each line at the price placement charges, with its name and its minimum flags (issue #3293). The reply used to carry a discount of 0 beside an applied code, no VAT and the stored prices. Adding a line (`POST /api/v1/cart/items`) keeps that short reply; read the basket for its discount.

  A coupon that no longer applies after the change is dropped, as before, by the next `GET /api/v1/cart`, which says so in `couponDroppedThisRead`. The replies of the writes, those to the coupon included, leave that notice and the one in `buyingForReset` to it. Until then such a code is in the reply with no discount.

- 387b3e5: **Breaking.** Orders and quote requests made from carts at the same time are handled in the order they came. Together they use at most 60 % of the database connections of one process, so the rest of the shop stays quick meanwhile. One that waits longer than 10 seconds is refused with `409 VERSION_CONFLICT` (`details.code: 'checkout_busy'`); nothing was ordered, sent or charged, and the buyer can try again.

  `CartPlacementApplyPort` has a new required method, `inTurn(place)`, which runs a placement when its turn comes. A module that only calls the port needs no change. An implementation or a test double of the port adds it: `inTurn: (place) => place()`.

### Patch Changes

- ef874f0: A cart in approval that changes because of a coupon, a payer, a reorder, an accepted quote or a refreshed price goes back to its approver or its buyer through the Command `cart.approval_resubmission_required`, as a changed line already does. The change and the move are saved together or not at all. The audit entry and the cart's history read as before (#2474).
- 087363d: The storefront stops waiting for the backend after 10 seconds on the cart page, its upsells and the list of the organization's carts, on product comparisons, on returns made without an account, and when a file attached to a return is opened; 30 seconds for the PDF of a comparison. The buyer then gets the page's usual error with a retry instead of a page that keeps loading. Changes the buyer makes have no limit. A storefront of your own takes over `lib/api/time-limit.ts`, `read-timeout.ts`, `cart.ts`, `comparisons.ts`, `returns.ts` and `returns-guest.ts`.
- 50661cf: A search suggestion and a product of a comparison now carry `vatRate`, so a store that shows gross prices
  shows them gross there too, and in the comparison PDF. An up-sell of the basket carries its price instead
  of none. A product page reads the buyer's tax profile once instead of up to three times (issue #3195).
- 60db89e: An empty column of a loaded record is compared in a way that also finds `undefined`, which is what the ORM puts there. No result changes (#3257).
- 8de0da1: The basket approval e-mails are written in each recipient's own language when the store offers it, else in the store's default one.
- d1d97bb: The e-mails about a cart sent for approval, approved or rejected have a button to that cart (template variable `cart.url`). A text you saved yourself is not changed.
- ae21e58: Four writes of a cart are decided on the locked cart. A cart read no longer drops the coupon of a cart an order was just placed from. When a role or a member stops needing approval, each submitted cart is withdrawn on its own, so one that cannot be written no longer keeps the others in the approver's queue. A cart is submitted only with the lines that were checked, so it cannot be submitted empty. A product added once the order has closed the cart goes into the buyer's next cart instead of being refused with `409`.
- 0f0a3a7: A cart gives one order or one quote request, never both (#3563). Converting a cart to a quote request while it was being ordered created the quote request as well and answered `500`; it now waits for the order and answers `409 VERSION_CONFLICT` (`details.code: 'cart_ordered'`), and no quote request is made. When the order is not done after 10 seconds, the answer is `cart_busy` and nothing is changed. A cart closed by the abandonment sweep or by a change of organization meanwhile is refused as well. One process converts at most two carts at a time; the others wait within the same 10 seconds. Converting the same cart twice at once gives one quote request, and both requests answer with it. When the quote request cannot be made, the cart stays open with its lines. The `cart_busy` message now names both reasons, an order and a quote request.
- c6017f8: When the system takes a coupon off an approved cart or brings its prices up to date, the cart's value is worked out before the change is written and compared with the organization's approval limit. A cart whose contents change in between is valued again. A cart whose value cannot be worked out no longer counts as above the limit: it keeps its approval, sending it for approval fails, and no approver is asked (#3611).
- edb08ac: A promotion with a usage limit per customer leaves the customer's cart once they have used it up, in the storefront and in the admin panel. The cart now tells the promotion engine whose it is (`CartSnapshot.customerAccountId`).
- 3e7d693: The panel writes every amount, count and rate in its own language: `PLN 1,234.56` in English, `1234,56 zł` in Polish, on the quote request screens too. It used to follow the currency, the browser or the screen. A tax rate shows no trailing zero and keeps its decimals (`23%`, `5.5%`). Fields, exports and the API are unchanged (#3882).

  The history of a quote request writes each price with its currency (`PLN 110.00 → PLN 105.00`), and the difference from the reference price reads `−16.67%`. In the `core` bundle, `rfq.detail.history.change.line_agreed_unit_price` and `rfq.detail.history.change.line_proposed_unit_price` no longer have the `{currency}` placeholder: `{before}` and `{after}` carry it. An override that still has `{currency}` keeps working; there it is empty. `rfq.detail.history.money` is no longer used and is gone.

- 94684fb: Reading a basket whose prices are cached finds each line's price directly instead of searching the cached prices once for every line, so a basket of 1,000 lines reads faster (issue #943). The prices it answers are unchanged.
- 8120aea: A cart's page aligns its amounts to the right, as an order's page does.
- 4c29476: A cart's change and its approval are decided on the same locked cart: a coupon, a payer, replaced lines or refreshed prices that meet a submission or an approval send the cart back for approval, an approval that waited for a change is refused, and a cart that was ordered or rejected meanwhile is not changed.
- fe5a24c: The documentation says that the cart and the order are in the sales channel's default currency, whatever currency the buyer chose in the header.
- 77352a8: `POST` and `DELETE /api/v1/cart/coupon` answer the basket as `GET /api/v1/cart` shows it (issue #3293). The reply used to carry the code with a discount of 0 and a total without it, and no VAT. After clearing a code, the discount of an automatic promotion stays in the reply.
- 6e0a100: A cart's page no longer runs each label into its value (_Ownerbuyer@…_): the value stands under its label.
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
  - @endora-commerce/email-components@0.118.0

## 0.117.0

### Minor Changes

- 0a34c8e: Saving a basket line to a shopping list, and taking a list into the basket through `POST /api/v1/cart/from-shopping-list/:id`, work on every installation. An instance made with `endora new instance` answered `503 MODULE_DISABLED` to both with shopping lists switched on, because only this repository's own composition joined the two modules. New port `cartShoppingListRegistry`; a composition that contributes `cartShoppingListBridge` keeps its own (#3111).

### Patch Changes

- b76747f: **Breaking.** `CartReadPort` gains the required method `findPriceDrift({ cart, items, organizationId })`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change. It answers `CartLinePriceDrift[]`, the basket lines whose stored price or currency is no longer current, without changing the cart; an empty array means none.

  Orders use the sales channel's default currency. Checkout offers matching delivery methods and refuses incompatible delivery or pricing-confirmed line currencies; placement retains price-change recovery for stale baskets. Currency-mismatch responses include `deliveryMethodCurrency` when the delivery method is the mismatch. `GET /api/v1/delivery-methods` lists only methods matching the channel currency. Preview remains read-only and never reprices the basket. Existing open quotes in another currency cannot be ordered after a channel currency change; no currency conversion occurs.

  Checkout review now shows delivery, VAT and gross amount rows before placement for every storefront buyer. A preview that cannot be read never blocks placement, which checks the amounts itself.

- c50ef90: The guest basket is merged into the customer's basket at sign-in on every installation. An instance made with `endora new instance` lost it, because only this repository's own composition asked for the merge (#3096).
- ff70b4c: Several first reads of a basket at once no longer fail with `409 VERSION_CONFLICT` (issue #3097). A storefront page asks for the basket more than once, and for a customer or an anonymous token without one each read tried to open it; all but the first failed on the unique index. The insert now yields to the basket another read opened, and every read answers that basket. The lines of a rejected basket are still brought back once, by the read that opened the new basket.
- ffdd547: A related or up-sell product, a line of a set and an up-sell of the basket now carry `vatRate`, the VAT
  rate the buyer is charged for that product. On a store that shows gross prices only, their tiles on the
  product page show the gross price instead of the net one (issue #3164).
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
- Updated dependencies [560ba33]
- Updated dependencies [ccd56b9]
- Updated dependencies [451f7a1]
- Updated dependencies [bd1a4d3]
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
  - @endora-commerce/email-components@0.117.0

## 0.116.0

### Minor Changes

- f3c2d7c: The sales team's purchase paths of the product visibility rules (`product-visibility-rules`): a product that a sales channel's website rule alone leaves out of the channel stays purchasable through an accepted quote and the administrator's order paths, judged as if it were on the channel. Its publication window, its audience and its channel status still apply; a status set for one language of the channel does not count. Nothing changes while `product_visibility_rules` is off, or for a channel no rule governs.

  - `@endora-commerce/contracts`: `ProductAvailabilityScope` gains the optional `admitRuleExcluded?: true`. `CartWritePort.addItems` options gain `admitRuleExcluded?: true`, and `CreateForCustomerOptions` gains `admitRuleExcluded?: true`. All additive.
  - `@endora-commerce/mod-catalog`: `catalogProductAvailabilityPort.filterAvailable` with `admitRuleExcluded` also answers the products that `productRuleGovernancePort.excludedOnlyByRule` names for that channel. Those products are re-judged without the membership clause, with the channel status (the channel cell, else the global status) in place of the per-language one. Without the flag, the answer is unchanged.
  - `@endora-commerce/mod-product-visibility-rules`: `productRuleGovernancePort.excludedOnlyByRule` now reads each product's stored channel status through `catalogProductReadPort.listChannelStatuses`. A product whose stored channel status is `inactive` stays `false`. A product with an `active` stored status, or with none, can answer `true`.
  - `@endora-commerce/mod-carts`: the cart view (`GET /api/v1/cart`) and submit-for-approval keep a line seeded from an accepted quote whose product only the rule leaves out, while the line is bound to the basket's own source quote. The line reads available and is judged on its minimums, and its `productSlug` is `null`, because the product page still answers 404. `addItems` passes `admitRuleExcluded` to its availability read.
  - `@endora-commerce/mod-orders`: placement and the checkout total preview keep such a line when it is bound to the basket's source quote, and only once that quote vouches for the basket. The quote is now vouched before the basket's products are read. Admin order create accepts such a product, and so do the admin preview (`POST /api/v1/admin/orders/preview`) and the admin clone to a quote request. The option stays internal to placement: `OrderPlaceOptions`, `OrderPlacementPort` and `orderCommandPort.place` do not carry it.
  - `@endora-commerce/mod-quote-requests`: `createForCustomer` honours `CreateForCustomerOptions.admitRuleExcluded` on its create path only. It is never read from `minimums: 'warn'`.

  The buyer's own add, listings, search, the product page, `POST /api/v1/cart/from-quote-request/:id`, the one-click buy and the API order intake answer as before.

### Patch Changes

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

- b0374f1: A cart sent for approval (`POST /api/v1/cart/submit-for-approval`), approved or rejected by an approver (`POST /api/v1/organization/carts/:id/approve`, `/reject`) and rejected by a platform administrator (`POST /api/v1/admin/carts/:id/reject`) now runs as the `cart.approval_submitted`, `cart.approval_approved`, `cart.approval_rejected` and `cart.admin_rejected` Command. The cart's transition, its row in the cart's history (`cart_audit_entries`, with the rejection reason) and the one audit-log entry commit together; the services no longer write the entry by hand. The action, the object, the state codes, the actor and the number of entries are unchanged. An entry written by a platform administrator, or by an operator acting as a buyer, now carries the request's IP address and user agent; an entry a buyer or an approver causes themselves still carries neither. A refused decision answers as before and records nothing. The minimums read at submission and the approval e-mails stay outside the transaction. The approval cascade that returns pending carts to `not_required` when a role gains `carts.order_without_approval` is unchanged and carries a `command-coverage-ignore` saying it is a system write started by an event subscriber.
- 2f21f1e: A line added to a cart (`cart.line_added`, one per line of a batch), a quantity changed (`cart.line_qty_changed`), a line removed (`cart.line_removed`), a guest cart merged in at sign-in (`cart.cart_merged_from_anon`) and the lines of a rejected cart restored into a new one (`cart.lines_restored_from_rejection`) now each run as a Command: the line, its row in the cart's history (`cart_audit_entries`) and the one audit-log entry commit together, and the approval reset the change causes runs inside it as the child Command `cart.approval_resubmission_required`, with its entry and history row recorded before the change's. The actions, the object, the state codes and the number of entries are unchanged. The entry's actor and network details now follow the request: an administrator creating an order for a customer is recorded as the actor of its lines, with the request's IP address and user agent; an API key records no actor and the request's IP address and user agent; an operator acting as a buyer now also records them; the approval reset caused by the sign-in merge records no actor. A buyer's or a guest's entry is unchanged. Prices are resolved before the Command opens; the Command locks the cart and re-reads the line, and a line another request changed in between is priced again, at most three times, after which the change answers `409 VERSION_CONFLICT`. `CartService` and `CartAuditService` no longer take the parameters they stopped using, `CartAuditService.record` is removed, and the Command Bus is a required parameter of `CartService`, `CartApprovalService` and `CartAdminService`.
- 52deae1: A record's history now carries its record's tenancy classification instead of none:
  `CartAuditEntry` is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestEvent` and
  `QuoteRequestRevision` are `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, and
  `OrderComment` is `@TransitivelyScoped('Order', 'orderId')`. They were `@GlobalEntity`. The
  classification attaches no query filter, so no table, column or reply changes: every history is
  still read only after its cart, quote request or order has been loaded through the module's
  scoped read, and only by that record's id.
- 7a022dd: The platform audit-log entry of a cart action (`cart.<action>`) takes its actor from the request's
  tenant context, as an entry written by a Command does. A buyer acting on their own cart, an
  organization administrator approving or rejecting one, is the entry's `actorCustomerAccountId`; an
  operator acting as a buyer is recorded as the operator (`actorAdminUserId`) plus the buyer
  (`impersonatedCustomerAccountId`); a platform administrator is `actorAdminUserId`; system steps and
  the abandonment sweep name no actor. Where the request names no buyer yet, as when an anonymous cart
  is merged at sign-in, a buyer's action still lands on `actorCustomerAccountId`. Until now a buyer's
  own action landed on `impersonatedCustomerAccountId` and an operator acting as a buyer was not
  recorded. Entries recorded before this release are left as they are.
- b4522a8: A record's child rows now carry their record's tenancy classification instead of none: `CartItem`
  is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestItem` is
  `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, `OrderItem` and `OrderAppliedPromotion`
  are `@TransitivelyScoped('Order', 'orderId')`, and `ReturnCaseComment`, `ReturnCaseItem`,
  `Refund` and `ReturnShipment` are `@TransitivelyScoped('ReturnCase', 'returnCaseId')`. They were
  `@GlobalEntity`. The classification attaches no query filter, so no table, column or reply
  changes: the rows are still read only after their cart, quote request, order or return case has
  been loaded through the module's scoped read, and only by that record's id. A guest return case's
  rows follow the case's empty organization.
- 295d8b2: Updating or removing a cart line that is not in the caller's cart (`CartService.updateItem`,
  `CartService.removeItem`, `PATCH` / `DELETE /api/v1/cart/items/:itemId`) answers `404 NOT_FOUND`
  "Cart item not found.", the same as a line id that does not exist. Saving such a line, or a
  malformed line id, to a shopping list (`POST /api/v1/cart/items/:itemId/save-to-shopping-list`)
  answers the same `404`. An owner's own line is updated, saved and removed as before.
- 381d7d8: Saving a cart line to a shopping list (`POST /api/v1/cart/items/:itemId/save-to-shopping-list`)
  accepts the same lines as updating or removing one: a line of the caller's cart for the request's
  sales channel. A line of the same customer's cart on another channel answers `404 NOT_FOUND`
  "Cart item not found.", like a line id that does not exist, and adds nothing to the list. The
  lookup is `CartService.getCallerLine`, which `updateItem` and `removeItem` now share.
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
  - @endora-commerce/email-components@0.116.0

## 0.115.0

### Minor Changes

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

- b752e4d: The admin carts list shows each cart's item count under its total, in the table and on the phone card; it was declared as the total column's secondary line, which the shared table never draws on a column that is not primary (issue #1402).
- 96f664f: Translation keys follow the one plural-group spelling: a base key with `<key>.other` and at least
  one other CLDR category, `<key>.one`, `<key>.few`, … (a lone `<key>.other`, such as an enum label, is
  an ordinary message) (`specs/206-module-translation-overrides/`, WP-1). An overlay that overrides one of
  these keys must rename it too:

  - `mod-carts`: `minicart.item_count_one` / `_other` → `minicart.item_count.one` / `.other`.
  - `mod-product-feeds`: `builder.needsAttention` → `builder.needsAttention.other`; the template
    builder's attention bar reads the new key.
  - `mod-pwa`: `push.queued`, which nothing read, is removed; `push.queued.one` … `.other` are
    unchanged.

- a31752e: An organization cart's approval covers the lines (product, variant, quantity, unit price) and the payer it was approved with. Replacing the lines through `cartWritePort.replaceItemsForCustomer` (a reorder, an accepted quote), merging guest lines in at sign-in, choosing, clearing or resetting the payer, and storing a moved price after a placement refusal now send an approved cart back to pending approval, and a submitted one back to its buyer, as a line edit already did. The approval stores a fingerprint of the cart's contents in the new `carts.approved_contents_fingerprint` column; `cartPlacementApplyPort.awaitsApproval` takes an optional second `EntityManager` argument and an optional `cart.id`, and answers an approved basket whose contents no longer match as awaiting approval. The migration sends every approved cart that can still be ordered and has no recorded contents back to pending approval.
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

## 0.114.0

### Patch Changes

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
  - @endora-commerce/email-components@0.114.0

## 0.113.0

### Minor Changes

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

- 24d63e2: Organization merge participant (issue #1907, `specs/192-organization-merge/` T043): the loser's carts and every cart _Buying for_ the loser are re-pointed to the survivor through the new irreversible `cart.merge_reassign` Command (`records` phase). A _Buying for_ that would name the cart's own Organization is cleared with its terms, and each moved cart's recompute cache is dropped so it is repriced on its next read.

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
  - @endora-commerce/email-components@0.113.0

## 0.112.0

### Minor Changes

- 467b075: Issue #1396: the admin cart detail now shows the gross total beside the net total.

  - `GET /api/v1/admin/carts/:id` answers a new `totalGross` (`adminCartDetailPayloadSchema.totalGross`). It is what the buyer pays for the goods after the discount, the same figure as the cart read's `vat.grandTotalGross`. It is `null` when a line's VAT rate cannot be resolved. Additive: a client that does not read it is unaffected.
  - The cart detail screen labels its total row **Net total** and adds a **Gross total** row when `totalGross` is known.
  - No amount changes. The cart read's `grandTotal` and the admin detail's `total` stay `subtotal − discount`, never below zero: a net figure with the gross discount taken off untaxed, as the order and the invoice book it. The contract now documents this, and documents that the figure reads 0 when a fixed amount larger than the net subtotal is applied. The admin list's `total` is the lines' net before any discount.

- 8b29aae: Carts can be bought for a related payer on the payer's commercial terms. New route `PUT /api/v1/cart/buying-for` (`setCartBuyingForRequestSchema`, `setCartBuyingForResponseSchema` with a `cartRepricingSummarySchema`) reprices the active cart — prices, line VAT and promotions — for the payer. The cart payload carries `buyingFor` and `buyingForReset` (both `null` by default); a cart read resets a context whose link is no longer usable. A new migration adds `buying_for_organization_id` and `buying_for_terms` to `carts`. Without `related_payers` no payer can be chosen and nothing changes.

### Patch Changes

- bbfcd80: Issue #1350: percent-off and free-unit promotions now compute on the gross the buyer pays. They used to compute on net prices while the discount came off the gross total.

  **Behaviour change on upgrade.** A buyer pays less than before for the same promotion. Before, "10 % off the cart" at 23 % VAT took about 8.1 % off what the buyer paid, and a "free" unit still cost its VAT. Now 10 % off is 10 % of the goods gross, and a free unit is free VAT included. Fixed-amount promotions take off the same amount as before. Orders placed before the upgrade are not changed.

  - `percentage_off_cart`, `buy_x_units_percent_off`, `spend_x_percent_off`, `every_nth_product_percent_off` and the legacy `percentage_off` kind take their percentage of the gross. The gross is VAT per rate on the sum of the line nets (`vatByRate`), the same figure the cart and the order charge.
  - `buy_x_get_y_free` and `buy_x_units_y_free` take off the free units' gross. They also pick the cheapest or most expensive unit by its gross price, which only differs from before in a cart that mixes VAT rates.
  - Unchanged: `amount_off_cart`, `buy_x_units_amount_off`, `spend_x_amount_off`, the legacy `amount_off` kind and `free_delivery`. They take the same amount, still capped at the net subtotal. The "spend X" steps, `minCartSubtotal` and the rule builder's cart total still compare the net subtotal.
  - `CartLine` (`cartLineSchema`, the line of `CartSnapshot`) gains an optional `taxRate`, the line's VAT rate as a fraction (`0.23`). A line without it carries no VAT, so its gross is its net. The cart read, the admin cart detail, the checkout preview and order placement all pass the rates they charge, so all four show the same discount. A caller of `POST /api/v1/admin/promotions/preview` must send `taxRate` on each line to get the discount an order would take.
  - `PromotionApplication.total` is now the goods gross left after the discount plus the delivery left. `subtotal` stays the net subtotal.

- f5b8275: The admin carts list now shows translated labels (EN and PL) for the cart status and the approval status, in both filter selects and in the status badges. Before, it showed the raw codes, such as `rejected_by_org_admin`. The screen's title, description, column headings and empty and loading text were missing from the `carts` catalogue, so they appeared as raw keys. They are now in the catalogue too, with the new `carts.status.<code>` and `carts.approvalStatus.<code>` keys.

  `OrganizationStatusBadge` now reads its labels from the `core` catalogue (`organizationStatusBadge.<status>`, EN and PL) instead of hard-coded English. The badge is used in the organizations list, the moderation panel and the organization pickers. The English labels are unchanged.

- 03dcd65: The admin cart detail now shows translated labels (EN and PL) for the cart status and the approval status badges, read from the `carts.status.<code>` and `carts.approvalStatus.<code>` keys. Before, it showed the raw codes, such as `rejected_by_org_admin`. Most of the screen's other text was missing from the `carts` catalogue and appeared as raw keys: the page title, the field and line-table headings, the history table, the reject form, and the empty, error and not-found messages. They are now in the catalogue too.

  On the carts list, the fallback shown for a cart with no owner name and the item-count line are now in the catalogue (`carts.owner.anonymous`, `carts.itemCount`) instead of English text.

- a56109e: Issue #1396: promotion thresholds and fixed-amount caps now use the gross the buyer pays. They used to use the net subtotal, while percent-off discounts already used the gross (#1350).

  **Behaviour change on upgrade.** Some promotions now apply to carts they skipped before, and some fixed amounts take off more. A minimum spend of 500 used to need 500 net; now it needs 500 gross. A fixed amount used to stop at the net subtotal, so 150 off a cart of 100 net / 123 gross left the buyer paying 23. Now it can make the goods free, VAT included. Orders placed before the upgrade are not changed.

  - `minCartSubtotal`, the rule builder's `cartTotal` and the "spend X" steps of `spend_x_percent_off` and `spend_x_amount_off` compare the goods gross before any discount. The gross is VAT per rate on the sum of the line nets (`vatByRate`).
  - `amount_off_cart`, `buy_x_units_amount_off`, `spend_x_amount_off` and the legacy `amount_off` kind are capped at the gross.
  - Applying a coupon (`POST /api/v1/cart/coupon`) and re-checking it on the cart read compare its minimum spend with the gross, at the rates the cart read and order placement charge. A coupon refused with `below_min_spend` reports a gross `shortfall`.
  - An operator who set a minimum spend or a "spend X" step as a net amount should review it: the same figure is now reached by a smaller net basket.

- e78d27d: Admin screens show translated labels (EN and PL) where they used to show raw codes:

  - Quote requests: the status badge in the list and the detail, the status filter and its chips. The status keys are now `rfq.status.<value>` in the `core` catalogue, which replace the unused `rfq.list.statusFilter.<value>` keys. `rfq.list.statusFilter.all` stays.
  - Cart detail: the actor, the action and both states in the history feed (`carts.audit.actor.*`, `carts.audit.actionLabel.*`).
  - Customer detail: the status of each order, quote request and cart in the history panels, and the address kind.
  - Availability notifications: the status badge. Asset detail: the kind of each record that references the asset.

  Technical values are gone from the order, quote request and cart screens. The order and quote request detail headers no longer repeat the UUID next to the copyable business ID. The order detail names the delivery and payment methods instead of showing their codes. When the Organization or customer details are missing, it says so instead of printing a UUID (`orderDetail.org.unavailable`, `orderDetail.customer.unavailable`). The carts list starts each row with the cart's owner, linked to the cart, instead of the first eight characters of its UUID. The cart detail header names the owner and the Organization, and an anonymous owner is now labelled "Guest" (`carts.owner.anonymous`). The `carts.column.id` key is removed.

- 988436f: Sales admin screens drop the page descriptions that repeated their title or addressed developers (issue #1436, UX audit 2026-11-17, DS-02). The Orders, Customers, Returns, Quote requests, Carts and Organizations lists, the order and quote-request create screens, Order statuses, Return statuses, Payment methods, Credit limits, the promotion editor, Promotion statistics, Order on behalf, New organization, Change tax ID and Convert to company no longer show a description. The payment and delivery method Integrations cards drop their one-line intro.

  Kept descriptions are now one line: Return delivery methods ("A return cost of 0 means the shop pays for the return."), Delivery methods ("Price changes don't affect orders already placed."), Promotion rules, Online customers and Customer groups ("A customer's own group overrides their organization's."). New organization says that members are invited from the organization's page beside its Save, as `create.hint.inviteMembers`.

  Translation keys removed from both `en` and `pl`: `core` `orders.page.description`, `orderCreate.description`, `orderStatusConfig.description`, `rfq.list.description`, `rfqCreate.description`, `organizations.page.description`, `returns.description`, `returns.statuses.description`, `legacyMethods.payment.description`, `legacyMethods.integrations.description`, `legacyMethods.integrations.shippingDescription`, `creditLimits.page.description`, `promotions.edit.description`, `promotionStats.description`, and the unused `rfq.detail.convert.description` and `rfq.detail.approveDescription`; customers `list.description`; carts `carts.page.description`; quick_order `onBehalf.page.description`; organizations `create.description`, `changeTaxId.page.description` and `convertToCompany.page.description`. A deployment that overrides one of these keys can drop the override.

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

- c15eb60: The admin list page pattern (issue #1439, UX audit DS-05) and a pager on the Customers,
  Organizations and Carts lists (issue #1473, SALES-08).

  `@endora-commerce/admin-kit/components` exports `ListPage` (with `ListPageProps` and
  `ListPageLoad`) — the `PageHeader` with its one "New …" action, a toolbar row that is not a card,
  the count in a live region, one results card with loading, error-with-retry and ready states, and
  the `PaginationFooter` under it — and `useListPagination({ scope, maxPageSize })` with the pure
  helpers `pageSizesUpTo`, `fitPageSize` and `lastPageIndex`. The hook keeps the admin's remembered
  page size per list, offers only the sizes the endpoint serves, and moves back to the last page
  that exists when a response reports a smaller total. It reads the page-size preference, so it
  needs `AuthProvider` above it. The `core` bundle gains `common.list.loadError`. The pattern is
  documented in the kit README under "List pages".

  `GET /api/v1/admin/organizations` accepts `page` (one-based, default 1) and `pageSize` (1–200;
  `limit` when omitted) and answers `meta: { page, pageSize, total }` beside `pagination`, whose
  `hasMore` now says whether a later page exists. `@endora-commerce/contracts` adds
  `adminOrganizationListPageQuerySchema` and the `meta` member of
  `adminOrganizationListResponseSchema`. A caller that names neither parameter keeps its one
  `limit`-sized first page, now ordered by `createdAt` and then `id`, so a page boundary never
  repeats or skips a row.

  The Customers, Organizations and Carts admin lists page through every row, open a record from its
  name instead of an "Open" button in each row, tell "none yet" from "none match — Clear filters",
  and offer a retry when the list fails to load. The Customers organization filter is the searchable
  `OrganizationPicker` instead of a list of the first 50 organizations, and resetting two-step
  verification for an organization asks first.

- fc7f669: The six sales lists now have one shape (issue #1500, UX audit SALES-24). Each is the kit `ListPage` with the kit `ListToolbar`, so the toolbar is a named `search` landmark in a plain row, not a card. Below it is one results card that holds the bulk bar, the table and the pager. The kit `EmptyState` tells "nothing here yet" apart from "nothing matches these filters", and the second one offers _Clear filters_.

  - **Orders**: _New order_ is in the header for an operator holding `orders:write`. The toolbar, bulk-bar and results cards are now one card. While rows are selected, the bulk _Change status_ button is outline, so _New order_ stays the one filled primary. Each row has a menu with _Change status…_ and _Print invoice_ for that one order, plus _Open organization_. The pager offers only the page sizes the endpoint serves.
  - **Quote requests**: the hand-built toolbar, filter toggle and chips are replaced by the kit toolbar, so the advanced filters sit behind _More filters (n)_. Each row's menu has _Open organization_.
  - **Returns**: the four configuration links (workflow, reasons, return methods, clauses) are one _Settings_ menu next to _Export CSV_. The search is no longer listed as a chip. _Clear all filters_ empties the search too. When a case has an order, its row menu has _Open order_.
  - **Customers**, **Organizations**, **Carts**: these use the kit toolbar and the kit empty state. Each filter is named by its label, and its first option says what it is ("All statuses"). Customers and Carts rows have _Open organization_.

  Removed unused translation keys: `orders.open`, `orders.loading`, `orders.empty`, `rfq.list.open`, `rfq.list.loading`, `rfq.list.filter.toggle`, `rfq.list.filter.clearAll`, `returns.loading`, `returns.empty`, `returns.action.open`, `returns.filter.clearAll`, `organizations.filter.all` (core); `list.search.chip` (returns); `list.clearFilters` and `list.filter.all` (customers); `list.clearFilters` (organizations); `carts.clearFilters` and `carts.filter.all` (carts). The admin-kit README documents how the two compose.

- df16345: The Settings screen shows less on every row (UX audit SHELL-09, SHELL-23). A row no longer carries a value-type badge, a source badge or a "Default … · 0 per-channel overrides" footer: one muted line appears only when the value in force differs from the default or channels override it. A changed row is marked by a bar at its edge, a switched-off module's group states its read-only reason once, the "Editing for" channel picker sits in the toolbar beside the search, and the hard-coded "system" group badge is gone. Single-line controls sit to the right of the setting's name.

  A setting's description is now at most 120 characters (`check:text-budget`), with the long explanations left to each module's documentation page, and it never falls back to another language: in Polish the screen shows the Polish description or none. Every module that declares settings now ships `settingLabels.<code>.name` and `.description` in English and Polish, so the screen no longer shows English names in Polish. Where a manifest declared one of the shortened descriptions, its `description` is the same shorter sentence.

- e6451ff: The admin cart detail asks for a rejection in a dialog (issue #1548, UX audit 2026-11-17, SALES-26). _Reject cart_ moved from a card of its own between the lines and the history into the header's "More" menu. It opens a dialog with the required reason; an empty reason is refused with an error on the field, and a refusal from the server is shown inside the dialog. After the rejection, the header says "Cart rejected" and focus moves to the recorded reason. The screen refreshes in place instead of showing the loading line again. An operator without `carts:reject` is not offered the action. The recorded reason now names who rejected the cart by role ("Platform admin", "Organization admin") instead of the stored `admin:<id>` value.

  Translation keys in the `carts` catalogue, in both `en` and `pl`: added `carts.reject.title`, `carts.reject.message`, `carts.reject.reasonRequired` and `carts.reject.done`; removed `carts.reject.submitting`. `carts.reject.confirm` now reads "Reject cart" and `carts.reject.cancel` reads "Keep cart". A deployment that overrides `carts.reject.submitting` can drop the override.

- 2d0537e: The organization carts list (`GET /api/v1/organization/carts`) and a cart's admin audit feed (`GET /api/v1/admin/carts/:id/audit`) now order by `id` after the chosen key, so carts or entries sharing a timestamp no longer repeat or go missing across pages (#1760).
- 0686447: Always pass the admin UI language to `formatDate(value, language)` and `formatDateTime(iso, language)` (`@endora-commerce/admin-kit/lib`), taking it from `useTranslationContext()` or `useAppLanguage()` (`@endora-commerce/admin-kit/i18n`). **Upgrade note:** calling either without a language is now `@deprecated`. It still falls back to the browser's locale, but that fallback will be removed in a later release, so `formatDateTime(order.placedAt)` should become `formatDateTime(order.placedAt, language)` now. The kit's field-protection summary reads the language without requiring `AppLanguageContext`, so an integration zone rendered without it keeps working.

  Every admin date now goes through them, so a screen no longer mixes `17.11.2026`, `11/25/2026` and `Nov 22, 2026`: the lists, detail pages and panels of every module that called `formatDateTime` without a language, and the screens that called `toLocaleDateString` / `toLocaleString` directly (the CRM board card, the Projects stage bar and templates list, the Organization sales reps tab — which wrote every date in Polish — the blog post editor, comparisons, the dictionaries audit, display-mode overrides, the feed schedule's next run, the online-customers refresh time, the product list's update date, and the kit's comment thread, record history, field-protection summary and order reference). `endora new module` scaffolds its list's date the same way.

- 9eee781: The Admin UI in Polish no longer shows four kinds of text in English (issue #1809).

  - **Order statuses** are named in the admin's language on the Orders list, the order detail, the bulk status dialog and the Order statuses screen. The names were always stored per language; the screens read the English one.
  - **CMS hooks**: the 23 seeded hooks, such as "Search Page Bottom", are named and described in the admin's language until an operator renames them. A renamed or custom hook keeps the operator's text.
  - **Transactional e-mails**: each e-mail's name, description and the reason it cannot be switched off come from the sending module's bundle (`transactionalEmails.<code>.name`, `.description`, `.reason`), in the language the response is read in.
  - **Platform → Modules**: each module's name, description and the reason it cannot be switched off come from the module's own bundle (`module.name`, `module.description`, `module.nonDeactivatableReason`). `GET /api/v1/admin/modules` gains an optional `nonDeactivatableReason` field on each row. `auth`, `currencies`, `email` and `languages` now ship translation bundles.

  Each of these falls back to the English declared in code when a bundle has no entry. `endora new module` now writes `module.description` into the scaffolded bundles.

- f74fe34: `carts`' `Migration20260611T140352CartsConsolidation` no longer adds or drops
  `organizations.requires_cart_approval` (issue #611). The column belongs to `organizations`, which
  already drops it in `Migration20261104T094535OrganizationsDropLegacyRoleColumns` and re-creates it
  in that migration's `down()`. The old migration keeps its class name, so a database that has
  already applied it does not change. A database migrated from empty now never has the column; its
  final schema is the same as before. `FIRST_PARTY_FOREIGN_WRITE_EXEMPTIONS` no longer lists `carts`
  writing `organizations`.
- 497d011: The admin carts list (`GET /api/v1/admin/carts`) now orders every sort it offers by `id` after the chosen key, so carts sharing a last-activity, creation or update time no longer repeat or go missing across pages (#1621).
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
- Updated dependencies [5850aac]
- Updated dependencies [c042024]
- Updated dependencies [8a5725e]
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
  - @endora-commerce/platform@0.112.0
  - @endora-commerce/contracts@0.112.0
  - @endora-commerce/admin-kit@0.112.0
  - @endora-commerce/email-components@0.112.0

## 0.111.0

### Minor Changes

- 48f21ff: The cart abandonment sweep now runs on its own schedule (issue #1119). Before, it ran only when an operator scheduled `pnpm run cli carts abandonment-sweep` with cron. Now `carts` installs a BullMQ Job Scheduler, `carts.abandonment.sweep`, that fires every 15 minutes (`CART_ABANDONMENT_SWEEP_EVERY_MS`). The scheduler is installed in every process that runs queue consumers. The consumer is attached through `ctx.worker`, so no tick runs while `carts` is unavailable on the platform. A tick first asks `CartAbandonmentWorker.hasSweepWork()` whether any cart is due, without a tenant scope. It enters the system scope and runs `CartAbandonmentWorker.sweepInScope()` only when a cart is due, so an idle instance writes no `tenant.escape_hatch` audit row. `sweep()` keeps its behaviour and is still what the command runs, for a manual pass.

  The package now declares `bullmq` (`^5`) as a peer dependency. An instance that already used `carts abandonment-sweep` in cron can remove that cron entry.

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

- fcfc995: `services/cart-availability.ts` no longer re-exports `firstLanguageTag` (issue #1011). Nothing in the module reads it since the basket resolves its language through `requestScopeLanguage`, and the helper itself stays in `@endora-commerce/contracts`. The file is not on the package's export map, so no published entry point changes.
- 249305a: **The storefront basket's scope language is the channel language `Accept-Language` asks for, read as a q-weighted list** (issue #1011). Every storefront route that resolves the basket (`/api/v1/cart` and its `items`, `coupon` and other sub-routes) took the header's first tag alone as the language the basket's lines are judged and named in, so `Accept-Language: en;q=0.2, pl-PL;q=0.9` asked about English and `de-DE, pl;q=0.5` about the channel default, and adding a product available only in Polish was refused with `404`. The language is now resolved through `requestScopeLanguage` from `@endora-commerce/contracts`, as the catalogue does since #397: the tags in descending `q`, each matched against the channel's languages (exactly, then by base language), the first one the channel offers winning, else the channel's default. The language messages are worded in is unchanged. A request without the header behaves as before. And an anonymous visitor's first add to a basket (`POST /api/v1/cart/items` without a usable basket cookie, which mints a new basket token) dropped the request's language altogether and was always judged in the channel's default language; it is now judged in the same language as every other basket request.
- ed57923: Published tarballs no longer carry source maps (issue #107). Every package publishes `dist` and
  not `src`, so each `.js.map` and `.d.ts.map` pointed at source files no consumer had; they were
  about a third of a tarball's unpacked size. Each package's `files` list now ends with
  `"!dist/**/*.map"`: `@endora-commerce/mod-quick-order` packs 69 files instead of 131 (243.6 kB
  unpacked instead of 359.9 kB), and `@endora-commerce/test-kit` packs 25 instead of 47. The
  compiled JavaScript, the type declarations and every other shipped file are unchanged, and so is
  every export. A stack trace from an installed package now names the compiled `dist` file rather
  than a source path that does not exist in the install.
- a859fae: **Every storefront route that fills the basket in a batch judges its lines in the request's language** (issue #1293). `POST /api/v1/quick-order/build` with target `cart`, `POST /api/v1/shopping-lists/:id/convert-to-cart`, `POST /api/v1/cart/from-shopping-list/:id` and `POST /api/v1/cart/from-quote-request/:id` reached the basket's batch add without the request's language, so every line was asked about at the sales channel's default language whatever the buyer browsed in: a product switched off in the default language but on in the buyer's was refused (`404` from quick order) or skipped (`product_not_found` / `not_purchasable` from the conversions). They now pass the channel language `Accept-Language` asks for, resolved through `requestScopeLanguage` as `POST /api/v1/cart/items` does since #1011, through `CartWritePort.addItems`' new `languageTag`; `mod-carts` honours it on the port and on its own conversion routes. A request without the header behaves as before.
- 8e7f794: **One-click buy judges its product in the request's language** (issue #1308). `POST /api/v1/quick-order/one-click` wrote its line into the working basket and placed the order without the request's scope language, so the product was asked about at the sales channel's default language whatever the buyer browsed in: a product switched off in the default language but on in the buyer's was refused with `404 PRODUCT_NOT_FOUND`. The route now passes the channel language `Accept-Language` asks for, resolved through `requestScopeLanguage` as `POST /api/v1/cart/items` does since #1011, to `CartWritePort.addItems` and `OrderPlacementPort.placeOrder` through their new `languageTag`; `mod-carts` honours it on the port, and `mod-orders` judges the working basket and names the order's lines in it. A request without the header behaves as before.
- aec841a: Response contracts for replies #128's survey did not reach (issue #599, sections 3–5):

  - `@endora-commerce/contracts` publishes `adminCustomerListResponseSchema` / `AdminCustomerListResponse` for `GET /api/v1/admin/customers`. The rows were already described; the `meta: { page, pageSize, total }` envelope was not.
  - `GET /api/v1/cart/upsells` now answers `unitPrice: null` on every row, as `upsellProductSchema` declares. The key used to be absent. The strip resolves no price, and the storefront shows its "no price" label either way. `CartUpsellCandidate` in `@endora-commerce/mod-carts` is now the contract's `UpsellProduct`.
  - `mod-orders` builds order comments as the contract's `OrderComment`, so a key the contract does not declare is a compile error. The customer reply still leaves out `authorAdminUserId` and `systemNote`. The admin customer list route now returns the contract's `AdminCustomerListResponse` type.

- 0822c59: The cart abandonment sweep (`CartAbandonmentWorker.sweep()`, run by `pnpm run cli carts abandonment-sweep`) now also deletes working baskets that were created more than an hour ago (`ORPHANED_WORKING_BASKET_MINUTES`, 60). Their lines and audit rows are deleted with them. A working basket is the basket an admin order, a one-click buy or an external order is placed from. One is left behind only if the process stops between writing it and placing the order, and nothing read it again (issue #602). The sweep matches `status = 'working'` only, so no buyer's basket is touched. It runs even when `carts.abandonment.inactivity_minutes` is `0`. `CartAbandonmentSweepResult` gains `workingBasketsRemoved`, and the command's output line gains `working_baskets_removed=<n>`.
- 49b43de: **Breaking (0.x, so `minor`):** a sales representative's reach is no longer computed on every admin request (issue #955, owner ruling of 2026-11-10). `@endora-commerce/platform/tenancy` removes `isOrgInScope(id, ctx?)` and `ruleVisibleForScope(ids, ctx?)` — use `await orgInScope(id, ctx?)` and `await ruleInScope(ids, ctx?)`, or `const inScope = await orgScopeTest(ctx?)` for a synchronous predicate over rows you already hold — and `assignedOrganizationIdsForRanking(ctx?)` now returns a promise. They were removed rather than retyped because `if (!isOrgInScope(x))` over a promise is always false.

  `AdminTenantScope`'s `excluding` member (`@endora-commerce/contracts`) replaces `excludedOrganizationIds` / `assignedOrganizationIds` with `loadReach(): Promise<{ excludedOrganizationIds, assignedOrganizationIds }>`, beside `excludedOrganizationsQuery`; the platform memoises it once per tenant context, and a failure rejects every helper that awaits it. `OrgConstraint`'s `excluded` arm and `AdminScopeInput` follow. `PreferenceActor`'s `salesperson.reaches(id)` returns `Promise<boolean>`, and `canManagePreference` (`quick_order`) is async. `adminTenantScopePort` (`organizations`) answers without calling `reachOf`. The listed modules move their call sites to the async helpers.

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

## 0.110.0

### Minor Changes

- 0f1717c: Carts are gated by organization permissions, and cart approval is decided by the members' roles (`specs/170-organization-roles/`, OR-3). Breaking for a storefront or an integration that used the removed endpoints or reads the changed refusals:

  - `carts` declares three organization permissions: `carts.create` (member default), `carts.approve` and `carts.order_without_approval` (member default), with EN and PL labels.
  - `carts.create` gates `POST /api/v1/cart/items`, `PATCH`/`DELETE /api/v1/cart/items/:itemId`, `POST`/`DELETE /api/v1/cart/coupon` (a guest is not judged), `POST /api/v1/cart/from-quote-request/:quoteRequestId` and `POST /api/v1/cart/from-shopping-list/:shoppingListId`: a signed-in member whose role lacks it is refused `403 ORGANIZATION_PERMISSION_REQUIRED`. `GET /api/v1/cart` is not gated. The sign-in merge of a guest basket is skipped for such a member (`CartService.mergeAnonymousIntoCustomer` answers `skipped_permission`; the guest basket is kept).
  - Whether a basket must be approved is `!carts.order_without_approval` for its owner — for `primaryCta`, `POST /api/v1/cart/submit-for-approval` and the placement gate alike. `submit-for-approval` by a buyer holding the permission (an administrator included) answers `422 CART_APPROVAL_NOT_REQUIRED`; `CART_APPROVAL_SELF_SUBMIT` is no longer raised and is removed from the module's declared error codes, its bundles and `ERROR_CODES`.
  - `GET /api/v1/organization/carts`, `GET …/:id`, `POST …/:id/approve` and `POST …/:id/reject` need `carts.approve` (was: the `organization_admin` role; refused `403 FORBIDDEN`, now `403 ORGANIZATION_PERMISSION_REQUIRED`). Approving or rejecting one's own pending cart answers the new `422 CART_APPROVAL_SELF_APPROVE`, after the not-pending check. The "cart sent for approval" e-mail goes to every member whose role holds `carts.approve`.
  - A role gaining `carts.order_without_approval`, or a member moving to a role holding it, returns the affected `pending` carts to `not_required` (subscribers to `organization_role.permissions_changed.v1` and `customer_account.organization_role_changed.v1`, audited as `approval_policy_reset`).
  - Removed: `PATCH /api/v1/organization/policies/cart-approval`, `GET`/`PATCH /api/v1/admin/organizations/:id/cart-approval-policy`, the `organization.detail.after` zone contribution (`CartApprovalPolicy` / `CartApprovalPolicyPanel`) and its `policy.*` bundle keys, the `customers:manage` operator-permission declaration that backed the operator route, and `CartApprovalService`'s `getPolicyByAdmin`, `setPolicyByAdmin` and `setPolicyForOrganization`. `CartApprovalPolicyReads` is now `{ permissions }` (was `{ organizations, customerAccounts }`), and `organizationAdminRecipients(accounts, organizationId, submitterId)` is `approverRecipients(accounts, permissions, organizationId, submitterId)`.

- 9cc9aa0: Three cart routes are judged by the organization permissions other modules declare (`specs/170-organization-roles/` T137). Breaking for a storefront or an integration whose member's role lacks the code: the route now answers `403 ORGANIZATION_PERMISSION_REQUIRED`, naming the permission, where it reached the handler before.

  - `POST /api/v1/cart/items/:itemId/save-to-shopping-list` needs `shopping_lists.create`.
  - `POST /api/v1/cart/convert-to-quote-request` needs `quote_requests.create`.
  - `POST /api/v1/cart/from-shopping-list/:shoppingListId` needs `shopping_lists.convert`, judged before `carts.create`.

  All three codes are member defaults, so a migrated _Member_ role is unaffected.

- 9bfb0b8: The legacy two-value organization role is removed (`specs/170-organization-roles/`, WP-12). Breaking for every consumer that still names it. A member holds a role **id**, and what they may do follows from that role's permissions. Old → new:

  - `organizationRoleSchema` and `OrganizationRole` (`'organization_admin' | 'regular_user'`, from `common.ts`) are removed. Use `OrganizationRoleRef` (`{ id, name, kind }`) and `OrganizationRoleKind` (`administrator`, `member`, `custom`) instead.
  - `CustomerAccountRole` is removed, and so are `CustomerAccountRecord.role` and `CustomerAccountCreateInput.role`. Read and write `organizationRoleId` instead; it is required on create.
  - `CustomerAccountReadPort.countByOrganizationRole(organizationId, role, options)` is removed. Use `countAdministrators(organizationId, options)`, which takes the same options. `listByOrganization` still answers the Organization's _Administrator_ holders first, then by creation date.
  - `CustomerRolePort.changeRole(organizationId, customerAccountId, newRole)` is removed. Use `customerAccountRoleCommandPort.changeRole({ organizationId, customerAccountId, roleId })`, the `customer_account.change_role` Command. `customerRolePort` keeps `listMembers` and `removeMember`.
  - `RfqCustomerContext.isOrgAdmin` is removed. Ask `OrganizationPermissionPort.isAdministrator(subject)` instead (research R-30). `carts`, `orders`, `quick_order` and `shopping_lists` no longer pass it.
  - `OrganizationRecord.requiresCartApproval`, `OrganizationCartApprovalWritePort` (the container name `organizationCartApprovalWritePort` is no longer registered), `CartApprovalPolicyWriteResult`, `setCartApprovalPolicySchema` / `SetCartApprovalPolicy` and `cartApprovalPolicyResponseSchema` / `CartApprovalPolicyResponse` are removed, together with the `organization.set_cart_approval_policy` Command. Approval now follows the member's `carts.order_without_approval` permission (OR-3), and the policy endpoints were already removed.
  - On responses, `role` is no longer described on `customerAccountSchema`, `customerLoginResponseSchema`'s `customerAccount` or `impersonationStartResponseSchema`'s `impersonatedCustomerAccount`. `organizationRole` is now **required** on all three, and `permissions` is required on the first two: every producer sends them. `POST /api/v1/admin/organizations/:id/impersonate` (`admin_users`) no longer sends `role` and now sends `organizationRole`, read through `organizationRoleReadPort` (an acknowledged dependency on `organizations`); `POST /api/v1/admin/customers/:id/impersonate` (`customers`) always sends it.
  - The request schemas `inviteMemberRequestSchema` (`{ email, role? }`), `changeMemberRoleRequestSchema` (`{ role }`), `adminDirectMemberRequestSchema` (`role?`) and `adminPatchMemberRoleRequestSchema` (`{ role, expectedUpdatedAt? }`) are removed. Use `inviteMemberToRoleRequestSchema`, `assignMemberRoleRequestSchema`, `adminDirectMemberToRoleRequestSchema` and `adminAssignMemberRoleRequestSchema`, which take `roleId`. They stay strict, so a body that still sends `role` is refused with `400`.
  - The customers CSV export (`import_export`) carries `organization_role_name` (a predefined role's English label, or a custom role's name) and `organization_role_kind` (`administrator`, `member`, `custom`) in place of its `role` column. It reads them through `organizationRoleReadPort`, a new non-binding `degrades-without` edge on `organizations`. The export is export-only, so no import is affected.
  - `carts`' published bundles (`i18n/en.json`, `i18n/pl.json`) drop five unread keys that described the removed policy and the administrator-only approval: `approval.banner.pending`, `approval.banner.rejected`, `approval.banner.policy_on`, `approval.banner.policy_off` and `reject.email.body`.
  - The `CustomerAccount` entity loses `role`. `Organization` loses `requiresCartApproval`, and `OrganizationInvitation` loses `role`, so its `organizationRoleId` is now required. Nothing writes the legacy value any more.
  - New migrations `Migration20261104T094535OrganizationsDropLegacyRoleColumns` (M4) and `Migration20261104T094540CustomerAccountsDropLegacyRoleColumn` (M5):
    - M4 drops `organizations.requires_cart_approval`, `organization_invitations.role` and the invitation default trigger that read it.
    - M5 drops `customer_accounts.role` with its index.
    - M5 also redefines the account default: an account inserted without a role holds _Administrator_ in a personal Organization, else _Member_.
    - Each `down()` re-derives the dropped values from the role reference.

- bf1cc2d: The cart read answers its VAT per rate, the way the order computes it (issue #436).

  - `@endora-commerce/contracts`: new `cartVatSchema` / `CartVat` and `cartVatRowSchema` / `CartVatRow`. `cartFullPayloadSchema` gains `vat` (`CartVat | null`, default `null`): one row per rate (`taxRate`, `net`, `vat`, `gross`), `vatTotal`, `subtotalGross` and `grandTotalGross`. `cartViewLineSchema` gains the optional `taxRate` (a fraction) and `lineGross` (the line's own rounding of its gross, informational). All additive: a reply without them parses as before.
  - `@endora-commerce/mod-carts`: `GET /api/v1/cart` (the full view) answers `vat` and each line's `taxRate` and `lineGross`. The rates are resolved as placement resolves them — the product's tax class against the Organization's VAT status and registered country — and the VAT is the contracts' `vatByRate`: per rate, on the sum of the line nets, rounded half-up once; gross = net + VAT; the discount comes off the gross untaxed. For the same lines the cart's gross grand total equals the order total before delivery and the payment surcharge. The line-mutation replies answer `vat: null`, as does a read whose rate resolution failed; the mini view (`?view=mini`) is unchanged. The module now declares `taxes` as a dependency (it resolves `taxService`).

- 77b8c37: **Breaking:** `CartWritePort.clearForCustomer(ctx)` is removed from the published cart write port (`@endora-commerce/contracts`), and with it the adapter's `clearForCustomer` and `CartService.clearForCustomer` in the `carts` module. It deleted every line of the customer's active basket and marked the basket `completed` without an order, which reads as a finished basket that produced nothing (the defect issue #169 fixed); since #169 no code of the platform calls it.

  A module that called it does one of these instead:

  - **To place an order for a customer**, write the lines into a working basket — `const basket = await cartWritePort.addItems({ customer }, lines, { onLineError: 'throw', workingBasket: true })` — and place from it with `orderPlacementPort.placeOrder(ctx, request, { workingBasketId: basket.cart.id })`. The customer's active basket is not touched.
  - **To replace what is in the customer's basket**, call `cartWritePort.replaceItemsForCustomer(ctx, lines)`; the basket stays active. `replaceItemsForCustomer(ctx, [])` leaves it active and empty.

  A test that reset a buyer's basket with `clearForCustomer` needs a fixture of its own; the platform's tests delete the basket row (`delete from "carts" where "customer_account_id" = ? and "sales_channel_id" = ? and "status" = 'active'`, lines and audit entries cascade).

- 65104b8: **Breaking:** order placement now enforces cart approval (issue #648). In an Organization that requires cart approval (`requiresCartApproval`), a member's basket that is not `approved` — never sent for approval, awaiting the Organization administrator, or rejected — is refused by `POST /api/v1/orders` (and so by the storefront checkout page, which calls it) with `409 ORDER_CART_APPROVAL_REQUIRED`, before anything is reserved or written; the basket is kept as it was. Such baskets were placed until now: only the storefront's call to action stood in the way. An Organization administrator's own basket and every basket of an Organization without the policy are placed as before, and so are orders placed from a working basket (admin order creation, one-click buy, the external order API).

  - `@endora-commerce/contracts`: `ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED`. Its `details` are `{ code, cartId, approvalStatus }`, with `code` one of `cart_approval_not_submitted`, `cart_approval_pending`, `cart_approval_rejected`; `orders` declares the code with English and Polish sentences per token.
  - `@endora-commerce/mod-carts`: `CartPlacementApplyPort` (`@endora-commerce/mod-carts/ports`) gains a required `awaitsApproval({ cart, organizationId })`, answering whether the basket still awaits its Organization's approval. A hand-written implementation of the port must add it; `CartPlacementApplyService` takes the reads it is judged from (`{ organizations, customerAccounts }`) as a new fourth constructor argument.
  - `@endora-commerce/mod-orders`: `OrderService.placeOrder` asks it for the customer's active basket and refuses as above.

  An instance whose members order without sending baskets for approval will see those orders refused once it upgrades: such a member now sends the basket for approval and the administrator approves it, or the Organization switches the policy off (`PATCH /api/v1/organization/policies/cart-approval`).

- 54fc8f1: After an approver rejects a member's basket, the member's next basket starts with the rejected basket's lines (issue #755).

  - **The lines come back once.** When a basket is opened for a member whose most recent basket on the channel was rejected (the rejection still in force, as `previousRejection` reads it), each of its lines (product, variant, packaging unit and quantity) is added as the member would add it now, so it is checked for availability and priced afresh. This happens only where a basket is created, so an existing basket is never touched. It does not run again after the member empties or abandons the restored basket, and it does not carry the coupon over. A member whose role lacks `carts.create` gets nothing restored. Each restored line lands its usual `line_added` audit row, and the restore itself lands `lines_restored_from_rejection` on the new basket, with the source basket, the restored count and the skipped lines in its metadata. The rejected basket is left as it was.
  - **The rejection notice says what was restored.** In `@endora-commerce/contracts`, `cartPreviousRejectionSchema` gains `restoredLineCount` (default `0`) and `skippedLines` (the `droppedLines` line shape, default `[]`), so a reply without them still parses. `CartPreviousRejection` now has both keys, so code that builds one must set them.
  - `CartAuditAction` gains `lines_restored_from_rejection`.

- c34b405: `carts` provides `cartAnonymizationPort` (issue #920). For every cart of an anonymised customer account it sets `Cart.rejectedReason` and the `reason` of the cart's `cart_audit_entries` rows to `null`; the cart's status, `rejectedAt`, `rejectedByActor` and every other column, and the history's actions, actors, states and metadata, are kept. Each cart it changed gets one `cart.anonymized` platform audit entry with a null actor and `stateBefore: { hadRejectedReason }` only. A cart with no reason left is not touched, so a repeat call writes and records nothing; no event is published. A cart the account only approved or rejected for a colleague is not its cart and is left alone. `cart_audit_entries` is append-only except for this one update.
- de01fbb: The cart-approval e-mails are sent (issue #651). `CartApprovalService` called an optional `CartEmailDispatch` that the `carts` composition never supplied, so nobody was told about a submit, an approve or a reject. The composition now supplies one, `createCartApprovalEmailDispatch` (`services/cart-approval-emails.ts`), which sends through `transactional_emails`:

  - `cart_approval_requested` — to every active, unblocked administrator of the buyer's Organization when a member sends a cart for approval;
  - `cart_approved` — to the buyer, naming who approved it;
  - `cart_rejected` — to the buyer, with the reason.

  Each is rendered in the default language of the cart's sales channel (`en-US` when it has none), with default subjects and bodies in `en-US` and `pl-PL` that an operator can edit or switch off on the e-mail templates screen. A message that does not go out is written to the log and never fails the approval step.

  The module now declares `transactional_emails` in `dependencies` and takes `@endora-commerce/email-components` as a peer dependency.

- 0801f69: Six refusals of `carts` have an error code of their own instead of `VALIDATION_FAILED`, and a
  sentence in English and Polish (issue #86). **A client that matches on `VALIDATION_FAILED`, or on
  the token that was the message, for these cases now sees the specific code**; the HTTP status of
  each is unchanged (`422`). Until now the message was a machine token, which the error envelope
  never replaces for `VALIDATION_FAILED`, so the buyer and the operator read the token in every
  language.

  | Route                                                       | Was (`422 VALIDATION_FAILED`, message) | Is (`422`)                        | `details`                  |
  | ----------------------------------------------------------- | -------------------------------------- | --------------------------------- | -------------------------- |
  | `POST /api/v1/cart/submit-for-approval`                     | `approval_not_required`                | `CART_APPROVAL_NOT_REQUIRED`      | —                          |
  | `POST /api/v1/cart/submit-for-approval`                     | `approval_already_initiated`           | `CART_APPROVAL_ALREADY_SUBMITTED` | `cartId`, `approvalStatus` |
  | `POST /api/v1/cart/submit-for-approval`                     | `org_admin_self_submit`                | `CART_APPROVAL_SELF_SUBMIT`       | —                          |
  | `POST /api/v1/organization/carts/:id/approve` and `/reject` | `approval_not_pending`                 | `CART_APPROVAL_NOT_PENDING`       | `cartId`, `approvalStatus` |
  | `POST /api/v1/admin/carts/:id/reject`                       | `already_terminal`                     | `CART_ALREADY_TERMINAL`           | `cartId`, `status`         |
  | `POST /api/v1/cart/from-quote-request/:quoteRequestId`      | `quote_request_empty`                  | `RFQ_EMPTY`                       | `quoteRequestId`           |

  `RFQ_EMPTY` is the existing code of `quote_requests`, answered with its sentence; the other five are
  new members of `ERROR_CODES` in `@endora-commerce/contracts`, declared by the `carts` manifest. No
  setting, permission or migration changes.

- d1c0d13: Two additive reads for the storefront's cart-approval screens (issue #650).

  - **The buyer learns their basket was rejected.** A rejection closes the basket (`status = 'rejected'`), so the buyer's next `GET /api/v1/cart` was a new basket whose `approvalStatus` could never say `rejected_by_org_admin`, and the reason was shown nowhere. Every full cart answer (`GET /api/v1/cart` and the line, coupon and quantity answers) now carries `previousRejection: { cartId, rejectedAt, reason } | null`: the buyer's most recent rejected basket on the request's sales channel, while the current basket has not been sent for approval and no basket of theirs on that channel has been ordered or converted to a quote request since. It is `null` otherwise, and for an anonymous basket. In `@endora-commerce/contracts`, `cartFullPayloadSchema` gains the field as `cartPreviousRejectionSchema.nullable().default(null)`, so a reply without it still parses; `CartFullPayload` now has the key, so code that builds one must set it.
  - **The administrator sees what they approve.** `GET /api/v1/organization/carts/:id` now answers `items`: each line's `id`, `productId`, `variantId`, `displayName` (in the response language, the packaging unit appended), `productSku`, `quantity`, and `unitPrice` and `lineTotal` as stored. The new `orgCartDetailViewSchema` / `orgCartDetailViewResponseSchema` describe that route as it answers; the older `orgCartDetailPayloadSchema` never matched it and is left unchanged.

  `CartsOrganizationRoutesDeps` (the options of `registerCartsOrganizationRoutes`) gains a required `catalogProducts` member; the module's own composition provides it.

- bf1f8a3: **Behaviour break:** a cart awaiting approval that its member changes is no longer approvable as it
  is; the buyer must submit it again (issue #649, owner ruling 2026-11-03).

  A content change on a `pending` cart — `POST /api/v1/cart/items`, `PATCH` or `DELETE
/api/v1/cart/items/:itemId`, `POST` or `DELETE /api/v1/cart/coupon` — now returns it to
  `approval_status: 'not_required'`, the state it was submitted from, clears
  `submitted_for_approval_at`, and records an `approval_resubmission_required` audit entry
  (`pending` → `not_required`). Until now the cart stayed `pending`, so an Organization administrator
  could approve contents other than those the buyer submitted. After the change the cart is gone
  from `GET /api/v1/organization/carts?approvalStatus=pending`, `POST
/api/v1/organization/carts/:id/approve` and `…/reject` answer `422 CART_APPROVAL_NOT_PENDING`,
  and the cart answers give `primaryCta: 'submit_for_approval'` again. A client that relied on an
  edited cart staying `pending` must offer the submit again.

  The re-arm of an `approved` cart (back to `pending`) is unchanged, except that a quantity set to
  the value it already had is no longer a change and re-arms nothing. Both transitions are now
  written in the same transaction as the change they react to; they used to be a second write after
  it.

  `CartApprovalService.maybeReArm(cart, actor)` is replaced by the synchronous
  `reArmWithin(em, cart, actor)`, which stages the transition and its audit row on the caller's
  entity manager and flushes nothing — call it before the flush that writes the change.

### Patch Changes

- 0ab9c96: A signed-in member's cart answers (`GET /api/v1/cart`, every cart write's reply and `POST /api/v1/cart/submit-for-approval`) judge the cart-approval rule with the role the request's actor already carries, so the permission port no longer reads the member's account on each of them (`specs/170-organization-roles/` FR-080, SC-004). `CartsDeps.resolveCartActor`'s and `CartsOrganizationRoutesDeps.resolveCartActor`'s `customer`, `CartsDeps.cartApprovalPolicy`'s buyer and `ApproveActor` gain an optional `organizationRoleId`; a composition that does not pass it is served as before. No response changes.
- 8b5f126: `CartPlacementApplyPort.awaitsApproval` takes an optional `organizationRoleId`, the basket owner's organization role when the caller knows it (`specs/170-organization-roles/` FR-080). With it the cart-approval rule is judged from the role cache and the owner's account is not read; a caller that does not pass it is served as before.
- 3f020ba: Product names, descriptions, alt texts, attachment and packaging-unit names are read at the document's sales channel and language — Channel × language → Channel → Global — through `catalogProductAvailabilityPort.effectiveTexts`, or as the Global string where there is no channel (feature 174). Basket, quote and order snapshots take the effective name when the line is created; a deliberately empty packaging-unit name at the scope keeps the Global name. The back-in-stock e-mail shows the Global name.
- 45c9893: The organization role form, on the storefront and in the admin Roles tab, heads the Addresses, Carts, Orders, Quote Requests and Returns permission groups in the reader's language. The five modules now ship `module.name` in English and Polish ("Adresy", "Koszyki", "Zamówienia", "Zapytania ofertowe", "Zwroty"); before this, Polish pages showed the English manifest name.
- 5e4dd48: The Organization cart surfaces name a cart's owner and the order a completed cart produced; the auto-created default shopping list gets a published marker (issue #751).

  - `orgCartSummarySchema` — and with it `orgCartDetailViewSchema` and `orgCartsListResponseSchema` — gains two required fields: `ownerEmail: string | null`, the owner's e-mail (`null` when the account can no longer be read), and `orderId: string | null`, the order a completed cart produced (`null` for any other cart). A consumer that builds these shapes by hand must now supply both.
  - `ownerDisplayName` on `GET /api/v1/organization/carts` and `GET /api/v1/organization/carts/:id` is now the owner's first and last name; it falls back to the e-mail for an owner with no name, then to the account id. It was the e-mail alone — read `ownerEmail` where the e-mail is what you need.
  - New `SHOPPING_LIST_AUTO_DEFAULT_NAME` (`'Default'`, the name `shopping_lists` stores on the default list it creates) and `isAutoDefaultShoppingList({ name, isDefault })`: whether a list is that default and still carries that name, so a storefront can name it in the shop language. `shopping_lists` creates the list with the constant; what it stores is unchanged.

- 75b053f: A customer record read by an id that is not a UUID answers `404` with the route's own not-found code, exactly as a well-formed id that names nothing does, instead of `500` (issue #753). This covers `GET /api/v1/orders/:id` (`ORDER_NOT_FOUND`), `GET /api/v1/returns/:id`, `GET /api/v1/quote-requests/:id`, `GET /api/v1/shopping-lists/:id` and `GET /api/v1/organization/carts/:id` (`NOT_FOUND`), and every other route that reads its record through the same lookup.
- d69e765: A path parameter that is not a UUID is answered exactly as a well-formed id that names nothing, on every customer- and admin-facing id route, mutations included, instead of `500` (issue #781). The shape is checked with `isUuidShape` from `@endora-commerce/contracts` before the database is asked, so a malformed id gets the route's own answer for an unknown record: its own not-found code (`404`), or the empty list or `204` the route gives an unknown id. Examples: `POST /api/v1/orders/:id/cancel` answers `404 ORDER_NOT_FOUND`; the returns comment, delivery-method and cancel routes and `POST /api/v1/organization/carts/:id/approve` and `/reject` answer `404 NOT_FOUND`.

  Routes whose params schema demanded a UUID answered a malformed id `400 VALIDATION_FAILED`; they now answer `404` like an unknown id (owner ruling of 2026-11-05): `/api/v1/organizations/mine/roles/:id`, `/api/v1/admin/organizations/:id/roles[/:roleId]` and `…/permission-catalogue`, `/api/v1/organizations/mine/members/:id[/role]`, every `/api/v1/admin/product-feeds/:id…`, `/api/v1/admin/feed-templates/:id` and `/api/v1/admin/feed-taxonomies/revisions/:taxonomyId…` route, `/api/v1/admin/document-templates/:id…`, `/api/v1/admin/quote-requests/:id/document-templates`, `…/document-template` and `…/pdf`, the blog `url-redirects/:redirectId` and `addresses/:id` deletes, `PATCH /api/v1/admin/cms/hooks/:id/attachments/:blockId`, and `GET`, `PATCH` and `DELETE /api/v1/admin/import-export/profiles/:id` (`404 IMPORT_PROFILE_NOT_FOUND`). A client that told a malformed id from an unknown one by the `400` can no longer do so.

  Every private copy of the UUID pattern is replaced by `isUuidShape`, `UUID_SHAPE_PATTERN` or, where a filter has always asked for RFC 9562 version and variant bits (the CRM board filters), `uuidSchema`; what each check accepts is unchanged, except that the invoice-ledger delivery retry now accepts any uuid-shaped id and answers an unknown one `404` from the lookup.

- d24be0e: The module documentation pages have readable titles instead of the module id (for example _Carts_ instead of `carts`), in the docs sidebar, the module map and the browser tab, in English and Polish. Page headings and screen names in the page text are sentence case, as in the Admin UI (#795). File names and URLs are unchanged.
- 14fe4fb: A product's gross price uses that product's own VAT rate for the buyer, not a flat 23 % (issue #852).

  - `@endora-commerce/contracts`: `productSummarySchema` (and so `productDetailSchema`) gains the optional `vatRate` — the buyer's VAT rate for the product as a fraction, `null` where it could not be resolved. Additive: a reply without it parses as before. New `createProductTaxRateResolver` / `ProductTaxRateResolver`: the rate rule the cart applied since issue #436 — the product's tax class against the Organization's VAT status and registered country through `OrganizationTaxProfilePort` and `TaxServicePort`, `0` for a VAT-exempt or reverse-charge Organization, a buyer with no Organization a VAT payer in PL — moved here so the cart and the catalogue resolve one rule.
  - `@endora-commerce/mod-catalog`: `GET /api/v1/catalog/products` and `GET /api/v1/catalog/products/:idOrSlug` answer `vatRate` on every product. It depends only on the viewer's Organization, so it follows the price's cache rule: a reply for a caller naming an Organization is `private, no-store`, and the shareable anonymous reply carries the guest's rate. A failed resolution answers `vatRate: null` rather than refusing the listing. The module now declares `taxes` as a dependency (it resolves `taxService`) and acknowledges `organizations`' `organizationTaxProfilePort`.
  - `@endora-commerce/mod-carts`: the cart's rates come from the contracts' `createProductTaxRateResolver`; the module's own `cart-tax-rates.ts` is gone. No change to what the cart answers.
  - `@endora-commerce/mod-price-lists`: the display-mode documentation says how a gross price is derived.

- ca120cc: Every settings group a module declares now has a translated heading on the Settings screen (#884). Each module's bundle gains `settingGroups.<group code>.name` in English and Polish, so a Polish operator no longer reads group headings such as _Orders_, _Carts_ or _Security / MFA_ in English. `@endora-commerce/mod-admin-notifications` and `@endora-commerce/mod-shipments` ship translation bundles for the first time: their manifests declare `i18n: { bundlesDir: 'i18n' }` and their tarballs carry `i18n/`.
- 87bed2b: Cart approval works end to end (issue #619). For an Organization that requires cart approval:

  - `POST /api/v1/cart/submit-for-approval` now stores the cart as `pending`, with its audit entry, in one write. It used to answer `200 { approvalStatus: 'pending' }` and store nothing, so a second submit was accepted again; it is now refused with `422 CART_APPROVAL_ALREADY_SUBMITTED`.
  - An Organization administrator now reaches the carts of every member of their own Organization on `GET /api/v1/organization/carts`, `GET /api/v1/organization/carts/:id`, `POST …/:id/approve` and `POST …/:id/reject`. These read only the administrator's own carts before, so a member's cart answered `404 NOT_FOUND` and the list showed none. A cart of another Organization still answers `404`, and a member who is not an administrator is still refused with `403 FORBIDDEN`.
  - Switching the policy off through `PATCH /api/v1/organization/policies/cart-approval` now returns every member's pending or approved cart to `not_required`; it reset only the administrator's own before.
  - Changing an approved cart now stores it as `pending` again, as the re-arm rule says; the change was not stored before.
  - The cart answers (`GET /api/v1/cart` and the line, coupon and quantity answers) now give `primaryCta: 'submit_for_approval'` for a basket a member must send for approval. It was always `checkout`, so the storefront offered checkout instead of the submit.

  `CartsDeps` (the options of `registerCartRoutes`) gains a required `cartApprovalPolicy` member; the module's own composition provides it.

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

## 0.109.0

### Minor Changes

- bdd04a7: The acquisition seams ask `catalogProductAvailabilityPort` (product data scopes per sales channel and language) instead of testing membership, audience or status themselves.

  - **Behaviour change for API clients — basket:** adding a product to the basket (single add and the batch add behind quick order, shopping-list and quote conversions) is refused with `404 PRODUCT_NOT_FOUND` — the answer an absent product gets — when the product is not effectively available at the basket's channel and the request's language (switched off there, outside its publication window, or outside the channel's audience rule). The add path used to test no status at all, so a `draft` member product could be put in a basket. A line whose product goes off after it was added stays in the basket and reads `unavailable` (`unavailableReason: 'not_purchasable'`); submitting the basket for approval and placing the order refuse it with `404 PRODUCT_NOT_FOUND` and its `cartItemIds`, and the checkout preview lists it as `product_unavailable`. The cart's up-sell strip shows only available products.
  - **Orders:** the admin order preview reports a member product that is not available in the chosen channel (at its default language) as `PRODUCT_NOT_IN_SALES_CHANNEL`. Reorder and quote conversion are unchanged (their lines are refused at placement as above).
  - **Quote requests:** a buyer's request (create, draft edit, resubmit) naming a product not available at the request's channel and language is refused with `404 PRODUCT_NOT_FOUND`. `POST /api/v1/admin/quote-requests` still accepts such a line and answers `warnings: [{ productId, code: 'PRODUCT_UNAVAILABLE_IN_SCOPE' }]` beside `data` (only when there is one).
  - **Comparisons and shopping lists:** a product not available at the request's channel and language cannot be added or saved (`404 PRODUCT_NOT_FOUND`); a comparison column reads `available` from the same answer; a saved line whose product went off is skipped on conversion as `product_not_found`.
  - **Quick order:** a pasted SKU of a product not available in the request's channel is rejected as `product_not_found`; the operator's import arm is unchanged.
  - **Effective names (FR-017):** basket line names and batch below-minimum outcomes, quote-request line snapshots (buyer: request language; operator: channel default) and comparison names and compared values follow the channel's overrides at the request language.

- 3f046c8: A basket line ordered by a packaging unit, added by a caller that names the channel itself (`CartWritePort.addItem` / `addItems` with `salesChannelId`, an operator surface), snapshots the unit's name at that channel's default language — its translation there, else the global name — like the product name beside it. It used to take the global name. `CartService` takes the kernel's `salesChannelResolutionPort` as a new optional last constructor argument, read only when a unit is named.
- 22604fa: Attachments per sales channel and language, packaging-unit names per language (product data scopes, FR-078, FR-079).

  - **Attachments:** create and update (`POST` / `PATCH /api/v1/admin/catalog/products/:productId/attachments…`) accept `nameTranslations` and `descriptionTranslations` (language → text; `''` removes a language) and `hiddenInChannels` (replaces the set). A newly hidden channel the product is not a member of is refused with `422 SCOPE_INVALID`; clearing is always allowed. The admin DTO carries all three. The product page leaves out an attachment hidden in the request's channel and serves its name and description in the request's language, else the global ones.
  - **Packaging units:** create and update accept `nameTranslations` (the admin schemas stay strict). The admin DTO and `CatalogPackagingUnitRecord` carry it. The product page's `packagingUnits[].name` is the name in the request's language, else the global name.
  - **Basket snapshot:** a basket line ordered by a packaging unit stores the unit's name in the basket's language (`effectivePackagingUnitName`) and keeps it after a rename; the order line copies it. A buyer's quote-request line (create and draft edit) appends the unit's name in the request's language on its channel, else the global name, and keeps it; a line naming its unit by name and base quantity is still matched on the global name.
  - **Auditing:** these writes run the existing Commands `product_attachment.create` / `.update` and `packaging_unit.create` / `.update`, one audit entry per request. The route-level `attachment.create`, `attachment.update` and `product_packaging_unit` rows are no longer written beside them. The projections carry `productId`, the translations and `hiddenInChannels`; re-sending `before` without `productId` restores the row. They emit `product.updated.v1` with `changedFields: ['attachments']` / `['packagingUnits']`; a request that changes nothing writes and emits nothing. EN/PL audit labels added.
  - **Scope overview:** lists `attachments:hidden` per channel and `attachments:name`, `attachments:description`, `packagingUnits:name` per language.
  - **Contracts:** `ATTACHMENT_DESCRIPTION_TRANSLATION_MAX`.
  - **Migration** `catalog` `attachment_packaging_translations`: columns `product_attachments.name_translations`, `.description_translations`, `product_packaging_units.name_translations`, table `product_attachment_channel_hidden`. No backfill.

- eba4fd8: A quote's validity date now binds order placement, not only the conversion into a basket (issue #167). A basket line filled by `convert-to-order` names its quote (`CartItemRecord.quoteRequestId`, column `cart_items.quote_request_id`, backfilled from the basket's `source_quote_request_id`), and placement refuses every line still priced at its agreement with `410 QUOTE_VALIDITY_ENDED` once that quote's `expiresAt` has passed (`details.code: 'lapsed'`), once it no longer applies — re-opened, cancelled, expired or gone (`'withdrawn'`) — or while `quote_requests` is off and nothing can confirm the prices (`'unavailable'`, fail-closed; this used to place the basket at the agreed prices). The order-total preview answers the same verdict as `quoteCommitmentRefusal` (`quoteCommitmentRefusalSchema` in `@endora-commerce/contracts`), `null` when nothing is refused. `QUOTE_VALIDITY_ENDED` declares the three reasons as refusal tokens, with sentences in English and Polish.
- b7baf8a: Admin order creation, one-click buy and the external order intake no longer empty and close the
  customer's active basket (issue #169). They place the order from a separate **working basket**
  written from the request's lines, through the same `placeOrder`; the customer's basket — one
  filled from an accepted quote request included — is left exactly as it was, whether the order is
  placed or refused.

  - **`@endora-commerce/contracts`** — `CartWritePort.addItems`' option `replaceExisting` is
    replaced by `workingBasket`. Old: `addItems(actor, lines, { onLineError: 'throw', replaceExisting: true })`
    emptied the active basket and wrote the lines into it. New:
    `addItems(actor, lines, { onLineError: 'throw', workingBasket: true })` writes them into a new
    cart in status `working` and returns it; the active basket is not touched. Pass the returned
    `cart.id` as `OrderPlacementPort.placeOrder`'s new option `workingBasketId` to place from it.
    `cartStatusSchema` gains `'working'`.
  - **`@endora-commerce/mod-carts`** — migration `cart_status_working` widens `carts_status_check`
    to `working`. `CartPlacementApplyPort` gains `readWorkingForPlacement(em, ctx & { cartId })` and
    `discardWorkingBasket({ cartId, customerAccountId })`; an implementation of the port has to
    provide both. A working basket ends `completed` with `completed_order_id` set, or is deleted
    when the placement is refused; it is never listed (admin carts list, organization carts list,
    the customer's carts panel) and never swept.
  - **`@endora-commerce/mod-orders`** — `OrderService.placeOrder` accepts `workingBasketId`; admin
    order creation and the external intake place from a working basket.
  - **`@endora-commerce/mod-quick-order`** — one-click buy places from a working basket.

### Patch Changes

- 07f3764: Minimum order quantity and "returnable" per sales channel (product data scopes, FR-100).

  - **Behaviour change:** a product's channel override of its minimum order quantity or its returnable flag (`product_channel_scopes`, written through `PATCH /api/v1/admin/catalog/products/:id/scopes`) now applies in that channel. Adding to the basket (single, batch and quick-order build), the basket view, submitting a basket for approval, the checkout preview, placement, the admin order preview, quote requests (create, draft edit, resubmit, the operator's per-line warning) and the buyer's quick-order import judge the minimum of the basket's, order's or request's channel; a channel minimum of 1 means no minimum there. Placement stamps `order_items.returnable_at_purchase` from the order channel's flag, so returns follow it. Without an override nothing changes.
  - **Storefront read model:** `minOrderQuantity` on the product detail and listing summaries is the request channel's value.
  - **Contracts:** new `withChannelOrderRules(records, rules)` puts the rules of `catalogProductAvailabilityPort.effectiveOrderRules` into a set of product records for one seam; `CatalogProductRecord.minOrderQuantity` / `returnable` keep meaning the global values.

- 473ef09: Storefront links on the basket, the search results, comparisons and the quick-order type-ahead use the product's effective URL key at the request's sales channel and language (product data scopes), as the product page and the catalogue listing already did.

  - **Behaviour change for API clients:** `productSlug` of a basket line and of an up-sell candidate, `slug` of a Meilisearch result card, of a comparison column and of a quick-order search hit is the channel × language key, else the language key, else the global key. A product with its own key in a language used to be linked by its global key, which answers 404 in that language when `seo` is off. A basket line whose product is unavailable still has `productSlug: null`.
  - **Also:** a Meilisearch result card and a comparison column report the request channel's `minOrderQuantity`.
  - `search` and `comparisons` resolve `catalogProductUrlKeyReadPort`; `catalog` is already a dependency of both.

- 9a38360: **BREAKING — `cartViewLineSchema.productSlug` is `string | null | undefined`.** Recorded at `minor`, which in a `0.x` series already takes every caret dependent out of range. A basket line whose product is unavailable carries `productSlug: null`, so a reader that typed it as `string | undefined` must handle `null` (render the line without a product link); `productSku` is new beside it.

  Product data scopes reach the basket view and the two external API seams that did not follow them yet.

  - **Basket view:** a line whose product is no longer available at the basket's sales channel and language keeps its `productName` and `productSku`, reads `unavailable: true` (`unavailableReason: 'not_purchasable'`), and has `productSlug: null`, so the storefront shows it without a link to a product page that answers `404` there. Placing the order still refuses it. `cartViewLineSchema` types `productSlug` as nullable and gains `productSku`.
  - **External order intake** (`POST /api/v1/external/orders`): after the existing per-line checks, every line's product must be available at the key's sales channel (its default language) to the calling key's Organization — not switched off there, inside its publication window, admitted by the channel's audience rule. A product that is not answers what a product hidden from the bound Organization already answered: `404 PRODUCT_NOT_FOUND`, no name, nothing placed. An unknown or unpublished SKU keeps its per-line `422 VALIDATION_FAILED` (`SKU_NOT_IN_ASSORTMENT`), which takes precedence. The availability rule decides the status, so the SKU read no longer drops a product that is off globally: one that is on in the key's channel is orderable, one that is off there answers the `404`. `OrderApiIntakeService` takes `catalogAvailability`, and `place` takes the caller's `audience`.
  - **External bulk prices** (`POST /api/v1/external/catalog/prices`): a product not available to the calling key's Organization at the key's channel gets no price and reads `sku_not_in_assortment` — before, a product restricted away from that Organization was priced. `resolveBulkPrices` takes the caller's `audience`; the external catalogue namespace is mounted only with `catalog`'s own availability port.

- df0a90e: A buyer's quote line is judged at the request's scope language, as a basket line is. `CreateForCustomerOptions` gains `languageTag` — the request's first `Accept-Language` tag, resolved against the channel's own languages — and `RfqService.createForCustomer`, `patchDraft` and `resubmit` ask `catalogProductAvailabilityPort` and snapshot line and unit names at it; absent, at the channel's default language. `language` is now a message language only: it used to decide the scope too, so a buyer asking in a language the message bundles do not carry (`de-DE` answered in Polish) was quoted a product switched off in that language. The customer quote routes, the basket's conversion to a quote request (`CartConversionService.convertToQuoteRequest`'s options gain `languageTag`) and the buyer's quick-order build to a quote request (`QuickOrderBuildOptions.languageTag`) pass the tag.
- f148418: The storefront probes that take a bare product id follow product data scopes per sales channel and language.

  - **Behaviour change for API clients — price and stock probes:** `GET /api/v1/storefront/products/:id/resolved-price`, `GET /api/v1/storefront/pricing/display-mode/:productId`, `GET /api/v1/storefront/inventory/stock/:id` and both notify-when-available routes (`POST /api/v1/storefront/inventory/notify-when-available`, `POST /api/v1/catalog/products/:id/notify-when-available`) answer only about a product available at the request's channel and language to the caller now. A product that is switched off there, outside its publication window, sold on another channel or outside the channel's audience rule gets each route's existing `404`, the same body an id nobody sells gets; a notify-when-available request for such a product can no longer reach `409 PRODUCT_UNMANAGED_STOCK` or `422 PRODUCT_IN_STOCK`.
  - **Composition:** `price_lists`' plugin options and `inventory`'s plugin options take `catalogAvailability` (`catalogProductAvailabilityPort`), required; `AvailabilityNotificationService` takes it in place of the sales-channel membership port, and `SubscribeInput` gains `languageTag`.
  - **Caching:** `markPersonalisedPricing` now marks every response for an authenticated caller `private, no-store`, not only one naming an organisation; `GET /api/v1/catalog/filters` and `GET /api/v1/catalog/categories` call it, since their counts and tree follow the caller's audience. Anonymous responses stay unstamped.
  - **Product page:** an archived product answers `410` only where it would be available with the archive taken away; otherwise (switched off in that channel or language, outside its window) it answers the absent product's `404`.
  - **Buyer seams name their channel:** `CreateForCustomerOptions.salesChannelId` (and the draft-edit and resubmit options) carry the channel the buyer's route resolved; quick order's pasted-SKU lookup takes it too; the basket asks availability at its own channel. The audience-only answer remains only for callers outside a request.
  - **Helpers:** `@endora-commerce/contracts` exports `toScopeChannel`, `scopeLanguageOf` and `firstLanguageTag`. `BundleService.validateConfiguration` requires its availability filter.

- fdd026b: Every admin screen of these four modules can now be found from the command palette (⌘K / CTRL+K), with English and Polish labels and search keywords.

  - `@endora-commerce/mod-taxes` declares the `open-taxes` action for the tax-rule table (`taxes:read`).
  - `@endora-commerce/mod-blog` declares `open-blog-posts`, `open-blog-categories` and `open-blog-tags` (`blog.read`) beside the existing `new-post`.
  - `@endora-commerce/mod-carts` declares the `open-carts` action and a sidebar entry under _Sales_ for the platform-wide cart list (`carts:read`). The list was previously reachable only by typing its address.
  - `@endora-commerce/mod-mfa` declares the `open-security` action and a sidebar entry under _System_ for the signed-in admin's own two-factor authentication screen. Neither carries a permission code, like the screen itself: every admin manages their own second factor.

- c99b4cd: The command-palette actions of the commerce modules (`carts`, `catalog`, `comparisons`, `credit_limits`, `customer_accounts`, `customers`, `custom_fields`, `delivery_methods`, `dictionaries`, `document_templates`, `import_export`, `inventory`, `invoice_ledger`, `invoices`, `payment_methods`, `price_lists`, `product_feeds`, `promotions`, `quote_requests`, `sales_channels`, `taxes`) keep only English `keywords` in their manifests. Their Polish search words moved to each module's `i18n/pl.json` under the action's new `keywordsKey`, with an English entry in `i18n/en.json` (issue #573, following #560), and the ones that had been written without diacritics now carry them (`utwórz cennik`, `wyjaśnienie ceny`, `kolejność cen`). A Polish operator finds the same screens by the same words; an English-language admin is no longer offered the Polish ones.
- 3174251: The cart-view serialisers are typed by the published contract (issue #128).

  The functions behind `GET /api/v1/cart`, `GET /api/v1/cart?view=mini` and the line-mutation replies returned inferred object literals, so the compiler held them to nothing. They now return `CartFullPayload` and `CartMiniPayload` from `@endora-commerce/contracts`, empty basket included: a required field that stops being emitted, or a value of the wrong type, is a compile error. No reply changed.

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
- Updated dependencies [0a816a0]
- Updated dependencies [f261ed3]
- Updated dependencies [302e5ce]
- Updated dependencies [d68fb89]
- Updated dependencies [c73366c]
- Updated dependencies [b0a1e48]
- Updated dependencies [b25d8be]
- Updated dependencies [5038a3a]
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

## 0.108.0

### Minor Changes

- 0bd5a2b: The cart enforces minimum order quantities and adds lines in batches.

  - **Behaviour change for API clients — add and edit are refused below a minimum.** `POST /api/v1/cart/items` and `PATCH /api/v1/cart/items/:itemId` judge the cart as the change would leave it (the product's total over every line and variant) and refuse with `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY`, message in the buyer's language, nothing written. An edit to `0` and `DELETE` still remove the line. Editing a line whose product no longer exists answers `404 PRODUCT_NOT_FOUND`.
  - **Cart view.** `GET /api/v1/cart` gives each line `minOrderQuantity` and `belowMinimum` (`{ kind, minimum, packagingUnitName? }` or `null`). A line whose product record was hard-deleted is reported `unavailable: true` (`unavailableReason: 'not_purchasable'`). **If the catalogue cannot be read the view now answers `5xx`** instead of a cart without these flags. `?view=mini` is unchanged.
  - **Behaviour change for API clients — submit for approval is refused below a minimum.** `POST /api/v1/cart/submit-for-approval` now judges the basket as placement judges it and refuses a basket with a line below a minimum with `422 PRODUCT_BELOW_MINIMUM_QUANTITY` or `422 PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` (every offending line in `details.lines` with its `cartItemId`, message in the request's language), or a line whose product no longer exists with `404 PRODUCT_NOT_FOUND` (`details.cartItemIds`); the cart stays `not_required`. A basket that cannot be ordered can no longer be sent for approval. **A quote-seeded line is exempt at submit only once its quote is confirmed still valid** — the submitter's organization's, `Approved`, not expired, not yet ordered, an agreed line still on the basket — through `mod-orders`' new `orderQuoteSourcePort`, the checkout preview's check; while `quote_requests` is off nothing is exempt. A basket whose quote has lapsed is therefore refused at submit although the cart view, which trusts the quote mark, does not flag it. `CartApprovalService` takes the catalogue read port and the `OrderQuoteSourcePort` as new constructor arguments, before the optional e-mail dispatch.
  - **Quote-seeded exemption, by state.** A line seeded from an accepted quote request is exempt from the minimums while its quantity equals the quote's — the quantity its agreed price holds at (`cart_items.agreed_quantity`; no new column); changing it makes it an ordinary line until it is set back. The cart takes the mark at face value; checkout and placement in `mod-orders` confirm the quote is still valid.
  - **Batch add: `CartWritePort.addItems`** (and `CartService.addItems`), up to 200 lines per call. Every line is resolved first with the single add's checks, then the resolved lines are judged together with the cart and only those that pass are added; the rest come back as `below_minimum` or `failed` outcomes. With `onLineError: 'throw'`, **a batch with an unknown or hidden product now fails before any line is added**.
  - **Batch add modes.** `addItems` takes `onBelowMinimum: 'throw'` — any line below a minimum refuses the whole batch with `422 PRODUCT_BELOW_MINIMUM_QUANTITY` / `PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY` (`details.lines[]` by `index`) before anything is written — and `replaceExisting` (customers only, and only with `onLineError: 'throw'`), which judges the batch alone and clears the customer's active cart only after it has passed — with `onLineError: 'throw'`, after the write step's own pricing refusals (`CART_PRODUCT_UNPRICED`, `CART_PRODUCT_QUOTE_ONLY`) have been judged too — so a refused request leaves the basket exactly as it was.
  - **Behaviour change for API clients — product names follow the response language.** Minimum refusals and the cart view's line names use the language the response is answered in (`request.responseLanguage()`: the q-sorted `Accept-Language`, else the channel's default language), so `Accept-Language: en;q=0.2,pl;q=0.9` now names products in Polish, like the sentence around them. A `GET /api/v1/cart` without `Accept-Language` now names lines in the channel's default language, not English.
  - **Quote request → cart** now adds the quote's lines as one batch. A line below a product's minimum is dropped with reason `below_minimum` and its `minimum` (it was reported as `no_price_in_customer_list`); a product the buyer may no longer see is dropped as `not_purchasable`.
  - **Cart → quote request** sends each line's `packagingUnitId`; a line whose unit has since been deleted is sent as plain pieces.

- 897a759: Baskets can hold one product on several lines when an order is created for a customer.

  - **`addItems` `keepRepeatedLines`** (with `replaceExisting` only): every line of the batch is written as a line of its own — a repeated product, variant and packaging unit is not merged into the first — priced at its own quantity, and created in batch order a millisecond apart. Minimums are still judged on a product's total across the batch. The admin order creation uses it to place one product on lines of several groups (feature 159).
  - **Deterministic basket order.** `replaceItemsForCustomer` creates its lines a millisecond apart in seed order, and the placement read of the basket (`readActiveForPlacement`) now orders the lines by creation time like every other basket read — it carried no order before, so an order placed from a seeded basket could list its lines in any order.

- 14bcf1d: Every consumer prices on price books (feature 160, D-287 P1), through the one batched resolution chain.

  - **carts** — `cart_items.price_source` (migration `…_carts_cart_items_price_source`) records which tier priced a line (`agreed | base | catalogue | buyer | sale`). `CartLinePricing.orderablePrices` drops the product's own price step, passes the variant, and stores the source.
  - **orders** — `order_items.price_source` (migration `…_orders_order_items_price_source`) is copied from the cart line at placement. The admin order preview and the external order intake price through `resolveLinePrices` instead of one `resolveLinePrice` per line; a line no price book prices is refused, with no `defaultPrice` fallback.
  - **organizations** — the effective price lists of an organization are its effective **price books**: `PriceListReadPort.listForOrganization({ organizationChain, customerGroupId })` answers the books whose audience holds the organization, an ancestor or its group, each with `reason` and `depth`. Old: `listActive()` plus `evaluateApplicationRule` per list. New: one `listForOrganization` call.
  - **product_feeds** — a feed pinned to a price book publishes that book's rows over the channel's catalogue price (`namedListPrices` takes the feed's `salesChannelId`); a product the book does not price is absent.
  - **search** — hits and suggestions price through the batched listing resolution; suggestions pass the request currency.
  - **quote_requests** — reference prices are resolved in the request's currency; the RFQ create prefill and the reference probe call `POST /api/v1/admin/price-books/resolve` instead of `GET /api/v1/admin/products/:id/resolved-price`.

- 61a1188: A reorder reports the lines that no longer have a price (issue #166).

  - **Behaviour change — reorder.** `POST /api/v1/orders/:id/reorder` and the admin reorder seed every line at the price the buyer may order it at now, and leave out a line nothing prices for this buyer (or that is sold on request only), reporting it in `unavailableItems` with `reason: 'no_price'` beside the discontinued products. Such a line used to be seeded at the old order's price without being reported, and placement then refused the basket.
  - **`CartSeedOptions.dropUnorderable`** (contracts): `CartWritePort.replaceItemsForCustomer` leaves out the seed lines that have no orderable price and names them in the answer's new optional `unorderable` (`CartSeedUnorderableLine[]`: `productId`, `variantId`, `reason: 'unpriced' | 'quote_only'`). Ignored for an agreed seed. Absent, behaviour is unchanged.
  - **`CartService.repriceLinesForCustomer`** (carts) now answers the lines it could not price, by cart item id, with the reason; it still prices them all in one batched call.

- 9fbb437: Cart pricing is batched, on the customer's own group, and in the basket's currency (D-287 P0).

  - **Batched.** `CartLinePricing` takes `LinePricesPort` and gains `orderablePrices(ctx, lines)`; a basket's lines are priced in one `resolveLinePrices` call on the login/reorder reprice, the batch add and the placement price-drift check (each was one `resolveLinePrice` per line). `CartPricingRecompute` (the `GET /api/v1/cart` re-pricing) takes `LinePricesPort` and resolves every line in one call. `CartService`'s `pricingService` is now `LinePricesPort`.
  - **Customer group.** `CartLinePricing.contextFor` and `CartPricingRecomputeContext` accept `customerAccountId`; adds, quantity changes, the read re-pricing and the placement check price on the customer's own group.
  - **Behaviour change — currency of the own-price fallback.** A line priced from the product's own `defaultPrice` attribute is labelled with the basket channel's default currency, as the catalogue listing labels it; it was hard-coded `PLN` (issue #303's cart half). A basket whose channel no longer exists is now unpriced for such a product instead of being priced in `PLN`.
  - **Behaviour change — `GET /api/v1/cart` shows the price placement charges (issue #168).** The read re-prices every line through `CartLinePricing.orderablePrices`, the chain order placement's price-drift check runs, instead of a plain list price per line: a line seeded from an accepted quote shows its agreed price at the agreed quantity (it showed the list price), a product priced only by its own price attribute shows that price (it showed its stored snapshot), and a line placement would refuse — sold on request only, no price for this buyer, product gone — reads `unavailable: true` with `unavailableReason` `not_purchasable` / `no_price_in_customer_list` at its stored price (it read as orderable). Still one batched pricing call per read. `CartPricingRecompute`'s constructor now takes `(emFactory, linePricing: CartLinePricing, cache, catalogProducts)`; `RecomputeLineRequest` gains `agreed`, `RecomputedLinePrice` gains `refusal`, and cached entries carry it.

- 9b02fe7: A cart line carries its unit price at four decimal places, unrounded (owner ruling of 2026-10-25). The resolver's amount, an agreed quote price and a recomputed price are stored as `numeric(14,4)` (`cart_items.unit_price`, `recomputed_unit_price`, `agreed_unit_price`, widened by `Migration20261025T031727CartsUnitPriceFourPlaces`) instead of being rounded to two places half-up at intake; only the line value, `unit price × quantity`, is rounded to two. A screw priced 0.0125 was charged 0.01, so 10 000 pieces cost 100.00 instead of 125.00. Placement compares the stored price with the current one at four places, so a line priced at two places before the upgrade whose price has sub-cent places is repriced before it is ordered. The cart's string unit prices (`CartReadPort`, the placement drift's `storedUnitPrice`) are four-place decimal strings.

### Patch Changes

- 8d62ff8: Documentation only (feature 160, FR-048): the module pages describe how prices are determined with price books.

  - `price_lists` ships three pages instead of one: _Price books_ (what a book is, base prices, the four resolution steps, the default precedence, variants, where prices appear, the demo's worked examples, permissions, known limitations and a migration note), _The price-book editor_ (every admin screen) and _Pricing for developers_ (data model, resolver, the batched read path, caching, the price surface, the admin and storefront API, the ports and the conversion from the old model).
  - The pages of `catalog`, `carts`, `orders`, `organizations`, `product_feeds`, `quick_order`, `quote_requests` and `search` describe their prices as resolved from price books, with no product-owned price and no fallback. No code changes.

- 6865b14: Pricing strings (feature 160): the product editor's _Pricing_ tab label is translated (`productEditor.tab.pricing`, _Ceny_ in Polish); `price_lists`' Polish hint names the attribute flag _Reguły cennika_, as the catalogue's attribute screen does; a comment on the cart read's pricing chain no longer describes a product price of its own.
- 87ac085: A price is rounded to two places the same way everywhere: half-up on its decimal digits.

  - **`@endora-commerce/contracts`.** New `roundAmountHalfUp(value: string | number): string` — an amount at two places, half-up on its decimal digits (half away from zero when negative). A number is read as the shortest decimal that round-trips it.
  - **`@endora-commerce/mod-carts`.** The basket line stores the resolver's four-place amount through `roundAmountHalfUp`, and the placement drift check (`storedPriceDiffers`) compares with it. `Number(amount).toFixed(2)` rounded the binary double, so a 9.0450 price was stored and charged as 9.04 while the card showed 9.05, and 1.0050 as 1.00 against 1.01.
  - **`@endora-commerce/mod-orders`.** The admin order preview rounds its line prices the same way.
  - **`@endora-commerce/mod-quote-requests`.** A quote line's stored reference price is rounded the same way.
  - **`@endora-commerce/mod-product-feeds`.** Feed prices (`123.45 PLN`) are rounded the same way.

- fd4b8db: Cart amounts are computed in exact decimal arithmetic (issue #417): a line's `lineTotal`, the `subtotal` and the `grandTotal` of the cart view and the mini cart, the admin and organization cart totals, and the coupon minimum-spend check and its `shortfall`. On doubles, 3 × 9.05 was published as `27.150000000000002`, and a subtotal a binary residue below a coupon's minimum dropped the coupon. Each amount is still a number, now always the two-place decimal itself. New `services/cart-money.ts` (`cartLineAmount`, `cartSubtotal`, `cartTotalAfterDiscount`, `cartShortfall`).
- 24c2005: `cartTotalsByCart` groups the lines by cart in linear time (issue #417, review of PR #423).
- 849ed50: The admin and organization cart lists compute each cart's line count and total with one helper, `cartTotalsByCart`, which groups the lines by cart and sums each cart once, exactly (issue #417, review of PR #423). It replaces a running total folded through a synthetic line, copied in both services.
- e6f3a78: Unit prices are shown by the one rule of the owner ruling of 2026-10-25: two places when the third and fourth are zero, otherwise the significant places, up to four (`0,0125 zł`, `1,50 zł`, `1,505 zł`); line values and totals keep two.

  - `@endora-commerce/mod-invoices`: the invoice PDF's unit net price column (new `unitMoney` beside `money` in the PDF sections), the admin invoice screen and the template preview.
  - `@endora-commerce/mod-carts`, `@endora-commerce/mod-customers`: the admin cart and the customer's cart history.
  - `@endora-commerce/mod-comparisons`: a compared product's price on the screen, the canvas and the PDF (`1.50 PLN`, `0.0125 PLN`), where it was rounded to two places.
  - `@endora-commerce/mod-crm`: an Opportunity's value of a linked Quote Request adds the quote's line values, each rounded to the cent once, as the quote desk does; it rounded only the sum.
  - `@endora-commerce/cms-components`: the CMS product card's price; the package now depends on `@endora-commerce/contracts` for the rule.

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

## 0.107.0

### Minor Changes

- 70bb5e5: Converting a cart into a quote request no longer records the cart's unit prices as the customer's proposed prices. Each cart line's unit price is passed to `RfqCustomerPort.createForCustomer` as that line's reference price instead (`options.lineReferencePrices`), so the resulting quote lines carry no proposal and conversion keeps working for a customer who may not propose prices.
- 34f97ae: The basket belongs to the sales channel it is used on (`specs/154-sales-channel-access/`, User
  Story 6). It used to be created on the system-default channel and priced there whatever
  storefront it was used on.

  - A customer holds one active basket per channel; every storefront cart route addresses the
    basket of the request's channel, and a line of another channel's basket answers 404.
  - An anonymous cookie token whose basket is another channel's names no basket on this one: reads
    answer the empty cart, and the first write replaces the `b2b_cart_anon` cookie with a new token.
  - Line prices, the "sold on request only" decision, the read-time recompute and the placement
    price check resolve on the basket's own channel; the system-default fallback is gone.
  - Merge at sign-in merges the anonymous basket of the sign-in channel into the customer's basket
    of that channel; an anonymous basket of another channel is left alone (`noop_no_anon`).
  - `cartPlacementApplyPort.readActiveForPlacement` reads the basket of `ctx.salesChannelId`.
  - New migration `Migration20261019T043854CartsChannelBackfill` records baskets with no channel on
    the system-default channel.
  - Composition-facing API: `CartService.getOrCreateForAnon(em, token, salesChannelId)` returns
    `Cart | null`; `CartService` methods take a `CartActor` whose customer context carries
    `salesChannelId`; `CartLinePricing.contextFor` takes `salesChannelId`;
    `CartShoppingListBridge.appendShoppingListToCart` receives `salesChannelId`.

- 31175b7: `CartsDeps.cartCouponService`, `cartConversionService`, `pushLineToShoppingList` and `appendShoppingListToCart` are required. A composition that left one out made the matching cart route answer `503` with the `NOT_FOUND` code and an untranslated token as its message (`promotions_unavailable`, `quote_requests_unavailable`, `shopping_lists_unavailable`). Those branches are gone. The module's own `registerModule` already wires all four, so a deployment using it sees no change: a cross-module owner that is off still answers `503 MODULE_DISABLED` naming the module, with the translated sentence. Code calling `registerCartRoutes` directly must now pass all four.

### Patch Changes

- 649fe8d: Documentation for sales-channel access (`specs/154-sales-channel-access/`), shipped in each
  package's `docs/` directory, English and Polish.

  - `@endora-commerce/mod-sales-channels`: the access rule (anonymous visitors only on channels open
    to them, customers only on channels assigned to their Organization), the _Open to anonymous
    visitors_ option, `GET /api/v1/storefront/sales-channel/access`, and a corrected multi-storefront
    section. The developer guide tells module authors to declare
    `config: { salesChannelAccess: 'open' }` on every provider callback their module receives
    (payment gateway notifications, carrier webhooks, provider return URLs) — such requests arrive
    without a session and are refused on a store closed to anonymous visitors otherwise — and
    describes `SalesChannelAccessPort`.
  - `@endora-commerce/mod-organizations`: the _Sales channels_ panel, the _New organization_ screen,
    which channel a new Organization gets, and that invitations change no channel.
  - `@endora-commerce/mod-carts`: one basket per store, and the `ORDER_SALES_CHANNEL_MISMATCH`
    refusal at order placement.

- 3d5a203: A product sold on request only is refused by the cart whether or not a price list holds it. `CartService.addItem` read the display mode off the resolved list price, so a product no price list prices — priced from the catalogue attribute — resolved nothing, the `CART_PRODUCT_QUOTE_ONLY` guard was skipped, and `POST /api/v1/cart/items` added the line with `200`. It now answers `400 CART_PRODUCT_QUOTE_ONLY` for it too.

  `@endora-commerce/contracts` publishes `ProductDisplayModePort` — `resolveDisplayMode({ productId, organizationId, salesChannelId, customerKind })` — and `@endora-commerce/mod-price-lists` provides it as `productDisplayModePort`, over the same Product → Category → Organization → Settings chain its storefront display-mode route answers with. `CartService` takes it as a new required constructor argument, after `channelMembership`; the module's own composition wires it.

- edac0be: `POST /api/v1/admin/orders` now honours the sales channel the operator chose for the order.

  - A `salesChannelId` that names no sales channel is refused with `404 NOT_FOUND` before anything is written; the customer's basket is left as it was. It used to be accepted and the order was placed on the system-default channel.
  - The ordered products are checked against the assortment of the order's channel rather than the channel the admin request itself resolved (the system default, unless a channel header is sent). A product the chosen channel sells is now accepted even when the default channel does not sell it, and a product the chosen channel does not sell is refused with `404 PRODUCT_NOT_FOUND` even when the default channel sells it.

  `CartWritePort.addItem` accepts an optional `salesChannelId` in its input: the channel whose assortment decides whether the product may be added. Without it the request's resolved channel decides, as before. Buyer-facing cart, shopping-list and quick-order paths do not pass it and behave exactly as before.

- 7d2d00f: A cart line's stored unit price is now always the price for its current quantity.

  - Adding more of a product already in the cart, changing a line's quantity, merging an
    anonymous cart at login and seeding a basket from a past order
    (`CartWritePort.replaceItemsForCustomer` without `sourceQuoteRequestId`) store the price for the
    resulting quantity, so a quantity-tier bracket applies to the quantity actually ordered and a
    reorder is priced at today's prices.
  - A product that no price list and no price of its own (`defaultPrice` attribute) applies to is
    refused with `422 CART_PRODUCT_UNPRICED` instead of being added at `0.00`.
  - A line seeded from an accepted quote request (`CartWritePort.replaceItemsForCustomer` with
    `sourceQuoteRequestId`) records the quantity its price was agreed for in three new nullable
    `cart_items` columns (`agreed_quantity`, `agreed_unit_price`, `agreed_currency`; one migration).
    It keeps the agreed price only at that quantity and is priced from the list at any other.
  - `CartPlacementApplyPort` (`./ports`) gains `findPriceDrift(em, { cartId, organizationId })` and
    `refreshLinePrices({ cartId, organizationId })`, which order placement uses to refuse and then
    bring up to date a cart whose stored prices are no longer current. An implementation of the port
    outside this package has to add both.
  - Two new error sentences in the `carts` bundles: `errors.CART_PRODUCT_UNPRICED` and
    `errors.CART_PRICE_CHANGED`.

  A cart converted from an accepted quote before this release carries no agreed quantity; its lines
  are priced from the list at placement, and converting the quote again restores the agreed prices.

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

- 3383720: Two refusals of a cart line have an error code of their own instead of `VALIDATION_FAILED`, and a
  sentence in English and Polish. **A client that matches on `VALIDATION_FAILED` for these two cases
  now sees the specific code**; the HTTP status of each is unchanged.

  - `CART_PRODUCT_QUOTE_ONLY` (`400`) — the product's price is withheld from this buyer (the resolved
    price display mode is `none`), so it is quoted rather than added to a cart. It was
    `400 VALIDATION_FAILED` with the identifier `product_quote_only` as its message, which is what
    the buyer read, in every language. `details.productId` names the product. Besides
    `POST /api/v1/cart/items`, every flow that fills a cart line by line can answer it: quick order,
    one-click buy, a shopping list added to the cart, an order created in the admin and an order
    taken in through the API.
  - `CART_QUANTITY_INVALID` (`422`) — the quantity is below the minimum a cart line may hold. It was
    `422 VALIDATION_FAILED` with the English message `Quantity must be > 0.`, held by no bundle.
    `details.minimum` and `details.quantity` carry the values, and both sentences name the minimum.
    No HTTP route reaches it — every request schema in front of the cart already refuses such a
    quantity as a malformed request, which is still `400 VALIDATION_FAILED` — so it is what a module
    calling the cart write port (`CartWritePort.addItem`) in-process is answered.

  `@endora-commerce/contracts` gains the two members of `ERROR_CODES`. The `price_lists` documentation
  page, which names the first refusal, names the new code. No setting or permission changes.

### Patch Changes

- 1807ab0: Four customer routes answer a request without a customer session with `401` before they
  validate its body.

  `PATCH /api/v1/organization/policies/cart-approval`, `POST /api/v1/organization/carts/:id/reject`,
  `POST /api/v1/cart/convert-to-quote-request` and
  `POST /api/v1/cart/items/:itemId/save-to-shopping-list` checked the session inside the handler,
  which runs after schema validation, so an anonymous request with a malformed body was answered
  `400` with the field details. Each now declares `auth`'s `requireCustomer` guard on the route,
  which the platform runs ahead of validation. The `401` message for these four is the guard's,
  `Customer session required.`; the code stays `UNAUTHORIZED`. A signed-in customer gets the same
  `400` as before, and the organisation-administrator and cart-ownership rules are unchanged.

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

- 85793d6: A basket remembers the accepted quote request it was seeded from.

  - **One new nullable column, `carts.source_quote_request_id`**, arriving with the next
    migration run (`Migration20261008T061751CartsCartSourceQuoteRequest`). No backfill, no
    foreign key, no index; existing baskets hold `null`.
  - `cartWritePort.replaceItemsForCustomer` accepts `{ sourceQuoteRequestId }` as an optional
    third argument and stores it; a call without it clears the mark. Nothing a buyer can reach
    sets it. Adding a line, removing one or changing a quantity keeps it, as it keeps the unit
    prices the seed wrote; **removing the last line clears it**.
  - `CartRecord`, as answered by `cartReadPort`, `cartWritePort` and `cartPlacementApplyPort`,
    carries `sourceQuoteRequestId`.
  - **Fixed:** `replaceItemsForCustomer` did not write the basket's `lastActivityAt` — it set it
    on a row another `EntityManager` managed. A basket seeded by a reorder, an
    administrator-created order or a quote conversion now has its activity time moved, which
    the abandonment sweep reads.

  No route, no response shape and no manifest edge changes.

### Patch Changes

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

## 0.9.8

### Patch Changes

- Updated dependencies [2ffcda5]
  - @endora-commerce/platform@0.14.0

## 0.9.7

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

## 0.9.6

### Patch Changes

- Updated dependencies [8a88460]
  - @endora-commerce/contracts@0.16.0
  - @endora-commerce/admin-kit@0.9.6
  - @endora-commerce/platform@0.13.2

## 0.9.5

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

## 0.9.4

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

## 0.9.3

### Patch Changes

- Updated dependencies [80751c2]
  - @endora-commerce/admin-kit@0.9.3

## 0.9.2

### Patch Changes

- Updated dependencies [b413e2d]
- Updated dependencies [0c59e92]
  - @endora-commerce/contracts@0.13.0
  - @endora-commerce/platform@0.12.0
  - @endora-commerce/admin-kit@0.9.2

## 0.9.1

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

## 0.9.0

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

## 0.8.2

### Patch Changes

- Updated dependencies [08dcbd9]
- Updated dependencies [5bfefe0]
  - @endora-commerce/platform@0.10.0
  - @endora-commerce/contracts@0.10.0
  - @endora-commerce/admin-kit@0.8.2

## 0.8.1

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

- e5ae42c: `mfa`, `carts`, `audit_logs`, `admin_users` and `admin_roles` ship their admin surfaces, on a
  new `./admin` subpath each.

  Each of the five now exports `contributions` from `@endora-commerce/mod-<id>/admin` as an
  `AdminContributions` object — six routes and three sidebar entries between them. Every
  component is a dynamic-import factory, so a consumer's bundler emits one chunk per screen.

  Six things a consumer has to know:
  - **`@endora-commerce/mod-admin-roles/admin` declares a sidebar entry and no route.** The
    `/admin-roles` screen is served by `GET /api/v1/admin/admin-roles` in `admin_users`, so
    `@endora-commerce/mod-admin-users/admin` declares that route alongside its own
    `/admin-users`, while `admin_roles` declares the sidebar entry and the palette action that
    advertise it. All three arrays of `AdminContributions` are optional and a nav-only
    contribution is supported; a consumer rendering the registry needs both packages for the
    roles screen to be both reachable and advertised.
  - **Three sidebar labels moved namespace.** `appShell.nav.users`, `appShell.nav.roles` and
    `appShell.nav.auditLog` were in `@endora-commerce/mod-i18n`'s shared `core` bundle; they
    are now `nav.adminUsers.label`, `nav.adminRoles.label` and `nav.auditLog.label` in each
    package's own `i18n/`, resolved in the module's own scope. Anything reading an old key gets
    a raw key back. The text is unchanged in both languages, and the screens' own keys did not
    move.
  - **`@endora-commerce/mod-admin-users` and `@endora-commerce/mod-audit-logs` ship an `i18n/`
    directory for the first time**, and their manifests declare `i18n.bundlesDir` accordingly.
    A consumer that mirrored `files` by hand needs the new directory.
  - **Three packages declare `actions` for the first time**: `open-admin-users`,
    `open-admin-roles` and `open-audit-log`. They are ⌘K palette entries, resolved by the
    server against the effective enabled-set, and they pay three of the fifteen remaining
    entries in this repository's Principle XVI debt. `mfa` and `carts` still declare none —
    neither contributes a sidebar entry, which is that debt's population.
  - **`@endora-commerce/contracts` adds `ShieldCheck` to `KnownIconNameSchema`**, and
    `@endora-commerce/admin-kit`'s `resolveIcon` maps it. Additive: no existing name changes,
    and a consumer validating an icon name against the old enum keeps working. It is needed
    because a nav entry declares its glyph **by name**, so keeping the one the sidebar already
    drew meant adding the name rather than substituting one already on the list.
  - **All five packages now peer on `@endora-commerce/admin-kit`, `react` and, where a screen
    routes, `react-router-dom` and `lucide-react`.** They are peers rather than dependencies
    for the reason `page-builder-core` is: the application must resolve exactly one copy, and a
    provider in one copy against a consumer in the other is a `null` context at runtime rather
    than a type error.

- f2ffa45: `carts` refuses a row that names a customer account and no organisation.

  A new migration adds
  `check ("customer_account_id" is null or "organization_id" is not null)` to the
  `carts` table, after deriving the missing organisation from the account that
  owns the cart and refusing — with the count and up to twenty ids, deleting
  nothing — anything left over.

  **Why it matters to anything writing this table.** `Cart` is `@CustomerScoped`
  and carries its own `organization_id`, and the tenant filter's `allowed-set` arm
  reads that column: a sales representative sees the carts of the organisations
  they are assigned to. MikroORM applies no filter to `INSERT`, so until now a
  cart written with an account and a null organisation was simply invisible to
  that representative, with nothing anywhere reporting it. The database is the
  only place that refusal can live.

  **What can break.** An insert or update that sets `customer_account_id` without
  setting `organization_id` now fails with a check violation instead of writing a
  row nobody can attribute. Every write path in this package already stamps it —
  `CartService`'s owned-create branch does, its anonymous branch legitimately
  leaves both columns null, and the anonymous→customer merge completes the
  anonymous cart rather than re-owning it — so no call site changes. A fixture or
  an external writer that built a cart by hand is the case to look at.

  The constraint is an **implication**, not an equivalence: an ownerless cart is a
  representable state and needs no organisation. No foreign key is added.

- e637f56: Seven more modules become workspace packages (feature 080, T040b batch four):
  `assets_library`, `carts`, `custom_fields`, `customers`, `email`, `invoices` and
  `settings`. Each ships `dist` and resolves through its own `exports` map — the
  root for its manifest, `./backend` for `registerModule` plus the `entities`
  array, `./migrations` for its migration classes where it owns any — exactly as
  the forty-three packages before them.

  Three things a consumer of one of these packages should know.

  **`@endora-commerce/mod-carts`, `@endora-commerce/mod-custom-fields` and
  `@endora-commerce/mod-invoices` publish a `./ports` subpath.** It is type-only:
  `tsc` emits `export {};`, and it is where a consumer names
  `CartPlacementApplyPort`, `CustomFieldDefinitionApplyApi` and
  `InvoicePlacementApplyPort` instead of reaching into the owner's directory.

  ```ts
  import type { CartPlacementApplyPort } from '@endora-commerce/mod-carts/ports';
  ```

  The implementations stay behind their container names
  (`cartPlacementApplyPort`, `customFieldDefinitionApplyApi`,
  `invoicePlacementApplyPort`) and are resolved with `lazyPort`, never through
  this subpath.

  **`@endora-commerce/mod-settings` declares `entities` as an empty array.** The
  module owns no table — the settings store is the platform's — and the empty
  array is the statement, because the host reads a _missing_ export as `[]` and a
  forgotten one would be indistinguishable from an honest none.

  **No entity class is exported by name from any of the seven**, `import type`
  included (D-168). A consumer that must construct one takes it off the published
  `entities` array by name; `Cart`, `Invoice` and the rest are deliberately not
  importable.

- 184fa9f: Two detail-screen zone members, four contributors, and the end of two live component
  duplications.

  `@endora-commerce/contracts` adds two members to `AdminZoneNameSchema`, each with its entry
  in `AdminZonePropsMap`:

  | Member                      | Props                                            | Rendered by                                         |
  | --------------------------- | ------------------------------------------------ | --------------------------------------------------- |
  | `organization.detail.after` | `OrganizationDetailZoneProps { organizationId }` | the end of the organization detail screen, **once** |
  | `customer.detail.after`     | `CustomerDetailZoneProps { customerId }`         | the end of the customer detail screen, **once**     |

  `OrganizationDetailZoneProps` and `CustomerDetailZoneProps` are new exported interfaces. The
  second is not an alias of the first: the prop is named for the entity the mount carries, and
  the two members are two places.

  **One mount per screen is a rule, not a layout choice.** Neither member carries a prop that
  could tell two mounts apart, so a second mount of either renders every contribution twice
  and nothing in the renderer can distinguish them.

  `@endora-commerce/mod-quick-order` gains an `./admin` subpath — its first — with two zone
  contributions and `DefaultPreferencesPanel`, which moves into the package. The panel's two
  preference calls are rebuilt from the published `apiClient`; `quick-order-client.ts` stays in
  the admin application, where the on-behalf-of screen still uses it.

  ```tsx
  // Both contributions declare `orders:write`, which is the code every admin
  // route this module owns enforces. There is no `quick_order:*` permission.
  zoneComponent('organization.detail.after', () => import('./zones/OrganizationDefaults.js'), {
    weight: 300,
    requiredPermission: 'orders:write',
  });
  ```

  `@endora-commerce/mod-carts` gains its first zone contribution and a new route,
  `GET /api/v1/admin/organizations/:id/cart-approval-policy`, gated on `customers:manage` and
  answering `cartApprovalPolicyResponseSchema` — the same code and the same shape as the
  `PATCH` that has been there since feature 027. `CartApprovalService` gains `getPolicyByAdmin`.
  The contribution reads its own initial state through that route instead of taking the
  `initialRequiresCartApproval` prop the old panel took, because a zone's props cannot carry a
  value only one of four contributors wants.

  That panel had been imported by nothing, and the copy it rendered was in no bundle under any
  spelling — `t('carts.policy.title')` under the `carts` namespace resolves to
  `bundle['carts']['carts.policy.title']`, which never existed. Ten `policy.*` keys are added to
  this package's own bundle in both shipped languages, and the capability reaches an operator
  for the first time.

  `@endora-commerce/mod-price-lists` and `@endora-commerce/mod-sales-channels` each gain a
  second contribution over a component they already ship, and each loses its duplicate:
  `DisplayModeOverrideRow` and `EntityChannelMembership` existed twice in the tree for the
  length of the previous release, because the organization detail screen still imported the
  `admin/src` copy. Both copies are gone and nothing imports them.

  **Operator-visible copy change.** The organization detail's pricing card is now
  `price_lists`' own: the screen used to pass `organizations.detail.pricingLabel` and
  `organizations.detail.pricingHint` into a control it does not own and wrap it in a card
  titled `organizations.detail.pricingCard`. A host cannot hand copy to a contributor it does
  not know, so the control renders `priceLists.displayMode.rowLabel` and its own hint, and all
  three host keys are removed from the `core` bundle in both languages. Two further `core` keys
  go with them — `priceLists.linked.displayModeLabel` and `priceLists.linked.displayModeHint`,
  which the previous release left unread.

  No contribution declares a `match`, and each says why in its own file: `match` narrows the
  mounts of one place, and each of these members has one host and one mount. Every zone test
  asserts it absent.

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

- 98ef35e: `carts` declares the three error codes it owns, and the seven refusal tokens under one of them.

  The module's `manifest.ts` gains an `errorCodes` array
  (`specs/090-module-owned-error-codes/`, Phase 3), which is what routes each code's translated
  sentence to this package's own `i18n/{en,pl}.json` under `errors.<CODE>`. No exported symbol
  changes shape and no sentence moves: the list is exactly what the platform's incumbent prefix
  chain routes here today, so a consumer sees the identical envelope for `CART_EMPTY`,
  `CART_LINE_CAP_EXCEEDED` and `CART_COUPON_REJECTED`.

  `CART_COUPON_REJECTED` is the first declaration in the migration to carry `tokens` — the seven
  `errors.CART_COUPON_REJECTED.<token>` discriminators the envelope reads from `details.code`.
  They are the members of `couponDropReasonSchema` in `@endora-commerce/contracts`, which is the
  type of the value the raise site produces, rather than the seven keys the bundle happens to hold.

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
