---
'@endora-commerce/mod-crm': patch
---

Changes to the opportunity workflow (statuses, transitions, mappings) take turns. A correct change sent at the same moment as another one, or while the quote-led defaults were being added after the mode was switched on, could be refused with 422 `transition_unknown_status`, and a status deleted while a transition to it was being added could leave that transition behind; every later change to the workflow was then refused. The upgrade removes such transitions (migration `Migration20270102T094533CrmRemoveTransitionsWithoutStatus`) and no others.
