---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-projects': patch
---

Project updates whose core values are already stored no longer advance the project version or add an audit/history entry. Non-empty `extensions` payloads remain edits; an empty `extensions` object counts as absent.
