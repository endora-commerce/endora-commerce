import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { fakeNip } from '../../helpers/fake-registry-clients.js';
import { flushRegistryLookupRedis, registryFakes, resetRegistryLookup } from '../../helpers/registry-lookup.js';

/**
 * *Fetch company data* on the admin *New organization* form — the
 * per-administrator ceiling on the composed server: the permission guard runs
 * before the limiter, so a refused caller spends nothing of anyone's allowance.
 *
 * A file of its own because it needs the host's rate limiter, which the harness
 * keeps off by default (`enableRateLimit`), and `registry-lookup.contract.test.ts`
 * sends more requests than the ceiling with it off.
 */

const URL = '/api/v1/admin/organizations/registry-lookup';
const CEILING = 30;

describe('admin registry lookup — the per-administrator ceiling', () => {
  let h: BackendServerHandle;
  const stamp = Date.now().toString().slice(-8);
  // One administrator account per session: the ceiling is keyed by the account.
  const READER = `stub-orgthrottle-reader-${stamp}`;
  const MANAGER = `stub-orgthrottle-manager-${stamp}`;
  const BUSY = `stub-orgthrottle-busy-${stamp}`;

  async function adminWith(label: string, permissions: readonly string[]): Promise<string> {
    const em = h.em();
    const role = em.create(AdminRole, { code: `orgthrottle_${label}_${stamp}`, name: `orgthrottle ${label}`, permissions: [...permissions] });
    await em.persist(role).flush();
    const account = em.create(AdminUser, {
      email: `orgthrottle-${label}-${stamp}@example.test`,
      passwordHash: 'x'.repeat(60),
      firstName: 'Org',
      lastName: label,
      adminRoleId: role.id,
    });
    await em.persist(account).flush();
    return account.id;
  }

  function lookupAs(session: string) {
    return h.app.inject({
      method: 'POST',
      url: URL,
      cookies: { b2b_session: session },
      payload: { taxId: fakeNip(20_000_000, '1'), country: 'PL' },
    });
  }

  beforeAll(async () => {
    process.env['SETTINGS_SECRET_ENCRYPTION_KEY'] ??= randomBytes(32).toString('base64');
    h = await setupBackendServer({ enableRateLimit: true });
    await flushRegistryLookupRedis(h);
    registryFakes(h).reset();
    ADMIN_COOKIES[READER] = { adminUserId: await adminWith('reader', ['customers:read']) };
    ADMIN_COOKIES[MANAGER] = { adminUserId: await adminWith('manager', ['customers:manage']) };
    ADMIN_COOKIES[BUSY] = { adminUserId: await adminWith('busy', ['customers:manage']) };
  }, 120_000);

  afterAll(async () => {
    delete ADMIN_COOKIES[READER];
    delete ADMIN_COOKIES[MANAGER];
    delete ADMIN_COOKIES[BUSY];
    await resetRegistryLookup(h);
    await flushRegistryLookupRedis(h);
    await teardownBackendServer(h);
  });

  it('counts only the calls the guard lets through: an administrator past the ceiling is refused with 429', async () => {
    for (let i = 0; i < CEILING; i += 1) expect((await lookupAs(BUSY)).statusCode).toBe(200);
    expect((await lookupAs(BUSY)).statusCode).toBe(429);
  });

  it('spends nothing on a refused caller: more refusals than the ceiling, then the same account, granted the code, is served', async () => {
    for (let i = 0; i <= CEILING; i += 1) expect((await lookupAs(READER)).statusCode).toBe(403);
    // Another administrator from the same address is not held back either.
    expect((await lookupAs(MANAGER)).statusCode).toBe(200);
    const em = h.em();
    const role = await em.findOneOrFail(AdminRole, { code: `orgthrottle_reader_${stamp}` });
    role.permissions = ['customers:read', 'customers:manage'];
    await em.flush();
    expect((await lookupAs(READER)).statusCode).toBe(200);
  });
});
