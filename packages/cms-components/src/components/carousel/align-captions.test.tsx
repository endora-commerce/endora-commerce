// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { Render, type Config, type Data } from '@puckeditor/core';
import { describe, expect, it, vi } from 'vitest';
import { defaultPageBuilderConfig } from '../../index.js';
import { CmsRenderProvider } from '../render-context.js';
import { CarouselShell, type CarouselShellProps } from './CarouselShell.js';

// Puck's drag-and-drop layer observes element sizes when it is imported; jsdom has no ResizeObserver.
vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

/**
 * `specs/198-product-card-look/` US3 (FR-010–FR-014): the Carousel's "Align
 * captions", on or off per breakpoint. The carousel's root carries one class
 * per breakpoint where it is on; the stylesheet reserves two caption lines and
 * shortens longer text in that breakpoint's range only — CSS alone, so the
 * server HTML and the hydrated page agree.
 */

const config = defaultPageBuilderConfig as Config;
const defaults = (config.components['cms.ContentSlider']?.defaultProps ?? {}) as Record<string, unknown>;
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const SLIDES = [
  { type: 'cms.CarouselImage', props: { id: 'a', image: { imageSource: 'url', src: 'https://example.com/a.jpg', alt: 'A' }, caption: doc('Short'), captionPlacement: 'bottom-left' } },
  { type: 'cms.CarouselImage', props: { id: 'b', image: { imageSource: 'url', src: 'https://example.com/b.jpg', alt: 'B' }, caption: doc('A caption long enough to wrap'), captionPlacement: 'bottom-left' } },
];

function carouselClasses(props: Record<string, unknown>): string[] {
  const content = [{ type: 'cms.ContentSlider', props: { ...defaults, id: 'carousel-1', slides: SLIDES, ...props } }] as Data['content'];
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <CmsRenderProvider embeds={{ blocks: {}, templates: {} }} mediaBaseUrl="https://api.example.com">
      <Render config={config} data={{ root: { props: {} }, content }} />
    </CmsRenderProvider>,
  );
  const root = host.querySelector<HTMLElement>('.cmsc-pb-carousel');
  if (!root) throw new Error(`no carousel:\n${host.innerHTML}`);
  return Array.from(root.classList).filter((name) => name.startsWith('cmsc-pb-carousel--captions'));
}

function shellClasses(props: Partial<CarouselShellProps>): string[] {
  const host = document.createElement('div');
  host.innerHTML = renderToString(
    <CarouselShell {...props}>
      <div>One</div>
      <div>Two</div>
    </CarouselShell>,
  );
  return Array.from(host.querySelector<HTMLElement>('.cmsc-pb-carousel')!.classList).filter((name) => name.startsWith('cmsc-pb-carousel--captions'));
}

describe('cms.Carousel — Align captions (FR-010)', () => {
  it('offers a per-breakpoint switch, off by default', () => {
    const field = (config.components['cms.ContentSlider']!.fields as Record<string, { label?: string; metadata?: { pageBuilder?: Record<string, unknown> } }>)['alignCaptions'];
    expect(field?.label).toBe('Align captions');
    expect(field?.metadata?.pageBuilder?.['responsive']).toBe(true);
    expect(field?.metadata?.pageBuilder?.['toggle']).toBe(true);
    expect(defaults['alignCaptions']).toBeUndefined();
  });

  it('adds nothing when off or unset', () => {
    expect(carouselClasses({})).toEqual([]);
    expect(carouselClasses({ alignCaptions: false })).toEqual([]);
  });

  it('marks every breakpoint for a plain `true`', () => {
    expect(carouselClasses({ alignCaptions: true })).toEqual([
      'cmsc-pb-carousel--captions-sm',
      'cmsc-pb-carousel--captions-md',
      'cmsc-pb-carousel--captions-lg',
    ]);
  });

  it('marks only the breakpoints where it is on — from desktop up', () => {
    expect(carouselClasses({ alignCaptions: { desktop: true } })).toEqual(['cmsc-pb-carousel--captions-lg']);
    expect(carouselClasses({ alignCaptions: { base: true, desktop: false } })).toEqual([
      'cmsc-pb-carousel--captions-sm',
      'cmsc-pb-carousel--captions-md',
    ]);
  });

  it('applies in the grid layout too (FR-013)', () => {
    expect(carouselClasses({ layout: 'grid', alignCaptions: { desktop: true } })).toEqual(['cmsc-pb-carousel--captions-lg']);
  });

  it('in the editor, follows the previewed breakpoint', () => {
    expect(shellClasses({ alignCaptions: { desktop: true } as never, editorPreview: true, previewTier: 'mobile' })).toEqual([]);
    expect(shellClasses({ alignCaptions: { desktop: true } as never, editorPreview: true, previewTier: 'desktop' })).toEqual([
      'cmsc-pb-carousel--captions-sm',
      'cmsc-pb-carousel--captions-md',
      'cmsc-pb-carousel--captions-lg',
    ]);
  });
});

describe('the stylesheet reserves two lines in each breakpoint\'s range (FR-011, FR-014)', () => {
  const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../styles/cms-components.css'), 'utf8').replace(/\s+/g, ' ');

  it.each([
    ['sm', '@media (max-width: 767.98px)'],
    ['md', '@media (min-width: 768px) and (max-width: 1023.98px)'],
    ['lg', '@media (min-width: 1024px)'],
  ])('%s: within its media range', (tier, query) => {
    const start = css.indexOf(`${query} { .cmsc-pb-carousel--captions-${tier} `);
    expect(start).toBeGreaterThan(-1);
    const block = css.slice(start, css.indexOf('} }', start) + 3);
    expect(block).toContain('-webkit-line-clamp: 2');
    expect(block).toContain('min-height: 2lh');
    expect(block).toContain('overflow: hidden');
    // The text in the caption's own font: the sized span when there is one, else the caption.
    expect(block).toContain('.cmsc-pb-carousel-image__caption-text');
    expect(block).toContain('.cmsc-pb-carousel-image__caption:not(:has(> .cmsc-pb-carousel-image__caption-text))');
  });
});
