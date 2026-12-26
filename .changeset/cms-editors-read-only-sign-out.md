---
'@endora-commerce/mod-cms': patch
'@endora-commerce/admin-shell': patch
---

The CMS block and template editors open read-only for an administrator without the permission to edit CMS content, as the page editor already does: a notice says why, the settings and the canvas are locked, and no Save is offered. Sign out now asks about unsaved changes first (Stay, Discard, or Save and continue), as a link and the command palette do; signing out after a period of inactivity does not ask.
