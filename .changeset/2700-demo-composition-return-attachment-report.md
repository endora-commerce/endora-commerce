---
'@endora-commerce/demo-composition': patch
---

Issue #2700 — `demo reset` now deletes the demo organization's unclaimed return uploads (rows with no case and an expiry) together with its return cases, and reports the attachment files it leaves in object storage. Before the attachment rows are deleted it counts their stored files per storage backend and key prefix (`returns/<organizationId>/`, `returns/guest/`), leaving out rows with no stored file and legacy rows linked to a media-library asset, and the report line for the return cases names each backend, prefix and count, with how many of them were unclaimed uploads. No file is deleted; the delete order is unchanged.
