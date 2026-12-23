import { useEffect, useState, type ReactNode } from 'react';
import { latestStockSyncResponseSchema, type StockSyncSummary } from '@endora-commerce/contracts';
import { apiClient, formatDateTime } from '@endora-commerce/admin-kit/lib';
import { Card, CardContent, CardHeader, CardTitle } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * The last completed stock synchronisation an ERP pushed
 * (`specs/219-erp-stock-sync/` FR-023): when, into which warehouse, what it
 * changed, and the SKUs no product holds.
 *
 * Renders nothing while loading, when the read fails and when no
 * synchronisation ever completed: on an instance with no integration the
 * section would only be noise, and the stock roster beside it is the screen's
 * subject. A failed read is not reported here for the same reason — the
 * roster's own error state covers the request that matters.
 */
export function LastStockSync(): ReactNode {
  const t = useTranslation('inventory');
  const { language } = useTranslationContext();
  const [latest, setLatest] = useState<StockSyncSummary | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<unknown>('/api/v1/admin/inventory/stock-syncs/latest')
      .then((res) => {
        // Parsed, not cast: an answer of another shape (an older backend, a
        // proxy's page) hides the section rather than breaking the screen.
        const parsed = latestStockSyncResponseSchema.safeParse(res);
        if (live) setLatest(parsed.success ? parsed.data.data : null);
      })
      .catch(() => {
        if (live) setLatest(null);
      });
    return (): void => {
      live = false;
    };
  }, []);

  if (!latest) return null;
  const { counts } = latest;
  const figures: Array<[string, number]> = [
    [t('stockSync.latest.received'), counts.received],
    [t('stockSync.latest.changed'), counts.changed],
    [t('stockSync.latest.zeroed'), counts.zeroed],
    [t('stockSync.latest.releasedAllocations'), counts.releasedAllocations],
    [t('stockSync.latest.unknown'), counts.unknown],
  ];

  return (
    <Card className="mb-4" aria-labelledby="inventory-last-stock-sync">
      <CardHeader>
        <CardTitle id="inventory-last-stock-sync">{t('stockSync.latest.title')}</CardTitle>
        <p className="text-sm text-muted-foreground">
          {t('stockSync.latest.summary', {
            completedAt: formatDateTime(latest.completedAt, language),
            warehouse: latest.warehouseCode,
            snapshotAt: formatDateTime(latest.snapshotAt, language),
          })}
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="flex flex-wrap gap-6">
          {figures.map(([label, value]) => (
            <div key={label}>
              <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
              <dd className="text-xl font-semibold tabular-nums">{value.toLocaleString(language)}</dd>
            </div>
          ))}
        </dl>
        {latest.unknownSkus.length > 0 ? (
          <details>
            <summary className="cursor-pointer text-sm">
              {counts.unknown > latest.unknownSkus.length
                ? t('stockSync.latest.unknownSkusFirst', { shown: latest.unknownSkus.length, count: counts.unknown })
                : t('stockSync.latest.unknownSkus', { count: counts.unknown })}
            </summary>
            <ul className="mt-2 flex flex-wrap gap-2">
              {latest.unknownSkus.map((sku) => (
                <li key={sku} className="b2b-badge font-mono text-xs">
                  {sku}
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}
