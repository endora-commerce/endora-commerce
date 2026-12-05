import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * `specs/200-carousel-bleed-signup-required/` US1 — **Bleed: on both sides**
 * starts the first slide at the content edge, and slides scrolled past it show
 * to the window's edge. The track's start inset (`padding-left`, a percentage
 * of the content width) and its snap inset (`scroll-padding-left`) must be the
 * same length. A percentage in `scroll-padding` is one of the track itself,
 * which spans the window, so before this fix the snap inset was 0. The browser
 * then snapped the first slide to the window's edge, and every scripted move
 * (by one slide, say) ended with a jump of the inset. jsdom has no layout, so
 * the stylesheet is read.
 */

const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../styles/cms-components.css'), 'utf8');

/** The declarations of one exact selector, whitespace collapsed. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  return (match?.[1] ?? '').replace(/\s+/g, ' ').trim();
}

describe('carousel bleed on both sides', () => {
  it('the carousel is the container its insets are measured against', () => {
    expect(rule('.cmsc-pb-carousel--bleed-both')).toContain('container-type: inline-size;');
  });

  it('the snap inset is the start inset, measured from the content width', () => {
    const track = rule('.cmsc-pb-carousel--bleed-both .cmsc-pb-carousel__track');
    expect(track).toContain('padding-left: calc(50vw - 50cqw);');
    expect(track).toContain('scroll-padding-left: calc(50vw - 50cqw);');
    // A browser without container units keeps the percentage insets of before.
    expect(track).toContain('padding-left: calc(50vw - 50%);');
  });

  it('the end bleed is unchanged and takes no container', () => {
    expect(rule('.cmsc-pb-carousel--bleed-end .cmsc-pb-carousel__track')).toBe(
      'margin-right: calc(50% - 50vw); padding-right: calc(50vw - 50%);',
    );
    expect(rule('.cmsc-pb-carousel--bleed-end')).toBe('');
  });
});
