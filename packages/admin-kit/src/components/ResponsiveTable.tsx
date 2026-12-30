import type { MouseEvent, ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronsUpDown } from 'lucide-react';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../ui/table.js';
import { cn } from '../lib/utils.js';
import { useViewportTier } from './hooks/useViewportTier.js';

export interface ResponsiveColumn<T> {
  id: string;
  header: ReactNode;
  /**
   * Keeps the header for a screen reader only, for a column whose cells need no
   * caption (buttons, a checkbox): the table hides its text, and a card on a
   * phone shows neither the text nor the colon after it.
   */
  headerHidden?: boolean;
  /** Shown in the card headline on mobile. At least one column must be primary. */
  primary?: boolean;
  /** Omitted from the card headline; still shown in the desktop table. */
  hideOnMobile?: boolean;
  render: (row: T) => ReactNode;
  /**
   * Optional second line under the headline on mobile. Read only on the
   * columns that make the headline — the primary ones, or the first column when
   * none is — and never in the desktop table; a secondary line on any other
   * column belongs in its `render`.
   */
  meta?: (row: T) => ReactNode;
  className?: string;
  /**
   * What the list is sorted by when this column's header is pressed (issue
   * #502). The header becomes a button only when the table also has
   * `onSortChange`, so naming a key changes nothing for a list that does not
   * ask for sorting. The first press sorts ascending, the next one turns it
   * round. A column with `headerHidden` never sorts.
   */
  sortKey?: string;
  /**
   * A column the table needs rather than one the list shows, such as row
   * selection (`selectionColumn`, spec 228): on a phone card it is drawn first
   * in the headline, without its header, and it never stands in for a
   * headline. No column list a layout can hide, reorder or save holds it
   * (spec 227, FR-008). A click anywhere in its cell, or header cell, stays
   * there and never opens the row; one beside the cell's control presses it.
   */
  structural?: boolean;
}

/** What a list is sorted by, and which way. */
export interface TableSort {
  key: string;
  dir: 'asc' | 'desc';
}

export interface ResponsiveTableProps<T> {
  columns: ResponsiveColumn<T>[];
  data: T[];
  keyExtractor: (row: T) => string;
  emptyState?: ReactNode;
  /** Optional row actions rendered in the last table column and on each card. */
  renderActions?: (row: T) => ReactNode;
  onRowClick?: (row: T) => void;
  /** Force horizontal scroll wrapper instead of cards on mobile. */
  mode?: 'auto' | 'table-scroll';
  /** The table's accessible name, where the page heading alone does not say what it lists. */
  label?: string;
  /**
   * Whether a row is selected, for a list with row selection (issue #1749):
   * the row — or the card on a phone — carries `data-state="selected"`, which
   * the kit `TableRow` draws in the selected tint. The row's checked checkbox
   * stays what says so; the tint is never the only sign.
   */
  isRowSelected?: (row: T) => boolean;
  /** The sort the rows on screen are in: its column says so (`aria-sort`). Read only with `onSortChange`. */
  sort?: TableSort | null;
  /**
   * Turns the headers of the columns with a `sortKey` into buttons. The table
   * sorts nothing itself: the list asks for its rows again. A phone shows cards,
   * which have no headers, so a list that sorts keeps another control for it.
   */
  onSortChange?: (next: TableSort) => void;
}

