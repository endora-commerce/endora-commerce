---
"@endora-commerce/mod-newsletter": patch
---

`newsletter_subscriber.erase_for_account` is a declared erasure (manifest `erasureActions`, issue
#2189) and carries the module's erasure grant, so deleting an anonymised account's subscribers —
from the event and from the daily reconciliation — passes a deployment's catch-all or prefix
`admit`. Only an `admit` that names the action exactly can hold it.
`makeEraseSubscribersForAccountCommand` takes an optional `erasure`, and
`NewsletterErasureService` an optional `erasure` grant.
