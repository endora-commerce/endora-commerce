import { useEffect, useId, useState, type ReactNode } from 'react';
import type { AdminZoneProps } from '@endora-commerce/contracts';
import { CountrySelect } from '@endora-commerce/admin-kit/components';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { Button, FormField, Input } from '@endora-commerce/admin-kit/ui';

type Props = AdminZoneProps<'settings.setting.editor'>;

/**
 * The fields of `returnAddressSnapshotSchema` (`@endora-commerce/contracts`), in the order an
 * address is written and read — which is the form's keyboard order — with what the schema
 * requires and the length it allows.
 */
const FIELDS = [
  { key: 'name', required: true, maxLength: 200 },
  { key: 'company', required: false, maxLength: 200 },
  { key: 'street', required: true, maxLength: 255 },
  { key: 'postalCode', required: true, maxLength: 20 },
  { key: 'city', required: true, maxLength: 120 },
  { key: 'countryCode', required: true, maxLength: 2 },
  { key: 'phone', required: false, maxLength: 40 },
] as const;
type FieldKey = (typeof FIELDS)[number]['key'];
type Address = Partial<Record<FieldKey, string>>;

const KEYS: ReadonlySet<string> = new Set(FIELDS.map((field) => field.key));

/** The stored value as the form's fields, or `null` for a value it cannot show without losing part of it. */
function addressOf(value: Props['value']): Address | null {
  if (value === null) return {};
  for (const [key, entry] of Object.entries(value)) {
    if (!KEYS.has(key) || typeof entry !== 'string') return null;
  }
  return value as Address;
}

/** The address with one field set; an emptied field is left out rather than stored as `''`. */
function withField(address: Address, key: FieldKey, next: string): Address {
  const { [key]: _previous, ...rest } = address;
  return next === '' ? rest : { ...rest, [key]: next };
}

/** The fields edited since the errors came, which no longer show them. */
interface Edited {
  readonly errors: Props['errors'];
  readonly fields: ReadonlySet<FieldKey>;
}

/**
 * Issue #3777 — the form for `returns.return_address`, contributed to `settings.setting.editor`:
 * the shop's return address field by field, for the whole shop or for the sales channel being
 * viewed, in place of its JSON text.
 *
 * It reports the next value and never saves: the row's draft and the Settings page's one Save do,
 * and `createReturnAddressValidator` refuses a bad address there. A refused save's paths arrive as
 * `errors`; each is shown at its field, in this module's words, and the first in the form's order
 * takes the focus. A value it cannot show whole — a key it does not know, a field that is not
 * text — it hands back through `onUnsupportedValue`, so the host shows the JSON instead.
 */
export function ReturnAddressInput({ value, onChange, readOnly, describedById, errors, onUnsupportedValue }: Props): ReactNode {
  const t = useTranslation('returns');
  const base = useId();
  const address = addressOf(value);
  const supported = address !== null;
  const [edited, setEdited] = useState<Edited>({ errors, fields: new Set() });
  const editedFields = edited.errors === errors ? edited.fields : new Set<FieldKey>();

  useEffect(() => {
    if (!supported) onUnsupportedValue();
  }, [supported, onUnsupportedValue]);

  // A refused save moves the focus to its first field, in the order the form is read.
  useEffect(() => {
    const first = FIELDS.find((field) => errors[field.key] !== undefined);
    if (first === undefined) return;
    document.getElementById(`${base}-${first.key}`)?.focus();
  }, [errors, base]);

  if (address === null) return null;

  const set = (key: FieldKey, next: string): void => {
    if (readOnly) return;
    setEdited({ errors, fields: new Set([...editedFields, key]) });
    onChange(withField(address, key, next));
  };

  const errorOf = (key: FieldKey, required: boolean): string | undefined => {
    if (errors[key] === undefined || editedFields.has(key)) return undefined;
    if (key === 'countryCode') return t('returnAddressInput.errorCountry');
    if (required && (address[key] ?? '').trim() === '') return t('returnAddressInput.errorRequired');
    return t('returnAddressInput.errorInvalid');
  };

  const isEmpty = Object.keys(address).length === 0;

  return (
    <div className="space-y-4">
      <p className="text-xs text-muted-foreground">{t('returnAddressInput.requiredLegend')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map(({ key, required, maxLength }) => {
          const id = `${base}-${key}`;
          const error = errorOf(key, required);
          // The street is one long line; every other field shares a row from the small breakpoint.
          const wide = key === 'street';
          return (
            <FormField
              key={key}
              id={id}
              label={t(`returnAddressInput.${key}`)}
              required={required}
              {...(error === undefined ? {} : { error })}
              {...(describedById === undefined ? {} : { describedBy: describedById })}
              {...(wide ? { className: 'sm:col-span-2' } : {})}
            >
              {(control) =>
                key === 'countryCode' ? (
                  <CountrySelect
                    id={control.id}
                    value={address.countryCode ?? null}
                    onChange={(code): void => set('countryCode', code ?? '')}
                    disabled={readOnly}
                    clearable={!readOnly}
                    {...(control['aria-describedby'] === undefined ? {} : { ariaDescribedBy: control['aria-describedby'] })}
                    {...(control['aria-invalid'] ? { invalid: true } : {})}
                    {...(control['aria-required'] ? { required: true } : {})}
                  />
                ) : (
                  <Input
                    {...control}
                    value={address[key] ?? ''}
                    maxLength={maxLength}
                    readOnly={readOnly}
                    {...(key === 'phone' ? { type: 'tel' } : {})}
                    onChange={(e): void => set(key, e.target.value)}
                  />
                )
              }
            </FormField>
          );
        })}
      </div>
      {readOnly ? null : (
        <Button type="button" variant="outline" size="sm" disabled={isEmpty} onClick={(): void => onChange({})}>
          {t('returnAddressInput.clear')}
        </Button>
      )}
    </div>
  );
}

/** The registry loads a zone component through a dynamic-import factory and reads its default export. */
export default ReturnAddressInput;
