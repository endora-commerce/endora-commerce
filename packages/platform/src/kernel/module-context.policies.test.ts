import { definePolicyPoint, toPolicyPointDeclaration } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EventBus } from '../events/index.js';
import { composeModules } from './compose.js';
import { createRootContainer } from './container.js';
import { createModuleContext, createModuleRegistrationSink } from './module-context.js';
import { PolicyRegistry } from './policies/registry.js';

/**
 * `specs/188-policy-points/` T014 (FR-001, FR-003, `contracts/policy-points-api.md`
 * §2): `ctx.policyPoint` and `ctx.policyParticipants` stamp the registering
 * module's id, refuse once composition has sealed the registry, and resolve
 * nothing while modules register.
 */

const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
const POINT = definePolicyPoint({
  id: 'widgets.screening',
  combiner: 'chain',
  input: z.object({}),
  verdict: z.object({ ok: z.boolean() }),
  defaultReasonCodes: [],
});
const REASON = 'Refines the widget screening for this test composition.';
const POLICIES = {
  policyPoints: [{ moduleId: 'widgets', ...toPolicyPointDeclaration(POINT) }],
  policyContributions: [{ moduleId: 'acme_rules', point: POINT.id, id: 'refine', reasonCodes: [], reason: REASON }],
  moduleDependencies: { acme_rules: ['widgets'] },
};

const context = (moduleId: string, registry?: PolicyRegistry) =>
  createModuleContext({
    module: { id: moduleId, version: '1.0.0' },
    container: createRootContainer(),
    eventBus: new EventBus(),
    sink: createModuleRegistrationSink(),
    log,
    ...(registry === undefined ? {} : { policyRegistry: registry }),
  });

describe('ModuleContext policy seams (188 T014)', () => {
  it("stamps the registering module's id, never one the entry names", () => {
    const registry = new PolicyRegistry();
    context('widgets', registry).policyPoint(POINT, { default: () => ({ ok: true }) });
    context('acme_rules', registry).policyParticipants([
      { id: 'refine', point: POINT, decide: (_i: unknown, previous: { ok: boolean }) => previous, moduleId: 'widgets' } as never,
    ]);
    registry.seal(POLICIES, { origins: { widgets: 'core', acme_rules: 'deployment' }, installedPackageNames: {} });
    expect(registry.plan().items.map((item) => `${item.module}#${item.participantId}`)).toEqual([
      'widgets#default',
      'acme_rules#refine',
    ]);
  });

  it('refuses both seams without a registry', () => {
    expect(() => context('widgets').policyPoint(POINT, { default: () => ({ ok: true }) })).toThrow(/no policy registry/);
    expect(() => context('acme_rules').policyParticipants([])).toThrow(/no policy registry/);
  });

  it('resolves nothing while modules register, and refuses both seams once the composition sealed', async () => {
    const registry = new PolicyRegistry();
    let evaluated: Promise<unknown> | undefined;
    const composed = composeModules(
      [
        {
          id: 'widgets',
          version: '1.0.0',
          registerModule: (ctx) => {
            const evaluator = ctx.policyPoint(POINT, { default: () => ({ ok: true }) });
            // Registration resolves nothing: an evaluation before the seal refuses.
            evaluated = evaluator.evaluate({}).catch((error: unknown) => error);
          },
        },
        {
          id: 'acme_rules',
          version: '1.0.0',
          registerModule: (ctx) => ctx.policyParticipants([{ id: 'refine', point: POINT, decide: (_i, previous) => previous }]),
        },
      ],
      { container: createRootContainer(), eventBus: new EventBus(), log, policyRegistry: registry, policies: POLICIES },
    );
    expect(registry.isSealed).toBe(true);
    expect(String(await evaluated)).toMatch(/not sealed/);
    expect(() => composed.contextFor('acme_rules').policyParticipants([])).toThrow(/sealed/);
    expect(() => composed.contextFor('widgets').policyPoint(POINT, { default: () => ({ ok: true }) })).toThrow(/sealed/);
  });
});
