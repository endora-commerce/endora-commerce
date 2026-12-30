import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { cn, useAuth } from '@endora-commerce/admin-kit/lib';
import {
  opportunityHref,
  opportunityLinkText,
  type OpportunityAddressee,
  type OpportunityHrefOptions,
} from '../lib/opportunity-address.js';

/**
 * A link to one Opportunity, wherever a screen names one (`specs/209-quote-led-crm/` research
 * R-13, A-4). `opportunityHref` decides where it leads: the Opportunity's page, or — for an
 * active quote's Opportunity in quote-led mode — the quote's page, named by the quote's number.
 * A reader who may not open quotes sees that number as plain text: no link, nothing opened.
 */
export function OpportunityLink(props: {
  opportunity: OpportunityAddressee;
  /** What the link reads for a classic Opportunity (its number, as the screen showed it). */
  label: string;
  className?: string;
  options?: OpportunityHrefOptions;
  'aria-label'?: string;
}): ReactNode {
  const { opportunity, label, className, options } = props;
  const t = useTranslation('crm');
  const { hasPermission } = useAuth();
  const href = opportunityHref(opportunity, hasPermission, options);
  const text = opportunityLinkText(opportunity, label, t);
  if (href === null) return <span className={cn('font-medium', className?.includes('block') && 'block')}>{text}</span>;
  return (
    <Link
      to={href}
      className={className ?? 'font-medium text-primary underline-offset-4 hover:underline'}
      {...(props['aria-label'] === undefined ? {} : { 'aria-label': props['aria-label'] })}
    >
      {text}
    </Link>
  );
}
