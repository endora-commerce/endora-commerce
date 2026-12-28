import type { ReactNode } from 'react';
import { CalendarX } from 'lucide-react';
import { Badge } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { calendarDateLabel } from '../lib/labels.js';

/**
 * The overdue mark (`specs/224-crm-stalled-opportunities/` FR-005, FR-030): an open
 * Opportunity whose expected close date has passed in the reporting time zone. An icon and
 * words, never colour alone.
 */
export function OverdueBadge(props: { expectedCloseDate: string }): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  return (
    <Badge variant="warning" className="shrink-0 gap-1 font-medium">
      <CalendarX aria-hidden="true" className="size-3.5" />
      <span>{t('opportunity.overdue.badge', { date: calendarDateLabel(props.expectedCloseDate, language) })}</span>
    </Badge>
  );
}
