import { describe, expect, it } from 'vitest';
import { assessBrandContrast, cmsBrandTokensSchema, DEFAULT_BRAND_TOKENS } from './cms-brand.js';
import { ERROR_CODES } from './errors.js';
import { revealSettingSchema } from './page-builder-props.js';

/**
 * `specs/195-page-builder-styling-gaps/` T003 – T005: the contract additions of
 * the feature, all optional so stored content and brand rows parse unchanged.
 */
describe('feature 195: contract additions', () => {
  it('accepts the "words rise" reveal effect beside the existing ones (T003, R-09)', () => {
    for (const effect of ['none', 'fade-up', 'words', 'words-rise']) {
      expect(revealSettingSchema.safeParse({ effect, desktopOnly: false }).success).toBe(true);
    }
    expect(revealSettingSchema.safeParse({ effect: 'spin', desktopOnly: false }).success).toBe(false);
  });

  it('accepts a brand button hover style of shade or invert, optional (T004, R-10)', () => {
    const withStyle = (hoverStyle: unknown) => ({ ...DEFAULT_BRAND_TOKENS, buttons: { ...DEFAULT_BRAND_TOKENS.buttons, hoverStyle } });
    expect(cmsBrandTokensSchema.parse(withStyle('shade')).buttons.hoverStyle).toBe('shade');
    expect(cmsBrandTokensSchema.parse(withStyle('invert')).buttons.hoverStyle).toBe('invert');
    expect(cmsBrandTokensSchema.safeParse(withStyle('glow')).success).toBe(false);
    expect(cmsBrandTokensSchema.parse(DEFAULT_BRAND_TOKENS).buttons.hoverStyle).toBeUndefined();
  });

  it('declares the custom CSS refusal code (T005, R-05)', () => {
    expect(ERROR_CODES.PAGE_BUILDER_BLOCK_CSS_INVALID).toBe('PAGE_BUILDER_BLOCK_CSS_INVALID');
  });
});

/**
 * `specs/195-page-builder-styling-gaps/` FR-030 (research R-10): under the
 * invert hover style a primary or secondary button's label (its hover colour)
 * sits on the scheme's background; those pairs are held to 4.5:1, as warnings.
 */
describe('feature 195: contrast of the invert hover style', () => {
  const invert = (mutate: (tokens: typeof DEFAULT_BRAND_TOKENS) => void = () => undefined) => {
    const tokens = (JSON.parse(JSON.stringify(DEFAULT_BRAND_TOKENS)) as typeof DEFAULT_BRAND_TOKENS);
    tokens.buttons = { ...tokens.buttons, hoverStyle: 'invert' };
    mutate(tokens);
    return tokens;
  };

  it('adds nothing under shade or no hover style', () => {
    const pale = (JSON.parse(JSON.stringify(DEFAULT_BRAND_TOKENS)) as typeof DEFAULT_BRAND_TOKENS);
    pale.colors.primaryHover = '#f5f5f5';
    expect(assessBrandContrast(pale).map((finding) => finding.pair).some((pair) => pair.startsWith('buttons.hoverStyle'))).toBe(false);
  });

  it('reports a hover colour too pale for a scheme background, per scheme', () => {
    const pairs = assessBrandContrast(invert((tokens) => (tokens.colors.primaryHover = '#f5f5f5'))).map((finding) => finding.pair);
    expect(pairs).toContain('buttons.hoverStyle.invert/colors.primaryHover/schemes.light.background');
    expect(pairs.filter((pair) => pair.startsWith('buttons.hoverStyle.invert/colors.secondaryHover/'))).toEqual(
      assessBrandContrast(invert())
        .map((finding) => finding.pair)
        .filter((pair) => pair.startsWith('buttons.hoverStyle.invert/colors.secondaryHover/')),
    );
  });
});
