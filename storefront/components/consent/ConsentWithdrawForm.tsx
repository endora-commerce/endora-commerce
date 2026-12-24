'use client';

import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import { useTranslator } from '../../lib/i18n/translation-overrides';
import { CartSubmitButton } from '../CartSubmitButton';

/**
 * What the button came to; a link that cannot be used leaves the page instead. `expired` is not such a
 * link: the cookie that carried its token is gone, and opening the link again brings it back.
 */
export type ConsentWithdrawState = 'idle' | 'withdrawn' | 'expired' | 'unavailable';

/** The states that end the question: the button is gone and the heading says why. */
const ENDED = {
  withdrawn: { heading: 'communicationConsents.withdraw.doneHeading', body: 'communicationConsents.withdraw.doneBody' },
  expired: { heading: 'communicationConsents.withdraw.expiredHeading', body: 'communicationConsents.withdraw.expiredBody' },
} as const;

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
  const ended = state === 'withdrawn' || state === 'expired' ? ENDED[state] : null;
  useEffect(() => {
    if (ended) heading.current?.focus();
  }, [ended]);

  return (
    <div className="b2b-auth">
      <h1 ref={heading} tabIndex={-1} className="focus:outline-none">
        {t(ended?.heading ?? 'communicationConsents.withdraw.heading')}
      </h1>
      <p>{t(ended?.body ?? 'communicationConsents.withdraw.body')}</p>
      {ended ? null : (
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
