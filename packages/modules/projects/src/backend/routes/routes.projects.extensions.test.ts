import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerProjectRoutes, type ProjectRoutesDeps } from './routes.projects.js';

/**
 * `specs/193-admin-form-extensions/` WP-E2, T046 (FR-013, FR-015, D-300.1) —
 * the Project's read wire and its slot values on the create, at the route.
 *
 * - `GET …/projects/:id?extensions=…` hands the Project it authorised to the
 *   platform's extension reader on `projects`' table, once, and answers what
 *   it attached as `extensions`; without the parameter it asks nothing and the
 *   detail is what it was.
 * - `POST …/projects` takes `extensions` off the body and hands it to the
 *   create as the Command's `extensions`; the rest of the body is what it was.
 * - `PATCH …/projects/:id` hands the body, `extensions` included, to the edit,
 *   which routes it to `projects.project.update` (D-300.66), and answers the
 *   requested modules' values as the detail does (D-300.67), so a slot save
 *   shows what it saved.
 *
 * The database-backed proof — the Command refusing an unclaimed key and the
 * hook's row committing with the Project — is
 * `backend/test/contract/projects/admin-project-extensions.contract.test.ts`.
 */

const ID = '00000000-0000-4000-8000-000000193e31';
const DETAIL = { id: ID, number: 'PRJ-000193', title: 'Fit-out' };
const EM = { marker: 'em' };
const BODY = { title: 'Fit-out', organizationIds: [], stages: [{ name: 'Design', color: '#3b82f6' }] };

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(overrides: Partial<ProjectRoutesDeps> = {}) {
  const attach = vi.fn(async () => new Map([[ID, { acme_erp: { erpCode: 'E-0' } }]]));
  const get = vi.fn(async () => ({ ...DETAIL }));
  const create = vi.fn(async () => ({ ...DETAIL }));
  const update = vi.fn(async () => ({ ...DETAIL }));
  app = Fastify();
  // The composition root's Zod compiler is not this test's subject: bodies reach the handler as sent.
  app.setValidatorCompiler(() => (data) => ({ value: data }));
  app.setErrorHandler((error: { statusCode?: number; code?: string }, _request, reply) =>
    reply.code(error.statusCode ?? (error.code === undefined ? 400 : 500)).send({ error: { code: error.code } }),
  );
  app.decorateRequest('responseLanguage', async () => 'en');
  await registerProjectRoutes(app, {
    projectReadService: { get } as never,
    projectService: { create, update } as never,
    requireAdmin: () => async () => undefined,
    schemaExtensionReads: { attach },
    emFactory: () => EM as never,
    ...overrides,
  });
  return { attach, get, create, update };
}

describe('the project detail read wire (FR-015, D-300.1)', () => {
  it('attaches the requested modules’ values from projects’ table, once, as extensions', async () => {
    const { attach } = await serve();
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${ID}?extensions=acme_erp,acme_crm` });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ data: { ...DETAIL, extensions: { acme_erp: { erpCode: 'E-0' } } } });
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith(EM, 'projects', [{ ...DETAIL }], ['acme_erp', 'acme_crm']);
  });

  it('answers an empty extensions object for a Project no requested module serves', async () => {
    await serve({ schemaExtensionReads: { attach: async () => new Map() } });
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${ID}?extensions=nobody_here` });
    expect(res.json()).toEqual({ data: { ...DETAIL, extensions: {} } });
  });

  it('answers exactly as before without the parameter, asking nothing', async () => {
    const { attach } = await serve();
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${ID}` });
    expect(res.json()).toEqual({ data: { ...DETAIL } });
    expect(attach).not.toHaveBeenCalled();
  });

  it('refuses a malformed list before reading anything', async () => {
    const { attach, get } = await serve();
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${ID}?extensions=Not-A-Module` });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(get).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it('reads the Project first: a refused read answers before any loader runs', async () => {
    const refused = Object.assign(new Error('not found'), { statusCode: 404, code: 'PROJECT_NOT_FOUND' });
    const { attach } = await serve({ projectReadService: { get: async () => Promise.reject(refused) } as never });
    const res = await app!.inject({ method: 'GET', url: `/api/v1/admin/projects/${ID}?extensions=acme_erp` });
    expect(res.statusCode).toBe(404);
    expect(attach).not.toHaveBeenCalled();
  });
});

describe('extensions on the project create (FR-013)', () => {
  it('hands extensions to the create as the Command’s, and the rest of the body as it was', async () => {
    const { create } = await serve();
    const extensions = { acme_erp: { erpCode: 'E-1' } };
    const res = await app!.inject({ method: 'POST', url: '/api/v1/admin/projects', payload: { ...BODY, extensions } });
    expect(res.statusCode, res.body).toBe(201);
    expect(create).toHaveBeenCalledWith(BODY, 'en', { extensions });
  });

  it('hands no extensions when the body carries none', async () => {
    const { create } = await serve();
    const res = await app!.inject({ method: 'POST', url: '/api/v1/admin/projects', payload: BODY });
    expect(res.statusCode, res.body).toBe(201);
    expect(create).toHaveBeenCalledWith(BODY, 'en', {});
  });
});

describe('extensions on the project edit (FR-013, D-300.66, D-300.67)', () => {
  const extensions = { acme_erp: { erpCode: 'E-1' } };

  it('hands the body, extensions included, to the edit', async () => {
    const { update } = await serve();
    const res = await app!.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${ID}`, payload: { version: 3, extensions } });
    expect(res.statusCode, res.body).toBe(200);
    expect(update).toHaveBeenCalledWith(ID, { version: 3, extensions }, 'en');
    expect(res.json()).toEqual({ data: { ...DETAIL } });
  });

  it('answers the requested modules’ values, once, as the detail does', async () => {
    const { attach } = await serve();
    const res = await app!.inject({
      method: 'PATCH',
      url: `/api/v1/admin/projects/${ID}?extensions=acme_erp`,
      payload: { version: 3, extensions },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ data: { ...DETAIL, extensions: { acme_erp: { erpCode: 'E-0' } } } });
    expect(attach).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledWith(EM, 'projects', [{ ...DETAIL }], ['acme_erp']);
  });

  it('refuses a malformed list before anything is written', async () => {
    const { update, attach } = await serve();
    const res = await app!.inject({ method: 'PATCH', url: `/api/v1/admin/projects/${ID}?extensions=Not-A-Module`, payload: { version: 3 } });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(update).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });
});
