---
"@endora-commerce/mod-staff-announcements": minor
"@endora-commerce/contracts": minor
"@endora-commerce/admin-kit": minor
"@endora-commerce/mod-admin-notifications": minor
"@endora-commerce/platform": patch
---

New module `@endora-commerce/mod-staff-announcements` (`staff_announcements`): announcements written
in the admin panel to all staff or to chosen roles, delivered to the notification bell, with an
optional acknowledgement ("I have read it") and a read report. It ships switched off
(`staff_announcements.enabled`), so installing it changes nothing until an operator turns it on.

`@endora-commerce/contracts` exports the module's schemas from `staff-announcements.ts` (the
audience union, the create / update / publish bodies, the detail, list, report and
*My announcements* shapes, `STAFF_ANNOUNCEMENTS_PERMISSIONS`, `STAFF_ANNOUNCEMENTS_SETTING_CODES`,
`STAFF_ANNOUNCEMENT_ERROR_CODES`) and six error codes in `ERROR_CODES`:
`STAFF_ANNOUNCEMENT_INCOMPLETE`, `STAFF_ANNOUNCEMENT_NOT_DRAFT`, `STAFF_ANNOUNCEMENT_NOT_PUBLISHED`,
`STAFF_ANNOUNCEMENT_VERSION_CONFLICT`, `STAFF_ANNOUNCEMENT_WITHDRAWN`,
`STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED`. `Megaphone` joins the icons an admin action or a
sidebar entry may name, and `@endora-commerce/admin-kit` draws it.

`@endora-commerce/contracts` also carries the bell's port additions: `RecordAdminNotificationInput`
and `AdminNotificationRecord` gain an optional `sourceModuleId`, and `AdminNotificationRecordPort`
gains `removeBySubjectWithin(em, RemoveAdminNotificationsBySubjectInput)` and
`markReadBySubjectWithin(em, MarkAdminNotificationsReadBySubjectInput)`, both new exported input
types. An implementation of that port outside this repository must add the two methods.

`@endora-commerce/mod-admin-notifications`: a bell entry may name the module that wrote it
(`sourceModuleId` on `RecordAdminNotificationInput` and `AdminNotificationRecord`, column
`admin_notifications.source_module_id`). Such an entry is listed, counted and marked read — one or
all — only while that module is switched on; it comes back unread when the module does. Entries
without one behave as before, and no existing writer sets it. The record port gains two methods on
the caller's transaction, both scoped to the calling module's own entries by a required
`sourceModuleId`: `removeBySubjectWithin` (the personal entries about a subject — every
recipient's, one person's, or both — with their read cursors, broadcasts too only with
`includeBroadcasts: true`; refuses an input naming neither) and `markReadBySubjectWithin` (one
person's entries about one subject). The optional
`adminNotificationsModule()` composition now takes `presentModuleIds`.

`@endora-commerce/platform`: the generated first-party module list names
`staff_announcements` (`@endora-commerce/mod-staff-announcements`).
