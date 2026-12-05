---
"@endora-commerce/admin-kit": patch
---

`useDeclaredForm` inline slot saves now show the same localized permission-changed message as full-form saves when the server returns `FIELD_WRITE_FORBIDDEN` (issue #2276). The editor stays open with its draft, so an operator can reload after checking what changed. No host API or translation key changes are needed.
