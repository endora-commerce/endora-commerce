---
"@endora-commerce/mod-comparisons": patch
---

The fixed-layout comparison PDF now takes its title, complete mode captions, and removed-product placeholder names from the comparisons translation bundle in the export language. English and Polish are shipped; channel and instance translation overrides, followed by English fallback, are resolved through the existing i18n port. Placeholder localization is limited to columns identified while building the fixed export; public comparison views and template-backed PDFs retain their existing wording. Successful fixed-layout exports also set `Content-Language` to the channel-selected export language.
