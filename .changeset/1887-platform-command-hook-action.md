---
"@endora-commerce/platform": minor
---

`Command` (from `@endora-commerce/platform/commands`) gains an optional `hookAction` (issue #1887).
It lets several Commands with different audit actions run as **one** hookable action: each sets
`hookAction` to the action its owner declares hookable, and the hook data says which path it was.

A Command's hook key is `hookAction ?? action`. `beforeCommit` hooks, `afterCommit` handlers, the
`action` a hook and a handler are handed, the `command_outbox` row's `action`, the field-rule check,
the slot projection, `extensions` claims, the buyer-self-service declaration and the hook-cycle
bound all follow the hook key, and the `COMMAND_HOOK_DATA_MISSING`,
`COMMAND_EXTENSION_UNCLAIMED` and `COMMAND_HOOK_CYCLE` messages name it. The audit entry, the
domain event and command middleware — `admit`'s `meta.action` and `lineage.ancestors`, the
`actions` filters, `ADMISSION_EXEMPT_ACTIONS` and `observe`'s entries — keep the audit `action`.

A Command without `hookAction` behaves exactly as before; nothing to change.
