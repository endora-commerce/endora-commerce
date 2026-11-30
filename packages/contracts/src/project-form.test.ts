import { describe, expect, it } from 'vitest';
import { AdminFormDeclarationSchema, FieldSetDeclarationSchema, SERVER_ENFORCED_OVERRIDES } from './admin-forms.js';
import { PROJECT_FIELD_SET, PROJECT_FORMS } from './project-form.js';
import { CreateProjectBodySchema, ProjectDetailSchema, UpdateProjectBodySchema } from './projects.js';

/**
 * `specs/193-admin-form-extensions/` WP-E2 (T046, T047, T141, T142; FR-001,
 * FR-013, FR-015, FR-080; D-300.64, D-300.66, D-300.67): the project field
 * set, the *New project* form, the `extensions` member the admin create and
 * update bodies gain and the `extensions` the detail answers on
 * `?extensions=`.
 */

const SERVER_KINDS = new Set<string>(SERVER_ENFORCED_OVERRIDES);

describe('PROJECT_FIELD_SET', () => {
  it('is a valid field set owned by projects', () => {
    expect(FieldSetDeclarationSchema.safeParse(PROJECT_FIELD_SET).success).toBe(true);
    expect(PROJECT_FIELD_SET.id).toBe('project');
    expect(PROJECT_FIELD_SET.ownerModuleId).toBe('projects');
  });

  it('invites no server-enforced kind on any field: the hook data carries names, never values (I-5)', () => {
    // `project-hooks.ts`: ids, codes and field names only, in both phases
    // (owner ruling O-1), so no writer can project a value to hold to a rule.
    for (const field of PROJECT_FIELD_SET.fields) {
      expect(field.accepts.filter((kind) => SERVER_KINDS.has(kind)), field.key).toEqual([]);
    }
  });

  it('declares the keys, types and accepts of R-31.1', () => {
    expect(PROJECT_FIELD_SET.fields.map((field) => [field.key, field.type, field.required, [...field.accepts]])).toEqual([
      ['templateId', 'reference', false, ['label', 'help', 'placeholder', 'position']],
      ['title', 'string', true, ['label', 'help', 'placeholder', 'position']],
      // `[]` is an internal Project, so a create need not carry a value (D-300.40).
      ['organizationIds', 'reference[]', false, ['label', 'help', 'position']],
      ['value', 'composite', false, ['label', 'help', 'position']],
      ['startOn', 'date', false, ['label', 'help', 'position']],
      ['description', 'string', false, ['label', 'help', 'position']],
      ['visibility', 'enum', false, ['label', 'help', 'position']],
      // Edited inside the visibility control; on no form.
      ['viewerIds', 'reference[]', false, []],
    ]);
  });

  it('never invites hidden on a field required on create', () => {
    for (const field of PROJECT_FIELD_SET.fields) {
      if (field.required) expect(field.accepts, field.key).not.toContain('hidden');
    }
  });

  it('leaves out what is not a field: the Stages, the Members and the custom-field values', () => {
    const keys = PROJECT_FIELD_SET.fields.map((field) => field.key as string);
    for (const key of ['stages', 'members', 'customFieldValues']) expect(keys).not.toContain(key);
  });
});

describe('PROJECT_FORMS', () => {
  const keys = new Set<string>(PROJECT_FIELD_SET.fields.map((field) => field.key));

  it('declares the create form project.create over the project field set', () => {
    const form = PROJECT_FORMS.create;
    expect(AdminFormDeclarationSchema.safeParse(form).success).toBe(true);
    expect(form).toMatchObject({ id: 'project.create', fieldSet: 'project', mode: 'create' });
    for (const section of form.sections) for (const key of section.keys) expect(keys.has(key), key).toBe(true);
  });

  it('shows every field required on create on the create form', () => {
    const shown = new Set<string>(PROJECT_FORMS.create.sections.flatMap((section) => [...section.keys]));
    for (const field of PROJECT_FIELD_SET.fields) {
      if (field.required) expect(shown.has(field.key), field.key).toBe(true);
    }
  });

  it('lays the create form out as the page does: details, then visibility (D-300.64)', () => {
    expect(PROJECT_FORMS.create.sections).toEqual([
      { key: 'details', keys: ['templateId', 'title', 'organizationIds', 'value', 'startOn', 'description'] },
      { key: 'visibility', keys: ['visibility'] },
    ]);
  });

  it('shows viewerIds on no form', () => {
    for (const form of Object.values(PROJECT_FORMS)) {
      expect(form.sections.flatMap((section) => [...section.keys]), form.id).not.toContain('viewerIds');
    }
  });

  it('declares the edit form project.edit over the project field set (T143, D-300.67)', () => {
    const form = PROJECT_FORMS.edit;
    expect(AdminFormDeclarationSchema.safeParse(form).success).toBe(true);
    expect(form).toMatchObject({ id: 'project.edit', fieldSet: 'project', mode: 'edit' });
    for (const section of form.sections) for (const key of section.keys) expect(keys.has(key), key).toBe(true);
  });

  it('lays the edit form out as the Overview tab does: one section, overview, with its three facts (D-300.64)', () => {
    expect(PROJECT_FORMS.edit.sections).toEqual([{ key: 'overview', keys: ['description', 'startOn', 'visibility'] }]);
  });

  it('declares the two forms the module renders, and no other', () => {
    expect(Object.keys(PROJECT_FORMS)).toEqual(['create', 'edit']);
  });
});

describe('the project create and update bodies carry extensions (FR-013, D-300.66)', () => {
  const create = { title: 'Showroom fit-out', organizationIds: [], stages: [{ name: 'Design', color: '#3b82f6' }] };
  const extensions = { acme_erp: { erpCode: 'E-1' } };

  it('keeps extensions on the create and the update body', () => {
    expect(CreateProjectBodySchema.parse({ ...create, extensions }).extensions).toEqual(extensions);
    expect(UpdateProjectBodySchema.parse({ version: 3, extensions }).extensions).toEqual(extensions);
  });

  it('is optional, so a body without it parses as before', () => {
    expect(CreateProjectBodySchema.parse(create)).not.toHaveProperty('extensions');
    expect(UpdateProjectBodySchema.parse({ title: 'Renamed', version: 3 })).not.toHaveProperty('extensions');
  });

  it('refuses an invalid extensions object, and both bodies stay strict', () => {
    expect(CreateProjectBodySchema.safeParse({ ...create, extensions: { 'Bad-Key': {} } }).success).toBe(false);
    expect(UpdateProjectBodySchema.safeParse({ version: 3, extensions: [] }).success).toBe(false);
    expect(CreateProjectBodySchema.safeParse({ ...create, unknown: true }).success).toBe(false);
    expect(UpdateProjectBodySchema.safeParse({ version: 3, unknown: true }).success).toBe(false);
  });

  it('still needs the version on the update, extensions or not', () => {
    expect(UpdateProjectBodySchema.safeParse({ extensions }).success).toBe(false);
  });
});

describe('the project detail answers extensions on ?extensions= (FR-015, D-300.1)', () => {
  it('declares an optional extensions member keyed by module, each value an object or null', () => {
    const shape = ProjectDetailSchema.shape;
    expect(shape).toHaveProperty('extensions');
    expect(shape.extensions.safeParse(undefined).success).toBe(true);
    expect(shape.extensions.safeParse({ acme_erp: { erpCode: 'E-1' }, acme_crm: null }).success).toBe(true);
    expect(shape.extensions.safeParse({ acme_erp: 'E-1' }).success).toBe(false);
  });
});
