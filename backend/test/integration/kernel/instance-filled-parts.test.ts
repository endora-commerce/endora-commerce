import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildServer, composeApp, type ComposeAppOptions } from '@endora-commerce/platform/composition';
import { MODULES } from '../../../src/composition.generated.js';
import { closeOrm, initOrm } from '../../../src/db/index.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';
import { Asset, CustomerGroup } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer } from '../../helpers/test-server.js';

/**
 * Four parts a module fills itself, on the composition a generated instance runs (issue #3112): the pickers of
 * the promotion Rule Builder, the logo in the shop's e-mails, the logo and colour of the newsletter, and the
 * administrators' names in the audit log.
 *
 * `endora new instance` contributes nothing to `composeApp`, and only this repository's `src/composition.ts`
 * filled them. The last case contributes values of its own, as a deployment that repaired this for itself does.
 */
const SECRET = 'instance-filled-parts-secret';
const ADMIN = { email: 'platform-admin@example.com', password: STUB_CUSTOMER_PASSWORD };
const ACCENT = '#aa3300';
const originalEnv = { BACKEND_ROLE: process.env['BACKEND_ROLE'], SESSION_COOKIE_SECRET: process.env['SESSION_COOKIE_SECRET'] };

type Call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => Promise<any>;

/** An instance with an administrator signed in; `call` answers the `data` of a successful request. */
async function onInstance(contribute: ComposeAppOptions['contribute'], run: (call: Call) => Promise<void>): Promise<void> {
  const composition = await composeApp({
    deploymentRoot: deploymentRoot(),
    composition: { modules: MODULES, manifests: REGISTERED_MANIFESTS, orm: { open: initOrm, close: closeOrm } },
    ...(contribute ? { contribute } : {}),
  });
  const app: FastifyInstance = await buildServer({
    sessionCookieSecret: SECRET,
    openApi: { title: 'instance', version: '0.0.0', serverUrl: 'http://localhost:3001' },
    modules: composition.modules,
    errorEnvelope: composition.errorEnvelope,
    apiInterceptors: composition.apiInterceptors,
  });
  try {
    const signedIn = await app.inject({ method: 'POST', url: '/api/v1/auth/admin/login', payload: ADMIN });
    expect(signedIn.statusCode, signedIn.body).toBe(200);
    const cookies = Object.fromEntries(signedIn.cookies.map((cookie) => [cookie.name, cookie.value]));
    await run(async (method, url, payload) => {
      const res = await app.inject({ method, url: `/api/v1/admin/${url}`, cookies, ...(payload ? { payload } : {}) });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
      return res.json().data;
    });
  } finally {
    registryCache.stopFallbackRefresh();
    await app.close();
    await composition.dispose();
  }
}

const pickerOf = async (call: Call, kind: string): Promise<any[]> =>
  (await call('GET', `promotions/rule-targets/${kind}`)).items;

/** The logo and colour a campaign's e-mail is rendered with. */
async function campaignBranding(call: Call): Promise<string> {
  const campaign = await call('POST', 'newsletter/campaigns', {
    name: `Instance fixture ${randomUUID()}`,
    language: 'en-US',
    subject: '{{var branding.logoUrl}} {{var branding.accentColor}}',
    content: { content: [], root: {} },
    targetType: 'all',
  });
  return (await call('POST', `newsletter/campaigns/${campaign.id}/preview`, {})).subject;
}

