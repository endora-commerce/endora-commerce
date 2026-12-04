---
"@endora-commerce/mod-quote-requests": patch
---

The admin *Create quote request* screen says its running total as money (issue #2001): two places
in the admin language's conventions and the default currency of the chosen sales channel — the
currency the server stamps on the request's lines — as the quote request detail does
(`Total: 12,345.60 EUR`, `Razem: 12 345,60 EUR`). It was the bare decimal (`Razem: 11.49`). Until a
channel is chosen the amount is shown alone, localised. A line group's section summary on the same
screen now carries the currency too. No API, permission or translation key changes.
