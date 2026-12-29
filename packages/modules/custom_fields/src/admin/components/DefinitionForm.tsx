import { useId, type ReactNode, type Ref } from 'react';
import { Checkbox, Input, Label, Select } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { ImmediateBadge, LocalizedTextFields, type ContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import type { DerivedKeyField } from '@endora-commerce/admin-kit/lib';
import type {
  CustomFieldAdminAccess,
  CustomFieldAudience,
  CustomFieldDefinitionDto,
  CustomFieldEntityTypeInfo,
  CustomFieldInputSurface,
  CustomFieldOptionDto,
  CustomFieldValueType,
  SupportedEntityType,
} from '@endora-commerce/contracts';
import {
  ADMIN_ACCESS_LEVELS,
  adminAccessAllowed,
  hasOptions,
  offersWebAddress,
  type OptionIssues,
} from '../lib/definition-draft.js';
import { DefinitionBehaviourFields, type DefinitionBehaviourValue } from './DefinitionBehaviourFields.js';
import { DefinitionOptionsEditor, type CarryDriftGuard } from './DefinitionOptionsEditor.js';
import { offerFor, withText } from './localized-label.js';

export const VALUE_TYPES: readonly CustomFieldValueType[] = [
  'text',
  'number',
  'boolean',
  'date',
  'select',
  'multiselect',
];
export const AUDIENCES: readonly CustomFieldAudience[] = ['internal', 'customer'];

/** Everything the form edits. In the edit view `entityType`, `key` and `valueType` are shown, not offered. */
export interface DefinitionFormValue {
  entityType: SupportedEntityType;
  key: string;
  valueType: CustomFieldValueType;
  labelDefault: string;
  /** One text per translation language, one switched off since included; an empty one is not stored. */
  labels: Record<string, string>;
  required: boolean;
  audience: CustomFieldAudience;
  listFilter: boolean;
  /** Feature 223 — values are web addresses, drawn as links; offered for a text field only. */
  webAddress: boolean;
  carryTo: SupportedEntityType[];
  /** Feature 175 — the buyer input surfaces the field is open on. */
  customerInput: CustomFieldInputSurface[];
  /** Feature 175 — how the admin panel offers the field; not access control. */
  adminAccess: CustomFieldAdminAccess;
  /** The draft options of a field being created; an existing field's options are edited live. */
  options: CustomFieldOptionDto[];
}

/** What the form says next to a field — sentences, already in the operator's language. */
export interface DefinitionFormErrors {
  key?: string;
  labelDefault?: string;
  options?: string;
  audience?: string;
  optionRows?: Record<number, OptionIssues>;
}

interface CommonProps {
  value: DefinitionFormValue;
  onChange: (patch: Partial<DefinitionFormValue>) => void;
  /** The `entity-types` entry of the type the definition is for. */
  entityTypeInfo: CustomFieldEntityTypeInfo;
  /** The entity-types list: the record types a field can be created for, and how a carry target is named. */
  entityTypes: readonly CustomFieldEntityTypeInfo[];
  /** The enabled translation languages; each label adds the ones it is stored in (issue #2599). */
  languageOffer: ContentLanguageOffer;
  errors: DefinitionFormErrors;
  busy: boolean;
  /** A refused save's carry sentence (R16), said beside the carry options. */
  carryError: string | null;
  carryErrorRef: Ref<HTMLParagraphElement>;
  /** The default-label input in the create view, focused when the page opens: the key is derived from it. */
  labelInputRef?: Ref<HTMLInputElement>;
  /** The options heading, which takes focus when the list or a removed option leaves none to hold it. */
  optionsHeadingRef?: Ref<HTMLHeadingElement>;
}

export type DefinitionFormProps = CommonProps &
  (
    | {
        mode: 'create';
        /** The key input's behaviour — it follows the default label until edited (issue #1531). */
        keyField?: Pick<DerivedKeyField, 'onChange' | 'onBlur'>;
      }
    | {
        mode: 'edit';
        /** The definition as last read — its options are edited live, one action at a time. */
        definition: CustomFieldDefinitionDto;
        /** Whether the stored definition is already required (the notice is about turning it on). */
        storedRequired: boolean;
        onOptionsChanged: () => Promise<void>;
        carryGuard?: CarryDriftGuard;
        /** Nothing is offered for editing: the options section carries no *Applies immediately*. */
        readOnly?: boolean;
      }
  );

/**
 * One definition form for creating and editing a custom field (issue #447).
 * Both views show the same sections in the same order:
 *
 * 1. **Definition** — record type, key and type: offered on create, shown as
 *    fixed text on edit.
 * 2. **Labels** — the default label and one per enabled translation language.
 * 3. **Options** (choice types) — a local draft list on create, sent with the
 *    field; saved one action at a time on edit, under *Applies immediately*.
 * 4. **Rules** — web address (feature 223, text fields only), required (with
 *    its notice on edit), who can see the value and the admin access (feature
 *    175; `read`/`hidden` and required exclude each other, SD-2).
 * 5. **Behaviour** — list filter, carry targets and buyer input.
 *
 * The form holds no state of its own beyond ids: the editor owns the value,
 * the checks and the save, so both views refuse the same things the same way.
 * Every control the editor may move focus to carries `data-field`.
 */
export function DefinitionForm(props: DefinitionFormProps): ReactNode {
  const { value, onChange, entityTypeInfo, entityTypes, errors, busy, carryError, carryErrorRef } = props;
  const t = useTranslation('custom_fields');
  const id = useId();
  const editing = props.mode === 'edit';
  const errorId = (field: string): string => `${id}-${field}-error`;
  const describedBy = (...ids: ReadonlyArray<string | false | undefined>): string | undefined =>
    ids.filter(Boolean).join(' ') || undefined;
  const errorLine = (field: 'key' | 'labelDefault' | 'options' | 'audience'): ReactNode =>
    errors[field] !== undefined ? (
      <p id={errorId(field)} className="break-words text-sm text-destructive">
        {errors[field]}
      </p>
    ) : null;

  const offersCarry = (entityTypeInfo.carryTargets ?? []).length > 0;
  const offersCustomerInput = (entityTypeInfo.customerInputSurfaces ?? []).length > 0;
  const adminAccessHelpId = `${id}-admin-access-help`;
  const adminAccessReasonId = `${id}-admin-access-reason`;
  const requiredReasonId = `${id}-required-reason`;
  const requiredBlocked = value.adminAccess !== 'edit';
  const showRequiredNotice = props.mode === 'edit' && value.required && !props.storedRequired;
  const requiredNoticeId = `${id}-required-notice`;
  const audienceHelpId = `${id}-audience-help`;
  const webAddressHelpId = `${id}-web-address-help`;
  const showWebAddress = offersWebAddress(
    props.mode === 'edit' ? props.definition.valueType : value.valueType,
    entityTypeInfo,
  );
  // Only record types this module manages can take a new field here.
  const creatableTypes = entityTypes.filter((info) => !info.managedBy);

  return (
    <div className="space-y-5">
      <section aria-labelledby={`${id}-identity`} className="space-y-2">
        <h2 id={`${id}-identity`} className="text-sm font-semibold">
          {t('customFields.editor.section.identity')}
        </h2>
        {props.mode === 'edit' ? (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t('customFields.editor.key')}</dt>
              <dd>
                <code className="font-mono text-xs">{props.definition.key}</code>
              </dd>
              <dt className="text-muted-foreground">{t('customFields.editor.entityType')}</dt>
              <dd>{t(entityTypeInfo.labelKey)}</dd>
              <dt className="text-muted-foreground">{t('customFields.editor.valueType')}</dt>
              <dd>{t(`customFields.valueType.${props.definition.valueType}`)}</dd>
            </dl>
            <p className="break-words text-sm text-muted-foreground">{t('customFields.editor.keyReadOnly')}</p>
          </>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="min-w-0 space-y-1">
              <Label htmlFor={`${id}-entity`}>{t('customFields.form.entity')}</Label>
              <Select
                id={`${id}-entity`}
                value={value.entityType}
                disabled={busy}
                onChange={(event): void => onChange({ entityType: event.target.value as SupportedEntityType })}
              >
                {creatableTypes.map((info) => (
                  <option key={info.entityType} value={info.entityType}>
                    {t(info.labelKey)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-0 space-y-1">
              <Label htmlFor={`${id}-value-type`}>{t('customFields.form.valueType')}</Label>
              <Select
                id={`${id}-value-type`}
                value={value.valueType}
                disabled={busy}
                onChange={(event): void => onChange({ valueType: event.target.value as CustomFieldValueType })}
              >
                {VALUE_TYPES.map((valueType) => (
                  <option key={valueType} value={valueType}>
                    {t(`customFields.valueType.${valueType}`)}
                  </option>
                ))}
              </Select>
            </div>
            <div className="min-w-0 space-y-1 sm:col-span-2">
              <Label htmlFor={`${id}-key`}>{t('customFields.form.key')}</Label>
              <Input
                id={`${id}-key`}
                data-field="key"
                className="font-mono"
                autoComplete="off"
                spellCheck={false}
                value={value.key}
                disabled={busy}
                placeholder={t('customFields.form.keyPlaceholder')}
                aria-invalid={errors.key !== undefined || undefined}
                aria-describedby={describedBy(errors.key !== undefined && errorId('key'), `${id}-key-help`)}
                onChange={props.keyField?.onChange ?? ((event): void => onChange({ key: event.target.value }))}
                {...(props.keyField ? { onBlur: props.keyField.onBlur } : {})}
              />
              {errorLine('key')}
              <p id={`${id}-key-help`} className="break-words text-sm text-muted-foreground">
                {t('customFields.form.keyHelp')}
              </p>
            </div>
          </div>
        )}
      </section>

      <fieldset className="space-y-4">
        <legend className="text-sm font-semibold">{t('customFields.editor.section.labels')}</legend>
        <div className="space-y-1">
          <Label htmlFor={`${id}-default`}>{t('customFields.editor.labelDefault')}</Label>
          <Input
            {...(props.mode === 'create' && props.labelInputRef ? { ref: props.labelInputRef } : {})}
            id={`${id}-default`}
            data-field="labelDefault"
            value={value.labelDefault}
            disabled={busy}
            aria-invalid={errors.labelDefault !== undefined || undefined}
            aria-describedby={errors.labelDefault !== undefined ? errorId('labelDefault') : undefined}
            onChange={(event): void => onChange({ labelDefault: event.target.value })}
          />
          {errors.labelDefault !== undefined ? (
            <p id={errorId('labelDefault')} role="alert" className="break-words text-sm text-destructive">
              {errors.labelDefault}
            </p>
          ) : null}
        </div>
        <LocalizedTextFields
          idBase={`${id}-label`}
          offer={offerFor(props.languageOffer, editing ? Object.keys(props.definition.label) : [])}
          source="translationLanguages"
          values={value.labels}
          onChange={(language, text): void => onChange({ labels: withText(value.labels, language, text) })}
          fieldLabel={(language): string => t('customFields.editor.labelIn', { language })}
          disabled={busy}
        />
      </fieldset>

      {hasOptions(editing ? props.definition.valueType : value.valueType) ? (
        <section aria-labelledby={`${id}-options`} className="space-y-2">
          <h2
            id={`${id}-options`}
            ref={props.optionsHeadingRef}
            data-field="options"
            tabIndex={-1}
            aria-describedby={errors.options !== undefined ? errorId('options') : undefined}
            className="rounded-sm text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t('customFields.editor.section.options')}
            {/* Issue #1804 — an existing field's options are their own audited writes, not the page's Save. */}
            {props.mode === 'edit' && !props.readOnly ? <ImmediateBadge className="align-middle" /> : null}
          </h2>
          {editing ? null : (
            <p className="break-words text-sm text-muted-foreground">{t('customFields.editor.optionsDraftNote')}</p>
          )}
          {errorLine('options')}
          {props.mode === 'edit' ? (
            <DefinitionOptionsEditor
              definition={props.definition}
              languageOffer={props.languageOffer}
              onChanged={props.onOptionsChanged}
              disabled={busy}
              {...(props.carryGuard ? { carryGuard: props.carryGuard } : {})}
            />
          ) : (
            <DefinitionOptionsEditor
              mode="draft"
              valueType={value.valueType}
              options={value.options}
              languageOffer={props.languageOffer}
              onChange={(options): void => onChange({ options })}
              errors={errors.optionRows ?? {}}
              disabled={busy}
            />
          )}
        </section>
      ) : null}

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">{t('customFields.editor.section.rules')}</legend>
        {showWebAddress ? (
          <div>
            <label htmlFor={`${id}-web-address`} className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox
                id={`${id}-web-address`}
                data-field="webAddress"
                checked={value.webAddress}
                disabled={busy}
                aria-describedby={webAddressHelpId}
                onChange={(event): void => onChange({ webAddress: event.target.checked })}
              />
              {t('customFields.webAddress.label')}
            </label>
            <p id={webAddressHelpId} className="break-words text-sm text-muted-foreground">
              {t('customFields.webAddress.help')}
            </p>
          </div>
        ) : null}
        <div>
          <label htmlFor={`${id}-required`} className="flex min-h-11 items-center gap-2 text-sm">
            <Checkbox
              id={`${id}-required`}
              checked={value.required}
              // A read-only or hidden field cannot be required (SD-2) — unless it
              // already is, so the operator can still untick it.
              disabled={busy || (requiredBlocked && !value.required)}
              aria-describedby={describedBy(showRequiredNotice && requiredNoticeId, requiredBlocked && requiredReasonId)}
              onChange={(event): void => onChange({ required: event.target.checked })}
            />
            {t('customFields.form.required')}
          </label>
          {requiredBlocked ? (
            <p id={requiredReasonId} className="break-words text-sm text-muted-foreground">
              {t('customFields.form.requiredAccessReason')}
            </p>
          ) : null}
          {editing ? (
            // A live region mounted before it has anything to say, so the notice is announced.
            <p
              id={requiredNoticeId}
              data-testid="required-notice"
              role="status"
              className={
                showRequiredNotice ? 'break-words rounded-md border bg-muted p-3 text-sm' : 'break-words text-sm'
              }
            >
              {showRequiredNotice ? t('customFields.editor.requiredNotice') : ''}
            </p>
          ) : null}
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-audience`}>{t('customFields.audience.label')}</Label>
          <Select
            id={`${id}-audience`}
            data-field="audience"
            value={value.audience}
            disabled={busy}
            aria-invalid={errors.audience !== undefined || undefined}
            aria-describedby={describedBy(errors.audience !== undefined && errorId('audience'), audienceHelpId)}
            onChange={(event): void => onChange({ audience: event.target.value as CustomFieldAudience })}
          >
            {AUDIENCES.map((audience) => (
              <option key={audience} value={audience}>
                {t(`customFields.audience.${audience}`)}
              </option>
            ))}
          </Select>
          {errorLine('audience')}
          <p id={audienceHelpId} className="break-words text-sm text-muted-foreground">
            {t('customFields.audience.help')}
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-admin-access`}>{t('customFields.adminAccess.label')}</Label>
          <Select
            id={`${id}-admin-access`}
            data-field="adminAccess"
            value={value.adminAccess}
            disabled={busy}
            aria-describedby={describedBy(adminAccessHelpId, value.required && adminAccessReasonId)}
            onChange={(event): void => onChange({ adminAccess: event.target.value as CustomFieldAdminAccess })}
          >
            {ADMIN_ACCESS_LEVELS.map((level) => (
              <option
                key={level}
                value={level}
                disabled={!adminAccessAllowed(level, value.required) && level !== value.adminAccess}
              >
                {t(`customFields.adminAccess.${level}`)}
              </option>
            ))}
          </Select>
          <p id={adminAccessHelpId} className="break-words text-sm text-muted-foreground">
            {t('customFields.adminAccess.help')}
          </p>
          {value.required ? (
            <p id={adminAccessReasonId} className="break-words text-sm text-muted-foreground">
              {t('customFields.adminAccess.requiredReason')}
            </p>
          ) : null}
        </div>
      </fieldset>

      <DefinitionBehaviourFields
        definition={
          props.mode === 'edit'
            ? // The audience is the form's, not the stored one: the buyer-input
              // option follows the select above as the operator changes it.
              { ...props.definition, audience: value.audience }
            : { key: value.key.trim(), valueType: value.valueType, options: value.options, audience: value.audience }
        }
        entityTypeInfo={entityTypeInfo}
        value={{
          listFilter: value.listFilter,
          ...(offersCarry ? { carryTo: value.carryTo } : {}),
          ...(offersCustomerInput ? { customerInput: value.customerInput } : {}),
        }}
        onChange={(next: DefinitionBehaviourValue): void =>
          onChange({
            listFilter: next.listFilter,
            ...(next.carryTo !== undefined ? { carryTo: next.carryTo } : {}),
            ...(next.customerInput !== undefined ? { customerInput: next.customerInput } : {}),
          })
        }
        entityTypes={entityTypes}
        disabled={busy}
        carryError={carryError}
        carryErrorRef={carryErrorRef}
      />
    </div>
  );
}
