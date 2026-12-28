---
"@endora-commerce/mod-quote-requests": minor
---

The admin quote request list shows one status per quote — *Not shared*, *Awaiting customer* or *Pending* for an open quote, the stored status for a closed one — and who made the quote in a new **Origin** column (*Admin* or *Customer*), with a filter beside the status filter that `?source=admin|customer` in the address also sets; a phone's card names the origin too. `GET /api/v1/admin/quote-requests` takes `source=admin|customer` and answers `source` on each row; it stays the same after the quote is approved, canceled or expired. The **Sharing** filter moved under *More filters*. Saved views store the new filter and column; a view saved earlier keeps its own columns.
