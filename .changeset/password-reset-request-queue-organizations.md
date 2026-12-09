---
"@endora-commerce/mod-organizations": minor
---

`POST /api/v1/auth/password-reset/request` counts the request in the throttle, queues `{ normalizedEmail, salesChannelId, language, origin }` on `organizations.password_reset.request` for every address and answers an empty `202`; it no longer looks the account up or writes a token. A worker process consumes the queue: it looks the address up, mints the token and sends the `customer_password_reset` e-mail. The token and the link are never part of a job. A job is tried up to five times; a retry after a failed send mints a new token, which retires the unsent one, and a job whose e-mail was sent is not sent again. A deployment with no worker process sends no reset e-mails.

A request the throttle refuses queues a `throttled` job `{ normalizedEmail, retryAfterSeconds }` on the same queue, at most one per address per delay (a Redis `SET NX` claim that expires with the delay), whether or not an account has the address; the worker writes the `customer_account.authentication_throttled` audit log entry when one has. See the 0.115.0 upgrade notes.
