---
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-google-analytics": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-transactional-emails": patch
---

An empty column of a loaded record is compared in a way that also finds `undefined`, which is what the ORM puts there. No result changes (#3257).
