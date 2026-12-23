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
  SearchSuggestError: class SearchSuggestError extends Error {
    constructor(
      readonly status: number,
      readonly code: string,
    ) {
      super(code);
    }
  },
  getSuggestions: vi.fn(async (_query: unknown) => ({
    data: [
      { id: 'p1', sku: 'S-1', name: 'Bolt', slug: 'bolt', primaryAssetUrl: null, price: null },
      { id: 'p2', sku: 'S-2', name: 'Nut', slug: 'nut', primaryAssetUrl: null, price: null },
    ],
    meta: { limit: 8, minimumQueryLength: 3, queryEcho: 'bol' },
  })),
}));

const { SearchAutocomplete } = await import('../../components/SearchAutocomplete');
const { getSuggestions, SearchSuggestError } = await import('../../lib/api/search');

/** What a click would have opened: jsdom cannot navigate. */
const followed: string[] = [];
const follow = (e: MouseEvent): void => {
  const link = (e.target as Element).closest('a');
  if (!link || e.defaultPrevented) return;
  followed.push(link.getAttribute('href')!);
  e.preventDefault();
};

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  followed.length = 0;
  document.addEventListener('click', follow);
  Element.prototype.scrollIntoView = vi.fn();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.removeEventListener('click', follow);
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

function type(input: HTMLInputElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function typeQuery(input: HTMLInputElement, text: string): Promise<void> {
  act(() => input.focus());
  type(input, text);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
}

/** Presses a key, and says whether the browser may still act on it. */
function press(input: HTMLInputElement, key: string): boolean {
  let browserActs = true;
  act(() => {
    browserActs = input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
  return browserActs;
}

const options = (): HTMLElement[] => [...host.querySelectorAll<HTMLElement>('[role="option"]')];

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
    expect(options()).toHaveLength(3);
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[0]?.id);
    expect(options()[0]?.getAttribute('aria-selected')).toBe('true');

    press(input, 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[1]?.id);
  });

  it('Escape closes the list and leaves focus in the field', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    press(input, 'ArrowDown');

    // The first Escape only closes the list: the browser must not clear the field.
    expect(press(input, 'Escape')).toBe(false);
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    expect(document.activeElement).toBe(input);

    expect(press(input, 'Escape')).toBe(true);
  });
});

/** Issue #2843 — what is inside the open list. */
describe('header search suggestions as a listbox', () => {
  it('holds options and nothing else, each a link of its own and none a tab stop', async () => {
    await typeQuery(render(), 'bol');
    const listbox = host.querySelector('[role="listbox"]')!;
    expect([...listbox.children].map((child) => child.getAttribute('role'))).toEqual(['option', 'option', 'option']);
    expect(options().map((row) => row.getAttribute('href'))).toEqual(['/p/bolt', '/p/nut', '/search?q=bol']);
    expect(options().every((row) => row.tagName === 'A' && row.tabIndex === -1)).toBe(true);
    expect(listbox.querySelectorAll('[role="option"] :is(a, button, input, [tabindex])')).toHaveLength(0);
    expect(options().at(-1)?.textContent).toBe('See all');
  });

  it('reaches "see all results" with the arrow keys, stops there, and Enter opens it', async () => {
    const input = render();
    await typeQuery(input, 'bol t');
    for (let i = 0; i < 5; i += 1) press(input, 'ArrowDown');
    expect(input.getAttribute('aria-activedescendant')).toBe(options()[2]?.id);
    expect(press(input, 'Enter')).toBe(false);
    expect(followed).toEqual(['/search?q=bol%20t']);
  });

  it('Enter opens the highlighted product, and submits the form when nothing is highlighted', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    expect(press(input, 'Enter')).toBe(true);
    expect(followed).toEqual([]);

    press(input, 'ArrowDown');
    press(input, 'ArrowDown');
    expect(press(input, 'Enter')).toBe(false);
    expect(followed).toEqual(['/p/nut']);
  });

  it('brings the highlighted row into view', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    press(input, 'ArrowDown');
    expect(vi.mocked(Element.prototype.scrollIntoView).mock.contexts).toEqual([options()[0]]);
  });

  it('leaves every click on a row to the browser, and keeps focus in the field', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    const send = (type: string, init: MouseEventInit = {}): boolean => {
      let kept = true;
      act(() => {
        kept = options()[0]!.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
      });
      return kept;
    };
    // Refused, the press would leave the focus alone, but a browser then never starts a drag.
    expect(send('mousedown')).toBe(true);
    act(() => options()[0]!.focus());
    expect(input.getAttribute('aria-expanded')).toBe('true');
    send('mouseup');
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect(send('auxclick', { button: 1 })).toBe(true);
    act(() => options()[0]!.focus());
    expect(send('contextmenu', { button: 2 })).toBe(true);
    expect(document.activeElement).toBe(input);
    send('click');
    expect(followed).toEqual(['/p/bolt']);
  });

  it('forgets the highlighted row as soon as the text changes: Enter searches for the new text', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    press(input, 'ArrowDown');
    // Inside the debounce, while the rows on screen still answer "bol".
    type(input, 'bolt');
    expect(input.hasAttribute('aria-activedescendant')).toBe(false);
    expect(press(input, 'Enter')).toBe(true);
    expect(followed).toEqual([]);
  });

  it('closes when focus leaves the field, for its own Search button too', async () => {
    const input = render();
    await typeQuery(input, 'bol');
    expect(input.getAttribute('aria-expanded')).toBe('true');
    act(() => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.focus());
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
  });

  it('says search is unavailable in a status region outside any list, and Escape closes it', async () => {
    vi.mocked(getSuggestions).mockRejectedValueOnce(new SearchSuggestError(503, 'SEARCH_UNAVAILABLE', ''));
    const input = render();
    // Mounted before it has anything to say, or its first message is not announced (WCAG 4.1.3).
    const status = host.querySelector('[role="status"]')!;
    expect(status.textContent).toBe('');

    await typeQuery(input, 'bol');
    expect(status.textContent).toBe('Unavailable');
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(input.getAttribute('aria-expanded')).toBe('false');

    // As with the list, the first Escape must not clear the typed text.
    expect(press(input, 'Escape')).toBe(false);
    expect(status.textContent).toBe('');
    expect(press(input, 'Escape')).toBe(true);
  });
});
