import { defineModuleManifest, type ModuleManifest } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { runStatusCommand } from './status.js';
import type { OperatorRuntime } from './operator-runtime.js';

/**
 * `specs/188-policy-points/` T027 (FR-017, `contracts/admin-and-introspection.md`
 * §4): `module:status <id>` prints the points a module declares and the points
 * it contributes to, from the manifests alone — it composes nothing (D-157.2).
 */

const REASON = 'Refines the fixture decision so the status block has something to print.';

const MANIFESTS: Record<string, ModuleManifest> = {
  organizations: defineModuleManifest({
    id: 'organizations',
    name: 'Organizations',
    version: '1.0.0',
    dependencies: [],
    policyPoints: [
      { id: 'organizations.moderation', combiner: 'commutative', budgetMs: 5000, onFailure: 'substitute', defaultReasonCodes: ['mode_auto'] },
      { id: 'organizations.registrationConflict', combiner: 'chain', budgetMs: 300, onFailure: 'refuse', defaultReasonCodes: [] },
    ],
  }),
  acme_rules: defineModuleManifest({
    id: 'acme_rules',
    name: 'Acme rules',
    version: '1.0.0',
    dependencies: ['organizations', 'acme_base'],
    policyContributions: [
      { point: 'organizations.moderation', id: 'registry-confirmed', reasonCodes: ['registry_confirmed', 'registry_not_confirmed'], reason: REASON },
      { point: 'organizations.registrationConflict', id: 'join', reasonCodes: [], reason: REASON },
    ],
  }),
  acme_base: defineModuleManifest({
    id: 'acme_base',
    name: 'Acme base',
    version: '1.0.0',
    dependencies: [],
    policyContributions: [{ point: 'organizations.registrationConflict', id: 'base', reasonCodes: [], reason: REASON }],
  }),
  acme_other: defineModuleManifest({
    id: 'acme_other',
    name: 'Acme other',
    version: '1.0.0',
    dependencies: [],
    policyContributions: [{ point: 'organizations.registrationConflict', id: 'other', reasonCodes: [], reason: REASON }],
  }),
};

function runtime(): { rt: OperatorRuntime; out: string[] } {
  const out: string[] = [];
  const rt: OperatorRuntime = {
    resources: () =>
      Promise.resolve({
        orm: { migrator: { getExecuted: () => Promise.resolve([]) } },
        em: () => ({ find: () => Promise.resolve([]) }),
        redis: {},
      } as never),
    entries: Object.values(MANIFESTS).map((manifest) => ({
      manifest,
      filePath: `/fixture/${manifest.id}/manifest.js`,
      origin: manifest.id === 'organizations' ? ('core' as const) : ('overlay' as const),
    })),
    out: (line: string) => void out.push(line),
    err: () => undefined,
  };
  return { rt, out };
}

describe('module:status — policy blocks (188 T027, FR-017)', () => {
  it('prints the points a module declares', async () => {
    const { rt, out } = runtime();
    await runStatusCommand(['organizations'], rt);
    const text = out.join('');
    expect(text).toContain('Policy points declared:   organizations.moderation (commutative, 5000 ms, substitute)');
    expect(text).toContain('                          organizations.registrationConflict (chain, 300 ms, refuse)');
  });

  it('prints the contributions with the reason-code count and the module-granularity chain position', async () => {
    const { rt, out } = runtime();
    await runStatusCommand(['acme_base'], rt);
    expect(out.join('')).toContain('Policy contributions:     organizations.registrationConflict#base (reason codes: 0, unordered with acme_other)');

    const second = runtime();
    await runStatusCommand(['acme_rules'], second.rt);
    const text = second.out.join('');
    expect(text).toContain('Policy contributions:     organizations.moderation#registry-confirmed (reason codes: 2)');
    expect(text).toContain('organizations.registrationConflict#join (reason codes: 0, unordered with acme_other)');
  });

  it('prints a position once the order is closed', async () => {
    const { rt, out } = runtime();
    (rt.entries as unknown as { manifest: ModuleManifest }[]).splice(3, 1);
    await runStatusCommand(['acme_rules'], rt);
    expect(out.join('')).toContain('organizations.registrationConflict#join (reason codes: 0, position 3)');
  });

  it('--json adds both arrays with the manifest shapes', async () => {
    const { rt, out } = runtime();
    await runStatusCommand(['acme_rules', '--json'], rt);
    const parsed = JSON.parse(out.join('')) as { modules: { id: string; policyPoints: unknown[]; policyContributions: unknown[] }[] };
    expect(parsed.modules[0]).toMatchObject({
      id: 'acme_rules',
      policyPoints: [],
      policyContributions: MANIFESTS['acme_rules']!.policyContributions,
    });
  });
});
