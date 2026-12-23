import { useMemo } from 'react';
import { useAdminName } from '@endora-commerce/admin-kit/lib';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Combobox } from '@endora-commerce/admin-kit/ui';
import type { LandingReferences } from '../lib/use-references.js';

/**
 * One category, from the list the screen already read through this module's own route. The kit's
 * `CategorySelect` reads the catalogue's endpoint, which an operator of landing pages may not open.
 * A subcategory is described by the categories above it, so two of one name can be told apart.
 */
export interface LandingCategorySelectProps {
  readonly references: Pick<LandingReferences, 'categories' | 'read'>;
  readonly value: string;
  readonly onChange: (categoryId: string) => void;
  readonly label: string;
  readonly placeholder: string;
  readonly id?: string;
  readonly describedBy?: string | undefined;
  readonly invalid?: boolean;
  readonly required?: boolean;
  readonly disabled?: boolean;
}

export function LandingCategorySelect({ references, value, onChange, label, placeholder, id, describedBy, invalid, required, disabled }: LandingCategorySelectProps) {
  const t = useTranslation('filter_landing_pages');
  const name = useAdminName();
  const { categories, read } = references;
  const options = useMemo(() => {
    const byId = new Map(categories.map((category) => [category.id, category]));
    return categories.map((category) => {
      const above: string[] = [];
      const seen = new Set([category.id]);
      for (let parent = byId.get(category.parentCategoryId ?? ''); parent !== undefined && !seen.has(parent.id); parent = byId.get(parent.parentCategoryId ?? '')) {
        seen.add(parent.id);
        above.unshift(name(parent.name, parent.slug));
      }
      return { value: category.id, label: name(category.name, category.slug), description: above.length === 0 ? category.slug : above.join(' › ') };
    });
  }, [categories, name]);
  return (
    <Combobox<string>
      options={options}
      value={value === '' ? null : value}
      onChange={(next) => onChange(next ?? '')}
      loading={read.categories === 'loading'}
      clearable
      disabled={disabled ?? false}
      placeholder={placeholder}
      {...(read.categories === 'failed' ? { emptyMessage: t('form.categoriesUnread') } : {})}
      ariaLabel={label}
      ariaDescribedBy={describedBy}
      invalid={invalid ?? false}
      ariaRequired={required ?? false}
      {...(id === undefined ? {} : { id })}
    />
  );
}
