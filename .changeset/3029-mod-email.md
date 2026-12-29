---
"@endora-commerce/mod-email": minor
---

The SMTP driver writes a message's `listUnsubscribe` address as the `List-Unsubscribe` header, with `List-Unsubscribe-Post: List-Unsubscribe=One-Click` beside it when the address is `https` (RFC 8058). A message without one, or with an address that is not `http(s)`, gets neither header (#3029).
