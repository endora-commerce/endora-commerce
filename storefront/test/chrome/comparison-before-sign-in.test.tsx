// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The header on a sales channel closed to anonymous visitors, before the visitor signs in
 * (issue #3270). The backend refuses such a visitor's comparison, and the browser prints every
 * refused request as an error, so the header does not ask.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { CompareCounterLink } = await import('../../components/CompareToggle');

let root: Root;
let host: HTMLElement;
const fetchMock = vi.fn(async () => Response.json({ data: { products: [{ id: 'p1' }, { id: 'p2' }] } }));

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal('fetch', fetchMock);
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const show = (signInRequired: boolean): Promise<void> =>
  act(async () => {
    root.render(
      <CompareCounterLink
        href="/compare"
        ariaLabel="Compare products"
        icon={<i />}
        salesChannelCode="trade"
        signInRequired={signInRequired}
      />,
    );
  });
const label = (): string | null => host.querySelector('a')!.getAttribute('aria-label');

describe('the comparison count in the header', () => {
  it('is not read while the visitor has to sign in first, nor when a comparison changes', async () => {
    await show(true);
    await act(async () => {
      window.dispatchEvent(new CustomEvent('b2b:compare:changed'));
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(label()).toBe('Compare products');
  });

  it('is read once the visitor has signed in, without a new page load', async () => {
    await show(true);
    await show(false);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(label()).toBe('Compare products · 2');
  });

  it('goes when the visitor signs out', async () => {
    await show(false);
    await show(true);
    expect(label()).toBe('Compare products');
  });
});
