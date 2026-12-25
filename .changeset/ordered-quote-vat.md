---
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-orders": patch
---

A quote request that became an order shows the VAT its order was placed with, in the buyer's and the
administrator's detail and list replies and in the PDF. It showed the buyer's present rate, so a later
change of the organization's VAT status changed what an ordered quote said. Where the order charged
several rates, the detail prints a VAT row per rate and the PDF each line at its own; where the
order's rates cannot be read, the quote shows net amounts and no VAT.
