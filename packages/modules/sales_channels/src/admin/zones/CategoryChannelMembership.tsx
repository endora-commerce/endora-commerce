import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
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
 * The category editor's sales channels (issue #2680), contributed to `category.editor.after`.
 *
 * A channel with no category assignment shows every category; a channel with at least one shows
 * a category only when the category and every one of its parents are assigned there. Nobody would
 * guess the second half, so the panel states the rule, warns under an assigned channel whose
 * parents are not all assigned there, and asks before the first assignment on a channel, which
 * makes every other category disappear from that channel's storefront.
 *
 * The notes and the question come from `catalog`'s
 * `GET /api/v1/admin/catalog/categories/:id/channel-visibility`, read only with `catalog:read`
 * and again after every change. Without the code, or when the read fails, the list renders as the
 * product editor's does: no notes and no question, and no error for the missing extra.
 *
 * Writes are immediate, as on the product editor, so the editor's `saveSession` is not joined.
 */
export type CategoryChannelMembershipProps = AdminZoneProps<'category.editor.after'>;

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

export function CategoryChannelMembership({ categoryId }: CategoryChannelMembershipProps): ReactNode {
  const { hasPermission } = useAuth();
  const t = useTranslation('sales_channels');
  const { tPlural } = useTranslationContext();
  const adminName = useAdminName();
  const { confirm, confirmDialog } = useConfirmDialog();
  // Issue #1644 — as the product editor's channels: read-only without `catalog:write` and
  // without `sales_channels:write`, the code the membership routes enforce.
  const canWrite = hasPermission('catalog:write') && hasPermission('sales_channels:write');
  const canReadCatalog = hasPermission('catalog:read');
  const [visibility, setVisibility] = useState<readonly CategoryChannelVisibilityEntry[]>([]);
  const latest = useRef(0);

  const loadVisibility = useCallback(async (): Promise<void> => {
    const request = ++latest.current;
    if (!canReadCatalog) {
      setVisibility([]);
      return;
    }
    try {
      const response = await apiClient.get<CategoryChannelVisibilityResponse>(
        `/api/v1/admin/catalog/categories/${encodeURIComponent(categoryId)}/channel-visibility`,
      );
      if (request === latest.current) setVisibility(response.data.channels);
    } catch {
      // The notes are an extra over the list: without them it renders as it does for a product.
      if (request === latest.current) setVisibility([]);
    }
  }, [categoryId, canReadCatalog]);

  useEffect(() => {
    void loadVisibility();
  }, [loadVisibility]);

  const byChannel = useMemo(
    () => new Map(visibility.map((entry) => [entry.channelId, entry])),
    [visibility],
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
                <Link to={categoryHref(parent.id)} className="underline underline-offset-2">
                  {adminName(parent.name, parent.id)}
                </Link>
              </span>
            ))}
            {more > 0 ? ` ${tPlural('sales_channels', 'categoryChannels.moreParents', more)}` : null}
          </span>
        </p>
      );
    },
    [byChannel, adminName, t, tPlural],
  );

  const confirmAdd = useCallback(
    async (channel: SalesChannelSummary): Promise<boolean> => {
      const entry = byChannel.get(channel.id);
      if (!entry || entry.channelHasCategoryAssignments) return true;
      return confirm({
        title: t('categoryChannels.firstAssignment.title', { channel: channel.code }),
        message: t('categoryChannels.firstAssignment.body', { channel: channel.code }),
        confirmLabel: t('categoryChannels.firstAssignment.confirm'),
      });
    },
    [byChannel, confirm, t],
  );

  return (
    <>
      <EntityChannelMembership
        entityType="category"
        entityId={categoryId}
        readOnly={!canWrite}
        description={t('categoryChannels.description')}
        rowNote={rowNote}
        confirmAdd={confirmAdd}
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
