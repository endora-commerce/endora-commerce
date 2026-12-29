import Fastify, { type FastifyInstance, type RouteOptions } from 'fastify';
import { serializerCompiler, validatorCompiler } from '@fastify/type-provider-zod';
import type { OpenAPIV3_1 } from 'openapi-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { attachOpenApiAutoRegistration, provideApiDescription } from './openapi.js';

/** What the API description says a route accepts (issue #3432). The registry is shared, so each path is its own. */

const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function build() {
  const app = Fastify();
  apps.push(app);
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  attachOpenApiAutoRegistration(app);
  provideApiDescription(app, { title: 't', version: '1', serverUrl: 'http://x' });
  const warn = vi.spyOn(app.log, 'warn').mockImplementation(() => undefined);
  return { app, warn };
}
let n = 0;
function operation(route: Partial<RouteOptions> & { path?: string }) {
  const { app, warn } = build();
  const base = `/shape-${String((n += 1))}`;
  const { path = '', ...options } = route;
  app.route({ method: 'POST', url: base + path, handler: async () => ({}), ...options } as RouteOptions);
  const document = app.apiDescription();
  const method = String(options.method ?? 'POST').toLowerCase() as OpenAPIV3_1.HttpMethods;
  const key = base + path.replace(/:(\w+)/g, '{$1}');
  return { app, base, warn, document, op: document.paths![key]![method] as OpenAPIV3_1.OperationObject & Record<string, unknown> };
}
const bodyOf = (op: OpenAPIV3_1.OperationObject) =>
  (op.requestBody as OpenAPIV3_1.RequestBodyObject).content['application/json']!.schema as OpenAPIV3_1.SchemaObject;

describe('what a route accepts', () => {
  const body = z.object({ name: z.string().max(5), size: z.coerce.number().int().optional() }).strict();
  const query = z.object({ page: z.coerce.number().int().min(1).default(1), q: z.string().describe('Words to find.') });

  it.each([
    ['the schemas Fastify validates with', { schema: { body, querystring: query } }],
    ['the schemas the handler parses', { config: { request: { body, query } } }],
  ])('is published from %s', (_name, options) => {
    const { op } = operation({ path: '/:id', ...options });
    expect(op.parameters).toEqual([
      { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
      { name: 'page', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER } },
      { name: 'q', in: 'query', required: true, description: 'Words to find.', schema: { type: 'string' } },
    ]);
    expect(op.requestBody).toMatchObject({ required: true });
    expect(bodyOf(op)).toMatchObject({
      type: 'object',
      required: ['name'],
      additionalProperties: false,
      properties: { name: { type: 'string', maxLength: 5 }, size: { type: 'integer' } },
    });
    expect(op).not.toHaveProperty('x-request-described');
  });

  it('is what the client sends, before a transform', () => {
    const { op } = operation({
      schema: { body: z.object({ on: z.enum(['yes', 'no']).transform((v) => v === 'yes') }) },
    });
    expect(bodyOf(op).properties).toEqual({ on: { type: 'string', enum: ['yes', 'no'] } });
  });

  it('takes the shape of a path parameter from its schema, and says when a body may be left out', () => {
    const { op } = operation({
      path: '/:id/:name',
      schema: { params: z.object({ id: z.uuid() }), body: z.object({}).optional() },
    });
    expect(op.parameters).toMatchObject([
      { name: 'id', in: 'path', schema: { format: 'uuid' } },
      { name: 'name', in: 'path', schema: { type: 'string' } },
    ]);
    expect(op.requestBody).toMatchObject({ required: false });
  });

  it('keeps a schema that refers to itself resolvable in the document', () => {
    interface Tree {
      name: string;
      children: Tree[];
    }
    const tree: z.ZodType<Tree> = z.lazy(() => z.object({ name: z.string(), children: z.array(tree) }));
    const { op, document } = operation({ schema: { body: z.object({ root: tree }) } });
    const refs = [...JSON.stringify({ op, components: document.components }).matchAll(/"\$ref":"([^"]+)"/g)].map((m) => m[1]!);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      const found = ref.slice(2).split('/').reduce<unknown>((at, key) => (at as Record<string, unknown>)?.[key], document);
      expect(found, ref).toBeDefined();
    }
    const alone = operation({ schema: { body: tree } });
    expect(JSON.stringify(alone.op)).not.toContain('"$ref":"#"');
  });
});

