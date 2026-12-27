---
'@endora-commerce/contracts': minor
---

The administrator's preferences gain `pageBuilderSettingsPanel`: `open` or `closed` for the width classes `wide` and `narrow`. `PATCH /api/v1/admin/me/preferences` merges it per class, and `null` forgets one.
