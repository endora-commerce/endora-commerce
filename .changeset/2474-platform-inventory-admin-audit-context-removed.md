---
"@endora-commerce/platform": minor
---

**Breaking change.** The composition no longer registers `inventoryAdminAuditContext`, and nothing replaces it. It resolved the acting administrator of an `inventory` admin request for that module's hand-written audit-log entries; every one of those writes is now a Command (issue #2474), and the Command Bus resolves the actor, the IP address and the user agent from the request itself. A module or overlay that resolved `inventoryAdminAuditContext` from the container now fails to resolve it: run its write as a Command through `commandBus.run(...)` instead, or read the acting administrator from the request's actor.
