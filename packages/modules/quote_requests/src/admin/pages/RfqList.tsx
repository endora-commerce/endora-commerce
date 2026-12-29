import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Columns3, EyeOff, FileText, Plus } from 'lucide-react';
import { apiClient, ApiError, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Badge, Button, EmptyState, Input, Label, MultiSelect, Select, type MultiSelectOption } from '@endora-commerce/admin-kit/ui';
import {
  CustomFieldListFilters,
  customFieldDisplayName,
  customFieldFilterChips,
  customFieldFilterRefusal,
  emptyCustomFieldFilters,
  ListPage,
  ListToolbar,
  ListToolbarSearch,
  CustomerPicker,
  OrganizationPicker,
  pruneRemovedOptions,
  readCustomFieldFilterParams,
  ResponsiveTable,
  RowActionMenu,
  RowActionMenuItem,
  SavedViewsControl,
  sanitizeCustomFieldFilters,
  toCustomFieldFiltersParam,
  useCustomFieldListFilterFields,
  useListPagination,
  withCustomFieldFilter,
  writeCustomFieldFilterParams,
  type AppliedFilter,
  type ListPageLoad,
  type ResponsiveColumn,
  type SavedViewState,
} from '@endora-commerce/admin-kit/components';
import type { CustomFieldFilters } from '@endora-commerce/contracts';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { rfqSharingLabels, rfqSourceLabels, rfqStatusLabels } from '../lib/labels.js';
import { rfqListStatus } from '../lib/list-status.js';
import { useRfqNumberFormat, type RfqNumberFormat } from '../number-format.js';
/**
 * Admin Quote Requests list (feature 008 / T042). The kit's `ListPage` with
 * the kit `ListToolbar`, as the Orders list (issue #1500, SALES-24): search +
 * status and origin filters + sort, the long tail behind *More filters (n)*, a column
 * picker and saved views, removable applied-filter chips, and one results card
 * with the table, the two empty states and the pager. Order-only affordances that do not apply to a Quote Request — sales
 * channel / payment / delivery columns + filters, bulk status, invoice
 * printing, CSV export — are omitted. Every filter — visibility scope,
 * organization, status, search, the custom-field filters (feature 157) — the
 * sort and the page are applied by the server (issue #317): the list reads one
 * page and its total, and is re-read when any of them changes. Only column
 * visibility is the page's own.
 */

type RfqStatus =
  | 'Created from admin'
  | 'Pending'
  | 'Canceled'
  | 'Approved'
  | 'Completed'
  | 'Expired'
  | 'Superseded';

const RFQ_STATUSES: readonly RfqStatus[] = rfqStatusLabels.values;

type AssignmentScope = 'mine' | 'unassigned' | 'all';
/** `specs/192-quote-request-draft-share/` (FR-009) — `''` is both. */
type Sharing = (typeof rfqSharingLabels.values)[number];
const isSharing = (value: unknown): value is Sharing =>
  typeof value === 'string' && rfqSharingLabels.values.includes(value as Sharing);
/** Who made the quote — the Origin column and its filter; `''` is both. */
type Source = (typeof rfqSourceLabels.values)[number];
const isSource = (value: unknown): value is Source =>
  typeof value === 'string' && rfqSourceLabels.values.includes(value as Source);

interface AdminRfqRow {
  id: string;
  businessId?: string;
  organizationId: string;
  organizationName?: string;
  customerAccountId: string;
  customerDisplayName?: string | null;
  /** `specs/199-quote-request-parties/` (FR-005) — the stored payer (`null` = not set) and the contact's name. */
  payerOrganizationId?: string | null;
  payerName?: string | null;
  contactDisplayName?: string | null;
  /** Who made the quote; absent on a reply that predates it. */
  source?: Source;
  status: RfqStatus;
  awaitingCustomerRevisionAcceptance: boolean;
  /** `specs/192-quote-request-draft-share/` — `false` while the customer cannot see it yet. */
  sharedWithCustomer?: boolean;
  lineCount: number;
  /** Issue #456 — the one amount `quote_requests` publishes, two places; `null` without any price. */
  amount?: string | null;
  /** How far its lines are agreed. */
  agreement?: 'agreed' | 'partial' | 'none';
  currency: string;
  submittedAt: string | null;
  expiresAt: string | null;
  createdAt?: string;
  updatedAt: string;
  version: number;
}

interface AdminRfqListResponse {
  data: AdminRfqRow[];
  /** Issue #317 — the page the server read and how many requests match. */
  pagination?: { page: number; pageSize: number; total: number };
}

/** The largest page the list endpoint answers (`ADMIN_QUOTE_REQUEST_LIST_PAGE_SIZE_MAX`). */
const PAGE_SIZE_MAX = 200;
/** How long the search box waits for typing to settle before the list is re-read. */
const SEARCH_DEBOUNCE_MS = 300;

const STATUS_VARIANT: Record<
  RfqStatus,
  'default' | 'secondary' | 'success' | 'warning' | 'destructive'
