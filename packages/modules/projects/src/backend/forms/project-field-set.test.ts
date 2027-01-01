/**
 * `specs/193-admin-form-extensions/` WP-E2, T046 and T141 (FR-003, FR-041,
 * FR-081, I-5, D-300.64; `contracts/field-rules.md` §2,
 * `form-field-declaration.md` §4).
 *
 * The project field set agrees with the admin create and update bodies, and
 * every writer `projects` registers with `ctx.fieldSets` is proven by its own
 * Command — the one `ProjectService` hands the bus, captured before it runs:
 * the Command is that action's, supplies hook data, and the writer's
 * projection of that hook data returns every key it claims to write.
 *
 * The set invites no server-enforced kind, so each writer writes nothing it
 * must project (`writes: []`); the two writers exist so that slot hooks ride
 * on them. `custom_fields_update` is not one: no route hands it `extensions`
 * (D-300.66), so a slot hook listing it would never receive a slice. Which other Command writes the Project, and why it is not a writer,
 * is `project-writer-completeness.test.ts`'s (D-300.49).
 */
import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  CreateProjectBodySchema,
  PROJECT_FIELD_SET,
  PROJECT_FORMS,
  PROJECT_HOOKABLE_ACTIONS,
  UpdateProjectBodySchema,
  type FieldSetDeclaration,
} from '@endora-commerce/contracts';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectFieldSetMatchesSchemas, expectFieldSetWriters } from '@endora-commerce/test-kit/forms';
import { composeModuleForTest } from '@endora-commerce/test-kit/module';
import { customFieldWrites, manifest } from '../../manifest.js';
import { ProjectService, type ProjectServiceDeps } from '../services/project-service.js';
import { projectFieldSetRegistration } from './project-field-set.js';

const PROJECT_ID = '00000000-0000-4000-8000-000000193e21';
const ADMIN_ID = '00000000-0000-4000-8000-000000193e22';

/** Thrown by the capturing bus once it holds the Command: nothing runs. */
class Captured extends Error {}

/**
 * A `ProjectService` whose bus keeps the first Command it is handed and stops
 * there, over stubs that let the service reach it.
 */
function capturing(): { readonly service: ProjectService; readonly commands: Command<unknown>[] } {
  const commands: Command<unknown>[] = [];
  const bus = {
    run: async (command: Command<unknown>) => {
      commands.push(command);
      throw new Captured(command.action);
    },
  } as unknown as CommandBus;
  const visible = {
    id: PROJECT_ID,
    number: 'PRJ-000193',
    title: 'Fit-out',
    description: '',
    state: 'open',
    current_stage_id: null,
    lost_stage_id: null,
    visibility: 'inherit',
    custom_field_values: {},
    version: 3,
    configuration_version: 1,
  };
  const em = { execute: async () => [] } as unknown as EntityManager;
  const service = new ProjectService({
    emFactory: () => em,
    commandBus: bus,
    access: { loadVisible: async () => visible, orgInScope: async () => true },
    read: { timeZone: async () => 'Europe/Warsaw' },
    organizations: { findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id })) },
    adminUsers: { findByIds: async () => [] },
    tasks: { present: () => false },
    templates: { forCopy: async () => null },
    stageTasks: {},
    references: { rowsFor: () => [] },
    mentions: { tell: async () => undefined },
    customFields: {
      validateAndMerge: async (_entity: string, current: Record<string, unknown>, patch: Record<string, unknown>) => ({ ...current, ...patch }),
    },
  } as unknown as ProjectServiceDeps);
  return { service, commands };
}

/** The Command `write` hands the bus first. */
async function commandOf(write: (service: ProjectService) => Promise<unknown>): Promise<Command<unknown>> {
  const { service, commands } = capturing();
  await expect(withSystemScopeActingFor(ADMIN_ID, 'projects unit test: field-set writers', () => write(service))).rejects.toBeInstanceOf(
    Captured,
  );
  expect(commands).toHaveLength(1);
  return commands[0]!;
}

describe('PROJECT_FIELD_SET agrees with the admin write bodies (FR-003)', () => {
  it('matches the admin create and the update body schemas', () => {
    expectFieldSetMatchesSchemas(PROJECT_FIELD_SET, { create: CreateProjectBodySchema, update: UpdateProjectBodySchema });
  });
});

