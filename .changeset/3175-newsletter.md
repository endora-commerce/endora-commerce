---
'@endora-commerce/mod-newsletter': minor
---

Campaign and automation e-mails carry `List-Unsubscribe-Post` beside `List-Unsubscribe`, so a mail program can offer its own button that unsubscribes with one click (RFC 8058). `POST /api/v1/newsletter/unsubscribe?token=…` takes the form body the RFC describes, needs no session and answers an empty `200`. Mail programs show the button only for an e-mail whose DKIM signature covers both headers; the mail service that sends it signs it.
