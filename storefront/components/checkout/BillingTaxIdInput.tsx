'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { sameTaxId, taxIdProblem } from '@endora-commerce/contracts';
import type { AddressSummary } from '../../lib/api/organization';
import { CheckoutTextField } from './CheckoutTextField';

/**
 * Issue #3292 — the checkout's billing tax ID input, checked by the backend's own rule
 * (`taxIdProblem`) before the order is sent. A Polish id whose last digit does not match makes the
 * input invalid, so the browser will not submit the form, and is said under it. Never questioned:
 * an empty field, the Organization's stored id (pre-filled as the default) however it is re-typed,
 * and another country's id. The country is the billing address's — the shipping one's when billing
 * is the same — read from the form each time a field changes, since every address input is
 * uncontrolled.
 */
export function BillingTaxIdInput({
  organizationTaxId,
  deliveryAddresses,
  billingAddresses,
  message,
  ...input
}: {
  organizationTaxId?: string | null | undefined;
  deliveryAddresses: readonly AddressSummary[];
  billingAddresses: readonly AddressSummary[];
  /** The sentence said for a wrong last digit, in the page language. */
  message: string;
  /** The field's name, shown on screen. */
  label: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'id' | 'name' | 'placeholder'>): React.ReactNode {
  const ref = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const [invalid, setInvalid] = useState(false);

  useEffect(() => {
    const element = ref.current;
    const form = element?.form;
    if (!element || !form) return;
    const check = (): void => {
      const typed = element.value.trim();
      const wrong =
        typed !== '' &&
        !sameTaxId(organizationTaxId, typed) &&
        taxIdProblem({ taxId: typed, country: billingCountryOf(form, deliveryAddresses, billingAddresses) }) !== null;
      element.setCustomValidity(wrong ? message : '');
      setInvalid(wrong);
    };
    check();
    form.addEventListener('input', check);
    form.addEventListener('change', check);
    return () => {
      form.removeEventListener('input', check);
      form.removeEventListener('change', check);
    };
  }, [organizationTaxId, deliveryAddresses, billingAddresses, message]);

  return (
    <>
      <CheckoutTextField
        {...input}
        ref={ref}
        name="billingTaxId"
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
      />
      {invalid ? (
        <p id={errorId} className="b2b-auth__field-error m-0">
          {message}
        </p>
      ) : null}
    </>
  );
}

/** The billing address's country as the form stands, or `null` when none is chosen yet. */
function billingCountryOf(
  form: HTMLFormElement,
  deliveryAddresses: readonly AddressSummary[],
  billingAddresses: readonly AddressSummary[],
): string | null {
  const value = (name: string): string | null => {
    const element = form.elements.namedItem(name);
    return element instanceof HTMLInputElement || element instanceof HTMLSelectElement ? element.value : null;
  };
  const sameAsShipping = form.elements.namedItem('billingSameAsShipping');
  const prefix = sameAsShipping instanceof HTMLInputElement && sameAsShipping.checked ? 'delivery' : 'billing';
  const savedId = value(`${prefix}AddressId`);
  if (savedId) {
    const saved = (prefix === 'delivery' ? deliveryAddresses : billingAddresses).find((a) => a.id === savedId);
    return saved?.country ?? null;
  }
  return value(`${prefix}_country`) || null;
}
