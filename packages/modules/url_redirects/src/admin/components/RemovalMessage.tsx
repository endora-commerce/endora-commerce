import type { ReactNode } from 'react';
import type { UrlRedirectIssue } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { IssueList } from './IssueList.js';

/** The most warnings a confirmation spells out; the rest are counted, so the question stays in view. */
const SHOWN = 3;

/**
 * The question of a delete or a switch-off, with what it would leave behind (213 T140). `warnings`
 * is `null` when the check gave no answer: the question is asked all the same, and says so.
 */
export function RemovalMessage({ question, warnings }: { readonly question: string; readonly warnings: readonly UrlRedirectIssue[] | null }): ReactNode {
  const t = useTranslation('url_redirects');
  return (
    <div className="space-y-3">
      <p>{question}</p>
      {warnings === null ? <p className="text-muted-foreground">{t('removal.notChecked')}</p> : null}
      {warnings !== null && warnings.length > 0 ? <IssueList refusals={[]} warnings={warnings.slice(0, SHOWN)} /> : null}
      {warnings !== null && warnings.length > SHOWN ? <p>{t('removal.more', { count: warnings.length - SHOWN })}</p> : null}
    </div>
  );
}
