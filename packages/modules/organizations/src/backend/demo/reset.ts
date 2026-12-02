/**
 * Withdraw `organizations`' demo data (feature 113, T222 — contract §2.5).
 *
 * The organisation `seed` finds by the fixed tax id it assigns, deleted by its
 * id — never by a predicate over the table, and never by the tax id itself: in
 * the `per-tree-root` scope a branch may share it (`specs/177-tax-id-scope/` O5). This
 * is the withdrawal that replaces `organizations`' line in the host's
 * `truncate … cascade`, and the replacement is a repair rather than a
 * relocation: an organisation is the tenant every buyer, address, cart, quote
 * request and order hangs off (Principle XI), so that one word took a
 * developer's entire test tenancy with it through the cascade, silently, on
 * every `seed:dev`.
 *
 * The buyer who belongs to this organisation and the credit limit granted to it
 * are withdrawn first, by the composition: `reset` runs the composition's
 * withdrawal before any module's (§5.5), which is also what leaves no row
 * referencing the organisation deleted below.
 *
 * ## What this module itself holds against the organisation (issue #143)
 *
 * Two tables of this module's own name an organisation and are written by
 * using the demo rather than by seeding it: an invitation the buyer sent a
 * colleague, and a sales representative an administrator assigned. The first
 * has a foreign key that refuses the organisation's deletion; the second has
 * none and would be left naming an organisation that is gone. Both are this
 * module's rows, so they are withdrawn here, by the same organisation and
 * before it. The link tables that cascade from it are this module's schema
 * acting on this module's rows.
 *
 * A join request (`specs/191-membership-join-requests/`) is a third: a
 * registrant who asked to join the demo organisation leaves a row naming it as
 * the target, and an approved request names it as the placement too. Both
 * foreign keys are `on delete restrict`, so every request naming the demo
 * organisation either way is withdrawn before it — the target's record (R-13)
 * goes with the target, and an approved request's placement cannot be detached
 * (`organization_join_requests_placement_check`).
 */
import type { DemoResetResult, ModuleDemoContext } from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import { OrganizationInvitation } from '../entities/organization-invitation.entity.js';
import { OrganizationJoinRequest } from '../entities/organization-join-request.entity.js';
import { OrganizationSalesRepAssignment } from '../entities/organization-sales-rep-assignment.entity.js';
import { Organization } from '../entities/organization.entity.js';
import { TaxIdLookupService } from '../services/tax-id-lookup-service.js';
import { DEMO_ORGANIZATION } from './rows.js';

interface OrganizationsDemoCradle {
  readonly emFactory: () => EntityManager;
}

export async function resetDemo(
  context: ModuleDemoContext<ModuleContext>,
): Promise<DemoResetResult> {
  // command-coverage-ignore: the withdrawal half of the demo data above. Same
  // entry point, same `mustBeNonProduction()` guard, same absence of an
  // operator to attribute the write to (contract §2.7).
  const em = context.ctx.cradle<OrganizationsDemoCradle>().emFactory();
  // The row `seed` would find: the tree's root first, deleted rows included.
  const [demo] = await new TaxIdLookupService(() => em).findByTaxId(DEMO_ORGANIZATION.taxId, {
    includeDeleted: true,
    em,
  });
  let invitations = 0;
  let assignments = 0;
  let joinRequests = 0;
  let removed = 0;
  if (demo) {
    const ofTheDemoOrganization = { organizationId: { $in: [demo.id] } };
    invitations = await em.nativeDelete(OrganizationInvitation, ofTheDemoOrganization);
    assignments = await em.nativeDelete(OrganizationSalesRepAssignment, ofTheDemoOrganization);
    joinRequests = await em.nativeDelete(OrganizationJoinRequest, {
      $or: [ofTheDemoOrganization, { placementOrganizationId: { $in: [demo.id] } }],
    });
    removed = await em.nativeDelete(Organization, { id: demo.id });
  }
  return {
    removed: [
      { entity: 'Organization', count: removed },
      { entity: 'OrganizationInvitation', count: invitations },
      { entity: 'OrganizationSalesRepAssignment', count: assignments },
      { entity: 'OrganizationJoinRequest', count: joinRequests },
    ],
  };
}
