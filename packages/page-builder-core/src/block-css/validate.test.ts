// Feature 195 — the save half of the per-block custom CSS
// (`specs/195-page-builder-styling-gaps/` FR-005, FR-009, research R-03 / R-05,
// contracts/block-custom-css.md §3 and §6).

import { describe, expect, it } from 'vitest';
import { findBlockCssRefusalInTrees, validateBlockCss } from '../block-css.js';

describe('validateBlockCss', () => {
  it('accepts the documented examples', () => {
    const text = [
      '--cmsc-hero-media-max-h: max(200px, 96svh - 21rem);',
      '& .cmsc-pb-hero__body { letter-spacing: .01em; }',
      'h2 { text-wrap: balance; }',
      '@media (min-width: 768px) { padding-block: 24px; }',
      '@supports (display: grid) { & .x { display: grid; } }',
      '@container (min-width: 400px) { p { margin: 0; } }',
      '@scope (.inner) { p { color: red; } }',
      '/* a comment */',
    ].join('\n');
    expect(validateBlockCss(text)).toBeNull();
  });

  it('reports a syntax error with its line and column', () => {
    const refusal = validateBlockCss('color: red;\na { color: red;');
    expect(refusal).toMatchObject({ reason: 'syntax' });
    expect(refusal?.line).toBeTypeOf('number');
    expect(refusal?.column).toBeTypeOf('number');
  });

  it('refuses a } that closes the block rule early', () => {
    expect(validateBlockCss('} body { display: none } x {')).toMatchObject({ reason: 'scope-escape' });
  });

  it.each([
    ['@import "x.css";', 'import'],
    ['@font-face { font-family: x; }', 'font-face'],
    ['@keyframes spin { to { rotate: 1turn; } }', 'keyframes'],
    ['@layer base { p { color: red; } }', 'layer'],
    ['@page { margin: 0; }', 'page'],
    ['& p { @property --x { syntax: "*"; inherits: false; } }', 'property'],
  ])('refuses the at-rule in %s', (text, name) => {
    expect(validateBlockCss(text)).toMatchObject({ reason: 'at-rule', construct: `@${name}` });
  });

  it.each([
    'background: url(x.png);',
    '& p { background: URL(x.png); }',
    'background: image-set("x.png" 1x);',
    'background: -webkit-image-set("x.png" 1x);',
    'background: src("x.png");',
    'background: image("x.png");',
    'background: element(#hero);',
    'background: -moz-element(#hero);',
  ])('refuses a resource in %s', (text) => {
    expect(validateBlockCss(text)).toMatchObject({ reason: 'resource' });
  });

  it.each(['width: expression(alert(1));', 'behavior: x;', '-moz-binding: x;'])('refuses script in %s', (text) => {
    expect(validateBlockCss(text)).toMatchObject({ reason: 'script' });
  });

  it.each(['content: "<";', 'content: "\\75 rl";'])('refuses the character in %s', (text) => {
    expect(validateBlockCss(text)).toMatchObject({ reason: 'character' });
  });

  it('refuses text over the length cap', () => {
    expect(validateBlockCss(`color: red;${' '.repeat(4000)}`)).toMatchObject({ reason: 'length' });
  });

  // Review of #2176: a fixed box escapes the block; sticky and absolute stay in its layout.
  it.each(['position: fixed;', '& .x { position: FIXED; }'])('refuses a fixed position in %s', (text) => {
    expect(validateBlockCss(text)).toMatchObject({ reason: 'overlay', construct: 'position: fixed' });
  });

  it('keeps sticky and absolute positions', () => {
    expect(validateBlockCss('& .x { position: sticky; top: 0; } & .y { position: absolute; inset: 0; }')).toBeNull();
  });

  // Review of #2176: save never stores what the render would drop.
  it.each(['content: "a\nb";', '--a: (}{);'])('refuses what the render would drop: %s', (text) => {
    expect(validateBlockCss(text)).toMatchObject({ reason: 'syntax' });
  });

  it('positions a refusal inside the text the editor wrote, not the wrapper', () => {
    const refusal = validateBlockCss('color: red;\n\nbackground: url(x);');
    expect(refusal).toMatchObject({ reason: 'resource', line: 3 });
  });
});

describe('findBlockCssRefusalInTrees', () => {
  const tree = (customCss: string) => ({
    root: { props: {} },
    content: [
      {
        type: 'cms.Section',
        props: {
          id: 's1',
          items: [{ type: 'cms.Row', props: { id: 'r1', columns: [{ content: [{ type: 'cms.Hero', props: { id: 'h1', customCss } }] }] } }],
        },
      },
    ],
    zones: {},
  });

  it('finds nothing in trees with valid or absent custom CSS', () => {
    expect(findBlockCssRefusalInTrees({ en: tree('color: red;'), pl: { content: [] } })).toBeNull();
  });

  it('returns the first refusal at any depth, naming the block type', () => {
    expect(findBlockCssRefusalInTrees({ en: { content: [] }, pl: tree('background: url(x);') })).toMatchObject({
      blockType: 'cms.Hero',
      reason: 'resource',
      line: 1,
    });
  });

  it('finds custom CSS in zones too', () => {
    const withZone = { content: [], zones: { 'x:slot': [{ type: 'cms.Text', props: { customCss: '@import "x";' } }] } };
    expect(findBlockCssRefusalInTrees({ en: withZone })).toMatchObject({ blockType: 'cms.Text', reason: 'at-rule' });
  });

  it('ignores a non-string customCss', () => {
    expect(findBlockCssRefusalInTrees({ en: { content: [{ type: 'cms.Text', props: { customCss: 42 } }] } })).toBeNull();
  });
});
