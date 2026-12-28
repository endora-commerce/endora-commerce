---
'@endora-commerce/mod-catalog': minor
---

A sales channel cannot take on a language in which one of its products would share a URL key with another product there, a key stored for that language included: the save is refused with `409 CHANNEL_LANGUAGE_URL_KEY_CONFLICTS`, which gives the number of products, names the first five and lists up to 50. A redirect of another product does not stop a language: it is removed where a product uses its key. Redirects now follow the channel's languages: a Channel or Global key that only a removed language used leads to its product instead of answering "not found", and a key a new language uses answers 307 instead of 308 in the other languages.
