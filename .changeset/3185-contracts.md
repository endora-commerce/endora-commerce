---
'@endora-commerce/contracts': minor
---

The detail of a newsletter automation has `runs`, the number of its runs by how they stand (`automationRunCountsSchema`), with the new `expired` for a run whose step was more than seven days late (#3185). The list and the detail have `sendsOnActivation`, how many waiting subscribers get their next e-mail at once when a paused automation is activated.
