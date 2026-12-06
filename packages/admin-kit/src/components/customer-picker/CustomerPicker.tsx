import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError, apiClient } from '../../lib/index.js';
import { useTranslation } from '../../i18n/useTranslation.js';
import { Combobox, type ComboboxOption } from '../../ui/combobox.js';

/**
 * Searchable single-select customer-account picker.
 *
 * Wraps the generic <Combobox> over `GET /api/v1/admin/customers?q=…`
 * (250 ms debounce, stale responses discarded by sequence id). The
 * committed value is the customer-account UUID. Customers surfaced by a
 * search are cached locally so the selected label keeps rendering after
 * the matching row paginates out of the current result set.
 *
 * Replaces raw "paste a customer id" text inputs across the admin
 * (quick-order on-behalf, audit-log impersonated filter, …).
 */

interface AdminCustomerSummary {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  organizationName?: string | null;
}

function customerLabel(c: AdminCustomerSummary): string {
  const name = `${c.firstName} ${c.lastName}`.trim();
  return name.length > 0 ? name : c.email;
}

function customerDescription(c: AdminCustomerSummary): string {
  const name = `${c.firstName} ${c.lastName}`.trim();
  // When the label already shows the name, lead the description with the email.
  return name.length > 0
    ? c.organizationName
      ? `${c.email} · ${c.organizationName}`
      : c.email
    : (c.organizationName ?? '');
}

export interface CustomerPickerProps {
  value: string | null;
  onChange: (customerAccountId: string | null) => void;
  /**
   * Called beside `onChange` with the chosen option, its id and label (`null` when cleared), for a
   * caller that names the choice elsewhere — a filter chip — once the rows it read no longer carry it.
   */
  onSelectOption?: (option: { value: string; label: string } | null) => void;
  status?: 'active' | 'blocked' | 'deleted';
  /** When set, only accounts belonging to this organization are searched
   *  (feature 062 — distributor-binding service-account picker). */
  organizationId?: string;
  placeholder?: string;
  emptyMessage?: string;
  clearable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
  className?: string;
}

const SEARCH_DEBOUNCE_MS = 250;
const DEFAULT_PAGE_SIZE = 20;

export function CustomerPicker(props: CustomerPickerProps): ReactNode {
  const [cache, setCache] = useState<Map<string, AdminCustomerSummary>>(() => new Map());
  const [options, setOptions] = useState<ComboboxOption<string>[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Whether any search has answered. Opening the list asks for the first page
  // after the debounce, and until that answer arrives nothing has been searched:
  // the empty list prompts for a term rather than claiming no match (#563).
  const [answered, setAnswered] = useState(false);
  const t = useTranslation('core');

  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seqRef = useRef(0);
  useEffect(() => (): void => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
  }, []);

  const runSearch = useCallback(
    async (query: string, seq: number): Promise<void> => {
      setSearching(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('pageSize', String(DEFAULT_PAGE_SIZE));
        if (props.status) params.set('status', props.status);
        if (props.organizationId) params.set('organizationId', props.organizationId);
        const trimmed = query.trim();
        if (trimmed.length > 0) params.set('q', trimmed);
        const res = await apiClient.get<{ data: AdminCustomerSummary[] }>(
          `/api/v1/admin/customers?${params.toString()}`,
        );
        if (seq !== seqRef.current) return;
        setCache((prev) => {
          const next = new Map(prev);
          for (const c of res.data) next.set(c.id, c);
          return next;
        });
        setOptions(
          res.data.map((c) => ({
            value: c.id,
            label: customerLabel(c),
            description: customerDescription(c),
          })),
        );
      } catch (err) {
        if (seq !== seqRef.current) return;
        setError(
          err instanceof ApiError ? err.envelope.error.message : t('customerPicker.searchFailed'),
        );
        setOptions([]);
      } finally {
        if (seq === seqRef.current) {
          setSearching(false);
          setAnswered(true);
        }
      }
    },
    [props.status, props.organizationId, t],
  );

  const handleSearchChange = useCallback(
    (query: string): void => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      const seq = ++seqRef.current;
      timerRef.current = setTimeout(() => void runSearch(query, seq), SEARCH_DEBOUNCE_MS);
    },
    [runSearch],
  );

  const selectedLabel = useMemo(() => {
    if (!props.value) return '';
    const c = cache.get(props.value);
    return c ? customerLabel(c) : '';
  }, [props.value, cache]);

  // A failure outranks everything; before any answer, prompt for a term; after
  // one, the caller's empty message or the kit's. While a search is in flight
  // <Combobox> shows its own loading row.
  const emptyMessage =
    error ??
    (answered ? (props.emptyMessage ?? t('customerPicker.noMatch')) : t('customerPicker.prompt'));

  return (
    <Combobox<string>
      options={options}
      value={props.value}
      onChange={(next): void => {
        props.onChange(next);
        if (props.onSelectOption) {
          const chosen = next === null ? undefined : options.find((o) => o.value === next);
          props.onSelectOption(chosen ? { value: chosen.value, label: chosen.label } : null);
        }
      }}
      onSearchChange={handleSearchChange}
      manualFilter
      loading={searching}
      clearable={props.clearable ?? true}
      disabled={props.disabled ?? false}
      placeholder={props.placeholder ?? t('customerPicker.placeholder')}
      emptyMessage={emptyMessage}
      ariaLabel={props.ariaLabel ?? t('customerPicker.ariaLabel')}
      id={props.id ?? ''}
      className={props.className ?? ''}
      selectedLabel={selectedLabel}
    />
  );
}
