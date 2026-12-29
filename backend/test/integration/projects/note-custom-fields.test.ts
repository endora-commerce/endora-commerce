import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  ProjectCommentListResponseSchema,
  ProjectCommentResponseSchema,
  type CustomFieldValuePort,
  type ProjectCommandPort,
  type ProjectReadPort,
} from '@endora-commerce/contracts';
import { resolveTenantContext } from '@endora-commerce/platform/composition';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { runWithTenantContext } from '../../../src/tenancy/tenant-context.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { seedCrmOrganization, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { PROJECTS_ADMIN, callProjects, createProject, deleteProjects } from './helpers.js';

/**
 * Issue #2005 — a note on a Project is a custom-field host, `project_note`
 * (`specs/conventions/custom-field-writes.md`).
 *
 * The values are written with the note, validated with the administrator's
 * rules, by the note's own Command (`projects.project.note_add` /
 * `.note_update`), whose audit state names the changed keys and never a value.
 * A message is not a host: a non-empty bag on one is refused. The admin list
 * and `projectReadPort.listNotes` answer the values; while `projects` is off
 * the type is not offered at all.
 */
describe('projects — custom fields on notes (issue #2005)', () => {
  let h: BackendServerHandle;
  const DEFINITIONS = '/api/v1/admin/custom-fields/definitions';
  const suffix = randomUUID().slice(0, 6);
  const TYPE = `pnote_type_${suffix}`;
  const REMARK = `pnote_remark_${suffix}`;
  const definitions: string[] = [];
  const created: string[] = [];

  async function define(payload: Record<string, unknown>): Promise<void> {
    const response = await h.app.inject({
      method: 'POST',
      url: DEFINITIONS,
      cookies: PROJECTS_ADMIN,
      payload: { entityType: 'project_note', label: {}, required: false, sortOrder: 0, config: {}, options: [], ...payload },
    });
    expect(response.statusCode, response.body).toBe(201);
    definitions.push((response.json() as { data: { id: string } }).data.id);
  }

  const write = (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    payload?: Record<string, unknown>,
    cookies: Record<string, string> = PROJECTS_ADMIN,
  ) => callProjects(h, method, path, { cookies, ...(payload ? { payload } : {}) });

  async function newProject(over: Record<string, unknown> = {}): Promise<string> {
    const project = await createProject(h, { title: `Note fields ${suffix}`, ...over });
    created.push(project.id);
    return project.id;
  }

  const audit = (projectId: string, action: string) =>
    h.auditLogService.query({ action, objectType: 'project', objectId: projectId });

  beforeAll(async () => {
    h = await setupBackendServer();
    await define({
      key: TYPE,
      labelDefault: 'Type',
      valueType: 'select',
      options: ['call', 'meeting'].map((value, index) => ({
        value,
        label: {},
        labelDefault: value,
        isDefault: false,
        sortOrder: index,
      })),
    });
    await define({ key: REMARK, labelDefault: 'Remark', valueType: 'text' });
  });

  afterAll(async () => {
    await deleteProjects(h, created);
    for (const id of definitions) await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS}/${id}`, cookies: PROJECTS_ADMIN });
    await teardownBackendServer(h);
  });

  it('offers project_note as an entity type while projects is on, labelled from custom_fields’ bundle', async () => {
    const types = async () =>
      (
        (await h.app.inject({ method: 'GET', url: '/api/v1/admin/custom-fields/entity-types', cookies: PROJECTS_ADMIN })).json() as {
          data: Array<{ entityType: string; labelKey: string }>;
        }
      ).data;
    expect((await types()).find((row) => row.entityType === 'project_note')).toMatchObject({
      labelKey: 'customFields.entity.projectNote',
    });
    await withModuleOff('projects', 'deactivated', async () => {
      expect((await types()).map((row) => row.entityType)).not.toContain('project_note');
    });
  });

  it('stores a note’s values with the note, answers them, and records only the keys', async () => {
    const projectId = await newProject();
    const response = await callProjects(h, 'POST', `/${projectId}/comments`, {
      payload: { kind: 'note', body: 'Visited the site.', customFieldValues: { [TYPE]: 'call', [REMARK]: 'S2005-CF-PNOTE' } },
    });
    expect(response.statusCode, response.body).toBe(201);
    const note = ProjectCommentResponseSchema.parse(response.json()).data;
    expect(note.customFieldValues).toEqual({ [TYPE]: 'call', [REMARK]: 'S2005-CF-PNOTE' });

    const listed = ProjectCommentListResponseSchema.parse(
      (await callProjects(h, 'GET', `/${projectId}/comments?kind=note`)).json(),
    ).data;
    expect(listed.find((row) => row.id === note.id)?.customFieldValues).toEqual({
      [TYPE]: 'call',
      [REMARK]: 'S2005-CF-PNOTE',
    });

    const added = await audit(projectId, 'projects.project.note_add');
    expect(added).toHaveLength(1);
    expect(added[0]?.stateAfter).toMatchObject({ commentId: note.id, changedCustomFields: [REMARK, TYPE].sort() });
    expectNoAuditValues(added, ['S2005-CF-PNOTE']);

    const edited = await callProjects(h, 'PATCH', `/${projectId}/comments/${note.id}`, {
      payload: { body: 'Visited the site.', customFieldValues: { [TYPE]: 'meeting' } },
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(ProjectCommentResponseSchema.parse(edited.json()).data.customFieldValues).toEqual({
      [TYPE]: 'meeting',
      [REMARK]: 'S2005-CF-PNOTE',
    });
    const updated = await audit(projectId, 'projects.project.note_update');
    expect(updated).toHaveLength(1);
    expect(updated[0]?.stateAfter).toMatchObject({ commentId: note.id, changedCustomFields: [TYPE] });
    expectNoAuditValues(updated, ['S2005-CF-PNOTE']);
  });

  it('refuses a value that breaks its definition, and values on a message, writing nothing', async () => {
    const projectId = await newProject();
    const invalid = await callProjects(h, 'POST', `/${projectId}/comments`, {
      payload: { kind: 'note', body: 'Never stored.', customFieldValues: { [TYPE]: 'carrier-pigeon' } },
    });
    expect(invalid.statusCode, invalid.body).toBe(422);
    expect(invalid.json().error.code).toBe(ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID);
    expect(invalid.json().error.details).toEqual([expect.objectContaining({ path: TYPE })]);

    const message = await callProjects(h, 'POST', `/${projectId}/comments`, {
      payload: { kind: 'message', body: 'A message has no fields.', customFieldValues: { [TYPE]: 'call' } },
    });
    expect(message.statusCode, message.body).toBe(422);
    expect(message.json().error.code).toBe(ERROR_CODES.VALIDATION_FAILED);

    expect(await audit(projectId, 'projects.project.note_add')).toHaveLength(0);
    expect(await audit(projectId, 'projects.project.message_add')).toHaveLength(0);
  });

  it('takes the values through projectCommandPort.addComment and answers them on listNotes', async () => {
    const since = new Date(Date.now() - 1000);
    const projectId = await newProject();
    const port = h.container.resolve<ProjectCommandPort>('projectCommandPort');
    const { commentId } = await withSystemScopeActingFor(TEST_ADMIN_ID, 'test: note with fields', () =>
      port.addComment(projectId, { kind: 'note', body: 'From a connector.', customFieldValues: { [TYPE]: 'meeting' } }),
    );
    await expect(
      withSystemScopeActingFor(TEST_ADMIN_ID, 'test: bad note value', () =>
        port.addComment(projectId, { kind: 'note', body: 'Bad.', customFieldValues: { [TYPE]: 'fax' } }),
      ),
    ).rejects.toMatchObject({ statusCode: 422, code: ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID });

    const read = h.container.resolve<ProjectReadPort>('projectReadPort');
    const page = await runWithTenantContext(
      resolveTenantContext({ kind: 'admin', adminUserId: TEST_ADMIN_ID }, { allowAll: true, allowedOrganizationIds: [] }),
      () => read.listNotes({ authorAdminUserId: TEST_ADMIN_ID, createdFrom: since, limit: 100 }),
    );
    expect(page.items.find((item) => item.id === commentId)?.customFieldValues).toEqual({ [TYPE]: 'meeting' });
  });

  describe('who may write a note’s values, and what is enforced (issue #2019)', () => {
    let organizationId: string;
    let colleague: { cookies: { b2b_session: string }; undo: () => void };
    let outsider: { cookies: { b2b_session: string }; undo: () => void };

    beforeAll(async () => {
      organizationId = await seedCrmOrganization(h.em(), `Note fields ${suffix}`);
      const elsewhere = await seedCrmOrganization(h.em(), `Note fields, other ${suffix}`);
      const permissions = ['projects:read', 'projects:write'];
      colleague = await seedCrmSalesRep(h.em(), [organizationId], permissions);
      outsider = await seedCrmSalesRep(h.em(), [elsewhere], permissions);
    });

    afterAll(() => {
      colleague.undo();
      outsider.undo();
    });

    /** A note by the platform administrator on a record of `organizationId`. */
    async function aNote(): Promise<{ projectId: string; noteId: string }> {
      const projectId = await newProject({ organizationIds: [organizationId], visibility: 'everyone' });
      const response = await write('POST', `/${projectId}/comments`, {
        kind: 'note',
        body: 'S2019 the text.',
        customFieldValues: { [TYPE]: 'call', [REMARK]: 'S2019-VALUE' },
      });
      expect(response.statusCode, response.body).toBe(201);
      return { projectId, noteId: (response.json() as { data: { id: string } }).data.id };
    }

    const stored = async (noteId: string) =>
      (await h
        .em()
        .getConnection()
        .execute(`select "body", "custom_field_values" as "values", "edited_at" as "editedAt" from "project_comments" where "id" = ?`, [
          noteId,
        ])) as Array<{ body: string; values: Record<string, unknown>; editedAt: unknown }>;
    const UNTOUCHED = [{ body: 'S2019 the text.', values: { [TYPE]: 'call', [REMARK]: 'S2019-VALUE' }, editedAt: null }];

    it('refuses a new note that leaves a required field out, and writes nothing', async () => {
      const projectId = await newProject({ organizationIds: [organizationId], visibility: 'everyone' });
      const required = `note_required_${suffix}`;
      await define({ key: required, labelDefault: 'Outcome', valueType: 'text', required: true });
      try {
        for (const customFieldValues of [undefined, {}, { [TYPE]: 'call' }]) {
          const refused = await write('POST', `/${projectId}/comments`, {
            kind: 'note',
            body: 'Never stored.',
            ...(customFieldValues ? { customFieldValues } : {}),
          });
          expect(refused.statusCode, refused.body).toBe(422);
          expect(refused.json().error.code).toBe(ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID);
          expect(refused.json().error.details).toEqual([expect.objectContaining({ path: required })]);
        }
        expect((await write('GET', `/${projectId}/comments?kind=note`)).json().data).toEqual([]);
        expect(await audit(projectId, 'projects.project.note_add')).toHaveLength(0);

        // Control: the same note with the field is taken, and a message needs none.
        const taken = await write('POST', `/${projectId}/comments`, {
          kind: 'note',
          body: 'Stored.',
          customFieldValues: { [required]: 'agreed' },
        });
        expect(taken.statusCode, taken.body).toBe(201);
        const message = await write('POST', `/${projectId}/comments`, { kind: 'message', body: 'No fields here.' });
        expect(message.statusCode, message.body).toBe(201);
      } finally {
        await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS}/${definitions.pop()!}`, cookies: PROJECTS_ADMIN });
      }
    });

    it('refuses an edit by anybody but the author, and writes neither text nor value', async () => {
      const { projectId, noteId } = await aNote();
      // The colleague reads the note — they are refused for not being its author.
      const read = await write('GET', `/${projectId}/comments?kind=note`, undefined, colleague.cookies);
      expect(read.statusCode, read.body).toBe(200);
      expect(read.body).toContain('S2019-VALUE');

      const refused = await write(
        'PATCH',
        `/${projectId}/comments/${noteId}`,
        { body: 'Changed by a colleague.', customFieldValues: { [TYPE]: 'meeting' } },
        colleague.cookies,
      );
      expect(refused.statusCode, refused.body).toBe(403);
      expect(refused.json().error.code).toBe(ERROR_CODES.PROJECT_NOTE_NOT_AUTHOR);
      expect(await stored(noteId)).toEqual(UNTOUCHED);
      expect(await audit(projectId, 'projects.project.note_update')).toHaveLength(0);
    });

    it('keeps a note’s values from an administrator who cannot reach its organization', async () => {
      const { projectId, noteId } = await aNote();
      const read = await write('GET', `/${projectId}/comments?kind=note`, undefined, outsider.cookies);
      expect(read.statusCode, read.body).toBe(404);
      expect(read.body).not.toContain('S2019');
      const refused = await write(
        'PATCH',
        `/${projectId}/comments/${noteId}`,
        { body: 'Changed from outside.', customFieldValues: { [TYPE]: 'meeting' } },
        outsider.cookies,
      );
      expect(refused.statusCode, refused.body).toBe(404);
      expect(refused.body).not.toContain('S2019');
      expect(await stored(noteId)).toEqual(UNTOUCHED);
      expect(await audit(projectId, 'projects.project.note_update')).toHaveLength(0);
    });

    /**
     * Another edit of the note between the validation of this one's values and its Command, `times`
     * times — made by the validation itself, so nothing here depends on timing.
     */
    async function edited(times: number, noteId: string, edit: () => ReturnType<typeof write>) {
      const values = h.container.resolve<CustomFieldValuePort>('customFieldValueService');
      const original = values.validateAndMerge;
      let calls = 0;
      values.validateAndMerge = async (...args) => {
        const merged = await original.apply(values, args);
        calls += 1;
        if (calls <= times) {
          await h
            .em()
            .getConnection()
            .execute(`update "project_comments" set "custom_field_values" = "custom_field_values" || ?::jsonb where "id" = ?`, [
              JSON.stringify({ [REMARK]: `S2019-CONCURRENT-${String(calls)}` }),
              noteId,
            ]);
        }
        return merged;
      };
      try {
        return { response: await edit(), calls };
      } finally {
        values.validateAndMerge = original;
      }
    }

    it('merges again over the values a concurrent edit left, and gives up with 409 when they keep changing', async () => {
      const { projectId, noteId } = await aNote();
      const patch = () =>
        write('PATCH', `/${projectId}/comments/${noteId}`, { body: 'S2019 edited.', customFieldValues: { [TYPE]: 'meeting' } });

      const refused = await edited(Infinity, noteId, patch);
      expect(refused.response.statusCode, refused.response.body).toBe(409);
      expect(refused.response.json().error.code).toBe(ERROR_CODES.VERSION_CONFLICT);
      expect(refused.calls).toBe(3);
      // The other edit's value stands; nothing of the refused one is there.
      expect(await stored(noteId)).toEqual([
        { body: 'S2019 the text.', values: { [TYPE]: 'call', [REMARK]: 'S2019-CONCURRENT-3' }, editedAt: null },
      ]);
      expect(await audit(projectId, 'projects.project.note_update')).toHaveLength(0);

      const taken = await edited(1, noteId, patch);
      expect(taken.response.statusCode, taken.response.body).toBe(200);
      expect(taken.calls).toBe(2);
      expect(await stored(noteId)).toEqual([
        expect.objectContaining({ body: 'S2019 edited.', values: { [TYPE]: 'meeting', [REMARK]: 'S2019-CONCURRENT-1' } }),
      ]);
      const [entry, ...rest] = await audit(projectId, 'projects.project.note_update');
      expect(rest).toEqual([]);
      expect(entry?.stateAfter).toMatchObject({ commentId: noteId, changedCustomFields: [TYPE] });
    });
  });
});
