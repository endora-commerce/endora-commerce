import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `specs/195-page-builder-styling-gaps/` — the stylesheet half of the feature:
 * the documented custom properties and the rules the blocks' new options rely on.
 */

// Rules only: comments may name the selectors they explain.
const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../styles/cms-components.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/\s+/g, ' ');

/** The declarations of every rule whose selector list contains `selector` exactly, joined. */
function declarationsOf(selector: string): string {
  const out: string[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  for (const match of css.matchAll(pattern)) {
    const selectors = match[1]!.split(',').map((part) => part.trim());
    if (selectors.includes(selector)) out.push(match[2]!.trim());
  }
  return out.join(' ');
}

describe('feature 195 — the hero media height cap (FR-011, R-06)', () => {
  it('caps the picture and the video frame above the content by the documented property, no limit by default', () => {
    expect(declarationsOf('.cmsc-pb-hero__media--above .cmsc-pb-hero__picture')).toContain(
      'max-height: var(--cmsc-hero-media-max-h, none)',
    );
    expect(declarationsOf(".cmsc-pb-hero__media--above[data-kind='video']")).toContain('max-height: var(--cmsc-hero-media-max-h, none)');
  });

  it('crops the capped image instead of squashing it (the focal point is the image\'s inline object-position)', () => {
    expect(declarationsOf('.cmsc-picture--ratio > img')).toContain('object-fit: cover');
    expect(declarationsOf('.cmsc-picture--ratio > img')).toContain('height: 100%');
  });

  it('does not cap media behind the content', () => {
    expect(declarationsOf('.cmsc-pb-hero__media')).not.toContain('--cmsc-hero-media-max-h');
  });
});

describe('feature 195 — social icons and circles (FR-020 – FR-023, R-12)', () => {
  it('colours the icon from the custom property, in every layout', () => {
    expect(declarationsOf('.cmsc-pb-social__icon')).toContain('color: var(--cmsc-social-icon-c, var(--cmsc-social-icon-base, currentColor))');
  });

  it('draws each link as a circle of the derived size and the chosen colour, the icon centred', () => {
    const circle = declarationsOf('.cmsc-pb-social--circles .cmsc-pb-social__link');
    expect(circle).toContain('width: var(--cmsc-social-circle-d, 48px)');
    expect(circle).toContain('height: var(--cmsc-social-circle-d, 48px)');
    expect(circle).toContain('border-radius: 50%');
    expect(circle).toContain('background: var(--cmsc-social-circle-c, var(--cmsb-n-100, #f1f5f9))');
    expect(circle).toContain('justify-content: center');
  });

  it('turns the circle primary and the icon on-primary on hover and on keyboard focus alike', () => {
    for (const state of [':hover', ':focus-visible']) {
      const rule = declarationsOf(`.cmsc-pb-social--circles .cmsc-pb-social__link${state}`);
      expect(rule).toContain('background: var(--cmsb-color-primary, #1261a6)');
      expect(rule).toContain('--cmsc-social-icon-c: var(--cmsb-color-on-primary, #ffffff)');
    }
    expect(declarationsOf('.cmsc-pb-social--circles .cmsc-pb-social__link:focus-visible')).toContain('outline: 2px solid');
  });
});

describe('feature 195 — custom CSS cannot reveal a block hidden at a breakpoint (edge case, R-02)', () => {
  it.each(['mobile', 'tablet', 'desktop'])('hides %s with !important', (tier) => {
    expect(declarationsOf(`.cmsc-pb-hide-on[data-pb-editing='0'][data-hide-${tier}='1']`)).toContain('display: none !important');
  });
});

describe('feature 195 — a disabled or busy button does not react to hover (FR-029)', () => {
  it('shades only an enabled, idle button', () => {
    expect(declarationsOf(".cmsc-btn:hover:not(:disabled):not([aria-busy='true'])")).toContain('--cmsc-btn-c: var(--cmsc-btn-c-hover)');
    expect(declarationsOf('.cmsc-btn:hover')).toBe('');
  });

  it('fills an outline and underlines a text button only when enabled and idle', () => {
    expect(declarationsOf(".cmsc-btn--primary-outline:hover:not(:disabled):not([aria-busy='true'])")).toContain('--cmsc-btn-bg: var(--cmsc-btn-c)');
    expect(declarationsOf(".cmsc-btn--primary-text:hover:not(:disabled):not([aria-busy='true'])")).toContain('text-decoration: underline');
  });

  it('shows a disabled or busy button as unavailable', () => {
    expect(declarationsOf('.cmsc-btn:disabled')).toContain('cursor: not-allowed');
    expect(declarationsOf(".cmsc-btn[aria-busy='true']")).toContain('cursor: progress');
  });
});

describe('feature 195 — the signup button\'s look (FR-025, FR-026, R-11)', () => {
  it('reads the button system\'s colours, keeping the compact height inside the field', () => {
    const look = declarationsOf('.cmsc-pb-signup__button.cmsc-pb-signup__button--look');
    expect(look).toContain('background-color: var(--cmsc-btn-bg, #1261a6)');
    expect(look).toContain('color: var(--cmsc-btn-fg, #ffffff)');
    expect(look).toContain('border: 1px solid var(--cmsc-btn-border, #1261a6)');
    expect(declarationsOf('.cmsc-pb-signup__control .cmsc-pb-signup__button.cmsc-pb-signup__button--look')).toContain('min-height: 36px');
  });
});
