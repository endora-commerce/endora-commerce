import { Migration } from '@mikro-orm/migrations';

/**
 * Issue #4020 — removes the transitions whose source or target status does not exist.
 *
 * A status deleted while another change added a transition to it could leave the transition
 * behind, and then every change to the workflow was refused (`transition_unknown_status`). No
 * Opportunity could use such a transition, so nothing else depends on it.
 */
export class Migration20270102T094533CrmRemoveTransitionsWithoutStatus extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      delete from "crm_opportunity_status_transitions"
       where "id" in (
         select t."id"
           from "crm_opportunity_status_transitions" t
           left join "crm_opportunity_statuses" source on source."code" = t."from_status_code"
           left join "crm_opportunity_statuses" target on target."code" = t."to_status_code"
          where source."id" is null or target."id" is null
       );
    `);
  }

  /** The removed rows led nowhere; there is nothing to put back. */
  override async down(): Promise<void> {}
}
