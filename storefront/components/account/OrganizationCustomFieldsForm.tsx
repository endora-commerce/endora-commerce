'use client';

import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  type FormEvent,
  type ReactNode,
} from 'react';
import type { CustomerCustomField } from '@endora-commerce/contracts';
import {
  ACCOUNT_CUSTOM_FIELDS_GROUP,
  IDLE_ACCOUNT_CUSTOM_FIELDS,
  accountCustomFieldsErrorKey,
  seededValues,
  type AccountCustomFieldsState,
} from '../../lib/account/organization-custom-fields';
import { CustomFieldInputs } from '../auth/CustomFieldInputs';
import { CartSubmitButton } from '../CartSubmitButton';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * Issue #2067 — the edit form of the company page's custom fields
 * (`organization.account`), for a member who may edit them.
 *
 * The controls are the registration's (`CustomFieldInputs`), one per value
 * type, seeded with the stored values. A refusal comes back as
 * `useActionState` state: the sentence above the form, each refused field said
 * under it in the backend's words, and everything as typed.
 *
 * As in `AddressForm`, the submit is dispatched from `onSubmit` inside a
 * transition, because React resets a form's uncontrolled fields after an
 * `action`-prop submission — exactly what a refused save must keep. `action`
 * stays set, so the form still posts without JavaScript.
 *
 * Accessibility: the announcement region (`role="alert"`) is mounted empty
 * before any refusal, so its text is announced when it arrives (WCAG 4.1.3);
 * after a refusal focus moves to the first refused field, or to the region.
 */
export function OrganizationCustomFieldsForm({
  action,
  fields,
  locale,
}: {
  action: (
    state: AccountCustomFieldsState,
    formData: FormData,
  ) => Promise<AccountCustomFieldsState>;
  /** The fields this member may edit, in display order. */
  fields: readonly CustomerCustomField[];
  locale: string;
}): ReactNode {
  const t = useTranslator(locale);
  const [state, formAction] = useActionState(action, IDLE_ACCOUNT_CUSTOM_FIELDS);
  const formRef = useRef<HTMLFormElement>(null);
  const regionRef = useRef<HTMLDivElement>(null);
  const answered = useRef(false);
  const errorKey = accountCustomFieldsErrorKey(state.error);

  useEffect(() => {
    // The initial state is not an answer; every state after it is one.
    if (!answered.current) {
      answered.current = true;
      return;
    }
    if (!state.error) return;
    const target = formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]');
    (target ?? regionRef.current)?.focus();
  }, [state]);

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  };

  return (
    // The account panel's stacked form: each label above its control, as on the returns form.
    <div className="b2b-auth b2b-stacked">
      <form ref={formRef} action={formAction} onSubmit={onSubmit} className="b2b-auth__form">
        <div
          ref={regionRef}
          tabIndex={-1}
          role="alert"
          className={errorKey ? 'b2b-auth__error m-0 focus-visible:outline-2' : undefined}
        >
          {errorKey ? t(errorKey) : null}
        </div>
        <CustomFieldInputs
          group={ACCOUNT_CUSTOM_FIELDS_GROUP}
          errorPrefix="organization"
          legend={t('account.organization.customFields.editLegend')}
          fields={fields}
          values={state.typed ?? seededValues(fields)}
          errors={state.fieldErrors}
          t={t}
        />
        <div className="b2b-auth__actions">
          <CartSubmitButton label={t('account.organization.customFields.save')} />
        </div>
      </form>
    </div>
  );
}
