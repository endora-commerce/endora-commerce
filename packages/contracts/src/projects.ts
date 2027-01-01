import { z } from 'zod';
import type { AggregateCommandOptions, CustomFieldMerge } from './aggregate-ports.js';
import type { EntityExtensionReadOptions, WithEntityExtensions } from './entity-extensions.js';
import { calendarDateSchema } from './common.js';
import { dataEnvelope } from './envelopes.js';
import { customFieldFiltersQueryParamSchema, customFieldValuesSchema } from './custom-fields.js';
import { twoDecimalAmountString } from './money-input.js';
import { RecordReferenceSchema } from './record-references.js';
import { EntityExtensionsInputSchema, ExtensionAttributesSchema } from './schema-extensions.js';
import { TaskSummarySchema } from './tasks.js';
import type { ProjectMergePreview, ProjectMergeRecord } from './projects.merge.js';

/**
 * Projects (`specs/163-projects-and-tasks/`).
 *
 * Every request, response, port, registry and event shape of the `projects`
 * module, written before the first route (Constitution II) and for **every**
 * story of the feature — later phases add no contract here. The normative prose
 * is `specs/163-projects-and-tasks/contracts/admin-api.md` §2 and
 * `contracts/ports-and-events.md` §2; the schema is `data-model.md` §2.
 *
 * A Project that is out of the caller's Organization reach, or invisible to
 * them, answers 404 `PROJECT_NOT_FOUND` — identical to one that does not exist
 * (FR-004, FR-020, Constitution XI).
 *
 * Base path of the HTTP API: `/api/v1/admin/projects`. There is no storefront
 * or customer route (FR-043).
 */

// ---------------------------------------------------------------------------
// Vocabulary and limits
// ---------------------------------------------------------------------------

/** A Project's outcome. `open` while it runs; a closed Project can be reopened. */
export const PROJECT_STATES = ['open', 'completed', 'lost'] as const;
export const projectStateSchema = z.enum(PROJECT_STATES);
export type ProjectState = z.infer<typeof projectStateSchema>;

/** How a closed Project ended — the `close` body's discriminant. */
export const projectOutcomeSchema = z.enum(['completed', 'lost']);
export type ProjectOutcome = z.infer<typeof projectOutcomeSchema>;

/**
 * A Project's own visibility (owner ruling Q2 = A, FR-019): follow the module
 * setting, everyone who may read Projects, or its Members and the people listed
 * on it.
 */
export const projectVisibilitySchema = z.enum(['inherit', 'everyone', 'members_and_listed']);
export type ProjectVisibility = z.infer<typeof projectVisibilitySchema>;

/** The module setting `projects.visibility` (FR-018); default `members`. */
export const projectVisibilitySettingSchema = z.enum(['everyone', 'members']);
export type ProjectVisibilitySetting = z.infer<typeof projectVisibilitySettingSchema>;

/** What a Project links to (R-10). */
export const projectRecordKindSchema = z.enum(['order', 'quote_request', 'opportunity']);
export type ProjectRecordKind = z.infer<typeof projectRecordKindSchema>;

/** The records whose screen shows "which Project is this in" — the link kinds and a Task (R-11). */
export const projectPanelRecordKindSchema = z.enum(['order', 'quote_request', 'opportunity', 'task']);
export type ProjectPanelRecordKind = z.infer<typeof projectPanelRecordKindSchema>;

export const projectCommentKindSchema = z.enum(['note', 'message']);
export type ProjectCommentKind = z.infer<typeof projectCommentKindSchema>;

/** What a Stage-history row records (`project_stage_entries.kind`). */
export const projectStageEntryKindSchema = z.enum(['enter', 'close_completed', 'close_lost', 'reopen']);
export type ProjectStageEntryKind = z.infer<typeof projectStageEntryKindSchema>;

/** What a move recorded beside itself (R-8). */
export const projectStageEntryNoteSchema = z.enum([
  'gate_not_applied_tasks_off',
  'stage_tasks_skipped',
  'tasks_materialize_failed',
]);
export type ProjectStageEntryNote = z.infer<typeof projectStageEntryNoteSchema>;

export const PROJECT_TITLE_MAX = 200;
export const PROJECT_DESCRIPTION_MAX = 20_000;
export const PROJECT_STAGE_NAME_MAX = 80;
export const PROJECT_STAGE_DURATION_MAX_DAYS = 3650;
export const PROJECT_ALERT_OFFSET_MIN_DAYS = 1;
export const PROJECT_ALERT_OFFSET_MAX_DAYS = 365;
export const PROJECT_LOSS_COMMENT_MAX = 2000;
export const PROJECT_COMMENT_BODY_MAX = 20_000;
export const PROJECT_TEMPLATE_NAME_MAX = 120;
export const PROJECT_DICTIONARY_NAME_MAX = 120;
/** The most Stage Task definitions one Stage holds (R-22). */
export const PROJECT_STAGE_TASKS_MAX = 100;
export const PROJECT_STAGES_MAX = 50;
export const PROJECT_LIST_LIMIT_MAX = 100;
/**
 * The largest file `POST /projects/:id/attachments/upload` reads, in bytes
 * (25 MB) — CRM's bound, for CRM's reason: the route holds the whole file in
 * memory before the asset library decides anything about it.
 */
export const PROJECT_ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024;

const uuid = z.string().uuid();
const isoTimestampSchema = z.string();

const colorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Colour must be a #rrggbb hex value');

const currencyCodeSchema = z.string().regex(/^[A-Z]{3}$/, 'Currency must be an ISO 4217 code, e.g. PLN');

/**
 * A non-negative amount as a decimal string — `numeric(18,2)`; more than two
 * decimal places is refused with the platform's precision code, never rounded
 * (`money-input.ts`, issue #417).
 */
const amountSchema = twoDecimalAmountString(z.string().trim(), {
  pattern: /^\d{1,16}(\.\d+)?$/,
  message: 'Amount must be a non-negative decimal with at most two places',
});

const titleSchema = z.string().trim().min(1).max(PROJECT_TITLE_MAX);
const descriptionSchema = z.string().max(PROJECT_DESCRIPTION_MAX);

/** A list of ids in which each appears once. */
function distinctIds(max: number) {
  return z
    .array(uuid)
    .max(max)
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
      message: 'Each id may appear once',
    });
}

/**
 * A query-string field that may repeat. One occurrence arrives as a string and
 * several as an array; both normalise to an array.
 */
function repeatable<T extends z.ZodTypeAny>(item: T) {
  return z.preprocess(
    (value) => (value === undefined || Array.isArray(value) ? value : [value]),
    z.array(item).max(50).optional(),
  );
}

/**
 * A name per translation language (`{ en: 'Installer', de: 'Monteur' }`): any
 * language enabled on the Languages screen, and any kept from one switched off
 * since (issue #2583). Read with `pickOperatorText`.
 */
const localizedNameSchema = z.record(
  z.string().min(2).max(16),
  z.string().trim().min(1).max(PROJECT_DICTIONARY_NAME_MAX),
);

// ---------------------------------------------------------------------------
// Field shapes shared by Projects and Templates
// ---------------------------------------------------------------------------

/** A value is an amount **and** its currency, or nothing (`data-model.md` §2.2). */
export const ProjectValueSchema = z
  .object({
    amount: amountSchema,
    currency: currencyCodeSchema,
  })
  .strict();
export type ProjectValue = z.infer<typeof ProjectValueSchema>;

/** Deadline alerts: whole days before the deadline, 1–365, each once (FR-010). */
export const alertOffsetsDaysSchema = z
  .array(z.number().int().min(PROJECT_ALERT_OFFSET_MIN_DAYS).max(PROJECT_ALERT_OFFSET_MAX_DAYS))
  .max(20)
  .refine((offsets) => new Set(offsets).size === offsets.length, {
    message: 'Each alert offset may appear once',
  });

const plannedDurationDaysSchema = z.number().int().min(0).max(PROJECT_STAGE_DURATION_MAX_DAYS);

/** One Member and the Project Roles they hold (≥ 0 — a Member without a Role is allowed). */
export const ProjectMemberInputSchema = z
  .object({
    adminUserId: uuid,
    roleIds: distinctIds(50),
  })
  .strict();
export type ProjectMemberInput = z.infer<typeof ProjectMemberInputSchema>;

const membersSchema = z
  .array(ProjectMemberInputSchema)
  .max(200)
  .refine((members) => new Set(members.map((m) => m.adminUserId.toLowerCase())).size === members.length, {
    message: 'Each person may be a Member once',
  });

/**
 * A Stage Task definition — copied from a Template or written on the Project;
 * it becomes a Task when the Project enters its Stage (R-7, R-8).
 */
export const StageTaskDefinitionSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(PROJECT_DESCRIPTION_MAX).optional(),
    responsibleRoleId: uuid.nullable().optional(),
    /** Due date = the Stage's start + this many days. */
    dueOffsetDays: z.number().int().min(0).max(PROJECT_STAGE_DURATION_MAX_DAYS),
  })
  .strict();
export type StageTaskDefinition = z.infer<typeof StageTaskDefinitionSchema>;

const stageTasksSchema = z.array(StageTaskDefinitionSchema).max(PROJECT_STAGE_TASKS_MAX);

/** The attributes of FR-010 a Stage has in a Project and in a Template alike. */
const stageAttributesShape = {
  name: z.string().trim().min(1).max(PROJECT_STAGE_NAME_MAX),
  color: colorSchema,
  plannedDurationDays: plannedDurationDaysSchema.optional(),
  responsibleRoleIds: distinctIds(50).optional(),
  alertOffsetsDays: alertOffsetsDaysSchema.optional(),
  completionGate: z.boolean().optional(),
  completionPermitted: z.boolean().optional(),
};

// ---------------------------------------------------------------------------
// §2.1 Projects — requests
// ---------------------------------------------------------------------------

