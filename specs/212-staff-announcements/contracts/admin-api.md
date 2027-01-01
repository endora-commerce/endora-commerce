# Contract: Admin HTTP API — staff announcements

**Owner**: `staff_announcements`. **Schemas**: `packages/contracts/src/staff-announcements.ts`
(Zod, the source of truth — Principle II), re-exported from the contracts barrel. All routes are
registered through `ctx.routes` (gated on the module's effective state: 503 `MODULE_DISABLED` while
off, Principle XVII). Guards are declared as the route's `preHandler`
(`module-admin-surfaces.md` item 3). Error envelope and `ERROR_CODES` are the platform's.

Codes used below:

| Code | HTTP | When |
| --- | --- | --- |
| `NOT_FOUND` | 404 | unknown id, a draft's report, a non-recipient on `/my-announcements/:id*`, a withdrawn announcement on `open` |
| `VALIDATION_FAILED` | 400 | body/query fails the Zod schema |
| `STAFF_ANNOUNCEMENT_INCOMPLETE` | 422 | publish with empty title, body or audience, or a role that no longer exists; `details.fields: { title?, body?, audience? }` with reason tokens `required` / `role_missing` |
| `STAFF_ANNOUNCEMENT_NOT_DRAFT` | 409 | update / delete / publish of a published or withdrawn announcement |
| `STAFF_ANNOUNCEMENT_NOT_PUBLISHED` | 409 | withdraw of a draft or an already withdrawn announcement |
| `STAFF_ANNOUNCEMENT_VERSION_CONFLICT` | 409 | `expectedVersion` stale |
| `STAFF_ANNOUNCEMENT_WITHDRAWN` | 409 | acknowledge on a withdrawn announcement by one of its recipients (edge case "stale screen") |
| `STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED` | 409 | acknowledge on an announcement that does not require it |

The six `STAFF_ANNOUNCEMENT_*` codes are added to `ERROR_CODES`
(`packages/contracts/src/errors.ts`), declared in the manifest's `errorCodes`, and translated in the
module's `i18n/{en,pl}.json` (`check:error-translations`).

---

## 1. Management — `requireAdmin('staff_announcements:manage')`

### `GET /api/v1/admin/staff-announcements`

Query: `status?: 'draft'|'published'|'withdrawn'`, `limit` 1..100 (default 25), `cursor?` (opaque,
`created_at|id`).

```ts
{
  items: Array<{
    id: string; title: string; status: 'draft'|'published'|'withdrawn';
    author: { id: string; name: string | null };          // live name; null when unresolvable
    requiresAcknowledgement: boolean;
    audience: AudienceEntry[];                             // summary source
    publishedAt: string | null; withdrawnAt: string | null; createdAt: string; updatedAt: string;
    progress: { recipients: number; read: number; acknowledged: number | null } | null; // null for drafts
  }>;
  nextCursor: string | null;
}
```

`progress` is one grouped count over `staff_announcement_recipients` for the page's ids
(`count(*)`, `count(first_read_at)`, `count(acknowledged_at)`), excluding erased rows from `read` /
`acknowledged` (US6 AS-3: "12 of 15 read").

### `GET /api/v1/admin/staff-announcements/form-defaults`

`{ requiresAcknowledgement: boolean }` — the current value of
`staff_announcements.acknowledgement_required_default` (US4 AS-1). Declared before `/:id`.

### `GET /api/v1/admin/staff-announcements/audience-options`

```ts
{ everyone: { activeMemberCount: number };
  roles: Array<{ id: string; name: string; activeMemberCount: number }> }
```

From `adminRolePort.list()` and `adminUserReadPort.listAll({ activeOnly: true })` (counted per
`adminRoleId`, `status === 'active'`). Lets an author without `admin_roles:*` codes pick roles and see
the "reaches no one" warning before publishing (edge case).

### `POST /api/v1/admin/staff-announcements` → 201

Body (all optional — a draft may be incomplete):
`{ title?: string (≤200); body?: string (≤20000); audience?: AudienceEntry[]; requiresAcknowledgement?: boolean }`.
`requiresAcknowledgement` omitted ⇒ the setting's current value. Answers `StaffAnnouncementDetail`.
Command `staff_announcement.create`.

### `GET /api/v1/admin/staff-announcements/:id`

`StaffAnnouncementDetail`:

```ts
{
  id; title; body; status; requiresAcknowledgement; version;
  author: { id; name | null };
  audience: AudienceEntry[];       // with labelSnapshot after publish
  recipientCount: number | null;
  publishedAt; publishedBy: { id; name | null } | null;
  withdrawnAt; withdrawnBy: { id; name | null } | null;
  createdAt; updatedAt;
}
```

Reading here never records a read (FR-006: managers see it without becoming recipients).

### `PATCH /api/v1/admin/staff-announcements/:id`

Body: `{ expectedVersion: number; title?; body?; audience?; requiresAcknowledgement? }`. Draft only.
Command `staff_announcement.update`. Answers `StaffAnnouncementDetail`.

### `DELETE /api/v1/admin/staff-announcements/:id?expectedVersion=n` → 204

