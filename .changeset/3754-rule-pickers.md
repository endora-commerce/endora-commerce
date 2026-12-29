---
"@endora-commerce/mod-promotions": minor
"@endora-commerce/mod-pwa": minor
---

The rule library picks the values of a condition from the same lists as the rule of a promotion. An organization beyond the first 200, and in a push message's audience a customer too, is found by typing a part of its name or address, and one a rule already holds is shown by name. `GET /api/v1/admin/promotions/rule-targets/organizations` takes `search` and `ids`; `GET /api/v1/admin/pwa/rule-targets/organizations` and `…/customers` take `ids` (#3754).
