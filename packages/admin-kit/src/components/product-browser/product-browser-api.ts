// `apiClient` comes through the kit's published `lib` barrel, as `ProductPicker.tsx`
// does: `vi.mock` keys on a resolved module id, and the barrel is the only spelling
// an admin test outside this package can name.
import { apiClient } from '../../lib/index.js';
import type { ProductBrowserItem, ProductBrowserType } from './types.js';

/**
 * The browser's tabs. `all`, `active` and `inactive` list products that are **not**
 * archived; `archived` lists the archived ones of either status (feature 163,
 * FR-113, research R30.4). Archived is its own axis, never a status value.
 */
export type ProductBrowserStatusFilter = 'all' | 'active' | 'inactive' | 'archived';

export interface ProductBrowserQuery {
  /** Zero-based. */
  page: number;
  pageSize: number;
  status: ProductBrowserStatusFilter;
  type: ProductBrowserType | null;
  q: string;
  /**
   * `specs/208-quote-line-editing/` (contracts/catalog.md §3) — attribute key → values. Values
   * of one key are OR-ed, keys AND-ed, by the server; whether a key is product- or
   * variant-level is the server's business, so it is not sent. Needs the catalog release whose
   * admin product list accepts `filter[attr.<key>]`.
   */
  attributeFilters?: Readonly<Record<string, readonly string[]>> | undefined;
}

/** The admin list's counts (R30.4): the first three over non-archived rows. */
export interface ProductBrowserCounts {
  all: number;
  active: number;
  inactive: number;
  archived: number;
}

export interface ProductBrowserPage {
  rows: ProductBrowserItem[];
  total: number;
  counts: ProductBrowserCounts;
}

interface AdminProductListResponse {
  data: Array<ProductBrowserItem & Record<string, unknown>>;
  pagination: { page: number; pageSize: number; total: number };
  counts: ProductBrowserCounts;
}

const PRODUCTS_PATH = '/api/v1/admin/catalog/products';

/**
 * The list request, in the order contract B1 fixes:
 * `[archived=only&]page&pageSize[&status][&type][&q]`, then one `filter[attr.<key>]=<value>`
 * per attribute filter value (empty and repeated values dropped). Archived products are left
 * out by the list's default (`archived=exclude`, feature 163 R30.4), so the first
 * three tabs and their counts agree; the Archived tab asks for them alone.
 */
export function buildProductBrowserPath(query: ProductBrowserQuery): string {
  const params = new URLSearchParams();
  if (query.status === 'archived') params.set('archived', 'only');
  params.set('page', String(query.page));
  params.set('pageSize', String(query.pageSize));
  if (query.status === 'active' || query.status === 'inactive') params.set('status', query.status);
  if (query.type !== null) params.set('type', query.type);
  const trimmed = query.q.trim();
  if (trimmed.length > 0) params.set('q', trimmed);
  for (const [key, values] of Object.entries(query.attributeFilters ?? {})) {
    for (const value of new Set(values)) {
      if (value !== '') params.append(`filter[attr.${key}]`, value);
    }
  }
  return `${PRODUCTS_PATH}?${params.toString()}`;
}

/** One page of the list, projected onto `ProductBrowserItem`. */
export async function fetchProductBrowserPage(query: ProductBrowserQuery): Promise<ProductBrowserPage> {
  const res = await apiClient.get<AdminProductListResponse>(buildProductBrowserPath(query));
  return {
    rows: res.data.map((p) => ({
      id: p.id,
      sku: p.sku,
      slug: p.slug,
      name: p.name,
      status: p.status,
      type: p.type,
      archivedAt: p.archivedAt ?? null,
      // Carried only when the list says so, so an unrestricted answer projects as before.
      ...(p.noFixedPrice === true ? { noFixedPrice: true } : {}),
    })),
    total: res.pagination.total,
    counts: res.counts,
  };
}

// ---------------------------------------------------------------- attribute filters (spec 208)

/** How the filter bar asks for a value: an option, yes/no, a number, or free text. */
export type ProductBrowserFilterKind = 'options' | 'boolean' | 'number' | 'text';

/** One attribute the catalogue marks filterable, as the filter bar offers it. */
export interface ProductBrowserFilterAttribute {
  id: string;
  key: string;
  /** Per language; `labelDefault` when the reader's language has none. */
  label: Readonly<Record<string, string>>;
  labelDefault: string;
  kind: ProductBrowserFilterKind;
  /** `variant` for a variant axis (`isVariantAxis`), else `product`. */
  level: 'product' | 'variant';
  /**
   * An option attribute's options, when the attribute list carries them; absent, the filter bar
   * reads them from `/attributes/:id/options` when the attribute is chosen.
   */
  options?: readonly ProductBrowserFilterOption[] | undefined;
}

