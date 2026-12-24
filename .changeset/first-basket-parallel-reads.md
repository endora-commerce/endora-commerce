---
"@endora-commerce/mod-carts": patch
---

Several first reads of a basket at once no longer fail with `409 VERSION_CONFLICT` (issue #3097). A storefront page asks for the basket more than once, and for a customer or an anonymous token without one each read tried to open it; all but the first failed on the unique index. The insert now yields to the basket another read opened, and every read answers that basket. The lines of a rejected basket are still brought back once, by the read that opened the new basket.
