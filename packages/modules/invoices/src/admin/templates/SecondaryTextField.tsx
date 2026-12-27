import { useId, type ReactElement } from 'react';
import { Label, Textarea } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

export interface SecondaryTextFieldProps {
  readonly value: unknown;
  readonly onChange: (next: string) => void;
  readonly readOnly?: boolean;
}

/** The notes and footer blocks' text for an invoice's second language (issue #2556). */
export function SecondaryTextField({ value, onChange, readOnly = false }: SecondaryTextFieldProps): ReactElement {
  const t = useTranslation('invoices');
  const id = useId();
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{t('template.textSecondary.label')}</Label>
      <Textarea
        id={id}
        rows={4}
        disabled={readOnly}
        aria-describedby={`${id}-hint`}
        value={typeof value === 'string' ? value : ''}
        onChange={(event) => onChange(event.target.value)}
      />
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">
        {t('template.textSecondary.hint')}
      </p>
    </div>
  );
}
