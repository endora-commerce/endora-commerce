---
'@endora-commerce/mod-newsletter': patch
---

A newsletter campaign no longer stays `sending` for good when its plan failed for the last time after it had reserved recipients, or when the queue lost the jobs of the recipients who still wait: it is planned again within ten minutes, and nobody gets the e-mail twice. If that does not succeed within 24 hours, the recipients still waiting are marked failed and the campaign ends.
