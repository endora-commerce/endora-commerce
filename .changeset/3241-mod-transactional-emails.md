---
"@endora-commerce/mod-transactional-emails": minor
---

The transactional e-mail editor opens in the administrator's language where the e-mail has content in it, and otherwise in the default content language of the sales channel (#3241). For the e-mail of all channels that is the shop's default channel. The editors of an e-mail block and of an e-mail template open in the administrator's language too. Which language is saved or sent does not change.

`GET /api/v1/admin/transactional-emails/{code}` without `language` answers that content. Before, it answered the e-mail's first language. A client that needs a certain language names it.
