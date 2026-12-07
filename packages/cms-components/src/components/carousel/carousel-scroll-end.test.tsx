// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CarouselShell, type CarouselShellProps } from './CarouselShell.js';

/**
 * `specs/201-carousel-scroll-end/` — **Scroll end** (`scrollEnd`, `scrollEndSlot`):
 * the scroll ends with the last slide at the track's edge (today's, the
 * default) or at the N-th place from the start, empty space after it. The
 * arrows, the dots and the end state count from that end. The geometry: 300 px
 * slides in a 1000 px track; the track's scroll width is the slides' plus the
 * empty space the shell sets.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.hoisted(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
});

const media = { width: 1440 };
const geometry = { scrollLeft: 0, slides: 6 };
const scrollTo = vi.fn((options: ScrollToOptions) => {
  if (typeof options.left === 'number') geometry.scrollLeft = options.left;
});

/** The empty space after the last slide, as the stylesheet draws it (no gap in jsdom). */
function endSpace(track: HTMLElement): number {
  const list = track.querySelector<HTMLElement>('.cmsc-pb-carousel__slides');
  if (!list?.hasAttribute('data-end-space')) return 0;
  return parseFloat(list.style.getPropertyValue('--cmsc-carousel-end-space')) || 0;
}

beforeEach(() => {
  media.width = 1440;
  geometry.scrollLeft = 0;
  geometry.slides = 6;
  scrollTo.mockClear();
  vi.stubGlobal('matchMedia', (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    return {
      matches: min ? media.width >= Number(min[1]) : false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  });
  const isTrack = (el: HTMLElement): boolean => el.classList.contains('cmsc-pb-carousel__track');
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isTrack(this) ? Math.max(1000, geometry.slides * 300) + endSpace(this) : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return isTrack(this) ? 1000 : 0;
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
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

function slides(count: number): ReactElement[] {
  return Array.from({ length: count }, (_, index) => <p key={index}>Slide {index + 1}</p>);
}

function clientDom(props: Partial<CarouselShellProps>): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <CarouselShell controlsPlacement="below" showDots loop={false} slidesPerView={3.33} scrollBy="slide" {...props}>
        {slides(geometry.slides)}
      </CarouselShell>,
    ),
  );
  return host;
}

const track = (host: HTMLElement) => host.querySelector<HTMLElement>('.cmsc-pb-carousel__track')!;
const next = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('.cmsc-pb-carousel__arrow--next')!;
const dots = (host: HTMLElement) => host.querySelectorAll('.cmsc-pb-carousel__dot').length;
const clicksToEnd = (host: HTMLElement): number[] => {
  const targets: number[] = [];
  while (!next(host).disabled && targets.length < 40) {
    act(() => next(host).click());
    targets.push(geometry.scrollLeft);
  }
  return targets;
};

describe('CarouselShell — scroll end', () => {
  it('unset ends with the last slide at the edge, as today, with no empty space', () => {
    const host = clientDom({});
    expect(endSpace(track(host))).toBe(0);
    expect(dots(host)).toBe(4);
    expect(clicksToEnd(host)).toEqual([300, 600, 800]);
  });

  it("'slot' 2 ends with the last slide at the second place: empty space after it, the dots and arrows count from there", () => {
    const host = clientDom({ scrollEnd: 'slot', scrollEndSlot: 2 });
    // The last slide (1500–1800) at the second place: the track ends at scroll 1200, 1200 + 1000 wide.
    expect(endSpace(track(host))).toBe(400);
    expect(dots(host)).toBe(5);
    expect(clicksToEnd(host)).toEqual([300, 600, 900, 1200]);
    expect(next(host).disabled).toBe(true);
  });

  it("'slot' without a place is the first place", () => {
    const host = clientDom({ scrollEnd: 'slot' });
    expect(dots(host)).toBe(6);
    expect(clicksToEnd(host).at(-1)).toBe(1500);
  });

  it('the instance gallery: 24 slides at the second place end after 22 clicks', () => {
    geometry.slides = 24;
    const host = clientDom({ scrollEnd: 'slot', scrollEndSlot: 2 });
    const targets = clicksToEnd(host);
    expect(targets).toHaveLength(22);
    expect(targets.at(-1)).toBe(22 * 300);
  });

  it('a place past what a view shows leaves the end at the edge', () => {
    const host = clientDom({ scrollEnd: 'slot', scrollEndSlot: 4 });
    expect(endSpace(track(host))).toBe(0);
    expect(clicksToEnd(host)).toEqual([300, 600, 800]);
  });

  it('slides that all fit get no empty space and do not scroll', () => {
    geometry.slides = 3;
    const host = clientDom({ scrollEnd: 'slot', scrollEndSlot: 1, controls: undefined } as Partial<CarouselShellProps>);
    expect(endSpace(track(host))).toBe(0);
  });

  it('per breakpoint: the edge on a phone, the second place from the desktop', () => {
    media.width = 390;
    const phone = clientDom({ scrollEnd: { base: 'edge', desktop: 'slot' }, scrollEndSlot: { base: 1, desktop: 2 } });
    expect(endSpace(track(phone))).toBe(0);
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = '';
    media.width = 1440;
    const desktop = clientDom({ scrollEnd: { base: 'edge', desktop: 'slot' }, scrollEndSlot: { base: 1, desktop: 2 } });
    expect(endSpace(track(desktop))).toBe(400);
  });

  it('a looping carousel and a fade ignore it', () => {
    expect(endSpace(track(clientDom({ loop: true, scrollEnd: 'slot', scrollEndSlot: 1 })))).toBe(0);
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = '';
    expect(endSpace(track(clientDom({ effect: 'fade', scrollEnd: 'slot', scrollEndSlot: 1 })))).toBe(0);
  });

  it('the empty space is not a slide: no element, nothing focusable, not in the count', () => {
    const host = clientDom({ scrollEnd: 'slot', scrollEndSlot: 2 });
    const list = host.querySelector('.cmsc-pb-carousel__slides')!;
    expect(list.querySelectorAll('.cmsc-pb-carousel__slide')).toHaveLength(6);
    expect(list.children).toHaveLength(6);
  });
});

