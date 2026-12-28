import { useCallback, type ReactNode } from 'react';
import { isShortenedHistoryValue } from '@endora-commerce/contracts';
import { RecordHistory, isNamesOnlyHistoryField, useRecordValueHistory } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { readCustomerHistoryPage } from '../api/history.js';
import { historyActionKey, historyFieldKey } from '../lib/customer-history-labels.js';

const NO_VALUE = '—';

/** A field this module's bundle has words for. */
const shows = (field: string): boolean => historyFieldKey(field) !== null;

/** The first name, then the last name, then the rest as recorded: the stored order is the database's. */
const NAMES = ['firstName', 'lastName'];
function namesFirst<T extends { readonly field: string }>(rows: readonly T[]): T[] {
  const place = ({ field }: T): number => (NAMES.includes(field) ? NAMES.indexOf(field) : NAMES.length);
  return [...rows].sort((a, b) => place(a) - place(b));
}

export interface CustomerHistoryProps {
  readonly customerId: string;
  /** Changes when the page changed the account: that edit is the newest entry here. */
  readonly reloadKey?: string | number;
}

/**
 * A customer's change history (issue #3627): what was done to the account, by whom and when, newest
 * first, with the first name, the last name and the custom fields before and after. The e-mail
 * address, the reason of a block, and everything recorded without a stored value are only named.
 * A code or an id is never shown.
 */
export function CustomerHistory({ customerId, reloadKey }: CustomerHistoryProps): ReactNode {
  const own = useTranslation('customers');
  const t = useTranslation('core');
  const loadPage = useCallback((cursor: string | null) => readCustomerHistoryPage(customerId, cursor), [customerId]);
  const { history, rowsOf, customFieldLabel, customFieldRowLabel, customFieldValue } = useRecordValueHistory({
    loadPage,
    ...(reloadKey === undefined ? {} : { reloadKey }),
    entityType: 'customer',
    shows,
  });

  const fieldLabel = (field: string): string =>
    customFieldRowLabel(field) ?? own(historyFieldKey(field) ?? 'history.field.other');

  const renderValue = (field: string, raw: unknown): string => {
    if (isShortenedHistoryValue(raw)) return own('history.value.shortened', { value: renderValue(field, raw.value) });
    if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0)) return NO_VALUE;
    if (typeof raw === 'boolean') return t(raw ? 'customFields.value.yes' : 'customFields.value.no');
    if (customFieldRowLabel(field) !== null) return customFieldValue(field, raw);
    switch (field) {
      case 'customerGroup':
        return (raw as { name: string | null }).name ?? own('history.value.formerGroup');
      case 'blockSource':
        return own(raw === 'org_owner' ? 'history.value.blockedByOrganization' : 'history.value.blockedByStaff');
      case 'changedFields':
        return [...new Set((raw as unknown[]).map((name) => fieldLabel(String(name))))].join(', ');
      case 'changedCustomFields':
        return (raw as unknown[]).map((key) => customFieldLabel(String(key))).join(', ');
      default:
        return Array.isArray(raw) ? raw.join(', ') : String(raw);
    }
  };

  return (
    <RecordHistory
      history={history}
      copy={{ empty: own('history.empty'), end: own('history.end'), truncated: own('history.truncated') }}
      heading={(entry) => own(historyActionKey(entry.action))}
      changes={(entry) => namesFirst(rowsOf(entry))}
      fieldLabel={fieldLabel}
      renderValue={renderValue}
      renderChange={(change) => (isNamesOnlyHistoryField(change.field) ? renderValue(change.field, change.after) : undefined)}
    />
  );
}
