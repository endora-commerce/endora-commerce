import { ORDER_HOOKABLE_ACTIONS, type OrderPlaceHookData, type OrderPlaceOrigin } from '@endora-commerce/contracts';
import { CommandHookRefusal, type Command, type CommandHookContext } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { z } from 'zod';

import { CHECKOUT_SECTION_FIXTURE_VETO, checkoutSectionFixtureErrorCodes } from './manifest.js';

/**
 * The checkout-section fixture's composition (issue #2681): one `beforeCommit`
 * hook on `order.place`, written against the ref `orders` publishes, so
 * nothing of `orders` is imported. Registering it is what claims the
 * `extensions.checkout_section_fixture` key of a placement.
 *
 * What a real hook on a buyer's input does, it does:
 *
 *  - **No slice, no action.** One-click, reorder, the admin create and the API
 *    key place orders through the same hook and send none; a missing slice is
 *    never a refusal.
 *  - **It parses its slice and trusts nothing in it.** The buyer wrote it. The
 *    schema is strict and bounded; anything else is refused with the module's
 *    own code, and the whole placement — order, stock, credit, cart — rolls
 *    back. It reads no price, permission or id from it.
 *  - **Who placed the order comes from the hook data**, never from the slice;
 *    an origin it does not know reads as `integration`.
 *  - **Its value is never recorded.** Its own audited Command, the fixture's
 *    "row", names the origin and the local names it was handed, and commits
 *    with the order or not at all.
 *
 * A delivery note carrying {@link CHECKOUT_SECTION_FIXTURE_VETO} is refused,
 * standing in for a rule of the shop's that the storefront cannot enforce.
 */

/** What the fixture's checkout section hands `order.place`, under its module id. */
const DeliveryNoteSliceSchema = z.object({ deliveryNote: z.string().trim().min(1).max(200) }).strict();

const KNOWN_ORIGINS: ReadonlySet<OrderPlaceOrigin> = new Set(['storefront', 'on_behalf', 'api_key', 'integration']);

/** The audited action of the fixture's own write. */
export const CHECKOUT_SECTION_FIXTURE_OBSERVE = 'checkout_section_fixture.observe';

/** The fixture's own audited write: one entry, codes and names only (`audit-state.md` list 1). */
function observeCommand(orderId: string, origin: OrderPlaceOrigin, localNames: readonly string[]): Command<null> {
  return {
    action: CHECKOUT_SECTION_FIXTURE_OBSERVE,
    objectType: 'order',
    objectId: orderId,
    async run() {
      return { result: null, before: null, after: { origin, localNames: [...localNames] } };
    },
  };
}

function refused(): CommandHookRefusal {
  return new CommandHookRefusal(
    422,
    checkoutSectionFixtureErrorCodes.CHECKOUT_SECTION_FIXTURE_REFUSED,
    'The checkout section fixture refused this order.',
  );
}

export async function takeDeliveryNote(ctx: CommandHookContext<OrderPlaceHookData>): Promise<void> {
  if (ctx.extension === undefined) return;
  const parsed = DeliveryNoteSliceSchema.safeParse(ctx.extension);
  if (!parsed.success || parsed.data.deliveryNote.includes(CHECKOUT_SECTION_FIXTURE_VETO)) throw refused();
  const origin = KNOWN_ORIGINS.has(ctx.data.origin) ? ctx.data.origin : 'integration';
  await ctx.run(observeCommand(ctx.data.orderId, origin, Object.keys(parsed.data).sort()));
}

export function registerModule(ctx: ModuleContext): void {
  ctx.commandHooks([
    {
      id: 'take-delivery-note',
      on: ORDER_HOOKABLE_ACTIONS.place,
      phase: 'beforeCommit',
      handler: takeDeliveryNote,
    },
  ]);
}
