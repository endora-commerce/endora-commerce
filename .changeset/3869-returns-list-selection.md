---
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-i18n": patch
---

On a phone, each card of the returns list has one check box, named after its case. The box that selects the whole page stands once above the cards instead of on every card (#3869). The selection uses the admin kit's `selectionColumn` and `SelectionBar`; the texts `list.selection.selectAll` and `list.selection.selectRow` of `returns`, and `returns.bulk.selected`, are gone.
