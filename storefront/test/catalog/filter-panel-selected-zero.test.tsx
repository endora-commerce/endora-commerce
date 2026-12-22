import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { FilterDefinition } from '@endora-commerce/contracts';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/bolts',
}));

const { FilterPanel } = await import('../../components/FilterPanel');

/**
 * Issue #1380 — once a selection narrows the other facets' counts, a selected
 * option can drop to 0 (blue, with "size L" selected and no blue product in L).
 * The backend still returns it, with 0, and the panel must keep rendering it
 * checked: the panel is a hidden form, so an option it stops rendering is
 * dropped silently on the next submit, and the chip that lets the buyer remove
 * it disappears with it.
 */
describe('FilterPanel — a selected option counted at 0', () => {
  const filters: FilterDefinition[] = [
    {
      attributeKey: 'color',
      label: 'Color',
      valueType: 'enum',
      filterPosition: 0,
      options: [
        { value: 'red', label: 'red', count: 2 },
        { value: 'blue', label: 'blue', count: 0 },
      ],
    },
  ];

  const html = renderToString(
    <FilterPanel
      filters={filters}
      selected={{ color: ['blue'] }}
      baseQuery={{}}
      basePath="/c/bolts"
      locale="en-US"
    />,
  );

  it('SF6 — renders it checked, with its 0, and offers its chip', () => {
    const blue = /<label[^>]*>(?:(?!<\/label>).)*value="blue"(?:(?!<\/label>).)*<\/label>/s.exec(html)?.[0];
    expect(blue, 'the selected option is not rendered').toBeDefined();
    expect(blue).toMatch(/checked=""/);
    expect(blue).toMatch(/>0<\/span>/);
    // The chip's remove link drops the one selection it names.
    expect(html).toMatch(/<a aria-label="[^"]*blue"[^>]*href="\/c\/bolts"/);
  });
});
