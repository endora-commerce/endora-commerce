---
'@endora-commerce/mod-audit-logs': minor
---

Issue #2672 — each row of `GET /api/v1/admin/audit-log` carries `callerSource` (the integration's code, or `null`), and the audit-log screen shows it under the actor as *Integration: …* (new key `auditLog.actor.integration` in the module's bundle).
