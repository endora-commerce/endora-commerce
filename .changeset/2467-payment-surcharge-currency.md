---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-payment-methods": minor
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-quick-order": patch
---

**Breaking.** When `PUT /api/v1/admin/payment-methods/:code` writes a positive `additionalPrice`, API callers must now send its configured `currency` (for example, `"PLN"`) in the same request. A currency-only update is validated against the saved amount, and unknown currency codes are refused. The same denomination requirement applies to callers of `PaymentMethodSeedApi.ensureMethodForAdapter` when creating a method with a positive surcharge. Legacy zero-surcharge callers can still omit `currency`; free methods have no denomination. An admin update that omits both surcharge fields leaves the existing pair unchanged.

Checkout and payment-method preferences use the resolved sales channel's `defaultCurrency`; free methods remain currency-independent, subject to the existing eligibility rules. Order preview and placement refuse a directly submitted paid method whose surcharge currency mismatches the channel before financial effects with `409 ORDER_CURRENCY_MISMATCH` and `details.code: "payment_surcharge_currency_mismatch"`; off-currency basket lines and incompatible delivery retain their existing refusals. The admin editors display surcharge currencies and use the payment-method currency options when configuring a positive surcharge.
