// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FilterPanel, type FilterPanelProps } from '../../components/FilterPanel';

/** Issue #3047 — an empty price field stays out of the address the filter form leads to. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const PROPS: FilterPanelProps = {
  filters: [{ attributeKey: 'brand', label: 'Brand', type: 'select', options: [{ value: 'bosch', label: 'Bosch', count: 3 }] } as never],
  selected: { brand: ['bosch'] },
  baseQuery: { sort: 'name' },
  basePath: '/c/drills',
  locale: 'en',
  priceRange: true,
};

/** What the browser would put in the address: jsdom fires no `formdata` event of its own. */
function sent(props: Partial<FilterPanelProps> = {}): [string, string][] {
  act(() => root.render(<FilterPanel {...PROPS} {...props} />));
  const form = container.querySelector('form') as HTMLFormElement;
  const formData = new FormData(form);
  form.dispatchEvent(Object.assign(new Event('formdata'), { formData }));
  return [...formData.entries()] as [string, string][];
}

describe('the filter form', () => {
  it('leaves both price fields out when they are empty, and keeps the rest', () => {
    expect(sent()).toEqual([
      ['sort', 'name'],
      ['filter[attr.brand]', 'bosch'],
    ]);
  });

  it('sends the bound that is filled in, a zero included', () => {
    expect(sent({ selectedPriceRange: { min: 0 } })).toContainEqual(['minPrice', '0']);
    expect(sent().map(([name]) => name)).not.toContain('maxPrice');
  });

  it('keeps the fields usable afterwards', () => {
    sent();
    expect((container.querySelector('input[name="minPrice"]') as HTMLInputElement).disabled).toBe(false);
  });

  it('is a plain GET form with both fields before any JavaScript runs', () => {
    const html = renderToStaticMarkup(<FilterPanel {...PROPS} formAction="/c/drills" />);
    expect(html).toContain('<form action="/c/drills" method="GET">');
    expect(html).toContain('name="minPrice"');
    expect(html).toContain('name="maxPrice"');
  });
});
