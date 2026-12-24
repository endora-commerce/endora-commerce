import { z } from 'zod';
import { uuidSchema } from './common.js';

/**
 * Issue #2680 — how a category stands on every sales channel, for the admin's category editor.
 *
 * A channel with no category assignment shows every category. A channel with at least one shows a
 * category only when the category and every ancestor of it are assigned there. An assignment of a
 * deleted category does not count, here or in that rule. So, per channel:
 *
 * - `assigned` — the category is assigned to the channel;
 * - `channelHasCategoryAssignments` — the channel has any assignment of a live category. Assigning
 *   a category to a channel where this is `false` restricts that channel to it, and every other
 *   category disappears from that channel's storefront;
 * - `assignedCategoryCount` — how many live categories are assigned to the channel. Removing the
 *   category from a channel where it is assigned and this is `1` leaves the channel with no
 *   category assignment, so the channel shows every category again;
 * - `unassignedAncestors` — for an assigned category, the ancestors not assigned to the channel,
 *   root first: while any is listed the category is not shown there. Empty otherwise.
 *
 * Whether a category or an ancestor is active is not part of it: an inactive category is hidden on
 * every channel.
 */
export const categoryChannelVisibilityAncestorSchema = z.object({
  id: uuidSchema,
  /** The category's localized name, as stored. */
  name: z.record(z.string(), z.string()),
});
export type CategoryChannelVisibilityAncestor = z.infer<typeof categoryChannelVisibilityAncestorSchema>;

export const categoryChannelVisibilityEntrySchema = z.object({
  channelId: uuidSchema,
  code: z.string(),
  assigned: z.boolean(),
  channelHasCategoryAssignments: z.boolean(),
  assignedCategoryCount: z.number().int().nonnegative(),
  unassignedAncestors: z.array(categoryChannelVisibilityAncestorSchema),
});
export type CategoryChannelVisibilityEntry = z.infer<typeof categoryChannelVisibilityEntrySchema>;

export const categoryChannelVisibilitySchema = z.object({
  categoryId: uuidSchema,
  channels: z.array(categoryChannelVisibilityEntrySchema),
});
export type CategoryChannelVisibility = z.infer<typeof categoryChannelVisibilitySchema>;

export const categoryChannelVisibilityResponseSchema = z.object({ data: categoryChannelVisibilitySchema });
export type CategoryChannelVisibilityResponse = z.infer<typeof categoryChannelVisibilityResponseSchema>;
