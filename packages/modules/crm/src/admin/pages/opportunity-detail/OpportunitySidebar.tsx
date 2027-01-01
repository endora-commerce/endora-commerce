import { useId, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import type { OpportunityDetail } from '@endora-commerce/contracts';
import { formatDateTime } from '@endora-commerce/admin-kit/lib';
import { Card, CardContent } from '@endora-commerce/admin-kit/ui';
import { useAppLanguage, useTranslation } from '@endora-commerce/admin-kit/i18n';
import { AdminZone, useAdminZone } from '@endora-commerce/admin-kit/zones';
import { AssigneeSection } from '../../components/AssigneeSection.js';
import { OpportunityValue } from '../../components/OpportunityValue.js';
import { TagsSection } from '../../components/TagsSection.js';
import { NO_VALUE } from '../../lib/labels.js';
import {
  ContactFact,
  ExpectedCloseDateFact,
  OpportunityFormNotices,
  OpportunityFormSection,
  SalesChannelFact,
} from './edit-form.js';

/** The dash every CRM screen shows for a fact with no value — and says "not set". */
function NotSet(): ReactNode {
  const t = useTranslation('crm');
  return (
    <>
      <span aria-hidden="true" className="text-muted-foreground">
        {NO_VALUE}
      </span>
      <span className="sr-only">{t('opportunity.facts.notSet')}</span>
    </>
  );
}

/**
 * One fact: a small quiet label above its value. A fact with no value shows the
 * dash every CRM screen uses and *says* "not set" — a dash alone is read as
 * punctuation, or not at all.
 */
function Fact(props: { label: string; children: ReactNode }): ReactNode {
  const empty = props.children === null || props.children === undefined || props.children === '';
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{props.label}</dt>
      <dd className="mt-0.5 text-sm [overflow-wrap:anywhere]">
        {empty ? <NotSet /> : props.children}
      </dd>
    </div>
  );
}

/** A group of facts under a small heading. */
function FactGroup(props: { title: string; children: ReactNode }): ReactNode {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-3 py-5 first:pt-0 last:pb-0">
      <h2
        id={headingId}
        className="text-xs font-semibold uppercase tracking-wider text-muted-foreground"
      >
        {props.title}
      </h2>
      {props.children}
    </section>
  );
}

export interface OpportunitySidebarProps {
  opportunity: OpportunityDetail;
  /** `crm:write` — without it every fact is read and none can be changed. */
  canWrite: boolean;
  /** The Sales Channel's name, or `null` while it is unknown or there is none. */
  salesChannelName: string | null;
  onChange: (next: OpportunityDetail) => void;
  reload: () => Promise<void>;
  /** Where the page's grid puts the column. */
  className?: string;
}

/**
 * The facts of an Opportunity, in one card beside the stage bar and whichever
 * tab is open (User Story 20): four groups, most-asked first — what it is worth and by when, who it is for
 * and who holds it, how it is classified, and the record itself.
 *
 * **Every fact that can change is changed here, where it is shown**
 * (`specs/158-crm-opportunity-inline-editing/`, FR-001): the value and its
 * mode, the expected close date, the contact person, the assignee, the Sales
 * Channel and the tags — each in place, with its own *Save* and *Cancel*, and
 * through the endpoint it always had. What cannot change — the Organization,
 * the source, the number and the dates of the record — is read only.
 *
 * Nothing is behind a hover, and an empty fact is shown as empty instead of
 * being left out, so the column has the same shape for every Opportunity.
 *
 * `specs/193-admin-form-extensions/` WP-E4 — each group's editable facts are a
 * section of the declared form `opportunity.edit` (`edit-form.tsx`), so a
 * deployment may relabel, move, hide or lock them and a module may add a slot
 * field among them; the read-only facts stay where they are. Rendered outside
 * the form, the facts are drawn as they were.
 */
