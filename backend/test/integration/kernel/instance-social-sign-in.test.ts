import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, composeApp, type ComposeAppOptions } from '@endora-commerce/platform/composition';
import { enterSystemScope } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import { MODULES } from '../../../src/composition.generated.js';
import { closeOrm, initOrm } from '../../../src/db/index.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';
import {
  customerOAuthStartUrl,
  exchangeHandoff,
  oauthBinding,
  sessionOf,
  storefrontBinding,
} from '../../helpers/oauth-binding.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Google and Microsoft sign-in on the composition a generated instance runs (issue #3110).
 *
 * `endora new instance` contributes nothing to `composeApp`. The sign-in needs to know which accounts it may
 * end in, only this repository's `src/composition.ts` said so, and without that `mfa` registered no route of
 * it. The first case contributes nothing and reads the environment as a shop's does. The second replaces the
 * two providers, which no test may call, and nothing else.
 */
const SECRET = 'instance-social-sign-in-secret';
const ENV = {
  BACKEND_ROLE: 'api',
  SESSION_COOKIE_SECRET: SECRET,
  MFA_OAUTH_GOOGLE_CLIENT_ID: 'google-client',
  MFA_OAUTH_GOOGLE_CLIENT_SECRET: 'google-secret',
  MFA_OAUTH_MICROSOFT_CLIENT_ID: undefined,
  MFA_OAUTH_MICROSOFT_CLIENT_SECRET: undefined,
};
const SETTINGS = [
  'mfa.storefront.google_enabled',
  'mfa.storefront.microsoft_enabled',
  'mfa.admin.google_enabled',
  'mfa.admin.microsoft_enabled',
  'customers.allow_registration_without_organization',
];
const ADMIN_EMAIL = 'platform-admin@example.com';

const provider = {
  isEnabled: () => true,
  buildAuthorizationUrl: async (_name: string, { state }: { state: string }) =>
    `https://oauth.test/authorize?state=${encodeURIComponent(state)}`,
  exchangeCode: async (name: string, { code }: { code: string }) => ({
    provider: name,
    sub: `sub-${code}`,
    email: code,
    emailVerified: true,
  }),
};

async function switchSettings(h: BackendServerHandle, on: boolean): Promise<void> {
  for (const code of SETTINGS) {
    await h.settings.adminService.setValueForAllChannels(code, on, null, { actorAdminUserId: null });
  }
}

function setEnv(values: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

async function onInstance(
  contribute: ComposeAppOptions['contribute'],
  run: (app: FastifyInstance, em: () => EntityManager) => Promise<void>,
): Promise<void> {
  const composition = await composeApp({
    deploymentRoot: deploymentRoot(),
    composition: { modules: MODULES, manifests: REGISTERED_MANIFESTS, orm: { open: initOrm, close: closeOrm } },
    ...(contribute ? { contribute } : {}),
  });
  const app = await buildServer({
    sessionCookieSecret: SECRET,
    openApi: { title: 'instance', version: '0.0.0', serverUrl: 'http://localhost:3001' },
    modules: composition.modules,
    errorEnvelope: composition.errorEnvelope,
    apiInterceptors: composition.apiInterceptors,
  });
  try {
    await run(app, composition.container.resolve<() => EntityManager>('emFactory'));
  } finally {
    registryCache.stopFallbackRefresh();
    await app.close();
    await composition.dispose();
  }
}

const locationOf = (res: { headers: Record<string, unknown> }) => String(res.headers['location']);

describe('Google and Microsoft sign-in on an instance', () => {
  const originalEnv = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));

  beforeAll(async () => {
    const fixtures = await setupBackendServer();
    await switchSettings(fixtures, true);
    await teardownBackendServer(fixtures);
    setEnv(ENV);
  });

  afterAll(async () => {
    setEnv(originalEnv);
    registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id));
    const fixtures = await setupBackendServer();
    await switchSettings(fixtures, false);
    await teardownBackendServer(fixtures);
  });

  it.each(['customer', 'admin'])('offers the configured provider on the %s sign-in, with nothing contributed', async (surface) => {
    await onInstance(undefined, async (app) => {
      const res = await app.inject({ method: 'GET', url: `/api/v1/auth/${surface}/oauth/providers` });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({ providers: ['google'] });
    });
  });

  it('signs a customer and an administrator in, and only an administrator who exists', async () => {
    await onInstance(
      ({ composed }) => composed.contribute({ mfaOauthProvider: provider }),
      async (app, em) => {
        const email = `i3110-${randomUUID()}@example.com`;
        const binding = storefrontBinding();
        const started = await app.inject({ method: 'GET', url: customerOAuthStartUrl(binding) });
        const back = await app.inject({
          method: 'GET',
          url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent(email)}&state=${encodeURIComponent(new URL(locationOf(started)).searchParams.get('state')!)}`,
          cookies: oauthBinding(started),
        });
        const exchanged = await exchangeHandoff(app, back, binding);
        expect(exchanged.statusCode, exchanged.body).toBe(200);
        expect(sessionOf(exchanged)).toBeTruthy();
        const created = await enterSystemScope('instance-social-sign-in test', () =>
          em().fork().count(CustomerAccount, { email }),
        );
        expect(created).toBe(1);

        const adminSession = async (code: string): Promise<string | undefined> => {
          const start = await app.inject({ method: 'GET', url: '/api/v1/auth/admin/oauth/microsoft/start' });
          const res = await app.inject({
            method: 'GET',
            url: `/api/v1/auth/admin/oauth/microsoft/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(new URL(locationOf(start)).searchParams.get('state')!)}`,
            cookies: oauthBinding(start),
          });
          return res.cookies.find((cookie) => cookie.name === 'b2b_admin_session')?.value;
        };
        expect(await adminSession(ADMIN_EMAIL)).toBeTruthy();
        expect(await adminSession('nobody-admin@example.com')).toBeUndefined();
      },
    );
  });
});