Draft only (FR-018). Command `staff_announcement.delete`.

### `POST /api/v1/admin/staff-announcements/:id/publish`

Body: `{ expectedVersion: number }`. Validates completeness, resolves recipients (research R-5),
writes recipient rows and one bell entry per recipient in one transaction (R-3). Answers
`StaffAnnouncementDetail` with `recipientCount` (0 allowed — the UI warned before). Command
`staff_announcement.publish`.

### `POST /api/v1/admin/staff-announcements/:id/withdraw`

Body: `{}`. Published only. Sets `inactive_at_withdrawal`, removes the bell entries of the subject
(`removeBySubjectWithin`). Answers `StaffAnnouncementDetail`. Command `staff_announcement.withdraw`.

---

## 2. Report — `requireAdminAny(['staff_announcements:manage'])` (the separable gate, R-13)

### `GET /api/v1/admin/staff-announcements/:id/report`

Query: `filter?: 'all' | 'outstanding'` (default `all`). Draft ⇒ 404.

```ts
{
  announcement: { id; title; status: 'published'|'withdrawn'; requiresAcknowledgement; publishedAt; withdrawnAt };
  totals: { recipients: number; read: number; acknowledged: number | null; outstanding: number; noLongerActive: number };
  rows: Array<{
    recipientId: string;
    person: { id: string; name: string | null } | null;   // null ⇔ erased ("former staff member")
    roleAtPublication: { id: string | null; name: string | null } | null;
    state: 'not_read' | 'read' | 'read_not_acknowledged' | 'acknowledged' | 'former';
    noLongerActive: boolean;                               // true for erased rows too
    firstReadAt: string | null; acknowledgedAt: string | null;
  }>;
}
```

`filter=outstanding` keeps rows that count in `outstanding` (US3 AS-2/AS-3). Rows are ordered
outstanding first, then by name. Totals always cover every row (FR-014). Answers in < 2 s for 500
recipients (SC-004).

---

## 3. Recipient — `requireAdmin()` (any signed-in administrator, FR-005)

Every route answers only for the caller's own recipient row; any other id (not a recipient, a draft,
an erased link) is 404 `NOT_FOUND`, indistinguishable from a missing record (FR-006, SC-006).

### `GET /api/v1/admin/my-announcements`

Query: `state?: 'all' | 'unread' | 'unacknowledged'` (default `all`), `limit` 1..100, `cursor?`.
Lists published, non-withdrawn announcements the caller is a recipient of, newest publication first
(FR-011, US5 AS-1).

```ts
{ items: Array<{ id; title; publishedAt; requiresAcknowledgement; firstReadAt: string | null; acknowledgedAt: string | null }>;
  nextCursor: string | null; unreadCount: number }
```

### `POST /api/v1/admin/my-announcements/:id/open`

Body: `{}`. Records the first read when none is recorded (FR-007), marks the caller's bell entry of
this subject read (`markReadBySubjectWithin`), and answers:

```ts
{ id; title; body; publishedAt; requiresAcknowledgement; author: { id; name | null };
  firstReadAt: string; acknowledgedAt: string | null }
```

Withdrawn ⇒ 404 (it "disappears without a trace", FR-017). Command `staff_announcement.recipient.open`.

### `POST /api/v1/admin/my-announcements/:id/acknowledge`

Body: `{}`. Answers `{ firstReadAt: string; acknowledgedAt: string }`. Idempotent: an already
acknowledged row answers its stored dates (FR-008). Withdrawn ⇒ 409
`STAFF_ANNOUNCEMENT_WITHDRAWN`; not required ⇒ 409 `STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED`.
Command `staff_announcement.recipient.acknowledge`.

---

## 4. Shared schema pieces

```ts
// FR-002a: a discriminated union; a new recipient kind is a new member.
export const staffAnnouncementAudienceEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('everyone') }).strict(),
  z.object({ kind: z.literal('role'), refId: uuidSchema, labelSnapshot: z.string().nullable().optional() }).strict(),
]);
export type AudienceEntry = z.infer<typeof staffAnnouncementAudienceEntrySchema>;

export const STAFF_ANNOUNCEMENT_TITLE_MAX = 200;
export const STAFF_ANNOUNCEMENT_BODY_MAX = 20_000;
export const STAFF_ANNOUNCEMENTS_PERMISSIONS = { MANAGE: 'staff_announcements:manage' } as const;
export const STAFF_ANNOUNCEMENTS_SETTING_CODES = {
  ENABLED: 'staff_announcements.enabled',
  ACKNOWLEDGEMENT_REQUIRED_DEFAULT: 'staff_announcements.acknowledgement_required_default',
} as const;
```

`labelSnapshot` is server-written; a client value is ignored on input.

---

## 5. OpenAPI

The routes are part of the served OpenAPI document; the baseline fixture
`backend/test/fixtures/openapi-baseline.json` is regenerated deliberately in this feature
(`UPDATE_OPENAPI_BASELINE=1 pnpm --filter backend exec vitest run test/contract/kernel/openapi-baseline.test.ts`)
and the diff reviewed.
