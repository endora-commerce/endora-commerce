import { useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Alert, AlertDescription, Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { QUOTE_LED_NOTICE, type QuoteLedNoticeReason } from '../lib/opportunity-address.js';

/** The reason a quote-led redirect handed the screen it led to, or `null`. */
export function useQuoteLedNoticeReason(): QuoteLedNoticeReason | null {
  const state = useLocation().state as Record<string, unknown> | null;
  const reason = state?.[QUOTE_LED_NOTICE];
  return reason === 'create' || reason === 'list' || reason === 'opportunity' ? reason : null;
}

/**
 * `specs/209-quote-led-crm/` FR-030, FR-032 (Checkpoint B) — one line that says why the reader
 * is here and not on the address they asked for: a redirect is never silent. Dismissible, it
 * stays dismissed for this visit (Peak-End: the surprise is explained once, then out of the way).
 */
export function QuoteLedNotice(props: { text: string }): ReactNode {
  const tCore = useTranslation('core');
  const [shown, setShown] = useState(true);
  if (!shown) return null;
  return (
    <Alert className="mb-4">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span>{props.text}</span>
        <Button
          variant="ghost"
          size="sm"
          className="min-h-11 sm:min-h-9"
          onClick={(): void => setShown(false)}
        >
          {tCore('common.action.close')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
