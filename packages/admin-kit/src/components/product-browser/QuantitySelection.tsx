import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Button } from '../../ui/button.js';
import { Input } from '../../ui/input.js';
import { COARSE_POINTER_ICON_HIT_AREA } from '../RowActionMenu.js';
import type { ResponsiveColumn } from '../ResponsiveTable.js';
import { parsePositiveInt, productDisplayName } from './product-line.js';
import type { ProductBrowserItem, ProductBrowserPick } from './types.js';

/**
 * The product browser's quantities (`specs/208-quote-line-editing/` FR-012 – FR-014): the raw
 * text of each pick's quantity, its validation and the picks a confirm hands over. Internal to
 * `ProductBrowserDialog`; not exported from the kit.
 */
export interface QuantitySelection {
  quantityOf: (id: string) => string;
  setQuantity: (id: string, text: string) => void;
  /** The picks whose quantity is not a whole number from 1 to `LINE_QUANTITY_MAX`, in pick order. */
  invalidPicks: readonly ProductBrowserItem[];
  /** Whether the errors show: after a refused confirm, until every quantity is valid. */
  showErrors: boolean;
  isInvalid: (id: string) => boolean;
  /** The picks to confirm, in pick order; `null` when a quantity is invalid, whose errors then show. */
  takePicks: () => ProductBrowserPick[] | null;
}

export function useQuantitySelection(
  enabled: boolean,
  selection: ReadonlyMap<string, ProductBrowserItem>,
): QuantitySelection {
  // Raw quantity text per selected id; an id without an entry reads "1".
  const [quantityText, setQuantityText] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Set by a refused confirm; the errors then follow the fields until every quantity is valid.
  const [errorsShown, setErrorsShown] = useState(false);

  // A product taken out of the selection forgets its quantity: ticked again, it starts at 1.
  useEffect(() => {
    setQuantityText((prev) => {
      if ([...prev.keys()].every((id) => selection.has(id))) return prev;
      return new Map([...prev].filter(([id]) => selection.has(id)));
    });
  }, [selection]);

  const quantityOf = useCallback((id: string): string => quantityText.get(id) ?? '1', [quantityText]);
  const setQuantity = useCallback((id: string, text: string): void => {
    setQuantityText((prev) => new Map(prev).set(id, text));
  }, []);
  const invalidPicks = useMemo(
    () => (enabled ? [...selection.values()].filter((row) => parsePositiveInt(quantityOf(row.id)) === null) : []),
    [enabled, selection, quantityOf],
  );
  const showErrors = errorsShown && invalidPicks.length > 0;
  const isInvalid = useCallback(
    (id: string): boolean => showErrors && parsePositiveInt(quantityOf(id)) === null,
    [showErrors, quantityOf],
  );

  const takePicks = (): ProductBrowserPick[] | null => {
    if (invalidPicks.length > 0) {
      setErrorsShown(true);
      return null;
    }
    setErrorsShown(false);
    return [...selection.values()].map((row) => ({ ...row, quantity: parsePositiveInt(quantityOf(row.id)) ?? 1 }));
  };

  return { quantityOf, setQuantity, invalidPicks, showErrors, isInvalid, takePicks };
}

interface QuantityFieldProps {
  row: ProductBrowserItem;
  quantities: QuantitySelection;
  disabled: boolean;
  /** The id of this field's own error line. */
  errorId: string;
  /** The id of the alert under the list that names every invalid pick. */
  summaryId: string;
}

/** A pick's quantity: a plain text field with a numeric keypad, no native validation bubble. */
export function QuantityField(props: QuantityFieldProps): ReactNode {
  const { row, quantities, disabled, errorId, summaryId } = props;
  const t = useTranslation('core');
  const invalid = quantities.isInvalid(row.id);
  return (
    <div className="w-24">
      <Input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={t('productBrowser.quantity.row', { name: productDisplayName(row) })}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? `${errorId} ${summaryId}` : undefined}
        className="pointer-coarse:h-11"
        value={quantities.quantityOf(row.id)}
        disabled={disabled}
        onChange={(event): void => quantities.setQuantity(row.id, event.target.value)}
      />
      {invalid ? (
        <p id={errorId} className="mt-1 text-xs text-destructive">
          {t('productBrowser.quantityInvalid.field')}
        </p>
      ) : null}
    </div>
  );
}

/** The alert a refused confirm shows under the list, naming the picks to correct. */
export function QuantityErrors(props: { id: string; quantities: QuantitySelection }): ReactNode {
  const { id, quantities } = props;
  const t = useTranslation('core');
  if (!quantities.showErrors) return null;
  return (
    <div id={id} role="alert" className="px-4 py-2 text-sm text-destructive">
      {t('productBrowser.quantityInvalid', {
        names: quantities.invalidPicks.map((row) => productDisplayName(row)).join(', '),
      })}
    </div>
  );
}

/** The columns a list shows, by name, so a view composes them without depending on their order. */
export interface ProductBrowserColumns {
  select: ResponsiveColumn<ProductBrowserItem>;
  product: ResponsiveColumn<ProductBrowserItem>;
  sku: ResponsiveColumn<ProductBrowserItem>;
  status: ResponsiveColumn<ProductBrowserItem>;
  type: ResponsiveColumn<ProductBrowserItem>;
  quantity: ResponsiveColumn<ProductBrowserItem>;
}

interface SelectionViewOptions {
  columns: ProductBrowserColumns;
  disabled: boolean;
  onRemove: (row: ProductBrowserItem) => void;
  actionsLabel: string;
  removeLabel: (row: ProductBrowserItem) => string;
}

/**
 * The selection view (FR-013): the picks with their quantities and a remove button, across every
 * status and page.
 */
export function selectionViewColumns(options: SelectionViewOptions): ResponsiveColumn<ProductBrowserItem>[] {
  const { columns, disabled, onRemove, actionsLabel, removeLabel } = options;
  return [
    columns.product,
    columns.sku,
    columns.quantity,
    {
      id: 'remove',
      className: 'w-[1%]',
      header: <span className="sr-only">{actionsLabel}</span>,
      render: (row): ReactNode => (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('h-8 w-8', COARSE_POINTER_ICON_HIT_AREA)}
          aria-label={removeLabel(row)}
          disabled={disabled}
          onClick={(): void => onRemove(row)}
        >
          <X aria-hidden="true" />
        </Button>
      ),
    },
  ];
}
