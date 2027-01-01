import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { FilterDefinition } from '@endora-commerce/contracts';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/bolts',
}));

const { FilterPanel } = await import('../../components/FilterPanel');
const { mobileFilterApplyLabel } = await import('../../components/mobile/MobileFilterSheet');

/**
 * Issue #2604 — the filter counts and the mobile sheet's "Show n results" are
 * written in the page's locale, not always in Polish (`1 234`).
 */
const filters: FilterDefinition[] = [
  {
    attributeKey: 'color',
    label: 'Color',
    valueType: 'enum',
    filterPosition: 0,
    options: [{ value: 'red', label: 'red', count: 1234 }],
  },
];

function countIn(locale: string): string | undefined {
  const html = renderToString(<FilterPanel filters={filters} selected={{}} baseQuery={{}} basePath="/c/bolts" locale={locale} />);
  return /<span class="font-mono[^"]*">([^<]*)<\/span>/.exec(html)?.[1];
}

describe('filter counts follow the page locale (#2604)', () => {
  it('writes a facet count in the page locale', () => {
    expect(countIn('en-US')).toBe('1,234');
    expect(countIn('de-DE')).toBe('1.234');
    expect(countIn('pl-PL')).toBe(new Intl.NumberFormat('pl-PL').format(1234));
  });

  it('writes the mobile sheet’s result count in the page locale', () => {
    expect(mobileFilterApplyLabel('Show {count} results', 1248, 'en-US')).toBe('Show 1,248 results');
    expect(mobileFilterApplyLabel('{count} Ergebnisse', 1248, 'de-DE')).toBe('1.248 Ergebnisse');
  });
});
