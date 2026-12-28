// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GallerySwitcher, type GallerySwitcherItem } from '../../components/GallerySwitcher';

/** Issue #377 — the images change with the choice of a variant, under a gallery that stays on the page. */
const item = (id: string, labels: GallerySwitcherItem['labels'] = []): GallerySwitcherItem => ({
  id, position: 0, labels, asset: { id, kind: 'image', url: `https://cdn.example.com/${id}.jpg` },
});
const size = item('size');
const front = item('front', ['base_image']);
const warm = item('warm');
const gallery = (...items: GallerySwitcherItem[]) => <GallerySwitcher gallery={items} alt="Tee" locale="en-US" />;
const open = (): string => /(\w+)\.jpg$/.exec(document.querySelector('[data-active-src]')!.getAttribute('data-active-src')!)![1]!;

let root: Root;
const render = (view: ReturnType<typeof gallery>): Promise<void> => act(async () => root.render(view));
const press = (name: string): Promise<void> =>
  act(async () => [...document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)!.click());
const key = (name: string): Promise<void> => act(async () => void document.dispatchEvent(new KeyboardEvent('keydown', { key: name })));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('a gallery whose images change', () => {
  it('keeps the image the buyer opened while it is among them, else shows the base image', async () => {
    await render(gallery(size, front, warm));
    expect(open()).toBe('front');
    await press('Next image');
    expect(open()).toBe('warm');
    await render(gallery(warm));
    expect(open()).toBe('warm');
    await render(gallery(size, front));
    expect(open()).toBe('front');
  });

  it('opens with the base image of the new images when nothing was opened', async () => {
    await render(gallery(size, front, warm));
    await render(gallery(warm));
    expect(open()).toBe('warm');
    await render(gallery(size, front));
    expect(open()).toBe('front');
  });

  it('pages with the arrow keys in the enlarged view, and stops at the ends', async () => {
    await render(gallery(size, front, warm));
    await press('Zoom');
    for (const [name, shown] of [['ArrowRight', 'warm'], ['ArrowRight', 'warm'], ['ArrowLeft', 'front'], ['ArrowLeft', 'size'], ['ArrowLeft', 'size']] as const) {
      await key(name);
      expect(open()).toBe(shown);
    }
  });
});
