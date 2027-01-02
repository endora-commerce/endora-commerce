import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { DocumentIncompleteLanguage } from '@endora-commerce/contracts';
import { contentLanguageName } from '@endora-commerce/admin-kit/components';
import { useAuth } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #4011 — why the built-in layout prints in English in a language that is switched on: each such
 * language with its number of missing texts, which opens them on the Translations screen for an
 * administrator who may.
 */
export function IncompleteLanguagesNotice({
  languages,
  moduleId,
}: {
  readonly languages: readonly DocumentIncompleteLanguage[];
  /** The module whose texts word the layout. */
  readonly moduleId: string;
}): ReactNode {
  const t = useTranslation('document_templates');
  const { language: adminLanguage } = useTranslationContext();
  const { hasPermission } = useAuth();
  const canOpen = hasPermission('translations:read');
  return (
    <Alert className="mb-3">
      <AlertDescription>
        <p>{t('editor.incompleteLanguages')}</p>
        <ul className="list-disc pl-5">
          {languages.map(({ language, missingTexts }) => {
            const text = t('editor.incompleteLanguage', { language: contentLanguageName(language, adminLanguage), count: missingTexts });
            const query = new URLSearchParams({ language, filter: 'missing', namespace: moduleId }).toString();
            return (
              <li key={language}>
                {canOpen ? (
                  <Link className="font-medium underline underline-offset-2" to={`/settings/translations?${query}`}>
                    {text}
                  </Link>
                ) : (
                  text
                )}
              </li>
            );
          })}
        </ul>
        {canOpen ? <p>{t('editor.incompleteLanguagesOpen')}</p> : null}
      </AlertDescription>
    </Alert>
  );
}
