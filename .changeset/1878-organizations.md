---
"@endora-commerce/mod-organizations": minor
---

A tax-ID lookup the registry did not answer (`deferred`) is repeated automatically: after 5 minutes, 30 minutes, 2 hours and 12 hours, then it gives up and leaves it to the operator (#1878). "Not registered" is an answer and is never repeated, a registry that says it is unavailable or busy uses up no attempt, and a Polish number is not asked about again while the setting for Polish sources is `gus`. The VAT validation panel says when the next attempt is, or that the attempts have ended. An operator who approves, rejects, blocks or edits the organization, or corrects its tax ID, ends the attempts, and an answer that arrives afterwards is not stored.

A migration adds `tax_id_retry_at`, `tax_id_retry_attempts` and `tax_id_retry_since` to `organizations`. It schedules only organizations pending verification whose unanswered lookup is at most 30 days old and had a registry to ask.

`organizationsTaxIdClients.vies` may have `unavailableCountries()`, which a composition that contributes its own client can add; without it every country is asked.
