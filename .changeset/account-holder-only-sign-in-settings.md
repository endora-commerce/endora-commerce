---
"@endora-commerce/contracts": patch
"@endora-commerce/platform": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-mfa": patch
"@endora-commerce/mod-organizations": patch
---

A session an administrator opened on a customer's behalf can no longer change how that customer signs in. Two-step verification setup, activation, disabling and new recovery codes, removing a linked Google or Microsoft identity, the organization's two-step requirement and `POST /api/v1/me/password` now answer `403 IMPERSONATION_NOT_PERMITTED` there, before anything is read or written; the customer's own session is served as before. The new code is in `ERROR_CODES`, with its sentence in English and Polish. `customerActorResolver` now carries `impersonatorAdminUserId` (`null` for the customer's own session), and `recordAuditFromContext` accepts an optional `ipAddress`. The history entries `mfa.enabled`, `mfa.disabled` and `mfa.recovery_codes_regenerated` now name the user who acted, as the other two-step verification entries already did.
