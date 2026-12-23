// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewForm } from '../../components/reviews/ReviewForm';
import { tForLocale } from '../../lib/i18n/messages';
import type { ReviewFormState, ReviewFormValues } from '../../lib/reviews/review-form-state';

/** `specs/215-product-reviews/` T077 — the review form (FR-011, contracts/storefront-rendering.md §2). */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = tForLocale('en-US');
const VALUES: ReviewFormValues = { rating: 4, title: 'Solid', body: 'Works.', displayName: 'Anna K.' };
const action = vi.fn<(state: ReviewFormState, data: FormData) => Promise<ReviewFormState>>();

let host: HTMLDivElement;
let root: Root;
const form = (initial: ReviewFormValues = VALUES, locale = 'en-US') => (
  <ReviewForm action={action} locale={locale} hidden={{ reviewId: 'r-1', expectedVersion: '3' }} initial={initial} submitLabel="Save" pendingLabel="Saving" hint="A hint" cancel={<b>Cancel</b>}>
    <a href="/account/reviews">back</a>
  </ReviewForm>
);
const field = <T extends HTMLElement = HTMLInputElement>(name: string): T => host.querySelector<T>(`[name="${name}"]`)!;
const status = (): HTMLElement => host.querySelector<HTMLElement>('[role="status"]')!;
function type(name: string, value: string): void {
  const input = field<HTMLInputElement | HTMLTextAreaElement>(name);
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const submit = async (): Promise<void> => {
  await act(async () => host.querySelector('form')!.requestSubmit());
};

beforeEach(() => {
  action.mockReset();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(form()));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('ReviewForm', () => {
  it('asks for the stars with five labelled radios in a fieldset, and for bounded texts', () => {
    const radios = [...host.querySelectorAll<HTMLInputElement>('fieldset input[type="radio"]')];
    expect(host.querySelector('fieldset > legend')!.textContent).toBe(t('reviews.form.rating'));
    expect(radios.map((radio) => radio.labels![0]!.textContent)).toEqual([1, 2, 3, 4, 5].map((n) => `${n} out of 5`));
    expect(radios.every((radio) => radio.required)).toBe(true);
    expect(radios.find((radio) => radio.checked)!.value).toBe('4');
    expect([field('title').maxLength, field('body').maxLength, field('displayName').maxLength]).toEqual([120, 5000, 60]);
    for (const name of ['title', 'body', 'displayName']) expect(field(name).labels).toHaveLength(1);
  });

  it('counts what is typed', () => {
    const note = (): string => document.getElementById(field('body').getAttribute('aria-describedby')!)!.textContent!;
    expect(note()).toBe('6 of 5,000 characters');
    type('body', 'Works well');
    expect(note()).toBe('10 of 5,000 characters');
  });

  it('spells out the name shown publicly, and Anonymous customer for an emptied field', () => {
    expect(host.textContent).toContain('Shown publicly as: Anna K.');
    type('displayName', 'Ania');
    expect(host.textContent).toContain('Shown publicly as: Ania');
    type('displayName', '  ');
    expect(host.textContent).toContain('Shown publicly as: Anonymous customer');
  });

  it('posts the fields and what names the review to the server action', async () => {
    action.mockResolvedValue({ kind: 'saved', status: 'approved' });
    type('displayName', '');
    await submit();
    expect(Object.fromEntries(action.mock.calls[0]![1])).toEqual({
      reviewId: 'r-1', expectedVersion: '3', rating: '4', title: 'Solid', body: 'Works.', displayName: '',
    });
    expect(action).toHaveBeenCalledTimes(1);
  });

  it.each(['pending', 'approved', 'rejected'] as const)('says what a save as %s means, in a focused status region', async (saved) => {
    action.mockResolvedValue({ kind: 'saved', status: saved });
    const region = status();
    expect(region.textContent).toBe('');
    expect(host.textContent).toContain('A hint');
    expect(host.textContent).toContain('Cancel');
    expect(host.textContent).not.toContain('back');
    await submit();
    expect(status()).toBe(region);
    expect(region.textContent).toBe(t(`reviews.form.saved.${saved}`));
    expect(document.activeElement).toBe(region);
    expect(host.querySelector('form')).toBeNull();
    expect(host.textContent).not.toMatch(/A hint|Cancel/);
    expect(host.querySelector('a')!.textContent).toBe('back');
  });

  it('keeps what was typed after a refusal, and says why in the catalogue’s words', async () => {
    action.mockResolvedValue({ kind: 'refused', error: 'PRODUCT_REVIEW_RATE_LIMITED', fields: {}, values: VALUES });
    type('body', 'A longer text');
    await submit();
    expect(status().textContent).toBe(t('reviews.error.PRODUCT_REVIEW_RATE_LIMITED'));
    expect(document.activeElement).toBe(status());
    expect(field('body').value).toBe('A longer text');
    expect(field('title').value).toBe('Solid');
  });

  it('reads an unknown code as the generic failure, never as the code', async () => {
    action.mockResolvedValue({ kind: 'refused', error: 'SOMETHING_NEW', fields: {}, values: VALUES });
    await submit();
    expect(status().textContent).toBe(t('reviews.error.FAILED'));
  });

  it('names the field at fault beside it and moves focus there', async () => {
    action.mockResolvedValue({ kind: 'refused', error: 'VALIDATION_FAILED', fields: { displayName: 'reviews.form.field.displayName' }, values: VALUES });
    await submit();
    const name = field('displayName');
    expect(document.activeElement).toBe(name);
    expect(name.getAttribute('aria-invalid')).toBe('true');
    expect(name.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent)).toContain(
      t('reviews.form.field.displayName'),
    );
  });

  it('sends one save while one is on its way', async () => {
    let answer: (state: ReviewFormState) => void = () => {};
    action.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await submit();
    expect(host.querySelector('button')!.textContent).toBe('Saving');
    await submit();
    expect(action).toHaveBeenCalledTimes(1);
    await act(async () => answer({ kind: 'saved', status: 'approved' }));
    // A second one would have waited for the first.
    expect(action).toHaveBeenCalledTimes(1);
  });

  it('is a form the server renders whole, in the page’s language', () => {
    const html = renderToString(form(VALUES, 'pl-PL'));
    expect(html).toContain('Widoczne publicznie jako: Anna K.');
    expect(html).toContain('type="radio"');
    expect(html).toContain('name="expectedVersion"');
  });
});
