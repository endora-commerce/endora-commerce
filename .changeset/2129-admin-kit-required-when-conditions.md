---
'@endora-commerce/admin-kit': minor
---

**The admin kit's field-rule check holds each `requiredWhen` contribution on its own changed fields, as the server does** (issue #2129, D-300.94). `clientFieldViolations` reads the served `requiredWhenConditions` (or, from a server that serves no list, the deprecated combined `requiredWhen` as one condition). On an edit it holds a condition when the field itself changed or when a field that condition reads changed, and requires the field when any held condition is true. An edit the server accepts is no longer blocked because another module's condition, whose fields the edit did not change, is true. `isEffectivelyRequired` is true when any served condition is true.

New export from `@endora-commerce/admin-kit/lib`: `requiredWhenConditionsOf(field)`, the served conditions of an `EffectiveField` or `ClientFieldRule` with that fallback applied.
