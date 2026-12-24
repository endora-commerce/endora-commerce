---
"@endora-commerce/contracts": minor
---

The organization form's `vatStatus` declares `systemValues: ['vat_payer']`, the status a personal
organization is now created with; it was `['vat_exempt']`. A deployment's tightening of `vatStatus` that
leaves out `vat_payer` is refused with `rule-excludes-system-value`; one that leaves out `vat_exempt` is
accepted.
