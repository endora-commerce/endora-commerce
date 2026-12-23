'use client';

import { useState, type ReactNode } from 'react';
import { ModalDialog, ModalDialogAction, ModalDialogClose } from '../ModalDialog';
import { useTranslator } from '../../lib/i18n/translation-overrides';

/**
 * `specs/191-membership-join-requests/` FR-051 — **Withdraw request** on the
 * account home. Withdrawing cannot be undone, so it asks first, in an
 * alertdialog (issue #1178's pattern); its confirm posts the request's id and
 * version to the page's server action, whose redirect closes the dialog. A
 * failure of the request itself keeps it open with a retry.
 */
export function WithdrawJoinRequestButton({
  requestId,
  version,
  locale,
  withdrawAction,
}: {
  requestId: string;
  version: number;
  locale: string;
  withdrawAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  const t = useTranslator(locale);
  const [failed, setFailed] = useState(false);
  const confirm = async (): Promise<void> => {
    setFailed(false);
    const formData = new FormData();
    formData.set('requestId', requestId);
    formData.set('expectedVersion', String(version));
    await withdrawAction(formData);
  };
  return (
    <ModalDialog
      role="alertdialog"
      triggerLabel={t('account.joinRequest.withdraw')}
      triggerClassName="btn btn--outline btn--sm min-h-touch border-bad text-bad"
      title={t('account.joinRequest.withdrawDialog.title')}
      closeLabel={t('account.common.close')}
      footer={
        <>
          <ModalDialogClose className="btn btn--outline">{t('account.common.cancel')}</ModalDialogClose>
          <ModalDialogAction
            className="btn btn--danger"
            pendingLabel={t('account.joinRequest.withdrawDialog.pending')}
            action={confirm}
            onError={(): void => setFailed(true)}
          >
            {t('account.joinRequest.withdraw')}
          </ModalDialogAction>
        </>
      }
    >
      <p className="m-0">{t('account.joinRequest.withdrawDialog.body')}</p>
      {/* Server-rendered fallback values: the dialog's confirm posts these. */}
      <input type="hidden" name="requestId" value={requestId} />
      <input type="hidden" name="expectedVersion" value={version} />
      <div role="status">
        {failed ? <p className="mt-2 mb-0 text-[13px] text-bad">{t('account.joinRequest.withdrawDialog.failed')}</p> : null}
      </div>
    </ModalDialog>
  );
}
