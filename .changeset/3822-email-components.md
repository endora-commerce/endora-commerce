---
'@endora-commerce/email-components': patch
---

The default footer says "This is an automatic message from our store." It no longer speaks of an account, which a guest does not have (#3822). A shop set up before this release has the former default stored; it is still recognised as the default, so its e-mails get the new sentence in their language.
