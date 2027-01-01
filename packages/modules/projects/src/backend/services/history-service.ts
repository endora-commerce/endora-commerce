import type { AdminUserReadPort, RecordHistoryPage, RecordHistoryQuery } from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  readRecordHistory,
  withoutCustomFields,
  type AuditPort,
  type RecordValueChange,
} from '@endora-commerce/platform/kernel';
import { reaches, type OrgReach } from '../domain/visibility-rule.js';
import { ambientReach, uuidArray, type ProjectAccess } from './project-access.js';
import type { ProjectReferenceService } from './reference-service.js';

/** The object type every Command about a Project, or anything hanging on it, is recorded under. */
export const PROJECT_AUDIT_OBJECT_TYPE = 'project';

/** The audited keys that hold a text which may carry reference tokens. */
const TEXT_FIELDS = ['description'] as const;

/** The texts of one audited state. */
export function auditedTexts(state: unknown): string[] {
  if (state === null || typeof state !== 'object' || Array.isArray(state)) return [];
  return TEXT_FIELDS.map((field) => (state as Record<string, unknown>)[field]).filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
}

/**
 * An audited state without any Organization out of the reader's reach (T144
 * F4). A Project the reader sees today has every Organization in their reach,
 * but its history remembers the ones it had: `organizationIds` keeps those in
 * reach, an `organizationId` out of reach is blanked — and with it the
 * `recordId` of a link that named it, which is that Organization's record,
 * and the role it held there with the role's stored names (`roleId`,
 * `organizationRole`; `specs/223-project-value-and-parties/` FR-034). A
 * create's `organizationRoles` keeps the Organizations in reach only. Run it
 * after the stored values are joined, so the names are dropped with the id.
 */
export function withinReach(state: unknown, reach: OrgReach): unknown {
  if (reach.all || state === null || typeof state !== 'object' || Array.isArray(state)) return state;
  const record = state as Record<string, unknown>;
  const out: Record<string, unknown> = { ...record };
  if (Array.isArray(record.organizationIds)) {
    out.organizationIds = record.organizationIds.filter(
      (id) => typeof id === 'string' && reaches(reach, id),
    );
  }
  if (typeof record.organizationId === 'string' && !reaches(reach, record.organizationId)) {
    out.organizationId = null;
    if (Object.hasOwn(record, 'recordId')) out.recordId = null;
    if (Object.hasOwn(record, 'roleId')) out.roleId = null;
    if (Object.hasOwn(record, 'organizationRole')) out.organizationRole = null;
  }
  const roles = asRecord(record.organizationRoles);
  if (roles) {
    out.organizationRoles = Object.fromEntries(Object.entries(roles).filter(([organizationId]) => reaches(reach, organizationId)));
  }
  return out;
}

function asRecord(state: unknown): Record<string, unknown> | null {
  return state === null || typeof state !== 'object' || Array.isArray(state) ? null : (state as Record<string, unknown>);
}

/**
 * A Stage's task definitions with the titles the Project's store kept for them
 * put back, by position (#1226): the audit trail names each definition by its
 * position and the store keeps the titles as `taskTitles`, so the history
 * serves `tasks` in the shape entries written before carried them. A state
 * without both is served as it is.
 */
export function withTaskTitles(state: unknown): unknown {
  const record = asRecord(state);
  if (!record || !Array.isArray(record.taskTitles) || !Array.isArray(record.tasks)) return state;
  const titles = record.taskTitles as unknown[];
  const { taskTitles: _taskTitles, ...rest } = record;
  return {
    ...rest,
    tasks: record.tasks.map((item, index) => {
      const task = asRecord(item);
      if (!task) return item;
      const position = typeof task.position === 'number' ? task.position : index + 1;
      const title = titles[position - 1];
      return typeof title === 'string' ? { title, ...task } : task;
    }),
  };
}

export interface ProjectHistoryServiceDeps {
  emFactory: () => EntityManager;
  access: Pick<ProjectAccess, 'loadVisible'>;
  /** The kernel's audit port — a platform service. */
  auditLog: Pick<AuditPort, 'query'>;
  /** `admin_users`' read port — lazy, resolved per call. */
  adminUsers: AdminUserReadPort;
  references: Pick<ProjectReferenceService, 'resolveMany'>;
  /** Whether the reader holds `custom_fields:read`. */
  mayReadCustomFields: () => Promise<boolean>;
}

/**
 * `GET /projects/:id/history` (FR-028; `contracts/admin-api.md` §2.4) — **the
 * audit log is the history**: every write about a Project is a Command recorded
 * against `project` and its id, in the transaction of the write.
 *
 * The Project is loaded through `ProjectAccess` first — invisible, out of reach
 * and missing are the same 404 — and only then are the entries of that id read.
 * Served to `projects:read`, not `audit_log:read`. Newest first, cursor-paged,
 * reaching back as far as every record history (`readRecordHistory`); the last page says when
 * it was cut. What the tokens of an audited text name is resolved for the
 * reader (no Project Command audits a text today — notes and messages are
 * recorded by length — so this is the standard, ready). The audit log names
 * the value and the custom fields a write changed, never their values (T144
 * F4); the values are the Project's own store's, read by this Project's id and
 * served in place of the names (T145, issue #470). Custom fields — their
 * values or their names — are served only to a reader holding
 * `custom_fields:read`, and no Organization out of the reader's reach is served
 * at all (T144 F4).
 */
export class ProjectHistoryService {
  constructor(private readonly deps: ProjectHistoryServiceDeps) {}

  async list(projectId: string, query: RecordHistoryQuery): Promise<RecordHistoryPage> {
    const project = await this.deps.access.loadVisible(projectId);
    return readRecordHistory(this.deps, {
      objectType: PROJECT_AUDIT_OBJECT_TYPE,
      objectId: project.id,
      query,
      valueChanges: (ids) => this.#valueChanges(project.id, ids),
      serve: async (entries) => {
        const references = await this.deps.references.resolveMany(
          entries.map((entry) => [...auditedTexts(entry.before), ...auditedTexts(entry.after)].join('\n')),
        );
        const mayReadCustomFields = await this.deps.mayReadCustomFields();
        const reach = await ambientReach();
        const visible = (state: unknown): unknown => {
          const titled = withTaskTitles(state);
          return withinReach(mayReadCustomFields ? titled : withoutCustomFields(titled), reach);
        };
        return entries.map((entry, index) => ({
          before: visible(entry.before),
          after: visible(entry.after),
          references: references[index] ?? [],
        }));
      },
    });
  }

  /**
   * The stored values of the page's entries, by row id — keyed by the Project
   * `loadVisible` handed out, so a pointer to another Project's row reads nothing.
   * A row holds a value for every name its entry carries, `value` as an amount
   * and a currency.
   */
  async #valueChanges(projectId: string, ids: readonly string[]): Promise<Map<string, RecordValueChange>> {
    const rows = (await this.deps.emFactory().execute(
      `select v."id", v."before", v."after" from "project_value_changes" v
        where v."project_id" = ? and v."id" = any(?::uuid[])`,
      [projectId, uuidArray(ids)],
    )) as Array<{ id: string } & Pick<RecordValueChange, 'before' | 'after'>>;
    return new Map(rows.map((row) => [row.id, { before: row.before, after: row.after, holdsEveryName: true }]));
  }
}
