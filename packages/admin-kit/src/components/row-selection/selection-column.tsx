import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type RefObject, type SyntheticEvent } from 'react';
import { Checkbox } from '../../ui/checkbox.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import type { ResponsiveColumn } from '../ResponsiveTable.js';
import type { RowSelection } from './use-row-selection.js';

/** The id of the selection column. A layout's column list never holds it (spec 227, FR-008). */
export const SELECTION_COLUMN_ID = 'selection';

export interface SelectionColumnOptions<T> {
  selection: RowSelection;
  rowId: (row: T) => string;
  /** What names the row to a screen reader: its number, name or title. */
  rowLabel: (row: T) => string;
}

// A press on a box ticks it and nothing else: the row or card around it opens
// on a click, Enter or Space, so those stay inside. Every other key goes on, so
// that a shortcut the whole app listens for still works while a box has focus.
const keepClickInside = (event: SyntheticEvent): void => event.stopPropagation();
const keepPressInside = (event: KeyboardEvent): void => {
  if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
};

/**
 * The row selection column (spec 228, R-18): a box per row, the page's box in
 * the header. It is `structural`: the table draws it before the headline of a
 * phone card, and no column list a layout can hide, reorder or save holds it.
 * Put it first in the `columns` handed to `ResponsiveTable`.
 */
export function selectionColumn<T>(options: SelectionColumnOptions<T>): ResponsiveColumn<T> {
  const { selection, rowId, rowLabel } = options;
  return {
    id: SELECTION_COLUMN_ID,
    header: <SelectAllCheckbox selection={selection} />,
    structural: true,
    className: 'w-8',
    render: (row) => {
      const id = rowId(row);
      return selection.isSelectable(id) ? <RowCheckbox selection={selection} id={id} label={rowLabel(row)} /> : null;
    },
  };
}

/**
 * The box that ticks the whole page: checked when every row is, mixed when
 * some are, disabled when no row may be ticked. The table's header holds one;
 * where there is no header (cards, below the desktop tier) the `SelectionBar`
 * does, with a short visible label and its own `inputRef`.
 */
export function SelectAllCheckbox(props: {
  selection: RowSelection;
  /** Set for the bar's box: it takes the box instead of `selection.headerBoxRef`, and shows a label. */
  inputRef?: RefObject<HTMLInputElement | null>;
}): ReactNode {
  const { selection, inputRef } = props;
  const t = useTranslation('core');
  const { headerBoxRef, allState } = selection;
  const mixed = allState === 'mixed';
  const inBar = inputRef !== undefined;
  const box = useRef<HTMLInputElement | null>(null);
  const attach = useCallback(
    (element: HTMLInputElement | null): void => {
      box.current = element;
      if (inputRef) inputRef.current = element;
      else headerBoxRef(element);
    },
    [inputRef, headerBoxRef],
  );
  useLayoutEffect(() => {
    if (box.current) box.current.indeterminate = mixed;
  });
  return (
    <label
      className={inBar ? 'inline-flex min-h-11 shrink-0 items-center gap-2 pr-1' : 'inline-flex items-center justify-center max-lg:size-11'}
      onClick={keepClickInside}
      onKeyDown={keepPressInside}
    >
      <Checkbox
        ref={attach}
        // In the bar, the box stands over the boxes of the cards below it.
        className={inBar ? 'ml-4' : undefined}
        aria-label={t('common.rowSelection.selectAll')}
        checked={allState === true}
        disabled={selection.selectableCount === 0}
        onChange={selection.toggleAll}
      />
      {inBar ? <span className="font-medium">{t('common.rowSelection.selectAllShort')}</span> : null}
    </label>
  );
}

function RowCheckbox(props: { selection: RowSelection; id: string; label: string }): ReactNode {
  const { selection, id, label } = props;
  const t = useTranslation('core');
  const checked = selection.isSelected(id);
  const refused = !checked && selection.atLimit;
  return (
    <label className="inline-flex items-center justify-center max-lg:size-11" onClick={keepClickInside} onKeyDown={keepPressInside}>
      <Checkbox
        aria-label={t('common.rowSelection.selectRow', { label })}
        aria-describedby={refused ? selection.limitNoteId : undefined}
        checked={checked}
        disabled={refused}
        onChange={(): void => selection.toggle(id)}
      />
    </label>
  );
}
