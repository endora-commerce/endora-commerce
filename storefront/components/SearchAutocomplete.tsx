'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import type { SearchSuggestItem } from '@endora-commerce/contracts';
import {
  getSuggestions,
  SearchSuggestError,
  type SuggestResponse,
} from '../lib/api/search';
import { toAbsoluteAssetUrl } from '../lib/asset-url';
import { formatMoney as formatUnitPrice } from '../lib/i18n/money';
import { linkedPrice, linkedPriceLabels } from '../lib/linked-price';
import { LocalizedAnchor } from '../lib/i18n/localized-link';

/**
 * SearchAutocomplete — feature 006 / US1 / T015.
 *
 * Progressive enhancement on top of the existing
 * `<form action="/search" method="GET">` in the page header. When the
 * browser has JS, this component owns the input value, debounces typing,
 * and renders a popup of typeahead suggestions backed by
 * `GET /api/v1/search/suggest`. When JS is absent, the component never
 * mounts, the static `<input name="q">` keeps working, and the form
 * submits to `/search?q=…` natively (Constitution VII).
 *
 * Keyboard model: Arrow up/down moves selection through the suggestions
 * and then the "see all results" row; Enter on a selected row opens it
 * (and on no selection, falls through to the form's native submit which
 * lands on `/search?q=…`); Escape closes the popup and leaves the text
 * and the focus in the input; the popup also closes when focus leaves
 * the input.
 *
 * Announced as a WAI-ARIA combobox (issue #2781): the input names the
 * listbox it controls (`aria-controls`) and, while focus stays in the
 * input, the highlighted suggestion (`aria-activedescendant`).
 *
 * The listbox holds options and nothing else (issue #2843), and each
 * option **is** a link rather than holding one: a link inside an option
 * is read out twice and is a second tab stop. Being real links, the rows
 * leave clicks, new tabs and the link menu to the browser. "Search is
 * unavailable" is not a choice, so it is a status message outside the
 * listbox, in a region that is mounted before it has anything to say.
 */

const DEBOUNCE_MS = 200;

export interface SearchAutocompleteProps {
  /** Backend base URL passed in from the server-rendered shell. */
  apiBaseUrl: string;
  /** Active locale — drives the currency/number formatting of suggestion prices. */
  locale: string;
  /** Suggestion-count default until the first response echoes the resolved value. */
  initialLimit?: number;
  /** Minimum-query-length default until the first response echoes the resolved value. */
  initialMinimumQueryLength?: number;
  /**
   * Forwarded as `X-Sales-Channel`. Required, so the layout cannot forget it: a
   * query that names no channel is answered on the system default.
   */
  salesChannelCode: string | undefined;
  /** Translated placeholder + button label (matches the server-rendered fallback). */
  placeholder: string;
  searchActionLabel: string;
  /**
   * Translated label shown in the price slot when the resolved
   * `priceDisplayMode` is `none` (price hidden for this customer).
   */
  requestQuoteLabel: string;
  /** Feature 161 (FR-026) — translated "List price" / "Your price" for a
   *  suggestion whose buyer price is below the catalogue price. */
  listPriceLabel: string;
  yourPriceLabel: string;
  /** The word "net", shown beside a suggestion's price on a store that shows gross prices, where the price is the net. */
  netLabel?: string | undefined;
  /** The word "gross", beside a suggestion's price on a store that shows gross prices only. */
  grossLabel?: string | undefined;
  /**
   * Translated "see all results" link label. Kept as a plain string so
   * the prop is serialisable across the Server → Client component
   * boundary (Next.js 15+ rejects functions as props from Server
   * Components).
   */
  seeAllResultsLabel: string;
  unavailableLabel: string;
  /**
   * When true, render the keyboard-shortcut hint (`⌘K` on macOS,
   * `Ctrl K` elsewhere) inside the search frame and bind a global
   * `Cmd/Ctrl+K` handler that focuses the input. Hydration-only —
   * the SSR markup always paints `⌘K`, and the client swaps it after
   * platform detection if needed.
   */
  showKeyboardHint?: boolean;
}

