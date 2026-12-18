---
"@endora-commerce/platform": minor
---

`@endora-commerce/platform/kernel` exports `enabledTranslationLanguages()`, the enabled translation languages as a sorted list: English and Polish always, plus every language active on the Languages screen (the set `_i18n` registers through `registerTranslationLanguageProvider`). It reads that set on every call. Use it where every enabled language must be covered; to judge one code, `isEnabledTranslationLanguage(code)` is unchanged.
