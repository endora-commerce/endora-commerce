---
'@endora-commerce/mod-orders': patch
---

Issue #2602: the last order sites name channels and methods in the admin's language.

- `GET /api/v1/admin/orders` names each row's sales channel (`salesChannelName`) in the response language (`request.responseLanguage()`), any enabled one. The order is `pickLocalized`'s: exact tag, same primary language, English, any stored name. It used to read English first for every reader. `OrderListService.list(query, scope, language?)` takes the language as an optional third argument, and the exported `orderListChannelName(name, language)` is the rule.
- *New order* names the sales channel, payment method and delivery method choices in the admin's language through the kit's `useAdminName`. It used to read `en-US` first.
