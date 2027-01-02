---
"@endora-commerce/mod-credit-limits": patch
---

With the credit inheritance mode `independent_default`, what an organization has already drawn is added up only in the currency of the limit it draws on. An amount still owed in another currency, drawn before the organization moved in the tree or was merged, no longer makes the available credit smaller.
