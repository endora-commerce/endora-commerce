import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  isShortenedHistoryValue,
  type CustomFieldDefinitionDto,
  type RecordHistoryEntry,
} from '@endora-commerce/contracts';
import {
  RecordHistory,
  recordHistoryChanges,
  useRecordHistory,
  type RecordHistoryChange,
} from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { apiClient, useAuth } from '@endora-commerce/admin-kit/lib';
import type { EditorSectionChrome } from '@endora-commerce/admin-kit/ui';
import { readOrganizationHistoryPage } from '../api/history.js';
import { historyActionKey, historyFieldKey } from '../lib/organization-history-labels.js';
import { vatStatusLabelKey } from '../lib/vat-status-label.js';

const NO_VALUE = '—';
const CUSTOM_FIELD_PREFIX = 'customField:';
const DEFINITIONS_URL = '/api/v1/admin/custom-fields/definitions?entityType=organization';
/** The rows that name fields whose values the history does not hold: one statement, not a before and an after. */
const NAMES_ONLY: ReadonlySet<string> = new Set(['changedFields', 'changedCustomFields']);

/** The warehouses the reader's own list names, and what it says of one that is not in it. */
interface KnownWarehouses {
  readonly names: ReadonlyMap<string, string>;
  readonly missing: 'loading' | 'gone' | 'unknown';
}
const LOADING_WAREHOUSES: KnownWarehouses = { names: new Map(), missing: 'loading' };

