import { useCallback, useId, useMemo, useRef, useState, type RefObject } from 'react';

export interface UseRowSelectionOptions {
  /**
   * The ids of the rows on screen that may be ticked, in page order. A row
   * left out gets no checkbox; a ticked row that leaves this list is dropped
   * from the selection and is not ticked again when it comes back.
   */
  rowIds: readonly string[];
  /**
   * Whatever names the page on screen — its filter, sort and page. A selection
   * holds one page only (spec 228, Q-7): when the key changes, it is cleared.
   */
  resetKey: string;
  /** The most rows one action may name (FR-035). Unset means no limit beyond the page. */
  max?: number | undefined;
}

export interface RowSelection {
  /** The ticked rows, in page order: what an action sends. */
  selectedIds: readonly string[];
  count: number;
  max: number | null;
  /** True when `max` rows are ticked: the other boxes are disabled and the bar says why. */
  atLimit: boolean;
  /** How many rows of the page may be ticked: with none, the page's box is disabled. */
  selectableCount: number;
  /** The header box: `true` when every row is ticked, `'mixed'` when some are. */
  allState: boolean | 'mixed';
  isSelected: (id: string) => boolean;
  isSelectable: (id: string) => boolean;
  toggle: (id: string) => void;
  /** From the header box: ticks the page up to `max`, or clears when nothing more can be ticked. */
  toggleAll: () => void;
  clear: () => void;
  /** The id of the bar's note on the limit, which a disabled box points at. */
  limitNoteId: string;
  /** The header box, so that clearing from the bar can put focus back on it. */
  selectAllRef: RefObject<HTMLInputElement | null>;
  /** True while the table's header draws the page's box; where it does not, the `SelectionBar` holds one. */
  headerBoxDrawn: boolean;
  /** The ref the header box takes: it keeps `selectAllRef` and `headerBoxDrawn` up to date. */
  headerBoxRef: (element: HTMLInputElement | null) => void;
}

interface Held {
  resetKey: string;
  ids: ReadonlySet<string>;
}

const EMPTY: ReadonlySet<string> = new Set();

/**
 * Which rows of the page on screen are ticked (spec 228, R-18). It keeps ids
 * only of rows the list shows, so an action never names a row of another page,
 * filter or sort.
 */
export function useRowSelection(options: UseRowSelectionOptions): RowSelection {
  const { rowIds, resetKey, max } = options;
  const limit = max !== undefined && max > 0 ? max : null;
  const [held, setHeld] = useState<Held>({ resetKey, ids: EMPTY });
  const limitNoteId = useId();
  const selectAllRef = useRef<HTMLInputElement | null>(null);
  const [headerBoxDrawn, setHeaderBoxDrawn] = useState(false);
  // Called while the table commits, so the bar learns of the header's box
  // before the browser paints: the page never shows two boxes for itself.
  const headerBoxRef = useCallback((element: HTMLInputElement | null): void => {
    selectAllRef.current = element;
    setHeaderBoxDrawn(element !== null);
  }, []);

  // Derived on render rather than in an effect, so no frame ever shows a row of
  // another page as ticked: a new key clears, a departed row is dropped.
  const onScreen = useMemo(() => new Set(rowIds), [rowIds]);
  const current = held.resetKey === resetKey ? held.ids : EMPTY;
  let pruned = current;
  for (const id of current) {
    if (!onScreen.has(id)) {
      pruned = new Set([...current].filter((kept) => onScreen.has(kept)));
      break;
    }
  }
  if (held.resetKey !== resetKey || pruned !== held.ids) {
    setHeld({ resetKey, ids: pruned });
  }

  const selectedIds = useMemo(() => rowIds.filter((id) => pruned.has(id)), [rowIds, pruned]);
  const count = selectedIds.length;
  const atLimit = limit !== null && count >= limit;
  const selectableCount = onScreen.size;
  const allState: boolean | 'mixed' =
    count === 0 ? false : count === selectableCount ? true : 'mixed';

  const update = useCallback(
    (next: (ids: ReadonlySet<string>) => ReadonlySet<string>): void => {
      // A clear or a tick kept from another page, say after a slow request,
      // must not touch the selection of the page now on screen.
      setHeld((prev) => (prev.resetKey === resetKey ? { resetKey, ids: next(prev.ids) } : prev));
    },
    [resetKey],
  );

  const toggle = useCallback(
    (id: string): void => {
      if (!onScreen.has(id)) return;
      update((ids) => {
        const next = new Set(ids);
        if (next.has(id)) next.delete(id);
        else if (limit === null || next.size < limit) next.add(id);
        return next;
      });
    },
    [onScreen, limit, update],
  );

  const toggleAll = useCallback((): void => {
    update((ids) => {
      const ticked = rowIds.filter((id) => ids.has(id)).length;
      const full = ticked === rowIds.length || (limit !== null && ticked >= limit);
      if (ticked > 0 && full) return EMPTY;
      const next = new Set(ids);
      for (const id of rowIds) {
        if (limit !== null && next.size >= limit) break;
        next.add(id);
      }
      return next;
    });
  }, [rowIds, limit, update]);

  const clear = useCallback((): void => update(() => EMPTY), [update]);

  return {
    selectedIds,
    count,
    max: limit,
    atLimit,
    selectableCount,
    allState,
    isSelected: (id) => pruned.has(id),
    isSelectable: (id) => onScreen.has(id),
    toggle,
    toggleAll,
    clear,
    limitNoteId,
    selectAllRef,
    headerBoxDrawn,
    headerBoxRef,
  };
}
