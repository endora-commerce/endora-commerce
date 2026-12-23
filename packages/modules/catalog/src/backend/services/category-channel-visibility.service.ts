import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, isUuidShape, type CategoryChannelVisibility } from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel, type SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { Category } from '../entities/category.entity.js';
import { liveAssignedCategories } from './category-channel-scope.js';

/** The ancestor walk is bounded like `CatalogCategoryReadService.ancestorsOf`: a corrupt parent pointer answers short. */
const MAX_ANCESTOR_DEPTH = 64;

/**
 * Issue #2680 — how a category stands on every sales channel, for the admin's category editor
 * (`categoryChannelVisibilitySchema`): whether it is assigned, whether the channel has any category
 * assignment, how many categories are assigned to the channel, and the ancestors of an assigned
 * category that the channel lacks, root first.
 *
 * It reads the same membership the storefront rule reads (`categoriesShownInChannel`): a channel
 * with at least one live category assignment shows a category only when the category and every
 * ancestor are assigned there. An assignment of a deleted category is not counted
 * (`liveAssignedCategories`, owner ruling on PR #2921). The membership is read through the kernel's
 * port; the channels are read from the table, as the URL-key read does, so a channel created a
 * moment ago is listed. The per-channel counts are one statement for every channel.
 */
export class CategoryChannelVisibilityService {
  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly membership: Pick<
      SalesChannelMembershipPort,
      'listChannelsForEntity' | 'filterEntityIdsInChannel' | 'entityIdsInChannelSubquery'
    >,
  ) {}

  async read(categoryId: string): Promise<CategoryChannelVisibility> {
    const em = this.emFactory();
    const category = isUuidShape(categoryId) ? await em.findOne(Category, { id: categoryId }, { refresh: true }) : null;
    if (!category || category.deletedAt) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Category not found.');

    const ancestors = await this.#ancestorsRootFirst(em, category);
    const ancestorIds = ancestors.map((ancestor) => ancestor.id);
    const channels = await em.find(SalesChannel, {}, { orderBy: { code: 'asc' }, refresh: true });
    const assignedTo = new Set(
      (await this.membership.listChannelsForEntity('category', category.id)).map((channel) => channel.id),
    );

    const counts = await this.#liveAssignedCounts(em, channels.map((channel) => channel.id));

    const entries: CategoryChannelVisibility['channels'] = [];
    for (const [index, channel] of channels.entries()) {
      const assigned = assignedTo.has(channel.id);
      const assignedCategoryCount = counts.get(index) ?? 0;
      const channelHasCategoryAssignments = assigned || assignedCategoryCount > 0;
      let unassignedAncestors: CategoryChannelVisibility['channels'][number]['unassignedAncestors'] = [];
      if (assigned && ancestorIds.length > 0) {
        const present = new Set(await this.membership.filterEntityIdsInChannel(channel.id, 'category', ancestorIds));
        unassignedAncestors = ancestors.filter((ancestor) => !present.has(ancestor.id));
      }
      entries.push({
        channelId: channel.id,
        code: channel.code,
        assigned,
        channelHasCategoryAssignments,
        assignedCategoryCount,
        unassignedAncestors,
      });
    }
    return { categoryId: category.id, channels: entries };
  }

  /**
   * The number of live categories assigned to each channel, keyed by the channel's position in
   * `channelIds`: one statement, a count per channel joined by `union all`.
   */
  async #liveAssignedCounts(em: EntityManager, channelIds: readonly string[]): Promise<Map<number, number>> {
    if (channelIds.length === 0) return new Map();
    const parts: string[] = [];
    const params: string[] = [];
    channelIds.forEach((channelId, index) => {
      const live = liveAssignedCategories(this.membership, channelId);
      parts.push(`select ${index} as "i", count(*)::int as "n" from (${live.sql}) "live_${index}"`);
      params.push(...live.params);
    });
    const rows = await em.execute<Array<{ i: number; n: number }>>(parts.join(' union all '), params);
    return new Map(rows.map((row) => [Number(row.i), Number(row.n)]));
  }

  async #ancestorsRootFirst(
    em: EntityManager,
    category: Category,
  ): Promise<Array<{ id: string; name: Record<string, string> }>> {
    const chain: Array<{ id: string; name: Record<string, string> }> = [];
    const seen = new Set<string>([category.id]);
    let parentId = category.parentCategoryId ?? null;
    while (parentId !== null && chain.length < MAX_ANCESTOR_DEPTH && !seen.has(parentId)) {
      seen.add(parentId);
      const parent: Category | null = await em.findOne(Category, { id: parentId });
      if (!parent) break;
      chain.push({ id: parent.id, name: { ...(parent.name as Record<string, string>) } });
      parentId = parent.parentCategoryId ?? null;
    }
    return chain.reverse();
  }
}
