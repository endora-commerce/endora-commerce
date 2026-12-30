import { useId, type ReactNode } from 'react';
import type { OrderStockOnCancel } from '@endora-commerce/contracts';
import { Alert, AlertDescription, AlertTitle } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/** The order line as the note names it. */
export interface CancelSentStockLine {
  readonly id: string;
  readonly productSnapshot: { readonly sku: string; readonly name: string };
  readonly variantSnapshot: { readonly sku: string; readonly label: string } | null;
}

/**
 * Issue #3841 — inside the confirm step of cancelling a sent order: nothing comes back to the
 * stock, because the pieces have left the warehouse, and these are the products and quantities to
 * add by hand when the parcel returns. The lines are the server's (`stockOnCancel`), named from
 * the order's own lines. When the server has nothing to list (`unlisted`), one general sentence
 * says the pieces do not come back by themselves.
 */
export function CancelSentStockNote({
  stockOnCancel,
  items,
}: {
  stockOnCancel: OrderStockOnCancel;
  items: readonly CancelSentStockLine[];
}): ReactNode {
  const t = useTranslation('orders');
  const titleId = useId();
  const byId = new Map(items.map((item) => [item.id, item]));
  return (
    <Alert variant="warning" role="region" aria-labelledby={titleId}>
      <AlertTitle id={titleId}>{t('cancelSentStock.title')}</AlertTitle>
      <AlertDescription>
        {stockOnCancel.unlisted || stockOnCancel.lines.length === 0 ? (
          <p>{t('cancelSentStock.unlisted')}</p>
        ) : (
          <>
            <p>{t('cancelSentStock.description')}</p>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              {stockOnCancel.lines.map((line) => {
                const item = byId.get(line.orderItemId);
                const name = item
                  ? item.variantSnapshot
                    ? `${item.productSnapshot.name} (${item.variantSnapshot.label})`
                    : item.productSnapshot.name
                  : line.orderItemId;
                const sku = item ? (item.variantSnapshot?.sku ?? item.productSnapshot.sku) : null;
                return (
                  <li key={line.orderItemId}>
                    {t('cancelSentStock.line', { name, sku: sku ?? '—', units: line.units })}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
