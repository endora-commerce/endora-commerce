import { useEffect, useState, type ReactNode } from 'react';
import { latestStockSyncResponseSchema, type StockSyncSkuList, type StockSyncSummary } from '@endora-commerce/contracts';
import { apiClient, formatDateTime, formatNumber } from '@endora-commerce/admin-kit/lib';
import { Card, CardContent, CardHeader, CardTitle } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/** In the order an operator acts on them: what may have gone off sale first. */
const VARIANT_LISTS = [
  'stockLeftElsewhere',
  'partialProducts',
  'variantsNotInRun',
  'ignoredProductQuantities',
  'switchedToPerVariant',
] as const;

function SkuDetails({ summary, skus }: { summary: string; skus: readonly string[] }): ReactNode {
  return (
    <details>
      <summary className="cursor-pointer text-sm">{summary}</summary>
      <ul className="mt-2 flex flex-wrap gap-2">
        {skus.map((sku) => (
          <li key={sku} className="b2b-badge font-mono text-xs">
            {sku}
          </li>
        ))}
      </ul>
    </details>
  );
}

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
              <dd className="text-xl font-semibold tabular-nums">{formatNumber(value, language)}</dd>
            </div>
          ))}
        </dl>
        {latest.unknownSkus.length > 0 ? (
          <SkuDetails
            summary={
              counts.unknown > latest.unknownSkus.length
                ? t('stockSync.latest.unknownSkusFirst', { shown: latest.unknownSkus.length, count: counts.unknown })
                : t('stockSync.latest.unknownSkus', { count: counts.unknown })
            }
            skus={latest.unknownSkus}
          />
        ) : null}
        {/* Issue #3558 — what the run did with products it named by the SKUs of their variants. */}
        {VARIANT_LISTS.map((key) => {
          const list: StockSyncSkuList | undefined = latest.variantStock?.[key];
          if (!list || list.count === 0) return null;
          const text = t(`stockSync.latest.variants.${key}`, { count: list.count });
          return (
            <SkuDetails
              key={key}
              summary={list.count > list.skus.length ? `${text} ${t('stockSync.latest.variants.first', { shown: list.skus.length })}` : text}
              skus={list.skus}
            />
          );
        })}
      </CardContent>
    </Card>
  );
}
