---
"@endora-commerce/mod-crm": minor
---

Stall analytics (#382). The CRM analytics screen gains a *Stalled opportunities* section with three figures, each with its chart and a table of the same numbers:

- *Stalled now* — how many open opportunities are stalled, overdue or both, with their value per currency, full and weighted by each status's win probability.
- *Stalls over time* — the stalls recorded per day or month, those that crossed their threshold apart from those recorded without a notification.
- *After stalling* — what became of the opportunities that stalled in the range: won, lost, closed, moved on or still stalled, with their value when they stalled.

The first and third can be broken down by sales rep, status, source or organization. *Average time in status* now shows each status's alert threshold and how many stays were over it. Three new endpoints answer the figures: `GET /api/v1/admin/crm/analytics/stalled-now`, `/stall-trend` and `/stall-outcomes`, gated `crm:analytics`. The command palette finds the analytics screen by *stalled*, *stuck*, *stale* and *idle*.
