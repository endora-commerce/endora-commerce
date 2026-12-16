import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Package, X } from 'lucide-react';
import { ADMIN_PRODUCT_SELECTION_MAX, productTypeSchema } from '@endora-commerce/contracts';
import { usePageSizePreference } from '../../lib/index.js';
import type { PageSizeOption } from '../../lib/page-size-options.js';
import { cn } from '../../lib/utils.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Badge, type BadgeProps } from '../../ui/badge.js';
import { Button } from '../../ui/button.js';
import { Checkbox } from '../../ui/checkbox.js';
import { EmptyState } from '../../ui/empty-state.js';
import { Input } from '../../ui/input.js';
import { TabPanel, Tabs, type TabItem } from '../../ui/tabs.js';
import { PaginationFooter } from '../PaginationFooter.js';
import { COARSE_POINTER_ICON_HIT_AREA } from '../RowActionMenu.js';
import { ListToolbarSearch } from '../list-toolbar/ListToolbar.js';
import { ResponsiveTable, type ResponsiveColumn } from '../ResponsiveTable.js';
import { useFocusTrap } from '../hooks/useFocusTrap.js';
import {
  fetchProductBrowserPage,
  refusedAttributeFilterKey,
  type ProductBrowserCounts,
  type ProductBrowserStatusFilter,
} from './product-browser-api.js';
import { AttributeFilterBar, attributeFilterQuery, type ProductBrowserAttributeFilter } from './AttributeFilterBar.js';
import { NoFixedPriceMarker } from './NoFixedPriceMarker.js';
import { parsePositiveInt, productDisplayName } from './product-line.js';
import {
  NO_PRODUCT_IDS,
  isProductArchived,
  productSelectability,
  productSelectabilityReasonKey,
  type ProductBrowserRules,
} from './selectability.js';
import type {
  ProductBrowserItem,
  ProductBrowserPick,
  ProductBrowserStatus,
  ProductBrowserType,
} from './types.js';

/**
 * The shared product browser (feature 145, contract `product-browser-component.md`).
 *
 * A wide side drawer over the host screen that lists the catalogue in a paginated
 * table with the Products list's filters — status tabs with counts, a type chip,
 * a debounced search — and keeps a multi-page selection until the operator adds or
 * cancels. Composed from the design system's own parts (research R-3): the
 * theme's side-drawer overlay, `useFocusTrap`, `ResponsiveTable` in
 * `table-scroll` mode, `PaginationFooter`, the kit's `Tabs` / `TabPanel` for the
 * status strip (issue #1445), `EmptyState` (issue #1448) and the toolbar's
 * `ListToolbarSearch`, on kit `Button`s (issue #1492).
 *
 * **Reviewing the selection is not a status.** "Show selected only" lists the
 * selection across every status, so while it is on no tab is selected: the
 * strip's tabs are disabled (no tab claims the view, none is a tab stop) and the
 * list is not a tab panel. The footer toggle that entered the review leaves it.
 *
 * **The host owns `open`.** The dialog never closes itself: a host appending lines
 * locally sets `open` to `false` inside `onConfirm`; a host whose confirm is a
 * server write returns a promise and closes once it resolves. While that promise is
 * pending the dialog disables Add, Cancel, Esc and the scrim; when it rejects, the
 * dialog stays open with the selection kept and offers **Retry**, which re-sends
 * the same items (FR-010).
 *
 * **The page size is read, never written.** It is seeded from the Products list's
 * `catalog-products` preference, and a change inside the picker lives in this
 * session only, so using the picker does not move the Products list (contract B4).
 *
 * **Opt-in capabilities** (`specs/208-quote-line-editing/`, research R-9). Without them the
 * dialog is exactly the one the order and price-list screens use:
 * - `quantities` — every selected row, and the selection view that replaces *Show selected
 *   only*, carries a whole-number quantity (default 1). `onConfirm` then receives
 *   `ProductBrowserPick[]` (`ProductBrowserQuantityDialogProps`), in pick order; an invalid
 *   quantity refuses the confirm, naming the products, and keeps the selection. Below `sm` the
 *   drawer takes the whole screen.
 * - `alreadyAddedSelectable` — a row in `alreadyAddedIds` keeps a marker and stays selectable.
 * - `attributeFilters` — a filter bar on the attributes the catalogue marks filterable,
 *   product- and variant-level, sent as `filter[attr.<key>]` and kept across pages. It needs
 *   the catalog release whose admin product list accepts that filter.
 */
