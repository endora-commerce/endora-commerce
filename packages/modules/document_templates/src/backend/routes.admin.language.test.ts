import Fastify, { type FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerDocumentTemplatesAdminRoutes } from './routes.admin.js';
import type { DocumentTemplateService } from './services/document-template-service.js';

/**
 * Issue #2602 — every route that answers a template summary hands the request's language to
 * the service, which names the template's sales channel in it.
 */

const ID = '00000000-0000-4000-8000-0000000000d1';
let app: ReturnType<typeof Fastify> | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function harness(): Promise<{ calls: Array<[string, unknown]> }> {
  const calls: Array<[string, unknown]> = [];
  const record = (method: string) => async (...args: unknown[]) => {
    calls.push([method, args[args.length - 1]]);
    return method === 'list' ? [] : {};
  };
  const service = {
    list: record('list'),
    get: record('get'),
    create: record('create'),
    rename: record('rename'),
    saveContent: record('saveContent'),
    setDefault: record('setDefault'),
    clearDefault: record('clearDefault'),
  } as unknown as DocumentTemplateService;
  app = Fastify();
  app.decorateRequest('responseLanguage', async function (this: FastifyRequest) {
    return 'de';
  });
  const requireAdmin = (() => async () => undefined) as unknown as RequireAdminFactory;
  await registerDocumentTemplatesAdminRoutes(app, { service, requireAdmin });
  return { calls };
}

describe('document template routes — the request language (issue #2602)', () => {
  it('passes it to the list and the detail', async () => {
    const { calls } = await harness();
    await app!.inject({ method: 'GET', url: '/api/v1/admin/document-templates?type=acme.note' });
    await app!.inject({ method: 'GET', url: `/api/v1/admin/document-templates/${ID}` });
    expect(calls).toEqual([
      ['list', 'de'],
      ['get', 'de'],
    ]);
  });

  it('passes it to every write that answers a summary', async () => {
    const { calls } = await harness();
    await app!.inject({ method: 'PATCH', url: `/api/v1/admin/document-templates/${ID}`, payload: { name: 'N', expectedVersion: 1 } });
    await app!.inject({ method: 'POST', url: `/api/v1/admin/document-templates/${ID}/set-default`, payload: { expectedVersion: 1 } });
    await app!.inject({ method: 'POST', url: `/api/v1/admin/document-templates/${ID}/clear-default`, payload: { expectedVersion: 1 } });
    expect(calls).toEqual([
      ['rename', 'de'],
      ['setDefault', 'de'],
      ['clearDefault', 'de'],
    ]);
  });
});
