---
'@endora-commerce/mod-newsletter': patch
---

Daily newsletter maintenance now clears expired signup proposals and trims confirmation-send timestamps older than 24 hours. Pending signups keep their ID, and proposals without a recorded expiry remain unchanged.
