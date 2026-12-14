---
"@endora-commerce/mod-staff-announcements": minor
"@endora-commerce/contracts": minor
"@endora-commerce/admin-kit": minor
---

New module `@endora-commerce/mod-staff-announcements` (`staff_announcements`): announcements written
in the admin panel to all staff or to chosen roles, delivered to the notification bell, with an
optional read confirmation and a read report. It ships switched off
(`staff_announcements.enabled`), so installing it changes nothing until an operator turns it on.

`@endora-commerce/contracts` exports the module's schemas from `staff-announcements.ts` (the
audience union, the create / update / publish bodies, the detail, list, report and
*My announcements* shapes, `STAFF_ANNOUNCEMENTS_PERMISSIONS`, `STAFF_ANNOUNCEMENTS_SETTING_CODES`,
`STAFF_ANNOUNCEMENT_ERROR_CODES`) and six error codes in `ERROR_CODES`:
`STAFF_ANNOUNCEMENT_INCOMPLETE`, `STAFF_ANNOUNCEMENT_NOT_DRAFT`, `STAFF_ANNOUNCEMENT_NOT_PUBLISHED`,
`STAFF_ANNOUNCEMENT_VERSION_CONFLICT`, `STAFF_ANNOUNCEMENT_WITHDRAWN`,
`STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED`. `Megaphone` joins the icons an admin action or a
sidebar entry may name, and `@endora-commerce/admin-kit` draws it.
