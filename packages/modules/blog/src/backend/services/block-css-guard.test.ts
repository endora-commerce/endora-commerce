import { ERROR_CODES } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { assertContentBlockCss } from './block-css-guard.js';

/** `specs/195-page-builder-styling-gaps/` FR-005, T013: the blog half of the save guard. */
describe('assertContentBlockCss (feature 195)', () => {
  const envelope = (customCss: string) => ({
    languages: { en: { content: [{ type: 'cms.Text', props: { id: 't', customCss } }] } },
  });

  it('passes valid custom CSS, no content and a null description', () => {
    expect(() => assertContentBlockCss(envelope('& p { margin: 0; }'))).not.toThrow();
    expect(() => assertContentBlockCss(null)).not.toThrow();
    expect(() => assertContentBlockCss({})).not.toThrow();
  });

  it('refuses refused custom CSS with 422 PAGE_BUILDER_BLOCK_CSS_INVALID', () => {
    expect(() => assertContentBlockCss(envelope('@import "x.css";'))).toThrow(
      expect.objectContaining({ statusCode: 422, code: ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID }),
    );
  });
});