> = {
  'Created from admin': 'warning',
  Pending: 'warning',
  Approved: 'success',
  Completed: 'default',
  Canceled: 'destructive',
  Expired: 'secondary',
  Superseded: 'secondary',
};

// Pickable columns in display order. The actions column is structural and is
// always rendered, so it is not part of the picker.
// `specs/199-quote-request-parties/` (R3-R8) — payer and currency join the branch (`org`) and the
// contact (`customer`); each row's total stays in its own currency, and nothing adds them up.
// The origin (`source`) has a column of its own beside the status, which shows one status. A saved
// view that names no `source` column was saved before it existed and keeps the columns it names.
const COLUMN_IDS = ['rfq', 'updated', 'org', 'payer', 'customer', 'status', 'source', 'lines', 'currency', 'total'] as const;
type ColumnId = (typeof COLUMN_IDS)[number];
const DEFAULT_VISIBLE: ColumnId[] = ['rfq', 'org', 'payer', 'customer', 'status', 'source', 'lines', 'currency', 'total'];
/**
 * The columns this module names itself; the rest keep their `core` labels. The quote's
 * Organization is its buyer and the account its contact (`specs/199-quote-request-parties/`,
 * owner decision on the terminology, checkpoint B item 20): named here, not in the shared keys.
 */
const OWN_COLUMN_LABEL: Partial<Record<ColumnId, string>> = {
  org: 'list.column.buyer',
  payer: 'list.column.payer',
  customer: 'list.column.contact',
  source: 'list.column.source',
  currency: 'list.column.currency',
};
/** A document currency as the list filter takes it (ISO 4217, contracts §5). */
const CURRENCY_CODE = /^[A-Z]{3}$/;

// The sort select's options, and the one allowlist a saved view's sort is
// checked against: a sort outside them loads as the first.
const SORT_OPTIONS = [
  { value: 'updatedAt:desc', labelKey: 'rfq.list.sort.newest' },
  { value: 'updatedAt:asc', labelKey: 'rfq.list.sort.oldest' },
  { value: 'total:desc', labelKey: 'rfq.list.sort.totalDesc' },
  { value: 'total:asc', labelKey: 'rfq.list.sort.totalAsc' },
] as const;
const SORT_VALUES: readonly string[] = SORT_OPTIONS.map((option) => option.value);
const DEFAULT_SORT = SORT_OPTIONS[0].value;

/** The endpoint naming the Quote Request custom fields this list offers as filters (feature 157). */
const CUSTOM_FIELD_FILTERS_ENDPOINT = '/api/v1/admin/quote-requests/custom-field-filters';

/**
 * A saved view's custom-field filters kept as saved, for when the offered
 * fields are not known (still loading, or failed): written to and read back
 * from the address form, which re-applies the key grammar, each filter's
 * schema and the caps — nothing more is judged until the fields are known.
 */
function savedCustomFieldFilters(saved: unknown): CustomFieldFilters {
  if (typeof saved !== 'object' || saved === null || Array.isArray(saved)) return emptyCustomFieldFilters();
  return readCustomFieldFilterParams(
    writeCustomFieldFilterParams(new URLSearchParams(), saved as CustomFieldFilters),
  );
}

/**
 * The amount the backend computed (issue #456): per line, the agreed price or
 * else the asked one. The list does not re-derive it from the two totals.
 */
function rowTotal(r: AdminRfqRow): number | null {
  if (r.amount === undefined || r.amount === null) return null;
  const amount = Number(r.amount);
  return Number.isFinite(amount) ? amount : null;
}

/** The number the operator reads a request by: its business ID, else the id's first eight characters. */
function rfqNumber(r: AdminRfqRow): string {
  return r.businessId ?? r.id.slice(0, 8);
}

/** The total in the admin language's number conventions (issue #2604), the currency code after it. */
function formatTotal(r: AdminRfqRow, numbers: RfqNumberFormat): string {
  const total = rowTotal(r);
  if (total === null) return '—';
  return numbers.money(total, r.currency);
}

