import { definePolicyPoint, toPolicyPointDeclaration } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { EventBus } from '../../events/index.js';
import { withSystemScope } from '../../tenancy/escape-hatch.js';
import { composeModules } from '../compose.js';
import { createRootContainer } from '../container.js';
import { PolicyRegistry } from './registry.js';

/**
 * `specs/188-policy-points/` T029 (FR-012, Principle XVII, research R-9): a
 * switched-off contributor is skipped per evaluation and shown switched off,
 * takes part again when switched back on with no restart, a never-composed
 * owner's participations are dropped at boot, and a granted package switched
 * off keeps its grant valid.
 */

const silent = { info: () => undefined, warn: () => undefined, error: () => undefined };
const REASON = 'Holds the fixture decision so the off-state test can see who took part.';
const VOTE = definePolicyPoint({
  id: 'widgets.vote',
  combiner: 'commutative',
  input: z.object({}),
  verdict: z.object({ ok: z.boolean() }),
  decision: z.boolean(),
  combine: (outcomes) => outcomes.every((o) => o.verdict.ok),
  defaultReasonCodes: [],
});

function compose(present: Set<string>, modules: readonly string[] = ['widgets', 'acme_rules', 'vendor_pkg']) {
  const registry = new PolicyRegistry({ isPresent: (id) => present.has(id) });
  let evaluate: ((input: object) => Promise<{ decision: boolean; trace: readonly { moduleId: string; outcome: string }[] }>) | undefined;
  const entries = [
    {
      id: 'widgets',
      version: '1.0.0',
      registerModule: (ctx: Parameters<Parameters<typeof composeModules>[0][number]['registerModule']>[0]) => {
        const evaluator = ctx.policyPoint(VOTE, { default: () => ({ ok: true }) });
        evaluate = (input) => evaluator.evaluate(input as never);
      },
    },
    {
      id: 'acme_rules',
      version: '1.0.0',
      overlay: true,
      registerModule: (ctx: Parameters<Parameters<typeof composeModules>[0][number]['registerModule']>[0]) =>
        ctx.policyParticipants([{ id: 'veto', point: VOTE, decide: () => ({ ok: false }) }]),
    },
    {
      id: 'vendor_pkg',
      version: '1.0.0',
      installedPackage: true,
      origin: 'package' as const,
      installedPackageName: '@vendor/pkg',
      registerModule: (ctx: Parameters<Parameters<typeof composeModules>[0][number]['registerModule']>[0]) =>
        ctx.policyParticipants([{ id: 'credit', point: VOTE, decide: () => ({ ok: false }) }]),
    },
  ].filter((entry) => modules.includes(entry.id));
  composeModules(entries, {
    container: createRootContainer(),
    eventBus: new EventBus(),
    log: silent,
    policyRegistry: registry,
    policies: {
      policyPoints: modules.includes('widgets') ? [{ moduleId: 'widgets', ...toPolicyPointDeclaration(VOTE) }] : [],
      policyContributions: [
        { moduleId: 'acme_rules', point: VOTE.id, id: 'veto', reasonCodes: [], reason: REASON },
        { moduleId: 'vendor_pkg', point: VOTE.id, id: 'credit', reasonCodes: [], reason: REASON },
      ].filter((c) => modules.includes(c.moduleId)),
      moduleDependencies: {},
      ...(modules.includes('widgets') && modules.includes('vendor_pkg')
        ? { policyParticipantGrants: { [VOTE.id]: [{ moduleId: 'vendor_pkg', packageName: '@vendor/pkg', reason: REASON }] } }
        : {}),
    },
  });
  return { registry, evaluate: (input: object) => withSystemScope('presence test', () => evaluate!(input)) };
}

describe('presence, per evaluation (188 T029, FR-012)', () => {
  it('skips a switched-off contributor, shows it switched off, and takes it back with no restart', async () => {
    const present = new Set(['widgets', 'vendor_pkg']);
    const { registry, evaluate } = compose(present);
    const off = await evaluate({});
    expect(off.trace.find((entry) => entry.moduleId === 'acme_rules')?.outcome).toBe('skipped-absent');
    expect(registry.plan().items.find((item) => item.module === 'acme_rules')?.moduleEnabled).toBe(false);

    present.add('acme_rules');
    const on = await evaluate({});
    expect(on.trace.find((entry) => entry.moduleId === 'acme_rules')?.outcome).toBe('decided');
    expect(registry.plan().items.find((item) => item.module === 'acme_rules')?.moduleEnabled).toBe(true);
  });

  it('drops, at boot and without error, the participations of an owner never composed', () => {
    const { registry } = compose(new Set(['acme_rules']), ['acme_rules']);
    expect(registry.plan()).toEqual({ points: [], items: [] });
  });

  it('skips a granted package switched off, keeps its grant valid, and composes again without refusing', async () => {
    const present = new Set(['widgets', 'acme_rules']);
    const { registry, evaluate } = compose(present);
    const result = await evaluate({});
    expect(result.trace.find((entry) => entry.moduleId === 'vendor_pkg')?.outcome).toBe('skipped-absent');
    expect(registry.plan().items.find((item) => item.module === 'vendor_pkg')).toMatchObject({ moduleEnabled: false, granted: true });
    expect(() => compose(present)).not.toThrow();
  });
});
