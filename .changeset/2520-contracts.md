---
"@endora-commerce/contracts": minor
---

`DocumentTypeRegistration` takes an optional `builtInContentIn(language, { salesChannelId })`: the built-in layout of a document type in one language, worded by the type's bundle, or `null` while the bundle lacks one of its texts. A type without it prints `defaultContent()` as before. `prepareRender` is also told the document's `salesChannelId`, and `TranslateOptions.englishFallback: false` answers only what the asked language has (#2520).