export function SearchAutocomplete(props: SearchAutocompleteProps): ReactNode {
  const [value, setValue] = useState('');
  const [response, setResponse] = useState<SuggestResponse | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const [open, setOpen] = useState(false);
  /**
   * Platform-aware keyboard hint: `⌘K` on Apple platforms, `Ctrl K`
   * elsewhere. Initial value matches the SSR-rendered `⌘K` so hydration
   * stays stable; the effect below corrects it on non-Apple platforms. Key
   * caps are not translated, and are written inside the `<kbd>` below.
   */
  const [appleKeyboard, setAppleKeyboard] = useState(true);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listboxId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const activeOptionRef = useRef<HTMLAnchorElement | null>(null);
  const optionId = (index: number): string => `${listboxId}-option-${index}`;

  const minimumQueryLength =
    response?.meta.minimumQueryLength ?? props.initialMinimumQueryLength ?? 3;

  // Debounced fetch.
  useEffect(() => {
    const trimmed = value.trim();
    if (trimmed.length < minimumQueryLength) {
      setResponse(null);
      setUnavailable(false);
      setActiveIndex(-1);
      return;
    }
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const next = await getSuggestions({
            apiBaseUrl: props.apiBaseUrl,
            q: trimmed,
            ...(props.initialLimit !== undefined ? { limit: props.initialLimit } : {}),
            salesChannelCode: props.salesChannelCode,
            signal: ac.signal,
          });
          setResponse(next);
          setUnavailable(false);
          setActiveIndex(-1);
        } catch (err) {
          if ((err as { name?: string }).name === 'AbortError') return;
          if (err instanceof SearchSuggestError && err.code === 'QUERY_TOO_SHORT') {
            // Server-side threshold disagreed with our local view (e.g. it
            // changed since the page rendered) — refresh from the response
            // metadata next time the user types.
            setResponse(null);
            setUnavailable(false);
            return;
          }
          if (err instanceof SearchSuggestError && err.status === 503) {
            setUnavailable(true);
            setResponse(null);
            return;
          }
          // Any other error: hide the popup but leave the static form working.
          setResponse(null);
          setUnavailable(false);
        }
      })();
    }, DEBOUNCE_MS);

    return (): void => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [
    value,
    minimumQueryLength,
    props.apiBaseUrl,
    props.initialLimit,
    props.salesChannelCode,
  ]);

  // Platform detection + global Cmd/Ctrl+K shortcut to focus the search.
  // Active only when the caller opted into the keyboard hint UI, since
  // a non-visible binding would surprise users (no discoverable cue).
  useEffect(() => {
    if (!props.showKeyboardHint) return undefined;
    // Browsers still expose `navigator.platform`; the newer
    // `userAgentData.platform` is Chromium-only. Fall back to UA string.
    const platform =
      typeof navigator === 'undefined'
        ? ''
        : navigator.platform || navigator.userAgent;
    const isApple = /Mac|iPhone|iPad|iPod/i.test(platform);
    setAppleKeyboard(isApple);

    function onKey(e: globalThis.KeyboardEvent): void {
      if (e.repeat) return;
      if (e.key.toLowerCase() !== 'k') return;
      const usesMeta = isApple ? e.metaKey : e.ctrlKey;
      if (!usesMeta) return;
      e.preventDefault();
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      input.select();
      setOpen(true);
    }
    document.addEventListener('keydown', onKey);
    return (): void => document.removeEventListener('keydown', onKey);
  }, [props.showKeyboardHint]);

  const showPopup = useMemo<boolean>(() => {
    return open && response !== null && response.data.length > 0;
  }, [open, response]);

  // Where each option leads: the suggested products, then "see all results".
  const targets = useMemo<readonly string[]>(
    () => [
      ...(response?.data ?? []).map((p) => `/p/${encodeURIComponent(p.slug)}`),
      `/search?q=${encodeURIComponent(value.trim())}`,
    ],
    [response, value],
  );
  const seeAllIndex = targets.length - 1;

  // The list scrolls, and focus never enters it, so nothing else brings the row into view.
  useEffect(() => {
    if (activeIndex >= 0) activeOptionRef.current?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  function onChange(e: ChangeEvent<HTMLInputElement>): void {
    setValue(e.target.value);
    setOpen(true);
    // The rows still shown answer the previous text: Enter now means the text as typed.
    setActiveIndex(-1);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Escape') {
      // A search field clears itself on Escape; the first one only closes the popup.
      if (showPopup || (open && unavailable)) e.preventDefault();
      setOpen(false);
      setActiveIndex(-1);
      return;
    }
    if (!response || response.data.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(seeAllIndex, i + 1));
      setOpen(true);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(-1, i - 1));
    } else if (e.key === 'Enter' && showPopup && activeIndex >= 0) {
      e.preventDefault();
      activeOptionRef.current?.click();
    }
  }

  /** The arrow keys are handled in the field, so that is where focus belongs. */
  const focusField = (): void => inputRef.current?.focus();

  /** Closes the popup, unless focus only moves between the field and its rows. */
  function onBlur(e: FocusEvent<HTMLElement>): void {
    if (e.relatedTarget && e.relatedTarget === inputRef.current) return;
    if (listRef.current?.contains(e.relatedTarget)) return;
    setOpen(false);
    setActiveIndex(-1);
  }

  /** What every row of the listbox carries. */
  const option = (index: number) => ({
    id: optionId(index),
    href: targets[index]!,
    tabIndex: -1,
    role: 'option' as const,
    'aria-selected': index === activeIndex,
    ref: index === activeIndex ? activeOptionRef : null,
  });
  const optionClass = (index: number): string =>
    `px-3 py-2 text-[13px] ${index === activeIndex ? 'bg-surface-alt' : 'hover:bg-surface-alt'}`;

  // The highlighted suggestion, or no attribute at all while nothing is highlighted. Read
  // before the `return`: a conditional inside the rendered tree is what check:rsc-discipline
  // reads as a render gate, and this one gates nothing.
  const activeDescendant =
    showPopup && activeIndex >= 0 ? optionId(activeIndex) : undefined;

  return (
    <div className="b2b-search-autocomplete">
      <input
        ref={inputRef}
        type="search"
        name="q"
        value={value}
        onChange={onChange}
        onFocus={(): void => setOpen(true)}
        onBlur={onBlur}
        onKeyDown={onKeyDown}
        placeholder={props.placeholder}
        role="combobox"
        aria-label={props.searchActionLabel}
        aria-autocomplete="list"
        aria-expanded={showPopup}
        aria-controls={listboxId}
        aria-activedescendant={activeDescendant}
        autoComplete="off"
      />
      {props.showKeyboardHint ? (
        <kbd className="industria-search__kbd" aria-hidden="true">
          {appleKeyboard ? <>⌘K</> : <>Ctrl K</>}
        </kbd>
      ) : null}
      <button type="submit" className="industria-search__cta">
        {props.searchActionLabel}
      </button>
      {showPopup ? (
        <div
          className="absolute left-0 right-0 top-full z-50 mt-1 max-h-[400px] overflow-auto rounded-md border border-line bg-surface py-1 shadow-lg"
          id={listboxId}
          role="listbox"
          aria-label={props.searchActionLabel}
          ref={listRef}
          // A pressed row takes the focus and gives it back on release. Refusing it, or giving
          // it back during the press, would stop the browser from dragging the link.
          onBlur={onBlur}
          onMouseUp={focusField}
          onContextMenu={focusField}
          onDragEnd={focusField}
          onMouseDown={(e): void => {
            if (!(e.target as Element).closest('a')) e.preventDefault();
          }}
        >
          {response?.data.map((p, i) => (
            <LocalizedAnchor key={p.id} {...option(i)} className={`flex items-center gap-3 ${optionClass(i)}`}>
              <span className="flex h-10 w-10 flex-none items-center justify-center overflow-hidden rounded border border-line bg-surface-alt">
                {p.primaryAssetUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={toAbsoluteAssetUrl(p.primaryAssetUrl)}
                    alt=""
                    loading="lazy"
                    className="max-h-full max-w-full object-contain"
                  />
                ) : (
                  <span
                    className="h-1/2 w-1/2 rounded-sm opacity-40 bg-[repeating-linear-gradient(45deg,var(--ink-200),var(--ink-200)_4px,transparent_4px,transparent_8px)]"
                    aria-hidden="true"
                  />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium text-fg">{p.name}</span>
                <span className="truncate font-mono text-[11px] text-muted">
                  {p.sku}
                </span>
              </span>
              <span className="flex-none whitespace-nowrap text-right">
                {renderSuggestionPrice(p, props.locale, {
                  requestQuote: props.requestQuoteLabel,
                  listPrice: props.listPriceLabel,
                  yourPrice: props.yourPriceLabel,
                  net: props.netLabel,
                  gross: props.grossLabel,
                })}
              </span>
            </LocalizedAnchor>
          ))}
          <LocalizedAnchor {...option(seeAllIndex)} className={`block font-medium text-accent-text ${optionClass(seeAllIndex)}`}>
            {props.seeAllResultsLabel}
          </LocalizedAnchor>
        </div>
      ) : null}
      <div role="status">
        {open && unavailable ? (
          <p className="absolute left-0 right-0 top-full z-50 m-0 mt-1 rounded-md border border-line bg-surface px-3 py-3 text-[13px] text-muted shadow-lg">
            {props.unavailableLabel}
          </p>
        ) : null}
      </div>
    </div>
  );
}

