import { asValue } from 'awilix';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminOrganizationDetailSchema, adminOrganizationListResponseSchema } from '@endora-commerce/contracts';
import { hashPassword } from '@endora-commerce/platform/kernel';
import type { SchemaExtensionReads } from '@endora-commerce/platform/kernel';

import { deploymentDatabase, type DeploymentDatabase } from '../../helpers/deployment-database.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { AdminUser, Organization } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2112 (spec 178 D2, issue #2078) — a deployment's D2 column extension
 * guarded by `readPermission`, read over HTTP with real roles. The loader path
 * of the same guard is `admin-organization-extensions.contract.test.ts`'s.
 *
 * The `example` deployment's `overlay_notes_fixture` adds one column to
 * `organizations` and serves it on the admin reads (`adminReads: true`) only to
 * an administrator holding `overlay_notes_fixture:read`. Nothing is wired by
 * hand: the composition's own reads service answers, over the column the
 * deployment's generated step added, asking the real `admin_roles` checker.
 *
 * The column exists only in the deployment's own schema, so the file runs on
 * the deployment's template (`deploymentDatabase`, FR-039) with the deployment
 * selected in-process before the server opens its ORM, as
 * `test/integration/overlay/overlay-notes-fixture-off-state.test.ts` does; the
 * run's bare-core database has no such column. A test file is its own fork, so
 * nothing leaks.
 *
 * The reads service is wrapped only to record the queries run on the entity
 * manager it is handed, so "no column query" is a fact about what was asked of
 * the database rather than about the response.
 */

const DEPLOYMENT = 'example';
const MODULE_ID = 'overlay_notes_fixture';
const LAST_NOTE_AT = '2026-12-01T10:00:00.000Z';
const HOLDER = '00000000-0000-4000-8000-000000211201';
const LACKER = '00000000-0000-4000-8000-000000211202';
const HOLDER_SESSION = { b2b_session: 'stub-2112-column-holder-session' };
const LACKER_SESSION = { b2b_session: 'stub-2112-column-lacker-session' };
const SESSION = { b2b_session: 'stub-admin-session' };

let database: DeploymentDatabase;
let h: BackendServerHandle;
const restore: Record<string, string | undefined> = {};
const stamp = Date.now().toString().slice(-8);
let withValue: string;
let withoutValue: string;
/** The entity-manager methods the reads service called, per request. */
const queried: string[] = [];

beforeAll(async () => {
  database = await deploymentDatabase(DEPLOYMENT);
  for (const name of ['DEPLOYMENT', 'DATABASE_URL']) restore[name] = process.env[name];
  process.env['DEPLOYMENT'] = DEPLOYMENT;
  process.env['DATABASE_URL'] = database.url;
  h = await setupBackendServer({ deployment: DEPLOYMENT });

  const em = h.em();
  for (const [code, id, email, permissions] of [
    ['org_column_lacker_2112', LACKER, `org-column-lacker-2112-${stamp}@example.test`, ['customers:read']],
    ['org_column_holder_2112', HOLDER, `org-column-holder-2112-${stamp}@example.test`, ['customers:read', 'overlay_notes_fixture:read']],
  ] as const) {
    const role = await h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/admin-roles/${code}`,
      cookies: SESSION,
      payload: { code, name: code, permissions: [...permissions] },
    });
    expect(role.statusCode, role.body).toBe(200);
    em.create(AdminUser, {
      id,
      email,
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Column',
      lastName: 'Permission',
      adminRoleId: (role.json() as { data: { id: string } }).data.id,
      status: 'active',
    });
  }
  ADMIN_COOKIES[HOLDER_SESSION.b2b_session] = { adminUserId: HOLDER };
  ADMIN_COOKIES[LACKER_SESSION.b2b_session] = { adminUserId: LACKER };

  const ids: string[] = [];
  for (const label of ['with', 'without']) {
    const org = em.create(Organization, {
      name: `Guarded Column ${stamp} ${label}`,
      taxId: `PL2112C${stamp}${label === 'with' ? 1 : 2}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Kolumnowa 2', city: 'Warszawa', postalCode: '00-211', country: 'PL' },
    });
    em.persist(org);
    ids.push(org.id);
  }
  await em.flush();
  [withValue, withoutValue] = ids as [string, string];
  await h.orm.em
    .getConnection()
    .execute(`update "organizations" set "x_overlay_notes_fixture_last_note_at" = ? where "id" = ?`, [LAST_NOTE_AT, withValue]);
}, 180_000);