/** `memberId`: an admin user's id or `me`. */
const memberFilterSchema = z.union([z.literal('me'), uuid]);

export const ProjectListQuerySchema = z.object({
  state: repeatable(projectStateSchema),
  organizationId: uuid.optional(),
  memberId: memberFilterSchema.optional(),
  roleId: uuid.optional(),
  templateId: uuid.optional(),
  /** The current Stage's name, case-insensitive. */
  stageName: z.string().trim().min(1).max(PROJECT_STAGE_NAME_MAX).optional(),
  /** Number or title. */
  q: z.string().trim().max(200).optional(),
  /**
   * Custom fields marked as list filters (User Story 9), as JSON — the shape
   * the Orders, Quote Requests and Opportunities lists take. A field the list
   * does not offer answers 400 `CUSTOM_FIELD_FILTER_UNAVAILABLE` naming it.
   */
  customFieldFilters: customFieldFiltersQueryParamSchema,
  sort: z.enum(['createdAt', 'value', 'deadline']).optional(),
  order: z.enum(['asc', 'desc']).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().max(PROJECT_LIST_LIMIT_MAX).default(50),
});
export type ProjectListQuery = z.infer<typeof ProjectListQuerySchema>;

/**
 * The role an Organization takes in a Project (`specs/223-project-value-and-parties/`
 * FR-028, FR-029) — `roleId` an Organization role of `GET /projects/organization-roles`,
 * `null` to take it away. At most one role per Organization: each Organization
 * is named once.
 */
export const ProjectOrganizationRoleInputSchema = z
  .object({ organizationId: uuid, roleId: uuid.nullable() })
  .strict();
export type ProjectOrganizationRoleInput = z.infer<typeof ProjectOrganizationRoleInputSchema>;

/**
 * `roles` beside `organizationIds` (FR-033): absent, or an Organization absent
 * from it, and an Organization that stays keeps its role while a new one has
 * none. An unknown role, or an archived one the Organization does not already
 * hold on the Project, is refused `422 PROJECT_ORGANIZATION_ROLE_INVALID`.
 */
const organizationRolesSchema = z
  .array(ProjectOrganizationRoleInputSchema)
  .max(50)
  .refine((roles) => new Set(roles.map((role) => role.organizationId.toLowerCase())).size === roles.length, {
    message: 'Each organization may appear once',
  });

/**
 * Every Organization `roles` names is one of `organizationIds` — a check of
 * the whole body, so it is not on the published schemas themselves (a refined
 * object can no longer be picked from or extended): the route and
 * `projectCommandPort` apply it with `.superRefine(refineProjectOrganizationRoles)`.
 */
export function refineProjectOrganizationRoles(
  body: { organizationIds: readonly string[]; roles?: readonly ProjectOrganizationRoleInput[] | undefined },
  ctx: z.RefinementCtx,
): void {
  if (!body.roles) return;
  const named = new Set(body.organizationIds.map((id) => id.toLowerCase()));
  body.roles.forEach((role, index) => {
    if (!named.has(role.organizationId.toLowerCase())) {
      ctx.addIssue({
        code: 'custom',
        path: ['roles', index, 'organizationId'],
        message: 'The organization is not one of organizationIds',
      });
    }
  });
}

/** A Stage written with the Project that holds it (`POST /projects`, `stages`). */
export const ProjectStageInputSchema = z.object(stageAttributesShape).strict();
export type ProjectStageInput = z.infer<typeof ProjectStageInputSchema>;

/**
 * `POST /projects`. `organizationIds` may be empty — an internal Project,
 * visible only to administrators unrestricted in Organization reach (FR-004);
 * each Organization must be in the caller's reach (422
 * `PROJECT_ORGANIZATION_OUT_OF_SCOPE`). With a `templateId` the Template's
 * structure is copied (R-7) and the body's own fields win.
 *
 * `stages` are the Project's Stages in order — an open Project is always in
 * one, so without a Template at least one is required (422
 * `VALIDATION_FAILED`). The Project starts in the first; the default workflow
 * lets each move to the next (FR-011), and completing is permitted from the
 * last unless a Stage says otherwise (FR-010).
 */
export const CreateProjectBodySchema = z
  .object({
    title: titleSchema,
    stages: z.array(ProjectStageInputSchema).min(1).max(PROJECT_STAGES_MAX).optional(),
    description: descriptionSchema.optional(),
    value: ProjectValueSchema.nullable().optional(),
    startOn: calendarDateSchema.optional(),
    organizationIds: distinctIds(50),
    /** `specs/223-project-value-and-parties/` FR-028 — the role of each Organization named; see {@link refineProjectOrganizationRoles}. */
    roles: organizationRolesSchema.optional(),
    templateId: uuid.optional(),
    members: membersSchema.optional(),
    visibility: projectVisibilitySchema.optional(),
    viewerIds: distinctIds(200).optional(),
    customFieldValues: customFieldValuesSchema.optional(),
    /**
     * `specs/193-admin-form-extensions/` FR-013, D-300.66 — the slot fields'
     * values of the modules hooked on `projects.project.create`, per module
     * id, forwarded to that Command unchanged. A key no present hook module
     * claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is
     * written. `projectCommandPort.create` takes `options.extensions` instead.
     */
    extensions: EntityExtensionsInputSchema.optional(),
  })
  .strict();
export type CreateProjectBody = z.infer<typeof CreateProjectBodySchema>;

/**
 * The body `POST /projects` validates with: {@link CreateProjectBodySchema}
 * refined by {@link refineProjectOrganizationRoles}, so every role is given to
 * one of `organizationIds`. Published by its own name because the route's
 * custom-field write declares the schema it validates with
 * (`specs/conventions/custom-field-writes.md`), and a refined object can no
 * longer be picked from or extended — derive from `CreateProjectBodySchema`.
 */
export const CreateProjectRequestBodySchema = CreateProjectBodySchema.superRefine(refineProjectOrganizationRoles);

/**
 * `PATCH /projects/:id`. Organizations and Members have routes of their own;
 * `version` is the optimistic-concurrency token (409 `PROJECT_CHANGED`).
 */
export const UpdateProjectBodySchema = z
  .object({
    title: titleSchema.optional(),
    description: descriptionSchema.optional(),
    value: ProjectValueSchema.nullable().optional(),
    startOn: calendarDateSchema.optional(),
    visibility: projectVisibilitySchema.optional(),
    viewerIds: distinctIds(200).optional(),
    customFieldValues: customFieldValuesSchema.optional(),
    /**
     * `specs/193-admin-form-extensions/` FR-013, D-300.65, D-300.66 —
     * `extensions` carries slot values for modules hooked on
     * `projects.project.update`. If it has keys, PATCH passes it only to that
     * Command, first in the edit, so a slot refusal leaves no PATCH writes
     * (D-300.66). The Command locks the row, checks `version` and advances it
     * even if no core field changes (D-300.65).
     */
    extensions: EntityExtensionsInputSchema.optional(),
    version: z.number().int().positive(),
  })
  .strict();
export type UpdateProjectBody = z.infer<typeof UpdateProjectBodySchema>;

/**
 * Optimistic concurrency for a Project's configuration (issue #449) — two
 * tokens, each optional, so a client that sends none is served as before. Sent
 * and stale, the write answers 409 `PROJECT_CHANGED` and nothing is written.
 * Neither is the Project's `version`, which no write of its configuration moves.
 *
 * - `configurationVersion` (`ProjectDetail.configurationVersion`) — the
 *   Project's sets: `POST …/stages`, `PUT …/stages/order`, `PUT …/moves`,
 *   `PUT …/organizations`, `PUT …/members`; each of them, and
 *   `DELETE …/stages/:stageId`, moves it.
 * - `version` (`ProjectStage.version`) — a Stage's own edits:
 *   `PATCH …/stages/:stageId`, `PUT …/stages/:stageId/tasks`; each moves it.
 */
const configurationVersionShape = { configurationVersion: z.number().int().positive().optional() };
const stageVersionShape = { version: z.number().int().positive().optional() };

/**
 * `PUT /projects/:id/organizations` — the whole set, in one transaction (409 `PROJECT_ORGANIZATION_IN_USE`).
 * `roles` (`specs/223-project-value-and-parties/` FR-028, FR-033): a change of roles alone is a
 * change of the set, held to `configurationVersion` and moving it.
 */
export const SetProjectOrganizationsBodySchema = z
  .object({ organizationIds: distinctIds(50), roles: organizationRolesSchema.optional(), ...configurationVersionShape })
  .strict();
export type SetProjectOrganizationsBody = z.infer<typeof SetProjectOrganizationsBodySchema>;

/**
 * The answer of `PUT /projects/:id/organizations` when the change the caller
 * just made took the Project out of their own Organization reach — a caller
 * confined to some Organizations who removed them all, making the Project
 * internal (T144 F3). The change committed; nothing else of the Project is
 * theirs to be shown.
 */
export const ProjectOutOfReachAfterWriteSchema = z.object({ id: uuid, outOfReach: z.literal(true) }).strict();
export type ProjectOutOfReachAfterWrite = z.infer<typeof ProjectOutOfReachAfterWriteSchema>;

/** `PUT /projects/:id/members` — the whole set, Members and their Roles, in one Command. */
export const SetProjectMembersBodySchema = z.object({ members: membersSchema, ...configurationVersionShape }).strict();
export type SetProjectMembersBody = z.infer<typeof SetProjectMembersBodySchema>;

// ---------------------------------------------------------------------------
// §2.2 Stages and moves — requests
// ---------------------------------------------------------------------------

/** `POST /projects/:id/stages`. */
export const CreateProjectStageBodySchema = z.object({ ...stageAttributesShape, ...configurationVersionShape }).strict();
export type CreateProjectStageBody = z.infer<typeof CreateProjectStageBodySchema>;

