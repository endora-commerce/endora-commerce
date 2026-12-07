import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomerAccountCommandPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ApiKey, CustomerAccount } from '../../helpers/package-entities.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { moveAccountToOrganization, predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { withModuleOff } from '../../helpers/off-state.js';

/**
 * A distributor key acts as the customer account it is bound to, so it works
 * only while that account does.
 *
 * - While the bound account is blocked, deleted or anonymised, the key is
 *   refused with the very 401 a revoked key gets: same status, same body, so
 *   the answer does not say why.
 * - Blocking, deleting, removing the member from its organisation and
 *   anonymising revoke the account's active keys. Unblocking or restoring the
 *   account does not bring them back: a new key has to be issued.
 * - The refusal does not depend on that revocation: an account withdrawn while
 *   `api_keys` was switched off is refused once the module is back.
 * - The key acts for the organization it was bound to, so an account that now
 *   belongs to another organization makes the key answer as a revoked one too.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };

interface ErrorBody {
  error: { code: string; message: string; requestId?: string; details?: unknown };
}

describe('a key bound to a withdrawn customer account stops working', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let memberRoleId: string;
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.salesChannels.resolver.getSystemDefault()).id;
    memberRoleId = await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member');
  }, 60_000);

  afterAll(async () => {
    if (h) {
      const em = h.em().fork();
      await em.nativeDelete(ApiKey, { customerAccountId: { $in: created } });
      await em.nativeDelete(CustomerAccount, { id: { $in: created } });
    }
    await teardownBackendServer(h);
  });

  const commands = (): CustomerAccountCommandPort =>
    (h.container.cradle as unknown as { customerAccountCommandPort: CustomerAccountCommandPort })
      .customerAccountCommandPort;

  async function seedAccount(label: string): Promise<string> {
    const id = randomUUID();
    const em = h.em().fork();
    em.create(CustomerAccount, {
      id,
      organizationId: TEST_ORGANIZATION_ID,
      organizationRoleId: memberRoleId,
      email: `withdrawn-${label}-${id.slice(0, 8)}@example.com`,
      passwordHash: 'x',
      firstName: 'Service',
      lastName: label,
      emailVerifiedAt: new Date(),
    });
    await em.flush();
    created.push(id);
    return id;
  }

  async function mint(customerAccountId: string): Promise<{ id: string; token: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: `withdrawn ${randomUUID().slice(0, 8)}`,
        scopes: ['orders:read'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId, customerAccountId },
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const data = (res.json() as { data: { apiKey: { id: string }; bearerToken: string } }).data;
    return { id: data.apiKey.id, token: data.bearerToken };
  }

  const listOrders = (token: string) =>
    h.app.inject({
      method: 'GET',
      url: '/api/v1/external/orders',
      headers: { authorization: `Bearer ${token}` },
    });

  async function admin(method: 'POST' | 'DELETE', url: string): Promise<void> {
    const res = await h.app.inject({ method, url, cookies: ADMIN, ...(method === 'POST' ? { payload: {} } : {}) });
    expect([200, 204], `${method} ${url}: ${res.statusCode} ${res.body}`).toContain(res.statusCode);
  }

  /** A 401's body with the per-request id taken out, which is the only part two answers may differ in. */
  function refusal(res: { statusCode: number; body: string }): string {
    expect(res.statusCode, res.body).toBe(401);
    const body = JSON.parse(res.body) as ErrorBody;
    delete body.error.requestId;
    return JSON.stringify(body);
  }

  /** The answer to a key an administrator revoked by hand. */
  async function revokedKeyRefusal(): Promise<string> {
    const key = await mint(await seedAccount('revoked-control'));
    await admin('DELETE', `/api/v1/admin/api-keys/${key.id}`);
    return refusal(await listOrders(key.token));
  }

  async function keyRow(id: string): Promise<{ status: string; revokedAt?: Date | null }> {
    return h.em().fork().findOneOrFail(ApiKey, { id });
  }

  async function expectRevoked(id: string): Promise<void> {
    const row = await keyRow(id);
    expect(row.status).toBe('revoked');
    expect(row.revokedAt).toBeInstanceOf(Date);
  }

  it('answers a blocked account’s key exactly as a revoked key, and unblocking does not revive it', async () => {
    const expected = await revokedKeyRefusal();
    const account = await seedAccount('blocked');
    const key = await mint(account);
    expect((await listOrders(key.token)).statusCode).toBe(200);

    await admin('POST', `/api/v1/admin/customers/${account}/block`);
    expect(refusal(await listOrders(key.token))).toBe(expected);
    await expectRevoked(key.id);

    await admin('POST', `/api/v1/admin/customers/${account}/unblock`);
    expect(refusal(await listOrders(key.token))).toBe(expected);
    await expectRevoked(key.id);
  });

  it('revokes the key when the account is deleted, and restoring the account does not revive it', async () => {
    const expected = await revokedKeyRefusal();
    const account = await seedAccount('deleted');
    const key = await mint(account);
    expect((await listOrders(key.token)).statusCode).toBe(200);

    await admin('DELETE', `/api/v1/admin/customers/${account}`);
    expect(refusal(await listOrders(key.token))).toBe(expected);
    await expectRevoked(key.id);

    await admin('POST', `/api/v1/admin/customers/${account}/restore`);
    expect(refusal(await listOrders(key.token))).toBe(expected);
    await expectRevoked(key.id);
  });

  it('revokes the key when the account is removed from its organization', async () => {
    const account = await seedAccount('removed-member');
    const key = await mint(account);
    expect((await listOrders(key.token)).statusCode).toBe(200);

    await admin('DELETE', `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/members/${account}`);
    expect((await listOrders(key.token)).statusCode).toBe(401);
    await expectRevoked(key.id);
  });

  it('revokes the key when the account is anonymised', async () => {
    const account = await seedAccount('anonymised');
    const key = await mint(account);
    expect((await listOrders(key.token)).statusCode).toBe(200);

    await withSystemScope('api key withdrawn account test: anonymise', () => commands().anonymize(account));
    expect((await listOrders(key.token)).statusCode).toBe(401);
    await expectRevoked(key.id);
  });

  it('revokes every active key bound to the account and leaves other accounts’ keys alone', async () => {
    const account = await seedAccount('two-keys');
    const bystander = await seedAccount('bystander');
    const first = await mint(account);
    const second = await mint(account);
    const other = await mint(bystander);

    await admin('POST', `/api/v1/admin/customers/${account}/block`);
    await expectRevoked(first.id);
    await expectRevoked(second.id);
    expect((await keyRow(other.id)).status).toBe('active');
    expect((await listOrders(other.token)).statusCode).toBe(200);
  });

  it('refuses the key of an account withdrawn by a write that revoked nothing', async () => {
    const expected = await revokedKeyRefusal();
    for (const [label, state] of [
      ['raw-blocked', { blockedAt: new Date() }],
      ['raw-deleted', { deletedAt: new Date() }],
      ['raw-anonymised', { anonymizedAt: new Date() }],
    ] as const) {
      const account = await seedAccount(label);
      const key = await mint(account);
      expect((await listOrders(key.token)).statusCode).toBe(200);
      await h.em().fork().nativeUpdate(CustomerAccount, { id: account }, state);
      expect(refusal(await listOrders(key.token)), label).toBe(expected);
    }
  });

  it('refuses the key once its account belongs to another organization', async () => {
    const expected = await revokedKeyRefusal();
    const account = await seedAccount('moved');
    const key = await mint(account);
    expect((await listOrders(key.token)).statusCode).toBe(200);

    const other = await seedAdHocOrganization(h.em().fork(), 'withdrawn-service-account other');
    await moveAccountToOrganization(h.em().fork(), account, other.id);
    expect(refusal(await listOrders(key.token))).toBe(expected);
  });

  it('a block made while api_keys is off succeeds, and the key is refused once the module is back', async () => {
    const expected = await revokedKeyRefusal();
    const account = await seedAccount('blocked-while-off');
    const key = await mint(account);
    expect((await listOrders(key.token)).statusCode).toBe(200);

    await withModuleOff('api_keys', 'deactivated', async () => {
      await admin('POST', `/api/v1/admin/customers/${account}/block`);
    });
    expect(refusal(await listOrders(key.token))).toBe(expected);
  });
});
