---
'@endora-commerce/mod-newsletter': minor
---

A campaign checks each recipient again right before the e-mail is sent (#3436). A subscriber who left the newsletter, was deleted or whose address was suppressed since the campaign began gets nothing, and the send record ends as `skipped`. The campaign's statistics count them; they are no failure.
