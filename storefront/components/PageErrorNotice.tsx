'use client';

import type { ReactNode } from 'react';
import type { Translator } from '../lib/i18n/messages';
import { RetryIcon, TryAgainNotice } from './TryAgainNotice';

/**
 * What a visitor sees when a page's render failed: a bug, a failed read, or a read that took longer
 * than `lib/api/read-timeout.ts` allows (issue #2916). The text claims none of them, because an
 * error boundary cannot tell them apart. Next logs the original error under the same `digest`.
 *
 * The retry loads the page again rather than calling the boundary's `reset()`: what failed ran on
 * the server, and `reset()` would only show the same failure once more.
 */
export function PageErrorNotice({ t, digest }: { t: Translator; digest: string | undefined }): ReactNode {
  return (
    <TryAgainNotice
      status={t('pageError.status')}
      heading={t('pageError.heading')}
      body={t('pageError.body')}
      action={
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="btn btn--primary btn--lg min-h-[44px]"
        >
          <RetryIcon />
          {t('pageError.retry')}
        </button>
      }
      retryHint={t('pageError.retryHint')}
      reassurance={t('pageError.reassurance')}
      footnote={
        digest ? (
          <p className="m-0 mt-[16px] font-mono text-[11px] text-muted">
            {t('pageError.referencePrefix')}
            {digest}
          </p>
        ) : null
      }
    />
  );
}
