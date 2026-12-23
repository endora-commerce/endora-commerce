'use client';

import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { CartSubmitButton } from '../CartSubmitButton';

/** What the button came to; a link that cannot be used leaves the page instead. */
export type ConsentWithdrawState = 'idle' | 'withdrawn' | 'unavailable';

/**
 * The one question of the withdrawal page and its answer (`specs/215-product-reviews/`
 * contracts/communication-consents.md §7, §9.6). The confirmation replaces the question in place and
 * takes the focus, because the button it was on is gone; it is never read from the address, so no link
 * can show a withdrawal that did not happen. Works without JavaScript: the form posts and the page is
 * rendered with the result.
 */
export function ConsentWithdrawForm({
  action,
  locale,
}: {
  action: (prev: ConsentWithdrawState, form: FormData) => Promise<ConsentWithdrawState>;
  locale: string;
}): ReactNode {
  const t = useTranslator(locale);
  const [state, dispatch] = useActionState(action, 'idle');
  const heading = useRef<HTMLHeadingElement>(null);
  const withdrawn = state === 'withdrawn';
  useEffect(() => {
    if (withdrawn) heading.current?.focus();
  }, [withdrawn]);

  return (
    <div className="b2b-auth">
      <h1 ref={heading} tabIndex={-1} className="focus:outline-none">
        {t(withdrawn ? 'communicationConsents.withdraw.doneHeading' : 'communicationConsents.withdraw.heading')}
      </h1>
      <p>{t(withdrawn ? 'communicationConsents.withdraw.doneBody' : 'communicationConsents.withdraw.body')}</p>
      {withdrawn ? null : (
        <>
          <div role="status" className="text-fg [&:not(:empty)]:mb-4">
            {state === 'unavailable' ? t('communicationConsents.withdraw.unavailable') : ''}
          </div>
          <form action={dispatch}>
            <CartSubmitButton
              className="btn btn--primary btn--block min-h-[44px]"
              label={t('communicationConsents.withdraw.submit')}
              pendingLabel={t('communicationConsents.withdraw.pending')}
            />
          </form>
        </>
      )}
    </div>
  );
}
