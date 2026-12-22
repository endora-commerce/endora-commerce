import type { ReactNode } from 'react';
import { Badge } from '@endora-commerce/admin-kit/ui';
import { contentLanguageName } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { missingLanguages } from '../labels.js';

/**
 * A badge naming the enabled languages a reason or status has no name in, beside the
 * name the row shows — so a gap is seen in the list, not recalled from opening each
 * row (recognition over recall). Nothing when every language has one, and nothing
 * while the enabled languages are not known (`languages` empty).
 */
export function MissingNames({
  names,
  languages,
}: {
  names: Readonly<Record<string, string>> | null | undefined;
  /** The enabled translation languages (issue #2713). */
  languages: readonly string[];
}): ReactNode {
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const missing = missingLanguages(names, languages);
  if (missing.length === 0) return null;
  return (
    <Badge variant="outline">
      {tr('names.missing', { languages: missing.map((code) => contentLanguageName(code, language)).join(', ') })}
    </Badge>
  );
}
