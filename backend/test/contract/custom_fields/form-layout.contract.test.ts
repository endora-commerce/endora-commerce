import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  FormLayoutDetailSchema,
  FormLayoutListResponseSchema,
  FormLayoutUndoResponseSchema,
  FormLayoutWriteResponseSchema,
  PRESENTATION_OVERRIDES,
  defineAdminForm,
  defineFieldSet,
  type FieldOverride,
  type FormLayoutOverrideSource,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { buildServer, FormRegistry } from '@endora-commerce/platform/composition';
import { markAdminGuard, type RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { AuditLogEntry, enterSystemScope } from '@endora-commerce/platform/kernel';
import { FormLayoutOperation, FormLayoutOverride } from '../../helpers/package-entities.js';
// The package's `dist`, which is the module instance the composed platform
// holds: the service and the cache read and write the entity class the ORM
// registered from the package's `entities` array, not a second copy of it.
import { toRow } from '../../../../packages/modules/custom_fields/dist/backend/commands/form-layout-commands.js';
import { registerFormLayoutAdminRoutes } from '../../../../packages/modules/custom_fields/dist/backend/routes.admin.form-layout.js';
import { FormLayoutOverrideCache } from '../../../../packages/modules/custom_fields/dist/backend/services/form-layout-cache.js';
import { FormLayoutService } from '../../../../packages/modules/custom_fields/dist/backend/services/form-layout.service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 T058 (FR-090 – FR-095, FR-098;
 * `contracts/operator-form-layout.md` §1 – §3) [real DB].
 *
 * Two halves. The composed platform: the five routes are mounted behind their
 * gates (`custom_fields:read` for the reads, `custom_fields:forms` for the
 * writes and the undo), refuse an undeclared form, and `custom_fields` provides
 * `formLayoutOverrideSource` to the root's form registry. Then the layout
 * Commands and routes over the real table, the real Command Bus and the real
 * audit log, judged against a fixture form registry, for the precedence
 * statuses (`code-hidden`, `code-read-only`, `position-fallback`,
 * `owner-absent`), the version conflict, the named unique key under a
 * concurrent first write, the audit state with its values (D-300.42), and the
 * undo through the operation row (D-300.43).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
// Carries `orders:read` only: no `custom_fields:*` code.
const RESTRICTED = { b2b_session: 'stub-restricted-admin-session' };
const FORM = 'l1_widget.edit';

