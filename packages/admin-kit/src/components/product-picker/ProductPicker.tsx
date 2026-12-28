import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { X } from 'lucide-react';
// `apiClient` comes through the kit's published `lib` **barrel** for the reason
// `SalesChannelPicker.tsx` records at length: `vi.mock` keys on a resolved
// module id and the `exports` map declares no deep subpath, so the barrel is
// the only spelling an admin test outside this package can name.
import { ApiError, apiClient, useAuth } from '../../lib/index.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Badge } from '../../ui/badge.js';
import { Combobox, type ComboboxOption } from '../../ui/combobox.js';
import { NoFixedPriceMarker } from '../product-browser/NoFixedPriceMarker.js';
import { productDisplayName } from '../product-browser/product-line.js';
import {
  NO_PRODUCT_IDS,
  isProductArchived,
  productSelectability,
  productSelectabilityReasonKey,
  type ProductBrowserRules,
} from '../product-browser/selectability.js';
import type { ProductBrowserItem } from '../product-browser/types.js';

/**
 * Searchable product dropdown reusable across the Admin UI.
 *
 * **Published into the kit by feature 091, batch 8.** It lived under
 * `catalog`'s admin directory and was imported by four other modules' screens
 * — `seo`, `orders` and `quote_requests` twice — each of which
 * `backend/scripts/ledgers/cross-module-imports/` recorded as a boundary
 * reach. Nothing about it was `catalog`'s: it already built its two requests
 * from the published `apiClient` and a hard-coded admin path, so the exit is
 * P2's and it needed no zone and no mechanism. `admin/src` keeps a re-export
 * shim at the old path.
 *
 * **Its four operator-visible sentences are translated, in `core`** (R-1). They
 * were English literals in the file, which is what a component nobody had to
 * translate looks like; a kit component may not read a module's namespace, so
 * they are `productPicker.*` in `_i18n`'s bundle beside `assetPicker.*`.
 *
 * - `mode="select"` picks one product; `value` is the product id (or null).
 * - `mode="multiselect"` picks many; `value` is an array of ids. Selected
 *   products render as removable chips above the picker and are hidden
 *   from the dropdown so the user can keep adding without re-opening.
 *
 * Search runs server-side against `GET /api/v1/admin/catalog/products`
 * with a 250 ms debounce; stale responses are discarded by sequence id.
 * Products that have been seen (via search results or per-id warm-up)
 * are cached locally so chip and selected-label rendering doesn't pay
 * an extra round-trip. Ids that haven't been seen yet render with a
 * short UUID placeholder until the cache fills in.
 *
 * **Feature 145 adds three optional props, all additive** (research R-5). With
 * `rules` (and `alreadyAddedIds`) every option is judged by the product browser's
 * own `productSelectability`, and one the host refuses is rendered disabled with
 * the translated reason as its description — shown, never hidden (FR-009).
 * `onPickProduct` hands the host the whole summary of the picked option, so a new
 * line can show name and SKU without a second request. Passing `rules` also opts
 * in to the `catalog:read` gate (contract B12): only then is the picker disabled,
 * with `productBrowser.trigger.noPermission` as its hint, for an operator without
 * that code. A consumer passing none of these renders exactly as before and reads
 * no session at all — which is why the gate is a separate component rather than a
 * conditional hook.
 *
 * **`specs/202-product-visibility-rules/` adds three more, all additive.** With
 * `showNoFixedPriceMarker` an option whose row the list answered with `noFixedPrice: true`
 * carries the kit's "no fixed price" marker under its SKU — only the quote screens ask for it
 * (FR-043, RQ-2: never order create), and without the prop the options render as before.
 * `invalid` and `ariaDescribedBy` let a host tie a mark on the line the picker belongs to (a
 * refused quote line) to the field, as `aria-invalid` and `aria-describedby`.
 *
 * **Issue #943 adds `knownLabels`, optional and additive.** The labels the host already holds, by
 * product id: a selected id named there is shown with that label and never looked up, so a screen
 * with a picker per line (a quote's edit form, 1,000 lines) does not ask the catalogue once per
 * line for names it read with the record. A product the picker has seen in a search wins over it;
 * a selected id it does not name is looked up exactly as before. Without the prop nothing changes.
 */

type AdminProductSummary = ProductBrowserItem;

function productToOption(p: AdminProductSummary): ComboboxOption<string> {
  const statusSuffix = p.status === 'active' ? '' : ` · ${p.status}`;
  return {
    value: p.id,
    label: productDisplayName(p),
    description: `${p.sku}${statusSuffix}`,
  };
}

