// @vitest-environment jsdom
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FilterDefinition } from '@endora-commerce/contracts';

/**
 * `specs/221-numbered-pagination/` T031, FR-032 (spec.md US2-5) — a link or a
 * navigation that changes the filters, the ordering or the page size leads to
 * page 1, so it drops `page`; a change of view shows the same products, so it
 * keeps it.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const push = vi.fn();
const startNavigation = vi.fn();
vi.mock('../../components/NavigationFeedback', () => ({ startNavigation }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push }),
  usePathname: () => '/c/drills',
}));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const { CatalogToolbar } = await import('../../components/CatalogToolbar');
const { FilterPanel } = await import('../../components/FilterPanel');
const { MobileFilterSheet } = await import('../../components/mobile/MobileFilterSheet');

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  push.mockReset();
  startNavigation.mockReset();
  window.history.replaceState(null, '', '/c/drills');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = '';
});

function renderToolbar(baseQuery: Record<string, string>, view: 'grid' | 'list' = 'grid'): void {
  act(() => {
    root.render(
      <CatalogToolbar
        shown={24}
        page={3}
        sort="relevance"
        limit={48}
        view={view}
        baseQuery={baseQuery}
        locale="en-US"
        priceOrdering={false}
        priceControlsActive={false}
      />,
    );
  });
}

function choose(name: string, value: string): void {
  const select = container.querySelector<HTMLSelectElement>(`select[name="${name}"]`);
  if (!select) throw new Error(`no ${name} select`);
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

function clickRadio(label: string): void {
  const radio = container.querySelector<HTMLButtonElement>(`button[role="radio"][aria-label="${label}"]`);
  if (!radio) throw new Error(`no ${label} radio`);
  act(() => radio.click());
}

describe('CatalogToolbar — page on a numbered listing (FR-032)', () => {
  it('a new sort drops page', () => {
    renderToolbar({ limit: '48', page: '3' });
    choose('sort', '-createdAt');
    expect(push).toHaveBeenCalledWith('/c/drills?limit=48&sort=-createdAt');
  });

  it('a new page size drops page', () => {
    renderToolbar({ limit: '48', page: '3' });
    choose('limit', '96');
    expect(push).toHaveBeenCalledWith('/c/drills?limit=96');
  });

  it('the default page size drops page as well as limit', () => {
    renderToolbar({ limit: '48', page: '3' });
    choose('limit', '24');
    expect(push).toHaveBeenCalledWith('/c/drills');
  });

  it('a change of view keeps page', () => {
    renderToolbar({ limit: '48', page: '3' });
    clickRadio('List');
    expect(push).toHaveBeenCalledWith('/c/drills?limit=48&page=3&view=list');
  });

  it('back to the grid keeps page too', () => {
    renderToolbar({ limit: '48', view: 'list', page: '3' }, 'list');
    clickRadio('Grid');
    expect(push).toHaveBeenCalledWith('/c/drills?limit=48&page=3');
  });

  it('every change still drops cursor, as before', () => {
    renderToolbar({ cursor: 'b3BhcXVl' });
    clickRadio('List');
    expect(push).toHaveBeenCalledWith('/c/drills?view=list');
  });
});

describe('CatalogToolbar — the progress bar (#2876)', () => {
  it.each([
    ['sort', () => choose('sort', 'name')],
    ['page size', () => choose('limit', '96')],
    ['view', () => clickRadio('List')],
  ])('a new %s starts it once, before the router is asked', (_label, change) => {
    renderToolbar({ limit: '48' });
    change();
    expect(startNavigation).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledTimes(1);
    expect(startNavigation.mock.invocationCallOrder[0]).toBeLessThan(push.mock.invocationCallOrder[0]!);
  });

  it('the view already shown starts nothing: that address never commits, so the bar would stay', () => {
    window.history.replaceState(null, '', '/c/drills?limit=48&page=3');
    renderToolbar({ limit: '48', page: '3' });
    clickRadio('Grid');
    expect(startNavigation).not.toHaveBeenCalled();
  });
});

describe('FilterPanel — page on a numbered listing (FR-032)', () => {
  const filters: FilterDefinition[] = [
    {
      attributeKey: 'color',
      label: 'Color',
      valueType: 'enum',
      filterPosition: 0,
      options: [
        { value: 'red', label: 'red', count: 2 },
        { value: 'blue', label: 'blue', count: 1 },
      ],
    },
  ];
  const html = renderToString(
    <FilterPanel
      filters={filters}
      selected={{ color: ['blue'] }}
      baseQuery={{ view: 'list', limit: '48', page: '3' }}
      basePath="/c/drills"
      locale="en-US"
    />,
  );

  it('submits the filter form without page', () => {
    const hidden = [...html.matchAll(/<input type="hidden" name="([^"]+)"/g)].map((m) => m[1]);
    expect(hidden).toEqual(['view', 'limit']);
  });

  const links = [...html.matchAll(/<a ([^>]*)>(.*?)<\/a>/gs)].map((m) => ({
    href: /href="([^"]*)"/.exec(m[1] ?? '')?.[1]?.replaceAll('&amp;', '&'),
    label: /aria-label="([^"]*)"/.exec(m[1] ?? '')?.[1],
    text: (m[2] ?? '').replace(/<[^>]+>/g, ''),
  }));

  it('clears the filters to an address without page', () => {
    expect(links.find((a) => a.text === 'Clear')?.href).toBe('/c/drills?view=list&limit=48');
  });

  it('removes one filter to an address without page', () => {
    expect(links.find((a) => a.label?.endsWith('blue'))?.href).toBe('/c/drills?view=list&limit=48');
  });
});

describe('MobileFilterSheet — page on a numbered listing (FR-032)', () => {
  it('clears the filters to an address without page', () => {
    act(() => {
      root.render(
        <MobileFilterSheet
          resultCount={24}
          locale="en-US"
          activeFilterCount={1}
          clearHref="/c/drills?view=list&page=3&limit=48"
          labels={{ filters: 'Filters', clear: 'Clear', applyTemplate: 'Show {count}', close: 'Close' }}
        >
          <form />
        </MobileFilterSheet>,
      );
    });
    const trigger = container.querySelector<HTMLButtonElement>('button');
    act(() => trigger?.click());

    const clear = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Clear');
    expect(clear?.getAttribute('href')).toBe('/c/drills?view=list&limit=48');
  });

  it('leaves an address without page as it was given', () => {
    act(() => {
      root.render(
        <MobileFilterSheet
          resultCount={24}
          locale="en-US"
          activeFilterCount={1}
          clearHref="/c/drills?view=list"
          labels={{ filters: 'Filters', clear: 'Clear', applyTemplate: 'Show {count}', close: 'Close' }}
        >
          <form />
        </MobileFilterSheet>,
      );
    });
    act(() => container.querySelector<HTMLButtonElement>('button')?.click());

    const clear = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Clear');
    expect(clear?.getAttribute('href')).toBe('/c/drills?view=list');
  });
});
