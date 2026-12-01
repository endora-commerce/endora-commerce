import { describe, expect, it } from 'vitest';
import { SEAM_CLASSIFICATION, deriveDivergence, divergenceBoundary, type DivergenceInput } from './divergence.js';

/**
 * `specs/188-policy-points/` T026 and T069 (FR-016, `contracts/admin-and-introspection.md`
 * §3): an overlay module's participation in another module's policy point,
 * and a deployment's grant to an installed package, are both rung-3 entries
 * of the divergence report.
 */

const REASON = 'Holds a new business whose tax ID the public registry did not confirm, so a person checks it.';
const GRANT_REASON =
  'Holds a new business whose credit score from the bureau this shop contracts is below the threshold agreed with finance.';

const MANIFEST = `
import { defineModuleManifest } from '@endora-commerce/contracts';
export const manifest = defineModuleManifest({
  id: 'acme_rules',
  name: 'Acme rules',
  version: '1.0.0',
  dependencies: ['organizations'],
  policyContributions: [
    { point: 'organizations.moderation', id: 'registry-confirmed', reasonCodes: ['registry_confirmed'], reason: '${REASON}' },
    { point: 'organizations.registrationConflict', id: 'always-join', reasonCodes: [], overrides: true, reason: '${REASON}' },
    { point: 'gadgets.screening', id: 'ghost', reasonCodes: [], reason: '${REASON}' },
  ],
});
`;

const KEY_MODERATION = 'policy-participant:acme_rules:organizations.moderation#registry-confirmed';
const KEY_CONFLICT = 'policy-participant:acme_rules:organizations.registrationConflict#always-join';
const KEY_GRANT = 'policy-participant-grant:acme_credit:organizations.moderation';

function derive(over: { reasons?: Record<string, string>; grants?: Record<string, { moduleId: string; packageName: string; reason: string }[]> } = {}) {
  const input: DivergenceInput = {
    deployment: 'acme',
    overlayRoot: 'backend/src/apps/acme/modules',
    overlayModules: ['acme_rules'],
    sources: [{ moduleId: 'acme_rules', file: 'backend/src/apps/acme/modules/acme_rules/manifest.ts', text: MANIFEST }],
    routes: new Map(),
    owners: new Map(),
    rootSupplied: new Set(),
    policyPoints: new Map([
      ['organizations.moderation', { owner: 'organizations', combiner: 'commutative' as const }],
      ['organizations.registrationConflict', { owner: 'organizations', combiner: 'chain' as const }],
    ]),
    coreModules: new Set(['organizations', 'customers']),
    declaration: {
      omittedModules: [],
      decorationOrder: {},
      reasons: over.reasons ?? { [KEY_MODERATION]: REASON, [KEY_CONFLICT]: REASON },
      policyParticipantGrants: over.grants ?? {
        'organizations.moderation': [{ moduleId: 'acme_credit', packageName: '@acme/credit', reason: GRANT_REASON }],
      },
    },
    seams: [],
  };
  return deriveDivergence(input);
}

describe('policy participants in the divergence report (188 T026, FR-016)', () => {
  it('classifies policyParticipants at rung 3 and policyPoint as not a seam', () => {
    expect(SEAM_CLASSIFICATION.policyParticipants).toEqual({ verdict: 'divergence', kind: 'policy-participant', rung: 3 });
    expect(SEAM_CLASSIFICATION.policyPoint).toEqual({ verdict: 'not-a-seam', why: 'a module declaring its own decision point' });
  });

  it('derives an overlay participation with the documented key and detail', () => {
    const { report } = derive();
    const moderation = report.entries.find((entry) => entry.key === KEY_MODERATION);
    expect(moderation).toEqual({
      key: KEY_MODERATION,
      kind: 'policy-participant',
      module: 'acme_rules',
      subject: 'organizations.moderation#registry-confirmed',
      owner: 'organizations',
      rung: 3,
      detail: { kind: 'policy-participant', point: 'organizations.moderation', combiner: 'commutative', participantId: 'registry-confirmed', position: null, override: null },
      reason: REASON,
    });
    expect(report.entries.find((entry) => entry.key === KEY_CONFLICT)?.detail).toMatchObject({ combiner: 'chain', override: 'declared' });
  });

  it('reports a participation on a point no manifest declares as unowned-policy-point', () => {
    const { findings, report } = derive();
    const unowned = findings.filter((finding) => finding.kind === 'unowned-policy-point');
    expect(unowned).toHaveLength(1);
    expect(unowned[0]!.detail).toMatch(/gadgets\.screening/);
    expect(report.entries.some((entry) => entry.subject.startsWith('gadgets.'))).toBe(false);
  });

  it('records both kinds, and names the boundary', () => {
    const boundary = divergenceBoundary();
    expect(boundary.recorded).toEqual(expect.arrayContaining(['policy-participant', 'policy-participant-grant']));
    expect(boundary.runtimeOnly.map((entry) => entry.fact)).toEqual(
      expect.arrayContaining(["a granted package's policy participants", 'chain position and observed overrides']),
    );
  });
});

describe('policy grants in the divergence report (188 T069, FR-016)', () => {
  it('derives a grant at rung 3, owned by the point’s owner, with the grant’s inline reason', () => {
    const { report, findings } = derive({ reasons: { [KEY_MODERATION]: REASON, [KEY_CONFLICT]: REASON } });
    expect(report.entries.find((entry) => entry.key === KEY_GRANT)).toEqual({
      key: KEY_GRANT,
      kind: 'policy-participant-grant',
      module: 'acme_credit',
      subject: 'organizations.moderation',
      owner: 'organizations',
      rung: 3,
      detail: { kind: 'policy-participant-grant', point: 'organizations.moderation', packageName: '@acme/credit' },
      reason: GRANT_REASON,
    });
    expect(findings.filter((finding) => finding.kind === 'undeclared-divergence')).toEqual([]);
  });

  it('treats a reasons key for a grant as the existing stale-reason finding', () => {
    const { findings } = derive({ reasons: { [KEY_MODERATION]: REASON, [KEY_CONFLICT]: REASON, [KEY_GRANT]: GRANT_REASON } });
    expect(findings.filter((finding) => finding.kind === 'stale-reason').map((finding) => finding.detail)).toEqual([
      expect.stringContaining(KEY_GRANT),
    ]);
  });

  it('reports a grant for an undeclared point, and a grant naming a core or overlay module of the tree', () => {
    const { findings } = derive({
      grants: {
        'gadgets.screening': [{ moduleId: 'acme_credit', packageName: '@acme/credit', reason: GRANT_REASON }],
        'organizations.moderation': [
          { moduleId: 'customers', packageName: '@endora-commerce/mod-customers', reason: GRANT_REASON },
          { moduleId: 'acme_rules', packageName: 'acme-rules', reason: GRANT_REASON },
        ],
      },
    });
    expect(findings.filter((finding) => finding.kind === 'unowned-policy-point').map((f) => f.detail).join('\n')).toMatch(
      /grant.*gadgets\.screening/,
    );
    expect(findings.filter((finding) => finding.kind === 'policy-grant-not-a-package').map((f) => f.detail)).toEqual([
      expect.stringContaining("'customers', which is a core module"),
      expect.stringContaining("'acme_rules', which is an overlay module"),
    ]);
  });
});
