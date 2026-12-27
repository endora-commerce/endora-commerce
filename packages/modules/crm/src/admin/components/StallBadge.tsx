import type { ReactNode } from 'react';
import { Hourglass } from 'lucide-react';
import type { OpportunityStallMark } from '@endora-commerce/contracts';
import { Badge } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { daysLabel, stallDays } from '../lib/stall-format.js';

export interface StallBadgeProps {
  mark: OpportunityStallMark;
  /** The name of the status the Opportunity is stalled in. */
  statusName: string;
  /** `short` on a board card: "Stalled 12 d", the long form its accessible name. */
  size?: 'long' | 'short';
}

/**
 * The stalled mark (`specs/224-crm-stalled-opportunities/` FR-030, FR-031): an hourglass and
 * words — never colour alone (WCAG 1.4.1) — with the 24-hour sentence as its tooltip (OQ-2).
 */
export function StallBadge(props: StallBadgeProps): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const count = stallDays(props.mark.enteredAt);
  const long = t('opportunity.stall.badge', {
    duration: daysLabel(count, language),
    status: props.statusName,
    limit: daysLabel(props.mark.thresholdDays, language),
  });
  const short = props.size === 'short';
  return (
    <Badge
      variant="warning"
      className="shrink-0 gap-1 font-medium"
      title={short ? `${long}. ${t('opportunity.stall.tooltip')}` : t('opportunity.stall.tooltip')}
      {...(short ? { 'aria-label': long, role: 'img' } : {})}
    >
      <Hourglass aria-hidden="true" className="size-3.5" />
      <span>{short ? t('opportunity.stall.badgeShort', { days: count }) : long}</span>
    </Badge>
  );
}