function isState(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** An audited state with a row per custom field in place of the one `customFieldValues` object. */
function spreadCustomFields(state: unknown): unknown {
  if (!isState(state) || !isState(state['customFieldValues'])) return state;
  const { customFieldValues, ...rest } = state;
  return {
    ...rest,
    ...Object.fromEntries(
      Object.entries(customFieldValues as Record<string, unknown>).map(([key, value]) => [`${CUSTOM_FIELD_PREFIX}${key}`, value]),
    ),
  };
}

function rowsOf(entry: RecordHistoryEntry): RecordHistoryChange[] {
  return recordHistoryChanges({ before: spreadCustomFields(entry.before), after: spreadCustomFields(entry.after) }).filter(
    ({ field, after }) =>
      (field.startsWith(CUSTOM_FIELD_PREFIX) || historyFieldKey(field) !== null) &&
      !(NAMES_ONLY.has(field) && (!Array.isArray(after) || after.length === 0)),
  );
}

export interface OrganizationHistoryProps {
  readonly organizationId: string;
  readonly isPersonal: boolean;
  /** Changes when the Organization was read again: an edit made on the page is the newest entry here. */
  readonly reloadKey?: string | number;
  readonly chrome?: EditorSectionChrome;
}

/**
 * An Organization's change history (issue #1031): what was done, by whom and
 * when, newest first, with the value before and after for the fields this
 * module keeps values of. A field changed without a stored value — an older
 * entry, an address, a page-builder field — is named, and nothing is guessed.
 * A code or an id is never shown.
 */
export function OrganizationHistory({ organizationId, isPersonal, reloadKey, chrome }: OrganizationHistoryProps): ReactNode {
  const own = useTranslation('organizations');
  const t = useTranslation('core');
  const { language } = useTranslationContext();
  const mayReadCustomFields = useAuth().hasPermission('custom_fields:read');
  const loadPage = useCallback((cursor: string | null) => readOrganizationHistoryPage(organizationId, cursor), [organizationId]);
  const history = useRecordHistory<RecordHistoryEntry>(loadPage, reloadKey);

  const rows = (history.entries ?? []).flatMap(rowsOf);
  const wantsDefinitions =
    mayReadCustomFields && rows.some(({ field }) => field.startsWith(CUSTOM_FIELD_PREFIX) || field === 'changedCustomFields');
  const [definitions, setDefinitions] = useState<readonly CustomFieldDefinitionDto[]>([]);
  useEffect(() => {
    if (!wantsDefinitions) return undefined;
    let live = true;
    apiClient
      .get<{ data: CustomFieldDefinitionDto[] }>(DEFINITIONS_URL)
      .then((response) => {
        if (live) setDefinitions(response.data);
      })
      .catch(() => {
        // Without the definitions a field reads by its key.
        if (live) setDefinitions([]);
      });
    return (): void => {
      live = false;
    };
  }, [wantsDefinitions]);

  // Inactive warehouses too: an older order may name one.
  const wantsWarehouses = rows.some(({ field }) => field === 'fulfilmentStrategyWarehouseOrder');
  const [warehouses, setWarehouses] = useState<KnownWarehouses>(LOADING_WAREHOUSES);
  useEffect(() => {
    if (!wantsWarehouses) return undefined;
    let live = true;
    apiClient
      .get<{ items: Array<{ id: string; name: string }>; total: number }>('/api/v1/admin/warehouses?pageSize=200')
      .then((response) => {
        if (!live) return;
        const names = new Map(response.items.map((warehouse) => [warehouse.id, warehouse.name]));
        // Only a list that is whole proves that a warehouse is gone.
        setWarehouses({ names, missing: response.total > names.size ? 'unknown' : 'gone' });
      })
      .catch(() => {
        // No permission for the inventory, or the module is off.
        if (live) setWarehouses({ names: new Map(), missing: 'unknown' });
      });
    return (): void => {
      live = false;
    };
  }, [wantsWarehouses]);

  const definitionOf = (field: string): CustomFieldDefinitionDto | undefined =>
    definitions.find((definition) => `${CUSTOM_FIELD_PREFIX}${definition.key}` === field);

  const fieldLabel = (field: string): string => {
    if (field.startsWith(CUSTOM_FIELD_PREFIX)) {
      const definition = definitionOf(field);
      return definition ? (definition.label[language] ?? definition.labelDefault) : field.slice(CUSTOM_FIELD_PREFIX.length);
    }
    const key = historyFieldKey(field);
    return key === null ? own('history.field.other') : own(key);
  };

  const customFieldValue = (field: string, raw: unknown): string => {
    const definition = definitionOf(field);
    const word = (value: unknown): string => {
      const option = definition?.options.find((candidate) => candidate.value === value);
      return option ? (option.label[language] ?? option.labelDefault) : String(value);
    };
    return Array.isArray(raw) ? raw.map(word).join(', ') : word(raw);
  };

  const missingWarehouse = (): string => {
    if (warehouses.missing === 'loading') return '…';
    return own(warehouses.missing === 'gone' ? 'history.value.formerWarehouse' : 'history.value.unnamedWarehouse');
  };

  const renderValue = (field: string, raw: unknown): string => {
    if (isShortenedHistoryValue(raw)) return own('history.value.shortened', { value: renderValue(field, raw.value) });
    if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) {
      return field === 'fulfilmentStrategy' ? t('fulfilment.inherit') : NO_VALUE;
    }
    if (field === 'isPersonal') return own(raw === true ? 'history.value.person' : 'history.value.company');
    if (typeof raw === 'boolean') return t(raw ? 'customFields.value.yes' : 'customFields.value.no');
    if (field.startsWith(CUSTOM_FIELD_PREFIX)) return customFieldValue(field, raw);
    switch (field) {
      case 'vatStatus':
        return own(vatStatusLabelKey(raw as Parameters<typeof vatStatusLabelKey>[0], isPersonal));
      case 'status':
        return own(`status.${String(raw)}`);
      case 'creditInheritanceMode':
        return own(`history.value.creditInheritanceMode.${String(raw)}`);
      case 'fulfilmentStrategy':
        return t(`fulfilment.strategy.${String(raw)}`);
      case 'fulfilmentStrategyWarehouseOrder':
        return (raw as unknown[]).map((id) => warehouses.names.get(String(id)) ?? missingWarehouse()).join(', ');
      case 'changedFields':
        return [...new Set((raw as unknown[]).map((name) => fieldLabel(String(name))))].join(', ');
      case 'changedCustomFields':
        return (raw as unknown[]).map((key) => fieldLabel(`${CUSTOM_FIELD_PREFIX}${String(key)}`)).join(', ');
      default:
        return Array.isArray(raw) ? raw.join(', ') : String(raw);
    }
  };

  return (
    <RecordHistory
      history={history}
      copy={{ empty: own('history.empty'), end: own('history.end'), truncated: own('history.truncated') }}
      heading={(entry) => own(historyActionKey(entry.action))}
      changes={rowsOf}
      fieldLabel={fieldLabel}
      renderValue={renderValue}
      renderChange={(change) => (NAMES_ONLY.has(change.field) ? renderValue(change.field, change.after) : undefined)}
      {...(chrome === undefined ? {} : { chrome })}
    />
  );
}
