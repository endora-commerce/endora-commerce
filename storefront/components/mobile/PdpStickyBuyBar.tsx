'use client';

import { useActionState, useState, type ReactNode } from 'react';
import { ADD_TO_CART_IDLE, type AddToCartResult } from '../../lib/cartAddState';
import { CartAddedPopup } from '../CartAddedPopup';
import { CartSubmitButton } from '../CartSubmitButton';
import { LINE_QUANTITY_MAX } from '@endora-commerce/contracts';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * Feature 044 / US3 — sticky bottom add-to-cart bar for the PDP (Industria
 * Mobile design §04). Fixed above the bottom tab bar on phones (`.m-actionbar`
 * is `md:hidden` and reserves the home-indicator inset), so the buyer can set a
 * quantity and add to cart at any scroll position.
 *
 * It posts the page's own `addToCartAction` server action (the same one the
 * inline {@link ProductBuyActions} uses), so cart semantics are reused — no new
 * endpoint. A secondary datasheet button links to the first attachment.
 */
export function PdpStickyBuyBar(props: {
  productId: string;
  variantId?: string;
  addToCartAction: (
    prevState: AddToCartResult,
    formData: FormData,
  ) => AddToCartResult | Promise<AddToCartResult>;
  addToCartLabel: string;
  datasheetHref?: string;
  datasheetLabel?: string;
  /** The page's language, from the server parent. */
  locale: string;
}): ReactNode {
  const t = useTranslator(props.locale);
  const [qty, setQty] = useState(1);
  const clamp = (n: number): number => (Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), LINE_QUANTITY_MAX) : 1);
  // `CartSubmitButton` renders its own pending spinner via `useFormStatus`, so
  // the action's `isPending` flag isn't needed here.
  const [cartState, cartFormAction] = useActionState(props.addToCartAction, ADD_TO_CART_IDLE);

  return (
    <form action={cartFormAction} className="m-actionbar">
      <input type="hidden" name="productId" value={props.productId} />
      {props.variantId ? <input type="hidden" name="variantId" value={props.variantId} /> : null}
      <div className="qty__stepper shrink-0">
        <button
          type="button"
          aria-label="−"
          onClick={() => setQty((q) => clamp(q - 1))}
        >
          −
        </button>
        <input
          type="number"
          name="quantity"
          min={1}
          max={LINE_QUANTITY_MAX}
          value={qty}
          inputMode="numeric"
          aria-label={t('common.quantity')}
          onChange={(e) => setQty(clamp(Number(e.target.value)))}
        />
        <button type="button" aria-label="+" onClick={() => setQty((q) => clamp(q + 1))}>
          +
        </button>
      </div>
      <CartSubmitButton
        className="btn btn--dark justify-center"
        style={{ flex: 1, height: 44 }}
        label={props.addToCartLabel}
        icon={<CartIcon />}
      />
      <CartAddedPopup state={cartState} locale={props.locale} />
      {props.datasheetHref ? (
        <a
          href={props.datasheetHref}
          target="_blank"
          rel="noreferrer"
          className="btn btn--outline"
          style={{ height: 44, flex: '0 0 44px', padding: 0, justifyContent: 'center' }}
          aria-label={props.datasheetLabel ?? t('commerce.pdp.datasheet')}
        >
          <DocIcon />
        </a>
      ) : null}
    </form>
  );
}

function CartIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="9" cy="21" r="1" />
      <circle cx="20" cy="21" r="1" />
      <path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6" />
    </svg>
  );
}

function DocIcon(): ReactNode {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={17}
      height={17}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  );
}
