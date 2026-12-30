import { useRef, type ReactNode, type RefObject } from 'react';
import { X } from 'lucide-react';
import { Button } from '../../ui/button.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { useViewportTier } from '../hooks/useViewportTier.js';
import { SelectAllCheckbox } from './selection-column.js';
import type { RowSelection } from './use-row-selection.js';

export interface SelectionBarProps {
  selection: RowSelection;
  /** The actions on the ticked rows; each reads `selection.selectedIds`. */
  children?: ReactNode;
  /**
   * Where focus goes when the bar's own Clear removes it. Unset: the header's
   * box, or, where there is none (cards), the bar's own box for the page.
   */
  focusAfterClear?: RefObject<HTMLElement | null>;
}

/**
 * The bar over a list with ticked rows (spec 228, R-18): how many, the actions
 * as children, and Clear. It stands in a region that is always there, so the
 * count is announced politely from the first tick, and focus has somewhere to
 * go when the bar goes; while it shows nothing it takes no space. Where the
 * table draws no header — cards, below the desktop tier — it holds the box
 * that ticks the whole page, with a short label, from before the first tick.
 */
export function SelectionBar(props: SelectionBarProps): ReactNode {
  const { selection, children, focusAfterClear } = props;
  const t = useTranslation('core');
  const { tPlural } = useTranslationContext();
  const tier = useViewportTier();
  const regionRef = useRef<HTMLDivElement>(null);
  const pageBoxRef = useRef<HTMLInputElement | null>(null);
  const { count, max, atLimit, selectableCount, selectAllRef, headerBoxDrawn } = selection;

  // The table's header draws the page's box on the desktop tier and in a
  // scrolling table on a phone; everywhere else the bar holds it.
  const showPageBox = !headerBoxDrawn && selectableCount > 0;
  const shown = count > 0 || showPageBox;
  const countText = count > 0 ? tPlural('core', 'common.rowSelection.selected', count) : '';
  const limitText = atLimit && max !== null ? tPlural('core', 'common.rowSelection.limit', max) : '';

  const clear = (): void => {
    selection.clear();
    const header = selectAllRef.current;
    const pageBox = pageBoxRef.current;
    const target =
      focusAfterClear?.current ??
      (header?.isConnected ? header : null) ??
      (pageBox?.isConnected ? pageBox : null) ??
      regionRef.current;
    target?.focus();
  };

  const clearButton =
    count > 0 ? (
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-8 shrink-0 max-lg:size-11"
        aria-label={t('common.rowSelection.clear')}
        onClick={clear}
      >
        <X aria-hidden="true" />
      </Button>
    ) : null;
  const limitNote =
    limitText === '' ? null : (
      <span id={selection.limitNoteId} className="text-muted-foreground">
        {limitText}
      </span>
    );
  const countLabel =
    count > 0 ? (
      <span className="min-w-0 font-medium" aria-hidden="true">
        {countText}
      </span>
    ) : null;

  return (
    <div ref={regionRef} tabIndex={-1} data-selection-bar="" className={shown ? 'outline-none' : 'sr-only'}>
      <p role="status" aria-live="polite" className="sr-only">
        {limitText === '' ? countText : `${countText} ${limitText}`}
      </p>
      {!shown ? null : tier === 'desktop' && !showPageBox ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted px-3 py-2 text-sm">
          {countLabel}
          {limitNote}
          <div className="ml-auto flex flex-wrap gap-1.5">{children}</div>
          {clearButton}
        </div>
      ) : (
        // Below the desktop tier: the page's box, the count and Clear on one
        // line, which never wraps; the limit note and the actions under it.
        <div
          className={
            count > 0
              ? 'flex flex-col gap-2 rounded-md border border-border bg-muted px-3 py-1 text-sm'
              : 'flex flex-col gap-2 rounded-md border border-transparent px-3 py-1 text-sm'
          }
        >
          <div className="flex items-center gap-3">
            {showPageBox ? <SelectAllCheckbox selection={selection} inputRef={pageBoxRef} /> : null}
            {countLabel}
            {clearButton === null ? null : <div className="ml-auto">{clearButton}</div>}
          </div>
          {count > 0 && (limitNote !== null || children != null) ? (
            <div className="flex flex-col gap-2 pb-2">
              {limitNote}
              {children == null ? null : <div className="flex flex-wrap gap-1.5">{children}</div>}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
