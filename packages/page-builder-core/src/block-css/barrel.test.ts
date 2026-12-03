// Feature 195 (`specs/195-page-builder-styling-gaps/` research R-04): the
// render half of the per-block custom CSS is in the main barrel, which the
// admin and the storefront bundle for the browser; the save half pulls in
// postcss and lives behind the backend-only `./block-css` subpath. This holds
// the line between them, so postcss never reaches a browser bundle.

import { describe, expect, it } from 'vitest';
import * as barrel from '../index.js';
import * as subpath from '../block-css.js';

describe('feature 195: the custom CSS split between the barrel and the subpath', () => {
  it('exports the render half from the main barrel', () => {
    expect(typeof barrel.scopeBlockCss).toBe('function');
    expect(typeof barrel.blockCssHash).toBe('function');
  });

  it('keeps the parser half out of the main barrel, in the subpath only', () => {
    expect('validateBlockCss' in barrel).toBe(false);
    expect('findBlockCssRefusalInTrees' in barrel).toBe(false);
    expect(typeof subpath.validateBlockCss).toBe('function');
    expect(typeof subpath.findBlockCssRefusalInTrees).toBe('function');
  });
});
