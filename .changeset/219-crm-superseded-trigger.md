---
"@endora-commerce/mod-crm": minor
---

Quote-led mode gains the built-in trigger `superseded`: when a shared quote closes its base, the base's
opportunity moves to the stage mapped to it, from `rfq.superseded.v1` or, if that event was missed, from
the sweep's catch-up. A new installation maps it on first switch-on; an installation that already switched
quote-led mode on keeps it unmapped and must map it by hand on the trigger mapping screen.
`SetValueCountingStatusesRequest.quoteRequest` accepts `Superseded`; stored sets are not changed.
