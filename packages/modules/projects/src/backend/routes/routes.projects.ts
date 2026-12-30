import type { FastifyInstance } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CreateProjectRequestBodySchema,
  ERROR_CODES,
  ExtensionsQuerySchema,
  isCustomFieldFilterUnavailableFailure,
  ProjectDictionaryListQuerySchema,
  ProjectListQuerySchema,
  SetProjectMembersBodySchema,
  SetProjectOrganizationsBodySchema,
  refineProjectOrganizationRoles,
  UpdateProjectBodySchema,
  type ProjectDetail,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { RequireAdminFactory, SchemaExtensionReads } from '@endora-commerce/platform/kernel';
import type { ProjectReadService } from '../services/project-read-service.js';
import type { ProjectService } from '../services/project-service.js';

/**
 * The two bodies that name Organizations, with the check that every role is
 * given to one of them (`specs/223-project-value-and-parties/` FR-028): 400
 * `VALIDATION_FAILED` at `roles.<n>.organizationId` otherwise. The create's is
 * the published `CreateProjectRequestBodySchema`, which its custom-field write
 * declares by name (`check:custom-field-writes`).
 */
const SET_ORGANIZATIONS_BODY = SetProjectOrganizationsBodySchema.superRefine(refineProjectOrganizationRoles);

export interface ProjectRoutesDeps {
  projectReadService: ProjectReadService;
  projectService: ProjectService;
  requireAdmin: RequireAdminFactory;
  /**
   * `specs/193-admin-form-extensions/` D-300.1 — the platform's admin-read
   * attachment, for `?extensions=` on the detail: the requested modules'
   * `adminReads` side-table values. Absent, the detail is served as it always
   * was, with an empty `extensions` when one was asked for.
   */
  schemaExtensionReads?: Pick<SchemaExtensionReads, 'attach'>;
  /** The scoped EntityManager the attachment reads on. Required with `schemaExtensionReads`. */
  emFactory?: () => EntityManager;
}

/** The host table side-table loaders serve a Project's admin reads under. */
const PROJECT_HOST_TABLE = 'projects';

/** The module ids `?extensions=` names, in order, or none. */
function requestedExtensions(raw: string | undefined): string[] {
  return raw === undefined ? [] : raw.split(',');
}

/**
 * Projects (`specs/163-projects-and-tasks/contracts/admin-api.md` §2.1) and
 * the two dictionaries their forms offer (§2.5 reads). Reading is
 * `projects:read`; creating, editing and deleting `projects:write`. A Project
 * out of the caller's Organization reach, or invisible to them, answers 404
 * `PROJECT_NOT_FOUND`, the same as a missing one, and is absent from the list
 * and its total.
 */
