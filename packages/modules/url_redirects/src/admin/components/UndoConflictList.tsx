import type { ReactNode } from 'react';
import type { UrlRedirectUndoConflict } from '@endora-commerce/contracts';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { undoConflictLabels } from '../lib/labels.js';

/**
 * The rules an undo of a bulk deletion left out (`contracts/admin-api.md` §2a): each by its old
 * address as typed and the reason, a `no_longer_valid` one followed by the sentence of the refusal
 * a save would answer today. A rule is named by its source only, never by a target label.
 */
export function UndoConflictList({ conflicts, label }: { conflicts: readonly UrlRedirectUndoConflict[]; label: string }): ReactNode {
  const t = useTranslation('url_redirects');
  return (
    <ul aria-label={label} className="list-disc space-y-0.5 pl-5 text-sm">
      {conflicts.map((conflict) => (
        <li key={conflict.ruleId}>
          <span className="font-mono text-xs">{conflict.sourceDisplay}</span>
          {' — '}
          {undoConflictLabels.label(t, conflict.reason)}
          {conflict.reason === 'no_longer_valid' ? <> {t(`errors.${conflict.details.code}`)}</> : null}
        </li>
      ))}
    </ul>
  );
}
