'use client';

import { useState, type ReactNode } from 'react';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { ModalDialog, ModalDialogAction, ModalDialogClose } from '../ModalDialog';

const WITHDRAWAL = {
  trigger: 'account.withdraw.cancel.trigger',
  title: 'account.withdraw.cancel.title',
  body: 'account.withdraw.cancel.body',
  confirm: 'account.withdraw.cancel.confirm',
  keep: 'account.withdraw.cancel.keep',
  pending: 'account.withdraw.cancel.pending',
  failed: 'account.withdraw.cancel.failed',
} as const;

const CASE = {
  trigger: 'account.return.cancel.trigger',
  title: 'account.return.cancel.title',
  body: 'account.return.cancel.body',
  confirm: 'account.return.cancel.confirm',
  keep: 'account.return.cancel.keep',
  pending: 'account.return.cancel.pending',
  failed: 'account.return.cancel.failed',
} as const;

/**
 * Issue #905 — *Cancel* on the customer's case page. It asks first, in an alertdialog that opens on
 * the harmless choice: of a withdrawal it says that it then no longer counts, and that a new one is
 * possible only within the withdrawal period. The page renders it only while the API says the case
 * may be cancelled; a refusal the API answers all the same is said in the dialog, which stays open.
 */
export function CancelReturnButton({
  caseId,
  withdrawal,
  locale,
  cancelAction,
}: {
  caseId: string;
  /** The case is a consumer's withdrawal from the contract. */
  withdrawal: boolean;
  locale: string;
  cancelAction: (formData: FormData) => void | Promise<void>;
}): ReactNode {
  const t = useTranslator(locale);
  const [failed, setFailed] = useState(false);
  const copy = withdrawal ? WITHDRAWAL : CASE;

  const confirm = async (): Promise<void> => {
    setFailed(false);
    const formData = new FormData();
    formData.set('id', caseId);
    await cancelAction(formData);
  };

  return (
    <ModalDialog
      triggerLabel={t(copy.trigger)}
      triggerClassName="btn btn--outline btn--sm"
      title={t(copy.title)}
      closeLabel={t('account.common.close')}
      role="alertdialog"
      footer={
        <>
          <ModalDialogClose className="btn btn--outline" initialFocus>
            {t(copy.keep)}
          </ModalDialogClose>
          <ModalDialogAction
            className="btn btn--danger"
            pendingLabel={t(copy.pending)}
            action={confirm}
            onError={(): void => setFailed(true)}
          >
            {t(copy.confirm)}
          </ModalDialogAction>
        </>
      }
    >
      <p className="m-0">{t(copy.body)}</p>
      <div role="status">{failed ? <p className="mt-2 mb-0 text-[13px] text-bad">{t(copy.failed)}</p> : null}</div>
    </ModalDialog>
  );
}
