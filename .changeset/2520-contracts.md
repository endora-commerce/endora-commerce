---
"@endora-commerce/contracts": minor
---

`DocumentTypeRegistration` takes an optional `builtInContentIn(language, { salesChannelId })`: the built-in layout of a document type in one language, worded by the type's bundle. A type without it prints `defaultContent()` as before (#2520).
