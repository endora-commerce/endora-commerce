import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { Checkbox } from './checkbox.js';
import { normalize } from '../lib/text-normalization.js';
import { useTranslation } from '../i18n/useTranslation.js';

export interface MultiSelectOption {
  value: string;
  label: string;
  /** Optional secondary text shown muted after the label (e.g. a code beside a name). */
  description?: string;
}

/** Where a search beyond the listed options stands. */
export type MultiSelectSearchState = 'idle' | 'searching' | 'failed';

export interface MultiSelectProps {
  options: MultiSelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  /** Text shown on the trigger when nothing is selected. */
  placeholder: string;
  /** aria-label for the trigger button. */
  ariaLabel?: string;
  /**
   * The id of a visible label that names the trigger. Given, it replaces
   * `ariaLabel`, so the name is the label the reader sees and not a second
   * copy of it.
   */
  ariaLabelledBy?: string;
  /** Ids of lines that describe the choice, for the trigger's `aria-describedby`. */
  ariaDescribedBy?: string;
  /** The trigger's id — what an `InlineEdit` editor puts its focus on. */
  id?: string;
  className?: string;
  disabled?: boolean;
  /** Optional leading icon for the trigger (e.g. a Columns glyph). */
  icon?: ReactNode;
  /** Show a search box in the panel to filter options (diacritic-insensitive). */
  searchable?: boolean;
  /** Placeholder for the search box when `searchable`. */
  searchPlaceholder?: string;
  /**
   * What a chosen value without an option is called, such as a record the
   * reader has no access to. Given, the value is listed below the options with
   * its own value beside this label: picking another option keeps it, and it can
   * be taken off. Omitted, only the options are listed and the next pick drops it.
   */
  unlistedLabel?: string;
  /** What the trigger reads while more than one value is chosen; by default the placeholder and the count. */
  selectedSummary?: (count: number) => string;
  /**
   * What the reader types into the search box, for a list longer than `options`: the caller searches
   * and adds what it finds to `options`. An empty string when the panel closes.
   */
  onSearchChange?: (query: string) => void;
  /** Where that search stands; it is said in the panel. */
  searchState?: MultiSelectSearchState;
}

/**
 * Dependency-free multi-select dropdown (no Radix popover), styled to match the
 * shadcn-style admin primitives. Renders a trigger button summarising the
 * selection and a checkbox panel; closes on outside pointer interactions.
 *
 * Reused by the orders list for the status / sales-channel / payment / delivery
 * filters and by the column picker.
 */
