import { useEffect, useRef, type ReactElement } from 'react';
import { Alert, AlertDescription, Button, InlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #3443 — the English texts an earlier editor filled in, and one button
 * that clears them on the canvas. After the click the same place says what was
 * done and takes the focus, because the button that had it is gone. The status
 * is mounted from the first render, so that a screen reader announces it; with
 * nothing to say it takes no space.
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
}): ReactElement {
  const { t, tPlural } = useTranslationContext();
  const result = useRef<HTMLParagraphElement>(null);
  const done = count === 0 && cleared !== null;
  useEffect(() => {
    if (done) result.current?.focus();
  }, [done]);

  return (
    <div>
      <InlineStatus ref={result} tabIndex={-1} className={done ? 'mt-3 flex' : 'flex'}>
        {done
          ? tPlural('document_templates', 'editor.formerEnglish.cleared', cleared, { count: cleared })
          : null}
      </InlineStatus>
      {count > 0 ? (
        <Alert variant="warning" className="mt-3">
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
      ) : null}
    </div>
  );
}
