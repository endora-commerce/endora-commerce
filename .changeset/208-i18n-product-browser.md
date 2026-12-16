---
"@endora-commerce/mod-i18n": minor
---

The `core` bundle gains the product browser's quantity, selection-view and already-added keys, in en and pl (`specs/208-quote-line-editing/`): `productBrowser.quantity`, `productBrowser.quantity.row`, `productBrowser.quantityInvalid`, `productBrowser.quantityInvalid.field`, `productBrowser.selectionView`, `productBrowser.selectionView.remove`, `productBrowser.selectionView.actions`, `productBrowser.alreadyAddedMarker`, the plural group `productBrowser.action.confirmProducts.{one,few,many,other}`, and the attribute filter bar's `productBrowser.filters.{title,productGroup,variantGroup,variantHelp,attribute,value,choose,yes,no,valuePlaceholder,numberInvalid,add,active,chip,remove,clearAll,noMatches,notAllowed,notAllowedUnknown,loading,loadError,empty}`. They are used by `@endora-commerce/admin-kit`'s `ProductBrowserDialog` of the same release.
