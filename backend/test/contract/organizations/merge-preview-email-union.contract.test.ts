import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { organizationMergePreviewResponseSchema, type OrganizationMergePreview } from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';

import {
  FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
  manifest as fixtureManifest,
} from '../../../src/apps/example/modules/form_extension_fixture/manifest.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { mergeSql } from '../../helpers/organization-merge-conformance.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import type { BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN, FIXTURE, bootOnDeploymentDatabase, setActive, type FixtureServer } from '../../integration/overlay/form-extension-fixture-harness.js';

/**
 * Issue #2169 (follow-up to #2094, `specs/193-admin-form-extensions/` T107):
 * the order-confirmation e-mails are never a choice — the start always writes
 * the union of both lists — so the merge preview says, beside its offered
 * fields, whether the requesting administrator may change them, when the union
 * changes the survivor's list. The answer is the field set's effective
 * `writePermission` on `orderConfirmationEmails`, asked of the composed
 * `admin_roles` as the start's field-rule check asks it; the start's `403` stays
 * the control.
 *
 * **The guard is set up here, not in the fixture.** The `example` deployment's
 * `form_extension_fixture` guards `vatStatus` only; a guard on the recipients
 * in its manifest would change what its other files assert (the form-extensions
 * listing among them). So this file adds `writePermission` to the fixture's own
 * `orderConfirmationEmails` override before the server composes it. Vitest
 * gives every file a fresh fork (`vitest.shared.ts`), so the change is this
 * file's alone.
 */
const recipients = fixtureManifest.formOverrides?.find((override) => override.target === 'organization.orderConfirmationEmails');
if (recipients === undefined) throw new Error('form_extension_fixture no longer overrides organization.orderConfirmationEmails');
// Undone in afterAll: the guard is this file's alone, even within its own fork.
const recipientsBefore = { ...recipients };
Object.assign(recipients, { writePermission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION });

const HOLDER = '00000000-0000-4000-8000-000000216901';
const NON_HOLDER = '00000000-0000-4000-8000-000000216902';
const HOLDER_SESSION = { b2b_session: 'stub-2169-holder-session' };
const NON_HOLDER_SESSION = { b2b_session: 'stub-2169-non-holder-session' };
const stamp = Date.now().toString().slice(-8);

let server: FixtureServer;
let h: BackendServerHandle;

const sql = <T = unknown>(statement: string, params: unknown[] = []) => mergeSql<T>(h, statement, params);

/** A live company Organization with these recipients, written straight to its table. */
async function company(name: string, emails: readonly string[]): Promise<string> {
  const id = randomUUID();
  await sql(
    `insert into "organizations"
       ("id","name","tax_id","status","vat_status","is_personal","registered_address","path",
        "custom_field_values","order_confirmation_emails","created_at","updated_at")
     values (?, ?, ?, 'active', 'vat_payer', false,
             '{"street":"ul. Prosta 1","city":"Łódź","postalCode":"90-001","country":"PL"}'::jsonb,
             ?, '{}'::jsonb, ?::jsonb, now(), now())`,
    [id, name, `EU${randomUUID().replace(/-/g, '').slice(0, 14).toUpperCase()}`, `/${id}/`, JSON.stringify(emails)],
  );
  return id;
}

