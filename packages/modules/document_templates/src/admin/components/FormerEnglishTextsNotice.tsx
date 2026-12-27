import { useEffect, useRef, type ReactElement } from 'react';
import { Alert, AlertDescription, Button } from '@endora-commerce/admin-kit/ui';
import { useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #3443 — the English texts an earlier editor filled in, and one button
 * that clears them on the canvas. After the click the same place says what was
 * done and takes the focus, because the button that had it is gone.
 */
export function FormerEnglishTextsNotice({
  count,
  cleared,
  onClear,
}: {
  /** How many such texts the canvas holds. */
  count: number;
  /** How many the operator has just cleared, until the change is saved or undone. */
  cleared: number | null;
  onClear: () => void;
}): ReactElement | null {
  const { t, tPlural } = useTranslationContext();
  const result = useRef<HTMLDivElement>(null);
  const done = count === 0 && cleared !== null;
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);

  if (done) {
    return (
      <Alert ref={result} variant="success" tabIndex={-1}>
        <AlertDescription>
          {tPlural('document_templates', 'editor.formerEnglish.cleared', cleared, {
            count: cleared,
          })}
        </AlertDescription>
      </Alert>
    );
  }
  if (count === 0) return null;
  return (
    <Alert variant="warning">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <p className="font-medium">
            {tPlural('document_templates', 'editor.formerEnglish.found', count, { count })}
          </p>
          <p>{t('document_templates', 'editor.formerEnglish.hint')}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onClear}>
          {t('document_templates', 'editor.formerEnglish.clear')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
