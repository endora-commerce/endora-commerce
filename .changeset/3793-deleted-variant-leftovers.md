---
'@endora-commerce/mod-inventory': patch
---

A deleted variant no longer leaves stock or back-in-stock requests that look live.

- When a product starts counting stock per variant, a reservation for a variant that was deleted meanwhile moves to a row that counts nowhere once the write is stored. It is in no total and not in the stock export, and cancelling the order still gives the pieces back. A row such a variant kept from an earlier time stops counting then too. If that step fails, the write is stored all the same, and the module does it at its next start.
- A quantity written for a variant whose row already counts nowhere, because the variant was deleted while the write waited, is refused: `PUT /api/v1/admin/inventory/levels` answers `422`, and a stock file reports the row as `unknown variant_id` and stores the others.
- A back-in-stock request for a variant the product no longer has is cancelled without an e-mail: when the variant is deleted, when the module starts after a deletion it missed, and when the product's shared stock returns, which now tells only those waiting for a variant the product still has, or for none. A message already being sent is finished; a cancelled request is never sent.

Issue #3793.
