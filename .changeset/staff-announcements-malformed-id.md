---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-staff-announcements": patch
---

An announcement id that is not a UUID now answers `404 NOT_FOUND` on every `:id` route of staff
announcements — read, update, delete, publish, withdraw, the read report, open and acknowledge —
the same answer as a well-formed id that names no announcement, instead of `400 VALIDATION_FAILED`.
`staffAnnouncementIdParamsSchema` types `id` as a plain string; the announcement, inbox and report
services refuse an id of any other shape with the module's not-found error before reading anything.
