import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { BadgePercent, Plus } from 'lucide-react';
import { ApiError, apiClient, formatMoney, useAuth, formatNumber } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, EmptyState, Select } from '@endora-commerce/admin-kit/ui';
import {
  ListPage,
  ListToolbar,
  ResponsiveTable,
  RowActionMenu,
  RowActionMenuItem,
  RowActionMenuSeparator,
  useConfirmDialog,
  useListPagination,
  type ListPageLoad,
  type ResponsiveColumn,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { formatMoment, promotionStatusSchema, type PromotionListResponse, type PromotionStatus } from '@endora-commerce/contracts';
import { ACTION_TYPES, effectValue } from '../lib/effect-value.js';
import { usePromotionTimeZone } from '../lib/use-promotion-time-zone.js';

type AdminPromotion = PromotionListResponse['data'][number];

/** `GET /api/v1/admin/promotions` serves at most 200 rows a page (issue #1664). */
const MAX_PAGE_SIZE = 200;

const STATUS_BADGE: Record<PromotionStatus, 'success' | 'warning' | 'secondary' | 'outline'> = {
  active: 'success',
  scheduled: 'warning',
  used_up: 'secondary',
  ended: 'secondary',
  off: 'outline',
};

/**
 * The promotions list (feature 045; issue #1664, UX audit SALES-24): the kit
 * `ListPage`, server-paged, with the name as the way into the editor and the
 * row's other actions in its menu.
 */
export const PromotionsPage = (): ReactNode => {
  const { language } = useTranslationContext();
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const { confirm, confirmDialog } = useConfirmDialog();
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('promotions:write');
  const canDelete = hasPermission('promotions:delete');
  const pager = useListPagination({ scope: 'promotions', maxPageSize: MAX_PAGE_SIZE });
  const { resetPage, syncTotal } = pager;
  const [status, setStatus] = useState<PromotionStatus | ''>('');
  const statusRef = useRef<HTMLSelectElement>(null);
  const { timeZone, failed: zoneFailed, retry: retryZone } = usePromotionTimeZone();
  const [rows, setRows] = useState<AdminPromotion[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  /** Why the list could not be read; `undefined` inside is the kit's generic copy. */
  const [loadError, setLoadError] = useState<{ message: string | undefined } | null>(null);

  const { page, pageSize } = pager.query;
  const refresh = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiClient.get<PromotionListResponse>(
        `/api/v1/admin/promotions?page=${page}&pageSize=${pageSize}${status ? `&status=${status}` : ''}`,
      );
      setRows(res.data);
      setTotal(res.meta.total);
      syncTotal(res.meta.total);
    } catch (err) {
      setLoadError({ message: err instanceof ApiError ? err.envelope.error.message : undefined });
    } finally {
      setLoading(false);
    }
  }, [page, pageSize, status, syncTotal]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleDelete = useCallback(
    async (p: AdminPromotion): Promise<void> => {
      const ok = await confirm({
        message: t('promotions.deleteConfirm'),
        confirmLabel: t('common.action.delete'),
        destructive: true,
        action: () => apiClient.delete<void>(`/api/v1/admin/promotions/${p.id}`),
        describeError: (err) => (err instanceof ApiError ? err.envelope.error.message : t('promotions.error.delete')),
      });
      if (ok) await refresh();
    },
    [refresh, t, confirm],
  );

  const kindLabel = (p: AdminPromotion): string => {
    if (!p.action) return p.kind ? tp(`list.kind.${p.kind}`) : '—';
    return ACTION_TYPES.includes(p.action.type)
      ? tp(`action.${p.action.type}`)
      : tp('edit.contributed.option', { type: p.action.type });
  };

  const criterionLabel = (c: AdminPromotion['criteria'][number]): string => {
    switch (c.type) {
      case 'attribute':
        return tp('list.criterion.attribute', {
          attribute: c.attributeKey,
          op: tp(`list.criterion.op.${c.op}`),
          values: c.values.map((v) => String(v)).join(', '),
        });
      case 'category':
        return tp('list.criterion.category', { count: c.categoryIds.length });
      case 'product':
        return tp('list.criterion.product', { count: c.productIds.length });
      case 'customerGroup':
        return tp('list.criterion.customerGroup', { count: c.customerGroupIds.length });
      case 'organization':
        return tp('list.criterion.organization', { count: c.organizationIds.length });
    }
  };
  const criteriaLabel = (p: AdminPromotion): string =>
    p.criteria.length > 0 ? p.criteria.map(criterionLabel).join('; ') : '—';

  const moment = (at: string | null): string =>
    formatMoment(at, language, timeZone ?? '', { dateStyle: 'medium', timeStyle: 'short' }) || '—';

  const columns: ResponsiveColumn<AdminPromotion>[] = [
    {
      id: 'name',
      header: t('promotions.column.name'),
      primary: true,
      render: (p) => (
        <Link to={`/promotions/${p.id}`} className="font-medium underline underline-offset-2">
          {p.name}
        </Link>
      ),
      meta: (p) => kindLabel(p),
    },
    {
      id: 'code',
      header: t('promotions.column.code'),
      render: (p) => (p.code ? <code className="font-mono text-xs">{p.code}</code> : '—'),
    },
    { id: 'kind', header: t('promotions.column.kind'), hideOnMobile: true, render: (p) => kindLabel(p) },
    {
      id: 'value',
      header: t('promotions.column.value'),
      render: (p) => <span className="tabular-nums">{effectValue(p, language, tp)}</span>,
    },
    {
      id: 'minCart',
      header: t('promotions.column.minCart'),
      hideOnMobile: true,
      render: (p) => <span className="tabular-nums">{p.minCartSubtotal == null ? '—' : p.currency ? formatMoney(p.minCartSubtotal, p.currency, language) : formatNumber(p.minCartSubtotal, language)}</span>,
    },
    {
      id: 'valid',
      header: timeZone === null ? t('promotions.column.valid') : `${t('promotions.column.valid')} (${timeZone})`,
      hideOnMobile: true,
      render: (p) => (
        <span className="text-xs text-muted-foreground">
          {p.validFrom === null && p.validUntil === null
            ? '—'
            : timeZone === null
              ? null
              : tp('list.validRange', { from: moment(p.validFrom), until: moment(p.validUntil) })}
        </span>
      ),
    },
    {
      id: 'criteria',
      header: t('promotions.column.criteria'),
      hideOnMobile: true,
      render: (p) => <span className="text-xs">{criteriaLabel(p)}</span>,
    },
    {
      id: 'status',
      header: tp('list.status.label'),
      render: (p) => <Badge variant={STATUS_BADGE[p.status]}>{tp(`list.status.${p.status}`)}</Badge>,
    },
  ];

  const clearStatus = (): void => {
    setStatus('');
    resetPage();
  };

  const load: ListPageLoad = loading
    ? { kind: 'loading' }
    : loadError !== null
      ? loadError.message === undefined
        ? { kind: 'error' }
        : { kind: 'error', message: loadError.message }
      : { kind: 'ready' };

  return (
    <>
      <ListPage
        title={t('promotions.page.title')}
        actions={
          canWrite ? (
            <Button asChild>
              <Link to="/promotions/new">
                <Plus aria-hidden="true" />
                {tp('list.new')}
              </Link>
            </Button>
          ) : null
        }
        toolbar={
          <ListToolbar
            className="flex-1"
            label={tp('list.toolbar')}
            filters={
              <Select
                ref={statusRef}
                aria-label={tp('list.status.label')}
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value as PromotionStatus | '');
                  resetPage();
                }}
                className="w-44"
              >
                <option value="">{tp('list.status.all')}</option>
                {promotionStatusSchema.options.map((value) => (
                  <option key={value} value={value}>
                    {tp(`list.status.${value}`)}
                  </option>
                ))}
              </Select>
            }
            filtersActive={status !== ''}
            onClearFilters={clearStatus}
          />
        }
        load={load}
        onRetry={(): void => void refresh()}
        count={tp('list.count', { count: total })}
        pagination={pager.footer(total)}
      >
        {zoneFailed ? (
          <Alert variant="warning" className="mb-4">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
              {tp('list.zoneFailed')}
              <Button type="button" variant="outline" size="sm" onClick={retryZone}>
                {t('common.action.retry')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <ResponsiveTable
          data={rows}
          keyExtractor={(p) => p.id}
          columns={columns}
          emptyState={
            status === '' ? (
              <EmptyState
                icon={<BadgePercent size={20} />}
                title={tp('list.emptyTitle')}
                description={tp('list.empty')}
              />
            ) : (
              <EmptyState variant="no-results" onClearFilters={clearStatus} focusAfterClear={statusRef} />
            )
          }
          renderActions={(p) => (
            <RowActionMenu label={tp('list.rowMenu.label', { name: p.name })}>
              <RowActionMenuItem asChild>
                <Link to={`/promotions/${p.id}/stats`}>{t('promotionStats.title')}</Link>
              </RowActionMenuItem>
              {canDelete ? (
                <>
                  <RowActionMenuSeparator />
                  <RowActionMenuItem destructive onSelect={(): void => void handleDelete(p)}>
                    {t('promotions.action.delete')}
                  </RowActionMenuItem>
                </>
              ) : null}
            </RowActionMenu>
          )}
        />
      </ListPage>
      {confirmDialog}
    </>
  );
};

/**
 * The default export the route declaration's dynamic-import factory takes
 * (`contracts/admin-contribution.md` R6). The named export is kept because the
 * screen is also the subject of this module's own admin tests.
 */
export default PromotionsPage;
