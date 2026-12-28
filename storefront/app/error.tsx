'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { PageErrorNotice } from '../components/PageErrorNotice';
import { documentLocale, FALLBACK_LOCALE } from '../lib/i18n/document-locale';
import { useTranslator } from '../lib/i18n/translation-overrides';

/**
 * The error page of every route without a boundary of its own (issue #2916), inside the shop's
 * header and footer.
 *
 * The response behind it is a `500`: a page that exists never answers a `404` or an empty listing
 * because the backend was slow. Next cannot answer `503` once a render has started, and it writes no
 * content into the `500` document, so this page is drawn by the browser and a visitor without
 * JavaScript sees none.
 */
export default function PageError({ error }: { error: Error & { digest?: string } }): ReactNode {
  const [locale, setLocale] = useState(FALLBACK_LOCALE);
  useEffect(() => setLocale(documentLocale()), []);
  const t = useTranslator(locale);
  // The failed page's metadata may have named it already, as "Product not found" when the read failed.
  useEffect(() => {
    document.title = t('pageError.heading');
  }, [t]);
  return <PageErrorNotice t={t} digest={error.digest} />;
}
