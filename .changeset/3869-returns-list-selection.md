---
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-i18n": patch
---

On a phone, each card of the returns list and of the orders list has one check box, named after its case or order. The box that selects the whole page stands once above the cards instead of on every card (#3869). Both lists use the admin kit's `selectionColumn` and `SelectionBar`; the texts `list.selection.selectAll` and `list.selection.selectRow` of `returns` and `orders`, and `returns.bulk.selected` and `orders.bulk.selected`, are gone.
