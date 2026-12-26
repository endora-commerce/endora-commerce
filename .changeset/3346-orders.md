---
'@endora-commerce/mod-orders': minor
---

An order records the language it was placed in (`orders.language`), and its e-mails are written in it: the storefront pages' language at checkout; for an order an operator, an integration or a job places, the buyer's account language when the channel offers it, else the channel's default. The external order API also takes the language from `Accept-Language`. The names of the products and methods are stored in the same language. An order placed before this gets the account's language, by the same rule, when a message is sent.
