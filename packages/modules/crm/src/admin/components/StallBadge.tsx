import { useId, type ReactNode } from 'react';
import { Hourglass } from 'lucide-react';
import type { OpportunityStallMark } from '@endora-commerce/contracts';
import { Badge, HelpTip } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { daysLabel, stallDays } from '../lib/stall-format.js';

export interface StallBadgeProps {
  mark: OpportunityStallMark;
  /** The name of the status the Opportunity is stalled in. */
  statusName: string;
  /**
   * `long` (the default) names the status; `besideStatus` leaves it out, for a place where the
   * status badge stands right beside it (the list's status cell); `short` on a board card —
   * "Stalled · 12 days", the long form its accessible name and its tooltip.
   */
  size?: 'long' | 'besideStatus' | 'short';
  id?: string;
}

/**
 * The stalled mark (`specs/224-crm-stalled-opportunities/` FR-030, FR-031): an hourglass and
 * words — never colour alone (WCAG 1.4.1). What a day is is said once per screen, by the
 * help tip beside *Stalled only* (or beside the marks on an Opportunity's screen), not here: a
 * `title` on a non-focusable badge reaches neither the keyboard nor a touch screen.
 */
export function StallBadge(props: StallBadgeProps): ReactNode {
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  const count = stallDays(props.mark.enteredAt);
  const limit = daysLabel(props.mark.thresholdDays, language);
  const long = t('opportunity.stall.badge', {
    duration: daysLabel(count, language),
    status: props.statusName,
    limit,
  });
  const size = props.size ?? 'long';
  const words =
    size === 'short'
      ? t('opportunity.stall.badgeShort', { duration: daysLabel(count, language, 'short') })
      : size === 'besideStatus'
        ? t('opportunity.stall.badgeBesideStatus', { duration: daysLabel(count, language), limit })
        : long;
  return (
    <Badge
      {...(props.id === undefined ? {} : { id: props.id })}
      variant="warning"
      className="shrink-0 gap-1 font-medium"
      {...(size === 'short' ? { title: long, 'aria-label': long, role: 'img' } : {})}
    >
      <Hourglass aria-hidden="true" className="size-3.5" />
      <span>{words}</span>
    </Badge>
  );
}

/**
 * The long mark with what a day is behind a ⓘ named after it — for a screen with no *Stalled
 * only* toggle to carry that help tip (an Opportunity's own screen).
 */
export function StallBadgeWithHelp(props: Omit<StallBadgeProps, 'size' | 'id'>): ReactNode {
  const t = useTranslation('crm');
  const id = useId();
  return (
    <>
      <StallBadge {...props} id={id} />
      <HelpTip subjectId={id}>{t('opportunity.stall.tooltip')}</HelpTip>
    </>
  );
}
