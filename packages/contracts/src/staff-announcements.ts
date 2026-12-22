import { z } from 'zod';
import { isoDateTimeSchema, uuidSchema } from './common.js';

/**
 * Staff announcements — `specs/212-staff-announcements/` (contracts/admin-api.md,
 * data-model.md). Source of truth per Principle II.
 *
 * An administrator writes an announcement to all staff or to chosen roles; each
 * recipient gets a bell entry, opens it (first read) and, when the author asked
 * for it, acknowledges it. The author follows the read report.
 */

// ────────────────────────────────────────────────────────────────────────
//  Vocabularies
// ────────────────────────────────────────────────────────────────────────

export const STAFF_ANNOUNCEMENT_TITLE_MAX = 200;
export const STAFF_ANNOUNCEMENT_BODY_MAX = 20_000;
/** At most this many audience entries per announcement (data-model §2). */
export const STAFF_ANNOUNCEMENT_AUDIENCE_MAX = 50;

export const STAFF_ANNOUNCEMENTS_PERMISSIONS = { MANAGE: 'staff_announcements:manage' } as const;

export const STAFF_ANNOUNCEMENTS_SETTING_CODES = {
  ENABLED: 'staff_announcements.enabled',
  ACKNOWLEDGEMENT_REQUIRED_DEFAULT: 'staff_announcements.acknowledgement_required_default',
} as const;

/**
 * The module's error codes (contracts/admin-api.md), each enumerated in
 * `ERROR_CODES` and declared by the module's manifest.
 */
export const STAFF_ANNOUNCEMENT_ERROR_CODES = [
  /** 422 — publish with an empty title, body or audience, or a role that no longer exists. */
  'STAFF_ANNOUNCEMENT_INCOMPLETE',
  /** 409 — update / delete / publish of a published or withdrawn announcement. */
  'STAFF_ANNOUNCEMENT_NOT_DRAFT',
  /** 409 — withdraw of a draft or an already withdrawn announcement. */
  'STAFF_ANNOUNCEMENT_NOT_PUBLISHED',
  /** 409 — `expectedVersion` is stale. */
  'STAFF_ANNOUNCEMENT_VERSION_CONFLICT',
  /** 409 — acknowledge on a withdrawn announcement by one of its recipients. */
  'STAFF_ANNOUNCEMENT_WITHDRAWN',
  /** 409 — acknowledge on an announcement that does not require it. */
  'STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED',
] as const;
export type StaffAnnouncementErrorCode = (typeof STAFF_ANNOUNCEMENT_ERROR_CODES)[number];

/** The bell entries' `subjectType` (research R-3). */
export const STAFF_ANNOUNCEMENT_SUBJECT_TYPE = 'staff_announcement';

export const staffAnnouncementStatusSchema = z.enum(['draft', 'published', 'withdrawn']);
export type StaffAnnouncementStatus = z.infer<typeof staffAnnouncementStatusSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Audience (FR-002, FR-002a)
// ────────────────────────────────────────────────────────────────────────

/**
 * One recipient selection. A discriminated union: a new recipient kind is a new
 * member. `labelSnapshot` is server-written (the role's name, frozen at publish);
 * a client value is dropped by the write bodies.
 */
export const staffAnnouncementAudienceEntrySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('everyone') }).strict(),
  z
    .object({
      kind: z.literal('role'),
      refId: uuidSchema,
      labelSnapshot: z.string().nullable().optional(),
    })
    .strict(),
]);
export type AudienceEntry = z.infer<typeof staffAnnouncementAudienceEntrySchema>;
export type StaffAnnouncementAudienceKind = AudienceEntry['kind'];

function audienceKey(entry: AudienceEntry): string {
  return entry.kind === 'role' ? `role:${entry.refId}` : entry.kind;
}

/**
 * The selection as a list: 0..50 entries (an empty one is a draft's), `everyone`
 * only on its own, no duplicate `(kind, refId)`.
 */
