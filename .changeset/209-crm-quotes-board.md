---
"@endora-commerce/mod-crm": minor
---

Quote-led mode across the CRM screens (`specs/209-quote-led-crm/` FR-030, FR-032, FR-040,
FR-056, A-4). `/crm/board` is the *Quotes board*: no list toggle, no create, and quote cards
move between open stages only. The list and the create address lead to it, the create address
with a notice to start the sale with a quote. A quote's Opportunity opens on its quote's page,
with the tab and Event mapped. Wherever CRM names it (panels, board, calendar, analytics, Events)
it reads as the quote number, and it is plain text for a reader without `rfqs:handle`. The
create-from-Opportunity buttons are hidden in the mode, and a quote's title, owner and value
are read only. The new *Quote triggers* workflow tab (mode only) maps each quote trigger to a
stage and says when the Quote Requests module is needed. The `closed` stage kind is offered in
the mode, with its own mark. Quote-led refusals are worded by code. With the mode off nothing
changes.
