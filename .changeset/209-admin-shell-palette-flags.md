---
"@endora-commerce/admin-shell": patch
---

The command palette re-reads its actions when the session's surface flags change, so an action
conditioned on a flag appears or disappears after a settings write without a reload.
