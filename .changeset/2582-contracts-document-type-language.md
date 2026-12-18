---
"@endora-commerce/contracts": minor
---

`DocumentTypeRegistration` lets a document type read its wording in any enabled language before a
render. `prepareRender(data, input)` is told `input.language`, the language the document prints
in. `resolveVariables(data, context, prepared)` receives what `prepareRender` answered as an
optional third argument. `sampleData(language)` may answer `TData | Promise<TData>`, and every
caller awaits it. An implementation that uses none of them compiles unchanged. A test that calls
`prepareRender` itself passes the language: `type.prepareRender(data, { placedBlocks, preview })`
becomes `type.prepareRender(data, { placedBlocks, preview, language: 'pl-PL' })`. A caller of
`sampleData` awaits it: `const sample = await type.sampleData('pl-PL')`.

`documentSectionTexts(language)` is deprecated. The document templates module reads the *Other
items* heading and the item count from its own bundle in the document's language; the function
stays as their English and Polish fallback, and nothing outside that module needs to call it.
