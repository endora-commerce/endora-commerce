---
'@endora-commerce/mod-newsletter': patch
---

Daily newsletter maintenance clears proposals only after their recorded confirmation-link expiry, keeps pending signups and their IDs, and leaves proposals without a stored expiry untouched. It removes confirmation-send timestamps aged 24 hours or more.
