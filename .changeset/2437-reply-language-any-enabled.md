---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-custom-fields": minor
"@endora-commerce/mod-tasks": patch
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-organizations": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-cms": patch
"@endora-commerce/mod-customer-notifications": patch
"@endora-commerce/mod-transactional-emails": patch
"@endora-commerce/mod-returns": patch
---

`request.responseLanguage()` answers any enabled translation language (#2437).

- `platform`: **breaking for module and overlay code.** `request.responseLanguage()` now returns a
  `TranslationLanguage` — any language enabled on the Languages screen, as the error envelope
  already did — instead of `'en' | 'pl'`. Code that assigns it to a `SupportedLanguage` no longer
  compiles: pass it on as a `TranslationLanguage` where it only reaches module prose, read operator
  text with `pickOperatorText`, or keep the old answer with
  `supportedLanguageOf(await request.responseLanguage())`.
- `contracts`: `pickOperatorText(texts, language, recordDefault)` reads operator-entered text in a
  language: the exact key, then the same primary language (`de-AT` for `de`), then the record's own
  default, then English — never a third language, and never a blank entry. `operatorTextIn(texts,
  language)` answers the text with the language that supplied it, or `null`.
- `contracts`: `CustomFieldValuePort.validateForCustomerInput` and
  `validateAndMergeForCustomerInput`, `QuoteRequestReadPort.statusName` and
  `TaskContextDescriptor.renderNote` take a `TranslationLanguage`. An implementation of
  `renderNote` or `statusName` must accept any language code.
- `mod-custom-fields`: field and option labels on the buyer input surfaces and in
  `describeForCustomer` are read with `pickOperatorText`.
- `mod-tasks`, `mod-projects`, `mod-organizations`, `mod-quote-requests`, `mod-cms`,
  `mod-customer-notifications`, `mod-transactional-emails`: replies worded from the module's own
  bundle follow any enabled language.
- `mod-projects`, `mod-quote-requests`, `mod-returns`: project links, quote channel names and return
  labels still answer in English or Polish; the remaining sites are listed in #2437.
