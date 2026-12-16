---
"@endora-commerce/mod-mfa": patch
---

Two-factor audit-log entries caused by a customer no longer record an IP address: `mfa.second_step_locked` and `mfa.recovery_code_used` from the storefront's second sign-in step, and `mfa.enabled`, `mfa.recovery_codes_regenerated` and `mfa.disabled` from the customer's own account settings. Entries caused by an administrator keep the operator's address: `mfa.reset` and `mfa.reset_bulk`, and the same actions on the administrator's own sign-in and account settings. Entries recorded before the upgrade are unchanged. No migration, no setting.
