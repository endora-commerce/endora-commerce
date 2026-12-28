import { Migration } from '@mikro-orm/migrations';

/**
 * Automation steps have an id of their own (issue #3169), so that a subscriber
 * waiting in a paused automation goes on from their step after the list was
 * edited.
 *
 * Every stored step gets one, in place; a run keeps its position, which means
 * the same step before and after. What was sent is recorded by the step's id
 * too, and the claim that keeps a step from being sent twice in a run is
 * unique on it instead of on the position, which an edit moves.
 *
 * `down()` restores the index on the position, and fails on a database where
 * an edited automation has sent two steps from one position of a run. The ids
 * stay in the steps, where an earlier version ignores them.
 */
export class Migration20261224T221500NewsletterAutomationStepIds extends Migration {
  override async up(): Promise<void> {
    this.addSql(`
      update "newsletter_automations" a
         set "steps" = (
           select jsonb_agg(
                    case when s.step ->> 'id' is not null then s.step
                         else s.step || jsonb_build_object('id', gen_random_uuid()) end
                    order by s.position)
             from jsonb_array_elements(a."steps") with ordinality as s(step, position))
       where jsonb_typeof(a."steps") = 'array' and jsonb_array_length(a."steps") > 0;`);
    this.addSql('alter table "newsletter_send_records" add column "step_id" uuid null;');
    this.addSql(`
      update "newsletter_send_records" r
         set "step_id" = (a."steps" -> r."step_index" ->> 'id')::uuid
        from "newsletter_automation_runs" run
        join "newsletter_automations" a on a."id" = run."automation_id"
       where run."id" = r."automation_run_id" and r."step_index" is not null;`);
    this.addSql('drop index if exists "nsr_automation_claim_unique";');
    this.addSql(
      `create unique index "nsr_automation_step_claim_unique" on "newsletter_send_records" ("automation_run_id", "step_id", "subscriber_id") where "automation_run_id" is not null;`,
    );
  }

  override async down(): Promise<void> {
    this.addSql('drop index if exists "nsr_automation_step_claim_unique";');
    this.addSql(
      `create unique index "nsr_automation_claim_unique" on "newsletter_send_records" ("automation_run_id", "step_index", "subscriber_id") where "automation_run_id" is not null;`,
    );
    this.addSql('alter table "newsletter_send_records" drop column "step_id";');
  }
}
