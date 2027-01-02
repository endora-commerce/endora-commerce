import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { isQuoteLedMode } from '../domain/quote-led-mode.js';
import {
  QUOTE_LED_SEED_KEY,
  QUOTE_LED_SEED_NAMES,
  planQuoteLedSeed,
  type SeedPlan,
} from '../domain/quote-led-seed.js';
import { REORDER_WEIGHT_STEP } from './status-reorder.js';
import { lockCrmWorkflow } from './workflow-lock.js';

export interface QuoteLedSeedServiceDeps {
  commandBus: CommandBus;
  emFactory: () => EntityManager;
  settings: Pick<SettingsReadPort, 'get'>;
}

export type SeedOutcome = 'seeded' | 'already-seeded' | 'mode-off';

/**
 * Seeds the quote-led defaults once per installation (`specs/209-quote-led-crm/` FR-049,
 * research R-05): the stages, the trigger mapping and the edges `planQuoteLedSeed` plans.
 *
 * One Command, `crm.workflow.seed_quote_led`, under the lock every write
 * to the workflow takes (`workflow-lock.ts`); it re-checks the mark `crm_seed_marks.quote_led_defaults` and does nothing when it exists — so a
 * seeded stage an operator deleted is never seeded again. Every insert is `on conflict do
 * nothing`, so an operator's row is never overwritten. Run on `settings.value_changed` and by
 * the sweep; never by a migration or a read route.
 */
export class QuoteLedSeedService {
  constructor(private readonly deps: QuoteLedSeedServiceDeps) {}

  /** Whether the sweep has seeding to do: the mode on and no mark yet. Reads only. */
  async needsSeed(): Promise<boolean> {
    if (!(await isQuoteLedMode(this.deps.settings))) return false;
    const marked = await this.deps
      .emFactory()
      .execute<Array<{ key: string }>>(`select "key" from "crm_seed_marks" where "key" = ?`, [QUOTE_LED_SEED_KEY]);
    return marked.length === 0;
  }

  async ensureSeeded(): Promise<SeedOutcome> {
    if (!(await isQuoteLedMode(this.deps.settings))) return 'mode-off';
    return this.deps.commandBus.run<SeedOutcome>({
      action: 'crm.workflow.seed_quote_led',
      objectType: 'crm_opportunity_status',
      objectId: QUOTE_LED_SEED_KEY,
      run: async ({ em }) => {
        await lockCrmWorkflow(em);
        const marked = await em.execute<Array<{ key: string }>>(
          `select "key" from "crm_seed_marks" where "key" = ?`,
          [QUOTE_LED_SEED_KEY],
        );
        if (marked.length > 0) return { result: 'already-seeded', skipAudit: true };

        const stages = await em.execute<Array<{ code: string; kind: string; weight: number }>>(
          `select "code", "kind", "weight" from "crm_opportunity_statuses"`,
        );
        const mapped = await em.execute<Array<{ trigger_code: string }>>(
          `select "trigger_code" from "crm_quote_trigger_mappings"`,
        );
        const edges = await em.execute<Array<{ from_status_code: string; to_status_code: string }>>(
          `select "from_status_code", "to_status_code" from "crm_opportunity_status_transitions"`,
        );
        const plan = planQuoteLedSeed({
          stages,
          mappedTriggers: new Set(mapped.map((row) => row.trigger_code)),
          edges: new Set(edges.map((row) => `${row.from_status_code}>${row.to_status_code}`)),
        });

        let weight = stages.reduce((max, stage) => Math.max(max, Number(stage.weight)), 0);
        const created: string[] = [];
        for (const stage of plan.createStages) {
          weight += REORDER_WEIGHT_STEP;
          const name = { en: QUOTE_LED_SEED_NAMES.en[stage.code] ?? stage.code, pl: QUOTE_LED_SEED_NAMES.pl[stage.code] ?? stage.code };
          const rows = await em.execute<Array<{ code: string }>>(
            `insert into "crm_opportunity_statuses"
               ("id", "code", "name", "default_name", "kind", "is_initial", "weight", "color", "created_at", "updated_at")
             values (gen_random_uuid(), ?, ?::jsonb, ?, ?, false, ?, '#64748b', now(), now())
             on conflict do nothing
             returning "code"`,
            [stage.code, JSON.stringify(name), name.en, stage.kind, weight],
          );
          if (rows.length > 0) created.push(stage.code);
        }
        const mappings: string[] = [];
        for (const mapping of plan.mappings) {
          const rows = await em.execute<Array<{ trigger_code: string }>>(
            `insert into "crm_quote_trigger_mappings"
               ("id", "trigger_code", "opportunity_status_code", "created_at", "updated_at")
             values (gen_random_uuid(), ?, ?, now(), now())
             on conflict do nothing
             returning "trigger_code"`,
            [mapping.triggerCode, mapping.opportunityStatusCode],
          );
          if (rows.length > 0) mappings.push(`${mapping.triggerCode}>${mapping.opportunityStatusCode}`);
        }
        const added: string[] = [];
        for (const edge of plan.edges) {
          const rows = await em.execute<Array<{ id: string }>>(
            `insert into "crm_opportunity_status_transitions" ("id", "from_status_code", "to_status_code", "created_at")
             values (gen_random_uuid(), ?, ?, now())
             on conflict do nothing
             returning "id"`,
            [edge.fromStatusCode, edge.toStatusCode],
          );
          if (rows.length > 0) added.push(`${edge.fromStatusCode}>${edge.toStatusCode}`);
        }
        const summary = summaryOf(plan, { created, mappings, edges: added });
        await em.execute(
          `insert into "crm_seed_marks" ("key", "applied_at", "summary") values (?, now(), ?::jsonb)
           on conflict do nothing`,
          [QUOTE_LED_SEED_KEY, JSON.stringify(summary)],
        );
        return { result: 'seeded', before: null, after: summary };
      },
    });
  }
}

function summaryOf(
  plan: SeedPlan,
  written: { created: string[]; mappings: string[]; edges: string[] },
): Record<string, unknown> {
  return {
    seeded: written.created,
    recognised: [...plan.recognised],
    kindMismatch: [...plan.kindMismatch],
    mappings: written.mappings,
    edges: written.edges,
  };
}
