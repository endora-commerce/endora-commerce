'use client';

import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';

/**
 * A text field of the checkout with its name on screen: the label rests in the empty field and
 * stays above the text once it is filled, as on the sign-in and registration forms.
 */
export function CheckoutTextField({
  label,
  ref,
  ...input
}: {
  label: string;
  ref?: Ref<HTMLInputElement>;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'id' | 'placeholder'>): ReactNode {
  const id = useId();
  return (
    <div className="b2b-auth__field">
      <label htmlFor={id}>{label}</label>
      <input {...input} id={id} ref={ref} placeholder=" " />
    </div>
  );
}
