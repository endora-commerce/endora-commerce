'use client';

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  type FormEvent,
  type ReactNode,
} from 'react';
import type { CartApprovalLimit } from '@endora-commerce/contracts';
import {
  IDLE_CART_APPROVAL_LIMIT,
  cartApprovalLimitErrorKey,
  type CartApprovalLimitFormState,
} from '../../lib/account/cart-approval-limit';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { CartSubmitButton } from '../CartSubmitButton';

/**
 * The Organization's approval limit above its carts (`specs/225-cart-approval-limit/`),
 * for a member who approves them.
 *
 * As in `OrganizationCustomFieldsForm`, the submit is dispatched from `onSubmit` inside
 * a transition, so a refused save keeps what was typed; `action` stays set, so the form
 * posts without JavaScript. The error region is mounted empty, and a refusal moves the
 * focus to the amount.
 */
export function CartApprovalLimitForm({
  action,
  limit,
  currencies,
  defaultCurrency,
  locale,
}: {
  action: (state: CartApprovalLimitFormState, formData: FormData) => Promise<CartApprovalLimitFormState>;
  limit: CartApprovalLimit | null;
  /** The currencies the store offers; the stored limit's is offered too. */
  currencies: readonly string[];
  defaultCurrency: string | undefined;
  locale: string;
}): ReactNode {
  const t = useTranslator(locale);
  const [state, formAction] = useActionState(action, IDLE_CART_APPROVAL_LIMIT);
  const amountRef = useRef<HTMLInputElement>(null);
  const errorKey = cartApprovalLimitErrorKey(state.error);
  const amountInvalid = state.error === 'AMOUNT_INVALID';

  useEffect(() => {
    if (state.error) amountRef.current?.focus();
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };

  const offered = [...new Set([...(limit ? [limit.currency] : []), ...(defaultCurrency ? [defaultCurrency] : []), ...currencies])];
  const amount = state.typed?.amount ?? (limit ? amountText(limit.amount, locale) : '');
  const currency = state.typed?.currency ?? limit?.currency ?? defaultCurrency ?? offered[0];

  return (
    <div className="b2b-auth b2b-stacked">
      <form action={formAction} onSubmit={onSubmit} className="b2b-auth__form">
        <div id="cart-approval-limit-error" role="alert" className={errorKey ? 'b2b-auth__error m-0' : undefined}>
          {errorKey ? t(errorKey) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,140px)_auto] sm:items-end">
          <div className="b2b-auth__field">
            <label htmlFor="cart-approval-limit-amount">{t('account.orgCarts.limit.amount')}</label>
            <input
              ref={amountRef}
              id="cart-approval-limit-amount"
              name="amount"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              defaultValue={amount}
              aria-invalid={amountInvalid || undefined}
              aria-describedby={
                amountInvalid ? 'cart-approval-limit-error cart-approval-limit-hint' : 'cart-approval-limit-hint'
              }
            />
          </div>
          <div className="b2b-auth__field">
            <label htmlFor="cart-approval-limit-currency">{t('account.orgCarts.limit.currency')}</label>
            <select id="cart-approval-limit-currency" name="currency" defaultValue={currency}>
              {offered.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          <CartSubmitButton className="btn btn--dark min-h-touch justify-center" label={t('account.orgCarts.limit.save')} />
        </div>
        <p id="cart-approval-limit-hint" className="b2b-auth__hint m-0">
          {t('account.orgCarts.limit.hint')}
        </p>
      </form>
    </div>
  );
}

/** The stored amount as the page language writes it, without grouping, so that it can be sent back as shown. */
function amountText(amount: number, locale: string): string {
  return new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(amount);
}
