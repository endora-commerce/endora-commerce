---
"@endora-commerce/cli": minor
---

The deployment files `endora new instance` writes hand the backend `MAIL_DRIVER` beside `SMTP_URL`, with an empty line in the `.env.example`. The sentence for an empty `SMTP_URL` no longer promises a console mailer: a production backend with neither `SMTP_URL` nor `MAIL_DRIVER=console` refuses to boot.