describe('the writers projects registers (T046, I-5)', () => {
  it('registers the create and the edit, each on the ref the manifest declares hookable — not the custom-field write', () => {
    expect(projectFieldSetRegistration.set).toBe(PROJECT_FIELD_SET);
    expect(projectFieldSetRegistration.writers.map((writer) => writer.on)).toEqual([
      PROJECT_HOOKABLE_ACTIONS.create,
      PROJECT_HOOKABLE_ACTIONS.update,
    ]);
    const declared = new Set((manifest.hookableActions ?? []).map((declaration) => declaration.action));
    for (const writer of projectFieldSetRegistration.writers) {
      expect(declared.has(writer.on.action), writer.on.action).toBe(true);
      expect(writer.ruleCheckOnly, writer.on.action).toBeUndefined();
    }
  });

  it('writes nothing it must project: the hook data carries names, never values', () => {
    for (const writer of projectFieldSetRegistration.writers) expect(writer.writes, writer.on.action).toEqual([]);
    const [create, update] = projectFieldSetRegistration.writers;
    expect(create!.mode).toBe('create');
    expect(create!.project({ projectId: PROJECT_ID })).toEqual({ before: null, after: {} });
    expect(update!.mode).toBe('update');
    expect(update!.project({ projectId: PROJECT_ID, changedFields: ['title'] })).toEqual({ after: {}, changed: [] });
  });

  it('projects what each writer writes, from the Command ProjectService hands the bus', async () => {
    const create = await commandOf((service) =>
      service.createProject({ title: 'Fit-out', organizationIds: [], stages: [{ name: 'Design', color: '#3b82f6' }] }),
    );
    const update = await commandOf((service) => service.updateProject(PROJECT_ID, { title: 'Renamed', version: 3 }));
    expectFieldSetWriters(projectFieldSetRegistration, {
      'projects.project.create': { command: create, result: PROJECT_ID },
      'projects.project.update': { command: update, result: null },
    });
  });
});

describe('the seal holds the registrations to the declaration (I-5, D-300.64)', () => {
  /**
   * Seal one composition of `projects`' forms alone: the set, the create
   * and edit forms, and these writers, registered through `ctx.fieldSets` as the
   * module's `registerModule` does — composed by the test kit, which mounts
   * the form registry a root mounts (D-300.30).
   */
  function seal(set: FieldSetDeclaration): void {
    const composed = composeModuleForTest({
      module: { id: 'projects', registerModule: (ctx) => ctx.fieldSets([{ ...projectFieldSetRegistration, set }]) },
    });
    try {
      composed.formRegistry.seal({
        fieldSets: [{ moduleId: 'projects', set }],
        adminForms: Object.values(PROJECT_FORMS).map((form) => ({ moduleId: 'projects', form })),
        formOverrides: [],
        inputControls: [],
        hookableActions: (manifest.hookableActions ?? []).map((declaration) => ({ moduleId: 'projects', ...declaration })),
        moduleDependencies: { projects: [] },
        permissionCodes: [],
        origins: { projects: 'core' },
        installedPackageNames: {},
      });
    } finally {
      composed.dispose();
    }
  }

  it('seals the declaration as it is', () => {
    expect(() => seal(PROJECT_FIELD_SET)).not.toThrow();
  });

  it('refuses validation on title: no writer writes it (accepts-unenforceable)', () => {
    const widened = {
      ...PROJECT_FIELD_SET,
      fields: PROJECT_FIELD_SET.fields.map((field) => (field.key === 'title' ? { ...field, accepts: [...field.accepts, 'validation' as const] } : field)),
    } as FieldSetDeclaration;
    expect(() => seal(widened)).toThrow(expect.objectContaining({ code: 'accepts-unenforceable', field: 'title' }));
  });
});

describe('the manifest declares the field set and both forms (FR-080)', () => {
  it('declares the field set, the form the create page renders and the form the Project page renders (T143)', () => {
    expect(manifest.fieldSets).toEqual([PROJECT_FIELD_SET]);
    expect(manifest.adminForms).toEqual([PROJECT_FORMS.create, PROJECT_FORMS.edit]);
  });

  it('keeps the create and update bodies as the custom-field writes the routes take', () => {
    // `check:custom-field-writes` reads each route's body schema by name: the create
    // route validates with the published body refined by the roles check (FR-028).
    const project = customFieldWrites.filter((write) => write.entityType === 'project');
    expect(project.map((write) => [write.kind, write.body])).toEqual([
      ['create', 'CreateProjectRequestBodySchema'],
      ['update', 'UpdateProjectBodySchema'],
    ]);
  });
});