type FieldsHost = {
  fields: Record<string, { options?: { value: string }[] }>;
  defaultProps?: Record<string, unknown>;
  resolveFields: (data: unknown, params: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>;
};

describe('the Scroll end fields', () => {
  const blocks = ['cms.ContentSlider', 'catalog.ProductSlider', 'blog.LatestPosts'] as const;

  async function component(type: (typeof blocks)[number]): Promise<FieldsHost> {
    const { defaultPageBuilderConfig } = await import('../../index.js');
    return (defaultPageBuilderConfig as unknown as { components: Record<string, FieldsHost> }).components[type]!;
  }

  async function fieldKeys(type: (typeof blocks)[number], props: Record<string, unknown>): Promise<string[]> {
    const host = await component(type);
    const data = { props: { ...(host.defaultProps ?? {}), id: 'x', ...props } };
    const fields = await host.resolveFields(data, { fields: host.fields, changed: {}, lastFields: null, lastData: null, appState: {}, parent: null });
    return Object.keys(fields);
  }

  it.each(blocks)('%s offers the end on a carousel that stops at its ends, unset by default', async (type) => {
    const host = await component(type);
    expect(host.fields['scrollEnd']!.options!.map((o) => o.value)).toEqual(['edge', 'slot']);
    expect(host.defaultProps?.['scrollEnd']).toBeUndefined();
    expect(host.defaultProps?.['scrollEndSlot']).toBeUndefined();
    const keys = await fieldKeys(type, { layout: 'carousel', effect: 'slide', loop: false });
    expect(keys).toContain('scrollEnd');
    expect(keys).not.toContain('scrollEndSlot');
  });

  it.each(blocks)('%s shows the place once "at place N" is chosen at some breakpoint', async (type) => {
    expect(await fieldKeys(type, { layout: 'carousel', effect: 'slide', loop: false, scrollEnd: { base: 'edge', desktop: 'slot' } })).toContain(
      'scrollEndSlot',
    );
  });

  it.each(blocks)('%s hides both on a looping carousel and under the fade effect', async (type) => {
    const looping = await fieldKeys(type, { layout: 'carousel', effect: 'slide', loop: true, scrollEnd: 'slot' });
    expect(looping).not.toContain('scrollEnd');
    expect(looping).not.toContain('scrollEndSlot');
    const fade = await fieldKeys(type, { layout: 'carousel', effect: 'fade', loop: false, scrollEnd: 'slot' });
    expect(fade).not.toContain('scrollEnd');
    expect(fade).not.toContain('scrollEndSlot');
  });

  it.each(['cms.ContentSlider', 'blog.LatestPosts'] as const)('%s hides both in the grid layout', async (type) => {
    const keys = await fieldKeys(type, { layout: 'grid', loop: false, scrollEnd: 'slot' });
    expect(keys).not.toContain('scrollEnd');
    expect(keys).not.toContain('scrollEndSlot');
  });
});
