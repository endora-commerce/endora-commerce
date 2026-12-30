'use client';

import { useActionState, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { commerceApiErrorKey } from '../lib/commerce-errors';
import type { MessageKey } from '../lib/i18n/messages';
import { formatMoney } from '../lib/i18n/money';
import { useTranslator } from '../lib/i18n/translation-overrides';
import {
  ONE_CLICK_IDLE,
  type OneClickPurchase,
  type OneClickResult,
  type OneClickTotal,
  type OneClickTotalAnswer,
} from '../lib/oneClickState';
import { CartSubmitButton } from './CartSubmitButton';

const NOTE_ID = 'one-click-note';
const TOTAL_ID = 'one-click-total';
/** After the last change of the quantity, so that typing "150" asks once. */
const TOTAL_DELAY_MS = 400;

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
 *
 * With `totalAction` it shows what the order would cost (issue #3892), asks again when the quantity,
 * unit or variant changes or an order was refused, and sends the total shown with the order, which is
 * refused when it costs more. With `needsTotal` it cannot be pressed while no total is shown.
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
  totalAction?: ((purchase: OneClickPurchase) => Promise<OneClickTotalAnswer>) | undefined;
  needsTotal: boolean;
  locale: string;
}): ReactNode {
  const t = useTranslator(props.locale);
  const [state, formAction] = useActionState(props.oneClickAction, ONE_CLICK_IDLE);
  const { productId, variantId, packagingUnitId, quantity, totalAction } = props;
  const [attempt, setAttempt] = useState(0);
  const [answer, setAnswer] = useState<{ of: unknown; is: OneClickTotalAnswer } | null>(null);
  // Which question an answer belongs to: a total of another quantity, or from before a refused order, is not shown.
  const question = useMemo(
    () => ({ purchase: { productId, variantId, packagingUnitId, quantity }, attempt, state }),
    [productId, variantId, packagingUnitId, quantity, attempt, state],
  );
  const asked = useRef(false);
  useEffect(() => {
    if (!totalAction) return;
    let current = true;
    const timer = setTimeout(() => {
      asked.current = true;
      void totalAction(question.purchase)
        .catch((): OneClickTotalAnswer => ({ total: null, refusal: null }))
        .then((is) => { if (current) setAnswer({ of: question, is }); });
    }, asked.current ? TOTAL_DELAY_MS : 0);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [totalAction, question]);
  const known = answer?.of === question ? answer.is : null;
  const total = known?.total ?? null;
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  const error = props.refusal ?? (state.status === 'error' ? state.message : null);

  const describedBy = [totalAction ? TOTAL_ID : null, props.note ? NOTE_ID : null].filter(Boolean).join(' ');

  // The texts take the width of the buttons above them instead of widening the column.
  return (
    <div className="flex flex-col gap-2">
      <form action={formAction} onSubmit={props.onSubmit} className="inline-flex gap-2">
        <input type="hidden" name="productId" value={props.productId} />
        {props.variantId ? <input type="hidden" name="variantId" value={props.variantId} /> : null}
        {props.packagingUnitId ? <input type="hidden" name="packagingUnitId" value={props.packagingUnitId} /> : null}
        <input type="hidden" name="quantity" value={props.quantity} />
        {total ? (
          <>
            <input type="hidden" name="expectedTotal" value={total.total.toFixed(2)} />
            <input type="hidden" name="expectedTotalCurrency" value={total.currency} />
          </>
        ) : null}
        <CartSubmitButton
          className="b2b-cta"
          label={props.label}
          disabled={!ready || (totalAction !== undefined && props.needsTotal && !total)}
          {...(describedBy ? { describedBy } : {})}
        />
      </form>
      {totalAction ? (
        <div id={TOTAL_ID} role="status" className="w-0 min-w-full text-[13px]">
          {total ? (
            <dl className="m-0 grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
              {rows(total).map(([key, amount, grand]) => (
                <div key={key} className={`contents ${grand ? 'font-semibold' : 'text-muted'}`}>
                  <dt>{t(key)}</dt>
                  <dd className="m-0 text-right">{formatMoney(amount, total.currency, props.locale)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="m-0 text-muted">{known ? t(refusalKey(known)) : t('commerce.pdp.oneClickTotalLoading')}</p>
          )}
        </div>
      ) : null}
      {known && !total ? (
        <button type="button" className="btn btn--outline self-start" onClick={() => setAttempt((n) => n + 1)}>
          {t('commerce.pdp.oneClickTotalRetry')}
        </button>
      ) : null}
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

function refusalKey(answer: OneClickTotalAnswer): MessageKey {
  const code = answer.total === null ? answer.refusal : null;
  return (code !== null ? commerceApiErrorKey(code) : null) ?? 'commerce.pdp.oneClickTotalFailed';
}

/** The rows of the summary, gross, which add up to the last one; a discount or surcharge of nothing is left out. */
function rows(total: OneClickTotal): Array<[MessageKey, number, boolean?]> {
  return [
    ['order.totals.products', total.goods],
    ...(total.discount > 0 ? [['commerce.common.discount', -total.discount] as [MessageKey, number]] : []),
    ['order.totals.delivery', total.delivery],
    ...(total.paymentSurcharge > 0 ? [['order.totals.surcharge', total.paymentSurcharge] as [MessageKey, number]] : []),
    ['commerce.pdp.oneClickTotal', total.total, true],
  ];
}