export async function registerProjectRoutes(app: FastifyInstance, deps: ProjectRoutesDeps): Promise<void> {
  const { requireAdmin, projectReadService: read, projectService: projects } = deps;

  /**
   * D-300.1 — the requested modules' admin-read values on a detail this route
   * already authorised (the scoped read answered it). Without the parameter
   * the detail is returned as it is, byte for byte; with it, it carries
   * `extensions`, holding only the modules that serve the Project in admin
   * reads and are present.
   */
  const withExtensions = async (detail: ProjectDetail, requested: readonly string[]): Promise<ProjectDetail> => {
    if (requested.length === 0) return detail;
    const attributes =
      deps.schemaExtensionReads === undefined || deps.emFactory === undefined
        ? new Map<string, Record<string, Record<string, unknown> | null>>()
        : await deps.schemaExtensionReads.attach(deps.emFactory(), PROJECT_HOST_TABLE, [detail], requested);
    return { ...detail, extensions: (attributes.get(detail.id) ?? {}) as NonNullable<ProjectDetail['extensions']> };
  };

  app.get('/api/v1/admin/projects', { preHandler: requireAdmin('projects:read') }, async (request) =>
    read.list(ProjectListQuerySchema.parse(request.query ?? {}), await request.responseLanguage()).catch((error: unknown) => {
      // A custom field the list does not offer is the caller's mistake: 400,
      // naming it (User Story 9). Everything else is rethrown untouched.
      if (isCustomFieldFilterUnavailableFailure(error)) {
        throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_FILTER_UNAVAILABLE, error.message, {
          key: error.keys[0] ?? '',
          keys: [...error.keys],
        });
      }
      throw error;
    }),
  );

  // The custom fields the list offers as filters (User Story 9; `specs/157-custom-fields-list-filters/`).
  app.get('/api/v1/admin/projects/custom-field-filters', { preHandler: requireAdmin('projects:read') }, async () => ({
    data: await read.customFieldFilterFields(),
  }));

  app.get('/api/v1/admin/projects/roles', { preHandler: requireAdmin('projects:read') }, async (request) => {
    const query = ProjectDictionaryListQuerySchema.parse(request.query ?? {});
    return { data: await read.roles(query.active === 'true', await request.responseLanguage()) };
  });

  app.get('/api/v1/admin/projects/loss-reasons', { preHandler: requireAdmin('projects:read') }, async (request) => {
    const query = ProjectDictionaryListQuerySchema.parse(request.query ?? {});
    return { data: await read.lossReasons(query.active === 'true', await request.responseLanguage()) };
  });

  // `specs/223-project-value-and-parties/` FR-026 — what the Organizations of a Project are offered.
  app.get(
    '/api/v1/admin/projects/organization-roles',
    { preHandler: requireAdmin('projects:read'), config: { request: { query: ProjectDictionaryListQuerySchema } } },
    async (request) => {
      const query = ProjectDictionaryListQuerySchema.parse(request.query ?? {});
      return { data: await read.organizationRoles(query.active === 'true', await request.responseLanguage()) };
    },
  );

  app.post(
    '/api/v1/admin/projects',
    { preHandler: requireAdmin('projects:write'), schema: { body: CreateProjectRequestBodySchema } },
    async (request, reply) => {
      // `specs/193-admin-form-extensions/` FR-013, D-300.66 — `extensions` is
      // the slot fields' values, handed to `projects.project.create`'s hooks
      // unchanged.
      const { extensions, ...body } = CreateProjectRequestBodySchema.parse(request.body);
      const created = await projects.create(body, await request.responseLanguage(), extensions === undefined ? {} : { extensions });
      reply.code(201);
      return { data: created };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/projects/:id',
    { preHandler: requireAdmin('projects:read') },
    async (request) => {
      // Parsed first: a malformed list is refused before anything is read.
      const { extensions } = ExtensionsQuerySchema.parse(request.query ?? {});
      const detail = await read.get(request.params.id, await request.responseLanguage());
      return { data: await withExtensions(detail, requestedExtensions(extensions)) };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/projects/:id',
    { preHandler: requireAdmin('projects:write'), schema: { body: UpdateProjectBodySchema } },
    async (request) => {
      // `specs/193-admin-form-extensions/` D-300.67 — the answer carries the
      // named modules' values, as the detail read does, so a slot save shows
      // what it saved. Parsed first: a malformed list is refused before
      // anything is written. The body's `extensions` reach
      // `projects.project.update` alone (D-300.66).
      const { extensions: requested } = ExtensionsQuerySchema.parse(request.query ?? {});
      const updated = await projects.update(request.params.id, UpdateProjectBodySchema.parse(request.body), await request.responseLanguage());
      return { data: await withExtensions(updated, requestedExtensions(requested)) };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/projects/:id',
    { preHandler: requireAdmin('projects:write') },
    async (request, reply) => {
      await projects.delete(request.params.id);
      return reply.code(204).send();
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/projects/:id/organizations',
    { preHandler: requireAdmin('projects:write'), schema: { body: SET_ORGANIZATIONS_BODY } },
    async (request) => {
      const body = SET_ORGANIZATIONS_BODY.parse(request.body);
      return {
        data: await projects.setOrganizations(
          request.params.id,
          body.organizationIds,
          await request.responseLanguage(),
          body.configurationVersion,
          body.roles,
        ),
      };
    },
  );

  app.put<{ Params: { id: string } }>(
    '/api/v1/admin/projects/:id/members',
    { preHandler: requireAdmin('projects:write'), schema: { body: SetProjectMembersBodySchema } },
    async (request) => {
      const body = SetProjectMembersBodySchema.parse(request.body);
      return { data: await projects.setMembers(request.params.id, body.members, await request.responseLanguage(), body.configurationVersion) };
    },
  );
}