/**
 * `PATCH /projects/:id/stages/:stageId` — any attribute, at least one.
 * `deadlineOn` sets the deadline by hand; `null` drops the manual deadline and
 * recomputes it as start + planned duration (FR-013).
 */
export const UpdateProjectStageBodySchema = z
  .object({ ...stageAttributesShape, deadlineOn: calendarDateSchema.nullable() })
  .partial()
  .extend(stageVersionShape)
  .strict()
  .refine((body) => Object.keys(body).some((key) => key !== 'version'), { message: 'Nothing to change' });
export type UpdateProjectStageBody = z.infer<typeof UpdateProjectStageBodySchema>;

/** `PUT /projects/:id/stages/order` — every Stage id of the Project, in the new order. */
export const ReorderProjectStagesBodySchema = z
  .object({
    stageIds: distinctIds(PROJECT_STAGES_MAX).refine((ids) => ids.length > 0, 'At least one Stage'),
    ...configurationVersionShape,
  })
  .strict();
export type ReorderProjectStagesBody = z.infer<typeof ReorderProjectStagesBodySchema>;

export const ProjectStageMoveSchema = z
  .object({ fromStageId: uuid, toStageId: uuid })
  .strict()
  .refine((move) => move.fromStageId.toLowerCase() !== move.toStageId.toLowerCase(), {
    message: 'A move must connect two different Stages',
  });
export type ProjectStageMove = z.infer<typeof ProjectStageMoveSchema>;

/** `PUT /projects/:id/moves` — the whole set of permitted moves (FR-011). */
export const SetProjectMovesBodySchema = z
  .object({
    moves: z.array(ProjectStageMoveSchema).max(PROJECT_STAGES_MAX * PROJECT_STAGES_MAX),
    ...configurationVersionShape,
  })
  .strict();
export type SetProjectMovesBody = z.infer<typeof SetProjectMovesBodySchema>;

/** `PUT /projects/:id/stages/:stageId/tasks` — the Stage's Task definitions, replaced whole. */
export const SetProjectStageTasksBodySchema = z.object({ tasks: stageTasksSchema, ...stageVersionShape }).strict();
export type SetProjectStageTasksBody = z.infer<typeof SetProjectStageTasksBodySchema>;

/** `POST /projects/:id/move`. */
export const MoveProjectBodySchema = z
  .object({ toStageId: uuid, version: z.number().int().positive() })
  .strict();
export type MoveProjectBody = z.infer<typeof MoveProjectBodySchema>;

/**
 * `POST /projects/:id/close` — discriminated on `outcome`. Completing needs a
 * Stage that permits it and passes its gate; losing is allowed from any Stage,
 * needs a non-archived loss reason and is never gated (FR-005, FR-012).
 */
export const CloseProjectBodySchema = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('completed'), version: z.number().int().positive() }).strict(),
  z
    .object({
      outcome: z.literal('lost'),
      lossReasonId: uuid,
      comment: z.string().trim().max(PROJECT_LOSS_COMMENT_MAX).optional(),
      version: z.number().int().positive(),
    })
    .strict(),
]);
export type CloseProjectBody = z.infer<typeof CloseProjectBodySchema>;

/** `POST /projects/:id/reopen` — back into the Stage it was closed in (FR-006). */
export const ReopenProjectBodySchema = z.object({ version: z.number().int().positive() }).strict();
export type ReopenProjectBody = z.infer<typeof ReopenProjectBodySchema>;

// ---------------------------------------------------------------------------
// §2.3 Links and the record panel — requests
// ---------------------------------------------------------------------------

/** `POST /projects/:id/links`. */
export const CreateProjectLinkBodySchema = z
  .object({ kind: projectRecordKindSchema, recordId: uuid })
  .strict();
export type CreateProjectLinkBody = z.infer<typeof CreateProjectLinkBodySchema>;

/** `GET /projects/records/:kind/:recordId/project` — the path parameters. */
export const RecordProjectParamsSchema = z.object({
  kind: projectPanelRecordKindSchema,
  recordId: uuid,
});
export type RecordProjectParams = z.infer<typeof RecordProjectParamsSchema>;

// ---------------------------------------------------------------------------
// §2.4 Collaboration — requests
// ---------------------------------------------------------------------------

const commentBodySchema = z.string().min(1).max(PROJECT_COMMENT_BODY_MAX);

export const ProjectCommentListQuerySchema = z.object({ kind: projectCommentKindSchema });
export type ProjectCommentListQuery = z.infer<typeof ProjectCommentListQuerySchema>;

/**
 * `POST /projects/:id/comments`. `customFieldValues` (issue #2005) are the
 * note's values, keyed by `project_note` definition key and validated with the
 * administrator's rules; a `required` definition is enforced on every note
 * create, also when none are sent. A message is not a custom-field host: a
 * message with a non-empty bag is refused `422 VALIDATION_FAILED`.
 */
export const CreateProjectCommentBodySchema = z
  .object({
    kind: projectCommentKindSchema,
    body: commentBodySchema,
    customFieldValues: customFieldValuesSchema.optional(),
  })
  .strict();
export type CreateProjectCommentBody = z.infer<typeof CreateProjectCommentBodySchema>;

/**
 * `PATCH /projects/:id/comments/:commentId` — a note, by its author; a message
 * never changes. `customFieldValues` (issue #2005) are merged key by key into
 * what the note holds; absent leaves them as they are.
 */
export const UpdateProjectCommentBodySchema = z
  .object({ body: commentBodySchema, customFieldValues: customFieldValuesSchema.optional() })
  .strict();
export type UpdateProjectCommentBody = z.infer<typeof UpdateProjectCommentBodySchema>;

/**
 * `POST /projects/:id/messages/read` — the caller has read the thread up to and
 * including this message. Named by the message, so no browser clock is in it.
 */
export const MarkProjectMessagesReadBodySchema = z.object({ throughMessageId: uuid }).strict();
export type MarkProjectMessagesReadBody = z.infer<typeof MarkProjectMessagesReadBodySchema>;

/** `POST /projects/:id/attachments` — a private, live asset that is not active content. */
export const CreateProjectAttachmentBodySchema = z.object({ assetId: uuid }).strict();
export type CreateProjectAttachmentBody = z.infer<typeof CreateProjectAttachmentBodySchema>;

const lookupSearchSchema = z.string().trim().max(200).optional();

/** `GET /projects/lookups/mentionable` — people who could see the Project (R-4). */
export const ProjectMentionableLookupQuerySchema = z.object({
  projectId: uuid.optional(),
  q: lookupSearchSchema,
});
export type ProjectMentionableLookupQuery = z.infer<typeof ProjectMentionableLookupQuerySchema>;

/**
 * `GET /projects/lookups/documents` — the `@@` list; answered with
 * `RecordDocumentLookupResponseSchema` of `record-references.ts` (FR-044).
 * Without a `projectId` (a Project being created) Orders and Quote Requests of
 * no Organization are offered — none.
 */
export const ProjectDocumentLookupQuerySchema = z.object({
  projectId: uuid.optional(),
  /**
   * Before a Project exists (the create form): the Organizations chosen on the
   * form, whose Orders and Quote Requests are offered — only those within the
   * caller's reach count. Ignored beside `projectId`, whose Project's
   * Organizations are the answer.
   */
  organizationIds: repeatable(uuid),
  q: lookupSearchSchema,
});
export type ProjectDocumentLookupQuery = z.infer<typeof ProjectDocumentLookupQuerySchema>;

/** At most this many options per lookup answer. */
const lookupLimitSchema = z.coerce.number().int().positive().max(50).default(20);

/**
 * `GET /projects/lookups/organizations` — the Organizations the caller may
 * name on a Project, by name (`q`), or one by `id` (the label of a value chosen
 * earlier). Only Organizations in the caller's reach are ever answered.
 */
export const ProjectOrganizationLookupQuerySchema = z.object({
  q: lookupSearchSchema,
  id: uuid.optional(),
  limit: lookupLimitSchema,
});
export type ProjectOrganizationLookupQuery = z.infer<typeof ProjectOrganizationLookupQuerySchema>;

/**
 * `GET /projects/lookups/admin-users` — active administrators by name or
 * e-mail (`q`), or one by `id` — who may be a Member or a listed person.
 */
export const ProjectAdminUserLookupQuerySchema = z.object({
  q: lookupSearchSchema,
  id: uuid.optional(),
  limit: lookupLimitSchema,
});
export type ProjectAdminUserLookupQuery = z.infer<typeof ProjectAdminUserLookupQuerySchema>;

// ---------------------------------------------------------------------------
// §2.5 Configuration — requests
// ---------------------------------------------------------------------------

/**
 * `GET /projects/roles`, `GET /projects/loss-reasons`. `active=true` leaves
 * archived rows out — what a picker offers; without it every row is listed,
 * archived ones included, because a Project still shows the ones it uses.
 */
export const ProjectDictionaryListQuerySchema = z.object({
  active: z.enum(['true', 'false']).optional(),
});
export type ProjectDictionaryListQuery = z.infer<typeof ProjectDictionaryListQuerySchema>;

/** A Project Role or a loss reason — names per language and a fallback. */
const dictionaryEntryShape = {
  name: localizedNameSchema,
  defaultName: z.string().trim().min(1).max(PROJECT_DICTIONARY_NAME_MAX),
};

/** `POST /projects/roles`. The code is derived from the default name. */
export const CreateProjectRoleBodySchema = z.object(dictionaryEntryShape).strict();
export type CreateProjectRoleBody = z.infer<typeof CreateProjectRoleBodySchema>;

/** `PATCH /projects/roles/:id` — renaming; the code never changes. */
export const UpdateProjectRoleBodySchema = z
  .object(dictionaryEntryShape)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change' });
export type UpdateProjectRoleBody = z.infer<typeof UpdateProjectRoleBodySchema>;