async function previewAs(cookies: Record<string, string>, survivorId: string, loserId: string): Promise<OrganizationMergePreview> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/api/v1/admin/organizations/${survivorId}/merge-preview`,
    cookies,
    payload: { loserId },
  });
  expect(res.statusCode, res.body).toBe(200);
  const preview = organizationMergePreviewResponseSchema.parse(res.json()).data;
  expect(preview.refusals).toEqual([]);
  return preview;
}

const startAs = (cookies: Record<string, string>, survivorId: string, loserId: string) =>
  h.app.inject({
    method: 'POST',
    url: `/api/v1/admin/organizations/${survivorId}/merges`,
    cookies,
    payload: { loserId, acknowledgeIrreversible: true },
  });

const emailsOf = async (id: string): Promise<string[]> =>
  (await sql<Array<{ order_confirmation_emails: string[] }>>(`select "order_confirmation_emails" from "organizations" where "id" = ?`, [id]))[0]!
    .order_confirmation_emails;

beforeAll(async () => {
  server = await bootOnDeploymentDatabase();
  h = server.h;
  await setActive(h, FIXTURE, true);

  // Two administrators who may both merge; only one holds the guard's code.
  const em = h.em().fork();
  for (const [code, id, permissions] of [
    ['org_merge_recipients_2169', HOLDER, ['customers:read', 'organizations:merge', FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION]],
    ['org_merge_2169', NON_HOLDER, ['customers:read', 'organizations:merge']],
  ] as const) {
    const role = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/admin-roles/${code}`,
      cookies: ADMIN,
      payload: { code, name: code, permissions: [...permissions] },
    });
    expect(role.statusCode, role.body).toBe(200);
    em.create(AdminUser, {
      id,
      email: `${code}-${stamp}@example.test`,
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Merge',
      lastName: 'Recipients',
      adminRoleId: (role.json() as { data: { id: string } }).data.id,
      status: 'active',
    });
  }
  await em.flush();
  ADMIN_COOKIES[HOLDER_SESSION.b2b_session] = { adminUserId: HOLDER };
  ADMIN_COOKIES[NON_HOLDER_SESSION.b2b_session] = { adminUserId: NON_HOLDER };
}, 180_000);

afterAll(async () => {
  delete ADMIN_COOKIES[HOLDER_SESSION.b2b_session];
  delete ADMIN_COOKIES[NON_HOLDER_SESSION.b2b_session];
  await server?.close();
  for (const key of Object.keys(recipients) as (keyof typeof recipients)[]) {
    if (!(key in recipientsBefore)) delete recipients[key];
  }
  Object.assign(recipients, recipientsBefore);
});

describe('the merge preview judges the order-confirmation e-mail union (#2169)', () => {
  it('reports the union writable for an administrator who holds the code', async () => {
    const survivorId = await company(`Union holder survivor ${stamp}`, ['orders@survivor.test']);
    const loserId = await company(`Union holder duplicate ${stamp}`, ['orders@duplicate.test']);
    expect((await previewAs(HOLDER_SESSION, survivorId, loserId)).orderConfirmationEmails).toEqual({ writable: true });
  });

  it('reports it not writable, naming the permission, for one who lacks it — and the start still refuses 403', async () => {
    const survivorId = await company(`Union non-holder survivor ${stamp}`, ['orders@survivor.test']);
    const loserId = await company(`Union non-holder duplicate ${stamp}`, ['orders@duplicate.test']);
    expect((await previewAs(NON_HOLDER_SESSION, survivorId, loserId)).orderConfirmationEmails).toEqual({
      writable: false,
      permission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION,
    });

    // The preview is never the control: the start answers exactly as before.
    const refused = await startAs(NON_HOLDER_SESSION, survivorId, loserId);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json().error).toMatchObject({
      code: 'FIELD_WRITE_FORBIDDEN',
      details: [expect.objectContaining({ path: 'orderConfirmationEmails', permission: FORM_EXTENSION_FIXTURE_IDENTITY_PERMISSION })],
    });
    expect(await emailsOf(survivorId)).toEqual(['orders@survivor.test']);
  });

  it('sends nothing about the union when it leaves the survivor’s list as it was, and the start agrees', async () => {
    const survivorId = await company(`Union unchanged survivor ${stamp}`, ['orders@survivor.test', 'ops@survivor.test']);
    const loserId = await company(`Union unchanged duplicate ${stamp}`, ['ORDERS@survivor.test']);
    const preview = await previewAs(NON_HOLDER_SESSION, survivorId, loserId);
    expect(preview).not.toHaveProperty('orderConfirmationEmails');

    const started = await startAs(NON_HOLDER_SESSION, survivorId, loserId);
    expect(started.statusCode, started.body).toBe(202);
  });
});
