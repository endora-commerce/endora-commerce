import { useCallback, useEffect, useState } from 'react';
import type { CustomFieldDefinitionDto, RecordHistoryEntry, RecordHistoryPage } from '@endora-commerce/contracts';
import { useTranslationContext } from '../../i18n/index.js';
import { apiClient, useAuth } from '../../lib/index.js';
import { recordHistoryChanges, useRecordHistory, type RecordHistoryChange, type RecordHistoryState } from './RecordHistory.js';

const CUSTOM_FIELD_PREFIX = 'customField:';
/** The rows that name fields whose values the history does not hold: one statement, not a before and an after. */
const NAMES_ONLY: ReadonlySet<string> = new Set(['changedFields', 'changedCustomFields']);

/** Whether a row only names what changed, so it is drawn as one statement (`renderChange`). */
export function isNamesOnlyHistoryField(field: string): boolean {
  return NAMES_ONLY.has(field);
}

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

export interface RecordValueHistoryInput {
  readonly loadPage: (cursor: string | null) => Promise<RecordHistoryPage>;
  /** Changes when the record was read again: an edit made on the page is the newest entry here. */
  readonly reloadKey?: string | number;
  /** The record's custom-field entity type, whose definitions word the fields. */
  readonly entityType: string;
  /** Whether the screen has words for this field; one it has none for draws no row. */
  readonly shows: (field: string) => boolean;
}

export interface RecordValueHistory {
  readonly history: RecordHistoryState<RecordHistoryEntry>;
  /** The rows of one entry, a row per custom field. */
  readonly rowsOf: (entry: RecordHistoryEntry) => RecordHistoryChange[];
  /** Every row of what is loaded. */
  readonly rows: readonly RecordHistoryChange[];
  /** The label of a custom field's row, its key while the definition is not known; `null` for any other row. */
  readonly customFieldRowLabel: (field: string) => string | null;
  /** The label of a custom field by its own key. */
  readonly customFieldLabel: (key: string) => string;
  /** A custom field's value in words, for a row {@link customFieldRowLabel} names. */
  readonly customFieldValue: (field: string, raw: unknown) => string;
}

/**
 * What a change history with values needs beyond {@link useRecordHistory} (#1031, #3627): the pages,
 * the rows the screen has words for, and the custom fields in the reader's language. The definitions
 * are asked for only when a row needs them and the reader holds `custom_fields:read`.
 */
export function useRecordValueHistory({ loadPage, reloadKey, entityType, shows }: RecordValueHistoryInput): RecordValueHistory {
  const { language } = useTranslationContext();
  const mayReadCustomFields = useAuth().hasPermission('custom_fields:read');
  const history = useRecordHistory<RecordHistoryEntry>(loadPage, reloadKey);

  const rowsOf = useCallback(
    (entry: RecordHistoryEntry): RecordHistoryChange[] =>
      recordHistoryChanges({ before: spreadCustomFields(entry.before), after: spreadCustomFields(entry.after) }).filter(
        ({ field, after }) =>
          (field.startsWith(CUSTOM_FIELD_PREFIX) || shows(field)) &&
          !(NAMES_ONLY.has(field) && (!Array.isArray(after) || after.length === 0)),
      ),
    [shows],
  );
  const rows = (history.entries ?? []).flatMap(rowsOf);

  const wantsDefinitions =
    mayReadCustomFields && rows.some(({ field }) => field.startsWith(CUSTOM_FIELD_PREFIX) || field === 'changedCustomFields');
  const [definitions, setDefinitions] = useState<readonly CustomFieldDefinitionDto[]>([]);
  useEffect(() => {
    if (!wantsDefinitions) return undefined;
    let live = true;
    apiClient
      .get<{ data: CustomFieldDefinitionDto[] }>(
        `/api/v1/admin/custom-fields/definitions?entityType=${encodeURIComponent(entityType)}`,
      )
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
  }, [wantsDefinitions, entityType]);

  const definitionOf = (key: string): CustomFieldDefinitionDto | undefined =>
    definitions.find((definition) => definition.key === key);
  const customFieldLabel = (key: string): string => {
    const definition = definitionOf(key);
    return definition ? (definition.label[language] ?? definition.labelDefault) : key;
  };

  return {
    history,
    rowsOf,
    rows,
    customFieldLabel,
    customFieldRowLabel: (field) =>
      field.startsWith(CUSTOM_FIELD_PREFIX) ? customFieldLabel(field.slice(CUSTOM_FIELD_PREFIX.length)) : null,
    customFieldValue: (field, raw) => {
      const definition = definitionOf(field.slice(CUSTOM_FIELD_PREFIX.length));
      const word = (value: unknown): string => {
        const option = definition?.options.find((candidate) => candidate.value === value);
        return option ? (option.label[language] ?? option.labelDefault) : String(value);
      };
      return Array.isArray(raw) ? raw.map(word).join(', ') : word(raw);
    },
  };
}
