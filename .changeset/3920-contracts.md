---
'@endora-commerce/contracts': minor
---

`resolveAllocations` takes stock as `default_first` does when the strategy is `defined_order` and its list of warehouses is empty (issue #3920); a list with none of the order's warehouses still refuses the order. `definedOrderWithoutWarehouses` says whether a strategy lacks its list, and `FULFILMENT_WAREHOUSE_ORDER_REQUIRED` is the answer where one is saved so.
