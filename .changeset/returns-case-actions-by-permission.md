---
'@endora-commerce/mod-returns': patch
---

The case page of a return in the administration panel offers only what the case's status and the operator's role allow. *Authorize* and *Reject* follow the configured status graph, as *Move to …* already did, so a settled case is no longer offered a rejection the API refuses. Without `returns:write` the page is read-only: no action, settlement form, shipment, comment or consent control. The order is a link only with `orders:read`, and the corrective invoice only with `invoices:read` while the invoices module is on.
