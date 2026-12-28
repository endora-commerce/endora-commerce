import { useId, type ReactElement } from 'react';
import { Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationIn } from '@endora-commerce/admin-kit/i18n';
import { useBlockRenderEnvironment } from '@endora-commerce/page-builder-core/contributions';

export interface DefaultLabelFieldProps {
  /** The block's prop, which names the field's own label: `template.label.<name>`. */
  readonly name: string;
  /** The key of the text the PDF prints while the field is empty, shown as the placeholder. */
  readonly defaultKey: string;
  readonly value: unknown;
  readonly onChange: (next: string) => void;
  readonly readOnly?: boolean;
}

/** A label of an invoice block, empty until the operator types their own (issue #2556). */
export function DefaultLabelField({ name, defaultKey, value, onChange, readOnly = false }: DefaultLabelFieldProps): ReactElement {
  const t = useTranslation('invoices');
  const { language } = useBlockRenderEnvironment();
  const inTree = useTranslationIn('invoices', language);
  const id = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{t(`template.label.${name}`)}</Label>
      <Input
        id={id}
        disabled={readOnly}
        placeholder={inTree(defaultKey)}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value)}
      />
    </div>
  );
}
