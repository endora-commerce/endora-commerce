---
'@endora-commerce/contracts': minor
---

`OrderRecord.language` (optional): the language an order was placed in, `null` on an order placed before it was recorded. New `accountMessageLanguage(channel, preferredLanguage)`, the one rule for the language of a message to a customer account, and `requestLanguageNamed(channel, header)`, the channel language an `Accept-Language` header names or `undefined`. `orderEmailLanguagePort.languageOf` answers the order's language, else that rule.
