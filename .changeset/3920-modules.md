---
'@endora-commerce/mod-inventory': minor
'@endora-commerce/mod-organizations': minor
'@endora-commerce/mod-catalog': minor
---

The strategy `defined_order` is not saved without a warehouse in its list (`422 FULFILMENT_WAREHOUSE_ORDER_REQUIRED`), in the settings, on an organization and on a product (issue #3920). One that is stored so already takes stock as `default_first` does instead of refusing every order.
