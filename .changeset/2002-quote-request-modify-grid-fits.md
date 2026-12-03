---
"@endora-commerce/mod-quote-requests": patch
---

The admin quote request *Modify* tab's line grid fits its card (issue #2002). Its seven column
tracks used to switch on at the viewport's `md` breakpoint, so on a medium window, or whenever the
detail's sidebar zone was shown, the line value and the line actions rendered outside the card.
The tracks are now keyed to the lines section's own width (a CSS container query): the full row
where the section is at least 64rem wide, two columns of labelled cells from 30rem, one column
below that, with a rule between lines where a line wraps. Nothing scrolls sideways, so the product
picker's options are still not clipped. No API, permission or translation key changes.
