---
"@endora-commerce/admin-kit": patch
---

`ResponsiveColumn.meta` documents where it is read: under the card headline on mobile, on the headline's columns only, never in the desktop table; a secondary line on any other column belongs in its `render` (issue #1402). No behaviour change.
