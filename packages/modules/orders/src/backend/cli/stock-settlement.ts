/**
 * `orders stock-settlement` — prepare and print the preview of settling the stock of orders sent
 * without their pieces being taken off (issue #3898): sent before 0.118.0, or placed straight into
 * a sent status. Their pieces are still counted on hand and reserved.
 *
 * Usage:
 *   pnpm run cli orders stock-settlement
 *   pnpm run cli orders stock-settlement --abandon
 *   pnpm run cli orders stock-settlement --abandon --settlement=<settlement id>
 *
 * Without flags it prepares a preview and prints it: per outcome how many allocations and pieces,
 * per product what on hand, reserved and *can be ordered* would become, and each allocation it lists
 * for the operator to decide on, with its order. It writes no stock. The preview is stored, and one
 * is open at a time: `--abandon` closes it, so that another can be prepared. It is built in batches;
 * one that broke off is carried on by running the command again, and `--abandon` closes it too. Applying a preview comes
 * with a later release.
 *
 * It refuses while `orders.stock.consume_on_sent` is off and while `inventory` is switched off, and
 * exits 1; an unknown argument exits 2.
 *
 * No scope is opened here: the host's dispatcher runs every module command inside a system scope
 * over its own composition, which is what this needs — it reads every organization's orders, and the
 * Command Bus, through which the preview is recorded, refuses to run without a tenant context.
 */
import type { ModuleCliCommandContext } from '@endora-commerce/contracts';
import { isUuidShape } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type {
  OrderStockSettlementPreviewService,
  StockSettlementPreview,
  StockSettlementRefusal,
} from '../services/order-stock-settlement-preview-service.js';

const TAG = '[orders stock-settlement]';

/** The one registration this command reads — this module's own. */
interface StockSettlementCradle {
  readonly orderStockSettlementPreviewService: OrderStockSettlementPreviewService;
}

export type SettlementArguments = { readonly action: 'preview' } | { readonly action: 'abandon'; readonly settlementId: string | null };

/** No flags, or `--abandon` with an optional `--settlement=<id>`; anything else is refused. */
export function parseSettlementArguments(argv: readonly string[]): SettlementArguments | { error: string } {
  let abandon = false;
  let settlementId: string | null = null;
  for (const arg of argv) {
    if (arg === '--') continue;
    if (arg === '--abandon') {
      abandon = true;
      continue;
    }
    const match = /^--settlement=(.+)$/.exec(arg);
    if (!match) return { error: `Unknown argument: ${arg}` };
    if (!isUuidShape(match[1]!)) return { error: `--settlement takes a settlement id (a UUID), got: ${match[1]}` };
    settlementId = match[1]!.toLowerCase();
  }
  if (!abandon && settlementId !== null) return { error: '--settlement is given with --abandon only.' };
  return abandon ? { action: 'abandon', settlementId } : { action: 'preview' };
}

const LABELS: ReadonlyArray<[keyof StockSettlementPreview['totals'], string]> = [
  ['consume', 'consume'],
  ['free', 'free reservation only'],
  ['left_to_run', 'left to ERP run'],
  ['listed', 'listed'],
];

export function describeSettlementPreview(preview: StockSettlementPreview): string[] {
  const allocations = LABELS.reduce((sum, [outcome]) => sum + preview.totals[outcome].allocations, 0);
  const lines = [
    `${TAG} settlement ${preview.settlementId} previewed as of ${preview.asOf.toISOString()}: orders=${preview.orders} allocations=${allocations}`,
  ];
  for (const [outcome, label] of LABELS) {
    const { allocations: count, units } = preview.totals[outcome];
    lines.push(`${TAG} ${label}: ${count} allocation(s), ${units} piece(s)`);
  }
  for (const product of preview.products) {
    const rise = product.orderableAfter - product.orderableBefore;
    lines.push(
      `${TAG} product ${product.productId}: on hand ${product.onHandBefore} -> ${product.onHandAfter}, ` +
        `reserved ${product.reservedBefore} -> ${product.reservedAfter}, ` +
        `can be ordered ${product.orderableBefore} -> ${product.orderableAfter} (${rise >= 0 ? '+' : ''}${rise})`,
    );
  }
  for (const item of preview.listed) {
    lines.push(
      `${TAG} listed order ${item.orderBusinessId} (${item.orderId}): product ${item.productId}` +
        `${item.variantId ? ` variant ${item.variantId}` : ''} in warehouse ${item.warehouseId}, ${item.units} piece(s), ${item.reason}`,
    );
  }
  lines.push(`${TAG} preview only: no stock was written. The preview is kept until it is applied or abandoned (--abandon).`);
  return lines;
}

export function describeSettlementRefusal(refusal: StockSettlementRefusal): string {
  switch (refusal.refused) {
    case 'consume_on_sent_off':
      return `${TAG} orders.stock.consume_on_sent is off: sent orders keep their stock, so there is nothing to settle. Nothing was written.`;
    case 'inventory_off':
      return `${TAG} inventory is switched off: its stock cannot be settled. Switch it on and run this again. Nothing was written.`;
    case 'settlement_open':
      return `${TAG} settlement ${refusal.settlementId} is open (${refusal.status}): abandon it with --abandon before preparing another.`;
    case 'not_open':
      return refusal.settlementId === null
        ? `${TAG} no open settlement to abandon.`
        : `${TAG} settlement ${refusal.settlementId} is not open: there is no open settlement of that id to abandon.`;
    case 'abandoned':
      return `${TAG} settlement ${refusal.settlementId} was abandoned while it was being prepared: nothing was written to the stock.`;
  }
}

export async function stockSettlement({ ctx, argv, out, err }: ModuleCliCommandContext<ModuleContext>): Promise<number> {
  const args = parseSettlementArguments(argv);
  if ('error' in args) {
    err(`${TAG} ${args.error}`);
    return 2;
  }
  // A cradle read rather than `lazyPort`: the name is this module's own plain registration. Presence
  // for this module was decided by the host before this body ran; `inventory`'s is the service's.
  const service = ctx.cradle<StockSettlementCradle>().orderStockSettlementPreviewService;
  if (args.action === 'abandon') {
    const abandoned = await service.abandon(args.settlementId);
    if ('refused' in abandoned) {
      out(describeSettlementRefusal(abandoned));
      return 1;
    }
    out(`${TAG} settlement ${abandoned.settlementId} abandoned: nothing was written to the stock.`);
    return 0;
  }
  const preview = await service.preview();
  if ('refused' in preview) {
    out(describeSettlementRefusal(preview));
    return 1;
  }
  for (const line of describeSettlementPreview(preview)) out(line);
  return 0;
}
