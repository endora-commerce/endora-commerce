---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-payment-methods": minor
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-quick-order": patch
---

**Breaking.** When `PUT /api/v1/admin/payment-methods/:code` writes a positive `additionalPrice`, API callers must now send its `currency` (for example, `"PLN"`) in the same request. The same requirement applies to callers of `PaymentMethodSeedApi.ensureMethodForAdapter` when creating a method with a positive surcharge. Legacy zero-surcharge callers can still omit `currency`; free methods have no denomination. An admin update that omits both surcharge fields leaves the existing pair unchanged.

Checkout filters paid methods against the resolved sales channel's `defaultCurrency`; free methods remain currency-independent, subject to the existing eligibility rules. Preferences can request the channel's catalogue with `?purpose=preferences`, independent of the basket. Order preview and placement refuse a directly submitted paid method whose surcharge currency mismatches the channel before financial effects with `409 ORDER_CURRENCY_MISMATCH` and `details.code: "payment_surcharge_currency_mismatch"`; off-currency basket lines and incompatible delivery retain their existing refusals. The admin editors display surcharge currencies and use the payment-method currency options when configuring a positive surcharge.

For a saved paid payment method, one-click eligibility requires product/variant purchase context so the resolved price and channel currency can be checked. An eligibility request without that context can return `enabled: false` with `reason: ineligible_default`. Free methods remain subject to their existing eligibility rules.
