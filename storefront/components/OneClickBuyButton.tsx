'use client';

import { useActionState, type ReactNode } from 'react';
import { ONE_CLICK_IDLE, type OneClickResult } from '../lib/oneClickState';
import { CartSubmitButton } from './CartSubmitButton';

const NOTE_ID = 'one-click-note';

/**
 * PDP one-click buy — posts through `useActionState` so a refusal stays on the
 * product page and is shown next to the button (issue #2626). Success is still
 * a redirect from the server action (gateway URL or `/orders/<id>`).
 *
 * Uses {@link CartSubmitButton} so a second click while the order is in flight
 * is disabled (same pending pattern as add-to-cart).
 */
export function OneClickBuyButton(props: {
  productId: string;
  variantId?: string | undefined;
  label: string;
  /** Issue #3803 — what pressing does, under the button, for a private customer. */
  note?: string | undefined;
  oneClickAction: (
    prevState: OneClickResult,
    formData: FormData,
  ) => OneClickResult | Promise<OneClickResult>;
}): ReactNode {
  const [state, formAction] = useActionState(props.oneClickAction, ONE_CLICK_IDLE);

  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} className="inline-flex gap-2">
        <input type="hidden" name="productId" value={props.productId} />
        {props.variantId ? <input type="hidden" name="variantId" value={props.variantId} /> : null}
        <CartSubmitButton className="b2b-cta" label={props.label} {...(props.note ? { describedBy: NOTE_ID } : {})} />
      </form>
      {props.note ? (
        <p id={NOTE_ID} className="m-0 text-[13px] text-muted">
          {props.note}
        </p>
      ) : null}
      {state.status === 'error' ? (
        <p role="alert" className="text-[13px] text-bad">
          {state.message}
        </p>
      ) : null}
    </div>
  );
}
