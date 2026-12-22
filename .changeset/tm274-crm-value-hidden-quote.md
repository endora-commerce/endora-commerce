---
'@endora-commerce/mod-crm': patch
---

The computed value of an Opportunity counts a linked quote request that `quote_requests.visibility` hides from the administrator whose request recalculates it, so the stored figure does not depend on who caused it. A hidden quote request is not named among the documents the figure leaves out.
