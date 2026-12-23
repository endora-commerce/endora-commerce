// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_REVIEW_REPORT_REASONS } from '@endora-commerce/contracts';
import { ReportReviewButton } from '../../components/reviews/ReportReviewButton';
import type { ReportReviewState } from '../../lib/reviews/review-form-state';

/** `specs/215-product-reviews/` T081 — reporting a review (FR-050 on the storefront). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const action = vi.fn<(state: ReportReviewState, data: FormData) => Promise<ReportReviewState>>();
let host: HTMLDivElement;
let root: Root;
const status = (): HTMLElement => host.querySelector<HTMLElement>('[role="status"]')!;
const send = async (): Promise<void> => {
  await act(async () => host.querySelector('form')!.requestSubmit());
};

beforeEach(() => {
  action.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<ReportReviewButton reviewId="r-1" author="Anna K." locale="en-US" action={action} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('ReportReviewButton', () => {
  it('opens a form that asks for one of the reasons, and names whose review it is', () => {
    expect(host.querySelector('details > summary')!.getAttribute('aria-label')).toBe('Report the review by Anna K.');
    const select = host.querySelector('select')!;
    expect(select.required).toBe(true);
    expect(select.labels).toHaveLength(1);
    expect([...select.options].map((option) => option.value)).toEqual(['', ...PRODUCT_REVIEW_REPORT_REASONS]);
    expect(host.textContent).toContain('Offensive content');
  });

  it('thanks the customer in place of the form and moves focus there', async () => {
    action.mockResolvedValue({ kind: 'sent' });
    host.querySelector('select')!.value = 'spam';
    await send();
    expect(Object.fromEntries(action.mock.calls[0]![1])).toEqual({ reviewId: 'r-1', reason: 'spam' });
    expect(status().textContent).toBe('Thank you. The shop will look at this review.');
    expect(document.activeElement).toBe(status());
    expect(host.querySelector('form')).toBeNull();
  });

  it('says why a report was not taken and keeps the reason', async () => {
    action.mockResolvedValue({ kind: 'refused', error: 'PRODUCT_REVIEW_OWN_REVIEW' });
    host.querySelector('select')!.value = 'other';
    await send();
    expect(status().textContent).toBe('You cannot report your own review.');
    expect(host.querySelector('select')!.value).toBe('other');
  });
});
