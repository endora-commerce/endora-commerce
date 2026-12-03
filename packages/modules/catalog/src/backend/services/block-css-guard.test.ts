import { ERROR_CODES } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { assertContentBlockCss } from './block-css-guard.js';

/** `specs/195-page-builder-styling-gaps/` FR-005, T013: the catalog half of the save guard. */
describe('assertContentBlockCss (feature 195)', () => {
  const envelope = (customCss: string) => ({
    languages: { pl: { content: [{ type: 'cms.Image', props: { id: 'i', customCss } }] } },
  });

  it('passes valid custom CSS and an absent envelope', () => {
    expect(() => assertContentBlockCss(envelope('border-radius: 8px;'))).not.toThrow();
    expect(() => assertContentBlockCss(null)).not.toThrow();
  });

  it('refuses refused custom CSS with 422 PAGE_BUILDER_BLOCK_CSS_INVALID', () => {
    expect(() => assertContentBlockCss(envelope('} body { display: none } x {'))).toThrow(
      expect.objectContaining({ statusCode: 422, code: ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID }),
    );
  });
});
