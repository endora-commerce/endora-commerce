import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  DeploymentDivergenceDeclarationSchema,
  PolicyParticipantGrantSchema,
  defineModuleManifest,
  type DivergenceDetail,
  type DivergenceKind,
  type ModuleManifest,
} from './modules.js';

/**
 * `specs/188-policy-points/` T004 and T063 (FR-002, FR-003, FR-023;
 * `data-model.md` §1, §2): the manifest fields a point's owner and its
 * contributors declare, and the two optional fields of a deployment's
 * divergence declaration.
 */

const base = (over: Partial<ModuleManifest> & { id: string }): ModuleManifest =>
  ({ name: 'Fixture', version: '1.0.0', dependencies: [], ...over }) as ModuleManifest;

const point = {
  id: 'widgets.screening',
  combiner: 'chain' as const,
  budgetMs: 500,
  onFailure: 'refuse' as const,
  defaultReasonCodes: ['mode_auto'],
};

const contribution = {
  point: 'widgets.screening',
  id: 'registry-confirmed',
  reasonCodes: ['registry_confirmed'],
  reason: 'Holds a widget whose registry entry was not confirmed, so a person checks it.',
};

describe('policyPoints on the owner (188 T004, FR-002)', () => {
  it('accepts a point prefixed by the manifest id', () => {
    const manifest = defineModuleManifest(base({ id: 'widgets', policyPoints: [point] }));
    expect(manifest.policyPoints).toEqual([point]);
  });

  it('refuses a point not prefixed by the manifest id, naming both', () => {
    expect(() => defineModuleManifest(base({ id: 'gadgets', policyPoints: [point] }))).toThrow(
      /"gadgets".*widgets\.screening/,
    );
  });

  it('refuses one point declared twice', () => {
    expect(() => defineModuleManifest(base({ id: 'widgets', policyPoints: [point, point] }))).toThrow(/twice/);
  });
});

