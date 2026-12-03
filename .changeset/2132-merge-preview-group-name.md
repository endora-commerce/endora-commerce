---
'@endora-commerce/mod-organizations': patch
---

The organization merge's review step names the values it offers instead of printing their codes
(issue #2132). The **Customer group** row shows the group's name, read from `customer_accounts`'
admin API (`GET /api/v1/admin/customer-groups`) only when the preview offers that row; a group
that no longer exists, or a list the operator cannot read, shows the id. The **Fulfilment
strategy** row shows the strategy's label from the `core` bundle (`fulfilment.strategy.<code>`),
in English and Polish, with a code no bundle labels shown as itself.

`fieldValueText` (`src/admin/merge/merge-view.ts`) takes an optional fourth argument,
`FieldValueLookups` (`translate`, `customerGroupNames`); a call without it behaves as before
except that the strategy stays its code. New: `customerGroupIdsOf(preview)` and, in
`merge-api.ts`, `customerGroupNames()`.
