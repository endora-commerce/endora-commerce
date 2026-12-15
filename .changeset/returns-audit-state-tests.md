---
---

Tests only: the audit-log entries of every returns action are now checked against an allowlist of
keys and against seeded values. The allowlist (`RETURNS_AUDIT_KEYS`) is an internal module of
`@endora-commerce/mod-returns` that no entry point exports, so nothing a consumer imports changes.
