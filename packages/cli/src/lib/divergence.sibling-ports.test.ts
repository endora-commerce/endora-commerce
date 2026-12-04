import { afterEach, describe, expect, it, vi } from 'vitest';

import { deriveDivergence, type DivergenceInput, type OverlaySource } from './divergence.js';
import * as boundary from './overlay-boundary.js';

/**
 * Issue #1952, review of #2235: whether a consumer declares a sibling's port is
 * read off the overlay manifests once per module, however many resolutions ask
 * and however deep the dependency chain runs.
 */

vi.mock('./overlay-boundary.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./overlay-boundary.js')>();
  return {
    ...actual,
    readManifestDependencies: vi.fn(actual.readManifestDependencies),
    readManifestPortEdges: vi.fn(actual.readManifestPortEdges),
  };
});

afterEach(() => {
  vi.mocked(boundary.readManifestDependencies).mockClear();
  vi.mocked(boundary.readManifestPortEdges).mockClear();
});

const ROOT = 'apps/acme/modules';

function manifest(id: string, dependencies: readonly string[]): OverlaySource {
  return {
    moduleId: id,
    file: `${ROOT}/${id}/manifest.ts`,
    text: `export const manifest = { id: '${id}', version: '1.0.0', dependencies: ${JSON.stringify(dependencies)} };\n`,
  };
}

function derive(sources: readonly OverlaySource[], overlayModules: readonly string[]) {
  const input: DivergenceInput = {
    deployment: 'acme',
    overlayRoot: ROOT,
    overlayModules,
    sources,
    routes: new Map(),
    owners: new Map([
      ['acmeLoyaltyReadPort', 'acme_loyalty'],
      ['acmeLoyaltyWritePort', 'acme_loyalty'],
    ]),
    rootSupplied: new Set(),
    declaration: { omittedModules: [], decorationOrder: {}, reasons: {} },
    seams: [],
  };
  return deriveDivergence(input);
}

describe('sibling port declarations are read once per module', () => {
  it('parses each manifest once, for many resolutions over a transitive chain', () => {
    const calls = Array.from({ length: 6 }, (_, index) =>
      `  const p${String(index)} = lazyPort<unknown>(ctx, '${index % 2 === 0 ? 'acmeLoyaltyReadPort' : 'acmeLoyaltyWritePort'}');`,
    ).join('\n');
    const sources: OverlaySource[] = [
      manifest('acme_overlay', ['acme_bridge']),
      manifest('acme_bridge', ['acme_hub']),
      manifest('acme_hub', ['acme_loyalty']),
      manifest('acme_loyalty', []),
      {
        moduleId: 'acme_overlay',
        file: `${ROOT}/acme_overlay/backend.ts`,
        text: `import { lazyPort } from '@endora-commerce/platform/kernel';\nexport function registerModule(ctx) {\n${calls}\n}\n`,
      },
    ];
    const result = derive(sources, ['acme_overlay', 'acme_bridge', 'acme_hub', 'acme_loyalty']);
    expect(result.findings.filter((finding) => finding.kind === 'undeclared-port-dependency')).toEqual([]);

    const byFile = (spy: { mock: { calls: unknown[][] } }): Record<string, number> => {
      const counts: Record<string, number> = {};
      for (const [, file] of spy.mock.calls) counts[file as string] = (counts[file as string] ?? 0) + 1;
      return counts;
    };
    for (const count of Object.values(byFile(vi.mocked(boundary.readManifestDependencies)))) {
      expect(count).toBe(1);
    }
    for (const count of Object.values(byFile(vi.mocked(boundary.readManifestPortEdges)))) {
      expect(count).toBe(1);
    }
  });
});
