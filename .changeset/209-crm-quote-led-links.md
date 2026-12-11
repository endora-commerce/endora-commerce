---
"@endora-commerce/mod-crm": minor
---

`specs/209-quote-led-crm/` research R-13, FR-032, A-4: while quote-led mode is on, a link to an
active quote's Opportunity leads to the quote's page. The bell entry and the event reminder
e-mail are built per recipient: the quote page (its CRM events tab for an Event) for one who holds
`rfqs:handle`, and no link for anybody else. A mention chip of such an Opportunity names the
quote and leads to it, or shows the quote's number with no link to a reader without
`rfqs:handle`. A global search hit leads to the quote for a searcher who may open quotes. A
classic Opportunity, and every Opportunity while the mode is off, links as before.
