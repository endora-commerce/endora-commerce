---
"@endora-commerce/contracts": minor
---

`GET /api/v1/cms/pages/by-channel` takes `footer=1` and then also answers `footer`: the pages an operator chose for the footer, in two groups, each with its name and address in every language. Without the parameter the answer is unchanged (#3044).