export function OpportunitySidebar(props: OpportunitySidebarProps): ReactNode {
  const { opportunity, canWrite, salesChannelName, onChange, reload, className } = props;
  const t = useTranslation('crm');
  const { language } = useAppLanguage();
  // Issues #1452 / #1526 (UX audit DS-20, WORK-12) — the panels other modules add about the
  // Opportunity. The wrapper is drawn only while something fills the zone, so with every
  // contributor off the sidebar is the one it was, with no rule over nothing.
  const zoneShown = useAdminZone('opportunity.detail.sidebar', { opportunityId: opportunity.id }).length > 0;

  return (
    <aside aria-label={t('opportunity.section.details')} className={className}>
      <Card>
        <CardContent className="divide-y divide-border">
      <FactGroup title={t('opportunity.facts.valueAndDeadline')}>
        {/* `specs/193-admin-form-extensions/` WP-E4 — each group's editable facts are a section of `opportunity.edit`. */}
        <OpportunityFormSection
          section="valueAndDeadline"
          className="space-y-3"
          fallback={
            <>
              <OpportunityValue opportunity={opportunity} canWrite={canWrite} onChange={onChange} reload={reload} />
              <ExpectedCloseDateFact opportunity={opportunity} canEdit={canWrite} onChange={onChange} />
            </>
          }
        />
      </FactGroup>

      <FactGroup title={t('opportunity.facts.customer')}>
        <dl className="space-y-3">
          <Fact label={t('opportunity.field.organization')}>
            <Link
              to={`/organizations/${opportunity.organization.id}`}
              className="-my-3 inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline sm:my-0 sm:min-h-0"
            >
              {opportunity.organization.name}
            </Link>
          </Fact>
          {/* `specs/209-quote-led-crm/` FR-016 — who pays, beside who buys, only when it is set. */}
          {opportunity.payerOrganization ? (
            <Fact label={t('opportunity.field.payer')}>
              <Link
                to={`/organizations/${opportunity.payerOrganization.id}`}
                className="-my-3 inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline sm:my-0 sm:min-h-0"
              >
                {opportunity.payerOrganization.name}
              </Link>
            </Fact>
          ) : null}
        </dl>
        <OpportunityFormSection
          section="customer"
          className="space-y-3"
          fallback={
            <>
              <ContactFact opportunity={opportunity} canEdit={canWrite} onChange={onChange} />
              <AssigneeSection opportunity={opportunity} canWrite={canWrite} onChange={onChange} />
            </>
          }
        />
      </FactGroup>

      <FactGroup title={t('opportunity.facts.classification')}>
        <OpportunityFormSection
          section="channel"
          className="space-y-3"
          fallback={
            <SalesChannelFact
              opportunity={opportunity}
              canEdit={canWrite}
              onChange={onChange}
              salesChannelName={salesChannelName}
            />
          }
        />
        <dl className="space-y-3">
          <Fact label={t('opportunity.field.source')}>
            {t(`opportunity.source.${opportunity.source}`)}
          </Fact>
        </dl>
        <OpportunityFormSection
          section="tags"
          className="space-y-3"
          fallback={<TagsSection opportunity={opportunity} canWrite={canWrite} onChange={onChange} />}
        />
      </FactGroup>

      <FactGroup title={t('opportunity.facts.record')}>
        <dl className="space-y-3">
          <Fact label={t('opportunity.field.number')}>{opportunity.number}</Fact>
          <Fact label={t('opportunity.field.created')}>
            {formatDateTime(opportunity.createdAt, language)}
          </Fact>
          <Fact label={t('opportunity.field.updated')}>
            {formatDateTime(opportunity.updatedAt, language)}
          </Fact>
          {opportunity.closedAt ? (
            <Fact label={t('opportunity.field.closed')}>
              {formatDateTime(opportunity.closedAt, language)}
            </Fact>
          ) : null}
        </dl>
      </FactGroup>

      {/* `specs/193-admin-form-extensions/` §3.1 — a slot change discarded with its module, said where it stays. */}
      <div className="pt-5 empty:hidden">
        <OpportunityFormNotices />
      </div>

      {zoneShown ? (
        <div className="space-y-(--section-gap) pt-5">
          <AdminZone name="opportunity.detail.sidebar" props={{ opportunityId: opportunity.id }} chrome="section" />
        </div>
      ) : null}
        </CardContent>
      </Card>
    </aside>
  );
}
