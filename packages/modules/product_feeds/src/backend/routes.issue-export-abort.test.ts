import { get, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { registerProductFeedsAdminRoutes, type ProductFeedsAdminRoutesDeps } from './routes.admin.js';
import type { ProductFeedViewer, ProductFeedVisibilityNarrower } from './product-visibility-refusal.js';

/**
 * `specs/202-product-visibility-rules/` T166 (QA W1, code review NIT 1) — the run issue export over a
 * real socket. Its narrowing reads run after the `200` and the CSV headers; a read that fails on a
 * later page must abort the transfer (the client sees an error, not a clean end of a shorter file),
 * and the failure is logged with the run it concerns.
 */

const FEED = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const VISIBLE = 'aaaaaaaa-0000-4000-8000-00000000000a';

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
});

/** 1 200 issues of one visible product, served in keyset pages as the export reads them. */
function emWith(): EntityManager {
  const rows = Array.from({ length: 1_200 }, (_, i) => ({
    id: `i${String(i).padStart(5, '0')}`,
    severity: 'skip',
    reason: 'missing_price',
    sku: `SKU-${i}`,
    productId: VISIBLE,
    variantId: null,
    outputName: null,
    detail: null,
  }));
  return {
    findOne: async () => ({ id: RUN, productFeedId: FEED }),
    find: async (_entity: unknown, where: { id?: { $gt: string } }, options: { limit: number }) => {
      const after = where.id?.$gt;
      return rows.filter((row) => after === undefined || row.id > after).slice(0, options.limit);
    },
    clear: () => undefined,
  } as unknown as EntityManager;
}

async function serve(failOnCall: number | null) {
  const logs: string[] = [];
  let calls = 0;
  const narrower: ProductFeedVisibilityNarrower = {
    visible: async (ids) => {
      calls += 1;
      if (failOnCall !== null && calls === failOnCall) throw new Error('visibility read failed');
      return { productIds: new Set(ids.productIds ?? []), variantIds: new Set(ids.variantIds ?? []) };
    },
  };
  const viewer: ProductFeedViewer = {
    linkViewFor: async () => 'masked',
    countsViewFor: async () => 'withheld',
    feedViewFor: async () => ({ link: 'masked', counts: 'withheld', selectionWrite: null }),
    narrowerFor: async () => narrower,
  };
  const instance = Fastify({ logger: { level: 'error', stream: { write: (line: string) => void logs.push(line) } } });
  await registerProductFeedsAdminRoutes(instance, {
    requireAdmin: (() => async () => undefined) as unknown as RequireAdminFactory,
    refuseRestricted: () => async () => undefined,
    refuseRestrictedSelectionChange: async () => undefined,
    viewer,
    emFactory: () => emWith(),
    feeds: { getOrFail: async () => ({ id: FEED, slug: 'google-pl' }) } as unknown as ProductFeedsAdminRoutesDeps['feeds'],
    selection: {} as ProductFeedsAdminRoutesDeps['selection'],
    catalogProducts: {
      findByIds: async (ids: readonly string[]) => ids.map((id) => ({ id })),
      listVariantsByProductIds: async () => [],
    } as unknown as ProductFeedsAdminRoutesDeps['catalogProducts'],
    artefactStore: {} as ProductFeedsAdminRoutesDeps['artefactStore'],
    tokenCache: {} as ProductFeedsAdminRoutesDeps['tokenCache'],
    enqueueRun: async () => undefined,
  });
  await instance.listen({ port: 0, host: '127.0.0.1' });
  app = instance;
  return { port: (instance.server.address() as AddressInfo).port, logs };
}

/**
 * The response as a client sees it: status, body so far, and whether it ended cleanly. A socket that
 * is closed before the client parsed the status line is a request error: status `0`, aborted.
 */
function fetchExport(port: number): Promise<{ status: number; body: string; ended: 'clean' | 'aborted' }> {
  return new Promise((resolve, reject) => {
    const request = get({ host: '127.0.0.1', port, path: `/api/v1/admin/product-feeds/${FEED}/runs/${RUN}/issues/export` }, (res: IncomingMessage) => {
      let body = '';
      let settled = false;
      const done = (ended: 'clean' | 'aborted') => {
        if (settled) return;
        settled = true;
        resolve({ status: res.statusCode ?? 0, body, ended });
      };
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (body += chunk));
      res.on('end', () => done(res.complete ? 'clean' : 'aborted'));
      res.on('aborted', () => done('aborted'));
      res.on('error', () => done('aborted'));
      res.on('close', () => done(res.complete ? 'clean' : 'aborted'));
    });
    request.on('error', () => resolve({ status: 0, body: '', ended: 'aborted' }));
    void reject;
  });
}

describe('run issue export — a failure after the headers (spec 202 T166)', () => {
  it('a narrowing read that fails on the second page aborts the transfer and logs the failure with the run', async () => {
    const { port, logs } = await serve(2);
    const res = await fetchExport(port);
    // The headers were sent (a 200 if the client read them), and the transfer is cut: never a
    // clean end of a shorter file.
    expect([0, 200]).toContain(res.status);
    expect(res.ended).toBe('aborted');
    expect(res.body.split('\n').filter((line) => line.startsWith('skip,')).length).toBeLessThan(1_200);
    const logged = logs.join('');
    expect(logged).toContain('visibility read failed');
    expect(logged).toContain(RUN);
  });

  it('pin: with no failure the same export ends cleanly with every row', async () => {
    const { port } = await serve(null);
    const res = await fetchExport(port);
    expect(res.status).toBe(200);
    expect(res.ended).toBe('clean');
    expect(res.body.split('\n').filter((line) => line.startsWith('skip,'))).toHaveLength(1_200);
  });
});