interface CommonProductPickerProps {
  /**
   * The host's selectability rules. Refused options are shown disabled with their
   * reason, and passing this opts in to the `catalog:read` gate.
   */
  rules?: ProductBrowserRules | undefined;
  /** Products already on the host; judged through `productSelectability`. */
  alreadyAddedIds?: readonly string[] | undefined;
  /** Receives the full summary of the picked option (`select` and `multiselect`). */
  onPickProduct?: ((item: ProductBrowserItem) => void) | undefined;
  excludeIds?: string[] | undefined;
  includeArchived?: boolean | undefined;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  id?: string | undefined;
  ariaLabel?: string | undefined;
  pageSize?: number | undefined;
  /** Show the "no fixed price" marker on an option whose row carries `noFixedPrice` (FR-043). */
  showNoFixedPriceMarker?: boolean | undefined;
  /** The field fails the host's check: `aria-invalid` on it. The message is the host's. */
  invalid?: boolean | undefined;
  /** Ids of the elements describing the field (the host's message), as `aria-describedby`. */
  ariaDescribedBy?: string | undefined;
  /**
   * Labels the host already holds, by product id (issue #943). A selected id named here is shown
   * with its label and not looked up; one the picker has seen in a search shows that product's.
   */
  knownLabels?: Readonly<Record<string, string>> | undefined;
}

export type ProductPickerProps =
  | (CommonProductPickerProps & {
      mode: 'select';
      value: string | null;
      onChange: (next: string | null) => void;
    })
  | (CommonProductPickerProps & {
      mode: 'multiselect';
      value: string[];
      onChange: (next: string[]) => void;
    });

const SEARCH_DEBOUNCE_MS = 250;
const STATUS_LABEL_KEY: Record<AdminProductSummary['status'], string> = {
  active: 'productBrowser.status.active',
  inactive: 'productBrowser.status.inactive',
};
const DEFAULT_PAGE_SIZE = 20;
const UUID_PREFIX_LENGTH = 8;

/** The host's label for `id`, if it names one (an own key only, never an inherited one). */
function labelOf(labels: Readonly<Record<string, string>> | undefined, id: string): string | undefined {
  return labels !== undefined && Object.prototype.hasOwnProperty.call(labels, id) ? labels[id] : undefined;
}

export function ProductPicker(props: ProductPickerProps): ReactNode {
  return props.rules !== undefined ? (
    <PermissionGatedProductPicker {...props} />
  ) : (
    <ProductPickerBody {...props} />
  );
}

/** The opt-in `catalog:read` gate; mounted only when the host passes `rules`. */
function PermissionGatedProductPicker(props: ProductPickerProps): ReactNode {
  const t = useTranslation('core');
  const { hasPermission } = useAuth();
  const hintId = useId();
  if (hasPermission('catalog:read')) return <ProductPickerBody {...props} />;
  return (
    <div className="space-y-1">
      <ProductPickerBody
        {...props}
        disabled
        ariaDescribedBy={props.ariaDescribedBy ? `${props.ariaDescribedBy} ${hintId}` : hintId}
      />
      <p id={hintId} className="text-xs text-muted-foreground">
        {t('productBrowser.trigger.noPermission')}
      </p>
    </div>
  );
}

