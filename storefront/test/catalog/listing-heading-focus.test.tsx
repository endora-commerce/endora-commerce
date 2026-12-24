// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ListingHeading } from '../../components/ListingHeading';

/** Issue #2876 — the focus goes to the listing's heading after a change of page, and only then. */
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

function show(listing: string, page: number | undefined): void {
  act(() => {
    root.render(
      <>
        <ListingHeading listing={listing} page={page}>
          Drills
        </ListingHeading>
        <button type="button">control</button>
      </>,
    );
  });
}

function focusControl(): void {
  container.querySelector('button')!.focus();
}

const focused = (): string | undefined => document.activeElement?.tagName;

describe('ListingHeading (#2876)', () => {
  it('is a plain h1 in the server HTML', () => {
    expect(renderToString(<ListingHeading listing="/c/drills" page={2}>Drills</ListingHeading>)).toBe('<h1>Drills</h1>');
  });

  it('leaves the focus alone when the listing opens, on any page', () => {
    show('/c/drills', 3);
    expect(focused()).toBe('BODY');
  });

  it('takes it on another page of the same listing, every time', () => {
    show('/c/drills', 1);
    for (const page of [2, 3, 1]) {
      focusControl();
      show('/c/drills', page);
      expect(focused()).toBe('H1');
    }
  });

  it('leaves it on the control after a change of sorting, page size, view or filter', () => {
    show('/c/drills', 3);
    focusControl();
    show('/c/drills?sort=name', 1);
    expect(focused()).toBe('BUTTON');
    show('/c/drills?sort=name&view=list', 1);
    expect(focused()).toBe('BUTTON');
  });

  it('leaves it where the buyer was after the browser\'s back, and takes it again on the next page', () => {
    show('/c/drills', 3);
    focusControl();
    window.history.replaceState(null, '', '/c/drills?page=2');
    window.dispatchEvent(new PopStateEvent('popstate'));
    show('/c/drills', 2);
    expect(focused()).toBe('BUTTON');
    window.history.replaceState(null, '', '/c/drills?page=3');
    show('/c/drills', 3);
    expect(focused()).toBe('H1');
  });

  it('leaves it alone on a listing without page numbers', () => {
    show('/catalog', undefined);
    focusControl();
    show('/catalog', undefined);
    show('/catalog', 1);
    expect(focused()).toBe('BUTTON');
  });
});
