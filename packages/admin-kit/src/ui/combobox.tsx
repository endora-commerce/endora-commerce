import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { Check, ChevronDown, Loader2, X } from 'lucide-react';
import { cn } from '../lib/utils.js';
import { useTranslation } from '../i18n/useTranslation.js';
import { normalize } from '../lib/text-normalization.js';

/**
 * Generic searchable dropdown. The input narrows the visible options as
 * the user types; the cleared input shows the full list. Selecting an
 * option commits a value through `onChange`, the clear button resets it.
 *
 * Diacritic-insensitive matching is `lib/text-normalization.ts`, the same
 * fold the ⌘K palette and the page-builder drawer use — **imported, never
 * re-implemented**. This file used to carry its own three-line copy, and it
 * omitted the stroked-letter map, so `platnosci` did not find
 * `Metody płatności` in any picker in the admin (issue #236).
 *
 * Build is dependency-free (no Radix popover) so it composes anywhere
 * the rest of the shadcn-style components do.
 *
 * **Its status is spoken, not only shown** (issue #563, WCAG 2.2 SC 4.1.3).
 * The loading, empty and error rows sit inside the open listbox, whose text a
 * screen reader does not announce when it changes. A polite live region carries
 * the same status — the loading message, the empty message (which is where a
 * picker puts its failure), or how many options are listed. It is mounted from
 * the first render and stays empty while the list is closed, because a live
 * region that arrives already holding its message is not reliably announced.
 *
 * **What was typed is not dropped when it names one option** (issue #3838).
 * Leaving the field takes an option whose value or label is exactly the text
 * ("PL"), and Tab also takes the only option the text leaves. Anything less
 * certain is dropped as before, and Escape always drops it. A server-side
 * picker (`manualFilter`) is left out: its list may still answer older text.
 */

export interface ComboboxOption<T = string> {
  value: T;
  label: string;
  description?: string | undefined;
  disabled?: boolean | undefined;
}

export interface ComboboxProps<T = string> {
  options: ComboboxOption<T>[];
  value: T | null;
  onChange: (value: T | null) => void;
  placeholder?: string;
  /** Shown, and announced, when the list is empty. Defaults to the kit's "No results." */
  emptyMessage?: string;
  /** Shown, and announced, while `loading` with nothing to list. Defaults to "Loading…". */
  loadingMessage?: string;
  /**
   * Why the options could not be loaded: a row under those still offered (or in
   * place of `emptyMessage`), announced instead of a count. For a list that has
   * choices of its own beside the ones it loads (issue #502); a picker that
   * loads everything may keep handing its failure in as `emptyMessage`.
   */
  errorMessage?: string | undefined;
  disabled?: boolean;
  loading?: boolean;
  clearable?: boolean;
  id?: string;
  name?: string;
  className?: string;
  ariaLabel?: string;
  /**
   * Ids of the elements describing the field — its help text and, while
   * `invalid`, its error message. Forwarded to `aria-describedby`.
   */
  ariaDescribedBy?: string | undefined;
  /**
   * Marks the field as failing validation: `aria-invalid` for assistive
   * technology and a destructive border. The message itself is the caller's to
   * render and to link through `ariaDescribedBy` — a border alone says nothing
   * to somebody who cannot see its colour.
   */
  invalid?: boolean;
  /** The field must be answered: `aria-required` on the input, beside the label's visual marker. */
  ariaRequired?: boolean;
  filter?: (option: ComboboxOption<T>, normalizedQuery: string) => boolean;
  renderOption?: (option: ComboboxOption<T>, state: { selected: boolean; active: boolean }) => ReactNode;
  /**
   * Fires whenever the user edits the search input (raw, undebounced).
   * Parents that own server-side search wire their debounced fetch here.
   */
  onSearchChange?: (query: string) => void;
  /**
   * When true, the internal `defaultFilter` is bypassed and `options` are
   * rendered as-is. Use together with `onSearchChange` for server-side
   * pickers — the parent is the source of truth for which options match.
   */
  manualFilter?: boolean;
  /**
   * Optional label used to render the selected option's text in the input
   * when the parent's `options` no longer contain it (common with paginated
   * server-side search — once a value is committed and the dropdown closes,
   * the matching option may scroll out of the current page). Falls back to
   * the matching option's `label`, then to the empty string.
   */
  selectedLabel?: string;
  /**
   * Whether focusing the field opens its list. Default `true`. `false` for a
   * field whose focus is given back to it — after a choice, after a chip it
   * labels is removed — where a list opened by that focus would stand over the
   * form and take the first Escape. A click, typing and the arrow keys still
   * open it.
   */
  openOnFocus?: boolean;
}

