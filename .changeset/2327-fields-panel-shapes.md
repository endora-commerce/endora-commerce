---
'@endora-commerce/page-builder-core': patch
---

The settings panel of a selected block also sorts its fields into tabs when Puck gives them by name, as it does from 0.24 on. Nothing changes with the 0.23 that is installed. A module with a `fields` override of its own can do the same: use `fields` where it is given, and `children` where it is not.
