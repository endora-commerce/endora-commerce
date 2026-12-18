---
"@endora-commerce/mod-catalog": patch
---

A finished or failed bulk operation tells its requester in their language. The bell entry carries
`titleMessage` and `bodyMessage` keys from this module's bundle
(`bulkOperations.notification.*`), so the Admin UI shows it in the reader's language, with the
English sentence kept beside them. The e-mail is written in the requester's saved admin language
through `messageLanguageOf`, and is English when none is saved or that language is not enabled. A
failure's error detail is passed through as written. English and Polish wording ships in the
bundle. `CatalogModuleOptions` gains an optional `bulkOperationTranslate`.
