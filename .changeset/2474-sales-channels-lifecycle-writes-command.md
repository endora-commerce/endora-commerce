---
"@endora-commerce/mod-sales-channels": patch
"@endora-commerce/contracts": patch
---

A sales channel's lifecycle writes run as Commands: `POST /api/v1/admin/sales-channels/:code/deactivate`, `POST /api/v1/admin/sales-channels/:code/activate` and `DELETE /api/v1/admin/sales-channels/:code`. Each write and its one `sales_channel.lifecycle.changed` audit-log entry commit together, and the entry names the operator the Command Bus resolves from the request. The action name, the object and the recorded state are unchanged. A delete now checks for the entities it would leave in no channel, rebinds them to the system default when `fallbackToDefault` is set, and removes the channel in that same transaction, so a delete that fails part-way no longer leaves the rebind in place. `SalesChannelsService` no longer takes an audit writer after the Command Bus, and `deactivate`, `activate` and `delete` no longer take an `AdminAuditContext`. The `SALES_CHANNEL_AUDIT_ACTIONS` doc comment in `@endora-commerce/contracts` now names the lifecycle Commands as the writers of `LIFECYCLE_CHANGED`.
