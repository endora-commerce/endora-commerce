import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Package } from 'lucide-react';
import { ADMIN_PRODUCT_SELECTION_MAX, productTypeSchema } from '@endora-commerce/contracts';
import { usePageSizePreference } from '../../lib/index.js';
import type { PageSizeOption } from '../../lib/page-size-options.js';
import { cn } from '../../lib/utils.js';
import { useTranslationContext } from '../../i18n/TranslationProvider.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Button } from '../../ui/button.js';
import { Checkbox } from '../../ui/checkbox.js';
import { EmptyState } from '../../ui/empty-state.js';
import { TabPanel, Tabs, type TabItem } from '../../ui/tabs.js';
import { PaginationFooter } from '../PaginationFooter.js';
import { ListToolbarSearch } from '../list-toolbar/ListToolbar.js';
import { ResponsiveTable, type ResponsiveColumn } from '../ResponsiveTable.js';
import { useFocusTrap } from '../hooks/useFocusTrap.js';
import {
  fetchProductBrowserPage,
  attributeFilterRefusal,
  type AttributeFilterRefusal,
  type ProductBrowserCounts,
  type ProductBrowserStatusFilter,
} from './product-browser-api.js';
import { AttributeFilterBar, attributeFilterQuery, type ProductBrowserAttributeFilter } from './AttributeFilterBar.js';
import { ProductCell, TYPE_LABEL_KEY, catalogueColumns } from './product-browser-columns.js';
import { productDisplayName } from './product-line.js';
import {
  DiscardSelectionDialog,
  QuantityErrors,
  QuantityField,
  selectionViewColumns,
  useQuantitySelection,
  type ProductBrowserColumns,
} from './QuantitySelection.js';
import {
  NO_PRODUCT_IDS,
  productSelectability,
  productSelectabilityReasonKey,
  type ProductBrowserRules,
} from './selectability.js';
import type { ProductBrowserItem, ProductBrowserPick, ProductBrowserType } from './types.js';
import { useConfirmRun } from './useConfirmRun.js';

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
 * the same items (FR-010) — with `quantities`, the selection and quantities as they
 * now stand, validated as Add validates them.
 *
 * **The page size is read, never written.** It is seeded from the Products list's
 * `catalog-products` preference, and a change inside the picker lives in this
 * session only, so using the picker does not move the Products list (contract B4).
 *
 * **Opt-in capabilities** (`specs/208-quote-line-editing/`, research R-9). Without them the
 * dialog is exactly the one the order and price-list screens use:
 * - `quantities` — every selected row, and the selection view that replaces *Show selected
 *   only*, carries a whole-number quantity (default 1), in the column right after the product.
 *   `onConfirm` then receives `ProductBrowserPick[]` (`ProductBrowserQuantityDialogProps`), in
 *   pick order; an invalid quantity refuses the confirm, opens the selection view on the first
 *   invalid field and names the products as buttons, keeping the selection. Esc, Cancel and the
 *   scrim ask before a non-empty selection is discarded. Below `sm` the drawer takes the whole
 *   screen. Quantity, selection view and the question live in `QuantitySelection.tsx`.
 * - `alreadyAddedSelectable` — a row in `alreadyAddedIds` keeps a marker and stays selectable.
 * - `attributeFilters` — a filter bar on the attributes the catalogue marks filterable,
 *   product- and variant-level, sent as `filter[attr.<key>]` and kept across pages. It needs
 *   the catalog release whose admin product list accepts that filter. A refused filter leaves
 *   the previous rows on screen, at full contrast, framed and labelled as the previous results.
 *
 * With any of them the list keeps its rows, busy and dimmed, while the next answer loads; SKU, status and
 * type hide below `md` (the SKU moves under the name, which wraps to two lines); Add reads
 * *Adding…* while the confirm is pending; an Esc a select or another control answered is not
 * the dialog's; and focus moves on when the control holding it goes.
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
   * status tab and the type. A refused filter — a 400 `FILTER_NOT_ALLOWED`, a value refused at
   * `filter[attr.<key>]`, or `attribute_filter_too_broad` — is shown without blocking the list.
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
function ProductBrowserSession(props: AnyProductBrowserDialogProps): ReactNode {
  const { rules, onCancel, confirmErrorMessage, showNoFixedPriceMarker = false } = props;
  const withQuantities = props.quantities === true;
  const alreadyAddedSelectable = props.alreadyAddedSelectable === true;
  // Any opt-in capability: the quote picker. Without one the dialog is exactly the old one.
  const enhanced = withQuantities || alreadyAddedSelectable || props.attributeFilters === true;
  const t = useTranslation('core');
  const { tPlural } = useTranslationContext();
  const baseId = useId();
  const titleId = `${baseId}-title`;
  const countId = `${baseId}-count`;
  const staleId = `${baseId}-stale`;
  const tabsId = `${baseId}-status`;

  // Read-only: `setPageSize` is deliberately never taken (contract B4).
  const { pageSize: preferredPageSize } = usePageSizePreference('catalog-products');

  const [status, setStatus] = useState<ProductBrowserStatusFilter>(rules.initialStatus);
  const [type, setType] = useState<ProductBrowserType | null>(null);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [attrFilters, setAttrFilters] = useState<readonly ProductBrowserAttributeFilter[]>([]);
  // Why the last list request refused the attribute filter, `null` when it did not.
  const [filterRefusal, setFilterRefusal] = useState<AttributeFilterRefusal | null>(null);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState<PageSizeOption>(preferredPageSize);
  const [view, setView] = useState<'all' | 'selectedOnly'>('all');
  const [selection, setSelection] = useState<ReadonlyMap<string, ProductBrowserItem>>(
    () => new Map(),
  );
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

  const containerRef = useRef<HTMLElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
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
        setFilterRefusal(null);
        setLoad('ready');
      },
      (error: unknown) => {
        if (cancelled) return;
        // A refused attribute filter is not a failed list: the last answer stays on screen
        // with the selection, and the bar names the filter to remove — or, for a filter past the
        // server's statement timeout, asks to narrow the filters (a Retry would rerun that query).
        const refused = attributeFilterRefusal(error);
        if (refused !== null) {
          setFilterRefusal(refused);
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
  const confirm = useConfirmRun<ProductBrowserItem>((items) =>
    // `items` are picks when quantities are on: `confirmSelection` built them.
    props.quantities === true ? props.onConfirm(items as ProductBrowserPick[]) : props.onConfirm(items),
  );
  const { pending, run: runConfirm } = confirm;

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

  const quantities = useQuantitySelection({
    enabled: withQuantities,
    selection,
    setSelection,
    selectionViewOpen: view === 'selectedOnly',
    showSelectionView: () => setView('selectedOnly'),
    headingRef,
    containerRef,
  });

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

  const confirmSelection = (): void => {
    if (pending) return;
    if (!withQuantities) {
      runConfirm([...selection.values()]);
      return;
    }
    // Retry reaches here too, with the selection still editable: an emptied one sends nothing.
    if (selection.size === 0) return;
    const picks = quantities.takePicks();
    if (picks !== null) runConfirm(picks);
  };

  // With quantities the selection stays editable after a failure, so Retry sends what is on
  // screen now, through Add's validation; without them it re-sends the failed items (FR-010).
  const retryConfirm = (items: ProductBrowserItem[]): void => {
    if (withQuantities) confirmSelection();
    else runConfirm(items);
  };

  const cancel = (): void => {
    if (pending) return;
    // Up to 200 picks and their quantities are not dropped without a question.
    if (withQuantities && selection.size > 0) {
      quantities.askDiscard();
      return;
    }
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

  const named: ProductBrowserColumns = {
    select: {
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
    product: {
      id: 'product',
      primary: true,
      header: t('productBrowser.column.product'),
      render: (row): ReactNode => {
        const verdict = selectabilityOf(row);
        return (
          <ProductCell
            row={row}
            verdict={verdict}
            enhanced={enhanced}
            showNoFixedPriceMarker={showNoFixedPriceMarker}
            reasonId={`${baseId}-reason-${row.id}`}
            reasonText={verdict.selectable ? null : t(productSelectabilityReasonKey(verdict.reason, rules))}
          />
        );
      },
    },
    // Below `md` the quote picker shows the product, its SKU under the name, and the quantity.
    ...catalogueColumns(t, enhanced),
    quantity: {
      id: 'quantity',
      header: t('productBrowser.quantity'),
      render: (row): ReactNode =>
        selection.has(row.id) ? (
          <QuantityField
            row={row}
            quantities={quantities}
            disabled={pending}
            errorId={`${baseId}-quantity-${row.id}`}
          />
        ) : null,
    },
  };
  const columns: ResponsiveColumn<ProductBrowserItem>[] = withQuantities
    ? [named.select, named.product, named.quantity, named.sku, named.status, named.type]
    : [named.select, named.product, named.sku, named.status, named.type];

  const selectionColumns = selectionViewColumns({
    columns: named,
    quantities,
    disabled: pending,
    actionsLabel: t('productBrowser.selectionView.actions'),
    removeLabel: (row) => t('productBrowser.selectionView.remove', { name: productDisplayName(row) }),
  });

  const reviewing = view === 'selectedOnly';
  const shownColumns = !withQuantities ? columns : reviewing ? selectionColumns : columns;
  const filtered = debouncedQuery !== '' || type !== null || attrFilters.length > 0;
  const tabItems: TabItem<ProductBrowserStatusFilter>[] = tabs.map((tab) => ({
    value: tab,
    label: t(TAB_LABEL_KEY[tab]),
    count: counts[tab],
    disabled: reviewing,
  }));

  const loading = view === 'all' && load === 'loading';
  // The quote picker keeps the rows on screen while the next answer loads, so scroll and focus stay.
  const keepRows = enhanced && loading && rows.length > 0;
  // A refused attribute filter leaves the previous answer on screen: say so, and frame it. Not
  // dimmed — the rows stay usable, and dimming takes muted text below 4.5:1 (WCAG 1.4.3).
  // Dimming is only for the short wait while the next answer loads.
  const stale = enhanced && view === 'all' && load === 'ready' && filterRefusal !== null;
  const atCap = selection.size >= max;
  const failed = confirm.state.kind === 'failed' ? confirm.state : null;
  const confirmError =
    failed !== null ? (confirmErrorMessage?.(failed.error) ?? t('productBrowser.state.confirmError')) : null;

  const listBody = (
    <>
      {atCap ? (
        <p role="status" className="bg-muted px-3 py-2 text-sm">
          {t('productBrowser.limit.notice', { max })}
        </p>
      ) : null}

      {stale ? (
        <p id={staleId} className="px-3 pt-2 text-sm text-muted-foreground">
          {filterRefusal?.kind === 'tooBroad'
            ? t('productBrowser.filters.staleTooBroad')
            : t('productBrowser.filters.stale')}
        </p>
      ) : null}
      <div
        aria-busy={loading || undefined}
        aria-describedby={stale ? staleId : undefined}
        data-stale={stale || undefined}
        className={
          enhanced
            ? cn(
                'motion-safe:transition-opacity',
                keepRows && 'opacity-60',
                stale && 'rounded-md border-2 border-dashed border-muted-foreground',
              )
            : undefined
        }
      >
        {loading && !keepRows ? (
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
          if (event.key !== 'Escape') return;
          // An Esc another control answered (a listbox, a combobox) or one that closes a native
          // select's own list — which the browser does not tell apart from a closed one — is not
          // the picker's.
          if (enhanced && (event.isDefaultPrevented() || event.target instanceof HTMLSelectElement)) return;
          event.stopPropagation();
          cancel();
        }}
      >
        <div className="b2b-drawer__head">
          <h2 id={titleId} ref={headingRef} tabIndex={enhanced ? -1 : undefined} className="b2b-drawer__title">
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
              refusal={filterRefusal}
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

        <QuantityErrors quantities={quantities} />

        {confirmError !== null && failed !== null ? (
          <div role="alert" className="flex items-center gap-2 px-4 py-2 text-sm text-destructive">
            <span className="flex-1">{confirmError}</span>
            <Button type="button" variant="outline" size="sm" onClick={(): void => retryConfirm(failed.items)}>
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
              // The button disables itself: hand focus to the search, the next likely action.
              if (enhanced) searchRef.current?.focus();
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
            {pending && enhanced
              ? t('productBrowser.action.adding')
              : withQuantities
                ? tPlural('core', 'productBrowser.action.confirmProducts', selection.size)
                : t('productBrowser.action.confirm', { count: selection.size })}
          </Button>
        </div>
      </aside>
      {/* Outside the drawer, so the question's own Esc never reaches the drawer's handler. */}
      <DiscardSelectionDialog quantities={quantities} count={selection.size} onDiscard={onCancel} />
    </>
  );
}
