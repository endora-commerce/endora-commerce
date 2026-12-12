'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { JOIN_REQUEST_REJECTION_REASON_MAX } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { ModalDialog, ModalDialogAction, ModalDialogClose } from '../ModalDialog';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * `specs/191-membership-join-requests/` FR-061 — **Reject** for one request on
 * the *Join requests* tab, structured as `RejectPayerRequestButton`: the row
 * carries only the button; the optional reason (at most 500 characters, sent
 * to the person by e-mail) is asked for in a form dialog whose confirm posts
 * `requestId`, `expectedVersion` and `reason` to the page's server action.
 */
export function RejectJoinRequestButton({
  requestId,
  version,
  registrantName,
  locale,
  triggerClassName,
  rejectAction,
}: {
  requestId: string;
  version: number;
  registrantName: string;
  locale: string;
  triggerClassName: string;
  rejectAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  const t = useTranslator(locale);
  const [failed, setFailed] = useState(false);
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  const fieldId = useId();

  const confirm = async (): Promise<void> => {
    setFailed(false);
    const formData = new FormData();
    formData.set('requestId', requestId);
    formData.set('expectedVersion', String(version));
    formData.set('reason', reasonRef.current?.value ?? '');
    await rejectAction(formData);
  };

  return (
    <ModalDialog
      triggerLabel={t('account.joinRequests.reject.trigger')}
      triggerClassName={triggerClassName}
      title={format(t('account.joinRequests.reject.title'), { name: registrantName })}
      closeLabel={t('account.common.close')}
      footer={
        <>
          <ModalDialogClose className="btn btn--outline">{t('account.common.cancel')}</ModalDialogClose>
          <ModalDialogAction
            className="btn btn--danger"
            pendingLabel={t('account.joinRequests.reject.pending')}
            action={confirm}
            onError={(): void => setFailed(true)}
          >
            {t('account.joinRequests.reject.trigger')}
          </ModalDialogAction>
        </>
      }
    >
      <div className="b2b-auth__field">
        <label htmlFor={`${fieldId}-reason`}>{t('account.joinRequests.reject.reason')}</label>
        <textarea
          ref={reasonRef}
          id={`${fieldId}-reason`}
          name="reason"
          rows={4}
          maxLength={JOIN_REQUEST_REJECTION_REASON_MAX}
          aria-describedby={`${fieldId}-hint`}
          data-autofocus=""
        />
        <p id={`${fieldId}-hint`} className="mt-1 mb-0 text-[13px] text-muted">
          {t('account.joinRequests.reject.hint')}
        </p>
      </div>
      <div role="status">
        {failed ? <p className="mt-2 mb-0 text-[13px] text-bad">{t('account.joinRequests.reject.failed')}</p> : null}
      </div>
    </ModalDialog>
  );
}