afterAll(async () => {
  delete ADMIN_COOKIES[HOLDER_SESSION.b2b_session];
  delete ADMIN_COOKIES[LACKER_SESSION.b2b_session];
  if (h) await teardownBackendServer(h);
  for (const [name, value] of Object.entries(restore)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await database?.drop();
});

const as = (cookies: Record<string, string>, url: string) => h.app.inject({ method: 'GET', url, cookies });
const detailUrl = (id: string): string => `/api/v1/admin/organizations/${id}?extensions=${MODULE_ID}`;
const listUrl = `/api/v1/admin/organizations?q=${encodeURIComponent(`Guarded Column ${stamp}`)}&pageSize=50&extensions=${MODULE_ID}`;

/** The kernel's own reads service, recording every query method called on the entity manager it is handed. */
async function recorded<T>(run: () => Promise<T>): Promise<T> {
  const kernel = h.container.resolve<SchemaExtensionReads>('schemaExtensionReads');
  const recording: SchemaExtensionReads = {
    attach: (em, host, records, requested) =>
      kernel.attach(
        new Proxy(em, {
          get(target, property, receiver) {
            const value = Reflect.get(target, property, receiver) as unknown;
            if (typeof value !== 'function') return value;
            return (...args: unknown[]) => {
              if (typeof property === 'string' && /^(find|findOne|findAndCount|count|execute)/.test(property)) {
                queried.push(property);
              }
              return (value as (...a: unknown[]) => unknown).apply(target, args);
            };
          },
        }),
        host,
        records,
        requested,
      ),
  };
  queried.length = 0;
  h.container.register({ schemaExtensionReads: asValue(recording) });
  try {
    return await run();
  } finally {
    h.container.register({ schemaExtensionReads: asValue(kernel) });
  }
}

describe('GET /api/v1/admin/organizations/:id?extensions= — a deployment column guarded by readPermission (#2112)', () => {
  it('serves the column to an administrator who holds the permission, with one column query', async () => {
    const res = await recorded(() => as(HOLDER_SESSION, detailUrl(withValue)));
    expect(res.statusCode, res.body).toBe(200);
    expect(adminOrganizationDetailSchema.parse(res.json().data).extensions).toEqual({
      [MODULE_ID]: { lastNoteAt: LAST_NOTE_AT },
    });
    expect(queried).toEqual(['find']);
  });

  it('omits the key for an administrator who lacks it, still reads the record, and runs no column query', async () => {
    const res = await recorded(() => as(LACKER_SESSION, detailUrl(withValue)));
    expect(res.statusCode, res.body).toBe(200);
    const detail = adminOrganizationDetailSchema.parse(res.json().data);
    expect(detail.id).toBe(withValue);
    expect(detail.name).toBe(`Guarded Column ${stamp} with`);
    expect(res.json().data.extensions).toStrictEqual({});
    expect(res.body).not.toContain(LAST_NOTE_AT);
    expect(queried).toEqual([]);
  });

  it('omits the key for the holder too while the module is off, and runs no column query', async () => {
    const res = await withModuleOff(MODULE_ID, 'deactivated', () => recorded(() => as(HOLDER_SESSION, detailUrl(withValue))));
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.extensions).toStrictEqual({});
    expect(queried).toEqual([]);
  });
});

describe('GET /api/v1/admin/organizations?extensions= — a deployment column guarded by readPermission (#2112)', () => {
  it('serves the column on every record to the holder, with one column query for the page', async () => {
    const res = await recorded(() => as(HOLDER_SESSION, listUrl));
    expect(res.statusCode, res.body).toBe(200);
    const byId = new Map(adminOrganizationListResponseSchema.parse(res.json()).data.map((record) => [record.id, record.extensions]));
    expect(byId.get(withValue)).toEqual({ [MODULE_ID]: { lastNoteAt: LAST_NOTE_AT } });
    expect(byId.get(withoutValue)).toEqual({ [MODULE_ID]: { lastNoteAt: null } });
    expect(queried).toEqual(['find']);
  });

  it('omits the key on every record for the administrator who lacks it, and runs no column query', async () => {
    const res = await recorded(() => as(LACKER_SESSION, listUrl));
    expect(res.statusCode, res.body).toBe(200);
    const records = adminOrganizationListResponseSchema.parse(res.json()).data;
    expect(records.map((record) => record.id).sort()).toEqual([withValue, withoutValue].sort());
    for (const record of records) expect(record.extensions).toEqual({});
    expect(queried).toEqual([]);
  });
});
