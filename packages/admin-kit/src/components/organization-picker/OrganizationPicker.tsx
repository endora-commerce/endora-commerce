import { useMemo, useState } from 'react';
import type { OrganizationStatus } from '@endora-commerce/contracts';
import { Combobox, type ComboboxOption } from '../../ui/combobox.js';
import {
  useOrganizationsQuery,
  type OrganizationPickerKind,
  type UseOrganizationsQueryOptions,
} from './useOrganizationsQuery.js';
import { OrganizationStatusBadge } from './OrganizationStatusBadge.js';
import { useTranslation } from '../../i18n/useTranslation.js';

export interface OrganizationPickerProps {
  value: string | null;
  onChange: (organizationId: string | null) => void;
  /**
   * Called beside `onChange` with the chosen option, its id and label (`null` when cleared), for a
   * caller that names the choice elsewhere — a filter chip — once the rows it read no longer carry it.
   */
  onSelectOption?: (option: { value: string; label: string } | null) => void;
  /** When provided, the initially-selected item's name is shown in the input even before the first fetch lands. */
  selectedLabel?: string;
  statusFilter?: OrganizationStatus[];
  /**
   * Which organizations to list (`specs/177-tax-id-scope/`): `'company'` — the
   * default, and the only behaviour before this prop — `'personal'` (B2C
   * organizations only) or `'any'`.
   */
  kind?: OrganizationPickerKind;
  salesRepAdminUserId?: string;
  /** Organizations never offered — e.g. the one a merge keeps, which cannot be its own duplicate. */
  excludeIds?: readonly string[];
  placeholder?: string;
  emptyMessage?: string;
  clearable?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  /** Ids of the field's hint and, while invalid, its error — forwarded to the input's `aria-describedby`. */
  describedBy?: string | undefined;
  /** The field fails validation: `aria-invalid` on the input. */
  invalid?: boolean;
  /** The field must be answered: `aria-required` on the input. */
  ariaRequired?: boolean;
  id?: string;
  className?: string;
}

/**
 * Single-select Organization picker — Combobox wrapper with server-side
 * paged search, diacritic-insensitive matching, and a status pill on each
 * result.
 *
 * Used wherever the admin app needs to pick one Organization
 * (Sales Rep assignment, single-org filters, etc.). For multi-select
 * audiences (price-list audience, promotion targets) use
 * `<OrganizationPickerMulti>`.
 */
export function OrganizationPicker(props: OrganizationPickerProps): React.ReactElement {
  const t = useTranslation('core');
  const [query, setQuery] = useState('');

  const queryOptions = useMemo<UseOrganizationsQueryOptions>(
    () => ({
      query,
      ...(props.statusFilter ? { statusFilter: props.statusFilter } : {}),
      ...(props.salesRepAdminUserId ? { salesRepAdminUserId: props.salesRepAdminUserId } : {}),
      ...(props.kind ? { kind: props.kind } : {}),
    }),
    [query, props.statusFilter, props.salesRepAdminUserId, props.kind],
  );

  const { items, loading } = useOrganizationsQuery(queryOptions);

  const options = useMemo<ComboboxOption<string>[]>(
    () =>
      items
        .filter((it) => !props.excludeIds?.includes(it.id))
        .map((it) => ({
          value: it.id,
          label: it.name,
          description: it.legalName ?? undefined,
        })),
    [items, props.excludeIds],
  );

  const renderOption = (
    option: ComboboxOption<string>,
    _state: { selected: boolean; active: boolean },
  ): React.ReactNode => {
    const item = items.find((it) => it.id === option.value);
    return (
      <div className="flex w-full items-center justify-between gap-3">
        <div className="flex flex-col min-w-0">
          <span className="truncate">{option.label}</span>
          {option.description ? (
            <span className="text-xs text-muted-foreground truncate">{option.description}</span>
          ) : null}
        </div>
        {item ? <OrganizationStatusBadge status={item.status} compact /> : null}
      </div>
    );
  };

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
      onSearchChange={setQuery}
      manualFilter
      loading={loading}
      clearable={props.clearable ?? true}
      disabled={props.disabled ?? false}
      placeholder={props.placeholder ?? t('organizationPicker.placeholder')}
      emptyMessage={props.emptyMessage ?? t('organizationPicker.empty')}
      ariaLabel={props.ariaLabel ?? t('organizationPicker.label')}
      ariaDescribedBy={props.describedBy}
      invalid={props.invalid ?? false}
      ariaRequired={props.ariaRequired ?? false}
      id={props.id ?? ''}
      className={props.className ?? ''}
      selectedLabel={props.selectedLabel ?? ''}
      renderOption={renderOption}
    />
  );
}
