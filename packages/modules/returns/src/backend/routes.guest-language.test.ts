import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RETURNS_GUEST_SESSION_COOKIE, RETURNS_TRACKING_TOKEN_HEADER } from '@endora-commerce/contracts';

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@endora-commerce/platform/kernel')>()),
  getResolvedChannel: () => ({ id: 'channel-de', defaultCurrency: 'EUR' }),
  scopeRequestToActor: async () => undefined,
}));

import { registerReturnsGuestRoutes, type ReturnsGuestRoutesDeps } from './routes.guest.js';

/**
 * Issue #2557 — a guest's complaint replies are answered in the request's translation language,
 * whichever language is enabled on the Languages screen: the form's clauses, the clause copy a
 * filing stores and the tracking page's status label are read in `de` for a German reader, not
 * narrowed to English.
 */

const SESSION = {
  id: 'session-1',
  email: 'ewa@example.test',
  salesChannelId: 'channel-de',
  verifiedAt: new Date('2026-12-01T10:00:00Z'),
  expiresAt: new Date('2026-12-01T12:00:00Z'),
  sessionToken: 'token-1',
};

let app: FastifyInstance | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
});

async function buildApp(language: string): Promise<{ asked: string[] }> {
  const asked: string[] = [];
  const deps: ReturnsGuestRoutesDeps = {
    availability: { enabled: async () => true } as never,
    verifications: { session: async () => SESSION } as never,
    access: {
      load: async () => ({ id: 'case-1' }),
      view: async (_rc: unknown, lang: string) => {
        asked.push(`track:${lang}`);
        return {} as never;
      },
    } as never,
    caseService: {
      createGuestCase: async (_body: unknown, _session: unknown, filing: { language: string }) => {
        asked.push(`create:${filing.language}`);
        return { filed: {} as never, created: true };
      },
    } as never,
    commentService: {} as never,
    attachmentService: {} as never,
    complaintFormConfig: async (_channel, lang) => {
      asked.push(`form:${lang}`);
      return {} as never;
    },
    complaintReasons: async () => [],
  };
  app = Fastify();
  // The routes' Zod schemas are not this test's subject: bodies pass through as sent.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.decorateRequest('responseLanguage', async () => language);
  app.addHook('onRequest', async (request) => {
    (request as unknown as { cookies: Record<string, string> }).cookies = { [RETURNS_GUEST_SESSION_COOKIE]: 'token-1' };
  });
  await registerReturnsGuestRoutes(app, deps);
  await app.ready();
  return { asked };
}

describe('returns replies to a guest — the language they are read in', () => {
  it('reads the form and the tracking page in an enabled language beyond English and Polish', async () => {
    const { asked } = await buildApp('de');
    expect((await app!.inject({ method: 'GET', url: '/api/v1/returns/guest/form-config' })).statusCode).toBe(200);
    const tracked = await app!.inject({
      method: 'GET',
      url: '/api/v1/returns/track',
      headers: { [RETURNS_TRACKING_TOKEN_HEADER]: 'tracking-1' },
    });
    expect(tracked.statusCode).toBe(200);
    expect(asked).toEqual(['form:de', 'track:de']);
  });

  it('files a complaint with the clause copy in an enabled language beyond English and Polish', async () => {
    const { asked } = await buildApp('de');
    const res = await app!.inject({
      method: 'POST',
      url: '/api/v1/returns/guest/cases',
      payload: {
        kind: 'complaint',
        lines: [{ modelName: 'Shelf A', quantity: 1, reasonId: '00000000-0000-4000-8000-0000000000f1', description: 'Bent.' }],
        purchase: { date: '2026-11-20' },
        contact: { name: 'Ewa' },
        returnAddress: { name: 'Ewa', street: 'Lipowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(asked).toEqual(['create:de']);
  });

  it('keeps Polish as before', async () => {
    const { asked } = await buildApp('pl');
    await app!.inject({ method: 'GET', url: '/api/v1/returns/guest/form-config' });
    expect(asked).toEqual(['form:pl']);
  });
});
