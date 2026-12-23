---
"@endora-commerce/mod-api-keys": minor
---

A key may carry the new `inventory:write` scope — full stock synchronisation by an ERP (`specs/219-erp-stock-sync/`). Like `catalog:write`, it is refused on a bound key (rule B2: `422 VALIDATION_FAILED` with the issue at `scopes`), and the admin create form offers it for platform keys only. The issuer must hold `inventory:write` themselves, as for every scope.