export const staffAnnouncementAudienceSchema = z
  .array(staffAnnouncementAudienceEntrySchema)
  .max(STAFF_ANNOUNCEMENT_AUDIENCE_MAX)
  .superRefine((entries, ctx) => {
    if (entries.length > 1 && entries.some((e) => e.kind === 'everyone')) {
      ctx.addIssue({
        code: 'custom',
        message: '"everyone" cannot be combined with another audience entry',
      });
    }
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const key = audienceKey(entry);
      if (seen.has(key)) {
        ctx.addIssue({ code: 'custom', path: [index], message: 'Duplicate audience entry' });
      }
      seen.add(key);
    });
  });

/** The audience as a write body carries it: `labelSnapshot` is dropped. */
const audienceInputSchema = staffAnnouncementAudienceSchema.transform((entries) =>
  entries.map((entry): AudienceEntry =>
    entry.kind === 'role' ? { kind: 'role', refId: entry.refId } : { kind: entry.kind },
  ),
);

const titleSchema = z.string().trim().max(STAFF_ANNOUNCEMENT_TITLE_MAX);
const bodySchema = z.string().trim().max(STAFF_ANNOUNCEMENT_BODY_MAX);
const versionSchema = z.number().int().positive();

// ────────────────────────────────────────────────────────────────────────
//  Management — write bodies and queries
// ────────────────────────────────────────────────────────────────────────

/** `POST /admin/staff-announcements` — every field optional: a draft may be incomplete. */
export const staffAnnouncementCreateBodySchema = z
  .object({
    title: titleSchema.optional(),
    body: bodySchema.optional(),
    audience: audienceInputSchema.optional(),
    /** Omitted ⇒ `staff_announcements.acknowledgement_required_default` (FR-012). */
    requiresAcknowledgement: z.boolean().optional(),
  })
  .strict();
export type StaffAnnouncementCreateBody = z.infer<typeof staffAnnouncementCreateBodySchema>;

/** `PATCH /admin/staff-announcements/:id` — draft only. */
export const staffAnnouncementUpdateBodySchema = z
  .object({
    expectedVersion: versionSchema,
    title: titleSchema.optional(),
    body: bodySchema.optional(),
    audience: audienceInputSchema.optional(),
    requiresAcknowledgement: z.boolean().optional(),
  })
  .strict();
export type StaffAnnouncementUpdateBody = z.infer<typeof staffAnnouncementUpdateBodySchema>;

/** `POST /admin/staff-announcements/:id/publish`. */
export const staffAnnouncementPublishBodySchema = z.object({ expectedVersion: versionSchema }).strict();
export type StaffAnnouncementPublishBody = z.infer<typeof staffAnnouncementPublishBodySchema>;

/** `POST /admin/staff-announcements/:id/withdraw`. */
export const staffAnnouncementWithdrawBodySchema = z.object({}).strict();

/** `DELETE /admin/staff-announcements/:id?expectedVersion=n`. */
export const staffAnnouncementDeleteQuerySchema = z
  .object({ expectedVersion: z.coerce.number().int().positive() })
  .strict();

/**
 * An announcement's path id. A plain string, not `uuidSchema`: a value of any
 * other shape names no announcement, so the route answers it with the same
 * `404 NOT_FOUND` as a well-formed id that names nothing, before any database
 * read (issue #781), and never `400`.
 */
export const staffAnnouncementIdParamsSchema = z.object({ id: z.string() }).strict();

/** `GET /admin/staff-announcements`. */
export const staffAnnouncementListQuerySchema = z
  .object({
    status: staffAnnouncementStatusSchema.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(500).optional(),
  })
  .strict();
export type StaffAnnouncementListQuery = z.infer<typeof staffAnnouncementListQuerySchema>;

// ────────────────────────────────────────────────────────────────────────
//  Management — responses
// ────────────────────────────────────────────────────────────────────────

