---
"@endora-commerce/mod-quote-requests": minor
---

The Organization screen's Sales tab gets a **New quote request** panel (`organization.detail.sales`, gated `rfqs:handle`) with **New quote request**: it opens the create screen with the Organization as the branch and a way back to the Sales tab. On return the panel says the quote request was created, naming its number when it can be read. The panel needs neither CRM nor Projects, and alone it makes the Sales tab available. The create screen reads its `returnTo` through the kit's `readReturnTo`, so it refuses the same addresses the detail screen does, control characters and whitespace included.
