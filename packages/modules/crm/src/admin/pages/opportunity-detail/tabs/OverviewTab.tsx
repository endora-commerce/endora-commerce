import type { ReactNode } from 'react';
import { useAuth } from '@endora-commerce/admin-kit/lib';
import { OpportunityCustomFields } from '../../../components/OpportunityCustomFields.js';
import { DescriptionFact, OpportunityFormSection } from '../edit-form.js';
import type { OpportunityTabProps } from '../tabs.js';

/**
 * The *Overview* tab of an Opportunity: what the deal is about — its
 * description, with the Products, Orders and people it references — and the
 * fields the operator defined for Opportunities.
 *
 * Everything that is a single fact (value, dates, people, tags) is the page's
 * sidebar; the status is the page's stage bar; the linked documents are the
 * Links tab. What is left here is the prose, which wants the wide column.
 *
 * **Each is edited where it is shown** (`specs/158-crm-opportunity-inline-editing/`,
 * FR-002): the description in the formatted field, in place of the text, with
 * its own *Save* (or Ctrl/Cmd + Enter) and *Cancel*; the custom fields in
 * their own panel, as before.
 */
export function OverviewTab(props: OpportunityTabProps): ReactNode {
  const { opportunity, onChange } = props;
  const { hasPermission } = useAuth();
  const canWrite = hasPermission('crm:write');

  return (
    <div className="divide-y divide-border [&>*]:py-6 [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
      {/* `specs/193-admin-form-extensions/` WP-E4 — the description is a section of `opportunity.edit`. */}
      <OpportunityFormSection
        section="description"
        fallback={
          <DescriptionFact
            opportunity={opportunity}
            canEdit={canWrite}
            onChange={onChange}
            orderStatuses={props.orderStatuses}
          />
        }
      />

      <OpportunityCustomFields opportunity={opportunity} canWrite={canWrite} onChange={onChange} />
    </div>
  );
}

export default OverviewTab;
