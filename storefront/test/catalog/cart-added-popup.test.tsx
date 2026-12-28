// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CartAddedPopup } from '../../components/CartAddedPopup';
import type { AddToCartResult } from '../../lib/cartAddState';

/**
 * Issue #3633 — a product added to an approved cart from its product page
 * withdraws the approval. The popup says so there, and stays until it is closed;
 * any other confirmation goes after a while, as before.
 */
vi.mock('../../lib/i18n/localized-link', () => ({
  LocalizedLink: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));

const SENTENCE = 'Your cart was changed after it was approved, so the approval was withdrawn. Send it for approval again.';

describe('CartAddedPopup', () => {
  let container: HTMLElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });
  const show = (state: AddToCartResult) => act(() => root.render(<CartAddedPopup state={state} locale="en-US" />));

  it('says that the approval was withdrawn, and stays until it is closed', () => {
    show({ status: 'success', token: 1, approvalWithdrawn: true });
    expect(container.textContent).toContain('Product added to the cart.');
    expect(container.textContent).toContain(SENTENCE);
    act(() => void vi.advanceTimersByTime(60_000));
    expect(container.textContent).toContain(SENTENCE);
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click());
    expect(container.textContent).toBe('');
  });

  it('says only that the product was added to any other cart, and goes', () => {
    show({ status: 'success', token: 1, approvalWithdrawn: false });
    expect(container.textContent).toContain('Product added to the cart.');
    expect(container.textContent).not.toContain('approval');
    act(() => void vi.advanceTimersByTime(8_000));
    expect(container.textContent).toBe('');
  });
});
