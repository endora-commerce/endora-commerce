---
"@endora-commerce/contracts": minor
---

**Breaking.** A deployment whose own rule for an organization's `vatStatus` leaves out `vat_payer` does not start. The
organization form's `vatStatus` declares `systemValues: ['vat_payer']`, the status a personal
organization is now created with; it was `['vat_exempt']`. Such a rule is refused with
`rule-excludes-system-value`; one that leaves out `vat_exempt` is accepted.
