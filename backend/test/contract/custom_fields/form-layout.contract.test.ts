import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ERROR_CODES,
  FormLayoutDetailSchema,
  FormLayoutListResponseSchema,
  PRESENTATION_OVERRIDES,
  defineAdminForm,
  defineFieldSet,
  type FieldOverride,
  type FormLayoutOverrideSource,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { FormRegistry } from '@endora-commerce/platform/composition';
import { HttpError } from '@endora-commerce/platform/http';
import { AuditLogEntry, enterSystemScope } from '@endora-commerce/platform/kernel';
import { FormLayoutOverride } from '../../helpers/package-entities.js';
// The package's `dist`, which is the module instance the composed platform
// holds: the service and the cache read and write the entity class the ORM
// registered from the package's `entities` array, not a second copy of it.
import { toRow } from '../../../../packages/modules/custom_fields/dist/backend/commands/form-layout-commands.js';
import { FormLayoutOverrideCache } from '../../../../packages/modules/custom_fields/dist/backend/services/form-layout-cache.js';
import { FormLayoutService } from '../../../../packages/modules/custom_fields/dist/backend/services/form-layout.service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 T058 (FR-090 – FR-095, FR-098;
 * `contracts/operator-form-layout.md` §1 – §3) [real DB].
 *
 * Two halves. The composed platform: the four routes are mounted behind their
 * gates (`custom_fields:read` for the reads, `custom_fields:forms` for the
 * writes), refuse an undeclared form, and `custom_fields` provides
 * `formLayoutOverrideSource` to the root's form registry. Then the layout
 * Commands over the real table, the real Command Bus and the real audit log,
 * judged against a fixture form registry — nothing in the composed tree
 * declares an admin form yet — for the precedence statuses (`code-hidden`,
 * `code-read-only`, `position-fallback`, `owner-absent`), the version
 * conflict, the named unique key under a concurrent first write, and the
 * names-only audit state.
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
    it('gates the reads on custom_fields:read and the writes on custom_fields:forms', async () => {
      const calls = [
        { method: 'GET' as const, url: '/api/v1/admin/custom-fields/forms' },
        { method: 'GET' as const, url: `/api/v1/admin/custom-fields/forms/${FORM}` },
        { method: 'PUT' as const, url: `/api/v1/admin/custom-fields/forms/${FORM}`, payload: { fields: [{ key: 'note', version: 0, hidden: true }] } },
        { method: 'POST' as const, url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, payload: {} },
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
        payload: { fields: [{ key: 'note', version: 0, labels: { de: 'Notiz' } }] },
      });
      expect(res.statusCode).toBe(400);
    });

    it('lets a removed form’s rows be reset while any remain', async () => {
      const em = h.em().fork();
      em.create(FormLayoutOverride, { formId: FORM, fieldKey: 'note', hidden: true, version: 1 });
      await em.flush();
      const reset = await h.app.inject({ method: 'POST', url: `/api/v1/admin/custom-fields/forms/${FORM}/reset`, cookies: ADMIN, payload: {} });
      expect(reset.statusCode).toBe(200);
      expect(reset.json()).toEqual({ formId: FORM, rows: [] });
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

  describe('the layout Commands over the table (fixture forms)', () => {
    const SET = defineFieldSet({
      id: 'l1_widget',
      ownerModuleId: 'l1_widgets',
      fields: [
        { key: 'name', type: 'string', required: true, accepts: ['label', 'position', 'readOnly'] },
        { key: 'code', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES] },
        { key: 'kind', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES] },
        { key: 'note', type: 'string', required: false, accepts: ['label', 'position', 'hidden'] },
      ],
    });
    const EDIT = defineAdminForm({ id: FORM, fieldSet: 'l1_widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note'] }] });
    const present = new Set(['l1_widgets', 'l1_acme', 'custom_fields']);
    let service: FormLayoutService;
    let registry: FormRegistry;
    let cache: FormLayoutOverrideCache;

    beforeAll(() => {
      const override = (value: Omit<FieldOverride, 'reason'>) => ({ moduleId: 'l1_acme', override: { reason: 'Fixture.', ...value } as FieldOverride });
      cache = new FormLayoutOverrideCache(async () => (await h.em().fork().find(FormLayoutOverride, { formId: { $like: 'l1_widget.%' } })).map(toRow), h.redis);
      registry = new FormRegistry({ isPresent: (id) => present.has(id), presenceVersion: () => present.size, operatorLayer: () => cache });
      registry.seal({
        fieldSets: [{ moduleId: 'l1_widgets', set: SET }],
        adminForms: [{ moduleId: 'l1_widgets', form: EDIT }],
        formOverrides: [override({ target: 'l1_widget.kind', hidden: true }), override({ target: 'l1_widget.code', readOnly: true })],
        inputControls: [],
        hookableActions: [],
        moduleDependencies: { l1_widgets: [], l1_acme: ['l1_widgets'], custom_fields: [] },
        permissionCodes: [],
        origins: { l1_widgets: 'core', l1_acme: 'deployment', custom_fields: 'core' },
        installedPackageNames: {},
      });
      service = new FormLayoutService({
        emFactory: () => h.em().fork(),
        commandBus: h.container.resolve<CommandBus>('commandBus'),
        cache,
        registry: () => registry,
      });
    });

    const asSystem = <T>(fn: () => Promise<T>) => enterSystemScope('193 L1 contract', fn, { container: h.container });
    const LABEL = { en: 'S193-L1-LABEL', pl: 'S193-L1-ETYKIETA' };

    it('writes a row at version 1, records names only, and the effective forms serve it', async () => {
      const result = await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL, position: { before: 'name' } }]));
      expect(result.rows.map((row) => [row.fieldKey, row.version])).toEqual([['note', 1]]);
      const entries = await h.em().fork().find(AuditLogEntry, { objectId: FORM, action: 'custom_fields.form_layout.set', actedAt: { $gte: startedAt } });
      expect(entries).toHaveLength(1);
      expect(JSON.stringify([entries[0]!.stateBefore, entries[0]!.stateAfter])).not.toContain('S193-L1');
      expect(entries[0]!.stateAfter).toMatchObject({ formId: FORM, changedKeys: ['note'], rows: [{ fieldKey: 'note', version: 1, kinds: ['label', 'position'] }] });
      const form = (await registry.effectiveForms()).response.forms.find((candidate) => candidate.id === FORM)!;
      expect(form.fields.find((field) => field.key === 'note')).toMatchObject({ label: { source: 'operator', text: LABEL }, order: 0 });
    });

    it('answers a stale version with 409 and writes nothing', async () => {
      await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, hidden: true }]));
      const error = await asSystem(() => service.set(FORM, [{ key: 'note', version: 0, labels: LABEL }])).then(
        () => null,
        (e: unknown) => e,
      );
      expect(error).toBeInstanceOf(HttpError);
      expect(error).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT, details: { keys: ['note'] } });
      const [row] = await h.em().fork().find(FormLayoutOverride, { formId: FORM });
      expect(toRow(row!)).toMatchObject({ version: 1, hidden: true, labels: null });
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
        // Kept: the row is still there, and served again with its owner.
        expect(await h.em().fork().count(FormLayoutOverride, { formId: FORM })).toBe(1);
      } finally {
        present.add('l1_widgets');
      }
    });

    it('resets the operator layer only, so the code value returns', async () => {
      await asSystem(() => service.set(FORM, [{ key: 'code', version: 0, labels: LABEL }]));
      const result = await asSystem(() => service.reset(FORM, ['code']));
      expect(result.rows).toEqual([]);
      const form = (await registry.effectiveForms()).response.forms.find((candidate) => candidate.id === FORM)!;
      expect(form.fields.find((field) => field.key === 'code')).toMatchObject({ readOnly: true, operatorKinds: [] });
      expect(form.fields.find((field) => field.key === 'code')).not.toHaveProperty('label');
      const entries = await h.em().fork().find(AuditLogEntry, { objectId: FORM, action: 'custom_fields.form_layout.reset', actedAt: { $gte: startedAt } }, { orderBy: { actedAt: 'asc' } });
      // `operator-form-layout.md` §5: rows before and `null` after (the ORM reads a `NULL` back as `undefined`).
      expect(entries.at(-1)!.stateAfter ?? null).toBeNull();
      expect(entries.at(-1)!.stateBefore).toMatchObject({ formId: FORM, rows: [{ fieldKey: 'code', kinds: ['label'] }] });
    });
  });
});
