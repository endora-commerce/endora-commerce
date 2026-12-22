# @endora-commerce/mod-staff-announcements

## 0.116.0

### Minor Changes

- ef7551b: New module `@endora-commerce/mod-staff-announcements` (`staff_announcements`): announcements written
  in the admin panel to all staff or to chosen roles, delivered to the notification bell, with an
  optional acknowledgement ("I have read it") and a read report. It ships switched off
  (`staff_announcements.enabled`), so installing it changes nothing until an operator turns it on.

  `@endora-commerce/contracts` exports the module's schemas from `staff-announcements.ts` (the
  audience union, the create / update / publish bodies, the detail, list, report and
  _My announcements_ shapes, `STAFF_ANNOUNCEMENTS_PERMISSIONS`, `STAFF_ANNOUNCEMENTS_SETTING_CODES`,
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

### Patch Changes

- 23edd38: Add `useFocusFirstInvalid` to `@endora-commerce/admin-kit/lib`: after a refused submit it moves the
  focus to the first field marked `aria-invalid="true"` inside the form, so a screen-reader user hears
  that field's name and error and the cursor is where the fix is typed (WCAG 3.3.1, 4.1.3).

  ```tsx
  const invalid = useFocusFirstInvalid<HTMLFormElement>();
  // <form ref={invalid.containerRef} onSubmit={…}> … call invalid.refuse() where the submit stops
  ```

  `refuse()` takes effect after the render that marks the fields. Pass a ref you already hold as the
  optional argument to reuse it as the container.

  `@endora-commerce/mod-tasks` and `@endora-commerce/mod-staff-announcements` use it instead of their
  own private copies; their forms behave as before. No existing export changes.

- ea1d062: An announcement id that is not a UUID now answers `404 NOT_FOUND` on every `:id` route of staff
  announcements — read, update, delete, publish, withdraw, the read report, open and acknowledge —
  the same answer as a well-formed id that names no announcement, instead of `400 VALIDATION_FAILED`.
  `staffAnnouncementIdParamsSchema` types `id` as a plain string; the announcement, inbox and report
  services refuse an id of any other shape with the module's not-found error before reading anything.
- Updated dependencies [44b600e]
- Updated dependencies [44b600e]
- Updated dependencies [838c498]
- Updated dependencies [323c91c]
- Updated dependencies [367e953]
- Updated dependencies [7ee8d55]
- Updated dependencies [5831227]
- Updated dependencies [12847a1]
- Updated dependencies [9e65edd]
- Updated dependencies [e511c7a]
- Updated dependencies [e511c7a]
- Updated dependencies [abbf2c1]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [2811bd2]
- Updated dependencies [6a1ef1e]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [d641f32]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [7f945fa]
- Updated dependencies [457f2e0]
- Updated dependencies [b1ee0f1]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [95198d9]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [0f56129]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [7ead938]
- Updated dependencies [cf6a91c]
- Updated dependencies [30c1a96]
- Updated dependencies [23edd38]
- Updated dependencies [ef7551b]
- Updated dependencies [a0b13b8]
- Updated dependencies [f722f67]
- Updated dependencies [b36560d]
- Updated dependencies [7dd4562]
- Updated dependencies [0dcde83]
- Updated dependencies [0493170]
- Updated dependencies [6c659b1]
- Updated dependencies [2c3993f]
- Updated dependencies [bddf732]
- Updated dependencies [cbdc389]
- Updated dependencies [fb935bf]
- Updated dependencies [f580898]
- Updated dependencies [ae19cc9]
- Updated dependencies [00b5fd4]
- Updated dependencies [8bffebd]
- Updated dependencies [ba5da6e]
- Updated dependencies [fa9fe18]
- Updated dependencies [dac0dc1]
- Updated dependencies [3a61e36]
- Updated dependencies [00447f7]
- Updated dependencies [af99e8f]
- Updated dependencies [0e63690]
- Updated dependencies [e2bde49]
- Updated dependencies [2858fe7]
- Updated dependencies [1488312]
- Updated dependencies [ee78e70]
- Updated dependencies [d6817f3]
- Updated dependencies [d6817f3]
- Updated dependencies [ee78e70]
- Updated dependencies [6f34a6d]
- Updated dependencies [5f0187d]
- Updated dependencies [18e5e64]
- Updated dependencies [c17c7fb]
- Updated dependencies [4298b01]
- Updated dependencies [2b95124]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [bd05b02]
- Updated dependencies [05addda]
- Updated dependencies [bba807c]
- Updated dependencies [1ac806e]
- Updated dependencies [09e7995]
- Updated dependencies [db66572]
- Updated dependencies [db66572]
- Updated dependencies [f3c2d7c]
- Updated dependencies [f3c2d7c]
- Updated dependencies [ea1d062]
  - @endora-commerce/contracts@0.116.0
  - @endora-commerce/admin-kit@0.116.0
  - @endora-commerce/platform@0.116.0
