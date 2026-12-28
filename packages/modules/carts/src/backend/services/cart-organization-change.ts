import type { EntityManager } from '@mikro-orm/postgresql';
import type { CartPreviousOrganization } from '@endora-commerce/contracts';
import { CartAuditEntry } from '../entities/cart-audit-entry.entity.js';
import type { CartDroppedLine } from './cart-conversion-service.js';

/**
 * Issue #3375 — the audit action on a basket opened because its buyer changed
 * Organization. Its metadata is {@link CarriedFromOrganization}, and it is what
 * the cart page's notice reads back.
 */
export const CARRIED_FROM_ORGANIZATION = 'lines_carried_over' as const;

/** The metadata of a {@link CARRIED_FROM_ORGANIZATION} audit row. */
export interface CarriedFromOrganization {
  /** The basket closed, still the previous Organization's. */
  fromCartId: string;
  carriedLineCount: number;
  skippedLines: CartDroppedLine[];
  /** The closed basket was made from a quote, so none of its lines came along. */
  quoteLeftBehind: boolean;
  /** The buyer's role in the new Organization does not hold `carts.create`, so none came along. */
  creationNotAllowed: boolean;
}

/**
 * What the buyer is told about the basket `cartId` started from, or `null`: it
 * was not opened by a change of Organization, nothing was in the old one, or
 * the buyer has changed the basket since — then they have seen it.
 */
export async function previousOrganizationOf(
  em: EntityManager,
  cartId: string | null,
): Promise<CartPreviousOrganization | null> {
  if (!cartId) return null;
  const entry = await em.findOne(CartAuditEntry, { cartId, action: CARRIED_FROM_ORGANIZATION });
  if (!entry) return null;
  const { carriedLineCount = 0, skippedLines = [], quoteLeftBehind = false, creationNotAllowed = false } =
    entry.metadata as Partial<CarriedFromOrganization>;
  if (carriedLineCount === 0 && skippedLines.length === 0 && !quoteLeftBehind && !creationNotAllowed) return null;
  if ((await em.count(CartAuditEntry, { cartId, occurredAt: { $gt: entry.occurredAt } })) > 0) return null;
  return { carriedLineCount, skippedLines, quoteLeftBehind, creationNotAllowed };
}
