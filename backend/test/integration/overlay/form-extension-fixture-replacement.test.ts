import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formLayout, type EffectiveFormsResponse, type FormLayoutSlot } from '@endora-commerce/contracts';
import { readAdminLayerForms } from '@endora-commerce/cli/lib/admin-forms.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';

import {
  DISPATCH_POLICY_PROJECTION,
  FORM_EXTENSION_FIXTURE_ERROR_CODES,
  FORM_EXTENSION_FIXTURE_TABLE,
} from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { Organization } from '../../helpers/package-entities.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import {
  ADMIN,
  FIXTURE,
  bootOnDeploymentDatabase,
  createSalesChannel,
  effectiveForm,
  effectiveForms,
  setActive,
  taxIdFactory,
  type FixtureServer,
} from './form-extension-fixture-harness.js';

/**
 * The field replacement pattern, worked on `organization.fulfilmentStrategy`
 * (`specs/193-admin-form-extensions/` T074, US5,
 * `contracts/field-replacement-pattern.md` §2 – §4).
 *
 * Core's `fulfilmentStrategy` is an optional enum of five warehouse walks. The
 * deployment wants its own list, the *dispatch policy*, and keeps core's
 * field as the projection core features read. The fixture:
 *
 *  - hides the core field on `organization.edit` (step 3, optional core field);
 *  - slots `dispatchPolicy` anchored `after: fulfilmentStrategy`, so it renders
 *    where the core field was (field-slots §5);
 *  - stores it in its own side table through `fieldSlotHook` (steps 1 – 2);
 *  - declares on that hook the projection of the policy onto the core field
 *    (step 4, issue #2080): the platform derives the core value from a
 *    slot-only write, and refuses, with the fixture's own translated code at
 *    the core key, a write whose core value disagrees with the policy.
 *
 * The layout half reads the fixture's slot declarations off its admin layer with
 * the reader `check:admin-forms` uses (`readAdminLayerForms`), and lays the form
 * out with the contracts' one `formLayout` over the effective form the server
 * serves — the computation the admin kit makes.
 */

const ADMIN_LAYER = fileURLToPath(
  new URL('../../../src/apps/example/modules/form_extension_fixture/admin/index.tsx', import.meta.url),
);

let server: FixtureServer;
let h: BackendServerHandle;
let channel: string;
let id: string;
const taxId = taxIdFactory('PL193R');

const patch = (payload: Record<string, unknown>) =>
  h.app.inject({ method: 'PATCH', url: `/api/v1/admin/organizations/${id}`, cookies: ADMIN, payload });
const policyOf = async (): Promise<string | null> => {
  const rows = await h
    .em()
    .fork()
    .getConnection()
    .execute<Array<{ dispatch_policy: string | null }>>(`select "dispatch_policy" from "${FORM_EXTENSION_FIXTURE_TABLE}" where "organization_id" = ?`, [id]);
  return rows[0]?.dispatch_policy ?? null;
};
const strategyOf = async () => (await h.em().fork().findOneOrFail(Organization, { id })).fulfilmentStrategy;
const entryCount = () => h.em().fork().count(AuditLogEntry, { objectId: id });
const addedSince = async (before: number) =>
  (await h.em().fork().find(AuditLogEntry, { objectId: id }, { orderBy: { actedAt: 'asc' } })).slice(before);

/** The fixture's slots on `formId`, as its admin layer declares them. */
function slotsOn(formId: string): FormLayoutSlot[] {
  const { layer, unreadable } = readAdminLayerForms(FIXTURE, ADMIN_LAYER, readFileSync(ADMIN_LAYER, 'utf8'));
  expect(unreadable).toEqual([]);
  return layer.slots
    .filter((slot) => slot.fieldSet === 'organization' && (slot.forms === undefined || slot.forms.includes(formId)))
    .map((slot) => ({ moduleId: slot.moduleId, key: slot.key, anchor: slot.anchor, weight: slot.weight }) as FormLayoutSlot);
}

