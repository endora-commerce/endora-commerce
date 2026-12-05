import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/189-command-middleware/` D-296.15, FR-067 (issue #2207) — the
 * storefront registration claims buyer self-service on `customer_accounts`'
 * write with `customers`' caller grant, which the composed owner's port checks.
 *
 * Composed end to end: the grant `customers` asked for while it registered
 * passes the check `customer_accounts` asked for in the same composition, so
 * the registration still answers 201. And the owner's absence is still the
 * seam's refusal, `503 MODULE_DISABLED`, before any claim is looked at — the
 * grant changes nothing about how the edge fails closed. `customer_accounts`
 * is `nonDeactivatable`, so the platform axis is the one driven here.
 */

const SETTING = 'customers.allow_registration_without_organization';

const body = (email: string) => ({
  email,
  password: 'a-very-strong-pass',
  firstName: 'Stand',
  lastName: 'Alone',
  acceptedTermsVersion: 'v1',
});

describe('the storefront registration’s buyer-self-service call grant (189 D-296.15)', () => {
  let h: BackendServerHandle;

  const register = (email: string) => h.app.inject({ method: 'POST', url: '/api/v1/customers/register', payload: body(email) });

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.settings.adminService.setValueForAllChannels(SETTING, true, null, { actorAdminUserId: null });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it("registers: the composed owner's check passes customers' grant", async () => {
    const email = `bss-call-${Date.now()}@example.test`;
    const res = await register(email);
    expect(res.statusCode, res.body).toBe(201);
    expect(await h.em().findOne(CustomerAccount, { email })).not.toBeNull();
  });

  it('still refuses 503 MODULE_DISABLED while customer_accounts is unavailable, creating nothing', async () => {
    const email = `bss-call-off-${Date.now()}@example.test`;
    await withModuleOff('customer_accounts', 'platform-unavailable', async () => {
      const res = await register(email);
      expect(res.statusCode, res.body).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
    });
    expect(await h.em().findOne(CustomerAccount, { email })).toBeNull();

    const restored = await register(`bss-call-back-${Date.now()}@example.test`);
    expect(restored.statusCode, restored.body).toBe(201);
  });
});
