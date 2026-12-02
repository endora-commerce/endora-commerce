// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CarouselShell, type CarouselShellProps } from './CarouselShell.js';
import { carouselEasing, clampTransitionMs, cubicBezier } from './carousel-motion.js';

/**
 * The carousel's transition duration and easing (`transitionMs`, `easing`).
 *
 * - **Unset is today's behaviour**: the slide effect calls the browser's
 *   `scrollTo({ behavior: 'smooth' })`, the fade keeps its 400 ms ease.
 * - **Set**, the slide effect animates the track's `scrollLeft` frame by frame
 *   with the chosen easing, the scroll snap off for the animation's duration.
 * - A click during an animation restarts it from where the track is; a user
 *   pointer, wheel or touch cancels it; a loop's wrap-around jumps.
 * - Reduced motion: no animation, exactly as today.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

const media = { reduced: false };
/** The track's geometry: three 300 px slides in a 300 px track, so three pages of 300 px. */
const geometry = { scrollLeft: 0 };
let now = 0;
let frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const scrollTo = vi.fn((options: ScrollToOptions) => {
  if (typeof options.left === 'number') geometry.scrollLeft = options.left;
});
const cancelFrame = vi.fn((id: number) => {
  frames.delete(id);
});

/** Moves the clock and runs the frames requested so far, once each. */
function advance(ms: number): void {
  now += ms;
  const due = Array.from(frames.values());
  frames = new Map();
  act(() => {
    for (const frame of due) frame(now);
  });
}

beforeEach(() => {
  media.reduced = false;
  geometry.scrollLeft = 0;
  now = 1000;
  frames = new Map();
  nextFrame = 1;
  scrollTo.mockClear();
  cancelFrame.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      return query.includes('reduced-motion') ? media.reduced : false;
    },
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', cancelFrame);
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  const isTrack = (el: HTMLElement): boolean => el.classList.contains('cmsc-pb-carousel__track');
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isTrack(this) ? 900 : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isTrack(this) ? 300 : 0;
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollLeft', {
    configurable: true,
    get(this: HTMLElement) {
      return isTrack(this) ? geometry.scrollLeft : 0;
    },
    set(this: HTMLElement, value: number) {
      if (isTrack(this)) geometry.scrollLeft = value;
    },
  });
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, writable: true, value: scrollTo });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const index = this.parentElement ? Array.from(this.parentElement.children).indexOf(this) : 0;
    const left = this.classList.contains('cmsc-pb-carousel__slide') ? index * 300 - geometry.scrollLeft : 0;
    return { left, right: left + 300, width: 300, top: 0, bottom: 0, height: 0, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
  });
});

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
  delete (HTMLElement.prototype as { scrollLeft?: number }).scrollLeft;
  delete (HTMLElement.prototype as { scrollTo?: unknown }).scrollTo;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function slides(count: number): ReactElement[] {
  return Array.from({ length: count }, (_, index) => <p key={index}>Slide text {index + 1}</p>);
}

function clientDom(props: Partial<CarouselShellProps>, count = 3): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<CarouselShell controlsPlacement="below" showDots {...props}>{slides(count)}</CarouselShell>));
  return host;
}

const track = (host: HTMLElement) => host.querySelector<HTMLElement>('.cmsc-pb-carousel__track')!;
const page = (host: HTMLElement) => host.querySelector('[role="region"]')!.getAttribute('data-pb-carousel-page');
const arrow = (host: HTMLElement, which: 'prev' | 'next') =>
  host.querySelector<HTMLButtonElement>(`.cmsc-pb-carousel__arrow--${which}`)!;
const click = (button: HTMLButtonElement) => act(() => button.click());

describe('carousel motion helpers', () => {
  it('cubicBezier follows the CSS curves: ends fixed, ease at half ≈ 0.802, ease-in-out symmetric', () => {
    const ease = cubicBezier(0.25, 0.1, 0.25, 1);
    expect(ease(0)).toBe(0);
    expect(ease(1)).toBe(1);
    expect(ease(0.5)).toBeCloseTo(0.8024, 3);
    const inOut = cubicBezier(0.42, 0, 0.58, 1);
    expect(inOut(0.5)).toBeCloseTo(0.5, 5);
    expect(inOut(0.25) + inOut(0.75)).toBeCloseTo(1, 5);
    expect(carouselEasing('linear')(0.3)).toBeCloseTo(0.3, 10);
    expect(carouselEasing(undefined)(0.5)).toBeCloseTo(0.8024, 3);
  });

  it('clampTransitionMs: unset or not a number is null, else an integer in 200–2000', () => {
    expect(clampTransitionMs(undefined)).toBeNull();
    expect(clampTransitionMs('' as never)).toBeNull();
    expect(clampTransitionMs(Number.NaN)).toBeNull();
    expect(clampTransitionMs(50)).toBe(200);
    expect(clampTransitionMs(5000)).toBe(2000);
    expect(clampTransitionMs(812.6)).toBe(813);
  });
});

