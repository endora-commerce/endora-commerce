import { defineMessages } from './define';

/**
 * The `commerce` namespace (issue #85): cart, checkout, catalog, the product
 * page and product listings, compare, and the product components.
 *
 * Keys are `commerce.<screen>.<thing>` — the area, then the page or component
 * that renders the string, then what it is (`commerce.cart.heading`). Every key
 * is written in both blocks; `tsc` refuses a block with a key the other lacks.
 * Values with placeholders use `{name}` and are filled with `format` from
 * `../format`. A counted sentence is keyed once per plural form
 * (`.one` / `.few` / `.many` / `.other`) and read with `t.plural` from
 * `../messages`.
 *
 * `commerce.common.*` holds the words several commerce screens share (the cart,
 * the quote-request draft, checkout): one translation, not three.
 */
export const commerce = defineMessages({
  'en-US': {
    // ── shared by the commerce screens
    'commerce.common.breadcrumb': 'Breadcrumb',
    'commerce.common.browseCatalog': 'Browse the catalog',
    'commerce.common.continueShopping': 'Continue shopping',
    'commerce.common.summary': 'Summary',
    'commerce.common.net': 'net',
    'commerce.common.gross': 'gross',
    'commerce.common.remove': 'Remove',
    'commerce.common.priceOnRequest': 'Price on request',
    'commerce.common.lineTotal': 'Line total',
    'commerce.common.subtotal': 'Subtotal',
    'commerce.common.discount': 'Discount',
    'commerce.common.discountWithCode': 'Discount ({code})',
    'commerce.common.discountWithCodeGross': 'Discount ({code}, {amount} gross)',
    'commerce.common.total': 'Total',
    'commerce.common.submitForApproval': 'Submit for approval',
    'commerce.common.loading': 'Loading…',
    'commerce.common.close': 'Close',
    'commerce.common.pieceUnit': 'pc.',

    // ── cart page
    'commerce.cart.heading': 'Your cart',
    'commerce.cart.subheading.one': '{count} item ready for checkout.',
    'commerce.cart.subheading.few': '{count} items ready for checkout.',
    'commerce.cart.subheading.many': '{count} items ready for checkout.',
    'commerce.cart.subheading.other': '{count} items ready for checkout.',
    // Issue #751 — the subheading follows the approval state.
    'commerce.cart.subheadingSubmit.one': '{count} item needs approval before checkout.',
    'commerce.cart.subheadingSubmit.few': '{count} items need approval before checkout.',
    'commerce.cart.subheadingSubmit.many': '{count} items need approval before checkout.',
    'commerce.cart.subheadingSubmit.other': '{count} items need approval before checkout.',
    'commerce.cart.subheadingAwaiting.one': '{count} item awaiting approval.',
    'commerce.cart.subheadingAwaiting.few': '{count} items awaiting approval.',
    'commerce.cart.subheadingAwaiting.many': '{count} items awaiting approval.',
    'commerce.cart.subheadingAwaiting.other': '{count} items awaiting approval.',
    'commerce.cart.subheadingBlocked.one': '{count} item in your cart.',
    'commerce.cart.subheadingBlocked.few': '{count} items in your cart.',
    'commerce.cart.subheadingBlocked.many': '{count} items in your cart.',
    'commerce.cart.subheadingBlocked.other': '{count} items in your cart.',
    'commerce.cart.empty': 'Your cart is empty.',
    'commerce.cart.unavailable.heading': 'The cart is unavailable',
    'commerce.cart.unavailable.body':
      'Online ordering is switched off in this shop right now. The product catalogue is still available.',
    'commerce.cart.taxesNote': 'Taxes and delivery are calculated at checkout.',
    'commerce.cart.deliveryNote': 'Delivery is calculated at checkout.',
    'commerce.cart.line.unitPrice': 'Unit price',
    'commerce.cart.line.saveToList': 'Save to list',
    'commerce.cart.line.update': 'Update',
    'commerce.cart.line.saving': 'Saving…',
    'commerce.cart.line.saved': 'Saved',
    'commerce.cart.line.unavailable.outOfStock': 'Out of stock. Remove this line to place the order.',
    'commerce.cart.line.unavailable.insufficientStock':
      'Not available in this quantity. Reduce the quantity to place the order.',
    'commerce.cart.line.unavailable.insufficientStockCount':
      'You can order at most {count} pcs now. Reduce the quantity to place the order.',
    'commerce.cart.line.unavailable.notPurchasable': 'No longer available.',
    'commerce.cart.line.unavailable.noPriceInCustomerList': 'Pricing unavailable for your account.',
    'commerce.cart.line.unavailable.variantRequired':
      'This product is sold in variants and this line has none. Choose a variant on the product page, then remove this line.',
    'commerce.cart.line.unavailable.variantUnavailable':
      'The chosen variant is no longer available. Choose another one on the product page, then remove this line.',
    'commerce.cart.line.unavailable.noVariants':
      'This product currently has no variant for sale. Remove this line to place the order.',
    'commerce.cart.line.unavailable.awaitingSeller':
      'The seller has to complete the quote this line comes from. Remove the line and order from the quote again once it is complete.',
    'commerce.cart.line.unavailable.chooseVariant': 'Choose a variant',
    'commerce.cart.totals.subtotal.one': 'Subtotal ({count} item)',
    'commerce.cart.totals.subtotal.few': 'Subtotal ({count} items)',
    'commerce.cart.totals.subtotal.many': 'Subtotal ({count} items)',
    'commerce.cart.totals.subtotal.other': 'Subtotal ({count} items)',
    'commerce.cart.totals.delivery': 'Delivery',
    'commerce.cart.totals.deliveryValue': 'calculated at checkout',
    'commerce.cart.coupon.label': 'Coupon code',
    'commerce.cart.coupon.placeholder': 'COUPON-CODE',
    'commerce.cart.coupon.active': 'active',
    'commerce.cart.coupon.autoDropped':
      'The coupon {code} is no longer valid for this cart and has been removed.',
    'commerce.cart.coupon.rejected.invalidCode': 'This coupon code is invalid.',
    'commerce.cart.coupon.rejected.expired': 'This coupon code has expired.',
    'commerce.cart.coupon.rejected.belowMinSpendAmount': 'Add {amount} more to unlock this coupon.',
    'commerce.cart.coupon.rejected.belowMinSpend': 'Add more to your cart to unlock this coupon.',
    'commerce.cart.coupon.rejected.wrongChannel': 'This coupon does not apply in this sales channel.',
    'commerce.cart.coupon.rejected.wrongCustomerGroup': 'This coupon is not available for your customer group.',
    'commerce.cart.coupon.rejected.wrongOrganization': 'This coupon is not available for your organization.',
    'commerce.cart.coupon.rejected.usageLimitReached': 'This coupon has been used the maximum number of times.',
    'commerce.cart.coupon.rejected.formatInvalid':
      "Coupon codes use only uppercase letters, digits, '-' and '_'.",
    'commerce.cart.coupon.rejected.generic': 'This coupon code could not be applied.',
    'commerce.cart.convert.label': 'Convert to quote request',
    'commerce.cart.convert.hint': 'Send this cart to sales as a quote request.',
    'commerce.cart.dropped.heading': 'Some lines were skipped',
    'commerce.cart.dropped.intro': 'These products were not added because:',
    'commerce.cart.dropped.reason.notPurchasable': 'no longer available',
    'commerce.cart.dropped.reason.outOfStock': 'out of stock',
    'commerce.cart.dropped.reason.noPriceInCustomerList': 'no price available',
    'commerce.cart.dropped.reason.compositeProduct': 'it is a set, so add it from its product page',
    'commerce.cart.dropped.reason.variantRequired': 'it is sold in variants, so choose one on its product page',
    'commerce.cart.dropped.reason.variantUnavailable': 'the chosen variant is no longer available',
    'commerce.cart.dropped.reason.removedByConversion': 'skipped during conversion',
    // `specs/170-organization-roles/` — approval follows the member's role, and an approver is
    // anyone holding `carts.approve`, not only the administrator (FR-031, FR-032).
    'commerce.cart.approval.pending': 'Your cart is awaiting approval in your organization.',
    'commerce.cart.approval.couponDropped':
      'The coupon {code} no longer applies, so the amount to pay no longer includes its discount. Your cart is back with the approver in your organization.',
    // Issue #3633 — a change by the buyer withdraws the approval; one by the system returns the cart to its approver.
    'commerce.cart.approval.approvedChange': 'If you change it, the approval is withdrawn and you have to send it again.',
    'commerce.cart.approval.changed':
      'Your cart was changed after it was approved, so the approval was withdrawn. Send it for approval again.',
    'commerce.cart.approval.pricesUpdated':
      'Prices in your cart have changed since it was approved. Your cart is back with the approver in your organization.',
    'commerce.cart.approval.approved': 'Your cart has been approved and is ready for checkout.',
    'commerce.cart.approval.rejected': 'Your cart was rejected by an approver in your organization.',
    'commerce.cart.approval.rejectedWithReason':
      'Your cart was rejected by an approver in your organization. Reason: {reason}',
    'commerce.cart.approval.submissionRequired': 'Your role requires approval of this cart before checkout.',
    'commerce.cart.approval.limit': 'Carts up to {amount} net need no approval.',
    'commerce.cart.approval.previousRejected':
      'Your previous cart was rejected by an approver in your organization.',
    'commerce.cart.approval.previousRejectedWithReason':
      'Your previous cart was rejected by an approver in your organization. Reason: {reason}',
    // Issue #755 — appended when the rejected cart's lines were restored into this one.
    'commerce.cart.approval.previousRejectedRestored':
      'Its items have been restored to this cart so you can change it and submit it again.',
    'commerce.cart.readOnlyNote': 'Your role does not allow changing the cart. You can still view it and order it.',
    'commerce.cart.previousOrganization.carried':
      'Your organization has changed. We moved the products in your cart; the prices and availability are those of your new organization.',
    'commerce.cart.previousOrganization.nothingCarried':
      'Your organization has changed. The products in your previous cart cannot be bought there.',
    'commerce.cart.previousOrganization.quote':
      'Your organization has changed. Your previous cart was made from a quote for your previous organization, so it was not moved.',
    'commerce.cart.previousOrganization.creationNotAllowed':
      'Your organization has changed. Your role in the new organization does not allow creating a cart, so the products in your previous cart were not moved.',
    'commerce.cart.upsells.heading': 'You might also need',
    'commerce.cart.banner.qrCreated': "We've sent your cart to sales as a new quote request.",
    'commerce.cart.banner.listAdded': 'Saved line to your "{list}" list.',
    'commerce.cart.cta.checkout': 'Proceed to checkout',
    'commerce.cart.cta.awaitingApproval': 'Awaiting approval',
    'commerce.cart.cta.blockedByOrganization': 'Checkout unavailable',
    'commerce.cart.error.signInToSave': 'Sign in to save to a list.',
    'commerce.cart.error.noShoppingList': 'You have no shopping list yet. Create one from the account menu.',
    'commerce.cart.error.saveToListFailed': 'Could not save line to list.',
    'commerce.cart.error.applyCouponFailed': 'Could not apply coupon.',
    'commerce.cart.error.convertFailed': 'Could not convert cart to a quote request.',

    // ── checkout page
    'commerce.checkout.heading': 'Checkout',
    'commerce.checkout.empty': 'Your cart is empty — add a product before checking out.',
    'commerce.checkout.note': 'Note for the seller (optional)',
    'commerce.checkout.creditExceeded': 'Your cart total ({total}) exceeds the available credit, so you cannot pay for it with your credit limit. To do so, reduce the cart or contact support to raise your limit.',
    'commerce.checkout.review': 'Review',
    // Issue #904 — an order's summary; `{rate}` arrives with its own space, or empty.
    'order.totals.products': 'Products',
    // Issue #926 — the discount's net in the row, the coupon's gross amount beside its code.
    'order.totals.discountNetWithCode': 'Discount net ({code}, {amount} gross)',
    'order.totals.delivery': 'Delivery',
    'order.totals.surcharge': 'Payment surcharge',
    'order.totals.vat': 'VAT{rate}',
    'order.totals.includingVat': 'including VAT{rate}',
    'commerce.checkout.subtotalNet': 'Net subtotal',
    'commerce.checkout.netTotal': 'Net total',
    'commerce.checkout.lineAmountNet': '{amount} net',
    'commerce.checkout.lineAmountGross': '{amount} gross',
    'commerce.checkout.quantity': 'x {count}',
    'commerce.checkout.backToCart': 'Back to cart',
    'commerce.checkout.currencyDelivery': 'Choose a delivery method in the shop’s currency ({currency}).',
    'commerce.checkout.currencyMixed': 'This basket contains prices in different currencies. All prices must be in the shop’s current currency ({currency}). Review your basket before placing an order.',
    'commerce.checkout.currencyOffDefault': 'This basket cannot be ordered in the shop’s current currency ({currency}). Please contact the seller.',
    'commerce.checkout.previewChecking': 'Checking your order totals…',
    'commerce.checkout.estimatedTotal': 'Estimated total to pay',
    'commerce.checkout.estimatedTotalTax': 'Tax may change when your new billing address is used.',
    'commerce.checkout.previewUnavailable': 'We couldn’t show your order totals. You can still place the order: the amounts are checked again when you do.',
    'commerce.checkout.currencyNoDelivery': 'No delivery method is available in this basket’s currency. Contact the shop to complete your order.',
    'commerce.checkout.currencyPreviewMismatch': 'The selected delivery method no longer matches your basket’s currency. Choose another available method.',
    'commerce.checkout.currencyPaymentChanged': 'The selected payment method no longer matches this shop’s currency. Use another available payment method.',
    'commerce.checkout.currencyPaymentRefresh': 'The selected payment method no longer matches this shop’s currency. Refresh checkout to see updated payment options.',
    // Issue #3642 — checkout reopened after a refused order, with what the buyer chose kept.
    'commerce.checkout.draft.deliveryMethodGone': 'The delivery method {name} is no longer available. Another one is selected, please check it.',
    'commerce.checkout.draft.paymentMethodGone': 'The payment method {name} is no longer available. Another one is selected, please check it.',
    'commerce.checkout.draft.payerGone': 'The payer {name} is no longer available. Your own organization is selected, please check it.',
    'commerce.checkout.draft.deliveryAddressGone': 'The delivery address you chose is no longer available. Another one is selected, please check it.',
    'commerce.checkout.draft.billingAddressGone': 'The billing address you chose is no longer available. Another one is selected, please check it.',
    'commerce.checkout.draft.deliveryPointGone': 'The pickup point {name} could not be kept, because its delivery method is no longer available. Choose a pickup point again after checking the delivery method.',
    'commerce.checkout.draft.deliveryPoint': 'Pickup point: {name}',
    'commerce.checkout.placeOrder': 'Place order',
    // Issue #3803 — every button that places an order, for a private customer.
    'commerce.order.withDutyToPay': 'Order with obligation to pay',
    'commerce.checkout.placingOrder': 'Placing order…',
    'commerce.checkout.placeFailed': 'Could not place the order.',
    'commerce.checkout.coupon.expired': 'This coupon has expired.',
    'commerce.checkout.coupon.belowMinSpend': 'Your cart does not meet this coupon’s minimum spend.',
    'commerce.checkout.coupon.notAvailable': 'This coupon is not available for your account.',
    'commerce.checkout.coupon.generic': 'This coupon could not be applied.',
    'commerce.checkout.couponRemoved.named':
      'The coupon {code} no longer applies and was removed from your cart, so the order was not placed.',
    'commerce.checkout.couponRemoved.total': 'The order now costs {total}. You can place it again at this price.',
    'commerce.checkout.paymentMethod': 'Payment method',
    'commerce.checkout.orderingUnavailable': 'Ordering is currently unavailable.',

    // ── quote-request draft
    'commerce.rfqDraft.heading': 'Quote request',
    'commerce.rfqDraft.subheading.one': '{count} product in your request.',
    'commerce.rfqDraft.subheading.few': '{count} products in your request.',
    'commerce.rfqDraft.subheading.many': '{count} products in your request.',
    'commerce.rfqDraft.subheading.other': '{count} products in your request.',
    'commerce.rfqDraft.empty': 'Your quote request is empty.',
    'commerce.rfqDraft.myRequests': 'My requests',
    'commerce.rfqDraft.cardHeading': 'Request items',
    'commerce.rfqDraft.clearAll': 'Clear all',
    'commerce.rfqDraft.linesLabel': 'Line items',
    'commerce.rfqDraft.estTotal': 'Estimated total',
    'commerce.rfqDraft.proposedPrice': 'Proposed price',
    'commerce.rfqDraft.lockedPricingNote': 'Our sales team will set the prices for this request. Each line shows its catalogue price — you can still change quantities and add notes.',
    'commerce.rfqDraft.noteLabel': 'Notes for sales (optional)',
    'commerce.rfqDraft.notePlaceholder': 'E.g. preferred delivery date, technical requirements…',
    'commerce.rfqDraft.noteLimit.one': 'Up to {count} character.',
    'commerce.rfqDraft.noteLimit.few': 'Up to {count} characters.',
    'commerce.rfqDraft.noteLimit.many': 'Up to {count} characters.',
    'commerce.rfqDraft.noteLimit.other': 'Up to {count} characters.',
    'commerce.rfqDraft.submit': 'Submit quote request',
    'commerce.rfqDraft.submitNotAllowed': 'Your role does not allow sending quote requests.',
    'commerce.rfqDraft.submitting': 'Submitting…',
    'commerce.rfqDraft.afterSubmitNote': 'After you submit, our sales team will prepare a quote with prices and terms.',
    'commerce.rfqDraft.errorGeneric': 'Could not submit the quote request.',
    'commerce.rfqDraft.emptySubmit': 'Empty quote request.',
    'commerce.rfqDraft.catalogPrice': 'Catalogue price',

    // ── compare
    'commerce.compare.title': 'Comparison',
    'commerce.compare.heading': 'Technical specifications compared',
    'commerce.compare.intro': 'Your selected products side by side. Differences are highlighted.',
    'commerce.compare.showOnlyDifferences': 'Show only differences',
    'commerce.compare.hideEmpty': 'Hide empty rows',
    'commerce.compare.clear': 'Clear comparison',
    'commerce.compare.removeProduct': 'Remove {name} from the comparison',
    'commerce.compare.remove': 'Remove from comparison',
    'commerce.compare.allRowsEmpty': 'Every row is empty for the selected products — turn off “Hide empty rows” to see attributes with missing values.',
    'commerce.compare.noRows': 'No attributes match the current filters.',
    'commerce.compare.actionRow': 'Action',
    'commerce.compare.productPage': 'Product page',
    'commerce.compare.pdf': 'PDF',
    'commerce.compare.copied': 'Copied',
    'commerce.compare.shareLink': 'Share link',
    'commerce.compare.empty': 'Add at least two products from the catalog to compare them side by side.',
    'commerce.compare.unexpectedError': 'Unexpected error.',
    'commerce.compare.mode.label': 'Display mode',
    'commerce.compare.mode.all': 'All attributes',
    'commerce.compare.mode.common': 'Common attributes only',
    'commerce.compare.mode.differences': 'Differences only',
    'commerce.compare.toggle.add': 'Add to comparison',
    'commerce.compare.toggle.failed': 'Could not update the comparison.',
    'commerce.compare.shared.crumb': 'Shared',
    'commerce.compare.shared.heading': 'Shared comparison',
    'commerce.compare.shared.intro': 'Read only — the author of this comparison shared this set of products with you. Display changes stay on your screen and do not affect the author’s view.',
    'commerce.compare.shared.loadFailed': 'Could not load the comparison.',
    'commerce.compare.shared.gone': 'This comparison no longer exists — its author may have deleted it.',
    'commerce.compare.shared.empty': 'This comparison is empty.',
    'commerce.compare.shared.readOnly': 'Shared view · read only',

    // ── product listings: catalog, category, toolbar, filters
    'commerce.listing.categoryNotFound': 'Category not found',
    'commerce.listing.productCount.one': '{count} product',
    'commerce.listing.productCount.few': '{count} products',
    'commerce.listing.productCount.many': '{count} products',
    'commerce.listing.productCount.other': '{count} products',
    'commerce.listing.showResults.one': 'Show {count} result',
    'commerce.listing.showResults.few': 'Show {count} results',
    'commerce.listing.showResults.many': 'Show {count} results',
    'commerce.listing.showResults.other': 'Show {count} results',
    'commerce.listing.clearFilters': 'Clear',
    'commerce.listing.activeFilters': 'Active ({count})',
    'commerce.listing.removeFilterNamed': 'Remove filter: {filter}',
    'commerce.listing.removeFilter': 'Remove filter',
    'commerce.listing.filtersUnavailable': 'The filters could not be loaded. Try again in a moment.',
    'commerce.listing.showing': 'Showing',
    'commerce.listing.noResults': '0 results',
    'commerce.listing.results.one': 'result',
    'commerce.listing.results.few': 'results',
    'commerce.listing.results.many': 'results',
    'commerce.listing.results.other': 'results',
    'commerce.listing.sort.label': 'Sort',
    'commerce.listing.sort.relevance': 'Sort: relevance',
    'commerce.listing.sort.newest': 'Newest',
    'commerce.listing.sort.nameAsc': 'Name A–Z',
    'commerce.listing.sort.nameDesc': 'Name Z–A',
    'commerce.listing.perPage.label': 'Results per page',
    'commerce.listing.perPage.option': '{count} / page',
    'commerce.listing.view.label': 'View mode',
    'commerce.listing.view.grid': 'Grid',
    'commerce.listing.view.list': 'List',
    'commerce.listing.pagination': 'Pagination',
    'commerce.listing.pageLink': 'Page {page}',
    'commerce.listing.pageSuffix': '{title} – page {page}',
    'commerce.listing.popularSelections': 'Popular selections',
    'commerce.listing.subcategories': 'Subcategories',
    'commerce.listing.subcategoriesShowAll': 'Show all ({count})',
    'commerce.listing.subcategoriesShowFewer': 'Show fewer',

    // ── product gallery
    'commerce.gallery.previous': 'Previous image',
    'commerce.gallery.next': 'Next image',
    'commerce.gallery.zoom': 'Zoom',

    // ── product cards, rows, stock, prices and the product page
    'commerce.productCard.sale': 'Sale',
    'commerce.productCard.fromPerPiece': 'from / pc.',
    'commerce.productCard.grossPrice': 'gross {amount}',
    'commerce.stock.low': 'Low: {count}',
    'commerce.stock.pieces': '{count} pcs',
    'commerce.stock.toOrder': 'Available to order',
    'commerce.price.before': 'before',
    'commerce.price.special': 'Special price',
    'commerce.quoteCta.hint': 'The price of this product is available in response to a quote request.',
    'commerce.pdp.priceToggle.label': 'Net / gross',
    'commerce.pdp.priceToggle.net': 'NET',
    'commerce.pdp.priceToggle.gross': 'GROSS',
    'commerce.pdp.notFound': 'Product not found',
    'commerce.pdp.sku': 'SKU:',
    'commerce.pdp.oneClick': 'Buy in one click',
    // Issue #3803 — under the button, for a private customer: no other page comes before the order.
    'commerce.pdp.oneClickNote': 'Places the order at once, with your saved address, delivery and payment method.',
    // Issue #3892 — what the one-click order costs, beside the button.
    'commerce.pdp.oneClickTotal': 'Total to pay, gross',
    'commerce.pdp.oneClickTotalLoading': 'Calculating the total of your order…',
    'commerce.pdp.oneClickTotalFailed': 'We couldn’t calculate the total of this order.',
    'commerce.pdp.oneClickTotalRetry': 'Calculate again',
    // Issue #359 — one-click is on for the channel, the buyer's defaults are not all set.
    'commerce.pdp.oneClickSetup': 'To buy in one click, choose your default addresses, delivery and payment method.',
    'commerce.pdp.oneClickSetupLink': 'Set ordering preferences',
    'commerce.pdp.datasheet': 'Datasheet',

    // ── quick order and shopping lists (`specs/170-organization-roles/`, FR-047, owner ruling Q2(b))
    'commerce.quickOrder.notAllowed':
      'Your role does not allow adding products to the cart or requesting quotes, so quick order is not available to you.',
    'commerce.shoppingLists.readOnlyNote': 'Your role allows viewing shopping lists but not changing them.',

    // ── file dropzone (quick order)
    'commerce.dropzone.reading': 'Reading file…',
    'commerce.dropzone.selected': 'Selected: {name}',

    // ── minimal checkout header
    'commerce.checkoutHeader.homeLabel': '{brand} — home page',
    'commerce.checkoutHeader.tagline': 'B2B · Industrial components',
    // ── issue #745: what a commerce page's `?error=` / `?reason=` code says
    // (`lib/commerce-errors.ts`). The API's sentences carry figures and names;
    // a code cannot, so these say what went wrong without them.
    'commerce.error.CART_EMPTY': 'Your cart is empty.',
    // Issue #943 — what the buyer can still do: a basket seeded from a large quote refuses every new product.
    'commerce.error.CART_LINE_CAP_EXCEEDED':
      'This cart already holds as many different products as it can, so no new product can be added. Place the order first, then add the product to your next cart. You can still change the quantities already in it.',
    'commerce.error.CART_PRODUCT_QUOTE_ONLY':
      'This product is sold on request only, so it cannot be added to the cart. Ask for a quote instead.',
    'commerce.error.CART_PRODUCT_UNPRICED': 'This product has no price, so it cannot be added to the cart.',
    'commerce.error.CART_PRODUCT_COMPOSITE':
      'This product is a set, so it cannot be added to the cart on its own. Open its product page, choose what it contains and add it there.',
    'commerce.error.PRODUCT_VARIANT_REQUIRED':
      'This product is sold in variants. Open its product page, choose a variant and add it from there.',
    'commerce.error.PRODUCT_VARIANT_NOT_FOUND':
      'The chosen variant is no longer available. Open the product page and choose another one.',
    'commerce.error.QUOTE_AWAITING_SELLER':
      'An item of this quote had no variant when it went into the cart. When the seller has set it, place the order from the quote again.',
    'commerce.error.CART_QUANTITY_INVALID': 'This quantity cannot be ordered. Change it and try again.',
    'commerce.error.LINE_QUANTITY_EXCEEDED': 'A line can hold at most 1,000,000 pieces. Lower the quantity and try again.',
    'commerce.error.DATABASE_BUSY': 'The shop is very busy right now. Try again in a moment.',
    'commerce.error.CART_PRICE_CHANGED': 'The prices in your cart have changed. Review your cart and place the order again.',
    'commerce.error.VERSION_CONFLICT.cart_busy':
      'This cart is being ordered or sent as a quote request right now. Try again in a moment.',
    'commerce.error.VERSION_CONFLICT.cart_changed':
      'Your cart changed while you were ordering. Review your cart and place the order again.',
    'commerce.error.VERSION_CONFLICT.cart_ordered':
      'The order from this cart has already been placed. You will find it in your orders.',
    'commerce.error.VERSION_CONFLICT.checkout_busy':
      'The shop is very busy right now. Nothing was ordered or sent, and nothing was charged. Try again in a moment.',
    'commerce.error.VERSION_CONFLICT.cart_organization_changed':
      'Your organization changed while you were ordering. Review your cart and place the order again.',
    'commerce.error.ORDER_CURRENCY_MISMATCH': 'The basket prices and delivery method must use one currency. Review the basket; if its prices match, choose a delivery method in that currency.',
    'commerce.error.ORDER_CURRENCY_MISMATCH.payment_surcharge_currency_mismatch': 'The selected payment method no longer matches this shop’s currency. Go back to checkout and choose another available payment method.',
    'commerce.error.CART_APPROVAL_NOT_REQUIRED':
      'This cart needs no approval, so it does not have to be sent. Place the order directly.',
    'commerce.error.CART_APPROVAL_ALREADY_SUBMITTED': 'This cart has already been sent for approval.',
    'commerce.error.PRODUCT_NOT_FOUND': 'This product is no longer available.',
    'commerce.error.PRODUCT_BELOW_MINIMUM_QUANTITY':
      'A product is below its minimum order quantity. Increase the quantity and try again.',
    'commerce.error.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY':
      'A product must be ordered in more packaging units. Increase the quantity and try again.',
    'commerce.error.STOCK_UNAVAILABLE':
      'A product is not available in the quantity ordered. Reduce the quantity or remove the product from the order.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED':
      'This cart must be approved in your organization before the order can be placed.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_coupon_dropped':
      "A coupon on this cart no longer applies, so the amount to pay no longer includes its discount. The cart is back with your organization's approver; you can place the order once it is approved again.",
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_not_submitted':
      'Your role requires approval of this cart before it can be ordered. Send it for approval first; a cart changed after it was approved must be sent again.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_pending':
      'This cart is awaiting approval by an approver in your organization. You can place the order once it is approved.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_rejected':
      'This cart was rejected by an approver in your organization, so it cannot be ordered.',
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE':
      'The selected delivery method is not available for this order. Choose another delivery method.',
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_allowed_for_organization':
      'The selected delivery method is not available to this organization. Choose another delivery method.',
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_in_sales_channel':
      'The selected delivery method is not offered in this store. Choose another delivery method.',
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE':
      'The selected payment method is not available for this order. Choose another payment method.',
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_allowed_for_organization':
      'The selected payment method is not available to this organization. Choose another payment method.',
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_in_sales_channel':
      'The selected payment method is not offered in this store. Choose another payment method.',
    'commerce.error.ORDER_SALES_CHANNEL_MISMATCH':
      'Your cart belongs to a different store. Open the cart in this store and place the order again.',
    'commerce.error.ORDER_SALES_CHANNEL_NOT_ALLOWED':
      'Your organization cannot order in this store. Shop in one of your organization’s stores.',
    'commerce.error.ORDER_BELOW_MINIMUM_VALUE': 'The value of the order is below the minimum order value of this store.',
    'commerce.error.LIMIT_INSUFFICIENT':
      'The available credit limit does not cover this order. Reduce the order or choose a different payment method.',
    // Issue #791 — the same refusals with the figures a URL carries beside the code, validated on read.
    'commerce.errorFigures.LIMIT_INSUFFICIENT':
      'The available credit limit ({available}) does not cover this order ({total}). Reduce the order or choose a different payment method.',
    'commerce.errorFigures.ORDER_BELOW_MINIMUM_VALUE':
      'The value of the order ({subtotal}) is below the minimum order value of this store ({minimum}).',
    'commerce.errorFigures.ORDER_TOTAL_INCREASED':
      'The order now costs {total}, more than the checkout showed, so it was not placed. Check the summary and place it again if the new price is right for you.',
    'commerce.errorFigures.PRODUCT_VARIANT_REQUIRED':
      'Product {sku} is sold in variants. Open its product page, choose a variant and add it from there.',
    'commerce.errorFigures.STOCK_UNAVAILABLE':
      'Product {sku} is not available in the quantity ordered. Reduce the quantity or remove the product from the order.',
    'commerce.errorFigures.PRODUCT_VARIANT_NOT_FOUND':
      'The chosen variant of product {sku} is no longer available. Open the product page and choose another one.',
    'commerce.errorFigures.PROMOTION_USAGE_LIMIT_REACHED':
      'A promotion in your cart has reached its usage limit, so the order was not placed. The order now costs {total}. You can place it again at this price.',
    'commerce.errorFigures.PRODUCT_BELOW_MINIMUM_QUANTITY':
      'A product is below its minimum order quantity ({count} pcs). Increase the quantity and try again.',
    'commerce.errorFigures.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY':
      'A product must be ordered in more packaging units (minimum: {count}). Increase the quantity and try again.',
    'commerce.error.CREDIT_LIMIT_NOT_GRANTED':
      'Your organization has no credit limit. Choose a different payment method.',
    'commerce.error.CURRENCY_MISMATCH':
      'The credit limit is held in a different currency than this order. Pay with another method, or ask your account manager for a credit limit in this currency.',
    'commerce.error.ADDRESS_NOT_OWNED':
      'That address does not belong to your organization. Choose one of your organization’s saved addresses, or add a new one.',
    'commerce.error.ORDER_BILLING_TAX_ID_INVALID':
      'Check the tax ID: the last digit does not match. Go back to checkout and correct the billing tax ID.',
    'commerce.error.ORGANIZATION_SUSPENDED':
      'This organization is not active, so orders cannot be placed. Contact your sales representative to have it reactivated.',
    'commerce.error.QUOTE_VALIDITY_ENDED':
      'The accepted quote is no longer valid — its validity period has ended. Ask your sales representative for a new quote before ordering.',
    'commerce.error.QUOTE_VALIDITY_ENDED.lapsed':
      'The quote these prices were agreed on has expired, so the cart cannot be ordered at them. Ask your sales representative for a new quote, or remove the quoted items from your cart.',
    'commerce.error.QUOTE_VALIDITY_ENDED.withdrawn':
      'The quote these prices were agreed on is no longer in force, so the cart cannot be ordered at them. Ask your sales representative for a new quote, or remove the quoted items from your cart.',
    'commerce.error.QUOTE_VALIDITY_ENDED.unavailable':
      'Prices agreed on a quote cannot be confirmed at the moment, so the cart cannot be ordered at them. Remove the quoted items from your cart to order at current prices.',
    // `specs/219-quote-base-document/` (FR-054) — placement refused: a newer quote replaced this one.
    'commerce.error.QUOTE_VALIDITY_ENDED.superseded':
      'The quote these prices were agreed on was replaced by a newer one, so the cart cannot be ordered at them. Order from the newer quote, or remove the quoted items from your cart.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE':
      'This order comes from a quote that names its payer, and it can only be paid by that payer. Contact your sales representative.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.not_usable':
      'The payer named on the quote can no longer pay for this order, so it cannot be placed. Contact your sales representative.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.not_permitted':
      'The quote names another company as the payer, and your role does not allow ordering with a payer. Ask a person in your organization whose role allows it.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.choose_in_cart':
      'The quote names a different payer than your cart. In the cart, choose who you are buying for as the quote says, then go to checkout again.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.mismatch':
      'This order comes from a quote and must be paid by the payer named on it. Reload the checkout and try again.',
    'commerce.error.ORGANIZATION_PERMISSION_REQUIRED':
      'Your role does not allow this. Ask an administrator of your organization for this permission.',
    'commerce.error.ORDER_COUPON_REMOVED':
      'The coupon on your cart no longer applies and was removed, so the order was not placed.',
    'commerce.error.ORDER_TOTAL_INCREASED':
      'The price of the order went up while you were ordering, so it was not placed. Check the summary and place it again.',
    'commerce.error.PROMOTION_USAGE_LIMIT_REACHED':
      'A promotion in your cart has reached its usage limit, so the order was not placed. Go back to your cart to see the current price.',
    'commerce.error.ONE_CLICK_UNAVAILABLE': 'One-click buy is not available for this product right now.',
    'commerce.error.ONE_CLICK_UNAVAILABLE.setting_disabled':
      'One-click buy is switched off in this store. Add the product to the cart and place the order from there.',
    'commerce.error.ONE_CLICK_UNAVAILABLE.missing_defaults':
      'One-click buy needs your default addresses, delivery method and payment method. Set them in your account, or add the product to the cart and place the order from there.',
    'commerce.error.VALIDATION_FAILED.too_many_items': 'Too many lines to build at once. Split the list and build it in parts.',
    // Issue #943 — a quote request past its size limit (413).
    'commerce.error.QUOTE_REQUEST_TOO_LARGE':
      'This quote request is too large to send. Shorten the notes, or split it into several quote requests.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE': 'The file is too large to import. Split the list into smaller files and import them one by one.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.file_bytes':
      'The file is larger than the import accepts. Split the list into smaller files and import them one by one.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.expanded_bytes':
      'The workbook holds more data than the import reads. Copy only the SKUs and quantities into a new file and import that.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.rows':
      'The sheet has more rows than the import reads. Split the list into smaller files and import them one by one.',
    'commerce.cart.error.FAILED': 'Something went wrong with your cart. Please try again.',
  },
  'pl-PL': {
    // ── shared by the commerce screens
    'commerce.common.breadcrumb': 'Ścieżka nawigacji',
    'commerce.common.browseCatalog': 'Przejdź do katalogu',
    'commerce.common.continueShopping': 'Kontynuuj zakupy',
    'commerce.common.summary': 'Podsumowanie',
    'commerce.common.net': 'netto',
    'commerce.common.gross': 'brutto',
    'commerce.common.remove': 'Usuń',
    'commerce.common.priceOnRequest': 'Cena na zapytanie',
    'commerce.common.lineTotal': 'Wartość pozycji',
    'commerce.common.subtotal': 'Suma częściowa',
    'commerce.common.discount': 'Rabat',
    'commerce.common.discountWithCode': 'Rabat ({code})',
    'commerce.common.discountWithCodeGross': 'Rabat ({code}, {amount} brutto)',
    'commerce.common.total': 'Razem',
    'commerce.common.submitForApproval': 'Zgłoś do akceptacji',
    'commerce.common.loading': 'Wczytywanie…',
    'commerce.common.close': 'Zamknij',
    'commerce.common.pieceUnit': 'szt.',

    // ── cart page
    'commerce.cart.heading': 'Twój koszyk',
    'commerce.cart.subheading.one': '{count} pozycja gotowa do kasy.',
    'commerce.cart.subheading.few': '{count} pozycje gotowe do kasy.',
    'commerce.cart.subheading.many': '{count} pozycji gotowych do kasy.',
    'commerce.cart.subheading.other': '{count} pozycji gotowych do kasy.',
    // Issue #751 — the subheading follows the approval state.
    'commerce.cart.subheadingSubmit.one': '{count} pozycja wymaga akceptacji przed przejściem do kasy.',
    'commerce.cart.subheadingSubmit.few': '{count} pozycje wymagają akceptacji przed przejściem do kasy.',
    'commerce.cart.subheadingSubmit.many': '{count} pozycji wymaga akceptacji przed przejściem do kasy.',
    'commerce.cart.subheadingSubmit.other': '{count} pozycji wymaga akceptacji przed przejściem do kasy.',
    'commerce.cart.subheadingAwaiting.one': '{count} pozycja oczekuje na akceptację.',
    'commerce.cart.subheadingAwaiting.few': '{count} pozycje oczekują na akceptację.',
    'commerce.cart.subheadingAwaiting.many': '{count} pozycji oczekuje na akceptację.',
    'commerce.cart.subheadingAwaiting.other': '{count} pozycji oczekuje na akceptację.',
    'commerce.cart.subheadingBlocked.one': '{count} pozycja w koszyku.',
    'commerce.cart.subheadingBlocked.few': '{count} pozycje w koszyku.',
    'commerce.cart.subheadingBlocked.many': '{count} pozycji w koszyku.',
    'commerce.cart.subheadingBlocked.other': '{count} pozycji w koszyku.',
    'commerce.cart.empty': 'Twój koszyk jest pusty.',
    'commerce.cart.unavailable.heading': 'Koszyk jest niedostępny',
    'commerce.cart.unavailable.body':
      'Zakupy online są w tej chwili wyłączone w tym sklepie. Katalog produktów pozostaje dostępny.',
    'commerce.cart.taxesNote': 'Podatki i koszty dostawy zostaną naliczone w następnym kroku.',
    'commerce.cart.deliveryNote': 'Koszty dostawy zostaną naliczone w następnym kroku.',
    'commerce.cart.line.unitPrice': 'Cena jednostkowa',
    'commerce.cart.line.saveToList': 'Zapisz na liście',
    'commerce.cart.line.update': 'Zaktualizuj',
    'commerce.cart.line.saving': 'Zapisywanie…',
    'commerce.cart.line.saved': 'Zapisano',
    'commerce.cart.line.unavailable.outOfStock': 'Brak na stanie. Usuń tę pozycję, aby złożyć zamówienie.',
    'commerce.cart.line.unavailable.insufficientStock':
      'Produkt nie jest dostępny w tej ilości. Zmniejsz ilość, aby złożyć zamówienie.',
    'commerce.cart.line.unavailable.insufficientStockCount':
      'Teraz możesz zamówić najwyżej {count} szt. Zmniejsz ilość, aby złożyć zamówienie.',
    'commerce.cart.line.unavailable.notPurchasable': 'Produkt nie jest już dostępny.',
    'commerce.cart.line.unavailable.noPriceInCustomerList': 'Brak ceny dla Twojego konta.',
    'commerce.cart.line.unavailable.variantRequired':
      'Ten produkt ma warianty, a w tej pozycji żadnego nie wybrano. Wybierz wariant na stronie produktu, a potem usuń tę pozycję.',
    'commerce.cart.line.unavailable.variantUnavailable':
      'Wybrany wariant nie jest już dostępny. Wybierz inny na stronie produktu, a potem usuń tę pozycję.',
    'commerce.cart.line.unavailable.noVariants':
      'Ten produkt nie ma teraz żadnego wariantu w sprzedaży. Usuń tę pozycję, aby złożyć zamówienie.',
    'commerce.cart.line.unavailable.awaitingSeller':
      'Sprzedawca musi uzupełnić ofertę, z której pochodzi ta pozycja. Usuń ją i zamów z oferty ponownie, gdy będzie kompletna.',
    'commerce.cart.line.unavailable.chooseVariant': 'Wybierz wariant',
    'commerce.cart.totals.subtotal.one': 'Suma ({count} pozycja)',
    'commerce.cart.totals.subtotal.few': 'Suma ({count} pozycje)',
    'commerce.cart.totals.subtotal.many': 'Suma ({count} pozycji)',
    'commerce.cart.totals.subtotal.other': 'Suma ({count} pozycji)',
    'commerce.cart.totals.delivery': 'Dostawa',
    'commerce.cart.totals.deliveryValue': 'naliczana w kasie',
    'commerce.cart.coupon.label': 'Kupon rabatowy',
    'commerce.cart.coupon.placeholder': 'KOD-KUPONU',
    'commerce.cart.coupon.active': 'aktywny',
    'commerce.cart.coupon.autoDropped': 'Kupon {code} nie obowiązuje już dla tego koszyka i został usunięty.',
    'commerce.cart.coupon.rejected.invalidCode': 'Nieprawidłowy kod kuponu.',
    'commerce.cart.coupon.rejected.expired': 'Kod kuponu wygasł.',
    'commerce.cart.coupon.rejected.belowMinSpendAmount': 'Dodaj produkty za jeszcze {amount}, aby odblokować ten kupon.',
    'commerce.cart.coupon.rejected.belowMinSpend': 'Dodaj więcej produktów, aby odblokować ten kupon.',
    'commerce.cart.coupon.rejected.wrongChannel': 'Ten kupon nie obowiązuje w tym kanale sprzedaży.',
    'commerce.cart.coupon.rejected.wrongCustomerGroup': 'Ten kupon nie jest dostępny dla Twojej grupy klientów.',
    'commerce.cart.coupon.rejected.wrongOrganization': 'Ten kupon nie jest dostępny dla Twojej organizacji.',
    'commerce.cart.coupon.rejected.usageLimitReached': 'Ten kupon został już wykorzystany maksymalną liczbę razy.',
    'commerce.cart.coupon.rejected.formatInvalid':
      "Kody kuponów mogą zawierać tylko wielkie litery, cyfry oraz znaki '-' i '_'.",
    'commerce.cart.coupon.rejected.generic': 'Nie udało się zastosować kuponu.',
    'commerce.cart.convert.label': 'Zamień na zapytanie ofertowe',
    'commerce.cart.convert.hint': 'Wyślij ten koszyk do działu sprzedaży jako zapytanie ofertowe.',
    'commerce.cart.dropped.heading': 'Niektóre pozycje zostały pominięte',
    'commerce.cart.dropped.intro': 'Następujące produkty nie zostały dodane, ponieważ:',
    'commerce.cart.dropped.reason.notPurchasable': 'produkt jest niedostępny',
    'commerce.cart.dropped.reason.outOfStock': 'brak na stanie',
    'commerce.cart.dropped.reason.noPriceInCustomerList': 'brak ceny dla Twojego konta',
    'commerce.cart.dropped.reason.compositeProduct': 'to zestaw, dodaj go ze strony produktu',
    'commerce.cart.dropped.reason.variantRequired': 'produkt ma warianty, wybierz jeden na jego stronie',
    'commerce.cart.dropped.reason.variantUnavailable': 'wybrany wariant nie jest już dostępny',
    'commerce.cart.dropped.reason.removedByConversion': 'pominięto podczas konwersji',
    'commerce.cart.approval.pending': 'Twój koszyk oczekuje na akceptację w Twojej organizacji.',
    'commerce.cart.approval.couponDropped':
      'Kupon {code} już nie obowiązuje, więc kwota do zapłaty nie uwzględnia już jego rabatu. Koszyk wrócił do osoby zatwierdzającej w Twojej organizacji.',
    'commerce.cart.approval.approvedChange': 'Jeśli go zmienisz, akceptacja zostanie wycofana i trzeba będzie wysłać go ponownie.',
    'commerce.cart.approval.changed':
      'Twój koszyk zmienił się po akceptacji, więc akceptacja została wycofana. Wyślij go do akceptacji ponownie.',
    'commerce.cart.approval.pricesUpdated':
      'Ceny w Twoim koszyku zmieniły się po akceptacji. Koszyk wrócił do osoby zatwierdzającej w Twojej organizacji.',
    'commerce.cart.approval.approved': 'Twój koszyk został zaakceptowany i jest gotowy do realizacji.',
    'commerce.cart.approval.rejected': 'Twój koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji.',
    'commerce.cart.approval.rejectedWithReason':
      'Twój koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji. Powód: {reason}',
    'commerce.cart.approval.submissionRequired': 'Twoja rola wymaga akceptacji koszyka przed realizacją zamówienia.',
    'commerce.cart.approval.limit': 'Koszyki do {amount} netto nie wymagają akceptacji.',
    'commerce.cart.approval.previousRejected':
      'Twój poprzedni koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji.',
    'commerce.cart.approval.previousRejectedWithReason':
      'Twój poprzedni koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji. Powód: {reason}',
    'commerce.cart.approval.previousRejectedRestored':
      'Jego pozycje zostały przywrócone do tego koszyka, więc możesz go poprawić i wysłać ponownie.',
    'commerce.cart.readOnlyNote': 'Twoja rola nie pozwala zmieniać koszyka. Możesz go przeglądać i zamówić.',
    'commerce.cart.previousOrganization.carried':
      'Zmieniła się Twoja organizacja. Produkty z koszyka przenieśliśmy; obowiązują dla nich ceny i dostępność nowej organizacji.',
    'commerce.cart.previousOrganization.nothingCarried':
      'Zmieniła się Twoja organizacja. Produktów z poprzedniego koszyka nie można w niej kupić.',
    'commerce.cart.previousOrganization.quote':
      'Zmieniła się Twoja organizacja. Poprzedni koszyk powstał z oferty dla poprzedniej organizacji, dlatego nie został przeniesiony.',
    'commerce.cart.previousOrganization.creationNotAllowed':
      'Zmieniła się Twoja organizacja. Twoja rola w nowej organizacji nie pozwala tworzyć koszyków, dlatego produkty z poprzedniego koszyka nie zostały przeniesione.',
    'commerce.cart.upsells.heading': 'Możesz też potrzebować',
    'commerce.cart.banner.qrCreated': 'Twój koszyk został wysłany do działu sprzedaży jako nowe zapytanie ofertowe.',
    'commerce.cart.banner.listAdded': 'Pozycja została zapisana na liście „{list}”.',
    'commerce.cart.cta.checkout': 'Przejdź do kasy',
    'commerce.cart.cta.awaitingApproval': 'Oczekuje na akceptację',
    'commerce.cart.cta.blockedByOrganization': 'Kasa niedostępna',
    'commerce.cart.error.signInToSave': 'Zaloguj się, aby zapisać pozycję na liście.',
    'commerce.cart.error.noShoppingList': 'Nie masz jeszcze listy zakupów. Utwórz ją w menu konta.',
    'commerce.cart.error.saveToListFailed': 'Nie udało się zapisać pozycji na liście.',
    'commerce.cart.error.applyCouponFailed': 'Nie udało się zastosować kuponu.',
    'commerce.cart.error.convertFailed': 'Nie udało się zamienić koszyka na zapytanie ofertowe.',

    // ── checkout page
    'commerce.checkout.heading': 'Kasa',
    'commerce.checkout.empty': 'Twój koszyk jest pusty — dodaj produkt, zanim przejdziesz do kasy.',
    'commerce.checkout.note': 'Uwagi dla sprzedawcy (opcjonalnie)',
    'commerce.checkout.creditExceeded': 'Wartość koszyka ({total}) przekracza dostępny limit kredytowy, więc nie zapłacisz za niego z limitu. Aby to zrobić, zmniejsz wartość koszyka lub skontaktuj się z obsługą w sprawie podwyższenia limitu.',
    'commerce.checkout.review': 'Przegląd zamówienia',
    'order.totals.products': 'Produkty',
    'order.totals.discountNetWithCode': 'Rabat netto ({code}, {amount} brutto)',
    'order.totals.delivery': 'Dostawa',
    'order.totals.surcharge': 'Dopłata za płatność',
    'order.totals.vat': 'VAT{rate}',
    'order.totals.includingVat': 'w tym VAT{rate}',
    'commerce.checkout.subtotalNet': 'Suma częściowa netto',
    'commerce.checkout.netTotal': 'Razem netto',
    'commerce.checkout.lineAmountNet': '{amount} netto',
    'commerce.checkout.lineAmountGross': '{amount} brutto',
    'commerce.checkout.quantity': 'x {count}',
    'commerce.checkout.backToCart': 'Wróć do koszyka',
    'commerce.checkout.currencyDelivery': 'Wybierz metodę dostawy w walucie sklepu ({currency}).',
    'commerce.checkout.currencyMixed': 'Koszyk zawiera ceny w różnych walutach. Wszystkie ceny muszą być w aktualnej walucie sklepu ({currency}). Sprawdź koszyk przed złożeniem zamówienia.',
    'commerce.checkout.currencyOffDefault': 'Tego koszyka nie można zamówić w aktualnej walucie sklepu ({currency}). Skontaktuj się ze sprzedawcą.',
    'commerce.checkout.previewChecking': 'Sprawdzamy kwoty zamówienia…',
    'commerce.checkout.estimatedTotal': 'Szacunkowa kwota do zapłaty',
    'commerce.checkout.estimatedTotalTax': 'Podatek może się zmienić po uwzględnieniu nowego adresu rozliczeniowego.',
    'commerce.checkout.previewUnavailable': 'Nie udało się pokazać kwot zamówienia. Możesz mimo to złożyć zamówienie: kwoty zostaną wtedy sprawdzone ponownie.',
    'commerce.checkout.currencyNoDelivery': 'Brak metody dostawy w walucie tego koszyka. Skontaktuj się ze sklepem, aby złożyć zamówienie.',
    'commerce.checkout.currencyPreviewMismatch': 'Wybrana metoda dostawy nie odpowiada już walucie koszyka. Wybierz inną dostępną metodę.',
    'commerce.checkout.currencyPaymentChanged': 'Wybrana metoda płatności nie odpowiada już walucie sklepu. Skorzystaj z innej dostępnej metody płatności.',
    'commerce.checkout.currencyPaymentRefresh': 'Wybrana metoda płatności nie odpowiada już walucie sklepu. Odśwież stronę, aby sprawdzić aktualne metody płatności.',
    // Issue #3642 — checkout reopened after a refused order, with what the buyer chose kept.
    'commerce.checkout.draft.deliveryMethodGone': 'Metoda dostawy {name} nie jest już dostępna. Zaznaczono inną, sprawdź ją.',
    'commerce.checkout.draft.paymentMethodGone': 'Metoda płatności {name} nie jest już dostępna. Zaznaczono inną, sprawdź ją.',
    'commerce.checkout.draft.payerGone': 'Płatnik {name} nie jest już dostępny. Zaznaczono Twoją organizację, sprawdź to.',
    'commerce.checkout.draft.deliveryAddressGone': 'Wybrany adres dostawy nie jest już dostępny. Zaznaczono inny, sprawdź go.',
    'commerce.checkout.draft.billingAddressGone': 'Wybrany adres rozliczeniowy nie jest już dostępny. Zaznaczono inny, sprawdź go.',
    'commerce.checkout.draft.deliveryPointGone': 'Nie udało się zachować punktu odbioru {name}, ponieważ jego metoda dostawy nie jest już dostępna. Sprawdź metodę dostawy i wybierz punkt odbioru ponownie.',
    'commerce.checkout.draft.deliveryPoint': 'Punkt odbioru: {name}',
    'commerce.checkout.placeOrder': 'Złóż zamówienie',
    'commerce.order.withDutyToPay': 'Zamawiam z obowiązkiem zapłaty',
    'commerce.checkout.placingOrder': 'Składanie zamówienia…',
    'commerce.checkout.placeFailed': 'Nie udało się złożyć zamówienia.',
    'commerce.checkout.coupon.expired': 'Ten kupon wygasł.',
    'commerce.checkout.coupon.belowMinSpend': 'Wartość koszyka nie osiąga minimalnej kwoty wymaganej dla tego kuponu.',
    'commerce.checkout.coupon.notAvailable': 'Ten kupon nie jest dostępny dla Twojego konta.',
    'commerce.checkout.coupon.generic': 'Nie udało się zastosować tego kuponu.',
    'commerce.checkout.couponRemoved.named':
      'Kupon {code} już nie obowiązuje i został usunięty z koszyka, więc zamówienie nie zostało złożone.',
    'commerce.checkout.couponRemoved.total': 'Zamówienie kosztuje teraz {total}. Możesz je złożyć ponownie w tej cenie.',
    'commerce.checkout.paymentMethod': 'Metoda płatności',
    'commerce.checkout.orderingUnavailable': 'Składanie zamówień jest obecnie niedostępne.',

    // ── quote-request draft
    'commerce.rfqDraft.heading': 'Zapytanie ofertowe',
    'commerce.rfqDraft.subheading.one': '{count} produkt w zapytaniu.',
    'commerce.rfqDraft.subheading.few': '{count} produkty w zapytaniu.',
    'commerce.rfqDraft.subheading.many': '{count} produktów w zapytaniu.',
    'commerce.rfqDraft.subheading.other': '{count} produktu w zapytaniu.',
    'commerce.rfqDraft.empty': 'Twoje zapytanie ofertowe jest puste.',
    'commerce.rfqDraft.myRequests': 'Moje zapytania',
    'commerce.rfqDraft.cardHeading': 'Pozycje zapytania',
    'commerce.rfqDraft.clearAll': 'Wyczyść wszystko',
    'commerce.rfqDraft.linesLabel': 'Liczba pozycji',
    'commerce.rfqDraft.estTotal': 'Szacowana wartość',
    'commerce.rfqDraft.proposedPrice': 'Proponowana cena',
    'commerce.rfqDraft.lockedPricingNote': 'Ceny w tym zapytaniu ustali dział sprzedaży. Przy pozycjach widzisz cenę katalogową — możesz zmienić ilości i dodać uwagi.',
    'commerce.rfqDraft.noteLabel': 'Uwagi do zapytania (opcjonalnie)',
    'commerce.rfqDraft.notePlaceholder': 'Np. preferowany termin dostawy, wymagania techniczne…',
    'commerce.rfqDraft.noteLimit.one': 'Maksymalnie {count} znak.',
    'commerce.rfqDraft.noteLimit.few': 'Maksymalnie {count} znaki.',
    'commerce.rfqDraft.noteLimit.many': 'Maksymalnie {count} znaków.',
    'commerce.rfqDraft.noteLimit.other': 'Maksymalnie {count} znaku.',
    'commerce.rfqDraft.submit': 'Złóż zapytanie ofertowe',
    'commerce.rfqDraft.submitNotAllowed': 'Twoja rola nie pozwala wysyłać zapytań ofertowych.',
    'commerce.rfqDraft.submitting': 'Wysyłanie…',
    'commerce.rfqDraft.afterSubmitNote': 'Po złożeniu zapytania dział sprzedaży przygotuje ofertę z cenami i warunkami.',
    'commerce.rfqDraft.errorGeneric': 'Nie udało się złożyć zapytania ofertowego.',
    'commerce.rfqDraft.emptySubmit': 'Zapytanie ofertowe jest puste.',
    'commerce.rfqDraft.catalogPrice': 'Cena katalogowa',

    // ── compare
    'commerce.compare.title': 'Porównanie',
    'commerce.compare.heading': 'Porównanie parametrów technicznych',
    'commerce.compare.intro': 'Zestawienie wybranych produktów. Różnice są podświetlone.',
    'commerce.compare.showOnlyDifferences': 'Pokaż tylko różnice',
    'commerce.compare.hideEmpty': 'Ukryj puste wiersze',
    'commerce.compare.clear': 'Wyczyść porównanie',
    'commerce.compare.removeProduct': 'Usuń {name} z porównania',
    'commerce.compare.remove': 'Usuń z porównania',
    'commerce.compare.allRowsEmpty': 'Wszystkie wiersze są puste dla wybranych produktów — wyłącz „Ukryj puste wiersze”, aby zobaczyć atrybuty z brakującymi wartościami.',
    'commerce.compare.noRows': 'Brak atrybutów spełniających aktualne filtry.',
    'commerce.compare.actionRow': 'Akcja',
    'commerce.compare.productPage': 'Karta produktu',
    'commerce.compare.pdf': 'PDF',
    'commerce.compare.copied': 'Skopiowano',
    'commerce.compare.shareLink': 'Udostępnij link',
    'commerce.compare.empty': 'Dodaj co najmniej dwa produkty z katalogu, aby porównać je obok siebie.',
    'commerce.compare.unexpectedError': 'Nieoczekiwany błąd.',
    'commerce.compare.mode.label': 'Tryb wyświetlania',
    'commerce.compare.mode.all': 'Wszystkie atrybuty',
    'commerce.compare.mode.common': 'Tylko wspólne atrybuty',
    'commerce.compare.mode.differences': 'Tylko różnice',
    'commerce.compare.toggle.add': 'Dodaj do porównania',
    'commerce.compare.toggle.failed': 'Nie udało się zaktualizować porównania.',
    'commerce.compare.shared.crumb': 'Udostępnione',
    'commerce.compare.shared.heading': 'Udostępnione porównanie',
    'commerce.compare.shared.intro': 'Tylko do odczytu — autor porównania udostępnił Ci ten zestaw produktów. Zmiany trybu wyświetlania są lokalne i nie wpływają na widok autora.',
    'commerce.compare.shared.loadFailed': 'Nie udało się wczytać porównania.',
    'commerce.compare.shared.gone': 'To porównanie już nie istnieje — autor mógł je usunąć.',
    'commerce.compare.shared.empty': 'To porównanie jest puste.',
    'commerce.compare.shared.readOnly': 'Widok udostępniony · tylko do odczytu',

    // ── product listings: catalog, category, toolbar, filters
    'commerce.listing.categoryNotFound': 'Nie znaleziono kategorii',
    'commerce.listing.productCount.one': '{count} produkt',
    'commerce.listing.productCount.few': '{count} produkty',
    'commerce.listing.productCount.many': '{count} produktów',
    'commerce.listing.productCount.other': '{count} produktu',
    'commerce.listing.showResults.one': 'Pokaż {count} wynik',
    'commerce.listing.showResults.few': 'Pokaż {count} wyniki',
    'commerce.listing.showResults.many': 'Pokaż {count} wyników',
    'commerce.listing.showResults.other': 'Pokaż {count} wyniku',
    'commerce.listing.clearFilters': 'Wyczyść',
    'commerce.listing.activeFilters': 'Aktywne ({count})',
    'commerce.listing.removeFilterNamed': 'Usuń filtr: {filter}',
    'commerce.listing.removeFilter': 'Usuń filtr',
    'commerce.listing.filtersUnavailable': 'Nie udało się wczytać filtrów. Spróbuj ponownie za chwilę.',
    'commerce.listing.showing': 'Wyświetlono',
    'commerce.listing.noResults': '0 wyników',
    'commerce.listing.results.one': 'wynik',
    'commerce.listing.results.few': 'wyniki',
    'commerce.listing.results.many': 'wyników',
    'commerce.listing.results.other': 'wyniku',
    'commerce.listing.sort.label': 'Sortuj',
    'commerce.listing.sort.relevance': 'Sortuj: trafność',
    'commerce.listing.sort.newest': 'Najnowsze',
    'commerce.listing.sort.nameAsc': 'Nazwa A–Z',
    'commerce.listing.sort.nameDesc': 'Nazwa Z–A',
    'commerce.listing.perPage.label': 'Wyników na stronę',
    'commerce.listing.perPage.option': '{count} / strona',
    'commerce.listing.view.label': 'Tryb widoku',
    'commerce.listing.view.grid': 'Siatka',
    'commerce.listing.view.list': 'Lista',
    'commerce.listing.pagination': 'Stronicowanie',
    'commerce.listing.pageLink': 'Strona {page}',
    'commerce.listing.pageSuffix': '{title} – strona {page}',
    'commerce.listing.popularSelections': 'Popularne wybory',
    'commerce.listing.subcategories': 'Podkategorie',
    'commerce.listing.subcategoriesShowAll': 'Pokaż wszystkie ({count})',
    'commerce.listing.subcategoriesShowFewer': 'Pokaż mniej',

    // ── product gallery
    'commerce.gallery.previous': 'Poprzednie zdjęcie',
    'commerce.gallery.next': 'Następne zdjęcie',
    'commerce.gallery.zoom': 'Powiększ',

    // ── product cards, rows, stock, prices and the product page
    'commerce.productCard.sale': 'Promocja',
    'commerce.productCard.fromPerPiece': 'od / szt.',
    'commerce.productCard.grossPrice': 'brutto {amount}',
    'commerce.stock.low': 'Mało: {count}',
    'commerce.stock.pieces': '{count} szt.',
    'commerce.stock.toOrder': 'Na zamówienie',
    'commerce.price.before': 'wcześniej',
    'commerce.price.special': 'Cena promocyjna',
    'commerce.quoteCta.hint': 'Cena tego produktu jest dostępna w odpowiedzi na zapytanie ofertowe.',
    'commerce.pdp.priceToggle.label': 'Netto / brutto',
    'commerce.pdp.priceToggle.net': 'NETTO',
    'commerce.pdp.priceToggle.gross': 'BRUTTO',
    'commerce.pdp.notFound': 'Nie znaleziono produktu',
    'commerce.pdp.sku': 'Kod:',
    'commerce.pdp.oneClick': 'Kup jednym kliknięciem',
    'commerce.pdp.oneClickNote': 'Składa zamówienie od razu, z zapisanym adresem, dostawą i metodą płatności.',
    'commerce.pdp.oneClickTotal': 'Razem do zapłaty brutto',
    'commerce.pdp.oneClickTotalLoading': 'Obliczamy kwotę zamówienia…',
    'commerce.pdp.oneClickTotalFailed': 'Nie udało się obliczyć kwoty tego zamówienia.',
    'commerce.pdp.oneClickTotalRetry': 'Oblicz ponownie',
    'commerce.pdp.oneClickSetup': 'Aby kupować jednym kliknięciem, wybierz domyślne adresy, metodę dostawy i płatności.',
    'commerce.pdp.oneClickSetupLink': 'Ustaw preferencje zamówień',
    'commerce.pdp.datasheet': 'Karta katalogowa',

    // ── quick order and shopping lists (`specs/170-organization-roles/`, FR-047, owner ruling Q2(b))
    'commerce.quickOrder.notAllowed':
      'Twoja rola nie pozwala dodawać produktów do koszyka ani wysyłać zapytań ofertowych, dlatego szybkie zamówienie jest dla Ciebie niedostępne.',
    'commerce.shoppingLists.readOnlyNote': 'Twoja rola pozwala przeglądać listy zakupów, ale nie pozwala ich zmieniać.',

    // ── file dropzone (quick order)
    'commerce.dropzone.reading': 'Wczytywanie pliku…',
    'commerce.dropzone.selected': 'Wybrano: {name}',

    // ── minimal checkout header
    'commerce.checkoutHeader.homeLabel': '{brand} — strona główna',
    'commerce.checkoutHeader.tagline': 'B2B · Komponenty przemysłowe',
    // ── issue #745
    'commerce.error.CART_EMPTY': 'Twój koszyk jest pusty.',
    'commerce.error.CART_LINE_CAP_EXCEEDED':
      'Ten koszyk zawiera już tyle różnych produktów, ile może pomieścić, więc nie można dodać nowego produktu. Najpierw złóż zamówienie, a potem dodaj produkt do następnego koszyka. Ilości produktów, które już są w koszyku, nadal można zmieniać.',
    'commerce.error.CART_PRODUCT_QUOTE_ONLY':
      'Ten produkt jest sprzedawany wyłącznie na zapytanie, dlatego nie można dodać go do koszyka. Wyślij zapytanie ofertowe.',
    'commerce.error.CART_PRODUCT_UNPRICED': 'Ten produkt nie ma ceny, dlatego nie można dodać go do koszyka.',
    'commerce.error.CART_PRODUCT_COMPOSITE':
      'Ten produkt jest zestawem, dlatego nie można dodać do koszyka jego samego. Otwórz stronę produktu, wybierz zawartość zestawu i dodaj go stamtąd.',
    'commerce.error.PRODUCT_VARIANT_REQUIRED':
      'Ten produkt ma warianty. Otwórz jego stronę, wybierz wariant i dodaj go stamtąd.',
    'commerce.error.PRODUCT_VARIANT_NOT_FOUND':
      'Wybrany wariant nie jest już dostępny. Otwórz stronę produktu i wybierz inny.',
    'commerce.error.QUOTE_AWAITING_SELLER':
      'Jedna z pozycji tej oferty trafiła do koszyka bez wariantu. Gdy sprzedawca go uzupełni, złóż zamówienie z oferty ponownie.',
    'commerce.error.CART_QUANTITY_INVALID': 'Tej ilości nie można zamówić. Zmień ją i spróbuj ponownie.',
    'commerce.error.LINE_QUANTITY_EXCEEDED': 'Pozycja może mieć najwyżej 1 000 000 sztuk. Zmniejsz ilość i spróbuj ponownie.',
    'commerce.error.DATABASE_BUSY': 'Sklep jest teraz bardzo obciążony. Spróbuj ponownie za chwilę.',
    'commerce.error.CART_PRICE_CHANGED': 'Ceny w Twoim koszyku uległy zmianie. Sprawdź koszyk i złóż zamówienie ponownie.',
    'commerce.error.VERSION_CONFLICT.cart_busy':
      'Ten koszyk jest właśnie zamawiany albo wysyłany jako zapytanie ofertowe. Spróbuj ponownie za chwilę.',
    'commerce.error.VERSION_CONFLICT.cart_changed':
      'Twój koszyk zmienił się w trakcie składania zamówienia. Sprawdź koszyk i złóż zamówienie ponownie.',
    'commerce.error.VERSION_CONFLICT.cart_ordered':
      'Zamówienie z tego koszyka zostało już złożone. Znajdziesz je na liście swoich zamówień.',
    'commerce.error.VERSION_CONFLICT.checkout_busy':
      'Sklep jest teraz bardzo obciążony. Nic nie zostało zamówione ani wysłane i nie pobrano żadnej opłaty. Spróbuj ponownie za chwilę.',
    'commerce.error.VERSION_CONFLICT.cart_organization_changed':
      'Twoja organizacja zmieniła się w trakcie składania zamówienia. Sprawdź koszyk i złóż zamówienie ponownie.',
    'commerce.error.ORDER_CURRENCY_MISMATCH': 'Ceny w koszyku i metoda dostawy muszą być w jednej walucie. Sprawdź koszyk; jeśli ceny są w jednej walucie, wybierz metodę dostawy w tej walucie.',
    'commerce.error.ORDER_CURRENCY_MISMATCH.payment_surcharge_currency_mismatch': 'Wybrana metoda płatności nie odpowiada już walucie sklepu. Wróć do kasy i wybierz inną dostępną metodę płatności.',
    'commerce.error.CART_APPROVAL_NOT_REQUIRED':
      'Ten koszyk nie wymaga akceptacji, więc nie trzeba go wysyłać. Złóż zamówienie bezpośrednio.',
    'commerce.error.CART_APPROVAL_ALREADY_SUBMITTED': 'Ten koszyk został już wysłany do akceptacji.',
    'commerce.error.PRODUCT_NOT_FOUND': 'Ten produkt nie jest już dostępny.',
    'commerce.error.PRODUCT_BELOW_MINIMUM_QUANTITY':
      'Ilość produktu jest poniżej minimalnej ilości zamówienia. Zwiększ ilość i spróbuj ponownie.',
    'commerce.error.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY':
      'Produkt trzeba zamówić w większej liczbie jednostek opakowania. Zwiększ ilość i spróbuj ponownie.',
    'commerce.error.STOCK_UNAVAILABLE':
      'Produkt nie jest dostępny w zamówionej ilości. Zmniejsz ilość albo usuń produkt z zamówienia.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED':
      'Ten koszyk musi zostać zaakceptowany w Twojej organizacji, zanim złożysz zamówienie.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_coupon_dropped':
      'Kupon w tym koszyku już nie obowiązuje, więc kwota do zapłaty nie uwzględnia już jego rabatu. Koszyk wrócił do osoby zatwierdzającej w Twojej organizacji; zamówienie złożysz, gdy zostanie ponownie zaakceptowany.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_not_submitted':
      'Twoja rola wymaga akceptacji tego koszyka przed zamówieniem. Najpierw wyślij go do akceptacji; koszyk zmieniony po akceptacji trzeba wysłać ponownie.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_pending':
      'Ten koszyk czeka na akceptację osoby zatwierdzającej w Twojej organizacji. Zamówienie złożysz, gdy koszyk zostanie zaakceptowany.',
    'commerce.error.ORDER_CART_APPROVAL_REQUIRED.cart_approval_rejected':
      'Ten koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji, więc nie można go zamówić.',
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE':
      'Wybrana metoda dostawy nie jest dostępna dla tego zamówienia. Wybierz inną metodę dostawy.',
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_allowed_for_organization':
      'Wybrana metoda dostawy nie jest dostępna dla tej organizacji. Wybierz inną metodę dostawy.',
    'commerce.error.ORDER_DELIVERY_METHOD_UNAVAILABLE.delivery_method_not_in_sales_channel':
      'Wybrana metoda dostawy nie jest oferowana w tym sklepie. Wybierz inną metodę dostawy.',
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE':
      'Wybrana metoda płatności nie jest dostępna dla tego zamówienia. Wybierz inną metodę płatności.',
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_allowed_for_organization':
      'Wybrana metoda płatności nie jest dostępna dla tej organizacji. Wybierz inną metodę płatności.',
    'commerce.error.ORDER_PAYMENT_METHOD_UNAVAILABLE.payment_method_not_in_sales_channel':
      'Wybrana metoda płatności nie jest oferowana w tym sklepie. Wybierz inną metodę płatności.',
    'commerce.error.ORDER_SALES_CHANNEL_MISMATCH':
      'Twój koszyk należy do innego sklepu. Otwórz koszyk w tym sklepie i złóż zamówienie ponownie.',
    'commerce.error.ORDER_SALES_CHANNEL_NOT_ALLOWED':
      'Twoja organizacja nie może zamawiać w tym sklepie. Zrób zakupy w jednym ze sklepów swojej organizacji.',
    'commerce.error.ORDER_BELOW_MINIMUM_VALUE': 'Wartość zamówienia jest niższa od minimalnej wartości zamówienia w tym sklepie.',
    'commerce.error.LIMIT_INSUFFICIENT':
      'Dostępny limit kredytowy nie pokrywa wartości tego zamówienia. Zmniejsz zamówienie albo wybierz inną metodę płatności.',
    'commerce.errorFigures.LIMIT_INSUFFICIENT':
      'Dostępny limit kredytowy ({available}) nie pokrywa wartości tego zamówienia ({total}). Zmniejsz zamówienie albo wybierz inną metodę płatności.',
    'commerce.errorFigures.ORDER_BELOW_MINIMUM_VALUE':
      'Wartość zamówienia ({subtotal}) jest niższa od minimalnej wartości zamówienia w tym sklepie ({minimum}).',
    'commerce.errorFigures.ORDER_TOTAL_INCREASED':
      'Zamówienie kosztuje teraz {total}, czyli więcej, niż pokazywała kasa, więc nie zostało złożone. Sprawdź podsumowanie i złóż je ponownie, jeśli nowa cena ci odpowiada.',
    'commerce.errorFigures.PRODUCT_VARIANT_REQUIRED':
      'Produkt {sku} ma warianty. Otwórz jego stronę, wybierz wariant i dodaj go stamtąd.',
    'commerce.errorFigures.STOCK_UNAVAILABLE':
      'Produkt {sku} nie jest dostępny w zamówionej ilości. Zmniejsz ilość albo usuń produkt z zamówienia.',
    'commerce.errorFigures.PRODUCT_VARIANT_NOT_FOUND':
      'Wybrany wariant produktu {sku} nie jest już dostępny. Otwórz stronę produktu i wybierz inny.',
    'commerce.errorFigures.PROMOTION_USAGE_LIMIT_REACHED':
      'Promocja w Twoim koszyku osiągnęła limit użyć, więc zamówienie nie zostało złożone. Zamówienie kosztuje teraz {total}. Możesz je złożyć ponownie w tej cenie.',
    'commerce.errorFigures.PRODUCT_BELOW_MINIMUM_QUANTITY':
      'Ilość produktu jest poniżej minimalnej ilości zamówienia ({count} szt.). Zwiększ ilość i spróbuj ponownie.',
    'commerce.errorFigures.PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY':
      'Produkt trzeba zamówić w większej liczbie jednostek opakowania (minimum: {count}). Zwiększ ilość i spróbuj ponownie.',
    'commerce.error.CREDIT_LIMIT_NOT_GRANTED':
      'Twoja organizacja nie ma limitu kredytowego. Wybierz inną metodę płatności.',
    'commerce.error.CURRENCY_MISMATCH':
      'Limit kredytowy jest prowadzony w innej walucie niż to zamówienie. Wybierz inną metodę płatności albo poproś swojego opiekuna handlowego o limit kredytowy w tej walucie.',
    'commerce.error.ADDRESS_NOT_OWNED':
      'Ten adres nie należy do Twojej organizacji. Wybierz jeden z zapisanych adresów organizacji albo dodaj nowy.',
    'commerce.error.ORDER_BILLING_TAX_ID_INVALID':
      'Sprawdź numer NIP: ostatnia cyfra się nie zgadza. Wróć do zamówienia i popraw NIP do faktury.',
    'commerce.error.ORGANIZATION_SUSPENDED':
      'Ta organizacja nie jest aktywna, więc nie można składać zamówień. Skontaktuj się ze swoim opiekunem handlowym, aby ją ponownie aktywować.',
    'commerce.error.QUOTE_VALIDITY_ENDED':
      'Zaakceptowana oferta straciła ważność — termin jej ważności upłynął. Przed złożeniem zamówienia poproś opiekuna handlowego o nową ofertę.',
    'commerce.error.QUOTE_VALIDITY_ENDED.lapsed':
      'Oferta, w której uzgodniono te ceny, straciła ważność, więc nie można złożyć zamówienia z koszyka po tych cenach. Poproś opiekuna handlowego o nową ofertę albo usuń z koszyka pozycje z oferty.',
    'commerce.error.QUOTE_VALIDITY_ENDED.withdrawn':
      'Oferta, w której uzgodniono te ceny, już nie obowiązuje, więc nie można złożyć zamówienia z koszyka po tych cenach. Poproś opiekuna handlowego o nową ofertę albo usuń z koszyka pozycje z oferty.',
    'commerce.error.QUOTE_VALIDITY_ENDED.unavailable':
      'Nie można teraz potwierdzić cen uzgodnionych w ofercie, więc nie można złożyć zamówienia z koszyka po tych cenach. Usuń z koszyka pozycje z oferty, aby zamówić po aktualnych cenach.',
    'commerce.error.QUOTE_VALIDITY_ENDED.superseded':
      'Oferta, w której uzgodniono te ceny, została zastąpiona nowszą, więc nie można złożyć zamówienia z koszyka po tych cenach. Zamów z nowszej oferty albo usuń z koszyka pozycje z oferty.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE':
      'To zamówienie pochodzi z oferty, w której wskazano płatnika, i może je opłacić tylko ten płatnik. Skontaktuj się z opiekunem handlowym.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.not_usable':
      'Płatnik wskazany w ofercie nie może już zapłacić za to zamówienie, więc nie można go złożyć. Skontaktuj się z opiekunem handlowym.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.not_permitted':
      'W ofercie jako płatnika wskazano inną firmę, a Twoja rola nie pozwala zamawiać z płatnikiem. Poproś osobę w Twojej organizacji, której rola na to pozwala.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.choose_in_cart':
      'W ofercie wskazano innego płatnika niż w Twoim koszyku. W koszyku wybierz, dla kogo kupujesz, zgodnie z ofertą, i wróć do składania zamówienia.',
    'commerce.error.QUOTE_PAYER_NOT_USABLE.mismatch':
      'To zamówienie pochodzi z oferty i musi je opłacić płatnik wskazany w ofercie. Odśwież stronę składania zamówienia i spróbuj ponownie.',
    'commerce.error.ORGANIZATION_PERMISSION_REQUIRED':
      'Twoja rola na to nie pozwala. Poproś administratora swojej organizacji o to uprawnienie.',
    'commerce.error.ORDER_COUPON_REMOVED':
      'Kupon w Twoim koszyku już nie obowiązuje i został usunięty, więc zamówienie nie zostało złożone.',
    'commerce.error.ORDER_TOTAL_INCREASED':
      'Cena zamówienia wzrosła w trakcie jego składania, więc nie zostało złożone. Sprawdź podsumowanie i złóż je ponownie.',
    'commerce.error.PROMOTION_USAGE_LIMIT_REACHED':
      'Promocja w Twoim koszyku osiągnęła limit użyć, więc zamówienie nie zostało złożone. Wróć do koszyka, aby zobaczyć aktualną cenę.',
    'commerce.error.ONE_CLICK_UNAVAILABLE': 'Zakup jednym kliknięciem nie jest teraz dostępny dla tego produktu.',
    'commerce.error.ONE_CLICK_UNAVAILABLE.setting_disabled':
      'Zakup jednym kliknięciem jest wyłączony w tym sklepie. Dodaj produkt do koszyka i złóż zamówienie z koszyka.',
    'commerce.error.ONE_CLICK_UNAVAILABLE.missing_defaults':
      'Zakup jednym kliknięciem wymaga domyślnych adresów, metody dostawy i metody płatności. Ustaw je na swoim koncie albo dodaj produkt do koszyka i złóż zamówienie z koszyka.',
    'commerce.error.VALIDATION_FAILED.too_many_items': 'Za dużo pozycji naraz. Podziel listę i utwórz ją w częściach.',
    'commerce.error.QUOTE_REQUEST_TOO_LARGE':
      'To zapytanie ofertowe jest za duże, aby je wysłać. Skróć uwagi albo podziel je na kilka zapytań ofertowych.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE': 'Plik jest za duży, aby go zaimportować. Podziel listę na mniejsze pliki i zaimportuj je po kolei.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.file_bytes':
      'Plik jest większy, niż przyjmuje import. Podziel listę na mniejsze pliki i zaimportuj je po kolei.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.expanded_bytes':
      'Skoroszyt zawiera więcej danych, niż odczytuje import. Skopiuj do nowego pliku tylko SKU i ilości i zaimportuj ten plik.',
    'commerce.error.QUICK_ORDER_IMPORT_TOO_LARGE.rows':
      'Arkusz ma więcej wierszy, niż odczytuje import. Podziel listę na mniejsze pliki i zaimportuj je po kolei.',
    'commerce.cart.error.FAILED': 'Coś poszło nie tak z koszykiem. Spróbuj ponownie.',
  },
});
