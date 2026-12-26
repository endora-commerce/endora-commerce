import type { ReactNode } from 'react';
import type { UrlRedirectRule } from '@endora-commerce/contracts';
import { contentLanguageName } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/** Beside *Dropped: loop*: the redirects this one loops with, by their old address and language, so one can be repaired (#3280). */
export function LoopNote({ loopWith }: { readonly loopWith: UrlRedirectRule['loopWith'] }): ReactNode {
  const t = useTranslation('url_redirects');
  const { language } = useTranslationContext();
  if (loopWith === undefined) return null;
  if (loopWith.length === 0) return <span className="text-xs text-muted-foreground">{t('loop.self')}</span>;
  return (
    <span className="text-xs text-muted-foreground">
      {t('loop.with')}{' '}
      {loopWith.map((rule, index) => (
        <span key={`${rule.source} ${rule.languageCode ?? ''}`}>
          <code className="break-all font-mono">{rule.source}</code>
          {rule.languageCode === null ? null : ` (${contentLanguageName(rule.languageCode, language)})`}
          {index < loopWith.length - 1 ? ', ' : null}
        </span>
      ))}
    </span>
  );
}