describe('CarouselShell — transition duration and easing (slide effect)', () => {
  it('unset keeps today\'s native smooth scroll: no frames, the snap untouched', () => {
    const host = clientDom({});
    click(arrow(host, 'next'));
    expect(scrollTo).toHaveBeenCalledWith({ left: 300, behavior: 'smooth' });
    expect(frames.size).toBe(0);
    expect(track(host).style.scrollSnapType).toBe('');
    expect(page(host)).toBe('1');
  });

  it('set, animates scrollLeft to the target over transitionMs with the easing, the snap off until it ends', () => {
    const host = clientDom({ transitionMs: 1000, easing: 'linear' });
    click(arrow(host, 'next'));
    expect(scrollTo).not.toHaveBeenCalled();
    expect(page(host)).toBe('1');
    expect(track(host).style.scrollSnapType).toBe('none');
    advance(500);
    expect(geometry.scrollLeft).toBeCloseTo(150, 5);
    expect(track(host).style.scrollSnapType).toBe('none');
    advance(500);
    expect(geometry.scrollLeft).toBe(300);
    expect(track(host).style.scrollSnapType).toBe('');
    expect(frames.size).toBe(0);
    expect(page(host)).toBe('1');
  });

  it('the default easing is the CSS `ease` curve', () => {
    const host = clientDom({ transitionMs: 1000 });
    click(arrow(host, 'next'));
    advance(500);
    expect(geometry.scrollLeft).toBeCloseTo(300 * 0.8024, 0);
    advance(500);
    expect(geometry.scrollLeft).toBe(300);
  });

  it('ignores scroll events while animating, so the dots and arrows do not flicker', () => {
    const host = clientDom({ transitionMs: 1000, easing: 'linear', loop: false });
    click(arrow(host, 'next'));
    click(arrow(host, 'next'));
    expect(page(host)).toBe('2');
    advance(200);
    act(() => { track(host).dispatchEvent(new Event('scroll')); });
    expect(page(host)).toBe('2');
    expect(arrow(host, 'next').disabled).toBe(true);
    advance(800);
    expect(geometry.scrollLeft).toBe(600);
    act(() => { track(host).dispatchEvent(new Event('scroll')); });
    expect(page(host)).toBe('2');
  });

  it('a click during an animation restarts it from the current position towards the new target', () => {
    const host = clientDom({ transitionMs: 1000, easing: 'linear' });
    click(arrow(host, 'next'));
    advance(500);
    expect(geometry.scrollLeft).toBeCloseTo(150, 5);
    const dots = host.querySelectorAll<HTMLButtonElement>('.cmsc-pb-carousel__dot');
    click(dots[2]!);
    expect(cancelFrame).toHaveBeenCalled();
    expect(page(host)).toBe('2');
    expect(track(host).style.scrollSnapType).toBe('none');
    advance(500);
    expect(geometry.scrollLeft).toBeCloseTo(150 + (600 - 150) * 0.5, 5);
    advance(500);
    expect(geometry.scrollLeft).toBe(600);
    expect(track(host).style.scrollSnapType).toBe('');
  });

  it.each(['pointerdown', 'wheel', 'touchstart'])('a user %s on the track cancels the animation and restores the snap', (type) => {
    const host = clientDom({ transitionMs: 1000, easing: 'linear' });
    click(arrow(host, 'next'));
    advance(400);
    const at = geometry.scrollLeft;
    act(() => { track(host).dispatchEvent(new Event(type, { bubbles: true })); });
    expect(track(host).style.scrollSnapType).toBe('');
    expect(frames.size).toBe(0);
    advance(600);
    expect(geometry.scrollLeft).toBe(at);
    // The user's own scrolling drives the page again.
    geometry.scrollLeft = 600;
    act(() => { track(host).dispatchEvent(new Event('scroll')); });
    expect(page(host)).toBe('2');
  });

  it('unmounting mid-animation cancels the frame and restores the snap', () => {
    const host = clientDom({ transitionMs: 1000 });
    click(arrow(host, 'next'));
    const el = track(host);
    act(() => root!.unmount());
    root = null;
    expect(cancelFrame).toHaveBeenCalled();
    expect(el.style.scrollSnapType).toBe('');
  });

  it('reduced motion: an instant jump as today, no animation', () => {
    media.reduced = true;
    const host = clientDom({ transitionMs: 1000 });
    click(arrow(host, 'next'));
    expect(scrollTo).toHaveBeenCalledWith({ left: 300, behavior: 'auto' });
    expect(frames.size).toBe(0);
    expect(track(host).style.scrollSnapType).toBe('');
  });

  it('a loop\'s wrap-around jumps without animating across the whole track, both ways', () => {
    const host = clientDom({ transitionMs: 1000 });
    click(arrow(host, 'prev'));
    expect(page(host)).toBe('2');
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 600, behavior: 'auto' });
    expect(frames.size).toBe(0);
    click(arrow(host, 'next'));
    expect(page(host)).toBe('0');
    expect(scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: 'auto' });
    expect(frames.size).toBe(0);
  });
});

