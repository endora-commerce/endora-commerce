---
'@endora-commerce/mod-audit-logs': minor
---

Issue #2672 — each row of `GET /api/v1/admin/audit-log` carries `callerSource` (the integration's code, or `null`), and the audit-log screen shows it under the actor as *Source: …* / *Źródło: …* (new key `auditLog.actor.source` in the module's bundle). The label is neutral because the code is not always an integration's: `self_service`, `import_export`, a moderation code or a hook module's id are recorded there too.