/** `POST /projects/organization-roles` (`specs/223-project-value-and-parties/` FR-026) — as a Project Role. */
export const CreateProjectOrganizationRoleBodySchema = z.object(dictionaryEntryShape).strict();
export type CreateProjectOrganizationRoleBody = z.infer<typeof CreateProjectOrganizationRoleBodySchema>;

export const UpdateProjectOrganizationRoleBodySchema = z
  .object(dictionaryEntryShape)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change' });
export type UpdateProjectOrganizationRoleBody = z.infer<typeof UpdateProjectOrganizationRoleBodySchema>;

export const CreateProjectLossReasonBodySchema = z.object(dictionaryEntryShape).strict();
export type CreateProjectLossReasonBody = z.infer<typeof CreateProjectLossReasonBodySchema>;

export const UpdateProjectLossReasonBodySchema = z
  .object(dictionaryEntryShape)
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, { message: 'Nothing to change' });
export type UpdateProjectLossReasonBody = z.infer<typeof UpdateProjectLossReasonBodySchema>;

/**
 * A Template's Stage in the whole-graph body. `key` names the Stage inside the
 * body — an existing Stage's id, or any label the editor chose for a new one —
 * so a move can name a Stage that has no id yet.
 */
export const ProjectTemplateStageInputSchema = z
  .object({
    key: z.string().trim().min(1).max(64),
    ...stageAttributesShape,
    tasks: stageTasksSchema.optional(),
  })
  .strict();
export type ProjectTemplateStageInput = z.infer<typeof ProjectTemplateStageInputSchema>;

/**
 * `POST /projects/templates`, `PUT /projects/templates/:id` — the whole
 * Template in one body, saved in one Command. A Template carries structure
 * only: no Organizations, Members, value or links (US3 sc.1).
 */
export const ProjectTemplateBodySchema = z
  .object({
    name: z.string().trim().min(1).max(PROJECT_TEMPLATE_NAME_MAX),
    description: descriptionSchema.optional(),
    roleIds: distinctIds(50).optional(),
    stages: z.array(ProjectTemplateStageInputSchema).min(1).max(PROJECT_STAGES_MAX),
    moves: z
      .array(
        z
          .object({ fromStageKey: z.string().min(1).max(64), toStageKey: z.string().min(1).max(64) })
          .strict(),
      )
      .max(PROJECT_STAGES_MAX * PROJECT_STAGES_MAX)
      .optional(),
  })
  .strict()
  .superRefine((body, ctx) => {
    const keys = body.stages.map((stage) => stage.key);
    const known = new Set(keys);
    if (known.size !== keys.length) {
      ctx.addIssue({ code: 'custom', path: ['stages'], message: 'Each Stage key may appear once' });
    }
    const seen = new Set<string>();
    (body.moves ?? []).forEach((move, index) => {
      if (!known.has(move.fromStageKey) || !known.has(move.toStageKey)) {
        ctx.addIssue({ code: 'custom', path: ['moves', index], message: 'A move must name Stages of this Template' });
      }
      if (move.fromStageKey === move.toStageKey) {
        ctx.addIssue({ code: 'custom', path: ['moves', index], message: 'A move must connect two different Stages' });
      }
      const pair = `${move.fromStageKey}\u0000${move.toStageKey}`;
      if (seen.has(pair)) {
        ctx.addIssue({ code: 'custom', path: ['moves', index], message: 'Each move may appear once' });
      }
      seen.add(pair);
    });
  });
export type ProjectTemplateBody = z.infer<typeof ProjectTemplateBodySchema>;

// ---------------------------------------------------------------------------
// §2.6 Analytics — request
// ---------------------------------------------------------------------------

/** Every `GET /projects/analytics/*` figure takes this (`projects:analytics`). */
export const ProjectAnalyticsQuerySchema = z
  .object({
    from: calendarDateSchema,
    to: calendarDateSchema,
    templateId: uuid.optional(),
    organizationId: uuid.optional(),
    projectManagerId: uuid.optional(),
  })
  .refine((query) => query.from <= query.to, { message: 'The range ends before it starts', path: ['to'] });
export type ProjectAnalyticsQuery = z.infer<typeof ProjectAnalyticsQuerySchema>;

// ---------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------

const personSchema = z.object({ id: uuid, name: z.string() });

/** A Project Role or a loss reason as configured. */
const dictionaryEntrySchema = z.object({
  id: uuid,
  code: z.string(),
  name: z.record(z.string(), z.string()),
  defaultName: z.string(),
  /**
   * The name in the language the response is written in: that language, then
   * the same primary language, then `defaultName`, then English (`pickOperatorText`).
   */
  label: z.string(),
  /** Seeded rows: renamable and archivable, never deletable. */
  isSystem: z.boolean(),
  archivedAt: isoTimestampSchema.nullable(),
  position: z.number().int(),
});

export const ProjectRoleSchema = dictionaryEntrySchema;
export type ProjectRole = z.infer<typeof ProjectRoleSchema>;
export const ProjectLossReasonSchema = dictionaryEntrySchema;
export type ProjectLossReason = z.infer<typeof ProjectLossReasonSchema>;
/**
 * An Organization role (`specs/223-project-value-and-parties/` FR-026): what an
 * Organization does in one Project. A label; it grants no permission (FR-031).
 * The platform seeds none, so `isSystem` is always `false`.
 */
export const ProjectOrganizationRoleSchema = dictionaryEntrySchema;
export type ProjectOrganizationRole = z.infer<typeof ProjectOrganizationRoleSchema>;

/** The role an Organization holds in a Project, named in the reader's language; `archived` while no longer offered. */
export const ProjectOrganizationRoleRefSchema = z.object({ id: uuid, name: z.string(), archived: z.boolean() });
export type ProjectOrganizationRoleRef = z.infer<typeof ProjectOrganizationRoleRefSchema>;

export const ProjectCurrentStageSchema = z.object({
  id: uuid,
  name: z.string(),
  color: z.string(),
  deadlineOn: z.string().nullable(),
  overdue: z.boolean(),
});
export type ProjectCurrentStage = z.infer<typeof ProjectCurrentStageSchema>;

export const ProjectSummarySchema = z.object({
  id: uuid,
  number: z.string(),
  title: z.string(),
  state: projectStateSchema,
  currentStage: ProjectCurrentStageSchema.nullable(),
  organizations: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      /** `specs/223-project-value-and-parties/` FR-030 — `null` when it has none. */
      role: ProjectOrganizationRoleRefSchema.nullable().optional(),
    }),
  ),
  value: ProjectValueSchema.nullable(),
  projectManagers: z.array(personSchema),
  createdAt: isoTimestampSchema,
  closedAt: isoTimestampSchema.nullable(),
});
export type ProjectSummary = z.infer<typeof ProjectSummarySchema>;

