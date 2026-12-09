---
"@endora-commerce/mod-carts": patch
---

An organization cart's approval covers the lines (product, variant, quantity, unit price) and the payer it was approved with. Replacing the lines through `cartWritePort.replaceItemsForCustomer` (a reorder, an accepted quote), merging guest lines in at sign-in, choosing, clearing or resetting the payer, and storing a moved price after a placement refusal now send an approved cart back to pending approval, and a submitted one back to its buyer, as a line edit already did. The approval stores a fingerprint of the cart's contents in the new `carts.approved_contents_fingerprint` column; `cartPlacementApplyPort.awaitsApproval` takes an optional second `EntityManager` argument and an optional `cart.id`, and answers an approved basket whose contents no longer match as awaiting approval. The migration sends every approved cart that can still be ordered and has no recorded contents back to pending approval.
