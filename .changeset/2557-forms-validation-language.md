---
"@endora-commerce/mod-forms": patch
---

A refused form submission's built-in field sentences (`validation.<code>` of the forms bundle) are read in the submission's language for every language enabled on the Languages screen, not only English and Polish: a `de-DE` submission reads the German sentence, with the Translations screen's wording applied. A language that is not enabled reads English. A sentence the operator wrote for a field on the form still comes first.
