import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CHANNEL_ACCESS_OPEN_ROUTES } from '../../helpers/channel-access-open-routes.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3397 — a route that a token, a password or a new account authorises
 * runs as nobody (`preHandler: runAsAnonymous`), whoever is signed in where
 * the request is made. Such a route is also open on a closed sales channel, so
 * every writing route of that ledger declares the hook, or stands below with
 * what it does instead. A new one has to choose.
 */
const WITHOUT_THE_HOOK: Readonly<Record<string, string>> = {
  'POST /api/v1/auth/customer/logout': 'Ends the session it comes with.',
  'POST /api/v1/auth/customer/oauth/exchange': 'Runs as nobody from its handler on, unless the hand-off links the account that is signed in.',
  'POST /api/v1/auth/password-reset/request': 'Reads no account; the worker looks the address up.',
  'POST /api/v1/organizations/registry-lookup': 'Reads public registers only.',
  'POST /api/v1/storefront/url-redirects/telemetry': 'Counts addresses of pages, for no customer.',
  'POST /api/v1/communication-consents/withdraw': 'Its service redeems the link in the system scope.',
  'POST /api/v1/communication-consents/withdraw/check': 'Its service reads the link in the system scope.',
  'POST /api/v1/newsletter/unsubscribe': 'Ends the subscription of the link in the system scope, whoever is signed in.',
};
/** The one address a sign-in comes back to with `GET`. */
const SIGN_IN_BY_GET = 'GET /api/v1/auth/customer/oauth/:provider/callback';

/** The routes of the server that declare the hook, as `<METHOD> <pattern>`. */
function hooked(printed: string): Set<string> {
  const found = new Set<string>();
  let current: string[] = [];
  for (const line of printed.split('\n')) {
    const route = /(\/\S*) \(([A-Z, ]+)\)$/.exec(line);
    if (route) current = route[2]!.split(', ').map((method) => `${method} ${route[1]}`);
    else if (line.includes('"runAsAnonymous()"')) for (const key of current) found.add(key);
  }
  return found;
}

describe('the routes that run as nobody (#3397)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('are every open route that writes for a customer, but the ones named here', () => {
    const declared = hooked(h.app.printRoutes({ includeHooks: true, commonPrefix: false }));
    const open = Object.keys(CHANNEL_ACCESS_OPEN_ROUTES).filter(
      (key) => key === SIGN_IN_BY_GET || (!key.startsWith('GET ') && !key.includes(' /api/v1/auth/admin/')),
    );
    expect(open.filter((key) => !declared.has(key)).sort()).toEqual(Object.keys(WITHOUT_THE_HOOK).sort());
    // Not open on a closed channel, and still nobody's.
    expect(declared).toContain('POST /api/v1/customers/register');
  });
});
