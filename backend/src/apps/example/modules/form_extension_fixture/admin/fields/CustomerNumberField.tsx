import type { ReactNode } from 'react';
import type { FieldSlotProps } from '@endora-commerce/contracts';
import { Input } from '@endora-commerce/admin-kit/ui';

/**
 * The ERP customer number slot field (`contracts/field-slots.md` §2): the input
 * only — the kit's `FormField` renders the label, the help, the error and the
 * required marker around it. The value is upper-cased as it is typed, which is
 * the form the server's pattern accepts; an empty input clears it (`null`).
 */
export default function CustomerNumberField({ value, onChange, readOnly, control }: FieldSlotProps<string | null>): ReactNode {
  return (
    <Input
      {...control}
      value={value ?? ''}
      readOnly={readOnly}
      autoComplete="off"
      spellCheck={false}
      maxLength={20}
      onChange={(event) => {
        const next = event.target.value.toUpperCase();
        onChange(next === '' ? null : next);
      }}
    />
  );
}
