---
'@endora-commerce/mod-orders': minor
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payment-methods': patch
---

An order keeps the names of its delivery and payment method in the language it was placed in, the one its product names are kept in. Before, it kept the first name in the record, so a Polish order said *Courier* and *Cash on delivery* on its page, in its e-mails and on its invoice. A method without a name in that language falls back as at checkout: its `default` name, then English, then any other. Orders already placed keep the names they have.

`@endora-commerce/contracts` gains `pickMethodName`, the rule that checkout, the buyer's preferences and placement now share.
