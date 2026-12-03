// Feature 195 — the render half of the per-block custom CSS
// (`specs/195-page-builder-styling-gaps/` FR-002 – FR-004, FR-006, research
// R-02 / R-03, contracts/block-custom-css.md §3 – §4).

import { describe, expect, it } from 'vitest';
import { BLOCK_CSS_MAX_LENGTH, blockCssHash, scopeBlockCss } from './scope.js';

describe('blockCssHash', () => {
  it('is eight lowercase hex digits', () => {
    expect(blockCssHash('color: red;')).toMatch(/^[0-9a-f]{8}$/);
  });

  it('is a pure function of the text, so a pasted snippet yields the same hash', () => {
    expect(blockCssHash('color: red;')).toBe(blockCssHash('color: red;'));
    expect(blockCssHash('color: red;')).not.toBe(blockCssHash('color: blue;'));
  });
});

describe('scopeBlockCss', () => {
  it('wraps the text in an @scope keyed by its hash, around a :scope rule', () => {
    const text = '--cmsc-hero-media-max-h: 300px;';
    const scoped = scopeBlockCss(text);
    const hash = blockCssHash(text);
    expect(scoped).toEqual({
      hash,
      css: `@scope ([data-pb-css="${hash}"]) { :scope { ${text} } }`,
    });
  });

  it('renders nothing for absent or whitespace-only text', () => {
    expect(scopeBlockCss(undefined)).toBeNull();
    expect(scopeBlockCss('')).toBeNull();
    expect(scopeBlockCss('  \n\t ')).toBeNull();
  });

  it('accepts nested rules and the allowed conditional at-rules', () => {
    const text = [
      'padding: 4px;',
      '& .cmsc-pb-hero__body { letter-spacing: .01em; }',
      'h2 { text-wrap: balance; }',
      '@media (min-width: 768px) { --cmsc-hero-media-max-h: max(200px, 96svh - 21rem); }',
      '@supports (display: grid) { display: grid; }',
      '@container (min-width: 400px) { & p { margin: 0; } }',
      '@scope (.inner) { p { color: red; } }',
    ].join('\n');
    expect(scopeBlockCss(text)).not.toBeNull();
  });

  it.each([
    ['url(', 'background: url(x.png);'],
    ['url( in another case', 'background: URL(x.png);'],
    ['image-set(', 'background: image-set("x.png" 1x);'],
    ['-webkit-image-set(', 'background: -webkit-image-set("x.png" 1x);'],
    ['src(', 'background: src("x.png");'],
    // Review of #2176: CSS Images 4 `image()` takes a URL string; `element()` paints another element.
    ['image(', 'background: image("x.png");'],
    ['element(', 'background: element(#hero);'],
    ['-moz-element(', 'background: -moz-element(#hero);'],
    // Review of #2176: a fixed box escapes the block and can cover the whole window.
    ['position: fixed', 'position: fixed;'],
    ['position: fixed, nested and upper case', '& p { POSITION:Fixed !important; }'],
    ['expression(', 'width: expression(alert(1));'],
    ['behavior', 'behavior: something;'],
    ['-moz-binding', '-moz-binding: something;'],
    ['@import', '@import "x.css";'],
    ['@font-face', '@font-face { font-family: x; }'],
    ['@keyframes', '@keyframes spin { to { rotate: 1turn; } }'],
    ['@property', '@property --x { syntax: "*"; inherits: false; }'],
    ['@namespace', '@namespace svg url(http://www.w3.org/2000/svg);'],
    ['@charset', '@charset "utf-8";'],
    ['@layer', '@layer base { p { color: red; } }'],
    ['@page', '@page { margin: 0; }'],
    ['an unknown at-rule', '@counter-style x { system: cyclic; }'],
  ])('refuses %s', (_name, text) => {
    expect(scopeBlockCss(text)).toBeNull();
  });

  it('refuses < and a backslash anywhere, even in a string or a comment', () => {
    expect(scopeBlockCss('content: "</style><script>";')).toBeNull();
    expect(scopeBlockCss('/* < */ color: red;')).toBeNull();
    expect(scopeBlockCss('content: "\\75 rl";')).toBeNull();
  });

  it('refuses text over the length cap', () => {
    expect(scopeBlockCss(`color: red;${' '.repeat(BLOCK_CSS_MAX_LENGTH)}`)).toBeNull();
    expect(scopeBlockCss('a'.repeat(BLOCK_CSS_MAX_LENGTH - 10) + ': b;')).not.toBeNull();
  });

  it('refuses a } that would close the :scope rule early, and an unclosed {', () => {
    expect(scopeBlockCss('} body { display: none } x {')).toBeNull();
    expect(scopeBlockCss('a { color: red;')).toBeNull();
    expect(scopeBlockCss('color: red; }')).toBeNull();
  });

  it('does not count braces inside strings or comments', () => {
    expect(scopeBlockCss('& p::before { content: "}{"; } /* } */')).not.toBeNull();
  });

  it('keeps the positions that stay inside the layout of the block', () => {
    expect(scopeBlockCss('& .x { position: sticky; top: 0; }')).not.toBeNull();
    expect(scopeBlockCss('& .x { position: absolute; inset: 0; }')).not.toBeNull();
    expect(scopeBlockCss('& .x { background-image: linear-gradient(red, blue); }')).not.toBeNull();
  });

  it('refuses an unterminated string or comment', () => {
    expect(scopeBlockCss('content: "abc;')).toBeNull();
    expect(scopeBlockCss('color: red; /* open')).toBeNull();
  });

  it('does not take a forbidden name split by a comment for the name itself', () => {
    // `ur/**/l(` is two tokens in CSS, not `url(`; still harmless, still accepted.
    expect(scopeBlockCss('& p { grid-area: ur/**/l; }')).not.toBeNull();
  });
});
