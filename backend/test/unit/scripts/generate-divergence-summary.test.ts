import { describe, expect, it } from 'vitest';

import { generatorFindingLines, PREFIX } from '../../../scripts/generate-divergence.js';
import type { DivergenceFinding } from '../../../scripts/lib/divergence.js';

/**
 * Issue #1994 — `overlay:divergence` prints its findings in `check:divergence`'s own counts:
 * `findings=` is the errors, `warnings=` the warnings, never one total of both.
 */

const WARNING: DivergenceFinding = {
  kind: 'deprecated-decoration',
  deployment: 'acme',
  where: 'backend/src/apps/acme/modules/acme_overlay/backend.ts',
  detail: 'a warning',
  severity: 'warning',
};
const ERROR: DivergenceFinding = {
  kind: 'undeclared-divergence',
  deployment: 'acme',
  where: 'backend/src/apps/acme/divergence.ts',
  detail: 'no sentence',
};

describe('the generator’s findings summary (issue #1994)', () => {
  it('prints nothing over no finding', () => {
    expect(generatorFindingLines([])).toEqual([]);
  });

  it('counts errors and warnings apart, as check:divergence does', () => {
    const [summary] = generatorFindingLines([WARNING, ERROR, ERROR]);
    expect(summary).toBe(`${PREFIX} findings=2 warnings=1 (see check:divergence)`);
  });

  it('counts a run of warnings alone as findings=0', () => {
    const [summary] = generatorFindingLines([WARNING]);
    expect(summary).toBe(`${PREFIX} findings=0 warnings=1 (see check:divergence)`);
  });

  it('lists the errors first, then the warnings under their own heading', () => {
    expect(generatorFindingLines([WARNING, ERROR])).toEqual([
      `${PREFIX} findings=1 warnings=1 (see check:divergence)`,
      `  [undeclared-divergence] ${ERROR.where}: ${ERROR.detail}`,
      'warnings:',
      `  [deprecated-decoration] ${WARNING.where}: ${WARNING.detail}`,
    ]);
  });
});
