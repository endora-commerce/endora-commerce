---
"@endora-commerce/mod-crm": minor
---

`specs/209-quote-led-crm/` FR-054: CRM analytics count an opportunity in a *closed (not lost)*
stage only as closed — in the handling time's total, never in its won or lost split, and never in
rep effectiveness. Nothing changes while no stage has the `closed` kind.
