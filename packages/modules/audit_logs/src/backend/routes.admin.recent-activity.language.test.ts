import Fastify, { type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerRecentActivityRoutes } from './routes.admin.recent-activity.js';
import type { RecentActivityCatalog } from './services/recent-activity-catalog.js';
import type { RecentActivityService } from './services/recent-activity-service.js';
import type { RecentActivityVisibility } from './services/recent-activity-visibility.js';

/**
 * Issue #2602 — the recent-activity route answers in the request's language: it hands
 * `request.responseLanguage()` to the service, which names the rows in it.
 */

let app: ReturnType<typeof Fastify> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /api/v1/admin/audit-log/recent-activity — the request language (issue #2602)', () => {
  it('passes the response language to the service', async () => {
    const inputs: unknown[] = [];
    app = Fastify();
    // The route schemas are Zod; this harness answers through plain JSON, as the platform's
    // type provider would, so only the language hand-off is under test.
    app.setValidatorCompiler(() => (data: unknown) => ({ value: data }));
    app.setSerializerCompiler(() => (data: unknown) => JSON.stringify(data));
    app.decorateRequest('responseLanguage', async function (this: FastifyRequest) {
      return 'de';
    });
    const service = {
      list: async (input: unknown) => {
        inputs.push(input);
        return { data: [], pagination: { limit: 3, fetchedAt: '2026-12-18T00:00:00.000Z' } };
      },
    } as unknown as RecentActivityService;
    const requireAdmin = (() => async () => undefined) as unknown as RequireAdminFactory;
    await registerRecentActivityRoutes(app, {
      recentActivityService: service,
      recentActivityCatalog: {} as RecentActivityCatalog,
      recentActivityVisibility: {} as RecentActivityVisibility,
      requireAdmin,
      resolveAdminContext: () => ({ adminUserId: 'admin-1' }),
    });

    const response = await app.inject({ method: 'GET', url: '/api/v1/admin/audit-log/recent-activity?limit=3' });
    expect(response.statusCode).toBe(200);
    expect(inputs).toEqual([{ limit: 3, language: 'de', reader: { adminUserId: 'admin-1' } }]);
  });
});
