'use client';

import { createContext, useContext, useLayoutEffect, useRef, type RefObject, type ReactNode } from 'react';
import { ensureShippingAdapterDataOnFormData } from '../../lib/checkout/shipping-adapter-data';
import { useCheckoutCoupon } from './CouponField';

type SubmitGuard = (data: FormData) => boolean;
const SubmitGuardContext = createContext<RefObject<SubmitGuard | null> | null>(null);

/** Keep the form's guard in sync with the review committed to the screen. */
export function useCheckoutSubmitGuard(guard: SubmitGuard): void {
  const registered = useContext(SubmitGuardContext);
  useLayoutEffect(() => {
    if (!registered) return;
    registered.current = guard;
    return () => { registered.current = null; };
  }, [registered, guard]);
}

/**
 * Checkout `<form>` wrapper (feature 068).
 *
 * The client form checks the preview before submission and re-applies
 * the delivery adapter's hidden fields onto `FormData` before the Server Action
 * runs, because a carrier picker may render them outside this element (a map
 * panel in a portal). See `lib/checkout/shipping-adapter-data.ts` for the
 * field-name convention.
 *
 * It used to gate submission on an InPost-specific rule — a Polish mobile number
 * on the delivery address — which left a vendor's business rule, and an import of
 * that vendor's contract module, inside a component every checkout renders.
 * **A vendor's business rule does not belong in the shared checkout**: this
 * component has no way to know which carriers an instance installed, so the rule
 * either refuses an order no carrier objects to or is dead code, depending on the
 * instance. It is enforced where it belongs, in the carrier adapter's own
 * `validate`, which is what actually refuses the order; the client-side copy went
 * with that carrier's own storefront fragment (feature 134, ruling O-1(b)).
 */
export function CheckoutForm({
  action,
  children,
  className,
}: {
  action: (formData: FormData) => Promise<void>;
  children: ReactNode;
  className?: string;
}): ReactNode {
  const guard = useRef<SubmitGuard | null>(null);
  const { pending } = useCheckoutCoupon();
  const maySubmit = (data: FormData) => !pending && guard.current?.(data) === true;
  return (
    <form
      className={className}
      onSubmit={(event) => {
        // Also covers keyboard submission. Preventing the event keeps the buyer's input intact.
        if (!maySubmit(new FormData(event.currentTarget))) event.preventDefault();
      }}
      action={async (formData) => {
        if (!maySubmit(formData)) return;
        ensureShippingAdapterDataOnFormData(formData);
        await action(formData);
      }}
    >
      <SubmitGuardContext.Provider value={guard}>{children}</SubmitGuardContext.Provider>
    </form>
  );
}
