import type { FastifyInstance } from 'fastify';
import { describe, expect, it } from 'vitest';
import { PERMISSION_CATALOGUE } from '@endora-commerce/contracts';
import { manifest } from '../manifest.js';
import { registerQuoteRequestsAdminRoutes } from './routes.admin.js';
import { registerQuoteRequestDocumentRoutes } from './routes.document.js';
import { registerQuoteRequestsSalesRepRoutes } from './routes.sales-reps.js';

/**
 * Issue #3238 — a read-only administrator role can read quote requests.
 *
 * `rfqs:read` opens what only reads; `rfqs:handle` keeps every write. A `GET`
 * that writes something on the way stays on `rfqs:handle`: the PDF remembers an
 * explicit template that differs from the stored one before it renders.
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

const READ_OR_HANDLE: Gate = { any: ['rfqs:read', 'rfqs:handle'] };
const HANDLE: Gate = { all: ['rfqs:handle'] };

async function registeredRoutes(): Promise<Registered[]> {
  const routes: Registered[] = [];
  const record =
    (method: string) =>
    (url: string, options: { preHandler?: unknown }): void => {
      const chain = Array.isArray(options.preHandler) ? options.preHandler : [options.preHandler];
      routes.push({ method, url, gates: chain.map((handler) => (handler as { gate: Gate }).gate) });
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
  const deps = { requireAdmin, requireAdminAny } as never;
  await registerQuoteRequestsAdminRoutes(app, deps);
  await registerQuoteRequestDocumentRoutes(app, deps);
  await registerQuoteRequestsSalesRepRoutes(app, deps);
  return routes;
}

const QR = '/api/v1/admin/quote-requests';

describe('quote request admin routes — the read code (issue #3238)', () => {
  it('opens each reading GET to rfqs:read or rfqs:handle', async () => {
    const routes = await registeredRoutes();
    const reads = [
      `${QR}/custom-field-filters`,
      QR,
      `${QR}/:id`,
      `${QR}/:id/derivation-draft`,
      `${QR}/:id/line-catalog`,
      `${QR}/:id/history`,
      `${QR}/list-views`,
      `${QR}/:id/document-templates`,
      '/api/v1/admin/sales-reps/:adminUserId/organizations',
    ];
    for (const url of reads) {
      const route = routes.find((r) => r.method === 'GET' && r.url === url);
      expect(route, url).toBeDefined();
      expect(route?.gates, url).toEqual([READ_OR_HANDLE]);
    }
  });

  it('keeps the create screen\'s three GETs on rfqs:handle: that screen only serves a write', async () => {
    const routes = await registeredRoutes();
    for (const url of [`${QR}/create-defaults`, `${QR}/party-candidates`, `${QR}/branch-search`]) {
      const route = routes.find((r) => r.method === 'GET' && r.url === url);
      expect(route, url).toBeDefined();
      expect(route?.gates, url).toEqual([HANDLE]);
    }
  });

  it('keeps the PDF GET, which may remember a template, on rfqs:handle', async () => {
    const routes = await registeredRoutes();
    const pdf = routes.find((r) => r.method === 'GET' && r.url === `${QR}/:id/pdf`);
    expect(pdf?.gates).toEqual([HANDLE]);
  });

  it('has thirteen GETs and leaves every other method on rfqs:handle', async () => {
    const routes = await registeredRoutes();
    expect(routes.filter((r) => r.method === 'GET')).toHaveLength(13);
    const writes = routes.filter((r) => r.method !== 'GET');
    expect(writes.length).toBeGreaterThan(0);
    for (const route of writes) {
      expect(route.gates[0], `${route.method} ${route.url}`).toEqual(HANDLE);
      expect(route.gates.some((gate) => 'any' in gate), `${route.method} ${route.url}`).toBe(false);
    }
  });

  it('declares rfqs:read in the manifest and in the core catalogue', () => {
    const declared = (manifest.permissions ?? []).find((p) => p.code === 'rfqs:read');
    expect(declared?.label).toBe('View quote requests');
    expect(declared?.requires).toEqual(['price_lists:read', 'customers:read']);
    expect(PERMISSION_CATALOGUE.find((row) => row.code === 'rfqs:read')).toEqual({
      code: 'rfqs:read',
      module: 'quote_requests',
      label: 'View quote requests',
    });
  });
});
