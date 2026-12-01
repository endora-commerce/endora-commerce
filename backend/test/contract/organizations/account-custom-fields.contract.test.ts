import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedRoleScopingFixture, TEST_REGULAR_USER_ID } from '../../helpers/seed-roles.js';
import { assignOrganizationRole, predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { dropOrganizationRoleCache, holdCustomRole } from './organization-role-fixtures.js';

/**
 * The buyer's read and edit of their Organization's custom fields on the
 * `organization.account` input surface — `GET` and `PATCH
 * /api/v1/organizations/mine/custom-fields` [real DB].
 *
 * Every member reads the `customer`-audience fields with their values, never an
 * internal one. A member whose role holds `organizations.edit_custom_fields`
 * edits the fields open on `organization.account`, through the audited
 * `organization.set_custom_field_values` Command with the customer as the
 * actor. A key not open on the surface — internal, open only at registration,
 * unknown — is refused `422 CUSTOM_FIELD_VALUE_INVALID` with
 * `not_open_for_input`, naming the field. `required` is judged only for the
 * keys the patch names, so an empty required field the buyer did not touch,
 * and an internal one, never block the save; every other stored key is kept.
 *
 * This file is the `test` the organizations `organization.account`
 * declaration names (`customFieldWrites`): it must mention the surface and
 * `not_open_for_input`.
 */

const SURFACE = 'organization.account';
const NOT_OPEN = 'not_open_for_input';
const PERMISSION = 'organizations.edit_custom_fields';
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const MEMBER = { b2b_session: 'stub-regular-user-session' };
const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions';
const URL = '/api/v1/organizations/mine/custom-fields';

/** Keys unique to this file, so another file's definitions never collide. */
const KEY = {
  industry: 'cfacc_industry',
  payer: 'cfacc_payer',
  segment: 'cfacc_segment',
  source: 'cfacc_source',
  risk: 'cfacc_risk',
} as const;

interface Field {
  key: string;
  valueType: string;
  required: boolean;
  label: string;
  options: Array<{ value: string; label: string }>;
  value: unknown;
  editable: boolean;
}
interface Refusal {
  field: string;
  code: string;
  message: string;
}

describe('GET / PATCH /api/v1/organizations/mine/custom-fields — organization.account', () => {
  let h: BackendServerHandle;
  let memberRoleId: string;
  const created: string[] = [];

  async function define(payload: Record<string, unknown>): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: DEFINITIONS_URL,
      ...ADMIN,
      payload: {
        entityType: 'organization',
        label: {},
        valueType: 'text',
        required: false,
        audience: 'customer',
        sortOrder: 0,
        config: {},
        carryTo: [],
        options: [],
        customerInput: [],
        ...payload,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    created.push((res.json().data as { id: string }).id);
  }

  async function storedBag(): Promise<Record<string, unknown>> {
    const rows = await h
      .em()
      .execute<Array<{ bag: Record<string, unknown> }>>(
        `select "custom_field_values" as "bag" from "organizations" where "id" = ?`,
        [TEST_ORGANIZATION_ID],
      );
    return rows[0]!.bag ?? {};
  }

  async function holding(permissions: readonly string[]): Promise<void> {
    await holdCustomRole(h.em(), {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_REGULAR_USER_ID,
      permissions,
    });
    dropOrganizationRoleCache(h, TEST_ORGANIZATION_ID);
  }

  function read(headers: Record<string, string> = {}) {
    return h.app.inject({ method: 'GET', url: URL, cookies: MEMBER, headers });
  }

  function patch(values: unknown, headers: Record<string, string> = {}) {
    return h.app.inject({ method: 'PATCH', url: URL, cookies: MEMBER, headers, payload: { values } });
  }

  function refusals(res: { statusCode: number; json: () => unknown }): Refusal[] {
    expect(res.statusCode).toBe(422);
    const body = res.json() as { error: { code: string; details: Refusal[] } };
    expect(body.error.code).toBe(ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID);
    return body.error.details;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedRoleScopingFixture(h.em());
    memberRoleId = await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member');

    await define({ key: KEY.industry, labelDefault: 'Industry', label: { pl: 'Branża' }, sortOrder: 1, customerInput: [SURFACE] });
    await define({ key: KEY.payer, labelDefault: 'Payer tax ID', required: true, sortOrder: 2, customerInput: [SURFACE] });
    await define({
      key: KEY.segment,
      labelDefault: 'Segment',
      valueType: 'select',
      sortOrder: 3,
      customerInput: [SURFACE],
      options: [{ value: 'a', labelDefault: 'A', label: {}, isDefault: false, sortOrder: 0 }],
    });
    // Shown to the buyer, open only at registration: readable, not editable here.
    await define({ key: KEY.source, labelDefault: 'Source', sortOrder: 4, customerInput: ['organization.register'] });
    // Internal and required: never answered, never judged on a buyer write.
    await define({ key: KEY.risk, labelDefault: 'Risk', audience: 'internal', required: true, sortOrder: 5 });

    await h.em().execute(
      `update "organizations" set "custom_field_values" = coalesce("custom_field_values", '{}'::jsonb) || ?::jsonb where "id" = ?`,
      [JSON.stringify({ [KEY.source]: 'trade fair', [KEY.risk]: 'low' }), TEST_ORGANIZATION_ID],
    );
  });

  afterAll(async () => {
    await assignOrganizationRole(h.em(), TEST_REGULAR_USER_ID, memberRoleId);
    for (const id of created) {
      await h.app.inject({ method: 'DELETE', url: `${DEFINITIONS_URL}/${id}`, ...ADMIN });
    }
    await h.em().execute(
      `update "organizations" set "custom_field_values" = "custom_field_values" - ?::text[] where "id" = ?`,
      [`{${Object.values(KEY).join(',')}}`, TEST_ORGANIZATION_ID],
    );
    await teardownBackendServer(h);
  });

  describe('the read', () => {
    it('refuses an anonymous caller', async () => {
      const res = await h.app.inject({ method: 'GET', url: URL });
      expect(res.statusCode).toBe(401);
    });

    it('answers every member the customer-audience fields with their values, none editable without the permission', async () => {
      await holding([]);
      const res = await read();
      expect(res.statusCode, res.body).toBe(200);
      const fields = (res.json() as { data: Field[] }).data.filter((f) => f.key.startsWith('cfacc_'));
      expect(fields.map((f) => f.key)).toEqual([KEY.industry, KEY.payer, KEY.segment, KEY.source]);
      expect(fields.find((f) => f.key === KEY.source)).toMatchObject({ value: 'trade fair', editable: false });
      expect(fields.find((f) => f.key === KEY.industry)).toMatchObject({ value: null, editable: false });
      expect(fields.find((f) => f.key === KEY.segment)?.options).toEqual([{ value: 'a', label: 'A' }]);
      expect(res.body).not.toContain(KEY.risk);
      expect(res.body).not.toContain('"low"');
    });

    it('marks the fields open on organization.account editable for a member holding the permission', async () => {
      await holding([PERMISSION]);
      const fields = ((await read()).json() as { data: Field[] }).data.filter((f) => f.key.startsWith('cfacc_'));
      expect(Object.fromEntries(fields.map((f) => [f.key, f.editable]))).toEqual({
        [KEY.industry]: true,
        [KEY.payer]: true,
        [KEY.segment]: true,
        [KEY.source]: false,
      });
    });

    it('answers labels in the request language', async () => {
      const fields = ((await read({ 'accept-language': 'pl' })).json() as { data: Field[] }).data;
      expect(fields.find((f) => f.key === KEY.industry)?.label).toBe('Branża');
    });
  });

  describe('the edit', () => {
    it('refuses a member whose role lacks the permission, naming it', async () => {
      await holding([]);
      const res = await patch({ [KEY.industry]: 'retail' });
      expect(res.statusCode).toBe(403);
      const body = res.json() as { error: { code: string; details?: { permission?: string } } };
      expect(body.error.code).toBe(ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED);
      expect(body.error.details?.permission).toBe(PERMISSION);
      expect((await storedBag())[KEY.industry]).toBeUndefined();
    });

    it('refuses a body without values', async () => {
      await holding([PERMISSION]);
      const res = await h.app.inject({ method: 'PATCH', url: URL, cookies: MEMBER, payload: {} });
      expect(res.statusCode).toBe(400);
    });

    it('writes an open field, keeps every other stored key, and does not judge an untouched required or internal field', async () => {
      await holding([PERMISSION]);
      const res = await patch({ [KEY.industry]: '  retail  ', [KEY.segment]: 'a' });
      expect(res.statusCode, res.body).toBe(200);
      const fields = (res.json() as { data: Field[] }).data;
      expect(fields.find((f) => f.key === KEY.industry)).toMatchObject({ value: 'retail', editable: true });

      const bag = await storedBag();
      expect(bag).toMatchObject({ [KEY.industry]: 'retail', [KEY.segment]: 'a', [KEY.source]: 'trade fair', [KEY.risk]: 'low' });
      expect(bag[KEY.payer]).toBeUndefined();
    });

    it('audits the write as organization.set_custom_field_values with the customer as the actor', async () => {
      const entries = await h.em().find(
        AuditLogEntry,
        { action: 'organization.set_custom_field_values', objectId: TEST_ORGANIZATION_ID },
        { orderBy: { actedAt: 'desc' }, limit: 1 },
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]!.actorCustomerAccountId).toBe(TEST_REGULAR_USER_ID);
      expect(entries[0]!.actorAdminUserId ?? null).toBeNull();
    });

    it(`refuses a key not open on ${SURFACE} with ${NOT_OPEN}, naming it, and writes nothing`, async () => {
      await holding([PERMISSION]);
      const before = await storedBag();
      const errors = refusals(
        await patch({ [KEY.industry]: 'wholesale', [KEY.source]: 'web', [KEY.risk]: 'high', nonsense: 'x' }),
      );
      expect(errors.map((e) => [e.field, e.code])).toEqual([
        [KEY.source, NOT_OPEN],
        [KEY.risk, NOT_OPEN],
        ['nonsense', NOT_OPEN],
      ]);
      for (const error of errors) expect(error.message).not.toContain(error.field);
      expect(await storedBag()).toEqual(before);
    });

    it('refuses an empty value for a required field, and a value of the wrong shape', async () => {
      const errors = refusals(await patch({ [KEY.payer]: '   ', [KEY.segment]: 'zzz' }));
      expect(errors.map((e) => [e.field, e.code])).toEqual([
        [KEY.payer, 'missing_required'],
        [KEY.segment, 'unknown_option'],
      ]);
    });

    it('words its refusals in the request language', async () => {
      const [error] = refusals(await patch({ [KEY.payer]: '' }, { 'accept-language': 'pl' }));
      expect(error?.message).not.toBe('This field is required.');
    });

    it('clears an optional field on an empty value', async () => {
      const res = await patch({ [KEY.segment]: null });
      expect(res.statusCode, res.body).toBe(200);
      expect((await storedBag())[KEY.segment]).toBeUndefined();
    });
  });

  describe('the predefined roles — an existing Organization, no custom role', () => {
    async function as(kind: 'administrator' | 'member'): Promise<void> {
      await assignOrganizationRole(h.em(), TEST_REGULAR_USER_ID, await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, kind));
      dropOrganizationRoleCache(h, TEST_ORGANIZATION_ID);
    }

    it('lets an Administrator edit', async () => {
      await as('administrator');
      const fields = ((await read()).json() as { data: Field[] }).data;
      expect(fields.find((f) => f.key === KEY.industry)?.editable).toBe(true);
      const res = await patch({ [KEY.industry]: 'distribution' });
      expect(res.statusCode, res.body).toBe(200);
      expect((await storedBag())[KEY.industry]).toBe('distribution');
    });

    it('refuses a Member, who still reads the fields', async () => {
      await as('member');
      const fields = ((await read()).json() as { data: Field[] }).data;
      expect(fields.find((f) => f.key === KEY.industry)).toMatchObject({ value: 'distribution', editable: false });
      const res = await patch({ [KEY.industry]: 'retail' });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED);
      expect((await storedBag())[KEY.industry]).toBe('distribution');
    });
  });
});