/** The form as the kit lays it out: the server's sections and order, its hidden keys, and the slots. */
function laidOut(forms: EffectiveFormsResponse, formId: string) {
  const form = effectiveForm(forms, formId);
  const sections = new Map<string, { key: string; order: number }[]>();
  for (const field of form.fields) sections.set(field.section, [...(sections.get(field.section) ?? []), { key: field.key, order: field.order }]);
  return formLayout({
    sections: [...sections.entries()].map(([key, fields]) => ({ key, keys: fields.sort((a, b) => a.order - b.order).map((field) => field.key) })),
    hidden: form.fields.filter((field) => field.hidden).map((field) => field.key),
    slots: slotsOn(formId),
  });
}

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  channel = await createSalesChannel(h, `fef-repl-${Date.now().toString().slice(-8)}`);
  await setActive(h, FIXTURE, true);
  const res = await h.app.inject({
    method: 'POST',
    url: '/api/v1/admin/organizations',
    cookies: ADMIN,
    payload: {
      name: 'Replacement pattern',
      taxId: taxId(),
      registeredAddress: { street: 'ul. Zastępcza 1', city: 'Wrocław', postalCode: '50-193', country: 'PL' },
      salesChannelIds: [channel],
    },
  });
  expect(res.statusCode, res.body).toBe(201);
  id = (res.json() as { data: { id: string } }).data.id;
}, 180_000);

afterAll(async () => {
  await server?.close();
});

