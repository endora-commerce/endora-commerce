import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { AuditLogEntry, hashPassword } from '@endora-commerce/platform/kernel';
import { ERROR_CODES, type AdminOrganizationAddress } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Address, AdminRole, AdminUser, Organization, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #1294 — an administrator writes an Organization's address book:
 * `POST`, `PATCH` and `DELETE /api/v1/admin/organizations/:id/addresses`.
 *
 * The routes run the Commands the buyer's routes run, so what is held here is what the admin side
 * adds: who may write, for which Organization, what the entry names, and what a second editor is
 * told.
 */
const PLATFORM = 'stub-admin-session';
const stamp = Date.now().toString().slice(-8);
const READER = `stub-1294-reader-${stamp}`;
const REP = `stub-1294-rep-${stamp}`;

let h: BackendServerHandle;
const organizations: string[] = [];
let orgId: string;
let otherOrgId: string;
/** Assigned to another sales representative than {@link REP}. */
let foreignOrgId: string;
let personalOrgId: string;

const url = (organizationId: string, addressId?: string): string =>
  `/api/v1/admin/organizations/${organizationId}/addresses${addressId ? `/${addressId}` : ''}`;
const send = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, payload?: Record<string, unknown>, session = PLATFORM) =>
  h.app.inject({ method, url: path, cookies: { b2b_session: session }, ...(payload ? { payload } : {}) });
const body = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'delivery',
  recipientName: 'A1294-NAME',
  street: 'A1294-STREET 1',
  city: 'Kraków',
  postalCode: '30-001',
  country: 'PL',
  phone: '+48129412941',
  ...over,
});
async function add(over: Record<string, unknown> = {}, organizationId = orgId): Promise<AdminOrganizationAddress> {
  const res = await send('POST', url(organizationId), body(over));
  expect(res.statusCode, res.body).toBe(201);
  return (res.json() as { data: AdminOrganizationAddress }).data;
}
async function list(organizationId = orgId): Promise<AdminOrganizationAddress[]> {
  const res = await send('GET', url(organizationId));
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { data: AdminOrganizationAddress[] }).data;
}
const entries = (addressId: string) => h.em().fork().find(AuditLogEntry, { objectType: 'address', objectId: addressId });
const stored = (id: string) => h.em().fork().findOneOrFail(Address, { id });
const codeOf = (res: { json: () => unknown }): string => (res.json() as { error: { code: string } }).error.code;

let roleIds: string[] = [];

beforeAll(async () => {
  h = await setupBackendServer();
  const em = h.em().fork();
  const org = (label: string, isPersonal = false): Organization => {
    const row = em.create(Organization, {
      id: randomUUID(),
      name: `A1294 ${label} ${stamp}`,
      ...(isPersonal ? { isPersonal: true } : { taxId: `PL1294${label.slice(0, 1).toUpperCase()}${stamp}` }),
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Kraków', postalCode: '30-001', country: 'PL' },
    } as never) as unknown as Organization;
    organizations.push(row.id);
    return row;
  };
  const rows = [org('own'), org('another'), org('foreign'), org('personal', true)] as const;
  await em.flush();
  [orgId, otherOrgId, foreignOrgId, personalOrgId] = rows.map((row) => row.id) as [string, string, string, string];

  const reader = em.create(AdminRole, { code: `reader_1294_${stamp}`, name: 'Reader 1294', permissions: ['customers:read'] });
  const existing = await em.findOne(AdminRole, { code: 'sales_representative' });
  const repRole = existing ?? em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: [] });
  // The shared role is put back in `afterAll`.
  repPermissionsBefore = existing ? [...existing.permissions] : null;
  repRole.permissions = Array.from(new Set([...repRole.permissions, 'customers:read', 'customers:manage']));
  await em.flush();
  roleIds = [reader.id, ...(existing ? [] : [repRole.id])];
  repRoleId = repRole.id;
  const passwordHash = await hashPassword('Unused!123456');
  const admin = (label: string, adminRoleId: string): AdminUser =>
    em.create(AdminUser, { email: `a1294-${label}-${stamp}@example.test`, passwordHash, adminRoleId, firstName: 'A1294', lastName: label } as never) as unknown as AdminUser;
  const users = [admin('reader', reader.id), admin('rep', repRole.id), admin('other-rep', repRole.id)] as const;
  await em.flush();
  userIds = users.map((user) => user.id);
  ADMIN_COOKIES[READER] = { adminUserId: users[0].id };
  ADMIN_COOKIES[REP] = { adminUserId: users[1].id };
  em.create(OrganizationSalesRepAssignment, { organizationId: foreignOrgId, adminUserId: users[2].id } as never);
  await em.flush();
}, 180_000);

