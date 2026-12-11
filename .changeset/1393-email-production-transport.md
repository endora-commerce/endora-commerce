---
"@endora-commerce/mod-email": minor
---

A backend started with `NODE_ENV=production` refuses to boot when no mail transport is configured, instead of writing every transactional e-mail to the log. Set `SMTP_URL`, or `SMTP_HOST` and `SMTP_PORT`; an instance that must not send mail sets `MAIL_DRIVER=console`, which keeps the console driver on purpose. The refusal names the missing input, including the missing half when only one of `SMTP_HOST` and `SMTP_PORT` is set. It runs when the module registers, so the API process, the worker and the `module:*` commands all refuse. Development and test runs keep the console fallback.

The `MAIL_DRIVER`, `SMTP_URL`, `SMTP_HOST` and `SMTP_PORT` declarations say that production refuses to boot without a transport, in English and Polish.
