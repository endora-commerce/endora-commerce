---
"@endora-commerce/contracts": minor
---

`OpportunityReadPort.statusName(code, language)` takes any `TranslationLanguage` — every language enabled on the Languages screen — instead of `SupportedLanguage` (English or Polish). Existing callers that pass `'en'` or `'pl'` compile and behave as before; a module naming a linked Opportunity's status can now ask for the reader's language.
