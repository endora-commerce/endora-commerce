import { useId, type ReactNode } from 'react';
import { ITEMS_TABLE_LIMITS } from '@endora-commerce/contracts';
import { Checkbox, Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { EntriesField } from './EntriesField.js';
import { NO_FIELDS, useCollection } from './collections-context.js';
import { asRecord, text, type Entry } from './shared.js';

/**
 * The **Detail row** field (FR-040): a switch, then up to eight entries, each a
 * field with a label and a rule (*Only if it has a value* by default, *Always*,
 * *Never*), printed under a line as "label: value" joined by the separator.
 */
export interface DetailRowFieldProps {
  readonly value: unknown;
  readonly onChange: (next: Entry) => void;
  readonly readOnly?: boolean;
}

export function DetailRowField({ value, onChange, readOnly = false }: DetailRowFieldProps): ReactNode {
  const t = useTranslation('document_templates');
  const base = useId();
  const collection = useCollection();
  const row = asRecord(value);
  const enabled = row['enabled'] === true || row['enabled'] === 'true';
  const set = (patch: Entry): void => onChange({ ...row, ...patch });

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{t('itemsTable.detailRow.title')}</legend>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={enabled} disabled={readOnly} onChange={(event) => set({ enabled: event.target.checked })} />
        {t('itemsTable.detailRow.enable')}
      </label>
      {enabled ? (
        <>
          <EntriesField
            fields={collection?.fields ?? NO_FIELDS}
            value={row['entries']}
            onChange={(entries) => set({ entries })}
            readOnly={readOnly}
            listLabel={t('itemsTable.detailRow.entries')}
            limitText={t('itemsTable.detailRow.limit', { max: ITEMS_TABLE_LIMITS.maxDetailEntries })}
          />
          <div className="grid grid-cols-3 gap-2">
            <div>
              <Label htmlFor={`${base}-separator`}>{t('itemsTable.detailRow.separator')}</Label>
              <Input
                id={`${base}-separator`}
                value={text(row['separator'], ' · ')}
                maxLength={ITEMS_TABLE_LIMITS.maxSeparatorLength}
                onChange={(event) => set({ separator: event.target.value })}
              />
            </div>
            <div>
              <Label htmlFor={`${base}-size`}>{t('itemsTable.detailRow.fontSize')}</Label>
              <Input
                id={`${base}-size`}
                type="number"
                min={6}
                max={14}
                value={typeof row['fontSize'] === 'number' ? row['fontSize'] : 8}
                onChange={(event) => {
                  const n = Number(event.target.value);
                  if (Number.isFinite(n)) set({ fontSize: Math.min(14, Math.max(6, n)) });
                }}
              />
            </div>
            <label className="flex items-end gap-2 pb-2 text-sm">
              <Checkbox checked={row['italics'] !== false && row['italics'] !== 'false'} onChange={(event) => set({ italics: event.target.checked })} />
              {t('itemsTable.detailRow.italics')}
            </label>
          </div>
        </>
      ) : null}
    </fieldset>
  );
}
