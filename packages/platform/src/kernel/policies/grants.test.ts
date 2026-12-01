import { definePolicyPoint, toPolicyPointDeclaration, type ModuleOrigin } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { InvalidPolicyParticipantGrantError, PackagePolicyParticipantNotGrantedError } from './errors.js';
import { PolicyRegistry, type PolicyCompositionInput } from './registry.js';

/**
 * `specs/188-policy-points/` T067 (FR-013, FR-023 – FR-025, D-295 item 5):
 * a package (origin `package`) takes part in a point only under a grant in
 * the deployment's `divergence.ts`, a grant admits it to that point and to no
 * other, and a grant that describes nothing refuses the boot.
 */

const input = z.object({ n: z.number() });
const verdict = z.object({ verdict: z.enum(['approve', 'hold']) });
const point = (id: string) =>
  definePolicyPoint({
    id,
    combiner: 'commutative',
    input,
    verdict,
    decision: z.enum(['approve', 'hold']),
    combine: (outcomes) => (outcomes.some((o) => o.verdict.verdict === 'hold') ? 'hold' : 'approve'),
    defaultReasonCodes: [],
  });
const A = point('owner.moderation');
const B = point('owner.screening');
const REASON = 'Holds a business whose credit score is below the threshold agreed with finance.';

const grant = (moduleId: string, packageName = '@acme/credit') => ({ moduleId, packageName, reason: REASON });

interface Setup {
  readonly origins: Record<string, ModuleOrigin>;
  readonly names?: Record<string, string>;
  readonly contributions?: readonly { moduleId: string; point: typeof A }[];
  readonly grants?: PolicyCompositionInput['policyParticipantGrants'];
  readonly points?: readonly (typeof A)[];
}

function compose(setup: Setup): PolicyRegistry {
  const registry = new PolicyRegistry();
  const points = setup.points ?? [A, B];
  for (const ref of points) registry.definePoint('owner', ref, { default: () => ({ verdict: 'approve' as const }) });
  const contributions = setup.contributions ?? [];
  for (const { moduleId, point: ref } of contributions) {
    registry.registerParticipants(moduleId, [{ id: 'check', point: ref, decide: () => ({ verdict: 'hold' as const }) }]);
  }
  registry.seal(
    {
      policyPoints: points.map((ref) => ({ moduleId: 'owner', ...toPolicyPointDeclaration(ref) })),
      policyContributions: contributions.map(({ moduleId, point: ref }) => ({
        moduleId,
        point: ref.id,
        id: 'check',
        reasonCodes: [],
        reason: REASON,
      })),
      moduleDependencies: {},
      ...(setup.grants === undefined ? {} : { policyParticipantGrants: setup.grants }),
    },
    { origins: { owner: 'core', ...setup.origins }, installedPackageNames: setup.names ?? {} },
  );
  return registry;
}

describe('package participants need a grant (188 T067, FR-013)', () => {
  it('refuses an ungranted package participant, naming the module, the point, the field and divergence.ts', () => {
    let error: unknown;
    try {
      compose({ origins: { acme_credit: 'package' }, names: { acme_credit: '@acme/credit' }, contributions: [{ moduleId: 'acme_credit', point: A }] });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(PackagePolicyParticipantNotGrantedError);
    const message = (error as Error).message;
    for (const part of ['acme_credit', 'owner.moderation', 'policyParticipantGrants', 'divergence.ts']) expect(message).toContain(part);
  });

  it('admits every participant a granted package declares for the point, with origin package and granted true', () => {
    const registry = compose({
      origins: { acme_credit: 'package' },
      names: { acme_credit: '@acme/credit' },
      contributions: [{ moduleId: 'acme_credit', point: A }],
      grants: { 'owner.moderation': [grant('acme_credit')] },
    });
    const item = registry.plan().items.find((entry) => entry.module === 'acme_credit');
    expect(item).toMatchObject({ point: 'owner.moderation', origin: 'package', granted: true });
  });

  it('refuses a package granted on point A that contributes to point B', () => {
    expect(() =>
      compose({
        origins: { acme_credit: 'package' },
        names: { acme_credit: '@acme/credit' },
        contributions: [
          { moduleId: 'acme_credit', point: A },
          { moduleId: 'acme_credit', point: B },
        ],
        grants: { 'owner.moderation': [grant('acme_credit')] },
      }),
    ).toThrow(PackagePolicyParticipantNotGrantedError);
  });

  it('reads origin from the origin map only: a core-origin installed package needs no grant, and an unmapped module is core', () => {
    const registry = compose({
      origins: { organizations_pkg: 'core' },
      names: { organizations_pkg: '@endora-commerce/mod-organizations-pkg' },
      contributions: [
        { moduleId: 'organizations_pkg', point: A },
        { moduleId: 'unmapped', point: A },
      ],
    });
    expect(registry.plan().items.filter((item) => !item.isDefault).map((item) => [item.module, item.origin, item.granted])).toEqual([
      ['organizations_pkg', 'core', false],
      ['unmapped', 'core', false],
    ]);
  });
});

describe('a grant must describe something (188 T067, FR-024)', () => {
  const causeOf = (setup: Setup): string | undefined => {
    try {
      compose(setup);
    } catch (error) {
      if (error instanceof InvalidPolicyParticipantGrantError) {
        expect(error.message).toContain('policyParticipantGrants');
        expect(error.message).toContain(error.pointId);
        expect(error.message).toContain(error.moduleId);
        return error.cause;
      }
      throw error;
    }
    return undefined;
  };
  const pkg = { origins: { acme_credit: 'package' as const }, names: { acme_credit: '@acme/credit' } };

  it('unknown-point: no composed module declares it, including a point whose owner is not composed', () => {
    expect(causeOf({ ...pkg, grants: { 'owner.unknownPoint': [grant('acme_credit')] } })).toBe('unknown-point');
    expect(causeOf({ ...pkg, points: [A], grants: { 'owner.screening': [grant('acme_credit')] } })).toBe('unknown-point');
  });

  it('unknown-module: the composition holds no such module', () => {
    expect(causeOf({ ...pkg, grants: { 'owner.moderation': [grant('ghost')] } })).toBe('unknown-module');
  });

  it('not-a-package: a core module, a deployment module, and a first-party installed package of origin core', () => {
    for (const origin of ['core', 'deployment'] as const) {
      expect(
        causeOf({ origins: { acme_credit: origin }, contributions: [{ moduleId: 'acme_credit', point: A }], grants: { 'owner.moderation': [grant('acme_credit')] } }),
        origin,
      ).toBe('not-a-package');
    }
    expect(
      causeOf({
        origins: { organizations_pkg: 'core' },
        names: { organizations_pkg: '@endora-commerce/mod-organizations-pkg' },
        contributions: [{ moduleId: 'organizations_pkg', point: A }],
        grants: { 'owner.moderation': [grant('organizations_pkg', '@endora-commerce/mod-organizations-pkg')] },
      }),
    ).toBe('not-a-package');
  });

  it('package-name-mismatch: the right module id installed under another package name, as an npm alias would', () => {
    expect(
      causeOf({
        origins: { acme_credit: 'package' },
        names: { acme_credit: 'lookalike-credit' },
        contributions: [{ moduleId: 'acme_credit', point: A }],
        grants: { 'owner.moderation': [grant('acme_credit')] },
      }),
    ).toBe('package-name-mismatch');
  });

  it('unused: the package declares no participation for the point', () => {
    expect(causeOf({ ...pkg, grants: { 'owner.moderation': [grant('acme_credit')] } })).toBe('unused');
  });
});
