---
'@endora-commerce/mod-dictionaries': patch
---

**The dictionary seed no longer crashes when the API and the worker start at the same time on a new database** (issue #2130). Both processes add the shipped countries and their Polish names at startup. They used to both add the same rows, and the slower one stopped with a duplicate-key error. Now a row that is already there is skipped, so both processes start, and each row is added once. The seed's summary counts only the rows that this process added. One more case is now skipped instead of stopping startup: a shipped country whose three-letter code, numeric code or default flag another country already uses. Rows that already exist are still never changed.
