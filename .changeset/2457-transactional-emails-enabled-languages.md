---
"@endora-commerce/mod-transactional-emails": minor
---

A template e-mail follows every enabled language, and language comes before scope. Its content is
looked up in the recipient's language — the exact tag, then a tag of the same primary language —
across the sales channel's content, the content for all channels and the shipped default, then in
English across the same three, then in the e-mail's first language; a language that is not enabled
is skipped. The e-mail is rendered in the language of the content found, and its embedded blocks
and layouts follow the same order. This changes English and Polish sends too: a `pl-PL` recipient
now gets the shipped Polish default ahead of an English text saved for all channels.

The editor's **Language** list offers the e-mail's languages and every content language of a sales
channel whose language is enabled, named in the admin's language, and the detail response carries
them as `editableLanguages`. `PUT /api/v1/admin/transactional-emails/{code}/content` refuses any
other language with `422 VALIDATION_FAILED`.
