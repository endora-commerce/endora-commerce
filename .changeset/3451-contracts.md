---
"@endora-commerce/contracts": minor
---

**Breaking.** `ModuleActionSchema.requiredPermission` takes one permission code or a non-empty list of codes; a list offers the palette action to an operator who holds any one of them. Code that reads the field from a `ModuleAction` now also gets a list and must handle both shapes, for example with `[value].flat()`. A manifest that sets one code still parses as before. An empty list is refused (#3451).