export function ResponsiveTable<T>(props: ResponsiveTableProps<T>): ReactNode {
  const {
    columns,
    data,
    keyExtractor,
    emptyState = null,
    renderActions,
    onRowClick,
    mode = 'auto',
    label,
    isRowSelected,
    sort,
    onSortChange,
  } = props;
  const selectedState = (row: T): 'selected' | undefined => (isRowSelected?.(row) ? 'selected' : undefined);
  const tier = useViewportTier();
  const structuralColumns = columns.filter((c) => c.structural);
  const contentColumns = columns.filter((c) => !c.structural);
  const primaryColumns = contentColumns.filter((c) => c.primary);
  const displayColumns: ResponsiveColumn<T>[] =
    primaryColumns.length > 0
      ? primaryColumns
      : contentColumns[0] != null
        ? [contentColumns[0]]
        : [];

  if (data.length === 0) {
    return emptyState;
  }

  if (tier === 'desktop' || mode === 'table-scroll') {
    const table = (
      <Table aria-label={label}>
        <TableHeader>
          <TableRow>
            {columns.map((col) => {
              if (col.sortKey !== undefined && onSortChange && !col.headerHidden) {
                return <SortableHead key={col.id} column={col} sortKey={col.sortKey} sort={sort ?? null} onSortChange={onSortChange} />;
              }
              return (
                <TableHead key={col.id} className={col.className} onClick={col.structural ? pressCellControl : undefined}>
                  {col.headerHidden ? <span className="sr-only">{col.header}</span> : col.header}
                </TableHead>
              );
            })}
            {renderActions ? <TableHead className="w-[1%]" /> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.map((row) => (
            <TableRow
              key={keyExtractor(row)}
              data-state={selectedState(row)}
              className={onRowClick ? 'cursor-pointer' : undefined}
              onClick={onRowClick ? (): void => onRowClick(row) : undefined}
            >
              {columns.map((col) => (
                <TableCell key={col.id} className={col.className} onClick={col.structural ? pressCellControl : undefined}>
                  {col.render(row)}
                </TableCell>
              ))}
              {renderActions ? <TableCell>{renderActions(row)}</TableCell> : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    );

    if (mode === 'table-scroll') {
      return <div className="b2b-table-scroll">{table}</div>;
    }
    return table;
  }

  return (
    <div className="flex flex-col gap-3">
      {data.map((row) => (
        <div
          key={keyExtractor(row)}
          className="b2b-responsive-card"
          data-state={selectedState(row)}
          role={onRowClick ? 'button' : undefined}
          tabIndex={onRowClick ? 0 : undefined}
          onClick={onRowClick ? (): void => onRowClick(row) : undefined}
          onKeyDown={
            onRowClick
              ? (e): void => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onRowClick(row);
                  }
                }
              : undefined
          }
        >
          {structuralColumns.length === 0 ? (
            <div className="b2b-responsive-card__headline">
              {displayColumns.map((col) => (
                <span key={col.id}>{col.render(row)}</span>
              ))}
            </div>
          ) : (
            // The structural items keep their size; the rest of the headline
            // wraps beside them, so a long name never pushes the box onto a
            // line of its own.
            <div className="b2b-responsive-card__headline b2b-responsive-card__headline--structural">
              {structuralColumns.map((col) => (
                <span key={col.id} className="shrink-0">
                  {col.render(row)}
                </span>
              ))}
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                {displayColumns.map((col) => (
                  <span key={col.id}>{col.render(row)}</span>
                ))}
              </span>
            </div>
          )}
          {displayColumns.some((col) => col.meta) ? (
            <div className="b2b-responsive-card__meta">
              {displayColumns.map((col) =>
                col.meta ? <span key={col.id}>{col.meta(row)}</span> : null,
              )}
            </div>
          ) : null}
          {contentColumns
            .filter((c) => !c.primary && !c.hideOnMobile)
            .map((col) => (
              <div key={col.id} className="text-sm text-muted-foreground">
                <span className={col.headerHidden ? 'sr-only' : 'font-medium text-foreground'}>{col.header}: </span>
                {col.render(row)}
              </div>
            ))}
          {renderActions ? (
            <div className="b2b-responsive-card__actions">{renderActions(row)}</div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

/**
 * A click in a structural cell stays in it, so it never opens the row; one on
 * the cell itself, beside its control, presses that control (a near miss on a
 * selection box ticks it).
 */
function pressCellControl(event: MouseEvent<HTMLTableCellElement>): void {
  event.stopPropagation();
  if (event.target !== event.currentTarget) return;
  event.currentTarget.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)')?.click();
}

/**
 * A header that sorts, after the ARIA sortable table pattern: `aria-sort` is on
 * the one column the rows are sorted by, the button's name stays the header's
 * own text, and the arrow repeats for the eye what `aria-sort` says.
 */
function SortableHead<T>(props: {
  column: ResponsiveColumn<T>;
  sortKey: string;
  sort: TableSort | null;
  onSortChange: (next: TableSort) => void;
}): ReactNode {
  const { column, sortKey, sort, onSortChange } = props;
  const dir = sort?.key === sortKey ? sort.dir : null;
  const next = dir === 'asc' ? 'desc' : 'asc';
  const Icon = dir === null ? ChevronsUpDown : dir === 'asc' ? ArrowUp : ArrowDown;
  return (
    <TableHead
      className={column.className}
      {...(dir === null ? {} : { 'aria-sort': dir === 'asc' ? ('ascending' as const) : ('descending' as const) })}
    >
      <button
        type="button"
        onClick={(): void => onSortChange({ key: sortKey, dir: next })}
        className={cn(
          '-mx-1 inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-[var(--r-sm)] px-1 text-left font-medium',
          'transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          dir !== null && 'text-foreground',
        )}
      >
        {column.header}
        <Icon size={14} aria-hidden="true" className={cn('shrink-0', dir === null && 'opacity-60')} />
      </button>
    </TableHead>
  );
}
