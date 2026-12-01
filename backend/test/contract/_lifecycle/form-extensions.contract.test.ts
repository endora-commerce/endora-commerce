import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EffectiveFormsResponseSchema, FormExtensionsResponseSchema, type FormExtensionsResponse } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * `specs/193-admin-form-extensions/` T070 (FR-072, US7 scenarios 2 – 3,
 * D-300.68, `contracts/form-extensions-screen.md` §5 item 4) —
 * `GET /api/v1/admin/form-extensions` on the composed `example` deployment.
 *
 * The read lists what a switched-off module declares, marked, where the
 * effective forms in the same state omit it: `form_extension_fixture`'s
 * `organization` overrides while the fixture is off, and `crm`'s opportunity
 * forms while `crm` is off (`organizations`, being non-deactivatable, cannot
 * serve the off-owner case). Presence is flipped through the registry cache, as
 * `command-hooks-plan.contract.test.ts` does.
 */

const URL = '/api/v1/admin/form-extensions';
const EFFECTIVE = '/api/v1/admin/effective-forms';
const FIXTURE = 'form_extension_fixture';
const ADMIN = { b2b_session: 'stub-admin-session' };

/**
 * The fixture's four `organization` overrides, by form and field: one entry
 * each. `organization.edit` shows the notification and fulfilment keys and
 * `organization.create` the identity keys (`ORGANIZATION_FORMS`), so each
 * override is listed on the form that shows its field. The tax ID's
 * `maskEnforced` is the `behaviour` kind.
 */
const FIXTURE_OVERRIDES: Record<string, Record<string, readonly string[]>> = {
  'organization.edit': { orderConfirmationEmails: ['requiredWhen'], fulfilmentStrategy: ['hidden'] },
  'organization.create': { name: ['validation'], taxId: ['label', 'help', 'behaviour'] },
};

function fixtureEntries(body: FormExtensionsResponse, formId: string): Record<string, { kinds: string[]; origin: string; moduleEnabled: boolean }> {
  const form = body.forms.find((candidate) => candidate.id === formId);
  if (form === undefined) throw new Error(`${formId} is not listed`);
  const out: Record<string, { kinds: string[]; origin: string; moduleEnabled: boolean }> = {};
  for (const field of form.fields) {
    const entry = field.overrides.find((override) => override.module === FIXTURE);
    if (entry !== undefined) out[field.key] = { kinds: entry.kinds, origin: entry.origin, moduleEnabled: entry.moduleEnabled };
  }
  return out;
}

const expected = (formId: string, moduleEnabled: boolean) =>
  Object.fromEntries(Object.entries(FIXTURE_OVERRIDES[formId]!).map(([key, kinds]) => [key, { kinds: [...kinds], origin: 'deployment', moduleEnabled }]));

describe('GET /api/v1/admin/form-extensions on the example deployment (193 T070)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ deployment: 'example' });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function read(): Promise<FormExtensionsResponse> {
    const res = await h.app.inject({ method: 'GET', url: URL, cookies: ADMIN });
    expect(res.statusCode).toBe(200);
    expect(res.headers['etag']).toBeUndefined();
    return FormExtensionsResponseSchema.parse(res.json());
  }

  async function effective() {
    const res = await h.app.inject({ method: 'GET', url: EFFECTIVE, cookies: ADMIN });
    expect(res.statusCode).toBe(200);
    return EffectiveFormsResponseSchema.parse(res.json());
  }

  async function withEnabled<T>(off: string, run: () => Promise<T>): Promise<T> {
    const before = registryCache.enabledIds();
    registryCache.__setEnabledForTesting(before.filter((id) => id !== off));
    try {
      return await run();
    } finally {
      registryCache.__setEnabledForTesting([...before]);
    }
  }

  it("lists the fixture's overrides on organization.edit (and .create) with origin deployment and moduleEnabled true", async () => {
    const body = await read();
    expect(fixtureEntries(body, 'organization.edit')).toEqual(expected('organization.edit', true));
    expect(fixtureEntries(body, 'organization.create')).toEqual(expected('organization.create', true));
    const organization = body.forms.find((form) => form.id === 'organization.edit')!;
    expect(organization.owner).toEqual({ module: 'organizations', moduleEnabled: true });
    expect(organization.declaredBy).toEqual({ module: 'organizations', moduleEnabled: true });
  });

  it('still lists them with the fixture switched off, marked, while the effective forms omit them (US7 scenario 2)', async () => {
    await withEnabled(FIXTURE, async () => {
      const body = await read();
      expect(fixtureEntries(body, 'organization.edit')).toEqual(expected('organization.edit', false));
      expect(fixtureEntries(body, 'organization.create')).toEqual(expected('organization.create', false));
      const served = await effective();
      for (const id of ['organization.edit', 'organization.create']) {
        const form = served.forms.find((candidate) => candidate.id === id)!;
        expect(form.fields.flatMap((field) => field.overriddenBy.map((by) => by.module)), id).not.toContain(FIXTURE);
      }
    });
  });

  it("still lists crm's opportunity forms with crm switched off, while the effective forms omit them (US7 scenario 3)", async () => {
    const on = await read();
    for (const id of ['opportunity.create', 'opportunity.edit']) {
      expect(on.forms.find((form) => form.id === id)).toMatchObject({ owner: { module: 'crm', moduleEnabled: true }, declaredBy: { module: 'crm', moduleEnabled: true } });
    }
    await withEnabled('crm', async () => {
      const body = await read();
      for (const id of ['opportunity.create', 'opportunity.edit']) {
        const form = body.forms.find((candidate) => candidate.id === id);
        expect(form, id).toMatchObject({ owner: { module: 'crm', moduleEnabled: false }, declaredBy: { module: 'crm', moduleEnabled: false } });
        expect(form!.fields.length, id).toBeGreaterThan(0);
      }
      expect(body.forms.map((form) => form.id)).toEqual(on.forms.map((form) => form.id));
      const served = (await effective()).forms.map((form) => form.id);
      expect(served).not.toContain('opportunity.create');
      expect(served).not.toContain('opportunity.edit');
    });
  });

  it('requires an admin session', async () => {
    const res = await h.app.inject({ method: 'GET', url: URL });
    expect(res.statusCode).toBe(401);
  });
});
