# Contract: changes to the admin notification bell (foreign module `admin_notifications`)

**Owner of everything here**: `admin_notifications` (`packages/modules/admin_notifications`) and its
contract file `packages/contracts/src/admin-notifications.ts`. All changes are **additive**
(`specs/conventions/contract-surface.md`: interfaces a container binds are additive-only), carry a
changeset, and leave every existing writer and reader behaving exactly as today. Research R-6, R-7.

---

## 1. `RecordAdminNotificationInput` gains `sourceModuleId`

```ts
export interface RecordAdminNotificationInput {
  // … existing fields unchanged …
  /**
   * The writing module's id. When set, the entry is shown, counted and bulk-marked only while that
   * module is effectively present (Principle XVII); `null`/absent keeps today's behaviour.
   */
  sourceModuleId?: string | null;
}
```

Validation in `AdminNotificationService.#create`: `^[a-z_][a-z0-9_]*$`, ≤ 64 chars, else refused
like a bad message scope. Persisted as `admin_notifications.source_module_id`. The record returned
by the port (`AdminNotificationRecord`) gains `sourceModuleId: string | null`.

## 2. Presence filter on the feed

`listForAdmin`, `countUnreadForAdmin`, `markRead` and `markAllRead` take
`presentModuleIds: readonly string[]` beside `includeBroadcasts` (the route computes it per request:
`effectiveState.all().filter(p => p.platformAvailable && p.operatorActivated).map(p => p.moduleId)`),
and add to every statement over `admin_notifications`:

```sql
and (n."source_module_id" is null or n."source_module_id" = any(?::text[]))
```

- `markRead` of a hidden entry answers 404 like an invisible one.
- `markAllRead` does not touch hidden entries, so re-enabling a module restores their unread state.
- `pruneStale` is unchanged (it ranks all rows of a target, hidden or not — a storage guard).

## 3. Two co-transactional methods on `AdminNotificationRecordPort<EM>`

```ts
export interface AdminNotificationRecordPort<EM = unknown> {
  record(input: RecordAdminNotificationInput): Promise<AdminNotificationRecord>;
  recordWithin(em: EM, input: RecordAdminNotificationInput): AdminNotificationRecord;

  /**
   * Delete the entries about a subject — every recipient's (`subjectId`), one person's
   * (`targetAdminUserId`), or one person's entry about one subject (both) — with their per-admin
   * read cursors, on the caller's `em` and transaction. Refuses an input naming neither
   * `subjectId` nor `targetAdminUserId`. Answers how many entries went.
   * Only the caller's own entries (`source_module_id = sourceModuleId`, required) and only
   * personal (`admin_user`) entries unless `includeBroadcasts: true`.
   * Bookkeeping of the bell, not an audited Command of its own: the caller's Command is the write.
   */
  removeBySubjectWithin(em: EM, input: RemoveAdminNotificationsBySubjectInput): Promise<number>;

  /**
   * Mark one person's entries about one subject read (`read_at = now()` where null), on the
   * caller's `em` — only the entries `sourceModuleId` (required) wrote. Answers how many changed.
   */
  markReadBySubjectWithin(em: EM, input: MarkAdminNotificationsReadBySubjectInput): Promise<number>;
}

export interface RemoveAdminNotificationsBySubjectInput {
  subjectType: string;
  subjectId?: string;
  targetAdminUserId?: string;
  sourceModuleId: string;       // required: the calling module's id
  includeBroadcasts?: boolean;  // default false: personal (`admin_user`) entries only
}

export interface MarkAdminNotificationsReadBySubjectInput {
  subjectType: string;
  subjectId: string;
  targetAdminUserId: string;
  sourceModuleId: string;       // required: the calling module's id
}
```

**Scoped by source module (212 review F2).** A subject type is a string any module may write, so
both methods match `source_module_id = sourceModuleId` as well as the subject: another module's
entry about the same subject is neither removed nor marked read, and an entry with no
`source_module_id` is reached by neither. Removal is further restricted to `audience =
'admin_user'` unless the caller passes `includeBroadcasts: true`; `staff_announcements` writes
personal entries only and never passes it. A missing or malformed `sourceModuleId` is refused
before anything is written.

JSDoc keeps the port's opening block (container name `adminNotificationRecordPort`, owner, owner-off
sentence: resolving the port throws `ModuleDisabledError` → 503 `MODULE_DISABLED`). Both methods
carry `command-coverage-ignore` markers with the same reason `recordWithin` carries.

## 4. Schema

One migration in `packages/modules/admin_notifications/src/migrations/` (see `data-model.md` §5):
column `source_module_id`, index `(subject_type, subject_id)`, index
`(target_admin_user_id, subject_type)`.

## 5. Not changed

- The bell routes' paths, payloads and permission (`admin:read` for broadcasts).
- `packages/admin-shell/src/components/notifications/*` — the shell renders `titleMessage` already
  (`notification-text.ts`) and navigates to `linkPath` on click.
- No other writer is converted to pass `sourceModuleId` in this feature (follow-up, see plan).

## 6. Tests (owned by this feature, in the bell's test homes)

The bell package has no vitest configuration of its own, so its new tests live in the backend's
integration tree beside the existing ones:

- `backend/test/integration/admin_notifications/source-module-presence.test.ts` (new):
  `sourceModuleId` validation (refused shape); an entry with
  `sourceModuleId` of a module switched off is absent from list and count, `markRead` 404s,
  `markAllRead` leaves it unread; switching the module on restores it unread; `null` rows unaffected.
- `backend/test/integration/admin_notifications/subject-methods.test.ts` (new):
  `removeBySubjectWithin` refuses an input naming neither `subjectId` nor `targetAdminUserId`;
  removes by subject and by target; rolls back with the caller's transaction;
  `markReadBySubjectWithin` only touches the named person; another module's entry about the same
  subject survives / stays unread; a broadcast about the subject survives unless
  `includeBroadcasts: true`.
- `backend/test/integration/admin_notifications/record-within.test.ts` (existing) stays green.
