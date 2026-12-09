---
"@endora-commerce/mod-auth": patch
---

The guards `createRequireAdmin` and `createRequireAdminAny` return are marked with `markAdminGuard`, so a route gated by them passes the platform's registration check for `/api/v1/admin/*` routes. Their behaviour is unchanged.