describe('policyContributions on the contributor (188 T004, FR-003)', () => {
  it('accepts a contribution and keeps it beside a dependency on the owner (research R-2)', () => {
    const manifest = defineModuleManifest(
      base({ id: 'acme_rules', dependencies: ['widgets'], policyContributions: [contribution] }),
    );
    expect(manifest.dependencies).toEqual(['widgets']);
    expect(manifest.policyContributions).toEqual([contribution]);
  });

  it('refuses a duplicate (point, id)', () => {
    expect(() =>
      defineModuleManifest(base({ id: 'acme_rules', policyContributions: [contribution, contribution] })),
    ).toThrow(/widgets\.screening#registry-confirmed.*twice/);
  });

  it('refuses a contribution to a point the module owns itself', () => {
    expect(() => defineModuleManifest(base({ id: 'widgets', policyContributions: [contribution] }))).toThrow(
      /its own point/,
    );
  });

  it('accepts the same participant id on two points', () => {
    const other = { ...contribution, point: 'gadgets.screening' };
    expect(() =>
      defineModuleManifest(base({ id: 'acme_rules', policyContributions: [contribution, other] })),
    ).not.toThrow();
  });
});

describe('DeploymentDivergenceDeclarationSchema.policyOrder (188 T004, data-model.md §1.3)', () => {
  it('is optional: an absent value parses as undefined', () => {
    const parsed = DeploymentDivergenceDeclarationSchema.parse({});
    expect(parsed.policyOrder).toBeUndefined();
    expectTypeOf<undefined>().toMatchTypeOf<typeof parsed.policyOrder>();
  });

  it('parses a ranking and refuses one naming a single module', () => {
    expect(
      DeploymentDivergenceDeclarationSchema.parse({ policyOrder: { 'widgets.screening': ['acme_a', 'acme_b'] } })
        .policyOrder,
    ).toEqual({ 'widgets.screening': ['acme_a', 'acme_b'] });
    expect(DeploymentDivergenceDeclarationSchema.safeParse({ policyOrder: { 'widgets.screening': ['acme_a'] } }).success).toBe(
      false,
    );
    expect(DeploymentDivergenceDeclarationSchema.safeParse({ policyOrder: { 'not-a-point': ['a', 'b'] } }).success).toBe(
      false,
    );
  });
});

describe('the divergence kinds (188 T004, data-model.md §2)', () => {
  it('includes policy-participant and policy-participant-grant, with their details', () => {
    expectTypeOf<'policy-participant'>().toMatchTypeOf<DivergenceKind>();
    expectTypeOf<'policy-participant-grant'>().toMatchTypeOf<DivergenceKind>();
    const participant: DivergenceDetail = {
      kind: 'policy-participant',
      point: 'widgets.screening',
      combiner: 'chain',
      participantId: 'registry-confirmed',
      position: null,
      override: null,
    };
    const grant: DivergenceDetail = { kind: 'policy-participant-grant', point: 'widgets.screening', packageName: '@acme/x' };
    expect([participant.kind, grant.kind]).toEqual(['policy-participant', 'policy-participant-grant']);
  });
});

// ---------------------------------------------------------------------------
// T063 — policyParticipantGrants (FR-023, contracts/policy-points-api.md §9)
// ---------------------------------------------------------------------------

const grant = {
  moduleId: 'acme_credit_check',
  packageName: '@acme/endora-credit-check',
  reason:
    'Holds a new business whose credit score from the bureau this shop contracts is below the ' +
    'threshold agreed with finance, so a person reviews it before it can order on terms.',
};

const issuesOf = (value: unknown): string[] => {
  const parsed = DeploymentDivergenceDeclarationSchema.safeParse(value);
  return parsed.success ? [] : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
};

describe('DeploymentDivergenceDeclarationSchema.policyParticipantGrants (188 T063, FR-023)', () => {
  it('is optional: an absent value parses as undefined', () => {
    expect(DeploymentDivergenceDeclarationSchema.parse({}).policyParticipantGrants).toBeUndefined();
  });

  it('parses the example of contracts/policy-points-api.md §9', () => {
    const declaration = {
      omittedModules: [],
      decorationOrder: {},
      commandHookOrder: {},
      policyOrder: {},
      policyParticipantGrants: { 'organizations.moderation': [grant] },
      reasons: {},
    };
    expect(DeploymentDivergenceDeclarationSchema.parse(declaration).policyParticipantGrants).toEqual({
      'organizations.moderation': [grant],
    });
    expect(PolicyParticipantGrantSchema.parse(grant)).toEqual(grant);
  });

  it('refuses a malformed point id, module id, missing package name and a reason out of 20..800', () => {
    expect(issuesOf({ policyParticipantGrants: { moderation: [grant] } })).not.toEqual([]);
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [{ ...grant, moduleId: 'Acme' }] } })).not.toEqual([]);
    const { packageName: _drop, ...noPackage } = grant;
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [noPackage] } })).not.toEqual([]);
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [{ ...grant, reason: 'x'.repeat(19) }] } })).not.toEqual([]);
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [{ ...grant, reason: 'x'.repeat(801) }] } })).not.toEqual([]);
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [{ ...grant, reason: 'x'.repeat(800) }] } })).toEqual([]);
  });

  it('refuses an empty array, a module granted twice under one point, and an unknown key in an entry', () => {
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [] } })).not.toEqual([]);
    const twice = issuesOf({ policyParticipantGrants: { 'organizations.moderation': [grant, grant] } });
    expect(twice.join('\n')).toMatch(/policyParticipantGrants\.organizations\.moderation\.1\.moduleId: .*acme_credit_check/);
    expect(issuesOf({ policyParticipantGrants: { 'organizations.moderation': [{ ...grant, points: ['x'] }] } })).not.toEqual([]);
  });

  it('stays strict: a misspelt policyParticipantGrant is refused by name', () => {
    const issues = issuesOf({ policyParticipantGrant: {} });
    expect(issues.join('\n')).toMatch(/policyParticipantGrant\b/);
  });
});
