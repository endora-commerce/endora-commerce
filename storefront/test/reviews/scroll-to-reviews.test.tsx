// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollToReviews } from '../../components/reviews/ScrollToReviews';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A link to `#reviews` is followed before the streamed section is in the page (FR-037). */
describe('a page opened at #reviews', () => {
  let root: Root;
  const scrolled = vi.fn();

  beforeEach(() => {
    document.body.innerHTML = '<section id="reviews"></section><div id="root"></div>';
    document.getElementById('reviews')!.scrollIntoView = scrolled;
    root = createRoot(document.getElementById('root')!);
    scrolled.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    history.replaceState(null, '', '/');
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
  });

  it('goes to the section once it is there', () => {
    history.replaceState(null, '', '/p/bolt#reviews');
    act(() => root.render(<ScrollToReviews />));
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it('goes there after a sign-in, which keeps the query and loses the fragment', () => {
    history.replaceState(null, '', '/p/bolt?at=reviews');
    act(() => root.render(<ScrollToReviews />));
    expect(scrolled).toHaveBeenCalledTimes(1);
  });

  it('stays where a reader has already scrolled', () => {
    history.replaceState(null, '', '/p/bolt#reviews');
    Object.defineProperty(window, 'scrollY', { value: 300, configurable: true });
    act(() => root.render(<ScrollToReviews />));
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('does nothing for another address', () => {
    history.replaceState(null, '', '/p/bolt');
    act(() => root.render(<ScrollToReviews />));
    expect(scrolled).not.toHaveBeenCalled();
  });
});