export interface ProductBrowserDialogProps {
  open: boolean;
  rules: ProductBrowserRules;
  alreadyAddedIds: readonly string[];
  /** Title of the drawer, resolved by the host. Defaults to `productBrowser.title.default`. */
  title?: string | undefined;
  /**
   * Called with the selection in selection order. Return a promise to make the confirm
   * a server write (pending → resolve, or reject → Retry); return nothing for a local
   * append.
   */
  onConfirm: (items: ProductBrowserItem[]) => void | Promise<void>;
  onCancel: () => void;
  /** Message for a failed confirm, instead of the generic `productBrowser.state.confirmError`. */
  confirmErrorMessage?: ((error: unknown) => string) | undefined;
  /**
   * `specs/202-product-visibility-rules/` (FR-043) — show the "no fixed price" marker in the
   * product cell of a row the list answered with `noFixedPrice: true`. Only the quote screens
   * ask for it (RQ-2: never order create). It refuses nothing.
   */
  showNoFixedPriceMarker?: boolean | undefined;
  /** `specs/208-quote-line-editing/` (FR-012) — see `ProductBrowserQuantityDialogProps`. */
  quantities?: false | undefined;
  /**
   * `specs/208-quote-line-editing/` (FR-016) — a row in `alreadyAddedIds` is marked
   * (`productBrowser.alreadyAddedMarker`) but stays selectable, so confirming it adds a further
   * line. Off: such a row is refused with the `alreadyAdded` reason, as before.
   */
  alreadyAddedSelectable?: boolean | undefined;
  /**
   * `specs/208-quote-line-editing/` (FR-011) — the attribute filter bar (`AttributeFilterBar`):
   * filterable attributes in a *Product* and a *Variant* group, AND-ed with the search, the
   * status tab and the type. A 400 `FILTER_NOT_ALLOWED` is shown without blocking the list.
   */
  attributeFilters?: boolean | undefined;
}

/**
 * `specs/208-quote-line-editing/` (FR-012 – FR-014) — the dialog with quantities: each pick
 * carries a whole quantity of at least 1, and `onConfirm` receives them in pick order.
 */
export interface ProductBrowserQuantityDialogProps extends Omit<ProductBrowserDialogProps, 'onConfirm' | 'quantities'> {
  quantities: true;
  onConfirm: (items: ProductBrowserPick[]) => void | Promise<void>;
}

type AnyProductBrowserDialogProps = ProductBrowserDialogProps | ProductBrowserQuantityDialogProps;

export function ProductBrowserDialog(props: AnyProductBrowserDialogProps): ReactNode {
  // Mounting the session only while open gives every opening a fresh selection,
  // filter and page (Cancel discards the selection, FR-007), and unmounting it is
  // what hands focus back to the trigger through `useFocusTrap`'s cleanup.
  if (!props.open) return null;
  return <ProductBrowserSession {...props} />;
}

const SEARCH_DEBOUNCE_MS = 250;
const TYPES: readonly ProductBrowserType[] = productTypeSchema.options;
// The Products list's tabs: three over products that
// are not archived, then Archived on its own axis.
const STATUS_TABS: readonly ProductBrowserStatusFilter[] = ['all', 'active', 'inactive', 'archived'];

const TAB_LABEL_KEY: Record<ProductBrowserStatusFilter, string> = {
  all: 'productBrowser.tab.all',
  active: 'productBrowser.tab.active',
  inactive: 'productBrowser.tab.inactive',
  archived: 'productBrowser.tab.archived',
};
/** What an unfiltered tab with no rows says — the catalogue, or the status, has none. */
const EMPTY_TAB_KEY: Record<ProductBrowserStatusFilter, string> = {
  all: 'productBrowser.state.emptyTab.all',
  active: 'productBrowser.state.emptyTab.active',
  inactive: 'productBrowser.state.emptyTab.inactive',
  archived: 'productBrowser.state.emptyTab.archived',
};
const STATUS_LABEL_KEY: Record<ProductBrowserStatus, string> = {
  active: 'productBrowser.status.active',
  inactive: 'productBrowser.status.inactive',
};
const STATUS_BADGE_VARIANT: Record<ProductBrowserStatus, BadgeProps['variant']> = {
  active: 'success',
  inactive: 'outline',
};
const TYPE_LABEL_KEY: Record<ProductBrowserType, string> = {
  simple: 'productBrowser.type.simple',
  configurable: 'productBrowser.type.configurable',
  grouped: 'productBrowser.type.grouped',
  bundle: 'productBrowser.type.bundle',
  virtual: 'productBrowser.type.virtual',
};

