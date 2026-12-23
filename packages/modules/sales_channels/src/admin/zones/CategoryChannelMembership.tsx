import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle } from 'lucide-react';
import type {
  AdminZoneProps,
  CategoryChannelVisibilityEntry,
  CategoryChannelVisibilityResponse,
  SalesChannelSummary,
} from '@endora-commerce/contracts';
import { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { apiClient, useAdminName, useAuth } from '@endora-commerce/admin-kit/lib';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { EntityChannelMembership } from '../components/EntityChannelMembership.js';

/**
 * The category editor's sales channels (issue #2680), contributed to `category.editor.immediate`:
 * after the editor's Save row, among the sections that write at once, under an `h3` as the main
 * image beside it (part 3b).
 *
 * A channel with no category assignment shows every category; a channel with at least one shows
 * a category only when the category and every one of its parents are assigned there. Nobody would
 * guess the second half, so the panel states the rule, warns under an assigned channel whose
 * parents are not all assigned there, and asks before the first assignment on a channel, which
 * makes every other category disappear from that channel's storefront. Removing a channel's only
 * assigned category asks too, naming the channel: after it that channel shows every category
 * again. The description adds that removing a category from a channel hides its subcategories
 * there unless it was the channel's only assigned category, and a line under it names the channels
 * the category is not assigned on among those with category assignments; a channel with none shows
 * it, so it is not named. An assignment of a deleted category is not counted (owner ruling on
 * PR #2921), so `catalog` reports a channel whose only assigned categories are deleted as having none.
 *
 * The notes and the question come from `catalog`'s
 * `GET /api/v1/admin/catalog/categories/:id/channel-visibility`, read only with `catalog:read`
 * and again after every change. Without the code, or when the read fails, the list renders
 * without notes and without an error for the missing extra — but an add then asks anyway, since
 * whether the channel already has a category assigned is unknown, and asking costs a click where
 * not asking can empty a storefront (review of PR #2905). A remove whose channel's count is
 * unknown asks for the same reason. An add or a remove made while a read is on its way (the first
 * one, or the one after a write) waits for that read before it decides. Both questions open with
 * focus on *Cancel*, as every question before a write that changes what a storefront shows does.
 *
 * A parent named in a note opens in the category editor through the editor's `openCategory`,
 * which asks about unsaved edits itself; the link therefore carries `data-own-unsaved-guard`, so
 * the generic link guard does not ask a second time. Without `openCategory` it is a plain link to
 * the category tree.
 *
 * Writes are immediate, as on the product editor, so the editor's `saveSession` is not joined.
 */
export type CategoryChannelMembershipProps = AdminZoneProps<'category.editor.immediate'>;

/** How many unassigned parents a note names before it counts the rest. */
const NAMED_PARENTS = 3;

/**
 * Where the catalog's category tree focuses one category: the `?focus=` parameter the global
 * search's category results use. A URL rather than an import, as `catalog`'s admin is another
 * module's.
 */
function categoryHref(categoryId: string): string {
  return `/catalog/categories?focus=${encodeURIComponent(categoryId)}`;
}

export function CategoryChannelMembership({ categoryId, openCategory }: CategoryChannelMembershipProps): ReactNode {
  const { hasPermission } = useAuth();
  const t = useTranslation('sales_channels');
  const { language, tPlural } = useTranslationContext();
  const adminName = useAdminName();
  const { confirm, confirmDialog } = useConfirmDialog();
  // Issue #1644 — as the product editor's channels: read-only without `catalog:write` and
  // without `sales_channels:write`, the code the membership routes enforce.
  const canWrite = hasPermission('catalog:write') && hasPermission('sales_channels:write');
  const canReadCatalog = hasPermission('catalog:read');
  const [visibility, setVisibility] = useState<readonly CategoryChannelVisibilityEntry[]>([]);
  const latest = useRef(0);
  /**
   * The newest read, settled with its entries (`[]` when it failed or was not made). `confirmAdd`
   * awaits it, so an add never decides on an answer that is still on its way or already stale.
   */
  const pending = useRef<Promise<readonly CategoryChannelVisibilityEntry[]>>(Promise.resolve([]));

  const loadVisibility = useCallback((): Promise<readonly CategoryChannelVisibilityEntry[]> => {
    const request = ++latest.current;
    const read = (async (): Promise<readonly CategoryChannelVisibilityEntry[]> => {
      if (!canReadCatalog) return [];
      try {
        const response = await apiClient.get<CategoryChannelVisibilityResponse>(
          `/api/v1/admin/catalog/categories/${encodeURIComponent(categoryId)}/channel-visibility`,
        );
        return response.data.channels;
      } catch {
        // The notes are an extra over the list: without them it renders as it does for a product.
        return [];
      }
    })().then((entries) => {
      if (request === latest.current) setVisibility(entries);
      return entries;
    });
    pending.current = read;
    return read;
  }, [categoryId, canReadCatalog]);

  useEffect(() => {
    void loadVisibility();
  }, [loadVisibility]);

  const byChannel = useMemo(
    () => new Map(visibility.map((entry) => [entry.channelId, entry])),
    [visibility],
  );

  /** A plain primary click opens the parent in the editor; a modified one keeps the link's own behaviour. */
  const openInEditor = useCallback(
    (event: MouseEvent<HTMLAnchorElement>, parentId: string): void => {
      if (!openCategory) return;
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      openCategory(parentId);
    },
    [openCategory],
  );

  const rowNote = useCallback(
    (channel: SalesChannelSummary): ReactNode => {
      const entry = byChannel.get(channel.id);
      if (!entry || !entry.assigned || entry.unassignedAncestors.length === 0) return null;
      const named = entry.unassignedAncestors.slice(0, NAMED_PARENTS);
      const more = entry.unassignedAncestors.length - named.length;
      return (
        <p className="flex items-start gap-1.5 text-xs text-[var(--warn-soft-fg)]">
          <AlertTriangle aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {t('categoryChannels.hiddenByParents', { channel: channel.code })}{' '}
            {named.map((parent, index) => (
              <span key={parent.id}>
                {index > 0 ? ', ' : null}
                <Link
                  to={categoryHref(parent.id)}
                  className="underline underline-offset-2"
                  data-own-unsaved-guard={openCategory ? '' : undefined}
                  onClick={openCategory ? (event) => openInEditor(event, parent.id) : undefined}
                >
                  {adminName(parent.name, parent.id)}
                </Link>
              </span>
            ))}
            {more > 0 ? ` ${tPlural('sales_channels', 'categoryChannels.moreParents', more)}` : null}
          </span>
        </p>
      );
    },
    [byChannel, adminName, t, tPlural, openCategory, openInEditor],
  );

  /** The newest read's entry for a channel, awaited until no newer read started while it ran. */
  const settledEntry = useCallback(
    async (channel: SalesChannelSummary): Promise<CategoryChannelVisibilityEntry | undefined> => {
      let read = pending.current;
      let entries = await read;
      while (read !== pending.current) {
        read = pending.current;
        entries = await read;
      }
      return entries.find((candidate) => candidate.channelId === channel.id);
    },
    [],
  );

  const confirmAdd = useCallback(
    async (channel: SalesChannelSummary): Promise<boolean> => {
      const entry = await settledEntry(channel);
      // Unknown (no read, or it failed) asks, as a channel with no category assigned does.
      if (entry?.channelHasCategoryAssignments) return true;
      return confirm({
        title: t('categoryChannels.firstAssignment.title', { channel: channel.code }),
        message: t('categoryChannels.firstAssignment.body', { channel: channel.code }),
        confirmLabel: t('categoryChannels.firstAssignment.confirm'),
        destructive: true,
      });
    },
    [confirm, settledEntry, t],
  );

  const confirmRemove = useCallback(
    async (channel: SalesChannelSummary): Promise<boolean> => {
      const entry = await settledEntry(channel);
      // Unknown asks, as removing the channel's only assigned category does.
      if (entry && !(entry.assigned && entry.assignedCategoryCount === 1)) return true;
      return confirm({
        title: t('categoryChannels.lastAssignment.title', { channel: channel.code }),
        message: t('categoryChannels.lastAssignment.body', { channel: channel.code }),
        confirmLabel: t('categoryChannels.lastAssignment.confirm'),
        destructive: true,
      });
    },
    [confirm, settledEntry, t],
  );

  /** Not assigned where the channel has category assignments: the channels that do not show it. */
  const notAssignedOn = useMemo(() => {
    const codes = visibility
      .filter((entry) => !entry.assigned && entry.channelHasCategoryAssignments)
      .map((entry) => entry.code);
    return codes.length === 0 ? null : new Intl.ListFormat(language, { type: 'conjunction' }).format(codes);
  }, [visibility, language]);

  return (
    <>
      <EntityChannelMembership
        entityType="category"
        entityId={categoryId}
        readOnly={!canWrite}
        headingLevel="h3"
        description={
          <>
            <p>{t('categoryChannels.description')}</p>
            {notAssignedOn ? (
              <p className="mt-1">{t('categoryChannels.notAssignedOn', { channels: notAssignedOn })}</p>
            ) : null}
          </>
        }
        emptyText={t('categoryChannels.empty')}
        rowNote={rowNote}
        confirmAdd={confirmAdd}
        confirmRemove={confirmRemove}
        onChanged={() => void loadVisibility()}
      />
      {confirmDialog}
    </>
  );
}

/**
 * The zone renderer loads a contribution through a dynamic-import factory and
 * reads its default export (feature 091, FR-013).
 */
export default CategoryChannelMembership;
