import { useId, useState, type ReactNode } from 'react';
import { Alert, AlertDescription, Button, Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { fieldToInstant, instantToField } from '../lib/zoned-time.js';

type DateField = 'validFrom' | 'validUntil';

/** The date a save was refused for, and why; the words are the bundle's `edit.validity.<problem>`. */
export interface RefusedDate {
  field: DateField;
  problem: 'endsBeforeStart' | 'unfinished';
}

/** Whether the two dates end the promotion before it could start. */
export const endsBeforeStart = (from: string | null, until: string | null): boolean =>
  from !== null && until !== null && Date.parse(until) <= Date.parse(from);

interface ValidityFieldsProps {
  validFrom: string | null;
  validUntil: string | null;
  onChange: (change: { validFrom?: string | null; validUntil?: string | null }) => void;
  zone: { timeZone: string | null; failed: boolean; retry: () => void };
  refused: RefusedDate | null;
}

/**
 * When a promotion applies (issue #3990). The dates are typed and shown in one named zone, the default
 * sales channel's, whatever zone the browser is in.
 */
export function ValidityFields({ validFrom, validUntil, onChange, zone, refused }: ValidityFieldsProps): ReactNode {
  const t = useTranslation('core');
  const tp = useTranslation('promotions');
  const helpId = useId();
  if (zone.failed) {
    return (
      <Alert variant="warning">
        <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
          {tp('edit.validity.zoneFailed')}
          <Button type="button" variant="outline" size="sm" onClick={zone.retry}>
            {t('common.action.retry')}
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (zone.timeZone === null) return <p className="text-sm text-muted-foreground">{tp('edit.validity.loading')}</p>;
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <MomentField
        name="validFrom"
        label={tp('edit.validity.from', { timeZone: zone.timeZone })}
        value={validFrom}
        timeZone={zone.timeZone}
        helpId={helpId}
        late={false}
        refused={refused?.field === 'validFrom' ? refused.problem : null}
        onChange={(next) => onChange({ validFrom: next })}
      />
      <MomentField
        name="validUntil"
        label={tp('edit.validity.until', { timeZone: zone.timeZone })}
        value={validUntil}
        timeZone={zone.timeZone}
        helpId={helpId}
        late={endsBeforeStart(validFrom, validUntil)}
        refused={refused?.field === 'validUntil' ? refused.problem : null}
        onChange={(next) => onChange({ validUntil: next })}
      />
      <p id={helpId} className="text-xs text-muted-foreground md:col-span-2">
        {tp('edit.validity.help')}
      </p>
    </div>
  );
}

function MomentField({
  name,
  label,
  value,
  timeZone,
  helpId,
  late,
  refused,
  onChange,
}: {
  name: string;
  label: string;
  value: string | null;
  timeZone: string;
  helpId: string;
  /** It ends the promotion before it could start, which is said once the field is left. */
  late: boolean;
  refused: RefusedDate['problem'] | null;
  onChange: (next: string | null) => void;
}): ReactNode {
  const tp = useTranslation('promotions');
  const id = useId();
  /** What the field holds while it is typed: a year half written is a moment too, and is not rewritten. */
  const [typed, setTyped] = useState<string | null>(null);
  const shown = typed !== null && fieldToInstant(typed, timeZone) === value ? typed : instantToField(value, timeZone);
  const said = refused ?? (late && typed === null ? 'endsBeforeStart' : null);
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        name={name}
        type="datetime-local"
        max="9999-12-31T23:59"
        value={shown}
        aria-invalid={said === null ? undefined : true}
        aria-describedby={said === null ? helpId : `${id}-problem ${helpId}`}
        onChange={(event) => {
          setTyped(event.target.value);
          onChange(fieldToInstant(event.target.value, timeZone));
        }}
        onBlur={() => setTyped(null)}
      />
      {said === null ? null : (
        <p id={`${id}-problem`} role="alert" className="text-xs text-destructive">
          {tp(`edit.validity.${said}`)}
        </p>
      )}
    </div>
  );
}
