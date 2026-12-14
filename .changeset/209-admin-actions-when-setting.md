---
"@endora-commerce/mod-admin-actions": minor
---

A manifest palette action declaring `whenSetting` is served only while the surface flag has the
value it asks for (`specs/209-quote-led-crm/` T057). The condition is stored in the new
`module_actions.when_setting` column (migration `20261209T120000`) and judged on every read
against the flags `_lifecycle` publishes; a flag that is missing or cannot be read is judged by
its declared default, `false` — an action asking `equals: false` is served as before, one asking
`equals: true` is hidden — by the same predicate the admin applies. Unconditioned actions are
unchanged.
