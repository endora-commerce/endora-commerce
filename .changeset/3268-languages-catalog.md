---
'@endora-commerce/mod-catalog': minor
---

A sales channel cannot take on a language in which one of its products would use a URL key another product has there: the save is refused with `409 CHANNEL_LANGUAGE_URL_KEY_CONFLICTS`, which gives the number of products and names the first five. Redirects now follow the channel's languages: a Channel or Global key that only a removed language used leads to its product instead of answering "not found", and a key a new language uses answers 307 instead of 308 in the other languages.
