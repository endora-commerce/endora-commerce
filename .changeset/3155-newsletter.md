---
'@endora-commerce/mod-newsletter': minor
---

The confirmation e-mail of a newsletter sign-up is sent by the worker, through the new `newsletter.confirmation` queue (#3155). When the mail server does not take it, the worker tries again for about half an hour with the same link, which counts once against the address's limit. An e-mail the server refuses for good is not tried again. A sign-up that was confirmed, ended or replaced meanwhile is sent nothing. Without Redis the API sends the e-mail once, as before.
