import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ApiError, apiClient } from '../../lib/index.js';
import { useAdminName } from '../../lib/admin-name.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Combobox, type ComboboxOption } from '../../ui/combobox.js';

/**
 * Single-select catalog-category picker.
 *
 * `GET /api/v1/admin/catalog/categories` returns the full tree flat (no
 * pagination), so the list is fetched once on mount and the <Combobox>
 * filters client-side. Labels are in the admin language, as `useAdminName()`
 * picks a name (#2597: any admin language, then English, then any name, then
 * the slug). The committed value is the category UUID.
 *
 * For multi-select category audiences use <CategoryTreePicker>; this is
 * the flat single-pick variant for "link to one category" fields.
 */

interface AdminCategory {
  id: string;
  name: Record<string, string>;
  slug: string;
  parentCategoryId: string | null;
}

export interface CategorySelectProps {
  value: string | null;
  onChange: (categoryId: string | null) => void;
  placeholder?: string;
  emptyMessage?: string;
  clearable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  /**
   * Ids of the elements describing the field — its hint and, while `invalid`, its error.
   * Forwarded to the combobox's `aria-describedby`; inside a `FormField`, pass the render-prop
   * control's `aria-describedby`.
   */
  ariaDescribedBy?: string | undefined;
  /** The field fails validation: `aria-invalid` and a destructive border on the combobox. */
  invalid?: boolean | undefined;
  /** The field must be answered: `aria-required` on the combobox. */
  ariaRequired?: boolean;
  id?: string;
  className?: string;
}

export function CategorySelect(props: CategorySelectProps): ReactNode {
  const adminName = useAdminName();
  const [categories, setCategories] = useState<AdminCategory[]>([]);
  const [loading, setLoading] = useState(true);
  // The server's sentence when it sent one, `null` for a failure it did not
  // explain — translated at render, so the load effect does not depend on `t`.
  const [error, setError] = useState<{ message: string | null } | null>(null);
  const t = useTranslation('core');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    apiClient
      .get<{ data: AdminCategory[] }>('/api/v1/admin/catalog/categories')
      .then((res) => {
        if (!alive) return;
        setCategories(res.data);
      })
      .catch((err: unknown) => {
        if (!alive) return;
        setError({ message: err instanceof ApiError ? err.envelope.error.message : null });
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return (): void => {
      alive = false;
    };
  }, []);

  const options = useMemo<ComboboxOption<string>[]>(() => {
    // Names are keyed by tag (`pl-PL`), the admin language by its primary
    // subtag (`pl`): `useAdminName` matches one to the other.
    return categories.map((c) => ({
      value: c.id,
      label: adminName(c.name, c.slug),
      description: c.slug,
    }));
  }, [adminName, categories]);

  const errorMessage = error === null ? null : (error.message ?? t('categorySelect.loadError'));
  const emptyMessage = errorMessage ?? props.emptyMessage ?? t('categorySelect.empty');

  return (
    <Combobox<string>
      options={options}
      value={props.value}
      onChange={props.onChange}
      loading={loading}
      clearable={props.clearable ?? true}
      disabled={props.disabled ?? false}
      placeholder={props.placeholder ?? t('categorySelect.placeholder')}
      emptyMessage={emptyMessage}
      ariaLabel={props.ariaLabel ?? t('categorySelect.ariaLabel')}
      ariaDescribedBy={props.ariaDescribedBy}
      invalid={props.invalid ?? false}
      ariaRequired={props.ariaRequired ?? false}
      id={props.id ?? ''}
      className={props.className ?? ''}
    />
  );
}
