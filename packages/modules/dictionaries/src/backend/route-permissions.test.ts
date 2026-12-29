import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { manifest } from '../manifest.js';
import { registerDictionaryAdminRoutes } from './routes.admin.js';

/**
 * Issue #3238 — a read-only administrator role can open the dictionary registry.
 *
 * `dictionary.read` opens every admin `GET`; `dictionary.write` keeps every
 * write, the cache invalidation included, and still opens every `GET`.
 *
 * The routes are registered against an app that records each route's
 * `preHandler`, and the two guard factories answer a tag naming what they were
 * asked for, so the gate of every route is read without a server.
 */

type Gate = { readonly all: readonly string[] } | { readonly any: readonly string[] };
interface Registered {
  readonly method: string;
  readonly url: string;
  readonly gates: readonly Gate[];
}

const READ_OR_WRITE: Gate = { any: ['dictionary.read', 'dictionary.write'] };
const WRITE: Gate = { all: ['dictionary.write'] };

async function registeredRoutes(): Promise<Registered[]> {
  const routes: Registered[] = [];
  const record =
    (method: string) =>
    (url: string, options: { preHandler?: unknown }): void => {
      const chain = Array.isArray(options.preHandler) ? options.preHandler : [options.preHandler];
      routes.push({ method, url, gates: chain.map((handler) => (handler as { gate: Gate } | undefined)?.gate as Gate) });
    };
  const app = {
    get: record('GET'),
    post: record('POST'),
    put: record('PUT'),
    patch: record('PATCH'),
    delete: record('DELETE'),
  } as unknown as FastifyInstance;
  const requireAdmin = (code: string): unknown => Object.assign(async () => {}, { gate: { all: [code] } });
  const requireAdminAny = (codes: readonly string[]): unknown =>
    Object.assign(async () => {}, { gate: { any: [...codes] } });
  await registerDictionaryAdminRoutes(app, { requireAdmin, requireAdminAny } as never);
  return routes;
}

describe('dictionary admin routes — the read code (issue #3238)', () => {
  it('opens every GET to dictionary.read or dictionary.write', async () => {
    const reads = (await registeredRoutes()).filter((route) => route.method === 'GET');
    expect(reads.map((route) => route.url).sort()).toEqual([
      '/api/v1/admin/dictionary/audit/orphans',
      '/api/v1/admin/dictionary/countries',
      '/api/v1/admin/dictionary/currencies',
      '/api/v1/admin/dictionary/languages',
      '/api/v1/admin/dictionary/translations/:entryType',
      '/api/v1/admin/dictionary/translations/:entryType/:entryCode',
    ]);
    for (const route of reads) expect(route.gates, route.url).toEqual([READ_OR_WRITE]);
  });

  it('keeps every other method, the cache invalidation included, on dictionary.write alone', async () => {
    const writes = (await registeredRoutes()).filter((route) => route.method !== 'GET');
    expect(writes).toHaveLength(17);
    expect(writes.some((route) => route.url === '/api/v1/admin/dictionary/cache/invalidate')).toBe(true);
    for (const route of writes) expect(route.gates, `${route.method} ${route.url}`).toEqual([WRITE]);
  });

  it('declares dictionary.read beside dictionary.write in the manifest', () => {
    expect((manifest.permissions ?? []).map((p) => [p.code, p.label])).toEqual([
      ['dictionary.write', 'Manage dictionary registry'],
      ['dictionary.read', 'View dictionary registry'],
    ]);
  });

  // Issue #3603 — both screens only read, so a reader finds them in the palette as in the sidebar.
  it('offers both palette actions to dictionary.read and dictionary.write', () => {
    expect((manifest.actions ?? []).map((action) => [action.id, action.requiredPermission])).toEqual([
      ['open-dictionary', ['dictionary.read', 'dictionary.write']],
      ['open-dictionary-audit', ['dictionary.read', 'dictionary.write']],
    ]);
  });
});