describe('a route whose request is not described', () => {
  const marked = (options: Parameters<typeof operation>[0]) => operation(options).op['x-request-described'];

  it('is marked when it names one part and reads another', () => {
    const request = { body: z.object({ a: z.string() }) };
    const read = async (request: { body: unknown; query: unknown }) => [request.body, (request.query as { dryRun?: string }).dryRun];
    expect(marked({ config: { request }, handler: read as never })).toBe(false);
    expect(marked({ schema: request, handler: read as never })).toBe(false);
    expect(marked({ config: { request: { ...request, query: z.object({ dryRun: z.string() }) } }, handler: read as never })).toBeUndefined();
  });

  it('is told apart from one that takes nothing', () => {
    expect(marked({ handler: async () => ({}) })).toBeUndefined();
    expect(marked({ handler: async (request) => ({ id: request.id, p: (request.params as { a: 1 }).a }) })).toBeUndefined();
    expect(marked({ config: { request: {} }, handler: async (request) => JSON.stringify(request) })).toBeUndefined();
    expect(marked({ handler: async (request) => request.body })).toBe(false);
    expect(marked({ handler: async (request) => ({ ...(request.query as object) }) })).toBe(false);
    expect(marked({ handler: async ({ body }) => body })).toBe(false);
    expect(marked({ handler: async (request) => JSON.stringify(request) })).toBe(false);
    expect(marked({ handler: (async (request: { body: unknown }) => request.body).bind(null) as never })).toBe(false);
  });

  it('is listed, marked and reported when its schema cannot be expressed', () => {
    const { op, warn, base } = operation({ config: { request: { body: z.object({ at: z.date() }) } } });
    expect(op).toMatchObject({ responses: { '200': { description: 'OK' } }, 'x-request-described': false });
    expect(op.requestBody).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ route: `post ${base}`, part: 'body' }),
      expect.stringContaining('cannot be published'),
    );
  });

  it('is marked when its query is no object of names', () => {
    expect(marked({ config: { request: { query: z.string() } } })).toBe(false);
  });
});

describe('what is never published', () => {
  it('is a default or an example: Zod would write the value out, one taken from the environment too', () => {
    vi.stubEnv('SHAPE_SECRET', 's3cret-value');
    const schema = z.object({
      fixed: z.string().default('fixed-value'),
      called: z.string().default(() => process.env['SHAPE_SECRET']!),
      before: z.string().trim().prefault(() => process.env['SHAPE_SECRET']!),
      caught: z.string().catch(() => process.env['SHAPE_SECRET']!),
      nested: z.array(z.object({ deep: z.string().default(() => process.env['SHAPE_SECRET']!) })),
      piped: z.string().default('fixed-value').transform((v) => v.length),
      shown: z.string().meta({ examples: ['s3cret-value'], description: 'A name.' }),
      default: z.string(),
    });
    const { op } = operation({ schema: { body: schema, querystring: z.object({ q: z.string().default('fixed-value') }) } });
    vi.unstubAllEnvs();
    expect(JSON.stringify(op)).not.toMatch(/s3cret-value|fixed-value|examples/);
    expect(bodyOf(op).properties).toMatchObject({ default: { type: 'string' }, shown: { description: 'A name.' } });
    expect(bodyOf(op).required).not.toContain('called');
  });
});

describe('the request itself', () => {
  it('is validated by the schema and never by the description', async () => {
    const strict = z.object({ a: z.string() }).strict();
    const described = operation({ config: { request: { body: strict } }, handler: async (request) => request.body });
    const answer = await described.app.inject({ method: 'POST', url: described.base, payload: { b: 1 } });
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ b: 1 });
    const held = operation({ schema: { body: strict }, handler: async (request) => request.body });
    expect((await held.app.inject({ method: 'POST', url: held.base, payload: { b: 1 } })).statusCode).toBe(400);
  });
});