export function MultiSelect({
  options,
  selected,
  onChange,
  placeholder,
  ariaLabel,
  ariaLabelledBy,
  ariaDescribedBy,
  id,
  className,
  disabled = false,
  icon,
  searchable = false,
  searchPlaceholder,
  unlistedLabel,
  selectedSummary,
  onSearchChange,
  searchState = 'idle',
}: MultiSelectProps): ReactNode {
  const t = useTranslation('core');
  const reactId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  // The selection the panel opened with: a value without an option, once taken
  // off, can be put back until the panel closes.
  const [openedWith, setOpenedWith] = useState<readonly string[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: PointerEvent): void => {
      const target = e.target as Node | null;
      if (!containerRef.current || !target) return;
      if (containerRef.current.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', handler);
    return (): void => document.removeEventListener('pointerdown', handler);
  }, [open]);

  const onSearchChangeRef = useRef(onSearchChange);
  useEffect(() => {
    onSearchChangeRef.current = onSearchChange;
  }, [onSearchChange]);

  // Reset the search box each time the panel closes.
  useEffect(() => {
    if (open) return;
    setQuery('');
    onSearchChangeRef.current?.('');
  }, [open]);

  const listed = new Set(options.map((o) => o.value));
  const offered: MultiSelectOption[] =
    unlistedLabel === undefined
      ? options
      : [
          ...options,
          ...[...new Set([...(open ? openedWith : []), ...selected])]
            .filter((value) => !listed.has(value))
            .map((value) => ({ value, label: unlistedLabel, description: value })),
        ];

  const needle = normalize(query);
  const visibleOptions =
    searchable && needle !== ''
      ? offered.filter((o) => normalize(o.label).includes(needle))
      : offered;

  const selectedSet = new Set(selected);
  const summary =
    selected.length === 0
      ? placeholder
      : selected.length === 1
        ? (offered.find((o) => o.value === selected[0])?.label ?? placeholder)
        : (selectedSummary?.(selected.length) ?? `${placeholder} (${selected.length})`);

  // Escape closes the panel and leaves the reader on the trigger. A dialog around it reads
  // `defaultPrevented` and stays open.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus();
  };

  const toggle = (value: string): void => {
    const next = new Set(selectedSet);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    // Preserve the option order rather than selection order.
    onChange(offered.filter((o) => next.has(o.value)).map((o) => o.value));
  };

  return (
    <div ref={containerRef} className={cn('relative', className)} onKeyDown={onKeyDown}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? placeholder)}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={(): void => {
          setOpenedWith(selected);
          setOpen((v) => !v);
        }}
        className={cn(
          'flex h-9 w-full items-center justify-between gap-2 rounded-md border bg-background px-3 text-sm',
          'disabled:cursor-not-allowed disabled:opacity-50',
          selected.length === 0 && 'text-muted-foreground',
        )}
      >
        <span className="flex items-center gap-2 truncate">
          {icon}
          <span className="truncate">{summary}</span>
        </span>
        <ChevronDown className="size-4 shrink-0 opacity-60" />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-multiselectable="true"
          className="absolute z-20 mt-1 flex max-h-72 w-max min-w-full max-w-[min(24rem,calc(100vw-5rem))] flex-col overflow-hidden rounded-md border bg-popover p-1 shadow-md"
        >
          {searchable ? (
            <input
              type="text"
              autoFocus
              value={query}
              onChange={(e): void => {
                setQuery(e.target.value);
                onSearchChange?.(e.target.value);
              }}
              placeholder={searchPlaceholder ?? t('common.multiSelect.search')}
              aria-label={searchPlaceholder ?? t('common.multiSelect.searchLabel')}
              className={cn(
                'mb-1 h-8 w-full shrink-0 rounded-sm border border-input bg-transparent px-2 text-sm',
                'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              )}
            />
          ) : null}
          {/* Mounted before it has text, so the search is announced (WCAG 4.1.3). */}
          {onSearchChange ? (
            <p role="status" className="px-2 py-1.5 text-sm text-muted-foreground empty:hidden">
              {searchState === 'searching'
                ? t('common.multiSelect.searching')
                : searchState === 'failed'
                  ? t('common.multiSelect.searchFailed')
                  : null}
            </p>
          ) : null}
          <div className="overflow-auto">
          {visibleOptions.length === 0 && searchState !== 'idle' ? null : visibleOptions.length === 0 ? (
            <p className="px-2 py-1.5 text-sm text-muted-foreground">
              {offered.length === 0 ? '—' : t('common.multiSelect.noMatches')}
            </p>
          ) : (
            visibleOptions.map((opt) => {
              const checked = selectedSet.has(opt.value);
              return (
                <label
                  key={opt.value}
                  htmlFor={`${reactId}-${opt.value}`}
                  className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-sm hover:bg-accent hover:text-accent-foreground"
                >
                  <Checkbox
                    id={`${reactId}-${opt.value}`}
                    checked={checked}
                    onChange={(): void => toggle(opt.value)}
                  />
                  <span className="min-w-0 flex-1 break-words">{opt.label}</span>
                  {opt.description ? (
                    <span className="min-w-0 max-w-[50%] break-words text-xs text-muted-foreground">{opt.description}</span>
                  ) : null}
                  {checked ? <Check className="size-3.5 opacity-70" /> : null}
                </label>
              );
            })
          )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
