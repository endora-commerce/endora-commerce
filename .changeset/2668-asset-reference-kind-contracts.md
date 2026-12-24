---
'@endora-commerce/contracts': minor
---

**Breaking.** `AssetReferenceKind` gains `filter_landing_page_content` and is marked `@extensible`. A consumer that meets a kind it does not know shows the reference by its label, without a kind.

**Breaking** (ruling D-307), for code that calls the methods that return the type: `assetReferenceRegistry` `findReferences` and `findReferencesMany`, and `assetsLibraryPort` `upload`, `getAsset`, `patchAsset` and `replace`. An exhaustive `switch` or `Record` over the kind has to handle the new value and keep a default branch.