/** A person named by id, with their live name; `null` when it no longer resolves. */
export const staffAnnouncementPersonSchema = z.object({
  id: uuidSchema,
  name: z.string().nullable(),
});
export type StaffAnnouncementPerson = z.infer<typeof staffAnnouncementPersonSchema>;

export const staffAnnouncementDetailSchema = z.object({
  id: uuidSchema,
  title: z.string(),
  body: z.string(),
  status: staffAnnouncementStatusSchema,
  requiresAcknowledgement: z.boolean(),
  version: z.number().int().positive(),
  author: staffAnnouncementPersonSchema,
  /** With `labelSnapshot` after publish. */
  audience: z.array(staffAnnouncementAudienceEntrySchema),
  recipientCount: z.number().int().nonnegative().nullable(),
  publishedAt: isoDateTimeSchema.nullable(),
  publishedBy: staffAnnouncementPersonSchema.nullable(),
  withdrawnAt: isoDateTimeSchema.nullable(),
  withdrawnBy: staffAnnouncementPersonSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type StaffAnnouncementDetail = z.infer<typeof staffAnnouncementDetailSchema>;

export const staffAnnouncementProgressSchema = z.object({
  recipients: z.number().int().nonnegative(),
  read: z.number().int().nonnegative(),
  /** `null` when the announcement does not require acknowledgement. */
  acknowledged: z.number().int().nonnegative().nullable(),
});

export const staffAnnouncementListItemSchema = z.object({
  id: uuidSchema,
  title: z.string(),
  status: staffAnnouncementStatusSchema,
  author: staffAnnouncementPersonSchema,
  requiresAcknowledgement: z.boolean(),
  audience: z.array(staffAnnouncementAudienceEntrySchema),
  publishedAt: isoDateTimeSchema.nullable(),
  withdrawnAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  /** `null` for drafts. */
  progress: staffAnnouncementProgressSchema.nullable(),
});
export type StaffAnnouncementListItem = z.infer<typeof staffAnnouncementListItemSchema>;

export const staffAnnouncementListResponseSchema = z.object({
  items: z.array(staffAnnouncementListItemSchema),
  nextCursor: z.string().nullable(),
});
export type StaffAnnouncementListResponse = z.infer<typeof staffAnnouncementListResponseSchema>;

/** `GET /admin/staff-announcements/form-defaults` (US4 AS-1). */
export const staffAnnouncementFormDefaultsSchema = z.object({
  requiresAcknowledgement: z.boolean(),
});
export type StaffAnnouncementFormDefaults = z.infer<typeof staffAnnouncementFormDefaultsSchema>;

/** `GET /admin/staff-announcements/audience-options`. */
export const staffAnnouncementAudienceOptionsSchema = z.object({
  everyone: z.object({ activeMemberCount: z.number().int().nonnegative() }),
  roles: z.array(
    z.object({
      id: uuidSchema,
      name: z.string(),
      activeMemberCount: z.number().int().nonnegative(),
    }),
  ),
});
export type StaffAnnouncementAudienceOptions = z.infer<typeof staffAnnouncementAudienceOptionsSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Report (FR-013, FR-014)
// ────────────────────────────────────────────────────────────────────────

export const staffAnnouncementReportFilterSchema = z.enum(['all', 'outstanding']);
export type StaffAnnouncementReportFilter = z.infer<typeof staffAnnouncementReportFilterSchema>;

export const staffAnnouncementReportQuerySchema = z
  .object({ filter: staffAnnouncementReportFilterSchema.default('all') })
  .strict();

export const staffAnnouncementRecipientStateSchema = z.enum([
  'not_read',
  'read',
  'read_not_acknowledged',
  'acknowledged',
  'former',
]);
export type StaffAnnouncementRecipientState = z.infer<typeof staffAnnouncementRecipientStateSchema>;

export const staffAnnouncementReportTotalsSchema = z.object({
  recipients: z.number().int().nonnegative(),
  read: z.number().int().nonnegative(),
  /** `null` when the announcement does not require acknowledgement. */
  acknowledged: z.number().int().nonnegative().nullable(),
  outstanding: z.number().int().nonnegative(),
  noLongerActive: z.number().int().nonnegative(),
});
export type StaffAnnouncementReportTotals = z.infer<typeof staffAnnouncementReportTotalsSchema>;

export const staffAnnouncementReportRowSchema = z.object({
  recipientId: uuidSchema,
  /** `null` ⇔ erased ("former staff member"). */
  person: staffAnnouncementPersonSchema.nullable(),
  roleAtPublication: z
    .object({ id: uuidSchema.nullable(), name: z.string().nullable() })
    .nullable(),
  state: staffAnnouncementRecipientStateSchema,
  /** `true` for erased rows too. */
  noLongerActive: z.boolean(),
  firstReadAt: isoDateTimeSchema.nullable(),
  acknowledgedAt: isoDateTimeSchema.nullable(),
});
export type StaffAnnouncementReportRow = z.infer<typeof staffAnnouncementReportRowSchema>;

export const staffAnnouncementReportResponseSchema = z.object({
  announcement: z.object({
    id: uuidSchema,
    title: z.string(),
    status: z.enum(['published', 'withdrawn']),
    requiresAcknowledgement: z.boolean(),
    publishedAt: isoDateTimeSchema,
    withdrawnAt: isoDateTimeSchema.nullable(),
  }),
  totals: staffAnnouncementReportTotalsSchema,
  rows: z.array(staffAnnouncementReportRowSchema),
});
export type StaffAnnouncementReportResponse = z.infer<typeof staffAnnouncementReportResponseSchema>;

// ────────────────────────────────────────────────────────────────────────
//  Recipient side — My announcements (FR-007, FR-008, FR-011)
// ────────────────────────────────────────────────────────────────────────

export const myStaffAnnouncementsStateFilterSchema = z.enum(['all', 'unread', 'unacknowledged']);

export const myStaffAnnouncementsListQuerySchema = z
  .object({
    state: myStaffAnnouncementsStateFilterSchema.default('all'),
    limit: z.coerce.number().int().min(1).max(100).default(25),
    cursor: z.string().min(1).max(500).optional(),
  })
  .strict();
export type MyStaffAnnouncementsListQuery = z.infer<typeof myStaffAnnouncementsListQuerySchema>;

export const myStaffAnnouncementItemSchema = z.object({
  id: uuidSchema,
  title: z.string(),
  publishedAt: isoDateTimeSchema,
  requiresAcknowledgement: z.boolean(),
  firstReadAt: isoDateTimeSchema.nullable(),
  acknowledgedAt: isoDateTimeSchema.nullable(),
});
export type MyStaffAnnouncementItem = z.infer<typeof myStaffAnnouncementItemSchema>;

export const myStaffAnnouncementsListResponseSchema = z.object({
  items: z.array(myStaffAnnouncementItemSchema),
  nextCursor: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
});
export type MyStaffAnnouncementsListResponse = z.infer<typeof myStaffAnnouncementsListResponseSchema>;

/** `POST /admin/my-announcements/:id/open`. */
export const myStaffAnnouncementOpenResponseSchema = z.object({
  id: uuidSchema,
  title: z.string(),
  body: z.string(),
  publishedAt: isoDateTimeSchema,
  requiresAcknowledgement: z.boolean(),
  author: staffAnnouncementPersonSchema,
  firstReadAt: isoDateTimeSchema,
  acknowledgedAt: isoDateTimeSchema.nullable(),
});
export type MyStaffAnnouncementOpenResponse = z.infer<typeof myStaffAnnouncementOpenResponseSchema>;

/** `POST /admin/my-announcements/:id/acknowledge` — idempotent. */
export const staffAnnouncementAcknowledgeResponseSchema = z.object({
  firstReadAt: isoDateTimeSchema,
  acknowledgedAt: isoDateTimeSchema,
});
export type StaffAnnouncementAcknowledgeResponse = z.infer<
  typeof staffAnnouncementAcknowledgeResponseSchema
>;