describe('custom_fields — operator form layout [contract]', () => {
  let h: BackendServerHandle;
  // Audit entries outlive a run; only this run's are this run's.
  const startedAt = new Date();

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    await h.em().nativeDelete(FormLayoutOverride, { formId: { $like: 'l1_widget.%' } });
  });

  describe('the composed platform', () => {
    it('gates the reads on custom_fields:read and the four writes, undo included, on custom_fields:forms', async () => {
      const calls = [
        { method: 'GET' as const, url: '/api/v1/admin/custom-fields/forms' },
        { method: 'GET' as const, url: `/api/v1/admin/custom-fields/forms/${FORM}` },
        { method: 'PUT' as const, url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'note', version: 0, hidden: true }] } },
        { method: 'POST' as const, url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, payload: {} },
        { method: 'POST' as const, url: '/api/v1/admin/custom-fields/forms/operations/00000000-0000-4000-8000-000000000000/undo' },
      ];
      for (const call of calls) {
        const refused = await h.app.inject({ ...call, cookies: RESTRICTED });
        expect(refused.statusCode, `${call.method} ${call.url}`).toBe(403);
      }
    });

    it('lists the composed forms in the list shape', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/custom-fields/forms', cookies: ADMIN });
      expect(res.statusCode).toBe(200);
      expect(FormLayoutListResponseSchema.safeParse(res.json()).success).toBe(true);
    });

    it('answers 404 for the detail of a form nobody declares, and 422 unknown-form for a write to it', async () => {
      const detail = await h.app.inject({ method: 'GET', url: `/api/v1/admin/custom-fields/forms/${FORM}`, cookies: ADMIN });
      expect(detail.statusCode).toBe(404);
      const put = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/custom-fields/forms/${FORM}`,
        cookies: ADMIN,
        payload: { fields: [{ key: 'note', version: 0, hidden: true }] },
      });
      expect(put.statusCode).toBe(422);
      expect(put.json().error).toMatchObject({ code: ERROR_CODES.FORM_LAYOUT_OVERRIDE_INVALID, details: [{ path: 'formId', code: 'unknown-form' }] });
      const reset = await h.app.inject({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, cookies: ADMIN, payload: {} });
      expect(reset.statusCode).toBe(422);
      expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM })).toBe(0);
    });

    it('refuses a malformed body with 400 before any Command runs', async () => {
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/custom-fields/forms/${FORM}`,
        cookies: ADMIN,
        payload: { fields: [{ key: 'note', version: 0, labels: { en: 'Note', German: 'Notiz' } }] },
      });
      expect(res.statusCode).toBe(400);
    });

    it('refuses a malformed reset body with 400', async () => {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, cookies: ADMIN, payload: { keys: [] } });
      expect(res.statusCode).toBe(400);
      const extra = await h.app.inject({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, cookies: ADMIN, payload: { keys: ['note'], revert: [] } });
      expect(extra.statusCode).toBe(400);
    });

    it('answers 404 for the undo of an operation nobody wrote', async () => {
      const res = await h.app.inject({ method: 'POST', url: '/api/v1/admin/custom-fields/forms/operations/00000000-0000-4000-8000-000000000000/undo', cookies: ADMIN });
      expect(res.statusCode).toBe(404);
    });

    it('lets a removed form’s rows be reset while any remain', async () => {
      const em = h.em().fork();
      em.create(FormLayoutOverride, { formId: FORM, fieldKey: 'note', hidden: true, version: 1 });
      await em.flush();
      const reset = await h.app.inject({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, cookies: ADMIN, payload: {} });
      expect(reset.statusCode).toBe(200);
      expect(reset.json()).toEqual({ formId: FORM, operationId: expect.any(String), rows: [] });
      expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM })).toBe(0);
    });

    it('provides formLayoutOverrideSource to the root, reading the table', async () => {
      const source = h.container.resolve<FormLayoutOverrideSource>('formLayoutOverrideSource');
      const em = h.em().fork();
      em.create(FormLayoutOverride, { formId: FORM, fieldKey: 'note', labels: { en: 'Note', pl: 'Notatka' }, version: 1 });
      await em.flush();
      (source as FormLayoutOverrideCache).invalidateLocal();
      expect((await source.listAll()).filter((row) => row.formId === FORM).map((row) => row.fieldKey)).toEqual(['note']);
    });
  });

  describe('the layout Commands and routes over the table (fixture forms)', () => {
    const SET = defineFieldSet({
      id: 'l1_widget',
      ownerModuleId: 'l1_widgets',
      fields: [
        { key: 'name', type: 'string', required: true, accepts: ['label', 'position', 'readOnly'] },
        { key: 'code', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES], deprecatedAliases: [{ key: 'sku', since: '0.113.0' }] },
        { key: 'kind', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES] },
        { key: 'note', type: 'string', required: false, accepts: ['label', 'position', 'hidden'] },
      ],
    });
    const EDIT = defineAdminForm({ id: FORM, fieldSet: 'l1_widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note'] }] });
    const present = new Set(['l1_widgets', 'l1_acme', 'l1_erp', 'custom_fields']);
    let service: FormLayoutService;
    let registry: FormRegistry;
    let cache: FormLayoutOverrideCache;
    let fixtureApp: FastifyInstance;
    const gates: string[] = [];

    const asSystem = <T>(fn: () => Promise<T>) => enterSystemScope('193 L1 contract', fn, { container: h.container });
    const LABEL = { en: 'S193-L1-LABEL', pl: 'S193-L1-ETYKIETA' };
    const OTHER = { en: 'S193-L1-OTHER', pl: 'S193-L1-INNE' };
    /** The fixture routes, in a system scope as a request's would be. */
    const call = (options: { method: 'GET' | 'PUT' | 'POST'; url: string; payload?: unknown }) => asSystem(() => fixtureApp.inject(options as never));
    /** A row's current version; the tests read it only for a row they wrote. */
    const versionOf = async (fieldKey: string): Promise<number> => {
      const row = await h.em().fork().findOneOrFail(FormLayoutOverride, { formId: FORM, fieldKey });
      return Number(row.version);
    };

    beforeAll(async () => {
      const override = (value: Omit<FieldOverride, 'reason'>) => ({ moduleId: 'l1_acme', override: { reason: 'Fixture.', ...value } as FieldOverride });
      cache = new FormLayoutOverrideCache(async () => (await h.em().fork().find(FormLayoutOverride, { formId: { $like: 'l1_widget.%' } })).map(toRow), { publisher: h.redis });
      registry = new FormRegistry({ permissionChecker: () => undefined, isPresent: (id) => present.has(id), presenceVersion: () => present.size, operatorLayer: () => cache });
      registry.seal({
        fieldSets: [{ moduleId: 'l1_widgets', set: SET }],
        adminForms: [{ moduleId: 'l1_widgets', form: EDIT }],
        formOverrides: [override({ target: 'l1_widget.kind', hidden: true }), override({ target: 'l1_widget.code', readOnly: true })],
        inputControls: [],
        hookableActions: [],
        moduleDependencies: { l1_widgets: [], l1_acme: ['l1_widgets'], l1_erp: ['l1_widgets'], custom_fields: [] },
        permissionCodes: [],
        origins: { l1_widgets: 'core', l1_acme: 'deployment', l1_erp: 'deployment', custom_fields: 'core' },
        installedPackageNames: {},
      });
      service = new FormLayoutService({
        emFactory: () => h.em().fork(),
        commandBus: h.container.resolve<CommandBus>('commandBus'),
        cache,
        registry: () => registry,
      });
      const requireAdmin: RequireAdminFactory = (code) => {
        gates.push(String(code));
        // Marked, as the platform's factory marks the guard it returns: an
        // unmarked guard on an admin path is refused when the route mounts.
        return markAdminGuard(async () => {});
      };
      fixtureApp = await buildServer({
        sessionCookieSecret: 'test-secret-do-not-use-in-production',
        openApi: { title: 'form layout fixture', version: 'test', serverUrl: 'http://localhost' },
        disableRateLimit: true,
        modules: [(instance): void => registerFormLayoutAdminRoutes(instance, { formLayoutService: service, requireAdmin })],
      });
      await fixtureApp.ready();
    });
    afterAll(async () => {
      await fixtureApp.close();
    });

    it('gates each fixture route on the code the contract names', () => {
      expect(gates).toEqual(['custom_fields:read', 'custom_fields:read', 'custom_fields:forms', 'custom_fields:forms', 'custom_fields:forms']);
    });

    it('PUT writes a row, answers its operationId, records values (D-300.42), and the effective forms serve it', async () => {
      const res = await call({ method: 'PUT', url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'note', version: 0, labels: LABEL, position: { before: 'name' } }] } });
      expect(res.statusCode).toBe(200);
      const body = FormLayoutWriteResponseSchema.parse(res.json());
      expect(body).not.toHaveProperty('revert');
      expect(body.operationId).toEqual(expect.any(String));
      expect(body.rows.map((row) => row.fieldKey)).toEqual(['note']);
      const entries = await h.em().fork().find(AuditLogEntry, { objectId: FORM, action: 'custom_fields.form_layout.set', actedAt: { $gte: startedAt } });
      expect(entries).toHaveLength(1);
      expect(entries[0]!.stateAfter).toMatchObject({
        formId: FORM,
        operationId: body.operationId,
        changedKeys: ['note'],
        rows: [{ fieldKey: 'note', labels: LABEL, helps: null, placeholders: null, section: null, before: 'name', after: null, hidden: false, readOnly: false, version: body.rows[0]!.version }],
      });
      const form = (await registry.effectiveForms()).response.forms.find((candidate) => candidate.id === FORM)!;
      expect(form.fields.find((field) => field.key === 'note')).toMatchObject({ label: { source: 'operator', text: LABEL }, order: 0 });
    });

    it('GET /forms/:formId answers the detail shape with the layers, locks, statuses and slots', async () => {
      await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }, { key: 'l1_erp.code', version: 0, hidden: true }]));
      const res = await call({ method: 'GET', url: `/api/v1/admin/custom-fields/forms/${FORM}` });
      expect(res.statusCode).toBe(200);
      const detail = FormLayoutDetailSchema.parse(res.json());
      expect(detail).toMatchObject({ id: FORM, fieldSet: 'l1_widget', mode: 'edit', ownerPresent: true, sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note'] }] });
      expect(detail.fields.map((field) => field.key)).toEqual(['name', 'code', 'kind', 'note']);
      expect(detail.fields.find((field) => field.key === 'code')!.code).toEqual([
        { module: 'l1_acme', origin: 'deployment', kinds: ['readOnly'], values: { readOnly: true } },
      ]);
      expect(detail.fields.find((field) => field.key === 'note')!.operator).toMatchObject({ labels: LABEL });
      expect(detail.slots).toEqual([
        { key: 'l1_erp.code', operator: expect.objectContaining({ hidden: true }), accepts: ['label', 'help', 'position', 'hidden'], status: 'active', notices: [] },
      ]);
    });

    it('PUT takes a text in any translation language, and needs English only (issue #2599)', async () => {
      const labels = { en: 'Note', de: 'Notiz' };
      const url = `/api/v1/admin/custom-fields/forms/${FORM}`;
      const res = await call({ method: 'PUT', url, payload: { fields: [{ key: 'note', version: 0, labels }] } });
      expect(res.statusCode).toBe(200);
      const form = (await registry.effectiveForms()).response.forms.find((candidate) => candidate.id === FORM)!;
      expect(form.fields.find((field) => field.key === 'note')).toMatchObject({ label: { source: 'operator', text: labels } });
      const refused = await call({ method: 'PUT', url, payload: { fields: [{ key: 'l1_erp.code', version: 0, labels: { pl: 'Kod', de: 'Code' } }] } });
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error.details).toEqual([{ path: 'fields.0.label', code: 'language-missing' }]);
    });

    it('PUT a slot key through the table, served as a slot row of the effective forms', async () => {
      const res = await call({ method: 'PUT', url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'l1_erp.code', version: 0, labels: LABEL, position: { after: 'name' } }] } });
      expect(res.statusCode).toBe(200);
      expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM, fieldKey: 'l1_erp.code' })).toBe(1);
      const form = (await registry.effectiveForms()).response.forms.find((candidate) => candidate.id === FORM)!;
      expect(form.slots).toEqual([{ key: 'l1_erp.code', label: { source: 'operator', text: LABEL }, position: { after: 'name' }, hidden: false, operatorKinds: ['label', 'position'] }]);
      const refused = await call({ method: 'PUT', url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'l1_erp.tier', version: 0, readOnly: true }] } });
      expect(refused.statusCode).toBe(422);
      expect(refused.json().error.details).toEqual([{ path: 'fields.0.readOnly', code: 'override-not-accepted' }]);
    });

    it('answers a stale version with 409 and writes nothing', async () => {
      await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, hidden: true }]));
      const res = await call({ method: 'PUT', url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'note', version: 0, labels: LABEL }] } });
      expect(res.statusCode).toBe(409);
      expect(res.json().error).toMatchObject({ code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT, details: { keys: ['note'] } });
      const [row] = await h.em().fork().find(FormLayoutOverride, { formId: FORM });
      expect(toRow(row!)).toMatchObject({ hidden: true, labels: null });
    });

    it('never reuses a version: a screen that read a row reset and set again since gets 409, not a lost update', async () => {
      await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }]));
      const read = await versionOf('note');
      await asSystem(() => service.reset(FORM, ['note']));
      await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: OTHER }]));
      expect(await versionOf('note')).toBeGreaterThan(read);
      const res = await call({ method: 'PUT', url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'note', version: read, hidden: true }] } });
      expect(res.statusCode).toBe(409);
      expect(toRow((await h.em().fork().findOne(FormLayoutOverride, { formId: FORM, fieldKey: 'note' }))!).labels).toEqual(OTHER);
    });

    it('answers a concurrent first write of the same key with 409, by the unique key’s name', async () => {
      const writes = await Promise.allSettled([
        asSystem(() => service.set(FORM, [{ key: 'code', version: 0, labels: LABEL }])),
        asSystem(() => service.set(FORM, [{ key: 'code', version: 0, helps: LABEL }])),
      ]);
      expect(writes.map((write) => write.status).sort()).toEqual(['fulfilled', 'rejected']);
      const rejected = writes.find((write): write is PromiseRejectedResult => write.status === 'rejected')!;
      expect(rejected.reason).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT });
      expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM, fieldKey: 'code' })).toBe(1);
    });

    describe('undo through the operation row (D-300.43)', () => {
      const undo = (operationId: string, payload?: unknown) =>
        call({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/operations/${operationId}/undo`, ...(payload === undefined ? {} : { payload }) });

      const rowId = async (fieldKey: string) => (await h.em().fork().findOne(FormLayoutOverride, { formId: FORM, fieldKey }))!.id;

      it('restores the rows by id, marks the operation reverted, and a second undo answers 409 and records nothing', async () => {
        await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }]));
        const noteId = await rowId('note');
        const noteVersion = await versionOf('note');
        const changed = await asSystem(() => service.set(FORM, [{ key: 'note', version: noteVersion, labels: OTHER }, { key: 'kind', version: 0, hidden: true }]));
        const kindId = await rowId('kind');
        const first = await undo(changed.operationId!);
        expect(first.statusCode).toBe(200);
        expect(FormLayoutUndoResponseSchema.parse(first.json())).toEqual({ operationId: changed.operationId, undoStatus: 'reverted', reverted: [noteId, kindId], conflicts: [] });
        const rows = (await h.em().fork().find(FormLayoutOverride, { formId: FORM })).map(toRow);
        expect(rows.map((row) => [row.id, row.fieldKey, row.labels])).toEqual([[noteId, 'note', LABEL]]);
        const operation = await h.em().fork().findOne(FormLayoutOperation, { id: changed.operationId! });
        expect(operation).toMatchObject({ undoStatus: 'reverted', undoneAt: expect.any(Date), undoOperationId: expect.any(String) });
        // Written under the system actor: no admin asked (the ORM reads a `NULL` back as `undefined`).
        expect(operation!.requestedByAdminUserId ?? null).toBeNull();
        const entries = await h.em().fork().find(AuditLogEntry, { objectId: changed.operationId!, action: 'custom_fields.form_layout.undo' });
        expect(entries).toHaveLength(1);
        expect(entries[0]!.stateAfter).toMatchObject({ operationId: changed.operationId, conflicts: [], rows: [{ fieldKey: 'note', labels: LABEL }] });
        const second = await undo(changed.operationId!);
        expect(second.statusCode).toBe(409);
        expect(second.json().error).toMatchObject({ code: ERROR_CODES.FORM_LAYOUT_OPERATION_ALREADY_REVERTED });
        expect(await h.em().fork().count(AuditLogEntry, { objectId: changed.operationId!, action: 'custom_fields.form_layout.undo' })).toBe(1);
      });

      it('reports a row changed since as a conflict, never overwrites it, and reverts the rest', async () => {
        const first = await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }, { key: 'kind', version: 0, hidden: true }]));
        const [noteId, kindId] = [await rowId('note'), await rowId('kind')];
        const kindVersion = await versionOf('kind');
        await asSystem(() => service.set(FORM, [{ key: 'kind', version: kindVersion, readOnly: true }]));
        const res = await undo(first.operationId!);
        expect(res.statusCode).toBe(200);
        expect(res.json()).toEqual({ operationId: first.operationId, undoStatus: 'partially_reverted', reverted: [noteId], conflicts: [{ recordId: kindId, fieldKey: 'kind', reason: 'changed_since_operation' }] });
        expect((await h.em().fork().find(FormLayoutOverride, { formId: FORM })).map(toRow).map((row) => [row.fieldKey, row.readOnly])).toEqual([['kind', true]]);
      });

      it('never deletes a newer row recreated on the key since (failure A): a conflict', async () => {
        const created = await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }]));
        const firstId = await rowId('note');
        await asSystem(() => service.reset(FORM, ['note']));
        await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: OTHER }]));
        const res = await undo(created.operationId!);
        expect(res.json()).toEqual({ operationId: created.operationId, undoStatus: 'none', reverted: [], conflicts: [{ recordId: firstId, fieldKey: 'note', reason: 'changed_since_operation' }] });
        expect((await h.em().fork().find(FormLayoutOverride, { formId: FORM })).map(toRow).map((row) => row.labels)).toEqual([OTHER]);
      });

      it('re-inserts a reset row with its own id', async () => {
        await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }]));
        const noteId = await rowId('note');
        const reset = await asSystem(() => service.reset(FORM));
        const res = await undo(reset.operationId!);
        expect(res.json()).toMatchObject({ undoStatus: 'reverted', reverted: [noteId] });
        expect(await rowId('note')).toBe(noteId);
      });

      it('takes no revert state from a client: a body is ignored, and only the stored operation is undone', async () => {
        const written = await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }]));
        const forged = [{ recordId: 'name', before: { version: 0, content: { labels: OTHER, helps: null, placeholders: null, section: null, before: null, after: null, hidden: false, readOnly: true } }, after: { version: 0, content: null } }];
        const res = await undo(written.operationId!, { revert: forged });
        expect(res.json()).toMatchObject({ undoStatus: 'reverted', reverted: [written.rows[0]!.id] });
        expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM })).toBe(0);
      });

      it('answers 404 for an operation that does not exist, or an id that is not one', async () => {
        expect((await undo('00000000-0000-4000-8000-000000000000')).statusCode).toBe(404);
        expect((await undo('not-an-id')).statusCode).toBe(404);
      });
    });

    it('reports code-hidden, code-read-only, position-fallback and owner-absent', async () => {
      const em = h.em().fork();
      em.create(FormLayoutOverride, { formId: FORM, fieldKey: 'note', after: 'gone', version: 1 });
      await em.flush();
      const detail = FormLayoutDetailSchema.parse(await service.detail(FORM));
      const entry = (key: string) => detail.fields.find((field) => field.key === key)!;
      expect(entry('kind').locks).toContainEqual({ kind: 'hidden', reason: 'code-hidden' });
      expect(entry('code').locks).toContainEqual({ kind: 'readOnly', reason: 'code-read-only' });
      expect(entry('note').notices).toEqual(['position-fallback']);
      expect(entry('note').status).toBe('active');
      present.delete('l1_widgets');
      try {
        const absent = FormLayoutDetailSchema.parse(await service.detail(FORM));
        expect(absent.ownerPresent).toBe(false);
        expect(absent.fields.find((field) => field.key === 'note')!.status).toBe('owner-absent');
        expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM })).toBe(1);
      } finally {
        present.add('l1_widgets');
      }
    });

    it('resets the operator layer only, so the code value returns', async () => {
      await asSystem(() => service.set(FORM, [{ key: 'code', version: 0, labels: LABEL }]));
      const res = await call({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, payload: { keys: ['code'] } });
      expect(res.statusCode).toBe(200);
      expect(FormLayoutWriteResponseSchema.parse(res.json())).toMatchObject({ rows: [], operationId: expect.any(String) });
      const form = (await registry.effectiveForms()).response.forms.find((candidate) => candidate.id === FORM)!;
      expect(form.fields.find((field) => field.key === 'code')).toMatchObject({ readOnly: true, operatorKinds: [] });
      expect(form.fields.find((field) => field.key === 'code')).not.toHaveProperty('label');
      const entries = await h.em().fork().find(AuditLogEntry, { objectId: FORM, action: 'custom_fields.form_layout.reset', actedAt: { $gte: startedAt } }, { orderBy: { actedAt: 'asc' } });
      // `operator-form-layout.md` §5: rows before, with values, and `null` after (the ORM reads a `NULL` back as `undefined`).
      expect(entries.at(-1)!.stateAfter ?? null).toBeNull();
      expect(entries.at(-1)!.stateBefore).toMatchObject({ formId: FORM, rows: [{ fieldKey: 'code', labels: LABEL }] });
    });

    it('rekeyAtBoot rewrites an alias row once, by the system actor, and leaves one shadowed by a live row (D-300.47)', async () => {
      const em = h.em().fork();
      em.create(FormLayoutOverride, { formId: FORM, fieldKey: 'sku', labels: LABEL, version: 1 });
      await em.flush();
      expect(await asSystem(() => service.rekeyAtBoot())).toBe(1);
      const rows = (await h.em().fork().find(FormLayoutOverride, { formId: FORM })).map(toRow);
      expect(rows.map((row) => [row.fieldKey, row.labels])).toEqual([['code', LABEL]]);
      const [entry] = await h.em().fork().find(AuditLogEntry, { objectId: FORM, action: 'custom_fields.form_layout.rekey', actedAt: { $gte: startedAt } }, { orderBy: { actedAt: 'desc' }, limit: 1 });
      // The system actor: no acting admin (the ORM reads a `NULL` back as `undefined`).
      expect(entry!.actorAdminUserId ?? null).toBeNull();
      expect(entry).toMatchObject({ stateAfter: { formId: FORM, rekeyed: [{ from: 'sku', to: 'code' }] } });
      expect(await asSystem(() => service.rekeyAtBoot())).toBe(0);
      // A second alias row, now shadowed by the live one: left alone, and listed as orphaned.
      const again = h.em().fork();
      again.create(FormLayoutOverride, { formId: FORM, fieldKey: 'sku', labels: OTHER, version: 1 });
      await again.flush();
      expect(await asSystem(() => service.rekeyAtBoot())).toBe(0);
      const detail = FormLayoutDetailSchema.parse(await service.detail(FORM));
      expect(detail.fields.find((field) => field.key === 'sku')).toMatchObject({ core: null, status: 'orphaned' });
    });
  });
});
