import type { ReactNode } from 'react';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Badge, type BadgeProps } from '../../ui/badge.js';
import type { ResponsiveColumn } from '../ResponsiveTable.js';
import { NoFixedPriceMarker } from './NoFixedPriceMarker.js';
import { productDisplayName } from './product-line.js';
import { isProductArchived, type ProductSelectability } from './selectability.js';
import type { ProductBrowserItem, ProductBrowserStatus, ProductBrowserType } from './types.js';

export const TYPE_LABEL_KEY: Record<ProductBrowserType, string> = {
  simple: 'productBrowser.type.simple',
  configurable: 'productBrowser.type.configurable',
  grouped: 'productBrowser.type.grouped',
  bundle: 'productBrowser.type.bundle',
  virtual: 'productBrowser.type.virtual',
};
const STATUS_LABEL_KEY: Record<ProductBrowserStatus, string> = {
  active: 'productBrowser.status.active',
  inactive: 'productBrowser.status.inactive',
};
const STATUS_BADGE_VARIANT: Record<ProductBrowserStatus, BadgeProps['variant']> = {
  active: 'success',
  inactive: 'outline',
};

type Translate = (key: string, params?: Record<string, string | number>) => string;
type Column = ResponsiveColumn<ProductBrowserItem>;

/**
 * The SKU, status and type columns. `secondary` (the quote picker) hides them below `md`, where
 * the product cell carries the SKU under the name instead.
 */
export function catalogueColumns(t: Translate, secondary: boolean): { sku: Column; status: Column; type: Column } {
  const hidden = secondary ? { className: 'max-md:hidden' } : {};
  return {
    sku: {
      id: 'sku',
      ...hidden,
      header: t('productBrowser.column.sku'),
      // The quote picker's SKU may break anywhere: a long one without spaces must not widen the table.
      render: (row): ReactNode => (
        <span className={secondary ? 'font-mono text-xs [overflow-wrap:anywhere]' : 'font-mono text-xs'}>{row.sku}</span>
      ),
    },
    status: {
      id: 'status',
      ...hidden,
      header: t('productBrowser.column.status'),
      // Archived is shown beside the status, never instead of it: the two are
      // independent. While archived the status drops to a neutral outline so the
      // Archived pill — the catalogue's own `b2b-badge--warn` look — is the one
      // coloured mark, as on the Products list and the editor.
      render: (row): ReactNode => {
        const archived = isProductArchived(row);
        return (
          <span className="inline-flex flex-wrap gap-1">
            <Badge variant={archived ? 'outline' : STATUS_BADGE_VARIANT[row.status]}>
              {t(STATUS_LABEL_KEY[row.status])}
            </Badge>
            {archived ? (
              <span className="b2b-badge b2b-badge--warn">{t('productBrowser.status.archived')}</span>
            ) : null}
          </span>
        );
      },
    },
    type: {
      id: 'type',
      ...hidden,
      header: t('productBrowser.column.type'),
      render: (row): ReactNode => t(TYPE_LABEL_KEY[row.type]),
    },
  };
}

interface ProductCellProps {
  row: ProductBrowserItem;
  verdict: ProductSelectability;
  /** The quote picker's cell: the name wraps to two lines and the SKU sits under it below `md`. */
  enhanced: boolean;
  showNoFixedPriceMarker: boolean;
  reasonId: string;
  reasonText: string | null;
}

/** The product column's cell: the name, its markers and, for a row that cannot be picked, why. */
export function ProductCell(props: ProductCellProps): ReactNode {
  const { row, verdict, enhanced, showNoFixedPriceMarker, reasonId, reasonText } = props;
  const t = useTranslation('core');
  const name = productDisplayName(row);
  return (
    <div className={enhanced ? 'min-w-0 md:max-w-[22rem]' : 'min-w-0 max-w-[22rem]'}>
      {enhanced ? (
        <>
          {/* Two lines at most, so a narrow screen keeps the quantity in view. A word without
              spaces may break anywhere, so it does not widen the table at 360 px. */}
          <div className="line-clamp-2 break-words font-medium [overflow-wrap:anywhere]" title={name}>
            {name}
          </div>
          <div className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] md:hidden">{row.sku}</div>
        </>
      ) : (
        <div className="truncate font-medium" title={name}>
          {name}
        </div>
      )}
      {showNoFixedPriceMarker && row.noFixedPrice === true ? <NoFixedPriceMarker className="mt-1" /> : null}
      {verdict.selectable && verdict.alreadyAdded === true ? (
        <Badge variant="outline" className="mt-1 whitespace-normal">
          {t('productBrowser.alreadyAddedMarker')}
        </Badge>
      ) : null}
      {reasonText !== null ? (
        <div id={reasonId} className="text-xs text-muted-foreground">
          {reasonText}
        </div>
      ) : null}
    </div>
  );
}
