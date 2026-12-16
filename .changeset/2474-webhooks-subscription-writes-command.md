---
"@endora-commerce/mod-webhooks": patch
---

A webhook subscription write runs as a Command: `POST /api/v1/admin/webhooks` as `webhook.create`, `PATCH /api/v1/admin/webhooks/:id` as `webhook.update` and `DELETE /api/v1/admin/webhooks/:id` as `webhook.delete`. The write and its one audit-log entry commit together, and the entry names the operator the Command Bus resolves from the request. The action names, the object and the recorded state are unchanged, and the signing secret is still never recorded. A refused write (an event type nothing delivers, a target URL that is not public, an unknown webhook) writes and records nothing, as before; the target URL, and its DNS lookup, are judged before the write's transaction opens, so a refused URL opens no Command. `WebhookService` takes the Command Bus as its second constructor argument, in place of the optional audit writer; the module resolves `commandBus` from the container and no longer resolves `auditLogService`.
