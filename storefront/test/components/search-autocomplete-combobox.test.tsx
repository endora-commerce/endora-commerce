// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #2781 — the header search field is announced as what it is: a combobox
 * whose suggestion list it controls, with the highlighted suggestion named as
 * the active descendant while focus stays in the field. Before, the field
 * carried `aria-expanded` with no role that allows it, so assistive
 * technology was told nothing about the list the arrow keys move through.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../lib/api/search', () => ({
  SearchSuggestError: class SearchSuggestError extends Error {},
  getSuggestions: vi.fn(async () => ({
    data: [
      { id: 'p1', sku: 'S-1', name: 'Bolt', slug: 'bolt', primaryAssetUrl: null, price: null },
      { id: 'p2', sku: 'S-2', name: 'Nut', slug: 'nut', primaryAssetUrl: null, price: null },
    ],
    meta: { limit: 8, minimumQueryLength: 3, queryEcho: 'bol' },
  })),
}));

const { SearchAutocomplete } = await import('../../components/SearchAutocomplete');

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function render(): HTMLInputElement {
  act(() => {
    root.render(
      <SearchAutocomplete
        apiBaseUrl="http://api.test"
        locale="en"
        salesChannelCode="web"
        placeholder="Search"
        searchActionLabel="Search"
        requestQuoteLabel="Request a quote"
        listPriceLabel="List price"
        yourPriceLabel="Your price"
        seeAllResultsLabel="See all"
        unavailableLabel="Unavailable"
      />,
    );
  });
  return host.querySelector('input[name="q"]') as HTMLInputElement;
}

async function typeQuery(input: HTMLInputElement, text: string): Promise<void> {
  act(() => input.focus());
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

function press(input: HTMLInputElement, key: string): void {
  act(() => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
  });
}

describe('header search field as a combobox', () => {
  it('is a combobox that names the list it controls, collapsed until suggestions arrive', () => {
    const input = render();
    expect(input.getAttribute('role')).toBe('combobox');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.getAttribute('aria-controls')).toMatch(/\S/u);
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
  });

  it('expands onto the listbox it names, and the arrow keys move the active descendant', async () => {
    const input = render();
    await typeQuery(input, 'bol');

    expect(input.getAttribute('aria-expanded')).toBe('true');
    const listbox = host.querySelector('[role="listbox"]');
    expect(listbox?.id).toBe(input.getAttribute('aria-controls'));

    press(input, 'ArrowDown');
    const options = [...host.querySelectorAll('[role="option"]')];
    expect(options).toHaveLength(2);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    expect(options[0]?.getAttribute('aria-selected')).toBe('true');

    press(input, 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1]?.id);
  });

  it('Escape closes the list and leaves focus in the field', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    press(input, 'ArrowDown');

    press(input, 'Escape');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    expect(document.activeElement).toBe(input);
  });
});