/** `GET /projects` — one page, its next cursor and the total the caller may see. */
export const ProjectListResponseSchema = z.object({
  items: z.array(ProjectSummarySchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
});
export type ProjectListResponse = z.infer<typeof ProjectListResponseSchema>;

export const ProjectStageSchema = z.object({
  id: uuid,
  name: z.string(),
  color: z.string(),
  position: z.number().int(),
  plannedDurationDays: z.number().int(),
  responsibleRoleIds: z.array(uuid),
  alertOffsetsDays: z.array(z.number().int()),
  completionGate: z.boolean(),
  completionPermitted: z.boolean(),
  startedOn: z.string().nullable(),
  deadlineOn: z.string().nullable(),
  deadlineManual: z.boolean(),
  tasksMaterializedAt: isoTimestampSchema.nullable(),
  tasksSkippedAt: isoTimestampSchema.nullable(),
  /**
   * Creating the Stage's Tasks failed on its last entry and has not been done
   * since — `POST …/stages/:stageId/materialize-tasks` creates them (R-8).
   */
  tasksMaterializeFailed: z.boolean(),
  /** The Stage's own Task definitions (R-7). */
  stageTasks: z.array(StageTaskDefinitionSchema.extend({ id: uuid, position: z.number().int() })),
  /** What `PATCH …/stages/:stageId` and `PUT …/stages/:stageId/tasks` name (issue #449). */
  version: z.number().int().positive(),
});
export type ProjectStage = z.infer<typeof ProjectStageSchema>;

export const ProjectMemberSchema = z.object({
  id: uuid,
  adminUser: personSchema.extend({ active: z.boolean() }),
  roles: z.array(z.object({ id: uuid, name: z.string(), archived: z.boolean() })),
  addedAt: isoTimestampSchema,
});
export type ProjectMember = z.infer<typeof ProjectMemberSchema>;

export const ProjectDetailSchema = ProjectSummarySchema.extend({
  description: z.string(),
  references: z.array(RecordReferenceSchema),
  startOn: z.string(),
  visibility: projectVisibilitySchema,
  viewers: z.array(personSchema),
  template: z.object({ id: uuid, name: z.string() }).nullable(),
  lostStageId: uuid.nullable(),
  lossReason: z.object({ id: uuid, name: z.string() }).nullable(),
  lossComment: z.string().nullable(),
  stages: z.array(ProjectStageSchema),
  moves: z.array(z.object({ fromStageId: uuid, toStageId: uuid })),
  /** Stages no permitted move reaches from the first — a warning, not an error. */
  unreachableStageIds: z.array(uuid),
  members: z.array(ProjectMemberSchema),
  linkCount: z.number().int().nonnegative(),
  /** Messages written by somebody else since the caller's read marker. */
  unreadMessageCount: z.number().int().nonnegative(),
  customFieldValues: customFieldValuesSchema,
  version: z.number().int().positive(),
  /** What the Project's sets — Stages added or reordered, workflow, Organizations, Members — name (issue #449). */
  configurationVersion: z.number().int().positive(),
  permissions: z.object({ canWrite: z.boolean(), canConfigure: z.boolean() }),
  /**
   * `specs/192-organization-merge/` FR-051, FR-052 — set on an archived
   * (merged) Project only: the Project it was merged into, when, and by which
   * merge. Such a Project is read-only; its screen leads to the survivor.
   */
  mergedIntoProjectId: uuid.nullable().optional(),
  mergedAt: isoTimestampSchema.nullable().optional(),
  mergeId: uuid.nullable().optional(),
  /**
   * `specs/193-admin-form-extensions/` D-300.1 — present only when the request
   * named modules with `?extensions=`: per module serving the Project in admin
   * reads, its side-table loader's value keyed by field, or `null` for a
   * Project it holds nothing for. A module not served there is absent.
   */
  extensions: ExtensionAttributesSchema.optional(),
});
export type ProjectDetail = z.infer<typeof ProjectDetailSchema>;

export const ProjectStageEntrySchema = z.object({
  id: uuid,
  kind: projectStageEntryKindSchema,
  fromStageId: uuid.nullable(),
  toStageId: uuid.nullable(),
  fromStageName: z.string().nullable(),
  toStageName: z.string().nullable(),
  notes: z.array(projectStageEntryNoteSchema),
  actor: personSchema.nullable(),
  at: isoTimestampSchema,
});
export type ProjectStageEntry = z.infer<typeof ProjectStageEntrySchema>;

export const SetProjectMovesResultSchema = z.object({
  moves: z.array(z.object({ fromStageId: uuid, toStageId: uuid })),
  unreachableStageIds: z.array(uuid),
  /** The Project's `configurationVersion` after the write — what the next of its sets names (issue #449). */
  configurationVersion: z.number().int().positive(),
});
export type SetProjectMovesResult = z.infer<typeof SetProjectMovesResultSchema>;

/** `POST /projects/:id/move` — the Project after the move and what the move recorded. */
export const ProjectMoveResultSchema = z.object({
  project: ProjectDetailSchema,
  entry: ProjectStageEntrySchema,
  createdTaskIds: z.array(uuid),
  notes: z.array(projectStageEntryNoteSchema),
});
export type ProjectMoveResult = z.infer<typeof ProjectMoveResultSchema>;

export const MaterializeStageTasksResultSchema = z.object({ created: z.number().int().nonnegative() });
export type MaterializeStageTasksResult = z.infer<typeof MaterializeStageTasksResultSchema>;

/**
 * A linked record. `number`, `status`, `amount`, `currency` and `href` are
 * present only when `available` — a record the reader may not read, one that is
 * gone, or one whose owning module is switched off is listed as unavailable
 * (FR-023, FR-024).
 */
export const ProjectLinkSchema = z.object({
  id: uuid,
  kind: projectRecordKindSchema,
  recordId: uuid,
  available: z.boolean(),
  number: z.string().optional(),
  /** The record's status code, as its owner stores it. */
  status: z.string().optional(),
  /**
   * The status's name in the response language, as the record's owner names it
   * (issue #455) — what a reader is shown; `status` stays the machine token.
   */
  statusName: z.string().optional(),
  amount: z.string().optional(),
  currency: z.string().optional(),
  /**
   * A Quote Request's link only, while available — how far its lines are
   * agreed (issue #456, `quoteRequestAmountSchema`). `amount` is absent when
   * no line has a price.
   */
  agreement: z.enum(['agreed', 'partial', 'none']).optional(),
  href: z.string().optional(),
  linkedBy: personSchema.nullable(),
  linkedAt: isoTimestampSchema,
});
export type ProjectLink = z.infer<typeof ProjectLinkSchema>;

/** `GET /projects/:id/tasks` — Tasks by Stage; `tasksAvailable: false` while `tasks` is off. */
export const ProjectTasksResponseSchema = z.object({
  tasksAvailable: z.boolean(),
  stages: z.array(z.object({ stageId: uuid, tasks: z.array(TaskSummarySchema) })),
});
export type ProjectTasksResponse = z.infer<typeof ProjectTasksResponseSchema>;

export const ProjectCommentSchema = z.object({
  id: uuid,
  kind: projectCommentKindSchema,
  author: personSchema,
  body: z.string(),
  references: z.array(RecordReferenceSchema),
  editedAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  /** A note's `project_note` values (issue #2005); always `{}` on a message. */
  customFieldValues: customFieldValuesSchema,
});
export type ProjectComment = z.infer<typeof ProjectCommentSchema>;

export const ProjectUnreadMessagesSchema = z.object({
  unreadMessageCount: z.number().int().nonnegative(),
});
export type ProjectUnreadMessages = z.infer<typeof ProjectUnreadMessagesSchema>;

export const ProjectAttachmentSchema = z.object({
  id: uuid,
  assetId: uuid,
  fileName: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number().int().nonnegative(),
  url: z.string().nullable(),
  uploadedBy: personSchema,
  createdAt: isoTimestampSchema,
});
export type ProjectAttachment = z.infer<typeof ProjectAttachmentSchema>;

export const ProjectMentionableOptionSchema = z.object({ id: uuid, name: z.string(), email: z.string() });
export type ProjectMentionableOption = z.infer<typeof ProjectMentionableOptionSchema>;

export const ProjectTemplateSummarySchema = z.object({
  id: uuid,
  name: z.string(),
  stageCount: z.number().int().nonnegative(),
  archivedAt: isoTimestampSchema.nullable(),
  updatedAt: isoTimestampSchema,
});
export type ProjectTemplateSummary = z.infer<typeof ProjectTemplateSummarySchema>;

export const ProjectTemplateDetailSchema = z.object({
  id: uuid,
  name: z.string(),
  description: z.string(),
  roleIds: z.array(uuid),
  stages: z.array(
    z.object({
      id: uuid,
      name: z.string(),
      color: z.string(),
      position: z.number().int(),
      plannedDurationDays: z.number().int(),
      responsibleRoleIds: z.array(uuid),
      alertOffsetsDays: z.array(z.number().int()),
      completionGate: z.boolean(),
      completionPermitted: z.boolean(),
      tasks: z.array(StageTaskDefinitionSchema.extend({ id: uuid, position: z.number().int() })),
    }),
  ),
  moves: z.array(z.object({ fromStageId: uuid, toStageId: uuid })),
  archivedAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});
export type ProjectTemplateDetail = z.infer<typeof ProjectTemplateDetailSchema>;

export const ProjectDetailResponseSchema = dataEnvelope(ProjectDetailSchema);
export const ProjectSummaryResponseSchema = dataEnvelope(ProjectSummarySchema);
/** The Project a record is in; `null` when it is in none the reader may see (issue #3242). */
export const RecordProjectResponseSchema = dataEnvelope(ProjectSummarySchema.nullable());
export const ProjectStageResponseSchema = dataEnvelope(ProjectStageSchema);
export const ProjectStageEntryListResponseSchema = dataEnvelope(z.array(ProjectStageEntrySchema));
export const SetProjectMovesResponseSchema = dataEnvelope(SetProjectMovesResultSchema);
export const ProjectMoveResponseSchema = dataEnvelope(ProjectMoveResultSchema);
export const MaterializeStageTasksResponseSchema = dataEnvelope(MaterializeStageTasksResultSchema);
export const ProjectLinkResponseSchema = dataEnvelope(ProjectLinkSchema);
export const ProjectLinkListResponseSchema = dataEnvelope(z.array(ProjectLinkSchema));
export const ProjectTasksEnvelopeSchema = dataEnvelope(ProjectTasksResponseSchema);
export const ProjectCommentResponseSchema = dataEnvelope(ProjectCommentSchema);
export const ProjectCommentListResponseSchema = dataEnvelope(z.array(ProjectCommentSchema));
export const ProjectUnreadMessagesResponseSchema = dataEnvelope(ProjectUnreadMessagesSchema);
export const ProjectAttachmentResponseSchema = dataEnvelope(ProjectAttachmentSchema);
export const ProjectAttachmentListResponseSchema = dataEnvelope(z.array(ProjectAttachmentSchema));
export const ProjectMentionableLookupResponseSchema = dataEnvelope(z.array(ProjectMentionableOptionSchema));

export const ProjectOrganizationOptionSchema = z.object({ id: uuid, name: z.string() });
export type ProjectOrganizationOption = z.infer<typeof ProjectOrganizationOptionSchema>;
export const ProjectOrganizationLookupResponseSchema = dataEnvelope(z.array(ProjectOrganizationOptionSchema));

export const ProjectAdminUserOptionSchema = z.object({ id: uuid, name: z.string(), email: z.string() });
export type ProjectAdminUserOption = z.infer<typeof ProjectAdminUserOptionSchema>;
export const ProjectAdminUserLookupResponseSchema = dataEnvelope(z.array(ProjectAdminUserOptionSchema));

/**
 * `GET /projects/visibility-setting` — the module setting `projects.visibility`
 * as it stands, so a screen can say what *Follow the module setting* means.
 */
export const ProjectVisibilitySettingSchema = z.object({ setting: projectVisibilitySettingSchema });
export type ProjectVisibilitySettingInfo = z.infer<typeof ProjectVisibilitySettingSchema>;
export const ProjectVisibilitySettingResponseSchema = dataEnvelope(ProjectVisibilitySettingSchema);
export const ProjectRoleResponseSchema = dataEnvelope(ProjectRoleSchema);
export const ProjectRoleListResponseSchema = dataEnvelope(z.array(ProjectRoleSchema));
export const ProjectLossReasonResponseSchema = dataEnvelope(ProjectLossReasonSchema);
export const ProjectLossReasonListResponseSchema = dataEnvelope(z.array(ProjectLossReasonSchema));
export const ProjectOrganizationRoleResponseSchema = dataEnvelope(ProjectOrganizationRoleSchema);
export const ProjectOrganizationRoleListResponseSchema = dataEnvelope(z.array(ProjectOrganizationRoleSchema));
export const ProjectTemplateListResponseSchema = dataEnvelope(z.array(ProjectTemplateSummarySchema));
export const ProjectTemplateResponseSchema = dataEnvelope(ProjectTemplateDetailSchema);
// `GET /projects/:id/history` answers `RecordHistoryPageSchema`, and
// `GET /projects/lookups/documents` `RecordDocumentLookupResponseSchema`, both
// of `record-references.ts`.

// ---------------------------------------------------------------------------
// §2.6 Analytics — responses (FR-037, FR-038)
// ---------------------------------------------------------------------------

/** An amount in one currency; money figures are per currency, never summed across. */
export const ProjectCurrencyAmountSchema = z.object({ currency: z.string(), amount: z.string() });
export type ProjectCurrencyAmount = z.infer<typeof ProjectCurrencyAmountSchema>;

/**
 * Every figure states the period it covers, how many Projects it was computed
 * from and how many it left out for a missing value (FR-038) — and the time
 * zone its days were counted in (issue #475): the `analytics` module's
 * reporting time zone, or `UTC` while that module is off. An IANA name;
 * additive, so a reply without it parses as before.
 */
export function projectAnalyticsEnvelope<T extends z.ZodTypeAny>(data: T) {
  return z.object({
    from: z.string(),
    to: z.string(),
    projectCount: z.number().int().nonnegative(),
    excluded: z.object({ noValue: z.number().int().nonnegative() }),
    timeZone: z.string().min(1).optional(),
    data,
  });
}

export const ProjectAnalyticsSummarySchema = z.object({
  opened: z.number().int().nonnegative(),
  completed: z.number().int().nonnegative(),
  lost: z.number().int().nonnegative(),
  /** completed / (completed + lost); `null` when nothing closed. */
  completionRate: z.number().min(0).max(1).nullable(),
});
export const ProjectAnalyticsDurationsSchema = z.object({
  completedAverageDays: z.number().nullable(),
  completedCount: z.number().int().nonnegative(),
  lostAverageDays: z.number().nullable(),
  lostCount: z.number().int().nonnegative(),
});
/** Grouped by Stage **name** (`lower(trim(name))`), as Stages are per Project (R-15). */
export const ProjectAnalyticsTimeInStageSchema = z.array(
  z.object({
    stageName: z.string(),
    averageDays: z.number().nullable(),
    sampleCount: z.number().int().nonnegative(),
  }),
);
export const ProjectAnalyticsLossesSchema = z.object({
  byStage: z.array(z.object({ stageName: z.string(), count: z.number().int().nonnegative(), share: z.number() })),
  byReason: z.array(
    z.object({
      lossReasonId: uuid,
      code: z.string(),
      name: z.string(),
      count: z.number().int().nonnegative(),
      share: z.number(),
    }),
  ),
  lostValue: z.array(ProjectCurrencyAmountSchema),
});
export const ProjectAnalyticsValueSchema = z.object({
  average: z.array(ProjectCurrencyAmountSchema.extend({ count: z.number().int().nonnegative() })),
});
export const ProjectAnalyticsTopOpenSchema = z.array(ProjectSummarySchema);
export const ProjectAnalyticsManagersSchema = z.array(
  z.object({ adminUser: personSchema, completedCount: z.number().int().nonnegative() }),
);

export const ProjectAnalyticsSummaryResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsSummarySchema);
export const ProjectAnalyticsDurationsResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsDurationsSchema);
export const ProjectAnalyticsTimeInStageResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsTimeInStageSchema);
export const ProjectAnalyticsLossesResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsLossesSchema);
export const ProjectAnalyticsValueResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsValueSchema);
export const ProjectAnalyticsTopOpenResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsTopOpenSchema);
export const ProjectAnalyticsManagersResponseSchema = projectAnalyticsEnvelope(ProjectAnalyticsManagersSchema);

