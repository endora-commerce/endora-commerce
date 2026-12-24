'use client';

import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';
import type { Field } from '@puckeditor/core';
import { PB_DATA_METADATA, PB_FIELD_INPUT_CLASS, useContentLocale } from '@endora-commerce/page-builder-core';
import { categoryHasSlug, pickLocalized } from '@endora-commerce/contracts';
import { ChevronDown, ChevronRight, Search, X } from 'lucide-react';
import { apiClient, normalize } from '@endora-commerce/admin-kit/lib';
import { Button } from '@endora-commerce/admin-kit/ui';
import { ModalDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/** The page builder's field input class (feature 163, T116: Puck's own class name went stale in 0.23). */
const inputClassName = PB_FIELD_INPUT_CLASS;
/** Match shadcn Button `h-9` — Puck's input padding is taller by default. */
const pickerInputClassName = `${inputClassName} !box-border !h-9 !min-h-9 !py-0 !px-3 !text-sm leading-9`;
const pickerButtonClass = 'h-9 shrink-0 px-3';

function FieldShell({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): ReactElement {
  return (
    <div className="flex flex-col gap-1">
      <label className="text-xs font-medium opacity-80">{label}</label>
      {children}
    </div>
  );
}

/** Stable key so modal draft sync does not reset on new array identities each render. */
function slugsKey(slugs: string[]): string {
  return slugs.join('\0');
}

interface AdminProduct {
  id: string;
  slug: string;
  /** Feature 174 (FR-031) — the Global name; the admin list answers no per-language map. */
  name: string;
  sku: string;
  status?: string;
}

interface AdminCategory {
  id: string;
  parentCategoryId: string | null;
  name: Record<string, string>;
  slug: string;
  /** The slugs the 0.117.0 upgrade replaced: a stored selection may still name one (issue #3087). */
  formerSlugs?: string[];
  sortOrder: number;
}

interface CategoryOption {
  slug: string;
  formerSlugs?: string[];
  label: string;
}

/**
 * A category's name in the language being edited: categories keep their per-language map (feature
 * 174, `contracts/readers.md` "Not readers"); a product's name is one Global string, read as it is.
 * Issue #2602 — `pickLocalized`'s order (exact, primary, English, any name), not Polish first.
 */
function pickCategoryName(name: Record<string, string> | string, fallback: string, language: string): string {
  if (typeof name === 'string') return name || fallback;
  return pickLocalized(name, language) || fallback;
}

/** Feature 174 (FR-031) — the product's Global name, else the fallback. */
function productTitle(name: string, fallback: string): string {
  return name || fallback;
}

function flattenCategories(categories: AdminCategory[], language: string): CategoryOption[] {
  const byParent = new Map<string | null, AdminCategory[]>();
  for (const cat of categories) {
    const key = cat.parentCategoryId;
    const list = byParent.get(key) ?? [];
    list.push(cat);
    byParent.set(key, list);
  }
  const walk = (parentId: string | null, level: number): CategoryOption[] => {
    const nodes = byParent.get(parentId) ?? [];
    return nodes.flatMap((cat) => {
      const prefix = level > 0 ? `${'—'.repeat(level)} ` : '';
      return [
        {
          slug: cat.slug,
          ...(cat.formerSlugs ? { formerSlugs: cat.formerSlugs } : {}),
          label: `${prefix}${pickCategoryName(cat.name, cat.slug, language)}`,
        },
        ...walk(cat.id, level + 1),
      ];
    });
  };
  return walk(null, 0);
}

/**
 * The categories as options, named in the language being edited (the builder names it through
 * `PageBuilderContentLocaleProvider`); outside a builder, in the admin's (issue #2602).
 */
function useCategoryOptions(): { categories: CategoryOption[]; loading: boolean } {
  const [rows, setRows] = useState<AdminCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const { language: adminLanguage } = useTranslationContext();
  const language = useContentLocale() ?? adminLanguage;

  useEffect(() => {
    let cancelled = false;
    void (async (): Promise<void> => {
      setLoading(true);
      try {
        const res = await apiClient.get<{ data: AdminCategory[] }>('/api/v1/admin/catalog/categories');
        if (!cancelled) setRows(res.data);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return (): void => {
      cancelled = true;
    };
  }, []);

  const categories = useMemo(() => flattenCategories(rows, language), [rows, language]);
  return { categories, loading };
}

/**
 * A catalogue search in the kit's `ModalDialog`, on the `overlay` layer above the
 * fullscreen builder: focus trapped, Escape closes it, focus returns to the
 * field's button (issue #1493, UX audit CONTENT-03). Each search draws its own
 * Cancel / Apply row, so the shell adds no second close button.
 */
function ModalShell({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}): ReactElement {
  return (
    <ModalDialog layer="overlay" title={title} onClose={onClose} widthClassName="max-w-2xl">
      {children}
    </ModalDialog>
  );
}

function ProductSearchModal({
  open,
  selectedSlugs,
  multiple = true,
  onClose,
  onApply,
}: {
  open: boolean;
  selectedSlugs: string[];
  multiple?: boolean;
  onClose: () => void;
  onApply: (slugs: string[]) => void;
}): ReactElement | null {
  const t = useTranslation('core');
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<'all' | 'active' | 'inactive'>('active');
  const [page, setPage] = useState(0);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState<string[]>(selectedSlugs);
  const pageSize = 20;

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('pageSize', String(pageSize));
      if (query.trim()) params.set('q', query.trim());
      if (status !== 'all') params.set('status', status);
      const res = await apiClient.get<{
        data: AdminProduct[];
        pagination: { total: number };
      }>(`/api/v1/admin/catalog/products?${params.toString()}`);
      setProducts(res.data);
      setTotal(res.pagination.total);
    } finally {
      setLoading(false);
    }
  }, [page, query, status]);

  const selectedKey = slugsKey(selectedSlugs);

  useEffect(() => {
    if (!open) return;
    setDraft(selectedKey ? selectedKey.split('\0') : []);
    setPage(0);
  }, [open, selectedKey]);

  useEffect(() => {
    if (!open) return undefined;
    const id = window.setTimeout(() => void load(), 250);
    return (): void => window.clearTimeout(id);
  }, [open, load]);

  const toggle = (slug: string): void => {
    if (multiple) {
      setDraft((prev) => (prev.includes(slug) ? prev.filter((s) => s !== slug) : [...prev, slug]));
      return;
    }
    // Single-select: apply immediately (same UX as asset picker).
    onApply([slug]);
    onClose();
  };

  if (!open) return null;

  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  return (
    <ModalShell title={t('pageBuilder.catalogPicker.selectProducts')} onClose={onClose}>
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[12rem] flex-1">
            <Search aria-hidden="true" className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 opacity-50" />
            <input
              type="text"
              className={`${inputClassName} pl-8`}
              aria-label={t('pageBuilder.catalogPicker.searchProducts')}
              value={query}
              onChange={(e): void => {
                setQuery(e.target.value);
                setPage(0);
              }}
              placeholder={`${t('pageBuilder.catalogPicker.searchProducts')}…`}
            />
          </div>
          <select
            className={inputClassName}
            aria-label={t('pageBuilder.catalogPicker.statusLabel')}
            value={status}
            onChange={(e): void => {
              setStatus(e.target.value as typeof status);
              setPage(0);
            }}
          >
            <option value="all">{t('pageBuilder.catalogPicker.status.all')}</option>
            <option value="active">{t('pageBuilder.catalogPicker.status.active')}</option>
            <option value="inactive">{t('pageBuilder.catalogPicker.status.inactive')}</option>
          </select>
        </div>

        <div className="rounded-md border" aria-busy={loading}>
          {loading ? (
            <p className="p-4 text-sm text-muted-foreground">{t('common.state.loading')}</p>
          ) : products.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('pageBuilder.catalogPicker.noProducts')}</p>
          ) : (
            <ul className="divide-y">
              {products.map((product) => {
                const checked = draft.includes(product.slug);
                return (
                  <li key={product.id}>
                    <label className="flex cursor-pointer items-start gap-3 px-3 py-2 hover:bg-muted/40">
                      <input
                        type={multiple ? 'checkbox' : 'radio'}
                        name="product-pick"
                        className="mt-1"
                        checked={checked}
                        onChange={(): void => toggle(product.slug)}
                      />
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">
                          {productTitle(product.name, product.slug)}
                        </span>
                        <span className="block font-mono text-xs text-muted-foreground">
                          {product.sku} · {product.slug}
                        </span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {t('pageBuilder.catalogPicker.selectedCount', { count: draft.length })} ·{' '}
            {t('common.pagination.pageXofY', { page: page + 1, total: pageCount })}
          </span>
          <div className="flex gap-2">
            <Button type="button" variant="outline" size="sm" disabled={page <= 0} onClick={(): void => setPage((p) => p - 1)}>
              {t('common.pagination.previous')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={page + 1 >= pageCount}
              onClick={(): void => setPage((p) => p + 1)}
            >
              {t('common.pagination.next')}
            </Button>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t pt-3">
          <Button type="button" variant="outline" onClick={onClose}>
            {t('common.action.cancel')}
          </Button>
          {multiple ? (
            <Button
              type="button"
              onClick={(): void => {
                onApply(draft);
                onClose();
              }}
            >
              {t('pageBuilder.catalogPicker.applySelection')}
            </Button>
          ) : null}
        </div>
      </div>
    </ModalShell>
  );
}

function CategorySearchModal({
  open,
  selectedSlugs,
  multiple,
  onClose,
  onApply,
}: {
  open: boolean;
  selectedSlugs: string[];
  multiple: boolean;
  onClose: () => void;
  onApply: (slugs: string[]) => void;
}): ReactElement | null {
  const t = useTranslation('core');
  const { categories, loading } = useCategoryOptions();
  const [query, setQuery] = useState('');
  const [draft, setDraft] = useState<string[]>(selectedSlugs);

  const selectedKey = slugsKey(selectedSlugs);

  useEffect(() => {
    if (!open) return;
    setDraft(selectedKey ? selectedKey.split('\0') : []);
    setQuery('');
  }, [open, selectedKey]);

  const filtered = useMemo(() => {
    const needle = normalize(query);
    if (!needle) return categories;
    return categories.filter(
      (c) => normalize(c.label).includes(needle) || normalize(c.slug).includes(needle),
    );
  }, [categories, query]);

  if (!open) return null;

  const chosen = (category: CategoryOption, slugs: string[]): boolean =>
    slugs.some((slug) => categoryHasSlug(category, slug));

  const toggle = (category: CategoryOption): void => {
    if (multiple) {
      setDraft((prev) =>
        chosen(category, prev) ? prev.filter((slug) => !categoryHasSlug(category, slug)) : [...prev, category.slug],
      );
      return;
    }
    onApply([category.slug]);
    onClose();
  };

  return (
    <ModalShell
      title={multiple ? t('pageBuilder.catalogPicker.selectCategories') : t('pageBuilder.catalogPicker.selectCategory')}
      onClose={onClose}
    >
      <div className="space-y-3">
        <input
          type="text"
          className={inputClassName}
          aria-label={t('pageBuilder.catalogPicker.filterCategories')}
          value={query}
          onChange={(e): void => setQuery(e.target.value)}
          placeholder={`${t('pageBuilder.catalogPicker.filterCategories')}…`}
        />
        <div className="max-h-80 overflow-y-auto rounded-md border" aria-busy={loading}>
          {loading ? (
            <p className="p-4 text-sm text-muted-foreground">{t('common.state.loading')}</p>
          ) : filtered.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">{t('pageBuilder.catalogPicker.noCategories')}</p>
          ) : (
            <ul className="divide-y">
              {filtered.map((cat) => {
                const checked = chosen(cat, draft);
                return (
                  <li key={cat.slug}>
                    <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/40">
                      <input
                        type={multiple ? 'checkbox' : 'radio'}
                        name="category-pick"
                        checked={checked}
                        onChange={(): void => toggle(cat)}
                      />
                      <span className="text-sm">{cat.label}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t pt-3">
          <Button type="button" variant="outline" onClick={onClose}>
            {t('common.action.cancel')}
          </Button>
          {multiple ? (
            <Button
              type="button"
              onClick={(): void => {
                onApply(draft);
                onClose();
              }}
            >
              {t('pageBuilder.catalogPicker.apply')}
            </Button>
          ) : null}
        </div>
      </div>
    </ModalShell>
  );
}

function SelectedItemsList({
  items,
  onRemove,
  emptyLabel,
}: {
  items: { slug: string; label: string }[];
  onRemove: (slug: string) => void;
  emptyLabel: string;
}): ReactElement {
  const [open, setOpen] = useState(items.length > 0);

  useEffect(() => {
    if (items.length > 0) setOpen(true);
  }, [items.length]);

  return (
    <div className="rounded-md border">
      <button
        type="button"
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs font-medium"
        onClick={(): void => setOpen((v) => !v)}
      >
        {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        Selected ({items.length})
      </button>
      {open ? (
        <ul className="max-h-40 divide-y overflow-y-auto border-t">
          {items.length === 0 ? (
            <li className="px-3 py-2 text-xs text-muted-foreground">{emptyLabel}</li>
          ) : (
            items.map((item) => (
              <li key={item.slug} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 hover:bg-muted"
                  aria-label={`Remove ${item.label}`}
                  onClick={(): void => onRemove(item.slug)}
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </li>
            ))
          )}
        </ul>
      ) : null}
    </div>
  );
}

function ProductSlugsFieldControl({
  value,
  onChange,
  readOnly,
  label,
}: {
  value: string[] | undefined;
  onChange: (v: string[]) => void;
  readOnly?: boolean;
  label: string;
}): ReactElement {
  const selected = Array.isArray(value) ? value : [];
  const [modalOpen, setModalOpen] = useState(false);
  const [labels, setLabels] = useState<Record<string, string>>({});

  useEffect(() => {
    if (selected.length === 0) {
      setLabels({});
      return;
    }
    let cancelled = false;
    void (async (): Promise<void> => {
      try {
        const params = new URLSearchParams();
        params.set('pageSize', '50');
        const res = await apiClient.get<{ data: AdminProduct[] }>(
          `/api/v1/admin/catalog/products?${params.toString()}`,
        );
        if (cancelled) return;
        const next: Record<string, string> = {};
        for (const product of res.data) {
          if (selected.includes(product.slug)) {
            next[product.slug] = `${productTitle(product.name, product.slug)} (${product.sku})`;
          }
        }
        for (const slug of selected) {
          if (!next[slug]) next[slug] = slug;
        }
        setLabels(next);
      } catch {
        if (!cancelled) {
          setLabels(Object.fromEntries(selected.map((slug) => [slug, slug])));
        }
      }
    })();
    return (): void => {
      cancelled = true;
    };
  }, [selected]);

  const listItems = selected.map((slug) => ({ slug, label: labels[slug] ?? slug }));

  return (
    <FieldShell label={label}>
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          className={pickerButtonClass}
          disabled={readOnly === true}
          onClick={(): void => setModalOpen(true)}
        >
          Select products
        </Button>
        <SelectedItemsList
          items={listItems}
          emptyLabel="No products selected yet."
          onRemove={(slug): void => onChange(selected.filter((s) => s !== slug))}
        />
      </div>
      <ProductSearchModal
        open={modalOpen}
        selectedSlugs={selected}
        onClose={(): void => setModalOpen(false)}
        onApply={onChange}
      />
    </FieldShell>
  );
}

function CategorySlugsFieldControl({
  value,
  onChange,
  readOnly,
  label,
}: {
  value: string[] | undefined;
  onChange: (v: string[]) => void;
  readOnly?: boolean;
  label: string;
}): ReactElement {
  const selected = Array.isArray(value) ? value : [];
  const { categories } = useCategoryOptions();
  const [modalOpen, setModalOpen] = useState(false);
  const listItems = selected.map((slug) => ({
    slug,
    label: categories.find((category) => categoryHasSlug(category, slug))?.label ?? slug,
  }));

  return (
    <FieldShell label={label}>
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          className={pickerButtonClass}
          disabled={readOnly === true}
          onClick={(): void => setModalOpen(true)}
        >
          Select categories
        </Button>
        <SelectedItemsList
          items={listItems}
          emptyLabel="No categories selected yet."
          onRemove={(slug): void => onChange(selected.filter((s) => s !== slug))}
        />
      </div>
      <CategorySearchModal
        open={modalOpen}
        selectedSlugs={selected}
        multiple
        onClose={(): void => setModalOpen(false)}
        onApply={onChange}
      />
    </FieldShell>
  );
}

export function SingleCategoryFieldControl({
  value,
  onChange,
  readOnly,
  label,
}: {
  value: string | undefined;
  onChange: (v: string) => void;
  readOnly?: boolean;
  label: string;
}): ReactElement {
  const { categories, loading } = useCategoryOptions();
  const [modalOpen, setModalOpen] = useState(false);
  const selected = typeof value === 'string' ? value : '';
  const selectedLabel = categories.find((c) => categoryHasSlug(c, selected))?.label ?? selected;

  const selectedSlugs = useMemo(() => (selected ? [selected] : []), [selected]);

  return (
    <FieldShell label={label}>
      <div className="space-y-2">
        <div className="flex items-center gap-2">
          <input
            className={`${pickerInputClassName} min-w-0 flex-1`}
            readOnly
            value={selectedLabel || '— Not selected —'}
          />
          <Button
            type="button"
            variant="outline"
            className={pickerButtonClass}
            disabled={readOnly === true || loading}
            onClick={(): void => setModalOpen(true)}
          >
            Select
          </Button>
        </div>
      </div>
      <CategorySearchModal
        open={modalOpen}
        selectedSlugs={selectedSlugs}
        multiple={false}
        onClose={(): void => setModalOpen(false)}
        onApply={(slugs): void => onChange(slugs[0] ?? '')}
      />
    </FieldShell>
  );
}

export function SingleProductFieldControl({
  value,
  onChange,
  readOnly,
  label,
}: {
  value: string | undefined;
  onChange: (v: string) => void;
  readOnly?: boolean;
  label: string;
}): ReactElement {
  const selected = typeof value === 'string' ? value : '';
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState(selected);

  useEffect(() => {
    if (!selected) {
      setSelectedLabel('');
      return;
    }
    let cancelled = false;
    void (async (): Promise<void> => {
      try {
        const params = new URLSearchParams();
        params.set('q', selected);
        params.set('pageSize', '5');
        const res = await apiClient.get<{ data: AdminProduct[] }>(
          `/api/v1/admin/catalog/products?${params.toString()}`,
        );
        const product = res.data.find((p) => p.slug === selected);
        if (!cancelled) {
          setSelectedLabel(
            product ? `${productTitle(product.name, product.slug)} (${product.sku})` : selected,
          );
        }
      } catch {
        if (!cancelled) setSelectedLabel(selected);
      }
    })();
    return (): void => {
      cancelled = true;
    };
  }, [selected]);

  const selectedSlugs = useMemo(() => (selected ? [selected] : []), [selected]);

  return (
    <FieldShell label={label}>
      <div className="flex items-center gap-2">
        <input
          className={`${pickerInputClassName} min-w-0 flex-1`}
          readOnly
          value={selectedLabel || '— Not selected —'}
        />
        <Button
          type="button"
          variant="outline"
          className={pickerButtonClass}
          disabled={readOnly === true}
          onClick={(): void => setModalOpen(true)}
        >
          Select
        </Button>
      </div>
      <ProductSearchModal
        open={modalOpen}
        selectedSlugs={selectedSlugs}
        multiple={false}
        onClose={(): void => setModalOpen(false)}
        onApply={(slugs): void => onChange(slugs[0] ?? '')}
      />
    </FieldShell>
  );
}

export function createProductSlugField(): Field<string, Record<string, unknown>> {
  return {
    type: 'custom',
    label: 'Product',
    metadata: PB_DATA_METADATA,
    render: ({ value, onChange, readOnly, field }): ReactElement => (
      <SingleProductFieldControl
        value={value}
        onChange={onChange}
        {...(readOnly === true ? { readOnly: true } : {})}
        label={field.label ?? 'Product'}
      />
    ),
  };
}

export function createProductSlugsField(): Field<string[], Record<string, unknown>> {
  return {
    type: 'custom',
    label: 'Products',
    metadata: PB_DATA_METADATA,
    render: ({ value, onChange, readOnly, field }): ReactElement => (
      <ProductSlugsFieldControl
        value={value}
        onChange={onChange}
        {...(readOnly === true ? { readOnly: true } : {})}
        label={field.label ?? 'Products'}
      />
    ),
  };
}

export function createCategorySlugField(): Field<string, Record<string, unknown>> {
  return {
    type: 'custom',
    label: 'Category',
    metadata: PB_DATA_METADATA,
    render: ({ value, onChange, readOnly, field }): ReactElement => (
      <SingleCategoryFieldControl
        value={value}
        onChange={onChange}
        {...(readOnly === true ? { readOnly: true } : {})}
        label={field.label ?? 'Category'}
      />
    ),
  };
}

export function createCategorySlugsField(): Field<string[], Record<string, unknown>> {
  return {
    type: 'custom',
    label: 'Categories',
    metadata: PB_DATA_METADATA,
    render: ({ value, onChange, readOnly, field }): ReactElement => (
      <CategorySlugsFieldControl
        value={value}
        onChange={onChange}
        {...(readOnly === true ? { readOnly: true } : {})}
        label={field.label ?? 'Categories'}
      />
    ),
  };
}
