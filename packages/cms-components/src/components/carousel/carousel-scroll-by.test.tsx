// @vitest-environment jsdom
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CarouselShell, type CarouselShellProps } from './CarouselShell.js';

/**
 * `specs/199-page-builder-instance-batch/` US3 — **Scroll by** (`scrollBy`):
 * a click on an arrow moves the carousel by the view (today's, the default)
 * or by one slide, per breakpoint. The geometry is the instance's gallery:
 * six 300 px slides in a 1000 px track, 3.33 per view.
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
const geometry = { scrollLeft: 0 };
const scrollTo = vi.fn((options: ScrollToOptions) => {
  if (typeof options.left === 'number') geometry.scrollLeft = options.left;
});

beforeEach(() => {
  media.width = 1440;
  geometry.scrollLeft = 0;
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
    return isTrack(this) ? 1800 : 0;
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
      <CarouselShell controlsPlacement="below" showDots loop={false} slidesPerView={3.33} {...props}>
        {slides(6)}
      </CarouselShell>,
    ),
  );
  return host;
}

const next = (host: HTMLElement) => host.querySelector<HTMLButtonElement>('.cmsc-pb-carousel__arrow--next')!;
const dots = (host: HTMLElement) => host.querySelectorAll('.cmsc-pb-carousel__dot').length;
const clicks = (host: HTMLElement, times: number): number[] => {
  const targets: number[] = [];
  for (let i = 0; i < times; i += 1) {
    act(() => next(host).click());
    targets.push(geometry.scrollLeft);
  }
  return targets;
};

describe('CarouselShell — scroll by', () => {
  it('unset scrolls by the view, as today: three whole slides, two pages', () => {
    const host = clientDom({});
    expect(dots(host)).toBe(2);
    expect(clicks(host, 1)).toEqual([800]);
  });

  it("'slide' scrolls by one slide; the end is reached after three clicks, the dots count positions", () => {
    const host = clientDom({ scrollBy: 'slide' });
    expect(dots(host)).toBe(4);
    expect(clicks(host, 3)).toEqual([300, 600, 800]);
    expect(next(host).disabled).toBe(true);
  });

  it('per breakpoint: the view on a phone, one slide from the desktop', () => {
    media.width = 390;
    const phone = clientDom({ scrollBy: { base: 'view', desktop: 'slide' } });
    expect(dots(phone)).toBe(2);
    act(() => root!.unmount());
    root = null;
    document.body.innerHTML = '';
    geometry.scrollLeft = 0;
    media.width = 1440;
    const desktop = clientDom({ scrollBy: { base: 'view', desktop: 'slide' } });
    expect(dots(desktop)).toBe(4);
    expect(clicks(desktop, 1)).toEqual([300]);
  });

  it('a tablet without its own value reads the phone one', () => {
    media.width = 800;
    const host = clientDom({ scrollBy: { base: 'slide', desktop: 'view' } });
    expect(dots(host)).toBe(4);
  });
});

type FieldsHost = {
  fields: Record<string, { options?: { value: string }[] }>;
  defaultProps?: Record<string, unknown>;
  resolveFields: (data: unknown, params: unknown) => Promise<Record<string, unknown>> | Record<string, unknown>;
};

describe('the Scroll by field', () => {
  const blocks = ['cms.ContentSlider', 'catalog.ProductSlider', 'blog.LatestPosts'] as const;

  async function fieldKeys(type: (typeof blocks)[number], props: Record<string, unknown>): Promise<string[]> {
    const { defaultPageBuilderConfig } = await import('../../index.js');
    const component = (defaultPageBuilderConfig as unknown as { components: Record<string, FieldsHost> }).components[type]!;
    const data = { props: { ...(component.defaultProps ?? {}), id: 'x', ...props } };
    const fields = await component.resolveFields(data, { fields: component.fields, changed: {}, lastFields: null, lastData: null, appState: {}, parent: null });
    return Object.keys(fields);
  }

  it.each(blocks)('%s offers it on a sliding carousel, per breakpoint, unset by default', async (type) => {
    const { defaultPageBuilderConfig } = await import('../../index.js');
    const component = (defaultPageBuilderConfig as unknown as { components: Record<string, FieldsHost> }).components[type]!;
    expect(component.fields['scrollBy']!.options!.map((o) => o.value)).toEqual(['view', 'slide']);
    expect(component.defaultProps?.['scrollBy']).toBeUndefined();
    expect(await fieldKeys(type, { layout: 'carousel', effect: 'slide' })).toContain('scrollBy');
  });

  it.each(blocks)('%s hides it under the fade effect', async (type) => {
    expect(await fieldKeys(type, { layout: 'carousel', effect: 'fade' })).not.toContain('scrollBy');
  });

  it.each(['cms.ContentSlider', 'blog.LatestPosts'] as const)('%s hides it in the grid layout', async (type) => {
    expect(await fieldKeys(type, { layout: 'grid' })).not.toContain('scrollBy');
  });
});
