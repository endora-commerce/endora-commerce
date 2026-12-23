'use client';

import type { ReactNode } from 'react';
import './globals.css';
import { PageErrorNotice } from '../components/PageErrorNotice';
import { localeOfPath } from '../lib/i18n/document-locale';
import { useTranslator } from '../lib/i18n/translation-overrides';

/**
 * The error page when the root layout itself failed, so there is no header, no brand and no
 * `<html lang>` to read the language from: it comes from the address, which starts with it.
 */
export default function GlobalError({ error }: { error: Error & { digest?: string } }): ReactNode {
  const locale = localeOfPath(typeof window === 'undefined' ? '' : window.location.pathname);
  const t = useTranslator(locale);
  return (
    <html lang={locale} data-theme="industria">
      <head>
        <title>{t('pageError.heading')}</title>
        <meta name="robots" content="noindex" />
      </head>
      <body>
        <main>
          <PageErrorNotice t={t} digest={error.digest} />
        </main>
      </body>
    </html>
  );
}