// ---------------------------------------------------------------------------
// Error codes (`contracts/admin-api.md` §2)
// ---------------------------------------------------------------------------

/**
 * The codes the Projects API raises. Each joins the platform's `ERROR_CODES`,
 * the `projects` manifest's `errorCodes` and the module's `errors.<CODE>`
 * sentences in the change that adds its first raise site —
 * `check:error-translations` refuses a code enumerated before a manifest
 * declares it.
 */
export const PROJECTS_ERROR_CODES = [
  /** No such Project, or one out of the caller's reach or visibility — indistinguishable. */
  'PROJECT_NOT_FOUND',
  /** A Project with links cannot be deleted; unlink first. */
  'PROJECT_HAS_LINKS',
  /** A linked record belongs to the Organization being removed. */
  'PROJECT_ORGANIZATION_IN_USE',
  /** An Organization outside the caller's reach. */
  'PROJECT_ORGANIZATION_OUT_OF_SCOPE',
  'PROJECT_STAGE_CURRENT',
  'PROJECT_STAGE_HAS_TASKS',
  'PROJECT_STAGE_LAST',
  /** The Project's workflow has no move between the two Stages. */
  'PROJECT_MOVE_NOT_PERMITTED',
  /** The Stage's completion gate is closed; `details.openTaskCount` counts the open Tasks, `details.openTasks` names them to a reader of Tasks. */
  'PROJECT_STAGE_GATE_OPEN_TASKS',
  /** The `version` sent is stale. */
  'PROJECT_CHANGED',
  /** A registered stage guard refused; `details.reason` is its sentence. */
  'PROJECT_GUARD_REFUSED',
  /** Completing is not permitted from the current Stage. */
  'PROJECT_COMPLETION_NOT_PERMITTED',
  /** The record to link does not exist or is not readable by the caller. */
  'PROJECT_RECORD_NOT_FOUND',
  /** The record already belongs to a Project; `details.project` names it if visible. */
  'PROJECT_RECORD_ALREADY_LINKED',
  'PROJECT_LINK_ORGANIZATION_MISMATCH',
  /** Only a note's author edits or deletes it. */
  'PROJECT_NOTE_NOT_AUTHOR',
  /** A message is never edited or deleted (FR-025). */
  'PROJECT_MESSAGE_IMMUTABLE',
  /** `materialize-tasks` was asked of a Stage whose entry did not record a failure (R-8). */
  'PROJECT_STAGE_TASKS_NOT_RETRYABLE',
  /** The loss reason is unknown or archived (FR-005). */
  'PROJECT_LOSS_REASON_INVALID',
  /** A Member or listed person is not an active administrator, or a Role is unknown (FR-008). */
  'PROJECT_MEMBER_INVALID',
  /**
   * The Organization role is unknown, or archived and not already held by that
   * Organization on that Project (`specs/223-project-value-and-parties/` FR-028).
   */
  'PROJECT_ORGANIZATION_ROLE_INVALID',
  /** The Template is unknown or archived. */
  'PROJECT_TEMPLATE_NOT_FOUND',
  /** No Project Role or loss reason with that id. */
  'PROJECT_DICTIONARY_ENTRY_NOT_FOUND',
  /** A seeded Role or loss reason is never deleted — archive it. */
  'PROJECT_DICTIONARY_ENTRY_SYSTEM',
  /** A Project or Template uses the Role or loss reason — archive it. */
  'PROJECT_DICTIONARY_ENTRY_IN_USE',
  /** Another row of the same dictionary has this default name, whatever its case. */
  'PROJECT_DICTIONARY_NAME_TAKEN',
  /** The uploaded file is larger than {@link PROJECT_ATTACHMENT_MAX_BYTES}. */
  'PROJECT_ATTACHMENT_TOO_LARGE',
  /** A saved view of the Projects list named as one its owner already has, case-insensitively (#1734). */
  'PROJECT_SAVED_VIEW_NAME_TAKEN',
  /** A write names a Project merged into another one; `details.survivorId` (`specs/192-organization-merge/` OQ-6). */
  'PROJECT_MERGED',
  /**
   * A Project merge start that does not confirm every Organization gaining
   * access to the survivor; `details.organizationIds` (FR-090).
   */
  'PROJECT_MERGE_ORGANIZATION_ACCESS_UNCONFIRMED',
] as const;
export type ProjectsErrorCode = (typeof PROJECTS_ERROR_CODES)[number];

/**
 * `details` of 409 `PROJECT_STAGE_GATE_OPEN_TASKS`: how many Tasks of the Stage
 * are open, and — only to a caller who holds `tasks:read` — which ones. A move
 * needs `projects:write` alone, so a Task's number and title are not the
 * refusal's to hand to somebody who may not read Tasks.
 */
export const ProjectStageGateOpenTasksDetailsSchema = z.object({
  openTaskCount: z.number().int().positive(),
  openTasks: z.array(z.object({ id: uuid, number: z.string(), title: z.string() })).optional(),
});
export type ProjectStageGateOpenTasksDetails = z.infer<typeof ProjectStageGateOpenTasksDetailsSchema>;

// ---------------------------------------------------------------------------
// Events (`data-model.md` §2.5) — emitted once per Command, on commit
// ---------------------------------------------------------------------------

interface ProjectsEventEnvelope {
  eventId: string;
  occurredAt: string;
}

export const PROJECTS_EVENTS = {
  PROJECT_CREATED: 'projects.project.created.v1',
  STAGE_MOVED: 'projects.stage.moved.v1',
  PROJECT_CLOSED: 'projects.project.closed.v1',
  PROJECT_REOPENED: 'projects.project.reopened.v1',
  RECORD_LINKED: 'projects.record.linked.v1',
  RECORD_UNLINKED: 'projects.record.unlinked.v1',
} as const;

/** Payload of `projects.project.created.v1`. */
export interface ProjectCreatedEvent extends ProjectsEventEnvelope {
  projectId: string;
  templateId: string | null;
}