type ConfirmState =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'failed'; error: unknown; items: ProductBrowserItem[] };

function ProductBrowserSession(props: AnyProductBrowserDialogProps): ReactNode {
  const { rules, onCancel, confirmErrorMessage, showNoFixedPriceMarker = false } = props;
  const withQuantities = props.quantities === true;
  const alreadyAddedSelectable = props.alreadyAddedSelectable === true;
  const t = useTranslation('core');
  const { tPlural } = useTranslationContext();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const countId = `${baseId}-count`;
  const quantityErrorId = `${baseId}-quantity-error`;
  const tabsId = `${baseId}-status`;

  // Read-only: `setPageSize` is deliberately never taken (contract B4).
  const { pageSize: preferredPageSize } = usePageSizePreference('catalog-products');

  const [status, setStatus] = useState<ProductBrowserStatusFilter>(rules.initialStatus);
  const [type, setType] = useState<ProductBrowserType | null>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [attrFilters, setAttrFilters] = useState<readonly ProductBrowserAttributeFilter[]>([]);
  // The key the last list request refused (`FILTER_NOT_ALLOWED`); `''` when it named none.
  const [refusedFilterKey, setRefusedFilterKey] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<PageSizeOption>(preferredPageSize);
  const [view, setView] = useState<'all' | 'selectedOnly'>('all');
  const [selection, setSelection] = useState<ReadonlyMap<string, ProductBrowserItem>>(
    () => new Map(),
  );
  // Raw quantity text per selected id (`quantities` only); an id without an entry reads "1".
  const [quantityText, setQuantityText] = useState<ReadonlyMap<string, string>>(() => new Map());
  // Set by a refused confirm; the errors then follow the fields until every quantity is valid.
  const [quantityErrorsShown, setQuantityErrorsShown] = useState(false);
  const [rows, setRows] = useState<ProductBrowserItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<ProductBrowserCounts>({
    all: 0,
    active: 0,
    inactive: 0,
    archived: 0,
  });
  // A host that refuses archived products is not offered a tab of rows it cannot
  // tick (Hick's law); every other host can browse them.
  const tabs = useMemo(
    () => (rules.blockArchived ? STATUS_TABS.filter((tab) => tab !== 'archived') : STATUS_TABS),
    [rules.blockArchived],
  );
  const [load, setLoad] = useState<'loading' | 'ready' | 'error'>('loading');
  const [reloadToken, setReloadToken] = useState(0);
  const [confirm, setConfirm] = useState<ConfirmState>({ kind: 'idle' });

  const containerRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  // Set in setup as well as cleared in cleanup: StrictMode's dev double-mount runs
  // the cleanup once before the setup runs again, and a ref only cleared would stay
  // `false` for the life of the session and drop every confirm result.
  const aliveRef = useRef(false);
  useEffect(() => {
    aliveRef.current = true;
    return (): void => {
      aliveRef.current = false;
    };
  }, []);

  // Trap first, so the element it restores focus to on close is the trigger; then
  // move focus to the search field, the operator's most likely first action.
  useFocusTrap(containerRef, true);
  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  // Debounced search; a settled query starts again from the first page.
  useEffect(() => {
    if (query === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(query);
      setPage(0);
    }, SEARCH_DEBOUNCE_MS);
    return (): void => window.clearTimeout(timer);
  }, [query, debouncedQuery]);

  // One request per filter/page state; a response that is not the latest is dropped —
  // the effect's own cleanup marks it superseded (or unmounted).
  // A string, so an equal filter set does not ask again.
  const attributeFilterKey = useMemo(() => JSON.stringify(attributeFilterQuery(attrFilters)), [attrFilters]);
  useEffect(() => {
    let cancelled = false;
    setLoad('loading');
    const attributeFilters = JSON.parse(attributeFilterKey) as Record<string, string[]>;
    fetchProductBrowserPage({
      page,
      pageSize,
      status,
      type,
      q: debouncedQuery,
      ...(Object.keys(attributeFilters).length > 0 ? { attributeFilters } : {}),
    }).then(
      (result) => {
        if (cancelled) return;
        setRows(result.rows);
        setTotal(result.total);
        setCounts(result.counts);
        setRefusedFilterKey(null);
        setLoad('ready');
      },
      (error: unknown) => {
        if (cancelled) return;
        // A refused attribute filter is not a failed list: the last answer stays on screen
        // with the selection, and the bar names the filter to remove.
        const refused = refusedAttributeFilterKey(error);
        if (refused !== null) {
          setRefusedFilterKey(refused);
          setLoad('ready');
          return;
        }
        setLoad('error');
      },
    );
    return (): void => {
      cancelled = true;
    };
  }, [page, pageSize, status, type, debouncedQuery, attributeFilterKey, reloadToken]);

  const alreadyAdded = useMemo(() => new Set(props.alreadyAddedIds), [props.alreadyAddedIds]);
  const selectedIds = useMemo(() => new Set(selection.keys()), [selection]);
  const max = ADMIN_PRODUCT_SELECTION_MAX;
  const pending = confirm.kind === 'pending';

  const selectabilityOf = useCallback(
    (row: ProductBrowserItem) =>
      productSelectability(row, rules, { alreadyAddedIds: alreadyAdded, selectedIds, max, alreadyAddedSelectable }),
    [rules, alreadyAdded, selectedIds, max, alreadyAddedSelectable],
  );

  const toggleRow = useCallback((row: ProductBrowserItem): void => {
    setSelection((prev) => {
      const next = new Map(prev);
      if (next.has(row.id)) next.delete(row.id);
      else if (next.size < max) next.set(row.id, row);
      return next;
    });
  }, [max]);

  // A product taken out of the selection forgets its quantity: ticked again, it starts at 1.
  useEffect(() => {
    setQuantityText((prev) => {
      if ([...prev.keys()].every((id) => selection.has(id))) return prev;
      return new Map([...prev].filter(([id]) => selection.has(id)));
    });
  }, [selection]);

  const quantityOf = useCallback((id: string): string => quantityText.get(id) ?? '1', [quantityText]);
  const invalidPicks = useMemo(
    () =>
      withQuantities ? [...selection.values()].filter((row) => parsePositiveInt(quantityOf(row.id)) === null) : [],
    [withQuantities, selection, quantityOf],
  );
  const showQuantityErrors = quantityErrorsShown && invalidPicks.length > 0;

  const removeFromSelection = (row: ProductBrowserItem): void => {
    setSelection((prev) => {
      const next = new Map(prev);
      next.delete(row.id);
      return next;
    });
  };

  // An emptied "selected only" view has nothing to review; go back to the list
  // rather than show the no-match sentence, which would be untrue there.
  useEffect(() => {
    if (view === 'selectedOnly' && selection.size === 0) setView('all');
  }, [view, selection]);

  const shownRows = useMemo(
    () => (view === 'selectedOnly' ? [...selection.values()] : rows),
    [view, selection, rows],
  );

  // The header checkbox works over the rows of this page that the host's rules allow,
  // never the whole filter result (FR-008: no "select all N matching").
  const pageCandidates = useMemo(
    () =>
      shownRows.filter(
        (row) =>
          productSelectability(row, rules, {
            alreadyAddedIds: alreadyAdded,
            selectedIds: NO_PRODUCT_IDS,
            max: Number.POSITIVE_INFINITY,
            alreadyAddedSelectable,
          }).selectable,
      ),
    [shownRows, rules, alreadyAdded, alreadyAddedSelectable],
  );
  const pageSelectedCount = pageCandidates.filter((row) => selection.has(row.id)).length;
  const pageAllSelected = pageCandidates.length > 0 && pageSelectedCount === pageCandidates.length;
  const pageSomeSelected = pageSelectedCount > 0 && !pageAllSelected;

  const togglePage = (): void => {
    setSelection((prev) => {
      const next = new Map(prev);
      if (pageAllSelected) {
        for (const row of pageCandidates) next.delete(row.id);
        return next;
      }
      for (const row of pageCandidates) {
        if (next.size >= max) break;
        if (!next.has(row.id)) next.set(row.id, row);
      }
      return next;
    });
  };

  const headerCheckboxRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (headerCheckboxRef.current) headerCheckboxRef.current.indeterminate = pageSomeSelected;
  }, [pageSomeSelected]);

  const runConfirm = (items: ProductBrowserItem[]): void => {
    let result: void | Promise<void>;
    try {
      // `items` are picks when quantities are on: `confirmSelection` built them.
      result = props.quantities === true ? props.onConfirm(items as ProductBrowserPick[]) : props.onConfirm(items);
    } catch (error) {
      setConfirm({ kind: 'failed', error, items });
      return;
    }
    if (result && typeof (result as Promise<void>).then === 'function') {
      setConfirm({ kind: 'pending' });
      (result as Promise<void>).then(
        () => {
          if (aliveRef.current) setConfirm({ kind: 'idle' });
        },
        (error: unknown) => {
          if (aliveRef.current) setConfirm({ kind: 'failed', error, items });
        },
      );
    }
  };

  const confirmSelection = (): void => {
    const picked = [...selection.values()];
    if (!withQuantities) {
      runConfirm(picked);
      return;
    }
    if (invalidPicks.length > 0) {
      setQuantityErrorsShown(true);
      return;
    }
    setQuantityErrorsShown(false);
    runConfirm(picked.map((row): ProductBrowserPick => ({ ...row, quantity: parsePositiveInt(quantityOf(row.id)) ?? 1 })));
  };

  const cancel = (): void => {
    if (pending) return;
    onCancel();
  };

  const changeStatus = (next: ProductBrowserStatusFilter): void => {
    setStatus(next);
    setPage(0);
    setView('all');
  };

  // The tab is the view, not a filter, and the selection is neither: only the
  // search and the type are cleared.
  const clearFilters = (): void => {
    setQuery('');
    setDebouncedQuery('');
    setType(null);
    setAttrFilters([]);
    setPage(0);
    setView('all');
  };

  const cycleType = (): void => {
    const idx = type === null ? -1 : TYPES.indexOf(type);
    const next = idx + 1 >= TYPES.length ? null : (TYPES[idx + 1] ?? null);
    setType(next);
    setPage(0);
    setView('all');
  };

  const columns: ResponsiveColumn<ProductBrowserItem>[] = [
    {
      id: 'select',
      className: 'w-[1%]',
      header: (
        <Checkbox
          ref={headerCheckboxRef}
          aria-label={t('productBrowser.selectPage')}
          checked={pageAllSelected}
          disabled={pageCandidates.length === 0 || pending}
          onChange={togglePage}
        />
      ),
      render: (row): ReactNode => {
        const verdict = selectabilityOf(row);
        const reasonId = `${baseId}-reason-${row.id}`;
        return (
          <Checkbox
            aria-label={t('productBrowser.selectRow', { name: productDisplayName(row) })}
            aria-describedby={verdict.selectable ? undefined : reasonId}
            checked={selection.has(row.id)}
            disabled={!verdict.selectable || pending}
            onChange={(): void => toggleRow(row)}
          />
        );
      },
    },
    {
      id: 'product',
      primary: true,
      header: t('productBrowser.column.product'),
      render: (row): ReactNode => {
        const verdict = selectabilityOf(row);
        const name = productDisplayName(row);
        return (
          <div className="min-w-0 max-w-[22rem]">
            <div className="truncate font-medium" title={name}>
              {name}
            </div>
            {showNoFixedPriceMarker && row.noFixedPrice === true ? <NoFixedPriceMarker className="mt-1" /> : null}
            {verdict.selectable && verdict.alreadyAdded === true ? (
              <Badge variant="outline" className="mt-1 whitespace-normal">
                {t('productBrowser.alreadyAddedMarker')}
              </Badge>
            ) : null}
            {verdict.selectable ? null : (
              <div id={`${baseId}-reason-${row.id}`} className="text-xs text-muted-foreground">
                {t(productSelectabilityReasonKey(verdict.reason, rules))}
              </div>
            )}
          </div>
        );
      },
    },
    {
      id: 'sku',
      header: t('productBrowser.column.sku'),
      render: (row): ReactNode => <span className="font-mono text-xs">{row.sku}</span>,
    },
    {
      id: 'status',
      header: t('productBrowser.column.status'),
      // Archived is shown beside the status, never instead of it: the two are
      // independent. While archived the status drops to a neutral outline so the
      // Archived pill — the catalogue's own `b2b-badge--warn` look — is the one
      // coloured mark, as on the Products list and the editor.
      render: (row): ReactNode => {
        const archived = isProductArchived(row);
        return (
          <span className="inline-flex flex-wrap gap-1">
            <Badge variant={archived ? 'outline' : STATUS_BADGE_VARIANT[row.status]}>
              {t(STATUS_LABEL_KEY[row.status])}
            </Badge>
            {archived ? (
              <span className="b2b-badge b2b-badge--warn">{t('productBrowser.status.archived')}</span>
            ) : null}
          </span>
        );
      },
    },
    {
      id: 'type',
      header: t('productBrowser.column.type'),
      render: (row): ReactNode => t(TYPE_LABEL_KEY[row.type]),
    },
  ];

  const quantityField = (row: ProductBrowserItem): ReactNode => {
    const raw = quantityOf(row.id);
    const invalid = showQuantityErrors && parsePositiveInt(raw) === null;
    const fieldErrorId = `${baseId}-quantity-${row.id}`;
    return (
      <div className="w-24">
        <Input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label={t('productBrowser.quantity.row', { name: productDisplayName(row) })}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${fieldErrorId} ${quantityErrorId}` : undefined}
          className="pointer-coarse:h-11"
          value={raw}
          disabled={pending}
          onChange={(event): void => {
            const next = event.target.value;
            setQuantityText((prev) => new Map(prev).set(row.id, next));
          }}
        />
        {invalid ? (
          <p id={fieldErrorId} className="mt-1 text-xs text-destructive">
            {t('productBrowser.quantityInvalid.field')}
          </p>
        ) : null}
      </div>
    );
  };

  const quantityColumn: ResponsiveColumn<ProductBrowserItem> = {
    id: 'quantity',
    header: t('productBrowser.quantity'),
    render: (row): ReactNode => (selection.has(row.id) ? quantityField(row) : null),
  };

  // The selection view (`quantities`): the picks with their quantities and a remove button,
  // across every status and page (FR-013).
  const selectionColumns: ResponsiveColumn<ProductBrowserItem>[] = [
    columns[1]!,
    columns[2]!,
    quantityColumn,
    {
      id: 'remove',
      className: 'w-[1%]',
      header: <span className="sr-only">{t('productBrowser.selectionView.actions')}</span>,
      render: (row): ReactNode => (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('h-8 w-8', COARSE_POINTER_ICON_HIT_AREA)}
          aria-label={t('productBrowser.selectionView.remove', { name: productDisplayName(row) })}
          disabled={pending}
          onClick={(): void => removeFromSelection(row)}
        >
          <X aria-hidden="true" />
        </Button>
      ),
    },
  ];

  const reviewing = view === 'selectedOnly';
  const shownColumns = !withQuantities ? columns : reviewing ? selectionColumns : [...columns, quantityColumn];
  const filtered = debouncedQuery !== '' || type !== null || attrFilters.length > 0;
  const tabItems: TabItem<ProductBrowserStatusFilter>[] = tabs.map((tab) => ({
    value: tab,
    label: t(TAB_LABEL_KEY[tab]),
    count: counts[tab],
    disabled: reviewing,
  }));

  const loading = view === 'all' && load === 'loading';
  const atCap = selection.size >= max;
  const confirmError =
    confirm.kind === 'failed'
      ? (confirmErrorMessage?.(confirm.error) ?? t('productBrowser.state.confirmError'))
      : null;

  const listBody = (
    <>
      {atCap ? (
        <p role="status" className="bg-muted px-3 py-2 text-sm">
          {t('productBrowser.limit.notice', { max })}
        </p>
      ) : null}

      <div aria-busy={loading || undefined}>
        {loading ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            {t('productBrowser.state.loading')}
          </p>
        ) : view === 'all' && load === 'error' ? (
          <div role="alert" className="px-3 py-6 text-center text-sm">
            <p>{t('productBrowser.state.loadError')}</p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-2"
              onClick={(): void => setReloadToken((n) => n + 1)}
            >
              {t('productBrowser.action.retry')}
            </Button>
          </div>
        ) : (
          <ResponsiveTable<ProductBrowserItem>
            mode="table-scroll"
            columns={shownColumns}
            data={shownRows}
            keyExtractor={(row): string => row.id}
            emptyState={
              filtered ? (
                <EmptyState
                  variant="no-results"
                  title={
                    attrFilters.length > 0 ? t('productBrowser.filters.noMatches') : t('productBrowser.state.empty')
                  }
                  onClearFilters={clearFilters}
                  focusAfterClear={searchRef}
                />
              ) : (
                <EmptyState icon={<Package size={20} />} title={t(EMPTY_TAB_KEY[status])} />
              )
            }
          />
        )}
      </div>

      {view === 'all' && load !== 'error' ? (
        <PaginationFooter
          page={page}
          pageSize={pageSize}
          total={total}
          onPageSizeChange={(next): void => {
            setPageSize(next);
            setPage(0);
          }}
          onPrev={(): void => setPage((p) => Math.max(0, p - 1))}
          onNext={(): void => setPage((p) => p + 1)}
        />
      ) : null}
    </>
  );

  return (
    <>
      <div className="b2b-scrim" onClick={cancel} />
      <aside
        ref={containerRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cn('b2b-drawer b2b-drawer--wide', withQuantities && 'max-sm:w-screen! max-sm:max-w-none!')}
        onKeyDown={(event): void => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            cancel();
          }
        }}
      >
        <div className="b2b-drawer__head">
          <h2 id={titleId} className="b2b-drawer__title">
            {props.title ?? t('productBrowser.title.default')}
          </h2>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="overflow-hidden px-3 pt-1">
            <Tabs
              items={tabItems}
              value={status}
              onValueChange={changeStatus}
              idBase={tabsId}
              aria-label={t('productBrowser.tabs.label')}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 border-b bg-card px-3 py-2.5">
            <ListToolbarSearch
              ref={searchRef}
              className="sm:max-w-none"
              label={t('productBrowser.search.placeholder')}
              placeholder={t('productBrowser.search.placeholder')}
              value={query}
              onValueChange={(next): void => {
                setQuery(next);
                setView('all');
              }}
            />
            <button
              type="button"
              className={cn('b2b-filterchip', type !== null && 'is-on')}
              onClick={cycleType}
            >
              <Package size={12} aria-hidden="true" />
              {type === null
                ? t('productBrowser.filter.type.all')
                : t('productBrowser.filter.type', { value: t(TYPE_LABEL_KEY[type]) })}
            </button>
          </div>

          {props.attributeFilters === true ? (
            <AttributeFilterBar
              value={attrFilters}
              refusedKey={refusedFilterKey}
              disabled={pending}
              onChange={(next): void => {
                setAttrFilters(next);
                setPage(0);
                setView('all');
              }}
            />
          ) : null}

          {reviewing ? (
            listBody
          ) : (
            // The list is the strip's one panel. It holds the row checkboxes, so it is
            // reached through them rather than as a tab stop of its own.
            <TabPanel idBase={tabsId} value={status} tabIndex={-1}>
              {listBody}
            </TabPanel>
          )}
        </div>

        {showQuantityErrors ? (
          <div id={quantityErrorId} role="alert" className="px-4 py-2 text-sm text-destructive">
            {t('productBrowser.quantityInvalid', { names: invalidPicks.map((row) => productDisplayName(row)).join(', ') })}
          </div>
        ) : null}

        {confirmError !== null && confirm.kind === 'failed' ? (
          <div role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-destructive">
            <span className="flex-1">{confirmError}</span>
            <Button type="button" variant="outline" size="sm" onClick={(): void => runConfirm(confirm.items)}>
              {t('productBrowser.action.retry')}
            </Button>
          </div>
        ) : null}

        <div className={cn('b2b-drawer__foot flex-wrap items-center', withQuantities && 'sticky bottom-0')}>
          <span id={countId} aria-live="polite" className="text-sm">
            {t('productBrowser.selection.count', { count: selection.size })}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={selection.size === 0 || pending}
            onClick={(): void => {
              setSelection(new Map());
              setView('all');
            }}
          >
            {t('productBrowser.selection.clear')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={view === 'all' && selection.size === 0}
            onClick={(): void => setView((v) => (v === 'all' ? 'selectedOnly' : 'all'))}
          >
            {view !== 'all'
              ? t('productBrowser.selection.showAll')
              : withQuantities
                ? t('productBrowser.selectionView', { count: selection.size })
                : t('productBrowser.selection.showSelected')}
          </Button>
          <span className="flex-1" />
          <Button type="button" variant="outline" disabled={pending} onClick={cancel}>
            {t('productBrowser.action.cancel')}
          </Button>
          <Button
            type="button"
            aria-busy={pending || undefined}
            aria-describedby={countId}
            disabled={selection.size === 0 || pending}
            onClick={confirmSelection}
          >
            {withQuantities
              ? tPlural('core', 'productBrowser.action.confirmProducts', selection.size)
              : t('productBrowser.action.confirm', { count: selection.size })}
          </Button>
        </div>
      </aside>
    </>
  );
}
