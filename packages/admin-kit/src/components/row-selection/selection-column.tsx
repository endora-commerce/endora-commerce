import { type ReactNode, type SyntheticEvent } from 'react';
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

// A press on a box ticks it and nothing else: the row or card around it opens on a click, Enter or Space.
const keepInside = (event: SyntheticEvent): void => event.stopPropagation();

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
 * some are. The table's header holds one; on a phone the `SelectionBar` does.
 */
export function SelectAllCheckbox(props: { selection: RowSelection; registerFocus?: boolean }): ReactNode {
  const { selection, registerFocus = true } = props;
  const t = useTranslation('core');
  const { selectAllRef, allState } = selection;
  const mixed = allState === 'mixed';
  return (
    <label className="inline-flex items-center justify-center max-lg:size-11" onClick={keepInside} onKeyDown={keepInside}>
      <Checkbox
        ref={(element): void => {
          if (element) element.indeterminate = mixed;
          if (registerFocus) selectAllRef.current = element;
        }}
        aria-label={t('common.rowSelection.selectAll')}
        checked={allState === true}
        onChange={selection.toggleAll}
      />
    </label>
  );
}

function RowCheckbox(props: { selection: RowSelection; id: string; label: string }): ReactNode {
  const { selection, id, label } = props;
  const t = useTranslation('core');
  const checked = selection.isSelected(id);
  const refused = !checked && selection.atLimit;
  return (
    <label className="inline-flex items-center justify-center max-lg:size-11" onClick={keepInside} onKeyDown={keepInside}>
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
