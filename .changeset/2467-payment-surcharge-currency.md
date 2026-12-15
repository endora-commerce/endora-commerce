---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-payment-methods": minor
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-i18n": patch
---

When `PUT /api/v1/admin/payment-methods/:code` writes a positive `additionalPrice`, API callers must now send its `currency` (for example, `"PLN"`) in the same request. The same requirement applies to callers of `PaymentMethodSeedApi.ensureMethodForAdapter` when creating a method with a positive surcharge. Legacy zero-surcharge callers can still omit `currency`; free methods have no denomination. An admin update that omits both surcharge fields leaves the existing pair unchanged.

Checkout filters paid methods against the resolved sales channel's default currency; free methods remain currency-independent. Preferences can request the channel's catalogue with `?purpose=preferences`, independent of the basket. Order preview and placement refuse surcharges that mismatch the channel currency, and still refuse off-currency basket lines, before financial effects with `409 ORDER_CURRENCY_MISMATCH`; payment refusals add `details.code: "payment_surcharge_currency_mismatch"` without changing the delivery payload. The admin editors display surcharge currencies and use the payment-method currency options when configuring a positive surcharge.
