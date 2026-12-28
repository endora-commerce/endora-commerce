// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Issue #2876 — the progress bar for a script's navigation, and for the browser's back and forward. */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let pathname = '/c/drills';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));
const { NavigationFeedback, startNavigation } = await import('../components/NavigationFeedback');

let container: HTMLDivElement;
let root: Root;

function render(): void {
  act(() => root.render(<NavigationFeedback label="Loading" slowLabel="Still loading" />));
}

/** The browser changes the address, then says so. */
function browserMovesTo(address: string): void {
  window.history.replaceState(null, '', address);
  act(() => {
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
}

const wait = (ms: number): void => act(() => void vi.advanceTimersByTime(ms));
const bar = (): boolean => container.querySelector('.b2b-progress') !== null;

beforeEach(() => {
  vi.useFakeTimers();
  pathname = '/c/drills';
  window.history.replaceState(null, '', '/c/drills?page=3');
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  render();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe('NavigationFeedback — navigations that are not a link (#2876)', () => {
  it('startNavigation shows the bar until the address changes', () => {
    act(() => startNavigation());
    wait(250);
    expect(bar()).toBe(true);
    window.history.replaceState(null, '', '/c/drills?sort=name');
    wait(150);
    expect(bar()).toBe(false);
  });

  it('back within one listing leaves no bar behind', () => {
    browserMovesTo('/c/drills?page=2');
    wait(1_000);
    expect(bar()).toBe(false);
  });

  it('back to another path shows the bar until that page is there', () => {
    browserMovesTo('/p/drill-1');
    wait(250);
    expect(bar()).toBe(true);
    pathname = '/p/drill-1';
    render();
    expect(bar()).toBe(false);
  });
});
