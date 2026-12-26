import { apiGetAuthed } from './mutations';
import { StorefrontApiError } from './client';

/**
 * Credit limit binding (T219). The endpoint returns 404
 * CREDIT_LIMIT_NOT_GRANTED when the buyer's organization has not been
 * granted a limit; the storefront treats that as "feature off" rather
 * than an error and renders the credit-limit widgets conditionally.
 */

export interface CreditLimitReservationView {
  orderId: string;
  /**
   * The order's customer-facing number, the one `/orders` lists (issue #661);
   * `null` or absent when the API could not or did not answer it.
   */
  orderBusinessId?: string | null;
  /**
   * Issue #3383 — the buyer Organization's name when a related buyer placed the order on this
   * limit; `null` or absent for an order this Organization placed.
   */
  placedByOrganizationName?: string | null;
  amount: number;
  createdAt: string;
}

export interface CreditLimitView {
  organizationId: string;
  grantedAmount: number;
  availableAmount: number;
  currency: string;
  /**
   * Every active reservation of the shared limit, whoever placed the order
   * (issue #748) — the count the widget states.
   */
  activeReservationCount: number;
  /**
   * The reservations the buyer may read: only their own orders' unless their
   * organization role holds `orders.view_organization`.
   */
  activeReservations: CreditLimitReservationView[];
  grantedAt: string;
}

export async function getMyCreditLimit(sessionCookie: string): Promise<CreditLimitView | null> {
  try {
    return await apiGetAuthed<CreditLimitView>({
      path: '/api/v1/me/credit-limit',
      sessionCookie,
    });
  } catch (err) {
    if (
      err instanceof StorefrontApiError &&
      err.status === 404 &&
      err.code === 'CREDIT_LIMIT_NOT_GRANTED'
    ) {
      return null;
    }
    throw err;
  }
}
