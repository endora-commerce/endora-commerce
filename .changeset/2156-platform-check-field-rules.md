---
"@endora-commerce/platform": minor
---

`CommandBus` gains `checkFieldRules(probe)`, and `@endora-commerce/platform/commands` exports it with
its `FieldRuleProbe` type (`specs/193-admin-form-extensions/` D-300.95, issue #2156). The method
runs the field-rule check `run` would run in `beforeCommit` for a Command's hook data, and writes
nothing. Before the check it does what `run` does first: it resolves the actor (failing closed
without a tenant), checks `hookAction`, refuses an undeclared `buyerSelfService`, and runs the
projection step's derive and agreement check. It runs no `admit` middleware, no module hook, no
audit entry, no outbox row and no event. A refusal is the `HttpError` the real run throws:
`422 FIELD_RULE_VIOLATION` or `403 FIELD_WRITE_FORBIDDEN`. The change is additive.
