---
'@endora-commerce/mod-i18n': patch
---

The message of `INVALID_TRANSITION` with `details.code: 'customer_erased'` (issue #905), in English and Polish: a customer who deleted their account takes no new or changed refund account number, and the transfer can still be made and marked as paid out without one. And the message of `details.code: 'no_refund_owed'`: no refund is owed on the case, or it has been paid out, so no account number can be added or changed, while the number on record can still be deleted.