describe('CarouselShell — transition duration and easing (fade, autoplay)', () => {
  const style = (props: Partial<CarouselShellProps>) => {
    const host = document.createElement('div');
    host.innerHTML = renderToString(<CarouselShell {...props}>{slides(3)}</CarouselShell>);
    return host.querySelector('[role="region"]')!.getAttribute('style') ?? '';
  };

  it('the fade writes its duration and easing as custom properties only when set', () => {
    expect(style({ effect: 'fade' })).not.toContain('--pb-carousel-');
    const set = style({ effect: 'fade', transitionMs: 800, easing: 'linear' });
    expect(set).toContain('--pb-carousel-transition:800ms');
    expect(set).toContain('--pb-carousel-easing:linear');
    expect(style({ effect: 'fade', transitionMs: 50 })).toContain('--pb-carousel-transition:200ms');
    expect(style({ effect: 'fade', easing: 'ease' })).not.toContain('--pb-carousel-easing');
    expect(style({ effect: 'fade', easing: 'bounce' as never })).not.toContain('--pb-carousel-easing');
  });

  it('unset renders exactly the markup it rendered before', () => {
    const html = (props: Partial<CarouselShellProps>) =>
      renderToString(<CarouselShell instanceId="c-1" {...props}>{slides(3)}</CarouselShell>);
    expect(html({ effect: 'slide', transitionMs: Number.NaN })).toBe(html({ effect: 'slide' }));
    expect(html({ effect: 'fade', easing: 'ease' })).toBe(html({ effect: 'fade' }));
  });

  it('the stylesheet reads the fade\'s duration and easing from those properties, 400 ms ease by default', () => {
    const css = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../../../styles/cms-components.css'), 'utf8');
    expect(css).toContain(
      'transition: opacity var(--pb-carousel-transition, 400ms) var(--pb-carousel-easing, ease), visibility var(--pb-carousel-transition, 400ms) var(--pb-carousel-easing, ease);',
    );
  });

  it('autoplay waits at least the transition plus one second', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const host = clientDom({ effect: 'fade', autoplay: true, intervalMs: 2000, transitionMs: 1500 });
    act(() => { vi.advanceTimersByTime(2100); });
    expect(page(host)).toBe('0');
    act(() => { vi.advanceTimersByTime(500); });
    expect(page(host)).toBe('1');
  });
});

describe('carouselShellOptions — the transition', () => {
  it('hands the duration and the easing on only when they leave today\'s behaviour', async () => {
    const { carouselShellOptions } = await import('./carousel-parts.js');
    const none = carouselShellOptions({});
    expect(none).not.toHaveProperty('transitionMs');
    expect(none).not.toHaveProperty('easing');
    expect(carouselShellOptions({ transitionMs: 600, easing: 'ease-in-out' })).toMatchObject({ transitionMs: 600, easing: 'ease-in-out' });
    expect(carouselShellOptions({ transitionMs: '' as never })).not.toHaveProperty('transitionMs');
    expect(carouselShellOptions({ easing: 'ease' })).not.toHaveProperty('easing');
    expect(carouselShellOptions({ easing: 'bounce' as never })).not.toHaveProperty('easing');
  });
});
