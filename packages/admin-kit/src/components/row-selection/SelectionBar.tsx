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
   * box, or, where there is none (a phone), the region the bar stands in.
   */
  focusAfterClear?: RefObject<HTMLElement | null>;
}

/**
 * The bar over a list with ticked rows (spec 228, R-18): how many, the actions
 * as children, and Clear. It stands in a region that is always there, so the
 * count is announced politely from the first tick, and focus has somewhere to
 * go when the bar goes. On a phone, where cards have no header, it also holds
 * the box that ticks the whole page.
 */
export function SelectionBar(props: SelectionBarProps): ReactNode {
  const { selection, children, focusAfterClear } = props;
  const t = useTranslation('core');
  const { tPlural } = useTranslationContext();
  const tier = useViewportTier();
  const regionRef = useRef<HTMLDivElement>(null);
  const { count, max, atLimit } = selection;
  const countText = count > 0 ? tPlural('core', 'common.rowSelection.selected', count) : '';
  const limitText = atLimit && max !== null ? tPlural('core', 'common.rowSelection.limit', max) : '';

  const clear = (): void => {
    selection.clear();
    const header = selection.selectAllRef.current;
    const target = focusAfterClear?.current ?? (header?.isConnected ? header : null) ?? regionRef.current;
    target?.focus();
  };

  return (
    <div ref={regionRef} tabIndex={-1} data-selection-bar="" className="outline-none">
      <p role="status" aria-live="polite" className="sr-only">
        {limitText === '' ? countText : `${countText} ${limitText}`}
      </p>
      {count > 0 ? (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted px-3 py-2 text-sm">
          {tier === 'desktop' ? null : <SelectAllCheckbox selection={selection} registerFocus={false} />}
          <span className="font-medium" aria-hidden="true">
            {countText}
          </span>
          {limitText === '' ? null : (
            <span id={selection.limitNoteId} className="text-muted-foreground">
              {limitText}
            </span>
          )}
          <div className="ml-auto flex flex-wrap gap-1.5">{children}</div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 max-lg:size-11"
            aria-label={t('common.rowSelection.clear')}
            onClick={clear}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
