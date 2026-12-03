import { ERROR_CODES } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { assertBlockCss } from './block-css-guard.js';

/** `specs/195-page-builder-styling-gaps/` FR-005, T013: the cms half of the save guard. */
describe('assertBlockCss (feature 195)', () => {
  const tree = (customCss: unknown) => ({ root: { props: {} }, content: [{ type: 'cms.Hero', props: { id: 'h', customCss } }], zones: {} });

  it('passes a tree with valid or no custom CSS', () => {
    expect(() => assertBlockCss({ en: tree('--cmsc-hero-media-max-h: 60svh;') })).not.toThrow();
    expect(() => assertBlockCss({ en: tree(undefined), pl: { content: [] } })).not.toThrow();
  });

  it('refuses the first refused block with 422 PAGE_BUILDER_BLOCK_CSS_INVALID, its details filling the sentence', () => {
    let err: unknown;
    try {
      assertBlockCss({ en: tree('a { color: red; }\nb { background: url(x.png); }') });
    } catch (error) {
      err = error;
    }
    expect(err).toMatchObject({
      statusCode: 422,
      code: ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID,
      details: { blockType: 'cms.Hero', reason: 'resource', construct: 'url(', line: 2 },
    });
  });

  it('always fills line and column, even for a refusal with no position', () => {
    let err: unknown;
    try {
      assertBlockCss({ en: tree(`color: red;${' '.repeat(4000)}`) });
    } catch (error) {
      err = error;
    }
    expect(err).toMatchObject({ details: { reason: 'length', line: 1, column: 1 } });
  });
});
