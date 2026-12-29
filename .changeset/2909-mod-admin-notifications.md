---
"@endora-commerce/mod-admin-notifications": minor
---

A bell entry can be for the administrators who hold a permission (#2909). `adminNotificationRecordPort.record` and `recordWithin` accept `requiredPermission` with `audience: 'all_admins'` and a `sourceModuleId`. The list, the unread count, *Mark as read* and *Mark all read* follow the reader's role as it is at that moment: whoever is given the permission later sees the entry, and whoever loses it does not. The entries of each permission have their own cap of 50.

A migration adds `admin_notifications.required_permission`; existing entries are unchanged. Rolling it back deletes the entries that name a permission.
