---
"@endora-commerce/mod-audit-logs": minor
---

The audit log and the recent activity card name the administrators on every installation. An instance made with `endora new instance` showed their ids, because only this repository's own composition looked the names up. A composition that contributes `auditActorResolver` keeps its own lookup (#3112).
