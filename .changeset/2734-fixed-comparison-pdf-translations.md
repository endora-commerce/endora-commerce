---
"@endora-commerce/mod-comparisons": patch
---

The fixed-layout comparison PDF now takes its title and complete mode captions from the comparisons translation bundle in the export language. English and Polish are shipped; channel and instance translation overrides, followed by English fallback, are resolved through the existing i18n port. Successful fixed-layout exports also set `Content-Language` to the channel-selected export language.
