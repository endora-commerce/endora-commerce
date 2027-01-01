import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { Link, MemoryRouter } from 'react-router-dom';
import { RecordTabs, RouteTabs } from '@endora-commerce/admin-kit/ui';
import { renderWithI18n } from '../helpers/render-with-i18n';

/**
 * Issue #3630 — a strip wider than a phone keeps its open tab in view. jsdom lays nothing out, so
 * the test gives every tab 120 px in a strip of 300 px; the real layout is measured in a browser.
 */
const TAB = 120;
const STRIP = 300;
const MARGIN = 32;

const stripOf = (node: Element): HTMLElement => node.closest<HTMLElement>('.b2b-tabs-scroll')!;
const strip = (): HTMLElement => stripOf(screen.getByRole('tablist'));
/** A browser stops at 0; jsdom stores what it is given. */
const scrolled = (): number => Math.max(0, strip().scrollLeft);
/** Where the strip has to stand for tab `index` to end `MARGIN` before its right edge. */
const showing = (index: number): number => (index + 1) * TAB + MARGIN - STRIP;

beforeEach(() => {
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    if (this.getAttribute('role') !== 'tab') return new DOMRect(0, 0, STRIP, 40);
    const index = [...this.parentElement!.children].indexOf(this);
    return new DOMRect(index * TAB - stripOf(this).scrollLeft, 0, TAB, 40);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

const VALUES = ['overview', 'members', 'addresses', 'orders', 'quotes', 'notes', 'history'];
const items = (values: readonly string[]) => values.map((value) => ({ value, label: value }));

function Record({ initial, values = VALUES }: { initial: string; values?: readonly string[] }): ReactNode {
  const [value, setValue] = useState(initial);
  return (
    <>
      <button type="button" onClick={() => setValue('history')}>
        See the history
      </button>
      <RecordTabs items={items(values)} value={value} onValueChange={setValue} idBase="record" aria-label="Sections">
        {value}
      </RecordTabs>
    </>
  );
}

describe('the open tab is in view (#3630)', () => {
  it('on load, and the strip stays at its start when it already is', () => {
    const { unmount } = renderWithI18n(<Record initial="history" />);
    expect(scrolled()).toBe(showing(6));
    unmount();
    renderWithI18n(<Record initial="overview" />);
    expect(scrolled()).toBe(0);
  });

  it('when a link inside the page or the keyboard opens a tab', async () => {
    renderWithI18n(<Record initial="overview" />);
    fireEvent.click(screen.getByRole('button', { name: 'See the history' }));
    await waitFor(() => expect(scrolled()).toBe(showing(6)));
    fireEvent.keyDown(screen.getByRole('tab', { name: 'history' }), { key: 'Home' });
    await waitFor(() => expect(scrolled()).toBe(0));
  });

  it('when the open tab arrives after the strip', async () => {
    const { rerender } = renderWithI18n(<Record initial="history" values={VALUES.slice(0, 5)} />);
    expect(scrolled()).toBe(0);
    rerender(<Record initial="history" />);
    await waitFor(() => expect(scrolled()).toBe(showing(6)));
  });

  it("leaves the reader's own swipe alone when nothing about the tabs changed", async () => {
    const { rerender } = renderWithI18n(<Record initial="history" />);
    strip().scrollLeft = 40;
    rerender(<Record initial="history" />);
    await act(async () => Promise.resolve());
    expect(scrolled()).toBe(40);
  });

  it('in a strip of routes, on load and after a navigation', async () => {
    renderWithI18n(
      <MemoryRouter initialEntries={['/notes']}>
        <RouteTabs tabs={VALUES.map((value) => ({ to: `/${value}`, label: value }))} />
        <Link to="/history">Go on</Link>
      </MemoryRouter>,
    );
    expect(scrolled()).toBe(showing(5));
    fireEvent.click(screen.getByRole('link', { name: 'Go on' }));
    await waitFor(() => expect(scrolled()).toBe(showing(6)));
  });

  it('never moves the page', () => {
    const intoView = vi.fn();
    vi.stubGlobal('scrollTo', intoView);
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = intoView;
    try {
      renderWithI18n(<Record initial="history" />);
      expect(intoView).not.toHaveBeenCalled();
    } finally {
      Element.prototype.scrollIntoView = original;
      vi.unstubAllGlobals();
    }
  });
});

describe('the strip on a phone', () => {
  it('takes no margin above or below it, so the gap its parent gives stays', () => {
    const css = readFileSync(resolve(process.cwd(), '../packages/admin-kit/theme.css'), 'utf8');
    const rules = [...css.matchAll(/\.b2b-tabs-scroll \{([^}]*)\}/g)].map((rule) => rule[1]!);
    expect(rules.some((rule) => rule.includes('margin-inline: -4px'))).toBe(true);
    for (const rule of rules) expect(rule).not.toMatch(/\bmargin:|margin-(block|top|bottom)/);
  });
});
