---
'@endora-commerce/contracts': minor
---

`AssetReferenceKind` gains `filter_landing_page_content` and is marked `@extensible`. A consumer that meets a kind it does not know shows the reference by its label, without a kind. This is a break of the methods that return the type, ruled under D-307: `assetReferenceRegistry` `findReferences` and `findReferencesMany`, and `assetsLibraryPort` `upload`, `getAsset`, `patchAsset` and `replace`. An exhaustive `switch` or `Record` over the kind has to handle the new value and keep a default branch.
