import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { overlayModulesFor } from './overlay-runtime.js';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('overlayModulesFor', () => {
  it('names the backend build to rebuild an overlay module that was never compiled', () => {
    // Not the root `pnpm run build`: it goes on to the admin, whose `endora generate`
    // stops until `divergence.ts` explains the port or screen a new module adds.
    const root = mkdtempSync(join(tmpdir(), 'overlay-runtime-'));
    made.push(root);
    const sources = join(root, 'src');
    mkdirSync(join(sources, 'apps/acme/modules/store_notice'), { recursive: true });
    writeFileSync(join(sources, 'apps/acme/modules/store_notice/manifest.ts'), 'export default {};\n');
    const modules = overlayModulesFor(
      { deploymentRoot: join(root, 'dist'), deploymentSourceRoot: sources },
      { DEPLOYMENT: 'acme' },
      () => [],
    );
    expect(() => modules.ids()).toThrow(/was never compiled[\s\S]*\nRebuild: pnpm -C backend run build$/);
  });
});
