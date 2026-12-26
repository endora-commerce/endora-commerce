// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AddressSection } from '../../components/checkout/AddressSection';
import type { AddressSummary } from '../../lib/api/organization';
import { CHECKOUT_ERRORS } from '../../lib/commerce-errors';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #3292 — at checkout, a Polish billing tax id whose last digit does not match is caught on
 * the field before the order is sent, by the backend's own rule: the field is invalid (the form
 * will not submit) and says what to fix. The Organization's stored id, pre-filled as the default,
 * is never questioned, nor is another country's id. A refusal the backend gives anyway
 * (`ORDER_BILLING_TAX_ID_INVALID`) has its own sentence on the failure page.
 * Synthetic ids: `1234567890` fails the check digit, `5260000005` passes.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const address = (id: string, kind: 'delivery' | 'billing', country: string): AddressSummary => ({
  id,
  organizationId: 'org-1',
  kind,
  recipientName: 'Acme Sp. z o.o.',
  street: 'ul. Testowa 1',
  city: 'Warszawa',
  postalCode: '00-001',
  country,
  phone: null,
  isDefault: true,
});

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

function mount(
  props: { organizationTaxId?: string | null; deliveryCountry?: string; billingAddresses?: AddressSummary[] } = {},
): HTMLFormElement {
  const form = document.createElement('form');
  container.appendChild(form);
  root = createRoot(form);
  act(() =>
    root.render(
      <AddressSection
        deliveryAddresses={[address('d1', 'delivery', props.deliveryCountry ?? 'PL')]}
        billingAddresses={props.billingAddresses ?? []}
        locale="en-US"
        countries={[
          { code: 'PL', label: 'Poland' },
          { code: 'DE', label: 'Germany' },
        ]}
        organizationName="Acme"
        organizationTaxId={props.organizationTaxId ?? null}
      />,
    ),
  );
  return form;
}

function taxInput(form: HTMLFormElement): HTMLInputElement {
  return form.querySelector('input[name="billingTaxId"]') as HTMLInputElement;
}

function type(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const MESSAGE = 'Check the tax ID: the last digit does not match.';

describe('the checkout billing tax id and its check digit (#3292)', () => {
  it('marks a wrong last digit invalid, so the form does not submit, and says what to fix', () => {
    const form = mount();
    const input = taxInput(form);
    type(input, '123-456-78-90');
    expect(input.validity.customError).toBe(true);
    expect(input.validationMessage).toBe(MESSAGE);
    expect(form.checkValidity()).toBe(false);
    const describedBy = input.getAttribute('aria-describedby') ?? '';
    expect(describedBy).not.toBe('');
    expect(document.getElementById(describedBy)?.textContent).toBe(MESSAGE);
    expect(input.getAttribute('aria-invalid')).toBe('true');

    type(input, 'PL 526-000-00-05');
    expect(input.validity.customError).toBe(false);
    expect(input.getAttribute('aria-invalid')).toBeNull();
  });

  it('never questions the stored id it pre-fills, however it is re-typed', () => {
    const form = mount({ organizationTaxId: 'PL1234567890' });
    const input = taxInput(form);
    expect(input.value).toBe('PL1234567890');
    expect(input.validity.customError).toBe(false);
    type(input, '123 456 78 90');
    expect(input.validity.customError).toBe(false);
  });

  it('leaves another country’s id alone, and bare digits for a billing address outside Poland', () => {
    const form = mount({ deliveryCountry: 'DE' });
    const input = taxInput(form);
    type(input, 'DE123456789');
    expect(input.validity.customError).toBe(false);
    type(input, '1234567890');
    expect(input.validity.customError).toBe(false);
    type(input, 'PL1234567890');
    expect(input.validity.customError).toBe(true);
  });

  // Review of #3335 — the billing address's inputs appear only once "same as shipping" is cleared,
  // without an input event of their own; the check follows them as they appear.
  it('checks again when the billing address appears after the tax id was typed', () => {
    // As on the page: React's root is above the form, so the form's own listeners run before React
    // renders what a change brings.
    act(() =>
      root.render(
        <form>
          <AddressSection
            deliveryAddresses={[address('d1', 'delivery', 'DE')]}
            billingAddresses={[address('b1', 'billing', 'PL')]}
            locale="en-US"
            countries={[{ code: 'PL', label: 'Poland' }]}
            organizationName="Acme"
            organizationTaxId={null}
          />
        </form>,
      ),
    );
    const form = container.querySelector('form')!;
    const input = taxInput(form);
    type(input, '1234567890');
    expect(input.validity.customError).toBe(false);

    const same = form.querySelector('input[name="billingSameAsShipping"]') as HTMLInputElement;
    act(() => same.click());
    expect(form.querySelector('select[name="billingAddressId"]')).not.toBeNull();
    expect(input.validity.customError).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');

    act(() => same.click());
    expect(input.validity.customError).toBe(false);
  });

  it('has a sentence of its own on the failure page, in both languages', () => {
    expect(CHECKOUT_ERRORS.isCode('ORDER_BILLING_TAX_ID_INVALID')).toBe(true);
    const key = CHECKOUT_ERRORS.errorKey('ORDER_BILLING_TAX_ID_INVALID');
    expect(key).not.toBe(CHECKOUT_ERRORS.errorKey('FAILED'));
    expect(tForLocale('en-US')(key!)).toMatch(/^Check the tax ID: the last digit does not match\./);
    expect(tForLocale('pl-PL')(key!)).toMatch(/^Sprawdź numer NIP: ostatnia cyfra się nie zgadza\./);
  });
});