let repPermissionsBefore: string[] | null = null;
let repRoleId = '';
let userIds: string[] = [];

afterAll(async () => {
  delete ADMIN_COOKIES[READER];
  delete ADMIN_COOKIES[REP];
  if (h) {
    const em = h.em().fork();
    if (repPermissionsBefore) await em.nativeUpdate(AdminRole, { id: repRoleId }, { permissions: repPermissionsBefore });
    await em.nativeDelete(OrganizationSalesRepAssignment, { organizationId: { $in: organizations } });
    await em.nativeDelete(Address, { organizationId: { $in: organizations } });
    await em.nativeDelete(Organization, { id: { $in: organizations } });
    await em.nativeDelete(AdminUser, { id: { $in: userIds } });
    await em.nativeDelete(AdminRole, { id: { $in: roleIds } });
  }
  await teardownBackendServer(h);
});

describe('who may write (#1294)', () => {
  it('an administrator with customers:read reads the addresses and may write none', async () => {
    const address = await add();
    expect((await send('GET', url(orgId), undefined, READER)).statusCode).toBe(200);
    for (const res of [
      await send('POST', url(orgId), body(), READER),
      await send('PATCH', url(orgId, address.id), { city: 'Gdynia' }, READER),
      await send('DELETE', url(orgId, address.id), undefined, READER),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
    }
    expect((await stored(address.id)).city).toBe('Kraków');
    expect((await entries(address.id)).map((row) => row.action)).toEqual(['address.create']);
  });

  it('a sales representative writes for an organization in reach and gets 404 for another one’s', async () => {
    const own = await send('POST', url(orgId), body(), REP);
    expect(own.statusCode, own.body).toBe(201);
    const foreign = await add({}, foreignOrgId);
    for (const res of [
      await send('GET', url(foreignOrgId), undefined, REP),
      await send('POST', url(foreignOrgId), body(), REP),
      await send('PATCH', url(foreignOrgId, foreign.id), { city: 'Gdynia' }, REP),
      await send('DELETE', url(foreignOrgId, foreign.id), undefined, REP),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
    }
    expect((await list(foreignOrgId)).map((row) => row.city)).toEqual(['Kraków']);
  });

  it('an address of another organization answers 404 under this one and is not changed', async () => {
    const other = await add({}, otherOrgId);
    const patched = await send('PATCH', url(orgId, other.id), { city: 'Gdynia' });
    const removed = await send('DELETE', url(orgId, other.id));
    expect([patched.statusCode, removed.statusCode]).toEqual([404, 404]);
    expect(await stored(other.id)).toMatchObject({ city: 'Kraków' });
    expect((await stored(other.id)).deletedAt ?? null).toBeNull();
  });

  it('a personal organization’s book is edited by the same rule', async () => {
    const address = await add({}, personalOrgId);
    expect((await list(personalOrgId)).map((row) => row.id)).toEqual([address.id]);
  });
});

describe('what a write does', () => {
  it('records one entry per write, naming the administrator and no value', async () => {
    const address = await add();
    expect((await send('PATCH', url(orgId, address.id), { street: 'A1294-STREET 2' })).statusCode).toBe(200);
    expect((await send('DELETE', url(orgId, address.id))).statusCode).toBe(204);
    const rows = await entries(address.id);
    expect(rows.map((row) => row.action).sort()).toEqual(['address.create', 'address.delete', 'address.update']);
    for (const row of rows) {
      expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
      expect(row.actorCustomerAccountId ?? null).toBeNull();
    }
    const recorded = JSON.stringify(rows.map((row) => [row.stateBefore, row.stateAfter]));
    for (const sentinel of ['A1294', '129412941', orgId]) expect(recorded).not.toContain(sentinel);
    expect((await list()).map((row) => row.id)).not.toContain(address.id);
  });

  it('a new default takes the flag from the old one, of the same kind only', async () => {
    const first = await add({ isDefault: true });
    const billing = await add({ kind: 'billing', isDefault: true });
    const second = await add();
    const res = await send('PATCH', url(orgId, second.id), { isDefault: true, expectedUpdatedAt: second.updatedAt });
    expect(res.statusCode, res.body).toBe(200);
    const defaults = (await list()).filter((row) => row.isDefault).map((row) => row.id);
    expect(defaults.sort()).toEqual([billing.id, second.id].sort());
    expect(defaults).not.toContain(first.id);
  });

  it('removing the default makes no other address the default', async () => {
    const [only] = [await add({ isDefault: true }, otherOrgId)];
    await add({}, otherOrgId);
    expect((await send('DELETE', url(otherOrgId, only!.id))).statusCode).toBe(204);
    expect((await list(otherOrgId)).filter((row) => row.kind === 'delivery' && row.isDefault)).toEqual([]);
  });

  it('refuses a country the dictionary does not hold, a field left empty and a change of kind, writing nothing', async () => {
    const address = await add();
    const country = await send('PATCH', url(orgId, address.id), { country: 'ZZ' });
    expect(country.statusCode, country.body).toBe(409);
    for (const payload of [{ street: '' }, { kind: 'billing' }]) {
      const res = await send('PATCH', url(orgId, address.id), payload);
      expect(res.statusCode, res.body).toBe(400);
    }
    expect(await stored(address.id)).toMatchObject({ country: 'PL', kind: 'delivery', street: 'A1294-STREET 1' });
    expect((await entries(address.id)).map((row) => row.action)).toEqual(['address.create']);
  });

  it('removes the phone number with null', async () => {
    const address = await add();
    const res = await send('PATCH', url(orgId, address.id), { phone: null });
    expect(res.statusCode, res.body).toBe(200);
    expect((await stored(address.id)).phone ?? null).toBeNull();
  });
});

describe('a second editor', () => {
  it('is refused 409 when the address was changed since it was read, and nothing is written', async () => {
    const read = await add();
    const first = await send('PATCH', url(orgId, read.id), { city: 'Gdynia', expectedUpdatedAt: read.updatedAt });
    expect(first.statusCode, first.body).toBe(200);
    const second = await send('PATCH', url(orgId, read.id), { city: 'Sopot', expectedUpdatedAt: read.updatedAt });
    expect(second.statusCode, second.body).toBe(409);
    expect(codeOf(second)).toBe(ERROR_CODES.VERSION_CONFLICT);
    expect((await stored(read.id)).city).toBe('Gdynia');
    // The version the first one was answered is the current one.
    const { updatedAt } = (first.json() as { data: AdminOrganizationAddress }).data;
    expect((await send('PATCH', url(orgId, read.id), { city: 'Sopot', expectedUpdatedAt: updatedAt })).statusCode).toBe(200);
  });

  it('of two saves at the same moment, one is written and the other refused', async () => {
    const read = await add();
    const both = await Promise.all(
      ['Gdynia', 'Sopot'].map((city) => send('PATCH', url(orgId, read.id), { city, expectedUpdatedAt: read.updatedAt })),
    );
    expect(both.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const saved = both.find((res) => res.statusCode === 200)!.json() as { data: AdminOrganizationAddress };
    expect((await stored(read.id)).city).toBe(saved.data.city);
  });

  it('is not refused because another address became the default meanwhile', async () => {
    const former = await add({ isDefault: true });
    await add({ isDefault: true });
    const res = await send('PATCH', url(orgId, former.id), { city: 'Sopot', expectedUpdatedAt: former.updatedAt });
    expect(res.statusCode, res.body).toBe(200);
    // And the save does not take the default back.
    expect((res.json() as { data: AdminOrganizationAddress }).data).toMatchObject({ city: 'Sopot', isDefault: false });
  });
});
