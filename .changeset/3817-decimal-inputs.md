---
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-credit-limits": patch
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-delivery-methods": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-payment-methods": patch
"@endora-commerce/mod-promotions": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-settings": patch
"@endora-commerce/mod-taxes": patch
---

The amount, percentage and rate fields of the admin take a comma and a dot as the decimal sign in every browser (#3817). They were the browser's own number field, which drops the sign the browser's language does not use, so `150,50` became `15050`. Text that is not a number, or has too many decimal places, is refused at the field.

`@endora-commerce/admin-kit/ui` gains `DecimalInput`, the field to use for an amount in a module's screen, and `focusInvalidDecimal` for a screen that saves without the browser's form validation. The controls `platform.number` and `platform.decimal`, a number in a custom field, a number setting and a product attribute of the type *number* or *price* use it.
