---
'@endora-commerce/mod-catalog': patch
---

The audit log entry of a product edit now shows every field the edit can write, before and after. Until now a changed SKU was missing from the state after the edit, and the attribute set, the categories, the stock settings and the fulfilment strategy were only named, without their values. The entry of a variant edit now shows the variant's attribute values after the edit too, and a variant edit that changes nothing records none.
