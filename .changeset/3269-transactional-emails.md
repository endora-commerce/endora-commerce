---
"@endora-commerce/mod-transactional-emails": minor
---

Links to products and categories in an e-mail open the page of the e-mail's sales channel, in its language: the channel's *Storefront URL*, language prefix and URL key. They were the Global key on the address the admin panel was built with. A product or category with no page in that shop is shown without a link. When the links cannot be looked up, the e-mail is sent without them and a warning is logged. The module now depends on `catalog`.
