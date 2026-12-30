---
"@endora-commerce/mod-inventory": patch
---

The cart counts what can be ordered in the warehouses an order of the same organization draws from (#3840). A line whose pieces are only in a warehouse the organization is not assigned is shown as sold out before the order is placed, as the order would be refused.
