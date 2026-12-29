---
"@endora-commerce/contracts": minor
---

`RecordAdminNotificationInput` accepts `requiredPermission`: an `all_admins` entry of the notification bell for the administrators who hold that permission code, asked when the bell is read (#2909). `AdminNotificationRecord` answers it. Both fields are optional, and an entry without one behaves as before.
