---
"@endora-commerce/mod-returns": patch
---

Choosing a return delivery method for a return case records, in the audit-log entry
`return_case.select_delivery_method`, the chosen method's id and who bears the cost, and no longer
the cost itself (`appliedReturnCost`). The buyer is still answered the cost and the case still
stores it; a report that read it from the entry reads it from the case or from the method the entry
names. Entries recorded before the upgrade are left as they are.
