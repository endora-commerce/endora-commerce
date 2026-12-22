import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
} from 'react';
import { X } from 'lucide-react';
import { cn } from '../../lib/utils.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Button } from '../../ui/button.js';
import { Input } from '../../ui/input.js';
import { ConfirmDialog } from '../confirm-dialog/ConfirmDialog.js';
import { COARSE_POINTER_ICON_HIT_AREA } from '../RowActionMenu.js';
import type { ResponsiveColumn } from '../ResponsiveTable.js';
import { parsePositiveInt, productDisplayName } from './product-line.js';
import type { ProductBrowserItem, ProductBrowserPick } from './types.js';

/** How many invalid picks the refusal names as buttons before it says "and N more". */
const NAMED_INVALID_MAX = 5;

type Selection = ReadonlyMap<string, ProductBrowserItem>;

export interface QuantitySelectionOptions {
  enabled: boolean;
  selection: Selection;
  setSelection: Dispatch<SetStateAction<Selection>>;
  /** Whether the selection view is the one on screen. */
  selectionViewOpen: boolean;
  /** Shows the selection view, where every pick has its field. */
  showSelectionView: () => void;
  /** Focused when the selection view empties, and after the discard question if focus had left the picker. */
  headingRef: RefObject<HTMLElement | null>;
  /** The picker's drawer: where focus returns to once the discard question is answered *Keep selecting*. */
  containerRef: RefObject<HTMLElement | null>;
}

/**
 * The product browser's quantities (`specs/208-quote-line-editing/` FR-012 – FR-014): the raw
 * text of each pick's quantity, its validation, the picks a confirm hands over, where focus goes
 * when a control of the selection view goes, and the question before a selection is discarded.
 * Internal to `ProductBrowserDialog`; not exported from the kit.
 */
export interface QuantitySelection {
  quantityOf: (id: string) => string;
  setQuantity: (id: string, text: string) => void;
  /** The picks whose quantity is not a whole number from 1 to `LINE_QUANTITY_MAX`, in pick order. */
  invalidPicks: readonly ProductBrowserItem[];
  /** Whether the errors show: after a refused confirm, until every quantity is valid. */
  showErrors: boolean;
  isInvalid: (id: string) => boolean;
  /**
   * The picks to confirm, in pick order; `null` when a quantity is invalid — the errors then
   * show, the selection view opens and focus moves to the first invalid field.
   */
  takePicks: () => ProductBrowserPick[] | null;
  /** Opens the selection view and focuses this pick's field. */
  focusPick: (id: string) => void;
  /** Removes a pick from the selection view, focusing the next Remove, else the previous, else the heading. */
  remove: (row: ProductBrowserItem) => void;
  fieldRef: (id: string) => (element: HTMLInputElement | null) => void;
  removeRef: (id: string) => (element: HTMLButtonElement | null) => void;
  /** The discard question (Esc, Cancel, the scrim with picks): open, ask, answer. */
  discardAsked: boolean;
  /** Asks, remembering the control inside the picker that focus returns to on *Keep selecting*. */
  askDiscard: () => void;
  setDiscardAsked: (asked: boolean) => void;
  /**
   * The control inside the picker the question hands focus back to: the one that asked, or — when
   * focus had already left the picker, as after a scrim click — the picker's heading.
   */
  discardReturnRef: RefObject<HTMLElement | null>;
}

function useElementMap<E extends HTMLElement>(): [Map<string, E>, (id: string) => (element: E | null) => void] {
  const map = useRef(new Map<string, E>()).current;
  const refFor = useCallback(
    (id: string) =>
      (element: E | null): void => {
        if (element) map.set(id, element);
        else map.delete(id);
      },
    [map],
  );
  return [map, refFor];
}

/**
 * Marks an element the picker is about to focus by script with `data-focus-ring` until it loses focus.
 * A browser's `:focus-visible` does not match a script's focus that follows a pointer click (a scrim
 * click, then *Keep selecting*), so the theme draws the ring for `[data-focus-ring]:focus` too.
 */
function withFocusRing(element: HTMLElement | null): HTMLElement | null {
  if (element === null) return null;
  element.setAttribute('data-focus-ring', '');
  element.addEventListener('blur', () => element.removeAttribute('data-focus-ring'), { once: true });
  return element;
}

