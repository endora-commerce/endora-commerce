'use client';

import { useActionState, useEffect, useState, type FormEvent, type ReactNode } from 'react';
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
 *
 * It orders the quantity, unit and variant `ProductBuyActions` shows (issue #3810),
 * and waits for the page's scripts: before them the form would carry the
 * quantity the server rendered, not the one the buyer typed.
 */
export function OneClickBuyButton(props: {
  productId: string;
  variantId?: string | undefined;
  packagingUnitId?: string | undefined;
  /** In units of `packagingUnitId` when set, in pieces otherwise. */
  quantity: number;
  label: string;
  /** Issue #3803 — what pressing does, under the button, for a private customer. */
  note?: string | undefined;
  /** Why the last press ordered nothing, decided on the page; shown instead of the server's reason. */
  refusal: string | null;
  /** Runs before the order is sent; `preventDefault()` stops it. */
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  oneClickAction: (
    prevState: OneClickResult,
    formData: FormData,
  ) => OneClickResult | Promise<OneClickResult>;
}): ReactNode {
  const [state, formAction] = useActionState(props.oneClickAction, ONE_CLICK_IDLE);
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const error = props.refusal ?? (state.status === 'error' ? state.message : null);

  // The texts take the width of the buttons above them instead of widening the column.
  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} onSubmit={props.onSubmit} className="inline-flex gap-2">
        <input type="hidden" name="productId" value={props.productId} />
        {props.variantId ? <input type="hidden" name="variantId" value={props.variantId} /> : null}
        {props.packagingUnitId ? <input type="hidden" name="packagingUnitId" value={props.packagingUnitId} /> : null}
        <input type="hidden" name="quantity" value={props.quantity} />
        <CartSubmitButton
          className="b2b-cta"
          label={props.label}
          disabled={!ready}
          {...(props.note ? { describedBy: NOTE_ID } : {})}
        />
      </form>
      {props.note ? (
        <p id={NOTE_ID} className="m-0 w-0 min-w-full text-[13px] text-muted">
          {props.note}
        </p>
      ) : null}
      {error !== null ? (
        <p role="alert" className="m-0 w-0 min-w-full text-[13px] text-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}