export interface ProductBrowserFilterOption {
  value: string;
  label: Readonly<Record<string, string>>;
  labelDefault: string;
}

interface AttributeByFlagRow {
  id: string;
  key: string;
  label?: Record<string, string> | null;
  labelDefault: string;
  valueType: string;
  isVariantAxis?: boolean;
  /** Option attributes, once the catalogue's by-flag reply carries them. */
  options?: Array<{ value: string; label?: Record<string, string> | null; labelDefault: string }>;
}

const BY_FLAG_PATH = '/api/v1/admin/catalog/attributes/by-flag';

function filterKindOf(valueType: string): ProductBrowserFilterKind | null {
  switch (valueType) {
    case 'select':
    case 'multiselect':
    case 'enum':
      return 'options';
    case 'boolean':
      return 'boolean';
    case 'number':
    case 'price':
      return 'number';
    // A Page Builder document has no value to match.
    case 'page_builder':
      return null;
    default:
      return 'text';
  }
}

/**
 * The filterable attributes (`by-flag?flag=isFilterable`), each with its level. A row that
 * carries `isVariantAxis` is taken at its word; when any row does not, the variant axes are
 * read from `by-flag?flag=isVariantAxis` instead, so the bar groups correctly against a
 * catalogue that answers the flag list only. An option attribute's `options`, when the row
 * carries them, are kept, so the bar need not ask for them.
 */
export async function fetchFilterableAttributes(): Promise<ProductBrowserFilterAttribute[]> {
  const res = await apiClient.get<{ data: { items: AttributeByFlagRow[] } }>(`${BY_FLAG_PATH}?flag=isFilterable`);
  const rows = res.data.items;
  let axisKeys: ReadonlySet<string> | null = null;
  if (rows.some((row) => typeof row.isVariantAxis !== 'boolean')) {
    const axes = await apiClient.get<{ data: { items: AttributeByFlagRow[] } }>(`${BY_FLAG_PATH}?flag=isVariantAxis`);
    axisKeys = new Set(axes.data.items.map((row) => row.key));
  }
  const out: ProductBrowserFilterAttribute[] = [];
  for (const row of rows) {
    const kind = filterKindOf(row.valueType);
    if (kind === null) continue;
    const variant = typeof row.isVariantAxis === 'boolean' ? row.isVariantAxis : (axisKeys?.has(row.key) ?? false);
    out.push({
      id: row.id,
      key: row.key,
      label: row.label ?? {},
      labelDefault: row.labelDefault,
      kind,
      level: variant ? 'variant' : 'product',
      ...(kind === 'options' && Array.isArray(row.options)
        ? { options: row.options.map((o) => ({ value: o.value, label: o.label ?? {}, labelDefault: o.labelDefault })) }
        : {}),
    });
  }
  return out;
}

/** An option attribute's values (`/attributes/:id/options`). */
export async function fetchAttributeFilterOptions(attributeId: string): Promise<ProductBrowserFilterOption[]> {
  const res = await apiClient.get<{ data: { items: ProductBrowserFilterOption[] } }>(
    `/api/v1/admin/catalog/attributes/${encodeURIComponent(attributeId)}/options`,
  );
  return res.data.items.map((o) => ({ value: o.value, label: o.label ?? {}, labelDefault: o.labelDefault }));
}

/**
 * The attribute key a list failure refuses: a 400 `FILTER_NOT_ALLOWED` answers the key its
 * `details[].path` names (`filter[attr.<key>]`), or `''` when it names none. Any other failure
 * answers `null`. Read by shape, so it holds whichever copy of the client threw.
 */
export function refusedAttributeFilterKey(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const { status, envelope } = error as { status?: unknown; envelope?: { error?: { code?: unknown; details?: unknown } } };
  if (status !== 400 || envelope?.error?.code !== 'FILTER_NOT_ALLOWED') return null;
  const details = envelope.error.details;
  if (Array.isArray(details)) {
    for (const detail of details) {
      const path = (detail as { path?: unknown } | null)?.path;
      const match = typeof path === 'string' ? /^filter\[attr\.(.+)\]$/.exec(path) : null;
      if (match) return match[1]!;
    }
  }
  return '';
}
