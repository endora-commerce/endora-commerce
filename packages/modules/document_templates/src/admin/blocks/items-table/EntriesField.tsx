import { useCallback, useId, useMemo, useState, type ReactNode } from 'react';
import { ITEMS_TABLE_LIMITS, type DocumentFieldDefinition } from '@endora-commerce/contracts';
import { Button, Input, Label, Select } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { FieldPicker, InternalBadge } from './FieldPicker.js';
import { asList, FieldName, opOf, text, useListReorder, type Entry } from './shared.js';

/**
 * A list of up to eight entries, each a field with a label and a rule (*Only if it has a value* by
 * default, *Always*, *Never*): what the detail row prints under a line (FR-040), and what a column
 * prints under its value (issue #3418).
 */
export interface EntriesFieldProps {
  readonly fields: readonly DocumentFieldDefinition[];
  readonly value: unknown;
  readonly onChange: (next: Entry[]) => void;
  readonly readOnly?: boolean;
  /** Names the list. */
  readonly listLabel: string;
  /** Said when the list is full. */
  readonly limitText: string;
}

export const ENTRY_VISIBILITY = ['has_value', 'always', 'never'] as const;
export const ENTRY_VISIBILITY_KEY: Record<(typeof ENTRY_VISIBILITY)[number], string> = {
  has_value: 'itemsTable.visibility.hasValue',
  always: 'itemsTable.visibility.always',
  never: 'itemsTable.visibility.never',
};

export function EntriesField({ fields, value, onChange, readOnly = false, listLabel, limitText }: EntriesFieldProps): ReactNode {
  const t = useTranslation('document_templates');
  const base = useId();
  const byPath = useMemo(() => new Map(fields.map((field) => [field.path, field])), [fields]);
  const entries = asList(value);
  const [picking, setPicking] = useState(false);
  const nameOf = useCallback(
    (entry: Entry): string => text(entry['label']).trim() || byPath.get(text(entry['field']))?.label || text(entry['field']),
    [byPath],
  );
  const { announcer, buttons } = useListReorder(entries, nameOf, onChange, readOnly);
  const atLimit = entries.length >= ITEMS_TABLE_LIMITS.maxDetailEntries;

  return (
    <>
      {announcer}
      <ol className="space-y-2" aria-label={listLabel}>
        {entries.map((entry, index) => {
          const path = text(entry['field']);
          const field = byPath.get(path);
          const name = nameOf(entry);
          return (
            <li key={`${index}:${path}`} className="space-y-1 rounded-md border p-2">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1">
                  <FieldName field={field} path={path} />
                </span>
                {field?.audience === 'internal' ? <InternalBadge /> : null}
                {buttons(index)}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label={t('itemsTable.detailRow.remove', { name })}
                  disabled={readOnly}
                  onClick={() => onChange(entries.filter((_, i) => i !== index))}
                >
                  ×
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label htmlFor={`${base}-label-${index}`}>{t('itemsTable.detailRow.label')}</Label>
                  <Input
                    id={`${base}-label-${index}`}
                    value={text(entry['label'])}
                    placeholder={field?.label ?? ''}
                    onChange={(event) => onChange(entries.map((e, i) => (i === index ? { ...e, label: event.target.value } : e)))}
                  />
                </div>
                <div>
                  <Label htmlFor={`${base}-rule-${index}`}>{t('itemsTable.visibility')}</Label>
                  <Select
                    id={`${base}-rule-${index}`}
                    value={opOf(entry['visibleWhen'], 'has_value')}
                    onChange={(event) =>
                      onChange(entries.map((e, i) => (i === index ? { ...e, visibleWhen: { op: event.target.value } } : e)))
                    }
                  >
                    {ENTRY_VISIBILITY.map((op) => (
                      <option key={op} value={op}>
                        {t(ENTRY_VISIBILITY_KEY[op])}
                      </option>
                    ))}
                  </Select>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      {picking ? (
        <FieldPicker
          fields={fields.filter((field) => field.path !== 'row.number')}
          onPick={(field) => {
            onChange([...entries, { field: field.path, label: '', visibleWhen: { op: 'has_value' } }]);
            setPicking(false);
          }}
          onCancel={() => setPicking(false)}
        />
      ) : (
        <div className="space-y-1">
          <Button type="button" variant="outline" size="sm" disabled={readOnly || atLimit} onClick={() => setPicking(true)}>
            {t('itemsTable.detailRow.add')}
          </Button>
          {atLimit ? <p className="text-xs text-muted-foreground">{limitText}</p> : null}
        </div>
      )}
    </>
  );
}
