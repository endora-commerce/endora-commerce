---
"@endora-commerce/mod-crm": minor
---

Quote-led mode on the quote's page (`specs/209-quote-led-crm/` FR-020 – FR-026): for a quote
that has its own Opportunity, five tabs — *Events*, *Notes*, *Internal messages*, *Attachments*,
*Sales history* (`crm.*` ids, before the quote's own History) — and the tabs other modules add to
an Opportunity (Tasks, …), forwarded. They are the Opportunity page's own tabs, writing through
CRM's routes: `crm:read` reads them, `crm:write` adds. One pairing request per quote page
(`GET quote-requests/:id/pairing`); none is drawn with the mode off, without a pairing, or for a
reader the pairing refuses.

The Opportunity's history names a move a quote trigger caused (the trigger and the quote), and
a trigger that moved nothing because the move was refused or the Opportunity was closed
(`crm.quote_trigger.outcome`, now audited for those two outcomes only). A quote is a link only
for a reader who may open quotes. `opportunityHref` decides where every link to an Opportunity
leads (research R-13, A-4).
