import { definePolicyPoint, PolicyPointPlanResponseSchema, toPolicyPointDeclaration } from '@endora-commerce/contracts';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildServer } from '../composition/index.js';
import { HttpError } from '../http/error-envelope.js';
import { PolicyRegistry } from '../kernel/policies/registry.js';
import { markAdminGuard, type RequireAdminFactory } from '../kernel/ports/require-admin.js';
import { registerPolicyPointAdminRoutes } from './routes.admin.js';

/**
 * `specs/188-policy-points/` T025 (FR-015, FR-026,
 * `contracts/admin-and-introspection.md` §1): the read-only plan, behind
 * `platform.modules.read`, with sorted points and items, chain positions, live
 * presence, origin and whether a grant admitted each participant.
 *
 * Served over a bare `buildServer` with the route alone, as the effective-forms
 * route test does, so it needs no database.
 */

const REASON = 'Takes part in the fixture decision so the plan has a participant to list.';
const input = z.object({});
const SCREENING = definePolicyPoint({ id: 'widgets.screening', combiner: 'chain', input, verdict: z.object({ ok: z.boolean() }), defaultReasonCodes: ['base'] });
const VOTE = definePolicyPoint({
  id: 'widgets.vote',
  combiner: 'commutative',
  input,
  verdict: z.object({ ok: z.boolean() }),
  decision: z.boolean(),
  combine: (outcomes) => outcomes.every((o) => o.verdict.ok),
  defaultReasonCodes: [],
  onParticipantFailure: () => ({ ok: false }),
  budgetMs: 2000,
});

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function serve(granted: readonly string[]) {
  const present = new Set(['widgets', 'acme_rules', 'vendor_pkg', 'zeta_rules']);
  const registry = new PolicyRegistry({ isPresent: (id) => present.has(id) });
  registry.definePoint('widgets', VOTE, { default: () => ({ ok: true }) });
  registry.definePoint('widgets', SCREENING, { default: () => ({ ok: true }) });
  registry.registerParticipants('zeta_rules', [{ id: 'veto', point: VOTE, decide: () => ({ ok: true }) }]);
  registry.registerParticipants('vendor_pkg', [{ id: 'credit', point: VOTE, decide: () => ({ ok: true }) }]);
  registry.registerParticipants('acme_rules', [{ id: 'refine', point: SCREENING, decide: (_i, p) => p }]);
  registry.seal(
    {
      policyPoints: [VOTE, SCREENING].map((ref) => ({ moduleId: 'widgets', ...toPolicyPointDeclaration(ref) })),
      policyContributions: [
        { moduleId: 'zeta_rules', point: VOTE.id, id: 'veto', reasonCodes: [], reason: REASON },
        { moduleId: 'vendor_pkg', point: VOTE.id, id: 'credit', reasonCodes: [], reason: REASON },
        { moduleId: 'acme_rules', point: SCREENING.id, id: 'refine', reasonCodes: [], reason: REASON },
      ],
      moduleDependencies: {},
      policyParticipantGrants: { [VOTE.id]: [{ moduleId: 'vendor_pkg', packageName: '@vendor/pkg', reason: REASON }] },
    },
    {
      origins: { widgets: 'core', acme_rules: 'deployment', zeta_rules: 'deployment', vendor_pkg: 'package' },
      installedPackageNames: { vendor_pkg: '@vendor/pkg' },
    },
  );
  const requireAdmin: RequireAdminFactory = (code) => markAdminGuard(async () => {
    if (!granted.includes(code as string)) throw new HttpError(403, 'FORBIDDEN', 'forbidden');
  });
  app = await buildServer({
    sessionCookieSecret: 'test-secret-do-not-use-in-production',
    openApi: { title: 'policy points test', version: 'test', serverUrl: 'http://localhost' },
    disableRateLimit: true,
    modules: [(instance): void => registerPolicyPointAdminRoutes(instance, { registry, requireAdmin })],
  });
  await app.ready();
  return { app, present };
}

describe('GET /api/v1/admin/policy-points (188 T025)', () => {
  it('answers 403 without platform.modules.read', async () => {
    const { app: server } = await serve([]);
    expect((await server.inject({ method: 'GET', url: '/api/v1/admin/policy-points' })).statusCode).toBe(403);
  });

  it('answers the schema with sorted points and items, chain positions, live presence, origin and granted', async () => {
    const { app: server, present } = await serve(['platform.modules.read']);
    const first = await server.inject({ method: 'GET', url: '/api/v1/admin/policy-points' });
    expect(first.statusCode).toBe(200);
    const plan = PolicyPointPlanResponseSchema.parse(first.json());
    expect(plan.points.map((point) => point.id)).toEqual(['widgets.screening', 'widgets.vote']);
    expect(plan.points[1]).toEqual({ id: 'widgets.vote', owner: 'widgets', combiner: 'commutative', budgetMs: 2000, onFailure: 'substitute' });
    expect(plan.items.map((item) => [item.point, item.module, item.participantId, item.position, item.origin, item.granted])).toEqual([
      ['widgets.screening', 'widgets', 'default', 1, 'core', false],
      ['widgets.screening', 'acme_rules', 'refine', 2, 'deployment', false],
      ['widgets.vote', 'vendor_pkg', 'credit', null, 'package', true],
      ['widgets.vote', 'widgets', 'default', null, 'core', false],
      ['widgets.vote', 'zeta_rules', 'veto', null, 'deployment', false],
    ]);
    present.delete('vendor_pkg');
    const second = PolicyPointPlanResponseSchema.parse((await server.inject({ method: 'GET', url: '/api/v1/admin/policy-points' })).json());
    expect(second.items.find((item) => item.module === 'vendor_pkg')?.moduleEnabled).toBe(false);
  });
});