/** Payload of `projects.stage.moved.v1` — names as they were at the move. */
export interface ProjectStageMovedEvent extends ProjectsEventEnvelope {
  projectId: string;
  fromStageId: string | null;
  toStageId: string;
  fromStageName: string | null;
  toStageName: string;
}

/** Payload of `projects.project.closed.v1`. */
export interface ProjectClosedEvent extends ProjectsEventEnvelope {
  projectId: string;
  outcome: ProjectOutcome;
  /** The Stage the Project was closed in. */
  stageId: string;
  /** The loss reason's code, when lost. */
  lossReasonCode?: string;
}

/** Payload of `projects.project.reopened.v1`. */
export interface ProjectReopenedEvent extends ProjectsEventEnvelope {
  projectId: string;
  stageId: string;
}

/** Payload of `projects.record.linked.v1` and `projects.record.unlinked.v1`. */
export interface ProjectRecordLinkEvent extends ProjectsEventEnvelope {
  projectId: string;
  recordKind: ProjectRecordKind;
  recordId: string;
}

// ---------------------------------------------------------------------------
// Published port and the stage-guard registry (`contracts/ports-and-events.md` §2)
//
// The `Container name:` marker of each is added in the change that registers
// it (`check:port-shape` refuses a marked port nothing registers — CRM
// `research.md` N-5).
// ---------------------------------------------------------------------------

/** A Project as it crosses a module boundary — a plain shape, never the entity. */
export interface ProjectRecord {
  id: string;
  number: string;
  title: string;
  state: ProjectState;
  currentStageId: string | null;
  currentStageName: string | null;
  organizationIds: string[];
  valueAmount: string | null;
  valueCurrency: string | null;
  templateId: string | null;
  closedAt: Date | null;
  createdAt: Date;
  /**
   * `specs/192-organization-merge/` FR-051, FR-052 — set on an archived
   * (merged) Project, which only {@link ProjectReadPort.findById} answers: the
   * Project it was merged into, when, and by which merge. `null` otherwise.
   */
  mergedIntoProjectId: string | null;
  mergedAt: Date | null;
  mergeId: string | null;
  /**
   * The custom-field values as stored on the Project (`specs/186-aggregate-ports/`
   * FR-015) — every key the bag holds, `internal` fields included: the reader is
   * code, and what an administrator's screen hides is the screen's affair.
   */
  customFieldValues: Record<string, unknown>;
  /**
   * The optimistic-concurrency token of the Project's own fields, state and
   * Stage (`ProjectDetail.version`) — what {@link ProjectCommandPort}'s
   * `expectedVersion` names on `update`, `setCustomFieldValues`, `moveToStage`,
   * `close` and `reopen`.
   */
  version: number;
  /**
   * The token of the Project's sets (`ProjectDetail.configurationVersion`,
   * issue #449) — what `expectedVersion` names on `setOrganizations` and
   * `setMembers`.
   */
  configurationVersion: number;
}

/**
 * Container name: `projectReadPort`. Owner: `projects`.
 *
 * Reading Projects from another module — overlays and later modules.
 *
 * Every read goes through the module's access seam: a Project out of the
 * caller's Organization reach or visibility is `null`, as one that does not
 * exist is.
 *
 * **Owner off:** the seam fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`.
 */