export function useQuantitySelection(options: QuantitySelectionOptions): QuantitySelection {
  const { enabled, selection, setSelection, selectionViewOpen, showSelectionView, headingRef, containerRef } = options;
  // Raw quantity text per selected id; an id without an entry reads "1".
  const [quantityText, setQuantityText] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Set by a refused confirm; the errors then follow the fields until every quantity is valid.
  const [errorsShown, setErrorsShown] = useState(false);
  const [discardAsked, setDiscardAsked] = useState(false);
  const [fields, fieldRef] = useElementMap<HTMLInputElement>();
  const [removes, removeRef] = useElementMap<HTMLButtonElement>();

  // Focus asked for by an action whose target renders only after it: resolved once, after the
  // next commit (WCAG 2.4.3 — the control that had focus is gone or disabled).
  const pendingFocus = useRef<(() => HTMLElement | null | undefined) | null>(null);
  useEffect(() => {
    const resolveTarget = pendingFocus.current;
    if (resolveTarget === null) return;
    pendingFocus.current = null;
    resolveTarget()?.focus();
  });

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

  const focusPick = (id: string): void => {
    if (selectionViewOpen) {
      // Already on the selection view, nothing re-renders: focus now, and drop any earlier request,
      // which a later commit would otherwise resolve while the operator types elsewhere.
      pendingFocus.current = null;
      fields.get(id)?.focus();
      return;
    }
    showSelectionView();
    pendingFocus.current = () => fields.get(id);
  };

  const takePicks = (): ProductBrowserPick[] | null => {
    const first = invalidPicks[0];
    if (first !== undefined) {
      setErrorsShown(true);
      focusPick(first.id);
      return null;
    }
    setErrorsShown(false);
    return [...selection.values()].map((row) => ({ ...row, quantity: parsePositiveInt(quantityOf(row.id)) ?? 1 }));
  };

  const remove = (row: ProductBrowserItem): void => {
    const order = [...selection.keys()];
    const index = order.indexOf(row.id);
    const neighbour = order[index + 1] ?? order[index - 1];
    pendingFocus.current = () =>
      neighbour !== undefined ? removes.get(neighbour) : withFocusRing(headingRef.current);
    setSelection((prev) => {
      const next = new Map(prev);
      next.delete(row.id);
      return next;
    });
  };

  const discardReturnRef = useRef<HTMLElement | null>(null);
  const askDiscard = (): void => {
    const active = document.activeElement;
    discardReturnRef.current =
      active instanceof HTMLElement && containerRef.current?.contains(active) === true
        ? active
        : withFocusRing(headingRef.current);
    setDiscardAsked(true);
  };

  return {
    quantityOf,
    setQuantity,
    invalidPicks,
    showErrors,
    isInvalid,
    takePicks,
    focusPick,
    remove,
    fieldRef,
    removeRef,
    discardAsked,
    askDiscard,
    setDiscardAsked,
    discardReturnRef,
  };
}

interface QuantityFieldProps {
  row: ProductBrowserItem;
  quantities: QuantitySelection;
  disabled: boolean;
  /** The id of this field's own error line, the only thing that describes the field. */
  errorId: string;
}

/** A pick's quantity: a plain text field with a numeric keypad, no native validation bubble. */
export function QuantityField(props: QuantityFieldProps): ReactNode {
  const { row, quantities, disabled, errorId } = props;
  const t = useTranslation('core');
  const invalid = quantities.isInvalid(row.id);
  return (
    <div className="w-24">
      <Input
        ref={quantities.fieldRef(row.id)}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        aria-label={t('productBrowser.quantity.row', { name: productDisplayName(row) })}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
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

/**
 * The alert a refused confirm shows under the list: the picks to correct, each a button that
 * opens the selection view on its field, the first five by name and the rest as "and N more".
 */
export function QuantityErrors(props: { quantities: QuantitySelection }): ReactNode {
  const { quantities } = props;
  const t = useTranslation('core');
  if (!quantities.showErrors) return null;
  const named = quantities.invalidPicks.slice(0, NAMED_INVALID_MAX);
  const rest = quantities.invalidPicks.length - named.length;
  return (
    <div role="alert" className="px-4 py-2 text-sm text-destructive">
      {t('productBrowser.quantityInvalid')}{' '}
      <ul className="inline">
        {named.map((row, index) => (
          <li key={row.id} className="inline">
            <button
              type="button"
              className="rounded-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:py-2"
              onClick={(): void => quantities.focusPick(row.id)}
            >
              {productDisplayName(row)}
            </button>
            {index < named.length - 1 ? ', ' : null}
          </li>
        ))}
      </ul>
      {rest > 0 ? ` ${t('productBrowser.quantityInvalid.more', { count: rest })}` : null}
    </div>
  );
}

/**
 * The question before a selection is discarded (Esc, Cancel or the scrim with picks): it opens on
 * *Keep selecting*, so Enter on an accidental Esc keeps the picks.
 */
export function DiscardSelectionDialog(props: {
  quantities: QuantitySelection;
  count: number;
  onDiscard: () => void;
}): ReactNode {
  const { quantities, count, onDiscard } = props;
  const t = useTranslation('core');
  const { tPlural } = useTranslationContext();
  if (!quantities.discardAsked) return null;
  return (
    <ConfirmDialog
      // The picker's drawer stacks above the page layer (z-index 60).
      layer="overlay"
      destructive
      title={tPlural('core', 'productBrowser.discard.title', count)}
      message={t('productBrowser.discard.message')}
      cancelLabel={t('productBrowser.discard.keep')}
      confirmLabel={t('productBrowser.discard.confirm')}
      // After a scrim click focus is on the body, outside the picker's trap and its Esc.
      finalFocusRef={quantities.discardReturnRef}
      onCancel={(): void => quantities.setDiscardAsked(false)}
      onConfirm={(): void => {
        quantities.setDiscardAsked(false);
        onDiscard();
      }}
    />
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
  quantities: QuantitySelection;
  disabled: boolean;
  actionsLabel: string;
  removeLabel: (row: ProductBrowserItem) => string;
}

/**
 * The selection view (FR-013): the picks with their quantities and a remove button, across every
 * status and page. The quantity comes right after the product, so it is on screen at 360 px.
 */
export function selectionViewColumns(options: SelectionViewOptions): ResponsiveColumn<ProductBrowserItem>[] {
  const { columns, quantities, disabled, actionsLabel, removeLabel } = options;
  return [
    columns.product,
    columns.quantity,
    columns.sku,
    {
      id: 'remove',
      className: 'w-[1%]',
      header: <span className="sr-only">{actionsLabel}</span>,
      render: (row): ReactNode => (
        <Button
          ref={quantities.removeRef(row.id)}
          type="button"
          variant="ghost"
          size="icon"
          className={cn('h-8 w-8', COARSE_POINTER_ICON_HIT_AREA)}
          aria-label={removeLabel(row)}
          disabled={disabled}
          onClick={(): void => quantities.remove(row)}
        >
          <X aria-hidden="true" />
        </Button>
      ),
    },
  ];
}
