---
'@endora-commerce/mod-crm': patch
---

The computed value of an Opportunity counts a linked quote request that `quote_requests.visibility` hides from the administrator whose request recalculates it, so the stored figure does not depend on who caused it. A hidden quote request is not named among the documents the figure leaves out.

In quote-led mode an Opportunity whose quote request is hidden from the reader no longer names it: the list, the detail, the calendar, references and search show neither its number nor its id, and the bell and the reminder e-mail decide it for their recipient. Changing or removing a link to a hidden quote request answers 404.
