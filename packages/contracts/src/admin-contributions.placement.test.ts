import { describe, expect, expectTypeOf, it } from 'vitest';
import type { OrganizationStatus } from './organizations.js';
import {
  AdminZoneNameSchema,
  RECORD_TAB_ZONE_NAMES,
  isRecordTabZoneName,
  type AdminZoneProps,
  type OpportunityDetailZoneProps,
  type OrderDetailZoneProps,
  type OrganizationDetailOverviewZoneProps,
  type OrganizationDetailSalesZoneProps,
  type OrganizationDetailZoneProps,
  type CustomerDeleteChoicesZoneProps,
  type EditorSaveSessionHandle,
  type ProjectDetailZoneProps,
  type QuoteRequestCreateOriginZoneProps,
  type QuoteRequestDetailSidebarZoneProps,
  type QuoteRequestDetailZoneProps,
} from './admin-contributions.js';

/**
 * Issue #1452 (UX audit DS-20) and #1526 (WORK-12) — a contribution declares
 * whether it belongs in a tab body or in a sidebar by naming the host-declared
 * member for that place. The placement is the member, so `check:admin-zones`
 * compares it to what the host renders.
 */
describe('placement members of the zone enum', () => {
  it('declares the organization Sales tab body and three detail sidebars', () => {
    expect(AdminZoneNameSchema.options).toEqual(
      expect.arrayContaining([
        'organization.detail.sales',
        'order.detail.sidebar',
        'quote_request.detail.sidebar',
        'opportunity.detail.sidebar',
      ]),
    );
  });

  it('keeps every `.detail.after` member the sidebars sit beside', () => {
    expect(AdminZoneNameSchema.options).toEqual(
      expect.arrayContaining([
        'organization.detail.after',
        'order.detail.after',
        'quote_request.detail.after',
        'opportunity.detail.after',
        'task.detail.after',
      ]),
    );
  });

  it('carries the host record id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'organization.detail.sales'>>().toEqualTypeOf<OrganizationDetailSalesZoneProps>();
    expectTypeOf<OrganizationDetailSalesZoneProps>().toEqualTypeOf<{ readonly organizationId: string }>();
    expectTypeOf<AdminZoneProps<'order.detail.sidebar'>>().toEqualTypeOf<OrderDetailZoneProps>();
    expectTypeOf<AdminZoneProps<'opportunity.detail.sidebar'>>().toEqualTypeOf<OpportunityDetailZoneProps>();
  });

  it('219 — the quote sidebar alone also names the base quote, when the reader may read it (research R-10)', () => {
    expectTypeOf<AdminZoneProps<'quote_request.detail.sidebar'>>().toEqualTypeOf<QuoteRequestDetailSidebarZoneProps>();
    expectTypeOf<QuoteRequestDetailSidebarZoneProps>().toEqualTypeOf<{
      readonly quoteRequestId: string;
      readonly baseQuoteRequestId?: string;
      readonly quoteRequestVersion?: number;
    }>();
    expectTypeOf<AdminZoneProps<'quote_request.detail.after'>>().toEqualTypeOf<QuoteRequestDetailZoneProps>();
    expectTypeOf<AdminZoneProps<'quote_request.detail.tabs'>>().toEqualTypeOf<QuoteRequestDetailZoneProps>();
    const props: AdminZoneProps<'quote_request.detail.sidebar'> = { quoteRequestId: 'q' };
    expect(props).toEqual({ quoteRequestId: 'q' });
  });
});

/**
 * Issue #1905 — the Project detail was the one record screen of its family no
 * module could add to. It gains a stack after its tabs and a sidebar beside
 * them, on the terms of the order's and the quote request's two members. Its
 * tab strip takes contributed tabs through a third member,
 * `project.detail.tabs` (`specs/197-universal-record-tabs/` WP-8), which is a
 * record-tab zone; the stack and the sidebar stay plain zones.
 */
describe('the Project detail zones (issue #1905)', () => {
  it('declares project.detail.after and project.detail.sidebar', () => {
    expect(AdminZoneNameSchema.options).toEqual(
      expect.arrayContaining(['project.detail.after', 'project.detail.sidebar']),
    );
  });

  it('keeps the stack and the sidebar plain zones; the tab strip is project.detail.tabs (spec 197 WP-8)', () => {
    expect(isRecordTabZoneName('project.detail.after')).toBe(false);
    expect(isRecordTabZoneName('project.detail.sidebar')).toBe(false);
    expect(RECORD_TAB_ZONE_NAMES).toContain('project.detail.tabs');
  });

  it('carries the Project id and nothing else', () => {
    expectTypeOf<AdminZoneProps<'project.detail.after'>>().toEqualTypeOf<ProjectDetailZoneProps>();
    expectTypeOf<AdminZoneProps<'project.detail.sidebar'>>().toEqualTypeOf<ProjectDetailZoneProps>();
    expectTypeOf<ProjectDetailZoneProps>().toEqualTypeOf<{ readonly projectId: string }>();
  });
});

/**
 * Issue #2550 — the organization detail's Overview tab gains a stack right under the moderation
 * panel. Its props are the Commerce stack's plus the organization's current status, so a
 * contribution can show itself only while the organization waits for verification.
 */
describe('the organization Overview zone (issue #2550)', () => {
  it('declares organization.detail.overview, a plain zone', () => {
    expect(AdminZoneNameSchema.options).toContain('organization.detail.overview');
    expect(isRecordTabZoneName('organization.detail.overview')).toBe(false);
  });

  it('carries the organization id, the page save session and the status', () => {
    expectTypeOf<AdminZoneProps<'organization.detail.overview'>>().toEqualTypeOf<OrganizationDetailOverviewZoneProps>();
    expectTypeOf<OrganizationDetailOverviewZoneProps>().toMatchTypeOf<OrganizationDetailZoneProps>();
    expectTypeOf<OrganizationDetailOverviewZoneProps['status']>().toEqualTypeOf<OrganizationStatus>();
  });
});

/**
 * The quote request create screen opened from another record names that record
 * through a zone, because only the module that owns the origin type can read it.
 */
describe('the quote_request.create.origin member', () => {
  it('is a plain zone, not a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('quote_request.create.origin');
    expect(isRecordTabZoneName('quote_request.create.origin')).toBe(false);
  });

  it('carries the origin the screen was opened with and nothing else — there is no request id yet', () => {
    expectTypeOf<AdminZoneProps<'quote_request.create.origin'>>().toEqualTypeOf<QuoteRequestCreateOriginZoneProps>();
    expectTypeOf<QuoteRequestCreateOriginZoneProps>().toEqualTypeOf<{
      readonly originType: string;
      readonly originId: string;
    }>();
  });
});

/** What else ends with a customer's account, asked in the dialog that deletes it (issue #3099). */
describe('the customer.delete.choices member', () => {
  it('is a plain zone, not a record-tab zone', () => {
    expect(AdminZoneNameSchema.options).toContain('customer.delete.choices');
    expect(isRecordTabZoneName('customer.delete.choices')).toBe(false);
  });

  it("carries the customer and the dialog's own save session", () => {
    expectTypeOf<AdminZoneProps<'customer.delete.choices'>>().toEqualTypeOf<CustomerDeleteChoicesZoneProps>();
    expectTypeOf<CustomerDeleteChoicesZoneProps>().toEqualTypeOf<{
      readonly customerId: string;
      readonly saveSession: EditorSaveSessionHandle;
    }>();
  });
});
