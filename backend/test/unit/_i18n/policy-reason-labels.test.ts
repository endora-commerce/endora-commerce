import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SUPPORTED_LANGUAGES, policyReasonLabelKey } from '@endora-commerce/contracts';
import { REGISTERED_MANIFESTS } from '../../../src/lifecycle/registered-manifests.js';

/**
 * `specs/188-policy-points/` FR-041 (`contracts/admin-and-introspection.md`
 * §5) — every reason code a module declares for a policy point is labelled in
 * that module's own bundle, in every shipped language: a point's
 * `defaultReasonCodes` in its owner's, a contribution's `reasonCodes` in the
 * contributor's, each under `<pointId>.reason.<code>`. The admin answers the
 * code when a label is missing, so a gap here is silent on screen.
 */
function bundleOf(entry: (typeof REGISTERED_MANIFESTS)[number], language: string): Record<string, string> {
  const bundlesDir = entry.manifest.i18n?.bundlesDir;
  if (!bundlesDir) return {};
  const path = join(dirname(entry.filePath), bundlesDir, `${language}.json`);
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Record<string, string>) : {};
}

const declaring = REGISTERED_MANIFESTS.filter(
  (entry) => (entry.manifest.policyPoints?.length ?? 0) > 0 || (entry.manifest.policyContributions?.length ?? 0) > 0,
);

describe('policy reason codes are labelled in the declaring module’s bundles (188 FR-041)', () => {
  it('reads at least the organizations moderation point (sanity)', () => {
    expect(declaring.map((entry) => entry.manifest.id)).toContain('organizations');
  });

  it.each(declaring.map((entry) => [entry.manifest.id, entry] as const))('module "%s" labels every reason code it declares', (_id, entry) => {
    const keys = [
      ...(entry.manifest.policyPoints ?? []).flatMap((point) => point.defaultReasonCodes.map((code) => policyReasonLabelKey(point.id, code))),
      ...(entry.manifest.policyContributions ?? []).flatMap((contribution) =>
        contribution.reasonCodes.map((code) => policyReasonLabelKey(contribution.point, code)),
      ),
    ];
    const problems: string[] = [];
    for (const language of SUPPORTED_LANGUAGES) {
      const bundle = bundleOf(entry, language);
      for (const key of keys) if (!bundle[key]?.trim()) problems.push(`${language}.json ${key}: missing`);
    }
    expect(problems).toEqual([]);
  });
});
