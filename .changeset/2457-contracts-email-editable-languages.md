---
"@endora-commerce/contracts": minor
---

`transactionalEmailDetailSchema` (and so `TransactionalEmailDetail`) gains `editableLanguages:
string[]` — the tags a transactional e-mail may be edited and stored under: its own `languages`,
then every content language of a sales channel whose primary language is an enabled translation
language, each once. Code that builds a `TransactionalEmailDetail` by hand has one more field to
fill. The `TemplateEmailPort` and `TemplateEmailSendInput.language` documentation now states the
lookup order a template e-mail follows: the recipient's language across channel, global and module
default content, then English, then the e-mail's first language.
