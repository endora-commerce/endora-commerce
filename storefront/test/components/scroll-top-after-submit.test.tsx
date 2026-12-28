// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollTopAfterSubmit } from '../../components/ScrollTopAfterSubmit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let pathname = '/login';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));

/** Issue #3524 — the page after a submitted form opens at the top. */
describe('ScrollTopAfterSubmit', () => {
  const scrollTo = vi.fn();
  let root: Root;
  let form: HTMLFormElement;

  const show = async (path: string) => {
    window.history.replaceState(null, '', path);
    pathname = path.split('#')[0]!;
    await act(async () => root.render(<ScrollTopAfterSubmit />));
  };
  const submit = () => form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));

  beforeEach(async () => {
    scrollTo.mockReset();
    window.scrollTo = scrollTo as typeof window.scrollTo;
    form = document.body.appendChild(document.createElement('form'));
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await show('/login');
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    document.body.innerHTML = '';
  });

  it('scrolls to the top once the form led to another page, and only once', async () => {
    submit();
    await show('/account');
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, left: 0, behavior: 'instant' });
    await show('/orders');
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it('leaves the page alone when the form stays on it, and any other navigation', async () => {
    await show('/account');
    submit();
    await show('/account');
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('leaves going back to the browser, and a fragment to its element', async () => {
    submit();
    window.dispatchEvent(new PopStateEvent('popstate'));
    await show('/catalog');
    submit();
    await show('/account/reviews#review-1');
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
