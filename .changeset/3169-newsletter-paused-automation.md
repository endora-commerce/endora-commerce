---
"@endora-commerce/mod-newsletter": minor
---

A paused automation holds the subscribers already in it. No step is sent while it is paused; after *Activate* each goes on from the step they waited for, at once when it fell due during the pause, else at its original time. The wait after a late e-mail counts from the moment it was sent, and no step is sent twice.

Every automation step has an `id`, and an edit of a paused automation keeps the waiting subscribers at their step: a step added before it is not sent to them, a removed one is replaced by the step that took its place. A migration gives the steps of the stored automations their ids and records on `newsletter_send_records` which step was sent (`step_id`). The builder and the list of automations say what a pause does.

The automation step worker follows `newsletter.rate_limit_per_second`, as the campaign send worker does.
