---
"@endora-commerce/mod-newsletter": patch
---

One worker at a time sends a campaign's e-mail to a recipient, only that worker writes the result, and a finished send record is neither sent nor written again. A recipient whose worker stopped gets the e-mail from a later job, once 15 minutes have passed. A campaign whose planning was interrupted queues the recipients it had already claimed when the plan runs again, so it no longer stays in *Sending*. The migration adds two empty columns, `claim_token` and `claimed_until`, to `newsletter_send_records`.
