import { definePolicyPoint, toPolicyPointDeclaration } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { withSystemScope } from '../../tenancy/escape-hatch.js';
import type { PlatformLogger } from '../logging.js';
import { PolicyRegistry } from './registry.js';

/**
 * `specs/188-policy-points/` T013 (FR-007, research R-5): a `chain`
 * participant that returns without reading `previous`, and has not declared
 * itself an override, is flagged `observedOverride` and logged once.
 */

const REF = definePolicyPoint({
  id: 'owner.screening',
  combiner: 'chain',
  input: z.object({}),
  verdict: z.object({ policy: z.enum(['refuse', 'join']) }),
  defaultReasonCodes: [],
});
const REASON = 'A fixture participant that may or may not read the previous verdict.';

function compose(overrides: boolean) {
  const warns: unknown[][] = [];
  const log: PlatformLogger = { info: () => undefined, error: () => undefined, warn: (...args: unknown[]) => void warns.push(args) };
  const registry = new PolicyRegistry({ log });
  const evaluator = registry.definePoint('owner', REF, { default: () => ({ policy: 'refuse' as const }) });
  registry.registerParticipants('acme_always', [{ id: 'always-join', point: REF, decide: () => ({ policy: 'join' as const }) }]);
  registry.registerParticipants('acme_refine', [{ id: 'refine', point: REF, decide: (_i, previous) => ({ policy: previous.policy }) }]);
  registry.seal(
    {
      policyPoints: [{ moduleId: 'owner', ...toPolicyPointDeclaration(REF) }],
      policyContributions: [
        { moduleId: 'acme_always', point: REF.id, id: 'always-join', reasonCodes: [], reason: REASON, ...(overrides ? { overrides: true } : {}) },
        { moduleId: 'acme_refine', point: REF.id, id: 'refine', reasonCodes: [], reason: REASON },
      ],
      moduleDependencies: { acme_refine: ['acme_always'] },
    },
    { origins: { owner: 'core', acme_always: 'deployment', acme_refine: 'deployment' }, installedPackageNames: {} },
  );
  return { registry, evaluator, warns };
}

describe('override tracking (188 T013, FR-007)', () => {
  it('flags an undeclared participant that never reads previous, and logs it once', async () => {
    const { registry, evaluator, warns } = compose(false);
    const before = registry.plan().items.find((item) => item.module === 'acme_always');
    expect(before?.observedOverride).toBe(false);
    await withSystemScope('override test', async () => {
      await evaluator.evaluate({});
      await evaluator.evaluate({});
    });
    const items = registry.plan().items;
    expect(items.find((item) => item.module === 'acme_always')?.observedOverride).toBe(true);
    expect(items.find((item) => item.module === 'acme_refine')?.observedOverride).toBe(false);
    const overrideWarns = warns.filter(([, message]) => message === 'kernel.policy-override');
    expect(overrideWarns).toHaveLength(1);
    expect(overrideWarns[0]![0]).toEqual({ module: 'acme_always', participantId: 'always-join', point: 'owner.screening' });
  });

  it('does not flag a declared override', async () => {
    const { registry, evaluator, warns } = compose(true);
    await withSystemScope('override test', () => evaluator.evaluate({}));
    const item = registry.plan().items.find((entry) => entry.module === 'acme_always');
    expect(item).toMatchObject({ declaredOverride: true, observedOverride: false });
    expect(warns.filter(([, message]) => message === 'kernel.policy-override')).toHaveLength(0);
  });
});