export function RfqList(): ReactNode {
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const numbers = useRfqNumberFormat();
  const own = useTranslation('quote_requests');
  const { me, hasPermission } = useAuth();
  /**
   * Issue #3238 — a role reading the list through `rfqs:read` alone is offered no
   * write: no create link, and saved views to apply but not to save or delete — the
   * server lists them to either code and writes them only for `rfqs:handle`.
   */
  const canHandle = hasPermission('rfqs:handle');
  // Issue #1500 — the kit pager, fitted to what the endpoint serves.
  const pager = useListPagination({ scope: 'quote-requests', maxPageSize: PAGE_SIZE_MAX });
  const { resetPage, syncTotal } = pager;
  /** Prefix of the folded filters' ids, so each label names its control. */
  const filterId = useId();
  /** The search box, where focus goes once *Clear filters* empties the list's filters. */
  const searchRef = useRef<HTMLInputElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();

  // A platform admin sees every organization's requests, so the per-user "mine"
  // scope would show them nothing — default their Visibility filter to "all".
  const isPlatformAdmin = me?.role?.code === 'platform_admin';

  const [rows, setRows] = useState<AdminRfqRow[]>([]);
  /** How many requests the filters match — the server's count, not the page's length. */
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  /** Why the list could not be read — the list's own state, beside which *Retry* is offered. */
  const [error, setError] = useState<string | null>(null);
  /** A saved-views action that failed — a notice above the results. */
  const [notice, setNotice] = useState<string | null>(null);

  // Server-side filters (bound caller visibility / dataset size).
  const [scope, setScope] = useState<AssignmentScope>(() => {
    const fromUrl = searchParams.get('scope');
    if (fromUrl === 'all' || fromUrl === 'unassigned' || fromUrl === 'mine') return fromUrl;
    return isPlatformAdmin ? 'all' : 'mine';
  });
  const [organizationId, setOrganizationId] = useState<string>('');
  // `specs/199-quote-request-parties/` (R3-R8) — payer, contact and currency filters.
  const [payerOrganizationId, setPayerOrganizationId] = useState<string>('');
  const [contactId, setContactId] = useState<string>('');
  /**
   * Checkpoint B D-4 — the name each filter value was picked under, by id: a chip names its filter
   * so even when no loaded row carries it (a saved view, no results). Never an id fragment.
   */
  const [pickedLabels, setPickedLabels] = useState<Readonly<Record<string, string>>>({});
  const rememberLabel = (option: { value: string; label: string } | null): void => {
    if (option === null) return;
    setPickedLabels((current) => (current[option.value] === option.label ? current : { ...current, [option.value]: option.label }));
  };
  const filterName = (id: string, fromRows: string | null | undefined): string =>
    pickedLabels[id] ?? fromRows ?? own('list.filter.nameUnavailable');
  /** What the currency box shows; only a well-formed code is sent. */
  const [currencyInput, setCurrencyInput] = useState<string>('');
  const currency = CURRENCY_CODE.test(currencyInput) ? currencyInput : '';
  const currencyInvalid = currencyInput !== '' && currency === '';
  // Feature 157 — custom-field filters, applied by the server and deep-linkable
  // as `cf.<key>.<op>`.
  const customFieldFields = useCustomFieldListFilterFields(CUSTOM_FIELD_FILTERS_ENDPOINT);
  const [customFieldFilters, setCustomFieldFilters] = useState<CustomFieldFilters>(() =>
    readCustomFieldFilterParams(searchParams),
  );
  /** The key the server refused, until the operator removes it. */
  const [refusedCustomField, setRefusedCustomField] = useState<string | null>(null);
  /** The keys a loaded view carried that the list no longer offers. */
  const [droppedCustomFields, setDroppedCustomFields] = useState<string[]>([]);
  const customFieldParam = toCustomFieldFiltersParam(customFieldFilters);
  /** The results region, focused once a refused filter is removed. */
  const resultsRef = useRef<HTMLDivElement | null>(null);
  /**
   * Set when a refused filter is removed: the number of the last request made before it. The
   * results take focus once a later request is answered.
   */
  const focusResultsAfter = useRef<number | null>(null);
  /** The number of the last request answered, set with its answer. */
  const [answered, setAnswered] = useState(0);
  /** Numbers each list request, so a slower, older answer cannot land last. */
  const requestSequence = useRef(0);
  /**
   * The request last sent. StrictMode mounts effects twice in development, and
   * an unchanged request is not sent again.
   */
  const lastRequest = useRef<string | null>(null);

  /**
   * The custom-field filters changed: back to the first page in the same
   * update — so no request carries the new filters with the old page — and a
   * notice about the previous state is no longer news.
   */
  const changeCustomFieldFilters = useCallback((next: CustomFieldFilters): void => {
    setCustomFieldFilters(next);
    resetPage();
    setDroppedCustomFields([]);
  }, [resetPage]);

  const [statusCodes, setStatusCodes] = useState<string[]>(() => {
    const fromUrl = searchParams.get('status');
    return fromUrl !== null && RFQ_STATUSES.includes(fromUrl as RfqStatus) ? [fromUrl] : [];
  });
  const [sharing, setSharing] = useState<Sharing | ''>(() => {
    const fromUrl = searchParams.get('sharing');
    return isSharing(fromUrl) ? fromUrl : '';
  });
  const [source, setSource] = useState<Source | ''>(() => {
    const fromUrl = searchParams.get('source');
    return isSource(fromUrl) ? fromUrl : '';
  });
  /** What the search box shows, and the search the server was last asked for once typing settled. */
  const [q, setQ] = useState('');
  const [searchedQ, setSearchedQ] = useState('');
  const [sort, setSort] = useState<string>(DEFAULT_SORT);
  const [visibleColumnIds, setVisibleColumnIds] = useState<ColumnId[]>(DEFAULT_VISIBLE);

  // Each filter returns the list to its first page in the same update, so no
  // request pairs the new filter with the old page.
  const changeScope = (next: AssignmentScope): void => {
    setScope(next);
    resetPage();
  };
  const changeOrganization = (next: string): void => {
    setOrganizationId(next);
    resetPage();
  };
  const changePayer = (next: string): void => {
    setPayerOrganizationId(next);
    resetPage();
  };
  const changeContact = (next: string): void => {
    setContactId(next);
    resetPage();
  };
  const changeCurrency = (next: string): void => {
    setCurrencyInput(next.trim().toUpperCase().slice(0, 3));
    resetPage();
  };
  const changeStatusCodes = (next: string[]): void => {
    setStatusCodes(next);
    resetPage();
  };
  const changeSharing = (next: Sharing | ''): void => {
    setSharing(next);
    resetPage();
  };
  const changeSource = (next: Source | ''): void => {
    setSource(next);
    resetPage();
  };
  const changeSort = (next: string): void => {
    setSort(next);
    resetPage();
  };

  // The search is sent once typing settles; a settled change is a new first page.
  useEffect(() => {
    const next = q.trim();
    if (next === searchedQ) return;
    const id = window.setTimeout(() => {
      setSearchedQ(next);
      resetPage();
    }, SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [q, searchedQ, resetPage]);

  const listPath = useMemo(() => {
    const params = new URLSearchParams();
    if (scope) params.set('assignmentScope', scope);
    if (organizationId) params.set('organizationId', organizationId);
    if (payerOrganizationId) params.set('payerOrganizationId', payerOrganizationId);
    if (contactId) params.set('customerAccountId', contactId);
    if (currency) params.set('currency', currency);
    if (statusCodes.length > 0) params.set('status', statusCodes.join(','));
    if (sharing) params.set('sharing', sharing);
    if (source) params.set('source', source);
    if (searchedQ) params.set('q', searchedQ);
    if (customFieldParam !== null) params.set('customFieldFilters', customFieldParam);
    params.set('sort', sort);
    params.set('page', String(pager.query.page));
    params.set('pageSize', String(pager.query.pageSize));
    return `/api/v1/admin/quote-requests?${params.toString()}`;
  }, [scope, organizationId, payerOrganizationId, contactId, currency, statusCodes, sharing, source, searchedQ, customFieldParam, sort, pager.query.page, pager.query.pageSize]);

  const refresh = useCallback(async (): Promise<void> => {
    const path = listPath;
    if (path === lastRequest.current) return;
    lastRequest.current = path;
    const current = ++requestSequence.current;
    setLoading(true);
    setError(null);
    setRefusedCustomField(null);
    try {
      const res = await apiClient.get<AdminRfqListResponse>(path);
      if (current !== requestSequence.current) return;
      setRows(res.data);
      const matched = res.pagination?.total ?? res.data.length;
      setTotal(matched);
      syncTotal(matched);
    } catch (err) {
      if (current !== requestSequence.current) return;
      const refused = customFieldFilterRefusal(err);
      if (refused !== null) {
        setRows([]);
        setTotal(0);
        setRefusedCustomField(refused);
      } else {
        setError(err instanceof ApiError ? err.envelope.error.message : t('rfq.list.error.load'));
      }
    } finally {
      if (current === requestSequence.current) {
        setLoading(false);
        setAnswered(current);
      }
    }
  }, [listPath, syncTotal, t]);

  /** *Retry* after a failed read: the same request again, past the unchanged-request guard. */
  const retry = (): void => {
    lastRequest.current = null;
    void refresh();
  };

  // Once the offered fields are known, options removed since a link was made
  // are dropped from it; an unknown key stays, for the server to refuse.
  useEffect(() => {
    if (customFieldFields.status !== 'ready') return;
    const pruned = pruneRemovedOptions(customFieldFilters, customFieldFields.fields);
    if (toCustomFieldFiltersParam(pruned) !== toCustomFieldFiltersParam(customFieldFilters)) {
      changeCustomFieldFilters(pruned);
    }
  }, [customFieldFields, customFieldFilters, changeCustomFieldFilters]);

  // The address follows the custom-field filters; every other parameter stays.
  useEffect(() => {
    setSearchParams(
      (current) => {
        const next = writeCustomFieldFilterParams(current, customFieldFilters);
        return next.toString() === current.toString() ? current : next;
      },
      { replace: true },
    );
  }, [customFieldFilters, setSearchParams]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (focusResultsAfter.current === null || answered <= focusResultsAfter.current) return;
    focusResultsAfter.current = null;
    resultsRef.current?.focus();
  }, [answered]);

  const statusOptions: MultiSelectOption[] = rfqStatusLabels.options(t);
  const columnLabel = (id: ColumnId): string => {
    const ownKey = OWN_COLUMN_LABEL[id];
    return ownKey !== undefined ? own(ownKey) : t(`rfq.list.column.${id}`);
  };
  const columnOptions: MultiSelectOption[] = COLUMN_IDS.map((id) => ({ value: id, label: columnLabel(id) }));

  const advancedActiveCount =
    (scope !== 'mine' ? 1 : 0) +
    (sharing ? 1 : 0) +
    (organizationId ? 1 : 0) +
    (payerOrganizationId ? 1 : 0) +
    (contactId ? 1 : 0) +
    (currency ? 1 : 0) +
    Object.keys(customFieldFilters).length;

  const filterChips: AppliedFilter[] = [
    ...statusCodes.map((code) => ({
      key: `status:${code}`,
      label: `${t('rfq.list.field.status')}: ${rfqStatusLabels.label(t, code)}`,
      onRemove: (): void => changeStatusCodes(statusCodes.filter((c) => c !== code)),
    })),
    ...(sharing
      ? [
          {
            key: 'sharing',
            label: `${own('list.sharing.label')}: ${rfqSharingLabels.label(own, sharing)}`,
            onRemove: (): void => changeSharing(''),
          },
        ]
      : []),
    ...(source
      ? [
          {
            key: 'source',
            label: `${own('list.source.label')}: ${rfqSourceLabels.label(own, source)}`,
            onRemove: (): void => changeSource(''),
          },
        ]
      : []),
    ...(organizationId
      ? [
          {
            key: 'org',
            label: `${own('list.filter.buyer')}: ${filterName(
              organizationId,
              rows.find((r) => r.organizationId === organizationId)?.organizationName,
            )}`,
            onRemove: (): void => changeOrganization(''),
          },
        ]
      : []),
    ...(payerOrganizationId
      ? [
          {
            key: 'payer',
            label: `${own('list.filter.payer')}: ${filterName(
              payerOrganizationId,
              rows.find((r) => r.payerOrganizationId === payerOrganizationId)?.payerName,
            )}`,
            onRemove: (): void => changePayer(''),
          },
        ]
      : []),
    ...(contactId
      ? [
          {
            key: 'contact',
            label: `${own('list.filter.contact')}: ${filterName(
              contactId,
              rows.find((r) => r.customerAccountId === contactId)?.contactDisplayName,
            )}`,
            onRemove: (): void => changeContact(''),
          },
        ]
      : []),
    ...(currency
      ? [{ key: 'currency', label: `${own('list.filter.currency')}: ${currency}`, onRemove: (): void => changeCurrency('') }]
      : []),
    ...(scope !== 'mine'
      ? [
          {
            key: 'scope',
            label: `${t('rfq.list.field.visibility')}: ${t(`rfq.list.scope.${scope}`)}`,
            onRemove: (): void => changeScope('mine'),
          },
        ]
      : []),
    ...customFieldFilterChips(customFieldFields.fields, customFieldFilters, language, t).map((chip) => ({
      key: chip.id,
      label: chip.label,
      removeLabel: chip.removeLabel,
      onRemove: (): void => changeCustomFieldFilters(chip.remove()),
    })),
  ];

  // Feature 147 (#290): a saved view stores scope, organization, status,
  // search, sort and columns (FR-010) — the organization as an id only, so a
  // view never carries a name the loader could not resolve themselves (FR-017).
  const toSavedViewState = (): SavedViewState => {
    const trimmed = q.trim();
    const [field = 'updatedAt', dir] = sort.split(':');
    return {
      filters: {
        scope,
        ...(organizationId ? { organizationId } : {}),
        ...(payerOrganizationId ? { payerOrganizationId } : {}),
        ...(contactId ? { customerAccountId: contactId } : {}),
        ...(currency ? { currency } : {}),
        ...(statusCodes.length > 0 ? { status: statusCodes } : {}),
        ...(sharing ? { sharing } : {}),
        ...(source ? { source } : {}),
        ...(trimmed ? { q: trimmed } : {}),
        ...(Object.keys(customFieldFilters).length > 0 ? { customFields: { ...customFieldFilters } } : {}),
      },
      sort: { field, dir: dir === 'asc' ? 'asc' : 'desc' },
      visibleColumns: visibleColumnIds,
    };
  };

  // Loading replaces all six parts (FR-011); what the page no longer knows is
  // dropped and an absent scope is the viewer's own default (FR-012). The list
  // request that follows is the loader's, so `mine` means the loader and the
  // server narrows the rest (FR-016). The page is reset here as well as by the
  // effect above, which fires only when one of its inputs actually changes.
  const applySavedView = (state: SavedViewState): void => {
    const f = state.filters;
    const nextScope = f['scope'];
    setScope(
      nextScope === 'mine' || nextScope === 'unassigned' || nextScope === 'all'
        ? nextScope
        : isPlatformAdmin
          ? 'all'
          : 'mine',
    );
    setOrganizationId(typeof f['organizationId'] === 'string' ? f['organizationId'] : '');
    setPayerOrganizationId(typeof f['payerOrganizationId'] === 'string' ? f['payerOrganizationId'] : '');
    setContactId(typeof f['customerAccountId'] === 'string' ? f['customerAccountId'] : '');
    setCurrencyInput(typeof f['currency'] === 'string' && CURRENCY_CODE.test(f['currency']) ? f['currency'] : '');
    setStatusCodes(
      Array.isArray(f['status'])
        ? f['status'].filter((s): s is RfqStatus => RFQ_STATUSES.includes(s as RfqStatus))
        : [],
    );
    setSharing(isSharing(f['sharing']) ? f['sharing'] : '');
    setSource(isSource(f['source']) ? f['source'] : '');
    const savedQ = typeof f['q'] === 'string' ? f['q'] : '';
    setQ(savedQ);
    // Searched at once: a loaded view is one list request, not one now and one after the debounce.
    setSearchedQ(savedQ.trim());
    // FR-014: a saved custom-field filter the list no longer offers is dropped,
    // and the operator is told which — but only against fields that are known.
    // While they load, or after they failed to, the saved filters are kept as
    // saved, with no notice: nothing is known to be gone.
    if (customFieldFields.status === 'ready') {
      const { kept, dropped } = sanitizeCustomFieldFilters(f['customFields'], customFieldFields.fields);
      setCustomFieldFilters(kept);
      setDroppedCustomFields(dropped);
    } else {
      setCustomFieldFilters(savedCustomFieldFilters(f['customFields']));
      setDroppedCustomFields([]);
    }
    const nextSort = state.sort ? `${state.sort.field}:${state.sort.dir}` : '';
    setSort(SORT_VALUES.includes(nextSort) ? nextSort : DEFAULT_SORT);
    const columns = (state.visibleColumns ?? []).filter((c): c is ColumnId =>
      COLUMN_IDS.includes(c as ColumnId),
    );
    setVisibleColumnIds(columns.length > 0 ? columns : DEFAULT_VISIBLE);
    resetPage();
  };

  // The search narrows the list as much as a filter does, so *Clear all
  // filters* and the empty state's *Clear filters* empty it too.
  const filtersActive = filterChips.length > 0 || q.trim() !== '';
  /** Whether the rows on screen were read through a filter — what the empty state tells apart. */
  const resultsFiltered = filterChips.length > 0 || searchedQ !== '';
  const clearAllFilters = (): void => {
    setStatusCodes([]);
    setSharing('');
    setSource('');
    setOrganizationId('');
    setPayerOrganizationId('');
    setContactId('');
    setCurrencyInput('');
    setScope('mine');
    setQ('');
    setSearchedQ('');
    changeCustomFieldFilters(emptyCustomFieldFilters());
  };

  const removeRefusedCustomField = (): void => {
    if (refusedCustomField === null) return;
    changeCustomFieldFilters(withCustomFieldFilter(customFieldFilters, refusedCustomField, null));
    setRefusedCustomField(null);
    // Focus follows the operator to what they are waiting for: the results,
    // once they are read again — the list page draws its skeleton meanwhile,
    // and the region it would have focused now is gone with it.
    focusResultsAfter.current = requestSequence.current;
  };

  const columnDefs: Record<ColumnId, ResponsiveColumn<AdminRfqRow>> = {
    rfq: {
      id: 'rfq',
      header: t('rfq.list.column.rfq'),
      primary: true,
      render: (r) => (
        <Link to={`/quote-requests/${r.id}`} className="font-mono text-xs underline underline-offset-2">
          #{rfqNumber(r)}
        </Link>
      ),
      meta: (r) => formatDateTime(r.updatedAt, language),
    },
    updated: {
      id: 'updated',
      header: t('rfq.list.column.updated'),
      render: (r) => formatDateTime(r.updatedAt, language),
    },
    org: {
      id: 'org',
      header: columnLabel('org'),
      render: (r) => r.organizationName ?? '—',
    },
    // PQ-3: the payer is named, never linked — a scoped representative may not reach its card.
    payer: {
      id: 'payer',
      header: columnLabel('payer'),
      render: (r) =>
        r.payerOrganizationId === null ? (
          <Badge variant="outline">{own('parties.payer.notSet')}</Badge>
        ) : (
          (r.payerName ?? '—')
        ),
    },
    customer: {
      id: 'customer',
      header: columnLabel('customer'),
      render: (r) => r.contactDisplayName ?? r.customerDisplayName ?? '—',
    },
    status: {
      id: 'status',
      header: t('rfq.list.column.status'),
      render: (r) => {
        const shown = rfqListStatus(r);
        // `specs/192-quote-request-draft-share/` (FR-009) — words and an icon, never colour alone.
        if (shown.kind === 'unshared') {
          return (
            <Badge variant="outline" className="gap-1">
              <EyeOff className="size-3" aria-hidden="true" />
              {own('share.badge.unshared')}
            </Badge>
          );
        }
        if (shown.kind === 'awaitingCustomer') return <Badge variant="warning">{t('rfq.list.badge.awaitingCustomer')}</Badge>;
        return <Badge variant={STATUS_VARIANT[shown.status] ?? 'default'}>{rfqStatusLabels.label(t, shown.status)}</Badge>;
      },
    },
    source: {
      id: 'source',
      header: columnLabel('source'),
      render: (r) => (r.source !== undefined ? rfqSourceLabels.label(own, r.source) : '—'),
    },
    lines: {
      id: 'lines',
      header: t('rfq.list.column.lines'),
      hideOnMobile: true,
      render: (r) => r.lineCount,
    },
    currency: {
      id: 'currency',
      header: columnLabel('currency'),
      hideOnMobile: true,
      render: (r) => <span className="font-mono text-xs">{r.currency}</span>,
    },
    total: {
      id: 'total',
      header: t('rfq.list.column.total'),
      render: (r) => (
        <>
          <span className="tabular-nums">{formatTotal(r, numbers)}</span>
          {rowTotal(r) !== null && r.agreement !== undefined && r.agreement !== 'agreed' ? (
            <Badge variant="outline" className="ml-2 font-normal">
              {t(r.agreement === 'partial' ? 'rfq.list.badge.partiallyAgreed' : 'rfq.list.badge.notYetAgreed')}
            </Badge>
          ) : null}
        </>
      ),
    },
  };

  const visibleSet = new Set(visibleColumnIds);
  const tableColumns: ResponsiveColumn<AdminRfqRow>[] = COLUMN_IDS.filter((id) =>
    visibleSet.has(id),
  ).map((id) => columnDefs[id]);

  const load: ListPageLoad = loading
    ? { kind: 'loading' }
    : error !== null
      ? { kind: 'error', message: error }
      : { kind: 'ready' };

  const create = canHandle ? (
    <Button asChild>
      <Link to="/quote-requests/new">
        <Plus aria-hidden="true" />
        {t('rfq.list.create')}
      </Link>
    </Button>
  ) : null;

  // The kit list page (issue #1500, SALES-24): the toolbar is a plain row, not
  // a card, and the results, the empty states and the pager share one card.
  return (
    <ListPage
      title={t('rfq.list.title')}
      actions={create}
      load={load}
      onRetry={retry}
      count={own('list.count', { count: total })}
      toolbar={
        <ListToolbar
          className="min-w-0 flex-1"
          label={own('list.toolbar.label')}
          search={
            <ListToolbarSearch
              ref={searchRef}
              label={t('rfq.list.field.search')}
              placeholder={t('rfq.list.search.placeholder')}
              value={q}
              onValueChange={setQ}
            />
          }
          filters={
            <>
              <MultiSelect
                className="w-44"
                ariaLabel={t('rfq.list.field.status')}
                placeholder={t('rfq.list.field.status')}
                options={statusOptions}
                selected={statusCodes}
                onChange={changeStatusCodes}
              />
              {/* Two values that exclude each other, so one choice, not a multi-select (Hick). */}
              <Select
                aria-label={own('list.source.label')}
                value={source}
                onChange={(e): void => changeSource(isSource(e.target.value) ? e.target.value : '')}
                className="w-auto"
              >
                <option value="">{own('list.source.all')}</option>
                {rfqSourceLabels.options(own).map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
              <Select
                aria-label={t('rfq.list.field.sort')}
                value={sort}
                onChange={(e): void => changeSort(e.target.value)}
                className="w-auto"
              >
                {SORT_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {t(option.labelKey)}
                  </option>
                ))}
              </Select>
            </>
          }
          actions={
            <>
              <MultiSelect
                className="w-40"
                ariaLabel={t('rfq.list.columns.label')}
                placeholder={t('rfq.list.columns.label')}
                icon={<Columns3 className="size-4 opacity-70" aria-hidden="true" />}
                options={columnOptions}
                selected={visibleColumnIds}
                onChange={(next): void =>
                  setVisibleColumnIds(next.filter((c): c is ColumnId => COLUMN_IDS.includes(c as ColumnId)))
                }
              />
              <SavedViewsControl
                endpoint="/api/v1/admin/quote-requests/list-views"
                current={toSavedViewState()}
                onApply={applySavedView}
                onError={setNotice}
                applyOnly={!canHandle}
              />
            </>
          }
          moreFiltersActiveCount={advancedActiveCount}
          moreFilters={
            <>
              {/* Folded since the Status column names an unshared quote: it leaves room on the
                  toolbar row for the origin filter. */}
              <div className="space-y-1">
                <Label htmlFor={`${filterId}-sharing`}>{own('list.sharing.label')}</Label>
                <Select
                  id={`${filterId}-sharing`}
                  value={sharing}
                  onChange={(e): void => changeSharing(isSharing(e.target.value) ? e.target.value : '')}
                >
                  <option value="">{own('list.sharing.all')}</option>
                  {rfqSharingLabels.options(own).map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${filterId}-scope`}>{t('rfq.list.field.visibility')}</Label>
                <Select
                  id={`${filterId}-scope`}
                  value={scope}
                  onChange={(e): void => changeScope(e.target.value as AssignmentScope)}
                >
                  <option value="mine">{t('rfq.list.scope.mine')}</option>
                  <option value="unassigned">{t('rfq.list.scope.unassigned')}</option>
                  <option value="all">{t('rfq.list.scope.all')}</option>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${filterId}-org`}>{own('list.filter.buyer')}</Label>
                <OrganizationPicker
                  id={`${filterId}-org`}
                  ariaLabel={own('list.filter.buyer')}
                  value={organizationId || null}
                  // The label above names what is searched; the kit's longer placeholder was clipped.
                  placeholder={own('list.filter.searchPlaceholder')}
                  {...(pickedLabels[organizationId] ? { selectedLabel: pickedLabels[organizationId] } : {})}
                  onChange={(v): void => changeOrganization(v ?? '')}
                  onSelectOption={rememberLabel}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${filterId}-payer`}>{own('list.filter.payer')}</Label>
                <OrganizationPicker
                  id={`${filterId}-payer`}
                  ariaLabel={own('list.filter.payer')}
                  // The label above names what is searched; the kit's longer placeholder was clipped.
                  placeholder={own('list.filter.searchPlaceholder')}
                  value={payerOrganizationId || null}
                  {...(pickedLabels[payerOrganizationId] ? { selectedLabel: pickedLabels[payerOrganizationId] } : {})}
                  onChange={(v): void => changePayer(v ?? '')}
                  onSelectOption={rememberLabel}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${filterId}-contact`}>{own('list.filter.contact')}</Label>
                <CustomerPicker
                  id={`${filterId}-contact`}
                  ariaLabel={own('list.filter.contact')}
                  // The label above names what is searched; the kit's longer placeholder was clipped.
                  placeholder={own('list.filter.searchPlaceholder')}
                  value={contactId || null}
                  onChange={(v): void => changeContact(v ?? '')}
                  onSelectOption={rememberLabel}
                  clearable
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${filterId}-currency`}>{own('list.filter.currency')}</Label>
                <Input
                  id={`${filterId}-currency`}
                  value={currencyInput}
                  onChange={(e): void => changeCurrency(e.target.value)}
                  maxLength={3}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono uppercase"
                  aria-invalid={currencyInvalid || undefined}
                  aria-describedby={`${filterId}-currency-hint`}
                />
                <p id={`${filterId}-currency-hint`} className={currencyInvalid ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
                  {currencyInvalid ? own('list.filter.currencyInvalid') : own('list.filter.currencyHint')}
                </p>
              </div>
              <CustomFieldListFilters
                idPrefix="rfq"
                fields={customFieldFields.fields}
                value={customFieldFilters}
                language={language}
                status={customFieldFields.status}
                onRetry={customFieldFields.reload}
                onChange={(key, filter): void =>
                  changeCustomFieldFilters(withCustomFieldFilter(customFieldFilters, key, filter))
                }
              />
            </>
          }
          appliedFilters={filterChips}
          filtersActive={filtersActive}
          onClearFilters={clearAllFilters}
        />
      }
      notice={
        notice !== null || droppedCustomFields.length > 0 ? (
          <>
            {notice !== null ? (
              <Alert variant="destructive">
                <AlertDescription>{notice}</AlertDescription>
              </Alert>
            ) : null}
            {droppedCustomFields.length > 0 ? (
              <Alert variant="warning">
                <AlertDescription>
                  {t('customFieldFilters.notice.dropped', {
                    fields: droppedCustomFields
                      .map((key) => customFieldDisplayName(customFieldFields.fields, key, language))
                      .join(', '),
                  })}
                </AlertDescription>
              </Alert>
            ) : null}
          </>
        ) : null
      }
      pagination={refusedCustomField === null ? pager.footer(total) : null}
    >
      <div ref={resultsRef} tabIndex={-1} className="focus:outline-none">
        {refusedCustomField !== null ? (
          <Alert variant="destructive">
            <AlertDescription className="flex flex-wrap items-center gap-3">
              <span>
                {t('customFieldFilters.error.unavailable', {
                  field: customFieldDisplayName(customFieldFields.fields, refusedCustomField, language),
                })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11 sm:min-h-8"
                onClick={removeRefusedCustomField}
              >
                {t('customFieldFilters.error.remove')}
              </Button>
            </AlertDescription>
          </Alert>
        ) : (
          <ResponsiveTable
            data={rows}
            keyExtractor={(r) => r.id}
            columns={tableColumns}
            emptyState={
              resultsFiltered ? (
                <EmptyState
                  variant="no-results"
                  title={t('rfq.list.empty')}
                  onClearFilters={clearAllFilters}
                  focusAfterClear={searchRef}
                />
              ) : (
                <EmptyState
                  icon={<FileText size={20} />}
                  title={own('list.emptyTitle')}
                  description={own('list.empty')}
                  action={create}
                />
              )
            }
            // The number is the way in; the menu holds where else a row leads.
            renderActions={(r) => (
              <RowActionMenu label={own('list.rowMenu.label', { number: rfqNumber(r) })}>
                <RowActionMenuItem asChild>
                  <Link to={`/organizations/${r.organizationId}`}>{own('list.rowMenu.organization')}</Link>
                </RowActionMenuItem>
              </RowActionMenu>
            )}
          />
        )}
      </div>
    </ListPage>
  );
}

/**
 * The registry loads a route component through a dynamic-import factory and
 * reads its default export (feature 091, FR-013). The named export stays: it is
 * the spelling this module's own code and its tests use.
 */
export default RfqList;
