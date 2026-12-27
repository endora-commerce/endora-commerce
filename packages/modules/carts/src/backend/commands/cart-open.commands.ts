import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandContext } from '@endora-commerce/platform/commands';
import { assertMergeWritable } from '@endora-commerce/platform/tenancy';
import { Cart } from '../entities/cart.entity.js';
import { stageCartHistory } from '../services/cart-audit-service.js';
import type { CARRIED_FROM_ORGANIZATION } from '../services/cart-organization-change.js';
import type { LINES_RESTORED_FROM_REJECTION } from '../services/cart-previous-rejection.js';
import { StaleCartLinePlan, stagePlannedLine, type CartLineAddPlan } from './cart-line.commands.js';

/** A line of the basket being opened, planned with its price, and what its history row says. */
export interface CartOpeningLine {
  readonly plan: Extract<CartLineAddPlan, { kind: 'create' }>;
  readonly metadata: Record<string, unknown>;
}

/** The history row that says where the lines of the new basket came from. */
export interface CartOpeningRecord {
  readonly action: typeof CARRIED_FROM_ORGANIZATION | typeof LINES_RESTORED_FROM_REJECTION;
  readonly metadata: Record<string, unknown>;
}

/**
 * `cart.lines_carried_over` / `cart.lines_restored_from_rejection` — a buyer's
 * basket opened with the lines of an earlier one: the basket of an Organization
 * they have left, which this closes (issue #3375), or a rejected one (#755).
 *
 * Basket, lines and history rows are one transaction (issue #3378): no other
 * read sees the basket before its lines are in it. Of several requests opening
 * one at once, the others wait — for the lock on the basket being closed, or in
 * the insert, on the unique index — and then find it taken: they throw
 * {@link StaleCartLinePlan} with nothing written, and the caller reads again.
 */
export function makeCartOpenedCommand(input: {
  readonly cartId: string;
  readonly owner: {
    readonly customerAccountId: string;
    readonly organizationId: string | null;
    readonly salesChannelId: string;
  };
  /** The basket to close, as the caller read it. */
  readonly closes: { readonly cartId: string; readonly organizationId: string | null } | null;
  readonly lines: readonly CartOpeningLine[];
  readonly record: CartOpeningRecord;
}): Command<void> {
  const { cartId, owner, closes, lines, record } = input;
  return {
    action: `cart.${record.action}`,
    objectType: 'cart',
    objectId: cartId,
    async run(ctx) {
      const { em } = ctx;
      // The Organization is written in SQL: a merge's freeze is asked first (FR-047).
      assertMergeWritable('organization', owner.organizationId);
      if (closes) await closeChild(ctx, closes, owner.customerAccountId);
      await openBasket(em, cartId, owner);

      const base = Date.now();
      for (const [index, line] of lines.entries()) {
        stagePlannedLine(em, cartId, line.plan);
        const row = stageCartHistory(em, {
          cartId,
          actorType: 'customer',
          actorId: owner.customerAccountId,
          action: 'line_added',
          metadata: line.metadata,
        });
        row.occurredAt = new Date(base + index);
      }
      const row = stageCartHistory(em, {
        cartId,
        actorType: 'customer',
        actorId: owner.customerAccountId,
        action: record.action,
        metadata: { ...record.metadata },
      });
      // Read back in `occurred_at` order: after the lines it speaks of.
      row.occurredAt = new Date(base + lines.length);
      await em.flush();
      return { result: undefined, before: null, after: null };
    },
  };
}

/** The new basket's row; {@link StaleCartLinePlan} when the buyer already has an active one. */
async function openBasket(
  em: EntityManager,
  cartId: string,
  owner: { customerAccountId: string; organizationId: string | null; salesChannelId: string },
): Promise<void> {
  const now = new Date();
  const written = await em.execute<Array<{ id: string }>>(
    `insert into "carts"
       ("id", "customer_account_id", "organization_id", "sales_channel_id",
        "status", "approval_status", "last_activity_at", "version", "created_at", "updated_at")
     values (?, ?, ?, ?, 'active', 'not_required', ?, 1, ?, ?)
     on conflict do nothing
     returning "id"`,
    [cartId, owner.customerAccountId, owner.organizationId, owner.salesChannelId, now, now, now],
  );
  if (!written[0]) throw new StaleCartLinePlan();
}

async function closeChild(
  ctx: CommandContext,
  closes: { readonly cartId: string; readonly organizationId: string | null },
  customerAccountId: string,
): Promise<void> {
  if (!ctx.run) throw new Error('[carts] a basket is closed as a child Command, and this context runs none');
  await ctx.run(makeCartClosedOnOrganizationChangeCommand({ ...closes, customerAccountId }));
}

/**
 * `cart.closed_organization_changed` — the basket of an Organization its buyer
 * has left (issue #3375). It stays that Organization's, with its lines, as
 * `abandoned`; `abandonment_notified_at` stays null, which tells it from one the
 * sweep marked: nobody is notified about it and no activity brings it back. An
 * approval asked for or given ends with it.
 */
function makeCartClosedOnOrganizationChangeCommand(input: {
  readonly cartId: string;
  readonly organizationId: string | null;
  readonly customerAccountId: string;
}): Command<void> {
  return {
    action: 'cart.closed_organization_changed',
    objectType: 'cart',
    objectId: input.cartId,
    async run({ em }) {
      const cart = await em.findOne(Cart, { id: input.cartId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (!cart || cart.status !== 'active' || (cart.organizationId ?? null) !== input.organizationId) {
        throw new StaleCartLinePlan();
      }
      cart.status = 'abandoned';
      cart.abandonmentNotifiedAt = null;
      if (cart.approvalStatus === 'pending' || cart.approvalStatus === 'approved') {
        cart.approvalStatus = 'not_required';
        cart.submittedForApprovalAt = null;
        cart.approvedContentsFingerprint = null;
      }
      stageCartHistory(em, {
        cartId: cart.id,
        actorType: 'customer',
        actorId: input.customerAccountId,
        action: 'closed_organization_changed',
        fromState: 'active',
        toState: 'abandoned',
      });
      await em.flush();
      return { result: undefined, before: { state: 'active' }, after: { state: 'abandoned' } };
    },
  };
}
