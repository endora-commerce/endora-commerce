// `sales_channels`' hookable action — issue #3268, on the mechanism of
// `specs/176-command-hooks-outbox/`.
//
// What a channel offers decides which of a product's URL keys are used there, so `catalog` checks a
// change of its languages in the same transaction. The action string, the object type and the data
// are a public contract: changing one is a changeset on `@endora-commerce/contracts`.

import { hookableAction } from './command-hooks.js';

/** The languages of a channel, as stored. */
export interface SalesChannelLanguages {
  readonly languages: readonly string[];
  readonly defaultLanguage: string;
}

/**
 * `sales_channel.update` — a channel's identity was edited. `after` reflects the **uncommitted**
 * row on the Command's transaction. A channel's creation is not hookable: it has no records yet.
 */
export interface SalesChannelUpdateHookData {
  readonly channelId: string;
  readonly before: SalesChannelLanguages;
  readonly after: SalesChannelLanguages;
}

/** The ref a hook author registers against (`ctx.commandHooks([{ on: SALES_CHANNEL_HOOKABLE_ACTIONS.update, … }])`). */
export const SALES_CHANNEL_HOOKABLE_ACTIONS = {
  update: hookableAction<SalesChannelUpdateHookData>('sales_channel.update', 'sales_channel', ['beforeCommit']),
} as const;
