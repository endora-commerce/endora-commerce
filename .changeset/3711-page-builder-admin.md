---
"@endora-commerce/page-builder-admin": minor
---

`EmailEditorPane` does not offer *Insert block* to a host that passes no `blockOptions`, as it does with *Insert template* and `templateOptions` (#3711). A host that embeds blocks passes the list, an empty one included.
