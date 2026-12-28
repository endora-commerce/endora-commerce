import type { PaymentRefundRouteReadPort, RefundDetailsAsked } from '@endora-commerce/contracts';
import { rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * What the withdrawal form asks about the refund (issue #905), from how `payments` says the order's
 * money can go back. While `payments` is off or cannot tell, it asks for both the account number and
 * the consent: they are optional, so asking once too often holds nobody back, and a failed read must
 * not take the form away from a consumer whose deadline runs.
 */
export function refundDetailsAsked(deps: {
  readonly isPresent: () => boolean;
  readonly routes: PaymentRefundRouteReadPort;
  readonly log: { warn(context: Record<string, unknown>, message: string): void };
}): (orderId: string) => Promise<RefundDetailsAsked> {
  return async (orderId) => {
    if (!deps.isPresent()) return 'account_and_consent';
    try {
      const route = await deps.routes.findByOrderId(orderId);
      if (route === 'same_means') return 'none';
      return route === 'bank_transfer' ? 'account' : 'account_and_consent';
    } catch (error) {
      rethrowIfModuleDisabled(error);
      deps.log.warn(
        { orderId, error: error instanceof Error ? error.message : String(error) },
        'returns: how the payment can be given back is unknown; the withdrawal form asks for an account',
      );
      return 'account_and_consent';
    }
  };
}
