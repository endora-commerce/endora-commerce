import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from '@fastify/type-provider-zod';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { ERROR_CODES, REQUEST_LINE_ITEMS_MAX } from '@endora-commerce/contracts';
import { registerErrorEnvelope } from './error-envelope.js';

/**
 * A body that is a union of shapes — `POST /api/v1/returns` is an order case or
 * an off-platform complaint — names the field that failed in the shape the
 * request matched, not the union (`path: ''`). Clients read `details[].path`.
 *
 * Zod 4.6 caps a bounded array before reading its elements, and that issue
 * aborts its branch. A union whose every branch is aborted reports
 * `invalid_union` at its own path, so a request in the right shape with one
 * line too many lost the `lines` path it had on Zod 4.3. The envelope reads
 * the union's branches: when exactly one of them failed only on a value — the
 * request has that shape — its issues are the answer.
 */
const line = z.object({ sku: z.string() });
const body = z.union([
  z.strictObject({ orderId: z.uuid(), lines: z.array(line).min(1).max(REQUEST_LINE_ITEMS_MAX) }),
  z.strictObject({
    orderId: z.null(),
    lines: z.array(line).min(1).max(REQUEST_LINE_ITEMS_MAX),
    contact: z.strictObject({ name: z.string() }),
  }),
]);
const wrapped = z.object({ request: body });

function buildProbe() {
  const app = Fastify().withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorEnvelope(app);
  app.post('/schema', { schema: { body } }, async () => ({ ok: true }));
  app.post('/parse', async (request) => {
    body.parse(request.body);
    return { ok: true };
  });
  app.post('/nested', { schema: { body: wrapped } }, async () => ({ ok: true }));
  return app;
}

const ORDER = '00000000-0000-4000-8000-000000000001';
const lines = (n: number) => Array.from({ length: n }, (_, i) => ({ sku: `S-${i}` }));

interface Envelope {
  error: { code: string; details: Array<{ path: string; issue: string }> };
}

describe('the error envelope names the field inside the union branch the request matched', () => {
  for (const url of ['/schema', '/parse']) {
    it(`names \`lines\` for one line past the bound on ${url}`, async () => {
      const res = await buildProbe().inject({
        method: 'POST',
        url,
        payload: { orderId: ORDER, lines: lines(REQUEST_LINE_ITEMS_MAX + 1) },
      });
      expect(res.statusCode).toBe(400);
      const { error } = res.json() as Envelope;
      expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
      expect(error.details.map((d) => d.path)).toEqual(['lines']);
    });

    it(`names the field of the other branch when the request has that shape, on ${url}`, async () => {
      const res = await buildProbe().inject({
        method: 'POST',
        url,
        payload: { orderId: null, lines: lines(REQUEST_LINE_ITEMS_MAX + 1), contact: { name: 'A' } },
      });
      expect((res.json() as Envelope).error.details.map((d) => d.path)).toEqual(['lines']);
    });

    it(`keeps the union's own path when the request matches no branch on ${url}`, async () => {
      const res = await buildProbe().inject({ method: 'POST', url, payload: { orderId: 7, lines: lines(1) } });
      expect(res.statusCode).toBe(400);
      expect((res.json() as Envelope).error.details.map((d) => d.path)).toEqual(['']);
    });
  }

  it('prefixes the union\'s own path to the branch\'s', async () => {
    const res = await buildProbe().inject({
      method: 'POST',
      url: '/nested',
      payload: { request: { orderId: ORDER, lines: lines(REQUEST_LINE_ITEMS_MAX + 1) } },
    });
    expect((res.json() as Envelope).error.details.map((d) => d.path)).toEqual(['request.lines']);
  });
});
