---
"@endora-commerce/contracts": minor
---

An e-mail block's and e-mail template's detail (`EmailBlockDetail`, `EmailTemplateDetail`) now carries `editableLanguages`: the languages it may be written in, taken from the content languages of the sales channels it can be used in, as an e-mail's are (#3776). `languages` is now optional when you create a block or template (`CreateEmailBlockRequest`, `CreateEmailTemplateRequest`); leave it out and the server picks the languages. A request that names them still works as before. New: `emailEmbedPreviewQuerySchema` and `emailEmbedPreviewSchema` (`EmailEmbedPreviewQuery`, `EmailEmbedPreview`), which describe the blocks and templates an e-mail preview shows and the language each one is shown in.
