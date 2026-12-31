---
'@endora-commerce/contracts': minor
---

`returnCaseDetailSchema` takes an optional `settlesWithoutGoods: true`: an authorized consumer's withdrawal for which no goods are expected, which the settlement takes to `resolved` without `received` (#3824). The operator's view only.