describe('the parts a module fills itself, on an instance', () => {
  const logoAssetId = randomUUID();
  const groupCode = `instance-${randomUUID().slice(0, 8)}`;

  beforeAll(async () => {
    const fixtures = await setupBackendServer();
    const em = fixtures.em();
    em.create(CustomerGroup, { code: groupCode, name: 'Instance group' });
    em.create(Asset, {
      id: logoAssetId,
      kind: 'image',
      filename: 'logo.png',
      mimeType: 'image/png',
      sizeBytes: '128',
      storageUrl: `/assets/file/${logoAssetId}`,
      storageLocator: `aa/bb/${logoAssetId}.png`,
      storageBackend: 'local',
      label: 'Logo',
      visibility: 'public',
    });
    await em.flush();
    await teardownBackendServer(fixtures);
    process.env['BACKEND_ROLE'] = 'api';
    process.env['SESSION_COOKIE_SECRET'] = SECRET;
  });

  afterAll(async () => {
    registryCache.__setEnabledForTesting(REGISTERED_MANIFESTS.map((entry) => entry.manifest.id));
    for (const [name, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('offers the shop’s own records in every picker of the Rule Builder', async () => {
    await onInstance(undefined, async (call) => {
      expect(await pickerOf(call, 'sales-channels')).toContainEqual(
        expect.objectContaining({ id: expect.any(String), code: expect.any(String), name: expect.stringMatching(/./) }),
      );
      expect(await pickerOf(call, 'customer-groups')).toContainEqual({
        id: expect.any(String),
        code: groupCode,
        name: 'Instance group',
      });
      expect(await pickerOf(call, 'organizations')).toContainEqual(
        expect.objectContaining({ id: TEST_ORGANIZATION_ID, name: expect.stringMatching(/./) }),
      );
      expect(await pickerOf(call, 'categories')).toContainEqual(
        expect.objectContaining({ slug: expect.any(String), name: expect.stringMatching(/./) }),
      );
      const payment = expect.objectContaining({ code: 'bank_transfer', name: expect.stringMatching(/./) });
      const delivery = expect.objectContaining({ code: 'in_person_pickup', name: expect.stringMatching(/./) });
      expect(await pickerOf(call, 'payment-methods')).toContainEqual(payment);
      expect(await pickerOf(call, 'delivery-methods')).toContainEqual(delivery);

      // A picker whose owner is switched off is empty, and the other keeps its records.
      await withModuleOff('payment_methods', 'deactivated', async () => {
        expect(await pickerOf(call, 'payment-methods')).toEqual([]);
        expect(await pickerOf(call, 'delivery-methods')).toContainEqual(delivery);
      });
      await withModuleOff('delivery_methods', 'deactivated', async () => {
        expect(await pickerOf(call, 'delivery-methods')).toEqual([]);
        expect(await pickerOf(call, 'payment-methods')).toContainEqual(payment);
      });
    });
  });

  it('puts the shop’s logo and colour in its e-mails and its newsletter, and names the administrator who set them', async () => {
    await onInstance(undefined, async (call) => {
      await call('PUT', 'transactional-emails/branding', { logoAssetId, accentColor: ACCENT });
      const branding = await call('GET', 'transactional-emails/branding');
      expect(branding.logoUrl).toMatch(new RegExp(`^https?://[^/]+/assets/file/${logoAssetId}`));
      expect(await campaignBranding(call)).toBe(`${branding.logoUrl} ${ACCENT}`);

      const [entry] = await call('GET', 'audit-log');
      expect(entry).toMatchObject({ actorName: 'Plat Admin', actorEmail: ADMIN.email });
    });
  });

  it('leaves each of them to the value a deployment contributes', async () => {
    const own = { id: 'own', code: 'own', name: 'Own' };
    await onInstance(
      ({ composed }) =>
        composed.contribute({
          promotionRuleTargets: { paymentMethods: async () => [own] },
          transactionalEmailAssetUrl: async (assetId: string) => `https://cdn.example.com/${assetId}`,
          newsletterEmailBranding: async () => ({ logoUrl: 'https://cdn.example.com/news.png', accentColor: '#112233' }),
          auditActorResolver: async (ids: string[]) =>
            ids.map((id) => ({ id, firstName: 'Own', lastName: 'Directory', email: 'own@example.com' })),
        }),
      async (call) => {
        expect(await pickerOf(call, 'payment-methods')).toEqual([own]);
        expect(await pickerOf(call, 'organizations')).toEqual([]);
        await call('PUT', 'transactional-emails/branding', { logoAssetId });
        expect((await call('GET', 'transactional-emails/branding')).logoUrl).toBe(`https://cdn.example.com/${logoAssetId}`);
        expect(await campaignBranding(call)).toBe('https://cdn.example.com/news.png #112233');
        expect((await call('GET', 'audit-log'))[0]).toMatchObject({ actorName: 'Own Directory' });
      },
    );
  });
});
