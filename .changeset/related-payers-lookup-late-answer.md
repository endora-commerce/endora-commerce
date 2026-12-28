---
'@endora-commerce/mod-related-payers': patch
---

In the forms that create a payer, a registry lookup no longer overwrites what the operator typed while the answer was on its way, and an answer about a tax ID or a country that has been changed since is dropped. When the sales channels cannot be loaded, the form says so and offers to try again; until now the list was empty without a word.
