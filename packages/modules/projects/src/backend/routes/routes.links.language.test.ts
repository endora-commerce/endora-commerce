import Fastify, { type FastifyInstance } from 'fastify';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';
import type { LinkService } from '../services/link-service.js';
import type { RecordProjectService } from '../services/record-project-service.js';
import { registerLinkRoutes } from './routes.links.js';

/**
 * Issue #2557 — a Project's links name their records' statuses in the
 * request's translation language, whichever language is enabled: listing and
 * linking pass `de` through for a German reader, not narrowed to English.
 */

const PROJECT_ID = '00000000-0000-4000-8000-0000000000b1';
const RECORD_ID = '00000000-0000-4000-8000-0000000000b2';

let app: FastifyInstance | null = null;
let unregister: (() => void) | null = null;

afterEach(async () => {
  await app?.close();
  app = null;
  unregister?.();
  unregister = null;
});

async function buildApp(language: string): Promise<{ asked: string[] }> {
  const asked: string[] = [];
  const linkService = {
    list: async (_projectId: string, lang: string) => {
      asked.push(`list:${lang}`);
      return [];
    },
    add: async (_projectId: string, _body: unknown, lang: string) => {
      asked.push(`add:${lang}`);
      return { id: 'link-1' };
    },
  } as unknown as LinkService;
  app = Fastify();
  // The routes' Zod schemas are not this test's subject: bodies and params pass through as sent.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.decorateRequest('responseLanguage', async () => language);
  await registerLinkRoutes(app, {
    linkService,
    recordProjectService: {} as unknown as RecordProjectService,
    requireAdmin: () => async () => undefined,
  });
  await app.ready();
  return { asked };
}

describe('project links — the language their statuses are named in', () => {
  it('lists the links in an enabled language beyond English and Polish', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { asked } = await buildApp('de');
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${PROJECT_ID}/links` });
    expect(res.statusCode).toBe(200);
    expect(asked).toEqual(['list:de']);
  });

  it('links a record in an enabled language beyond English and Polish', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { asked } = await buildApp('de');
    const res = await app!.inject({
      method: 'POST',
      url: `/api/v1/admin/projects/${PROJECT_ID}/links`,
      payload: { kind: 'order', recordId: RECORD_ID },
    });
    expect(res.statusCode).toBe(201);
    expect(asked).toEqual(['add:de']);
  });

  it('keeps Polish as before', async () => {
    const { asked } = await buildApp('pl');
    await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${PROJECT_ID}/links` });
    expect(asked).toEqual(['list:pl']);
  });
});
