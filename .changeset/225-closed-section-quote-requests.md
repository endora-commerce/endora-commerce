---
'@endora-commerce/mod-quote-requests': minor
---

`GET /api/v1/quote-requests` takes an optional `section=current|closed` (spec 225). With it, the reply holds that section's quotes, in the list's order and shape, and gains `counts: { current, closed }`, counted under the same visibility rule as the rows: an unshared quote, or one the caller may not see, is neither listed nor counted. *Closed* is *Canceled*, *Expired* and *Superseded*; *Completed* and every other status are current. Without `section` the reply is unchanged, closed quotes included and no `counts`. Any other `section` value is `400 VALIDATION_FAILED`; a client that sent an unknown `section` before, which was ignored, is now refused.

**Upgrade note.** The storefront's quote list gains the *Closed* section on upgrade: it opens on the current quotes, and quotes closed before the upgrade are under *Closed* at once (`/quote-requests/closed`). Links to a closed quote and submitting it again keep working. Nothing to run.