describe('form_extension_fixture — the replacement pattern (193 T074) [integration]', () => {
  it('hides the core field on the edit form, as the fixture’s own override', async () => {
    const field = effectiveForm(await effectiveForms(h), 'organization.edit').fields.find((candidate) => candidate.key === 'fulfilmentStrategy');
    expect(field?.hidden).toBe(true);
    expect(field?.overriddenBy).toEqual([{ module: FIXTURE, origin: 'deployment', kinds: ['hidden'] }]);
  });

  it('lays the slot out in the core field’s place: one field, the new one', async () => {
    const sections = laidOut(await effectiveForms(h), 'organization.edit');
    const fulfilment = sections.find((section) => section.key === 'fulfilment');
    expect(fulfilment?.items[0]).toEqual({ kind: 'slot', key: `${FIXTURE}.dispatchPolicy` });
    const keys = sections.flatMap((section) => section.items.map((item) => item.key));
    expect(keys).not.toContain('fulfilmentStrategy');
    expect(keys.filter((key) => key === `${FIXTURE}.dispatchPolicy`)).toHaveLength(1);
  });

  it('derives the core field from a slot-only write, in one Command, one entry naming both (issue #2080)', async () => {
    const before = await entryCount();
    const res = await patch({ extensions: { [FIXTURE]: { dispatchPolicy: 'preserve-stock' } } });
    expect(res.statusCode, res.body).toBe(200);
    expect(await policyOf()).toBe('preserve-stock');
    expect(await strategyOf()).toBe(DISPATCH_POLICY_PROJECTION['preserve-stock']);
    const added = (await addedSince(before)).map((entry) => entry.stateAfter);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      changedFields: ['fulfilmentStrategy'],
      extensions: { [FIXTURE]: { changedFields: ['dispatchPolicy'] } },
    });
  });

  it('does not name the core field when the slot value’s projection is the stored value (D-300.77)', async () => {
    // A cleared policy projects to nothing: the core field is left as it is.
    const cleared = await patch({ extensions: { [FIXTURE]: { dispatchPolicy: null } } });
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(await policyOf()).toBeNull();
    expect(await strategyOf()).toBe(DISPATCH_POLICY_PROJECTION['preserve-stock']);
    const before = await entryCount();
    const res = await patch({ extensions: { [FIXTURE]: { dispatchPolicy: 'preserve-stock' } } });
    expect(res.statusCode, res.body).toBe(200);
    expect(await policyOf()).toBe('preserve-stock');
    const added = await addedSince(before);
    expect(added.map((entry) => entry.action)).toEqual(['organization.admin_patch']);
    expect(added[0]!.stateAfter).toMatchObject({ changedFields: [], extensions: { [FIXTURE]: { changedFields: ['dispatchPolicy'] } } });
  });

  it('refuses a write whose core value disagrees with the new value’s projection, writing nothing', async () => {
    const before = await entryCount();
    const res = await patch({ fulfilmentStrategy: 'any', extensions: { [FIXTURE]: { dispatchPolicy: 'clear-stock' } } });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe(FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH);
    expect(res.json().error.details[0].path).toBe('fulfilmentStrategy');
    expect(await policyOf()).toBe('preserve-stock');
    expect(await strategyOf()).toBe(DISPATCH_POLICY_PROJECTION['preserve-stock']);
    expect(await entryCount()).toBe(before);
  });

  it('refuses a write of the core field alone that disagrees with the stored policy', async () => {
    const before = await entryCount();
    const res = await patch({ fulfilmentStrategy: 'any' });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe(FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH);
    expect(res.json().error.details[0].path).toBe('fulfilmentStrategy');
    expect(await strategyOf()).toBe(DISPATCH_POLICY_PROJECTION['preserve-stock']);
    expect(await entryCount()).toBe(before);
  });

  it('keeps the hidden core field writable through the API when it agrees (FR-062)', async () => {
    const res = await patch({
      fulfilmentStrategy: DISPATCH_POLICY_PROJECTION['nearest-warehouse'],
      extensions: { [FIXTURE]: { dispatchPolicy: 'nearest-warehouse' } },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await strategyOf()).toBe(DISPATCH_POLICY_PROJECTION['nearest-warehouse']);
  });

  it('refuses a policy outside its own list at the slot, with the platform’s code and path', async () => {
    const res = await patch({ extensions: { [FIXTURE]: { dispatchPolicy: 'teleport' } } });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('FIELD_SLOT_INPUT_INVALID');
    expect(res.json().error.details).toEqual([expect.objectContaining({ path: `extensions.${FIXTURE}.dispatchPolicy` })]);
  });

  it('refuses a policy on create, which does not write the core field, writing nothing (D-300.75)', async () => {
    const name = `Replacement create ${Date.now().toString().slice(-8)}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/organizations',
      cookies: ADMIN,
      payload: {
        name,
        taxId: taxId(),
        registeredAddress: { street: 'ul. Zastępcza 2', city: 'Wrocław', postalCode: '50-193', country: 'PL' },
        salesChannelIds: [channel],
        extensions: { [FIXTURE]: { dispatchPolicy: 'preserve-stock' } },
      },
    });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().error.code).toBe('FIELD_SLOT_INPUT_INVALID');
    expect(res.json().error.details).toEqual([expect.objectContaining({ path: `extensions.${FIXTURE}.dispatchPolicy` })]);
    expect(await h.em().fork().count(Organization, { name })).toBe(0);
  });

  it('restores the core field and stops the projection while off; the policy is kept and back with it', async () => {
    await setActive(h, FIXTURE, false);
    try {
      const field = effectiveForm(await effectiveForms(h), 'organization.edit').fields.find((candidate) => candidate.key === 'fulfilmentStrategy');
      expect(field?.hidden).toBe(false);
      const res = await patch({ fulfilmentStrategy: 'any' });
      expect(res.statusCode, res.body).toBe(200);
      // Off, the module's slice is nobody's (D-300.78).
      const slot = await patch({ extensions: { [FIXTURE]: { dispatchPolicy: 'clear-stock' } } });
      expect(slot.statusCode, slot.body).toBe(422);
      expect(slot.json().error.code).toBe('COMMAND_EXTENSION_UNCLAIMED');
    } finally {
      await setActive(h, FIXTURE, true);
    }
    expect(await policyOf()).toBe('nearest-warehouse');
    // Back on, nothing was rewritten, and a core-only write is held to the kept policy.
    expect(await strategyOf()).toBe('any');
    const refused = await patch({ fulfilmentStrategy: 'lowest_stock_first' });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(refused.json().error.code).toBe(FORM_EXTENSION_FIXTURE_ERROR_CODES.PROJECTION_MISMATCH);
    const read = await h.app.inject({ method: 'GET', url: `/api/v1/admin/organizations/${id}?extensions=${FIXTURE}`, cookies: ADMIN });
    expect(read.json().data.extensions).toEqual({ [FIXTURE]: { customerNumber: null, dispatchPolicy: 'nearest-warehouse' } });
  });
});
