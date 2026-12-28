import type { FilterQuery } from '@mikro-orm/core';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { Invoice } from '../entities/invoice.entity.js';

/**
 * Issue #3448 — until 0.118.0 checkout stored a proforma with every order: `pending`, numbered with
 * the date and the order id, without a seller or lines. It is not a document. Issuing the order's
 * proforma takes it over, and the invoice list leaves it out.
 */
export function isProformaPlaceholder(invoice: Pick<Invoice, 'kind' | 'status' | 'sellerSnapshot'>): boolean {
  return invoice.kind === 'proforma' && invoice.status === 'pending' && !invoice.sellerSnapshot;
}

/** The same rule, for a query that leaves those rows out. */
export const NOT_PROFORMA_PLACEHOLDER: FilterQuery<Invoice> = {
  $or: [{ kind: { $ne: 'proforma' } }, { status: { $ne: 'pending' } }, { sellerSnapshot: { $ne: null } }],
};

/** An order has one proforma, and it is issued already. */
export function proformaAlreadyIssued(number: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.PROFORMA_ALREADY_ISSUED,
    `Proforma ${number} is already issued for this order. Nothing was issued.`,
    { number },
  );
}