export interface ProjectReadPort {
  /**
   * `options.include` (`specs/187-side-table-extensions/` FR-058) names the
   * side-table extensions to attach as `extensions.<moduleId>` to the Projects
   * the caller may see; absent or empty, the answer is exactly what it was
   * without it. The same holds for {@link findByRecord}, {@link findByIds} and
   * {@link search}.
   */
  findById(id: string, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<ProjectRecord> | null>;
  findByRecord(
    kind: ProjectRecordKind,
    id: string,
    options?: EntityExtensionReadOptions,
  ): Promise<WithEntityExtensions<ProjectRecord> | null>;
  /**
   * `specs/209-quote-led-crm/` research R-08 — the link holding record `kind`/`id`, if the
   * caller may see its Project; `null` for a record in no Project and for one in a Project out
   * of sight alike, as {@link findByRecord}. What a module that linked a record needs to unlink
   * it through `projectCommandPort.unlink`.
   */
  findLinkByRecord(kind: ProjectRecordKind, id: string): Promise<{ projectId: string; linkId: string } | null>;
  /**
   * The Projects of `ids` the caller may see, in no particular order — a
   * hidden, missing or malformed id is simply absent. One query for a page of
   * references (`specs/165-task-management/` R-5).
   */
  findByIds(ids: readonly string[], options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<ProjectRecord>[]>;
  /**
   * Projects the caller may see whose number or title contains `q`
   * (case-insensitively; every visible one for an empty `q`), newest first, at
   * most `limit` (≤ 20) — the Projects group of the `@@` list (R-5).
   */
  search(query: ProjectSearchQuery, options?: EntityExtensionReadOptions): Promise<WithEntityExtensions<ProjectRecord>[]>;
  /**
   * The notes written on the Projects the caller may see, one page at a time,
   * oldest first — for a cross-record notes list or an export (issue #1905).
   * Narrowed by Organization, author and creation time, all optional and
   * combined with *and*. A note is a `note` comment that has not been deleted;
   * the internal **messages** of a Project are not notes and are never listed.
   *
   * **The notes of an Organization** are the notes of every Project linked to
   * it, whichever other Organizations that Project is linked to as well; an
   * internal Project (linked to none) has notes of no Organization, so an
   * `organizationId` never selects them.
   *
   * The reach is the one every other method has, `ProjectAccess` under the
   * caller's own context: a Project out of the caller's Organization reach —
   * any one of its Organizations — or its visibility contributes no note, and
   * a caller without `projects:read` reads none. A malformed `organizationId`
   * or `authorAdminUserId` selects nothing. A `cursor` this port did not
   * issue, or an invalid `Date`, is refused with 422 `VALIDATION_FAILED`.
   */
  listNotes(query: ProjectNoteQuery): Promise<ProjectNotePage>;
  /**
   * `specs/192-organization-merge/` FR-002, FR-062 — what merging `loserId`
   * into `survivorId` would do: every refusal (the host's, the participants'
   * and the completeness twin's), per present participant the rows that would
   * follow, and the values that differ. Writes nothing. Both Projects must be
   * visible to the caller, or it is refused `404 PROJECT_NOT_FOUND` as for a
   * missing one.
   */
  previewMerge(survivorId: string, input: { readonly loserId: string }): Promise<ProjectMergePreview>;
  /**
   * The survivor's id when `id` was merged into it, else `id` itself — what a
   * renderer of `[[project:<id>]]` tokens asks before it reads the Project, so
   * a mention of a merged Project leads to its survivor (FR-093). One hop by
   * construction: an archived Project can never be merged again.
   */
  resolveMerged(id: string): Promise<string>;
  /** One Project merge with its steps, or `null` — also when either Project is not visible to the caller. */
  getMerge(mergeId: string): Promise<ProjectMergeRecord | null>;
}

/** What `ProjectReadPort.search` is asked. */
export interface ProjectSearchQuery {
  q?: string;
  /** At most {@link PROJECT_READ_PORT_SEARCH_MAX}. */
  limit: number;
}

/** The most Projects one `ProjectReadPort.search` answers. */
export const PROJECT_READ_PORT_SEARCH_MAX = 20;

/** A note on a Project as it crosses a module boundary — a plain shape, never the entity. */
export interface ProjectNoteRecord {
  id: string;
  projectId: string;
  /** The Project's Organizations, as {@link ProjectRecord.organizationIds}; empty for an internal Project. */
  organizationIds: string[];
  /** Who wrote it; `name` is `''` for an administrator `admin_users` no longer knows. */
  author: { id: string; name: string };
  /** The text as stored, reference tokens included. */
  body: string;
  createdAt: Date;
  /** When its author last edited it; `null` for a note never edited. */
  editedAt: Date | null;
  /** Its `project_note` custom-field values (issue #2005), every key as stored; `{}` for none. */
  customFieldValues: Record<string, unknown>;
}

/** What `ProjectReadPort.listNotes` is asked. */
export interface ProjectNoteQuery {
  /** Only the notes of the Projects linked to this Organization. */
  organizationId?: string | undefined;
  /** Only the notes this administrator wrote. */
  authorAdminUserId?: string | undefined;
  /** Only notes created at or after this instant. */
  createdFrom?: Date | undefined;
  /** Only notes created strictly before this instant. */
  createdBefore?: Date | undefined;
  /** The previous page's `nextCursor`; absent or `null` for the first page. */
  cursor?: string | null | undefined;
  /** At most {@link PROJECT_READ_PORT_NOTES_MAX}; `0` answers an empty page. */
  limit: number;
}

/** One page of `ProjectReadPort.listNotes`; `nextCursor` is `null` on the last. */
export interface ProjectNotePage {
  items: ProjectNoteRecord[];
  nextCursor: string | null;
}

/** The most notes one `ProjectReadPort.listNotes` page answers. */
export const PROJECT_READ_PORT_NOTES_MAX = 100;

/**
 * What `ProjectCommandPort.update` may change — the four fields
 * `projects.project.update` writes, the admin `PATCH`'s body without its
 * `version` (which travels as `options.expectedVersion`), its custom fields
 * (`setCustomFieldValues`) and who sees the Project (not offered).
 */
export type ProjectUpdatePatch = Pick<UpdateProjectBody, 'title' | 'description' | 'value' | 'startOn'>;

/** What `ProjectCommandPort.close` is given: `POST …/close`'s body without its `version`. */
export type ProjectCloseInput =
  | { readonly outcome: 'completed' }
  | { readonly outcome: 'lost'; readonly lossReasonId: string; readonly comment?: string };

/**
 * Container name: `projectCommandPort`. Owner: `projects` (`specs/186-aggregate-ports/`
 * US7, issue #1828, D-293).
 *
 * The Project aggregate's write port: each method runs the audited Command —
 * or, for `setOrganizations`, the one transaction of Commands — the admin
 * route for the same operation runs, through the route's own service, with the
 * ambient actor. **No permission is checked** — the caller is the gate; never
 * resolve it for a customer-facing route. Call it after your own commit: a call
 * is its own transaction.
 *
 * **Whose Projects.** Every method starts, as the route does, from the
 * Projects the ambient caller may see: under `withSystemScope` every one;
 * under `withSystemScopeActingFor(adminUserId, reason)` that administrator's,
 * both rules applied (`projects:read`, Organization reach, visibility). A
 * Project the caller may not see is `404 PROJECT_NOT_FOUND`, as a missing one.
 * `create` and `addComment` record an administrator on the row (the creator,
 * the author) and so are refused `403 FORBIDDEN` before anything is read when
 * no administrator is behind the call — run them under
 * `withSystemScopeActingFor`.
 *
 * **What follows the write follows a port call too**: the Stage Tasks of a
 * Stage entered by `create` or `moveToStage` (while Tasks is on), the people a
 * description or a comment newly mentions, the Members told of a message, the
 * Tasks of a deleted Project, and the module's events. The registered stage
 * guards (`projectStageGuardRegistry`) run on `moveToStage`, `close` and
 * `reopen` as on the routes; a refusal is `409 PROJECT_GUARD_REFUSED`.
 *
 * **Inputs and refusals are the admin route's**, as the platform's `HttpError`
 * with its `code`: an input outside the route's schema is `422
 * VALIDATION_FAILED`; the rest are the `PROJECTS_ERROR_CODES` the route
 * answers.
 *
 * **Options** ({@link AggregateCommandOptions}). `expectedVersion` is the token
 * the route checks: {@link ProjectRecord.version} on `update`,
 * `setCustomFieldValues`, `moveToStage`, `close` and `reopen`;
 * {@link ProjectRecord.configurationVersion} on `setOrganizations` and
 * `setMembers`. A stale one is refused `409 PROJECT_CHANGED`, the route's code.
 * Absent, it is the token the method's own read saw, held to the Project's row
 * lock: a change another caller committed in between is refused `409
 * PROJECT_CHANGED` too, rather than overwritten — or, on the two sets, merged
 * with a diff computed from the stale read (issue #1986). `setCustomFieldValues`
 * is the exception: its `merge` runs on the values read under the lock, so
 * absent it checks nothing. `link`, `unlink`, `addComment` and `delete` ignore
 * it. `source` is
 * recorded as each audit entry's `callerSource`, beside the actor; a code outside
 * `aggregateCommandSourceSchema` is refused `422 VALIDATION_FAILED` before
 * anything is read or written. `extensions` reaches the command hooks of the
 * Commands a method runs — on `setOrganizations` the per-Organization
 * `projects.project.organization_add` / `.organization_remove`, which are
 * hookable, and not their parent; a key no present hook module claims on such
 * an action is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is
 * written, so every key is refused on `setMembers`, `link`, `unlink`,
 * `addComment` and `delete`, whose actions are not hookable
 * (`PROJECT_HOOKABLE_ACTIONS`). One call runs no Command, so an unclaimed
 * `extensions` key is not refused on it: a `setOrganizations` that changes
 * nothing — the claim is checked per Command, against a hook registry the
 * owner cannot read. An `update` whose patch is empty runs
 * `projects.project.update` when it carries `extensions`, as the admin PATCH
 * does (`specs/193-admin-form-extensions/` D-300.65).
 *
 * **Answers.** A {@link ProjectRecord} read after the write under the
 * Organization rule alone, so a write that took the Project out of the
 * caller's own visibility still answers it. `setOrganizations` answers `null`
 * when the caller's own change took the Project out of their Organization
 * reach — the change committed, as the route's `{ outOfReach: true }` says.
 *
 * **Not offered**: archiving and restoring (the module has no such
 * operation); the Project's visibility and listed people, its Stages and
 * workflow, Stage Task definitions, templates, roles, loss reasons and
 * attachments (configuration); editing or deleting a note (its author's own
 * act).
 *
 * **Owner off:** fails closed — resolving this port throws
 * `ModuleDisabledError` and the call answers 503 `MODULE_DISABLED`; nothing is
 * written.
 */
export interface ProjectCommandPort {
  /**
   * `POST /projects` — `projects.project.create`. Needs an administrator
   * behind the call. The admin body's `extensions` member is not part of the
   * input, and is refused there: a caller hands them as `options.extensions`.
   */
  create(input: Omit<CreateProjectBody, 'extensions'>, options?: AggregateCommandOptions): Promise<ProjectRecord>;
  /**
   * `PATCH /projects/:id` (title, description, value, start date) —
   * `projects.project.update`. An empty patch with `options.extensions` absent
   * runs no Command and answers the record. Supplying `options.extensions`,
   * even as `{}`, runs the Command: it takes the lock, checks the expected
   * version and runs hooks. A non-empty envelope is an edit and advances
   * `version` even when the core fields are unchanged; `changedFields` is then
   * `[]` (`specs/193-admin-form-extensions/` D-300.65). An empty envelope has
   * no slot values, so unchanged core fields skip the Project's audit state,
   * value-history row and version bump.
   */
  update(id: string, patch: ProjectUpdatePatch, options?: AggregateCommandOptions): Promise<ProjectRecord>;
  /**
   * `projects.project.custom_fields_update`, the Command the admin `PATCH` runs
   * for the values. `merge` runs between the Command's load, under the
   * Project's row lock, and its write; the owner does not validate — call
   * `CustomFieldValuePort.validateAndMerge` inside it. A merge that changes
   * nothing writes and records nothing.
   */
  setCustomFieldValues(id: string, merge: CustomFieldMerge, options?: AggregateCommandOptions): Promise<ProjectRecord>;
  /**
   * `PUT /projects/:id/organizations` — the whole set, in one transaction: one
   * `projects.project.organization_add` or `.organization_remove` per change.
   * `null` when the change took the Project out of the caller's reach.
   */
  setOrganizations(
    id: string,
    input: { readonly organizationIds: readonly string[] },
    options?: AggregateCommandOptions,
  ): Promise<ProjectRecord | null>;
  /** `PUT /projects/:id/members` — the whole set, Members and their Roles: `projects.project.member_set`. */
  setMembers(
    id: string,
    input: { readonly members: readonly ProjectMemberInput[] },
    options?: AggregateCommandOptions,
  ): Promise<ProjectRecord>;
  /** `POST /projects/:id/move` — `projects.project.stage_move`, the workflow, gate and stage guards first. */
  moveToStage(id: string, input: { readonly toStageId: string }, options?: AggregateCommandOptions): Promise<ProjectRecord>;
  /** `POST /projects/:id/close` — `projects.project.close`. */
  close(id: string, input: ProjectCloseInput, options?: AggregateCommandOptions): Promise<ProjectRecord>;
  /** `POST /projects/:id/reopen` — `projects.project.reopen`, into the Stage it was closed in. */
  reopen(id: string, options?: AggregateCommandOptions): Promise<ProjectRecord>;
  /** `POST /projects/:id/links` — `projects.project.link_add`; answers the link's id. */
  link(id: string, input: CreateProjectLinkBody, options?: AggregateCommandOptions): Promise<{ linkId: string }>;
  /** `DELETE /projects/:id/links/:linkId` — `projects.project.link_remove`. */
  unlink(id: string, linkId: string, options?: AggregateCommandOptions): Promise<void>;
  /**
   * `POST /projects/:id/comments` — `projects.project.note_add` or
   * `.message_add`; answers the comment's id. Needs an administrator behind the
   * call, who is its author. A note's `customFieldValues` (issue #2005) are
   * validated as the route validates them — the administrator's rules,
   * `required` included —, refused `422 CUSTOM_FIELD_VALUE_INVALID`, and
   * written with the note; on a message a non-empty bag is `422
   * VALIDATION_FAILED`.
   */
  addComment(id: string, input: CreateProjectCommentBody, options?: AggregateCommandOptions): Promise<{ commentId: string }>;
  /** `DELETE /projects/:id` — `projects.project.delete`, refused while records are linked. */
  delete(id: string, options?: AggregateCommandOptions): Promise<void>;
}

export type ProjectStageGuardKind = 'move' | 'close_completed' | 'close_lost' | 'reopen';

/** What a guard is asked about. `toStageId` is `null` for a close. */
export interface ProjectStageGuardContext {
  projectId: string;
  fromStageId: string | null;
  toStageId: string | null;
  kind: ProjectStageGuardKind;
}

export type ProjectStageGuardDecision = { allow: true } | { allow: false; reason: string };

export interface ProjectStageGuard {
  /** The contributing module — required; an absent owner's guard is skipped. */
  readonly ownerModuleId: string;
  before(ctx: ProjectStageGuardContext): Promise<ProjectStageGuardDecision>;
}

/**
 * Container name: `projectStageGuardRegistry`. Owner: `projects`.
 *
 * The registry a module pushes a {@link ProjectStageGuard} into (R-6, FR-014) —
 * the "before" side of a move; the "after" side is the events above.
 *
 * A **contribution seam**: registered ungated (a plain `ctx.di.register`),
 * pushed into from a contribution-only boot hook, declared by the contributor
 * as a `contributes-to` edge.
 *
 * **Enumeration policy: skipped while the contributing module is absent** — a
 * switched-off module does not veto. A refusal answers 409
 * `PROJECT_GUARD_REFUSED` with the guard's reason.
 *
 * **Owner off:** no Project moves, so no guard runs; registering stays
 * possible, so a contributor's boot hook never depends on `projects` being on.
 */
export interface ProjectStageGuardRegistryPort {
  register(guard: ProjectStageGuard): void;
  /** Contributing modules, in registration order — for diagnostics and composition tests. */
  owners(): readonly string[];
}