/**
 * Price slot for one suggestion. Honours the per-customer price-list
 * resolution the backend attaches:
 *   - `priceDisplayMode === 'none'` → the price is hidden for this customer;
 *     show the "request a quote" label instead.
 *   - a resolved sale price → show it, with the base price struck through.
 *   - otherwise → the resolved base price, falling back to the legacy
 *     `ProductSummary.price` projection when the resolver wasn't wired.
 *   - `gross_only` → every amount is the gross at the product's own VAT rate, labelled gross (issue #3195);
 *     without a rate the net, labelled net.
 *   - `both` → a suggestion has room for one price: the net, labelled net.
 *   - `listPrice` present (feature 161, FR-026) → the catalogue price above
 *     the buyer's, both labelled; whether it is present is the backend's call.
 *
 * Exported for the server-rendered tests (`test/catalog/list-price-pair.test.tsx`).
 */
export function renderSuggestionPrice(
  p: SearchSuggestItem,
  locale: string,
  labels: { requestQuote: string; listPrice: string; yourPrice: string; net?: string | undefined; gross?: string | undefined },
): ReactNode {
  const requestQuoteLabel = labels.requestQuote;
  if (p.priceDisplayMode === 'none') {
    return (
      <span className="text-[11px] font-medium text-muted">{requestQuoteLabel}</span>
    );
  }

  const words = linkedPriceLabels(p.priceDisplayMode, { net: labels.net ?? '', gross: labels.gross ?? '' });
  const shown = (money: { amount: string | number; currency: string }) => {
    const price = linkedPrice(Number(money.amount), p.vatRate, words, { unitPrice: true });
    return { text: formatMoney(price.amount, money.currency, locale), label: price.label };
  };
  const basePrice = p.basePrice ?? p.price;
  const base = basePrice ? shown(basePrice).text : null;
  const sale = p.salePrice ? shown(p.salePrice).text : null;
  const list = p.listPrice ? shown(p.listPrice).text : null;

  // One rate and one mode for the row, so every amount in it is of the same kind.
  const charged = p.salePrice ?? basePrice;
  const kind = charged ? shown(charged).label : undefined;
  const kindTag = kind ? <span className="text-[10px] font-normal text-muted"> {kind}</span> : null;

  if (sale && list) {
    // Owner ruling 2026-10-23: the list price struck through and the sale as
    // "Your price" — the buyer's regular price is not a third number.
    return (
      <span className="flex flex-col items-end leading-tight">
        <span className="font-mono text-[11px] text-muted">
          {labels.listPrice} <s>{list}</s>
        </span>
        <span className="font-mono text-[13px] font-semibold text-fg">
          <span className="text-[10px] font-normal text-muted">{labels.yourPrice}</span> {sale}
          {kindTag}
        </span>
      </span>
    );
  }
  if (sale) {
    return (
      <span className="flex flex-col items-end leading-tight">
        <span className="font-mono text-[13px] font-semibold text-fg">
          {sale}
          {kindTag}
        </span>
        {base ? (
          <span className="font-mono text-[11px] text-muted line-through">{base}</span>
        ) : null}
      </span>
    );
  }
  if (base && list) {
    return (
      <span className="flex flex-col items-end leading-tight">
        <span className="font-mono text-[11px] text-muted">
          {labels.listPrice} {list}
        </span>
        <span className="font-mono text-[13px] font-semibold text-fg">
          <span className="text-[10px] font-normal text-muted">{labels.yourPrice}</span> {base}
          {kindTag}
        </span>
      </span>
    );
  }
  if (base) {
    return (
      <span className="font-mono text-[13px] font-semibold text-fg">
        {base}
        {kindTag}
      </span>
    );
  }
  return <span className="text-[11px] font-medium text-muted">{requestQuoteLabel}</span>;
}

/** A suggestion's price is a unit price: its significant places, up to four (owner ruling of 2026-10-25). */
function formatMoney(amount: string | number, currency: string, locale: string): string {
  const value = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(value)) return '';
  return formatUnitPrice(value, currency, locale, { unitPrice: true });
}
