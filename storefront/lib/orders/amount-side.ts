import { getProductDisplayMode, PRICING_UNAVAILABLE } from '../api/pricing';
import type { RequestContext } from '../api/client';
import { amountSide } from './total-rows';

/**
 * The side a placed order's totals are shown on (issue #904): gross where the
 * shop shows this buyer gross prices only. A product since removed, or a shop
 * without its price module, answers nothing, and the net side is shown.
 */
export async function readAmountSide(
  items: ReadonlyArray<{ productId: string }>,
  ctx: RequestContext,
): Promise<'net' | 'gross'> {
  const first = items[0];
  if (!first) return 'net';
  const mode = await getProductDisplayMode(first.productId, ctx);
  return amountSide(mode === null || mode === PRICING_UNAVAILABLE ? null : mode.displayMode);
}
