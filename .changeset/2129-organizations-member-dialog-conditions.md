---
'@endora-commerce/mod-organizations': patch
---

**The organization member dialogs judge each served `requiredWhen` condition on its own** (issue #2129, D-300.94). A module's condition that reads only `email`, `firstName` or `lastName` is checked before saving; one that reads any other field is left to the server. Before, a field with several modules' conditions was checked or skipped as a whole.