function ProductPickerBody(props: ProductPickerProps): ReactNode {
  const {
    excludeIds,
    includeArchived = false,
    placeholder,
    disabled = false,
    id,
    ariaLabel,
    pageSize = DEFAULT_PAGE_SIZE,
    rules,
    alreadyAddedIds,
    onPickProduct,
    ariaDescribedBy,
    showNoFixedPriceMarker = false,
    invalid = false,
    knownLabels,
  } = props;

  const t = useTranslation('core');
  const resolvedPlaceholder = placeholder ?? t('productPicker.searchPlaceholder');

  const [productCache, setProductCache] = useState<Map<string, AdminProductSummary>>(
    () => new Map(),
  );
  const [options, setOptions] = useState<ComboboxOption<string>[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const valueKey =
    props.mode === 'select' ? props.value ?? '' : props.value.join(',');

  const excludeSet = useMemo(() => {
    const set = new Set<string>(excludeIds ?? []);
    if (props.mode === 'multiselect') for (const v of props.value) set.add(v);
    return set;
  }, [excludeIds, props.mode, valueKey]);

  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchSeqRef = useRef(0);
  useEffect(
    () => (): void => {
      if (searchTimerRef.current !== null) clearTimeout(searchTimerRef.current);
    },
    [],
  );

  const runSearch = useCallback(
    async (query: string, seq: number): Promise<void> => {
      setSearching(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('page', '0');
        params.set('pageSize', String(pageSize));
        if (includeArchived) params.set('includeArchived', '1');
        const trimmed = query.trim();
        if (trimmed.length > 0) params.set('q', trimmed);
        const res = await apiClient.get<{ data: AdminProductSummary[] }>(
          `/api/v1/admin/catalog/products?${params.toString()}`,
        );
        if (seq !== searchSeqRef.current) return;
        setProductCache((prev) => {
          const next = new Map(prev);
          for (const p of res.data) next.set(p.id, p);
          return next;
        });
        setOptions(res.data.map(productToOption));
      } catch (err) {
        if (seq !== searchSeqRef.current) return;
        setError(err instanceof ApiError ? err.envelope.error.message : t('productPicker.searchFailed'));
        setOptions([]);
      } finally {
        if (seq === searchSeqRef.current) setSearching(false);
      }
    },
    [includeArchived, pageSize, t],
  );

  const handleSearchChange = useCallback(
    (query: string): void => {
      if (searchTimerRef.current !== null) clearTimeout(searchTimerRef.current);
      const seq = ++searchSeqRef.current;
      searchTimerRef.current = setTimeout(() => {
        void runSearch(query, seq);
      }, SEARCH_DEBOUNCE_MS);
    },
    [runSearch],
  );

  // Warm the cache for ids in `value` that the user hasn't searched yet —
  // common when the picker is mounted with an existing selection.
  //
  // An id is never marked "done" before its answer arrives (feature 146, T099).
  // It used to be: under `<StrictMode>` the first effect run marked the id, its
  // simulated cleanup discarded the answer, and the second run saw nothing
  // missing — so a preselected product stayed blank until a search loaded it.
  // Instead the request in flight is kept per id and every effect run awaits
  // it, applying the answer only while that run is still current. The second
  // StrictMode run, and the rerun every search result triggers through the
  // `productCache` dependency, re-await the same request rather than firing a
  // new one. Only a failed lookup is remembered, so it is not re-asked on every
  // rerun.
  const inFlightRef = useRef<Map<string, Promise<AdminProductSummary | null>>>(new Map());
  const failedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const valueIds =
      props.mode === 'select' ? (props.value ? [props.value] : []) : props.value;
    const missing = valueIds.filter(
      (vid) => !productCache.has(vid) && !failedRef.current.has(vid) && labelOf(knownLabels, vid) === undefined,
    );
    if (missing.length === 0) return;
    const lookups = missing.map((vid) => {
      const pending = inFlightRef.current.get(vid);
      if (pending) return pending;
      const lookup = apiClient
        .get<{ data: AdminProductSummary }>(`/api/v1/admin/catalog/products/${vid}`)
        .then(
          (res): AdminProductSummary => res.data,
          (): null => {
            failedRef.current.add(vid);
            return null;
          },
        )
        .finally(() => {
          inFlightRef.current.delete(vid);
        });
      inFlightRef.current.set(vid, lookup);
      return lookup;
    });
    let alive = true;
    void Promise.all(lookups).then((found) => {
      if (!alive) return;
      const products = found.filter((p): p is AdminProductSummary => p !== null);
      if (products.length === 0) return;
      setProductCache((prev) => {
        const next = new Map(prev);
        for (const p of products) next.set(p.id, p);
        return next;
      });
    });
    return (): void => {
      alive = false;
    };
  }, [valueKey, props.mode, productCache, knownLabels]);

  const alreadyAddedSet = useMemo(
    () => (alreadyAddedIds ? new Set<string>(alreadyAddedIds) : NO_PRODUCT_IDS),
    [alreadyAddedIds],
  );

  const visibleOptions = useMemo(() => {
    const kept = options.filter((opt) => !excludeSet.has(opt.value));
    if (rules === undefined) return kept;
    // With host rules, a refused product stays in the list, disabled, with the
    // reason where the raw status suffix used to be (FR-009, FR-020).
    return kept.map((opt): ComboboxOption<string> => {
      const product = productCache.get(opt.value);
      if (!product) return opt;
      const verdict = productSelectability(product, rules, {
        alreadyAddedIds: alreadyAddedSet,
        selectedIds: NO_PRODUCT_IDS,
        max: Number.POSITIVE_INFINITY,
      });
      if (!verdict.selectable) {
        return {
          ...opt,
          disabled: true,
          description: `${product.sku} · ${t(productSelectabilityReasonKey(verdict.reason, rules))}`,
        };
      }
      const statusSuffix =
        product.status === 'active' ? '' : ` · ${t(STATUS_LABEL_KEY[product.status])}`;
      // Archived is its own fact beside the status.
      const archivedSuffix = isProductArchived(product) ? ` · ${t('productBrowser.status.archived')}` : '';
      return { ...opt, description: `${product.sku}${statusSuffix}${archivedSuffix}` };
    });
  }, [options, excludeSet, rules, productCache, alreadyAddedSet, t]);

  const pick = (id: string | null): void => {
    if (id === null || !onPickProduct) return;
    const product = productCache.get(id);
    if (product) onPickProduct(product);
  };

  const emptyMessage =
    error ?? (searching ? t('productPicker.searching') : t('productPicker.empty'));

  // Only a host that asks gets a custom option: every other picker keeps the Combobox's own.
  const renderOption = useMemo(
    () =>
      showNoFixedPriceMarker
        ? (option: ComboboxOption<string>): ReactNode => (
            <div className="min-w-0 flex-1">
              <div className="truncate">{option.label}</div>
              {option.description ? (
                <div className="truncate text-xs text-muted-foreground">{option.description}</div>
              ) : null}
              {productCache.get(option.value)?.noFixedPrice === true ? <NoFixedPriceMarker className="mt-1" /> : null}
            </div>
          )
        : undefined,
    [showNoFixedPriceMarker, productCache],
  );

  // exactOptionalPropertyTypes: only forward `id`/`ariaLabel` when defined.
  const optionalProps = {
    ...(id !== undefined ? { id } : {}),
    ...(ariaLabel !== undefined ? { ariaLabel } : {}),
    ...(ariaDescribedBy !== undefined ? { ariaDescribedBy } : {}),
    ...(renderOption !== undefined ? { renderOption } : {}),
    ...(invalid ? { invalid } : {}),
  };

  if (props.mode === 'select') {
    const selectedProduct = props.value ? productCache.get(props.value) ?? null : null;
    return (
      <Combobox<string>
        {...optionalProps}
        options={visibleOptions}
        value={props.value}
        selectedLabel={
          selectedProduct
            ? productDisplayName(selectedProduct)
            : (props.value ? labelOf(knownLabels, props.value) : undefined) ?? ''
        }
        onChange={(next): void => {
          props.onChange(next);
          pick(next);
        }}
        onSearchChange={handleSearchChange}
        manualFilter
        loading={searching}
        placeholder={resolvedPlaceholder}
        disabled={disabled}
        emptyMessage={emptyMessage}
      />
    );
  }

  const selectedIds = props.value;
  return (
    <div className="space-y-2">
      {selectedIds.length > 0 ? (
        <div className="flex flex-wrap gap-1.5" role="list">
          {selectedIds.map((sid) => {
            const p = productCache.get(sid);
            const label = p
              ? productDisplayName(p)
              : labelOf(knownLabels, sid) ?? `${sid.slice(0, UUID_PREFIX_LENGTH)}…`;
            return (
              <Badge
                key={sid}
                variant="secondary"
                className="gap-1 pl-2 pr-1 font-normal"
                role="listitem"
              >
                <span className="max-w-[18rem] truncate">{label}</span>
                {p?.sku ? (
                  <span className="font-mono text-[10px] text-muted-foreground">{p.sku}</span>
                ) : null}
                <button
                  type="button"
                  className="rounded-sm p-0.5 text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={(): void =>
                    props.onChange(selectedIds.filter((existing) => existing !== sid))
                  }
                  aria-label={t('productPicker.remove', { label })}
                  disabled={disabled}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </Badge>
            );
          })}
        </div>
      ) : null}
      <Combobox<string>
        {...optionalProps}
        options={visibleOptions}
        value={null}
        onChange={(next): void => {
          if (next === null) return;
          if (selectedIds.includes(next)) return;
          props.onChange([...selectedIds, next]);
          pick(next);
        }}
        onSearchChange={handleSearchChange}
        manualFilter
        loading={searching}
        clearable={false}
        placeholder={resolvedPlaceholder}
        disabled={disabled}
        emptyMessage={emptyMessage}
      />
    </div>
  );
}