export function defaultComboboxFilter<T>(option: ComboboxOption<T>, normalizedQuery: string): boolean {
  if (normalizedQuery === '') return true;
  const haystack = `${normalize(option.label)} ${normalize(option.description ?? '')}`;
  return haystack.includes(normalizedQuery);
}

function sameValue<T>(a: T | null, b: T | null): boolean {
  return a === b;
}

function ComboboxInner<T>(
  {
    options,
    value,
    onChange,
    placeholder,
    emptyMessage,
    loadingMessage,
    errorMessage,
    disabled = false,
    loading = false,
    clearable = true,
    id,
    name,
    className,
    ariaLabel,
    ariaDescribedBy,
    invalid = false,
    ariaRequired = false,
    filter,
    renderOption,
    onSearchChange,
    manualFilter = false,
    selectedLabel,
    openOnFocus = true,
  }: ComboboxProps<T>,
  ref: React.Ref<HTMLInputElement>,
): ReactNode {
  const reactId = useId();
  const inputId = id ?? `combobox-${reactId}`;
  const listboxId = `${inputId}-listbox`;
  const t = useTranslation('core');
  const resolvedEmptyMessage = emptyMessage ?? t('common.combobox.noResults');
  const resolvedLoadingMessage = loadingMessage ?? t('common.combobox.loading');

  const selectedOption = useMemo(
    () => options.find((opt) => sameValue(opt.value, value)) ?? null,
    [options, value],
  );

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const leaveRef = useRef<() => void>(() => undefined);

  const setRefs = useCallback(
    (node: HTMLInputElement | null): void => {
      (inputRef as { current: HTMLInputElement | null }).current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) (ref as { current: HTMLInputElement | null }).current = node;
    },
    [ref],
  );

  // When the input is closed, keep its display text in sync with the selected option.
  // For server-side mode the matching option may not be in `options` anymore
  // (paginated away), so fall back to the parent-provided `selectedLabel`.
  const closedDisplay = selectedOption?.label ?? selectedLabel ?? '';
  const displayValue = open ? query : closedDisplay;

  // What can be cleared follows the value the field shows, not the options it
  // has loaded (issue #846): a server-side picker's committed value is often
  // not on the current page — somebody further down the list, or a record the
  // lookup no longer returns — yet the field still shows it through
  // `selectedLabel`, and a value that is shown must be clearable.
  const hasSelection =
    selectedOption !== null || (value !== null && value !== undefined && closedDisplay !== '');

  const filtered = useMemo(() => {
    if (manualFilter) return options;
    const normalizedQuery = normalize(query);
    const filterFn = filter ?? defaultComboboxFilter;
    return options.filter((opt) => filterFn(opt, normalizedQuery));
  }, [options, query, filter, manualFilter]);

  // Reset the highlighted row whenever the visible list changes.
  useEffect(() => {
    if (!open) return;
    const selectedIdx = filtered.findIndex((opt) => sameValue(opt.value, value));
    setActiveIndex(selectedIdx >= 0 ? selectedIdx : 0);
  }, [open, filtered, value]);

  // Close on outside pointer interactions.
  useEffect(() => {
    if (!open) return;
    const handler = (e: PointerEvent): void => {
      const target = e.target as Node | null;
      if (!containerRef.current || !target) return;
      if (containerRef.current.contains(target)) return;
      leaveRef.current();
    };
    document.addEventListener('pointerdown', handler);
    return (): void => document.removeEventListener('pointerdown', handler);
  }, [open]);

  // Keep the active option scrolled into view.
  useEffect(() => {
    if (!open) return;
    const list = listboxRef.current;
    if (!list) return;
    const el = list.querySelector<HTMLElement>(`[data-index="${activeIndex}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, open]);

  const openMenu = (): void => {
    if (disabled) return;
    if (!open) {
      // For server-side pickers, prompt the parent to load a fresh page on
      // first open. The parent's own debounce should coalesce this with any
      // subsequent keystrokes that follow immediately after.
      onSearchChange?.(query);
    }
    setOpen(true);
  };

  const closeMenu = (): void => {
    setOpen(false);
    setQuery('');
  };

  const commit = (option: ComboboxOption<T>): void => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
    setQuery('');
    inputRef.current?.blur();
  };

  /** The option the typed text names, or `null`: see the note on the component. */
  const namedOption = (leftByTab: boolean): ComboboxOption<T> | null => {
    const typed = normalize(query.trim());
    if (!open || manualFilter || typed === '') return null;
    const offered = filtered.filter((opt) => !opt.disabled);
    const exact = offered.filter((opt) => normalize(String(opt.value)) === typed || normalize(opt.label) === typed);
    if (exact.length === 1) return exact[0]!;
    return leftByTab && offered.length === 1 ? offered[0]! : null;
  };

  /** Closes the list on the way out of the field, taking the option the text names. */
  const leave = (byTab: boolean): void => {
    const named = namedOption(byTab);
    if (named) onChange(named.value);
    closeMenu();
  };
  leaveRef.current = (): void => leave(false);

  const clear = (): void => {
    onChange(null);
    setQuery('');
    inputRef.current?.focus();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (disabled) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      if (filtered.length === 0) return;
      setActiveIndex((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openMenu();
        return;
      }
      if (filtered.length === 0) return;
      setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      if (!open) return;
      e.preventDefault();
      const opt = filtered[activeIndex];
      if (opt) commit(opt);
    } else if (e.key === 'Escape') {
      if (!open) return;
      e.preventDefault();
      closeMenu();
    } else if (e.key === 'Tab') {
      leave(true);
    } else if (e.key === 'Home') {
      if (!open) return;
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === 'End') {
      if (!open) return;
      e.preventDefault();
      setActiveIndex(Math.max(0, filtered.length - 1));
    } else if (e.key === 'Backspace' && query === '' && hasSelection && clearable) {
      // Backspace on an empty input clears the current selection — common combobox affordance.
      clear();
    }
  };

  const showClear = clearable && !disabled && (hasSelection || query.length > 0);

  // The one status the open list is in, for the live region below. Empty while
  // closed: nothing is on screen to describe, and clearing it is what lets the
  // next opening be announced again.
  const statusMessage = !open
    ? ''
    : loading && filtered.length === 0
      ? resolvedLoadingMessage
      : errorMessage
        ? errorMessage
        : filtered.length === 0
          ? resolvedEmptyMessage
          : t('common.combobox.resultCount', { count: filtered.length });

  return (
    <div ref={containerRef} className={cn('relative w-full', className)}>
      <div className="relative">
        <input
          ref={setRefs}
          id={inputId}
          name={name}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && filtered[activeIndex] ? `${listboxId}-option-${activeIndex}` : undefined
          }
          aria-label={ariaLabel}
          aria-describedby={ariaDescribedBy}
          aria-invalid={invalid || undefined}
          aria-required={ariaRequired || undefined}
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={displayValue}
          placeholder={placeholder}
          onChange={(e): void => {
            const next = e.target.value;
            setQuery(next);
            if (!open) setOpen(true);
            onSearchChange?.(next);
          }}
          onFocus={openOnFocus ? openMenu : undefined}
          onClick={openMenu}
          onBlur={(e): void => {
            // Focus moving on — Tab, or a click that lands on another field —
            // closes the listbox. Options and the clear button keep focus in
            // the input (`preventDefault` on mousedown), so they never get
            // here; without this a form tabbed through left every listbox it
            // had passed standing open over the fields below.
            if (containerRef.current?.contains(e.relatedTarget)) return;
            leave(false);
          }}
          onKeyDown={onKeyDown}
          className={cn(
            'flex h-9 w-full rounded-md border border-input bg-transparent pl-3 pr-16 py-1 text-sm shadow-sm transition-colors',
            'placeholder:text-muted-foreground',
            'focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            'disabled:cursor-not-allowed disabled:opacity-50',
            invalid ? 'border-destructive' : '',
          )}
        />
        <div className="absolute inset-y-0 right-0 flex items-center gap-1 pr-2">
          {loading ? (
            <Loader2 className="size-4 animate-spin text-muted-foreground" aria-hidden="true" />
          ) : null}
          {showClear ? (
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(e): void => e.preventDefault()}
              onClick={clear}
              aria-label={t('common.combobox.clearSelection')}
              className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : null}
          <ChevronDown
            className={cn(
              'size-4 text-muted-foreground transition-transform',
              open ? 'rotate-180' : 'rotate-0',
            )}
            aria-hidden="true"
          />
        </div>
      </div>

      <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {statusMessage}
      </span>

      {open ? (
        <ul
          ref={listboxRef}
          id={listboxId}
          role="listbox"
          className={cn(
            'absolute z-50 mt-1 max-h-60 w-full overflow-y-auto rounded-md border border-input bg-background p-1 text-sm shadow-md',
          )}
        >
          {loading && filtered.length === 0 ? (
            <li className="px-2 py-1.5 text-muted-foreground" aria-disabled="true">
              {resolvedLoadingMessage}
            </li>
          ) : filtered.length === 0 && !errorMessage ? (
            <li className="px-2 py-1.5 text-muted-foreground" aria-disabled="true">
              {resolvedEmptyMessage}
            </li>
          ) : (
            filtered.map((opt, idx) => {
              const selected = sameValue(opt.value, value);
              const active = idx === activeIndex;
              const optionId = `${listboxId}-option-${idx}`;
              return (
                <li
                  key={optionId}
                  id={optionId}
                  role="option"
                  data-index={idx}
                  data-value={String(opt.value)}
                  aria-selected={selected}
                  aria-disabled={opt.disabled || undefined}
                  onMouseDown={(e): void => e.preventDefault()}
                  onMouseEnter={(): void => setActiveIndex(idx)}
                  onClick={(): void => commit(opt)}
                  className={cn(
                    'flex cursor-pointer items-start justify-between gap-2 rounded-sm px-2 py-1.5',
                    active && !opt.disabled ? 'bg-accent text-accent-foreground' : '',
                    opt.disabled ? 'cursor-not-allowed opacity-50' : '',
                  )}
                >
                  {renderOption ? (
                    renderOption(opt, { selected, active })
                  ) : (
                    <div className="min-w-0 flex-1">
                      <div className="truncate">{opt.label}</div>
                      {opt.description ? (
                        <div className="truncate text-xs text-muted-foreground">
                          {opt.description}
                        </div>
                      ) : null}
                    </div>
                  )}
                  {selected ? (
                    <Check className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
                  ) : null}
                </li>
              );
            })
          )}
          {errorMessage && !(loading && filtered.length === 0) ? (
            <li className="px-2 py-1.5 text-muted-foreground" aria-disabled="true">
              {errorMessage}
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * Generic-friendly forwardRef wrapper. The cast preserves the `<T>` parameter
 * through `forwardRef`, which otherwise erases generics on the inner component.
 */
export const Combobox = forwardRef(ComboboxInner) as <T = string>(
  props: ComboboxProps<T> & { ref?: React.Ref<HTMLInputElement> },
) => ReactNode;
