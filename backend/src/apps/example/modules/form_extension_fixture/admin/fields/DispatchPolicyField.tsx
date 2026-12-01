import type { ReactNode } from 'react';
import type { FieldSlotProps } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Select } from '@endora-commerce/admin-kit/ui';

/** `manifest.ts`' `DISPATCH_POLICIES`, spelt out: this layer imports no backend file. */
const POLICIES = [
  { value: 'nearest-warehouse', labelKey: 'forms.dispatchPolicy.options.nearestWarehouse' },
  { value: 'preserve-stock', labelKey: 'forms.dispatchPolicy.options.preserveStock' },
  { value: 'clear-stock', labelKey: 'forms.dispatchPolicy.options.clearStock' },
  { value: 'any-warehouse', labelKey: 'forms.dispatchPolicy.options.anyWarehouse' },
] as const;

/**
 * The dispatch policy slot field — the replacement of core's fulfilment
 * strategy on the Organization page (`contracts/field-replacement-pattern.md`).
 * A native select, so it is `disabled` where HTML has no read-only state
 * (D-300.18); the first option clears the policy (`null`).
 */
export default function DispatchPolicyField({ value, onChange, readOnly, control }: FieldSlotProps<string | null>): ReactNode {
  const t = useTranslation('form_extension_fixture');
  return (
    <Select
      {...control}
      value={value ?? ''}
      disabled={readOnly}
      onChange={(event) => onChange(event.target.value === '' ? null : event.target.value)}
    >
      <option value="">{t('forms.dispatchPolicy.none')}</option>
      {POLICIES.map((policy) => (
        <option key={policy.value} value={policy.value}>
          {t(policy.labelKey)}
        </option>
      ))}
    </Select>
  );
}
