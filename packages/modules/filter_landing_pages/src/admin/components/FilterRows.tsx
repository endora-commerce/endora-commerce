import { Plus, Trash2 } from 'lucide-react';
import { LANDING_FILTER_ATTRIBUTES_MAX, LANDING_FILTER_VALUES_MAX } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Button, FormField, MultiCombobox, Select } from '@endora-commerce/admin-kit/ui';
import { filterRow, valueCount, type FilterRow } from '../lib/draft.js';
import type { FilterableAttribute } from '../lib/api.js';
import type { ReadStatus } from '../lib/use-references.js';

/**
 * The page's filters (FR-002): one row per attribute, each with the values the page shows. An
 * attribute or a value the catalogue no longer offers stays in its row, named as such, so a page
 * that needs attention can be read and repaired rather than silently changed. That is only said once
 * the attributes were read: while they load a row is blank, and when the read failed the stored keys
 * are shown with one note.
 */
export interface FilterRowsProps {
  readonly rows: readonly FilterRow[];
  readonly attributes: readonly FilterableAttribute[];
  readonly attributesRead: ReadStatus;
  readonly disabled: boolean;
  readonly canWrite: boolean;
  readonly onChange: (rows: FilterRow[]) => void;
  /** A refusal of the check or the save about a row, by the row's key: it stays with its row. */
  readonly rowError: (key: string) => string | undefined;
}

export function FilterRows({ rows, attributes, attributesRead, disabled, canWrite, onChange, rowError }: FilterRowsProps) {
  const t = useTranslation('filter_landing_pages');
  const full = rows.length >= LANDING_FILTER_ATTRIBUTES_MAX || valueCount(rows) >= LANDING_FILTER_VALUES_MAX;
  const loading = attributesRead === 'loading';

  const update = (key: string, next: Partial<FilterRow>): void => onChange(rows.map((row) => (row.key === key ? { ...row, ...next } : row)));

  return (
    <div className="space-y-3">
      {attributesRead === 'failed' ? <p className="text-sm text-muted-foreground">{t('filters.unread')}</p> : null}
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t('filters.empty')}</p> : null}
      {rows.map((row, position) => {
        const known = attributes.find((attribute) => attribute.attributeKey === row.attributeKey);
        const taken = new Set(rows.filter((other) => other.key !== row.key).map((other) => other.attributeKey));
        const error = rowError(row.key);
        const options = (known?.options ?? []).map((option) => ({ value: option.value, label: option.label }));
        for (const value of row.values) {
          if (!options.some((option) => option.value === value)) options.push({ value, label: attributesRead === 'ready' ? t('filters.valueGone', { value }) : value });
        }
        return (
          <fieldset key={row.key} className="grid gap-3 rounded-md border border-border p-3 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] md:items-start">
            <legend className="sr-only">{t('filters.row', { number: position + 1 })}</legend>
            <FormField label={t('filters.attribute')} required>
              <Select value={row.attributeKey} disabled={disabled || loading} aria-busy={loading || undefined} onChange={(event) => update(row.key, { attributeKey: event.target.value, values: [] })}>
                <option value="">{t('filters.attribute.placeholder')}</option>
                {attributes
                  .filter((attribute) => !taken.has(attribute.attributeKey))
                  .map((attribute) => (
                    <option key={attribute.attributeKey} value={attribute.attributeKey}>
                      {attribute.label}
                    </option>
                  ))}
                {row.attributeKey !== '' && known === undefined ? (
                  <option value={row.attributeKey}>{loading ? '' : attributesRead === 'ready' ? t('filters.attributeGone', { attribute: row.attributeKey }) : row.attributeKey}</option>
                ) : null}
              </Select>
            </FormField>
            <FormField label={t('filters.values')} required error={error}>
              {/* The render prop: `MultiCombobox` takes the wiring by its own prop names, not as `aria-*`. */}
              {(control) => (
                <MultiCombobox
                  id={control.id}
                  ariaLabel={t('filters.values')}
                  ariaDescribedBy={control['aria-describedby']}
                  invalid={control['aria-invalid'] === true}
                  options={options}
                  value={loading ? [] : [...row.values]}
                  disabled={disabled || loading || row.attributeKey === ''}
                  placeholder={loading ? '' : t('filters.values.placeholder')}
                  onChange={(values) => update(row.key, { values })}
                />
              )}
            </FormField>
            {canWrite ? (
              // Alone on its line below `md`, so it says what it does there; beside the row it is the icon.
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="justify-self-start max-md:min-h-11 md:size-11 md:self-end md:p-0 lg:size-9"
                aria-label={t('filters.remove', { number: position + 1 })}
                disabled={disabled}
                onClick={() => onChange(rows.filter((other) => other.key !== row.key))}
              >
                <Trash2 aria-hidden="true" />
                <span className="md:sr-only">{t('filters.removeShort')}</span>
              </Button>
            ) : null}
          </fieldset>
        );
      })}
      {canWrite ? (
        <Button type="button" variant="outline" size="sm" disabled={disabled || loading || full} onClick={() => onChange([...rows, filterRow()])}>
          <Plus aria-hidden="true" /> {t('filters.add')}
        </Button>
      ) : null}
    </div>
  );
}
