import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatOpportunityReferenceToken } from '@endora-commerce/contracts';
import {
  Migration20261007T180600CrmOpportunityReferenceAdminUser,
  Migration20261027T020030CrmOpportunityReferenceDocuments,
  Migration20261208T130308CrmQuoteLedMode,
  Migration20261227T170946CrmOpportunityStalls,
} from '@endora-commerce/mod-crm/migrations';
import {
  LAST_ERROR_EXPIRED_WHERE,
  RECONCILE_NEVER_WHERE,
  RECONCILE_STALE_WHERE,
} from '../../../../packages/modules/crm/src/backend/services/quote-led-sweep-probe.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  CrmOpportunity,
  CrmOpportunityAttachment,
  CrmOpportunityComment,
  CrmMessageReadBaseline,
  CrmOpportunityEvent,
  CrmOpportunityMessageRead,
  CrmOpportunityLink,
  CrmOpportunityReference,
  CrmOpportunityStall,
  CrmOpportunityStatus,
  CrmOpportunityStatusHistory,
  CrmOpportunityStatusTransition,
  CrmOpportunityTag,
  CrmOpportunityValueChange,
  CrmOrderStatusMapping,
  CrmStatusPropagation,
  CrmTag,
  CrmValueCountingStatus,
  CrmOpportunityListSavedView,
  CrmQuoteOpportunity,
  CrmQuoteTriggerMapping,
  CrmQuoteTriggerOutcome,
  CrmSeedMark,
} from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { createCrmOpportunity } from '../../helpers/seed-crm.js';

/**
 * `crm`'s init migration, read back from the database it produced
 * (`specs/143-crm-sales-opportunities/data-model.md`).
 *
 * The schema is asserted from the catalogue rather than through the entity
 * classes, deliberately: an entity that disagrees with its table would still
 * load, and the constraints this file is about — the partial unique indexes,
 * the two `on delete restrict` foreign keys — are properties no entity
 * declaration carries. Indexes are found by definition, not by name, so the
 * assertion is about what the index enforces.
 */

const TABLES = [
  'crm_message_read_baselines',
  'crm_opportunities',
  'crm_opportunity_attachments',
  'crm_opportunity_comments',
  'crm_opportunity_events',
  'crm_opportunity_links',
  'crm_opportunity_list_saved_views',
  'crm_opportunity_message_reads',
  'crm_opportunity_references',
  'crm_opportunity_stalls',
  'crm_opportunity_status_history',
  'crm_opportunity_status_transitions',
  'crm_opportunity_statuses',
  'crm_opportunity_tags',
  'crm_opportunity_value_changes',
  'crm_order_status_mappings',
  'crm_quote_opportunities',
  'crm_quote_trigger_mappings',
  'crm_quote_trigger_outcomes',
  'crm_seed_marks',
  'crm_status_propagations',
  'crm_tags',
  'crm_value_counting_statuses',
] as const;

describe('crm init migration', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function rows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await h.orm.em.getConnection().execute(sql, params)) as T[];
  }

  /** Every index definition on `table`, as Postgres prints it. */
  async function indexDefinitions(table: string): Promise<string[]> {
    const found = await rows<{ indexdef: string }>(
      `select indexdef from pg_indexes where schemaname = current_schema() and tablename = ?`,
      [table],
    );
    return found.map((row) => row.indexdef.replace(/\s+/g, ' '));
  }

  it('creates the twenty-three tables of the data model and no twenty-fourth', async () => {
    const found = await rows<{ table_name: string }>(
      `select table_name from information_schema.tables
        where table_schema = current_schema() and table_name like 'crm\\_%' order by table_name`,
    );
    expect(found.map((row) => row.table_name)).toEqual([...TABLES]);
  });

  it('adds the custom-field value bag to the opportunity — jsonb, not null, empty by default', async () => {
    const found = await rows<{ data_type: string; is_nullable: string; column_default: string | null }>(
      `select data_type, is_nullable, column_default from information_schema.columns
        where table_schema = current_schema() and table_name = 'crm_opportunities'
          and column_name = 'custom_field_values'`,
    );
    expect(found).toEqual([{ data_type: 'jsonb', is_nullable: 'NO', column_default: `'{}'::jsonb` }]);
    // The bag is each host row's own column: besides the opportunity, only a note
    // (`opportunity_note`, issue #2005) gained one — on its own table, with the same shape.
    const elsewhere = await rows<{ table_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
      `select table_name, data_type, is_nullable, column_default from information_schema.columns
        where table_schema = current_schema() and table_name like 'crm\\_%'
          and column_name = 'custom_field_values' and table_name <> 'crm_opportunities'`,
    );
    expect(elsewhere).toEqual([
      { table_name: 'crm_opportunity_comments', data_type: 'jsonb', is_nullable: 'NO', column_default: `'{}'::jsonb` },
    ]);
  });

  it('creates the opportunity number sequence', async () => {
    const found = await rows<{ sequence_name: string }>(
      `select sequence_name from information_schema.sequences
        where sequence_schema = current_schema() and sequence_name = 'crm_opportunity_number_seq'`,
    );
    expect(found).toHaveLength(1);
  });

  it('allows at most one initial status — a partial unique index on is_initial', async () => {
    const definitions = await indexDefinitions('crm_opportunity_statuses');
    expect(
      definitions.some((d) => /CREATE UNIQUE INDEX .*\(is_initial\) WHERE \(?is_initial/.test(d)),
      definitions.join('\n'),
    ).toBe(true);

    // The constraint, exercised: a second initial status is refused.
    await expect(
      rows(
        `insert into "crm_opportunity_statuses"
           ("id", "code", "name", "default_name", "kind", "is_initial", "created_at", "updated_at")
         values (gen_random_uuid(), 'second_initial', '{}', 'Second', 'open', true, now(), now())`,
      ),
    ).rejects.toThrow(/unique|duplicate/i);
  });

  it('allows one mapping per key in each direction — two partial unique indexes', async () => {
    const definitions = await indexDefinitions('crm_order_status_mappings');
    expect(
      definitions.some(
        (d) =>
          /CREATE UNIQUE INDEX .*\(opportunity_status_code\) WHERE/.test(d) &&
          d.includes("'opportunity_to_order'"),
      ),
      definitions.join('\n'),
    ).toBe(true);
    expect(
      definitions.some(
        (d) =>
          /CREATE UNIQUE INDEX .*\(order_status_code\) WHERE/.test(d) &&
          d.includes("'order_to_opportunity'"),
      ),
      definitions.join('\n'),
    ).toBe(true);
  });

  it('links a document to at most one opportunity — unique (document_kind, document_id)', async () => {
    const definitions = await indexDefinitions('crm_opportunity_links');
    expect(
      definitions.some((d) => /CREATE UNIQUE INDEX .*\(document_kind, document_id\)$/.test(d)),
      definitions.join('\n'),
    ).toBe(true);
  });

  it('restricts deleting an organization or a sales channel an opportunity names', async () => {
    const found = await rows<{ referenced: string; column_name: string; on_delete: string }>(
      `select confrelid::regclass::text as referenced,
              a.attname as column_name,
              c.confdeltype as on_delete
         from pg_constraint c
         join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.contype = 'f' and c.conrelid = 'crm_opportunities'::regclass
        order by a.attname`,
    );
    // `r` is RESTRICT in `pg_constraint.confdeltype`.
    expect(found).toEqual([
      { referenced: 'organizations', column_name: 'organization_id', on_delete: 'r' },
      { referenced: 'organizations', column_name: 'payer_organization_id', on_delete: 'r' },
      { referenced: 'sales_channels', column_name: 'sales_channel_id', on_delete: 'r' },
    ]);
  });

  it('cascades from an opportunity to every child table', async () => {
    const found = await rows<{ child: string; on_delete: string }>(
      `select c.conrelid::regclass::text as child, c.confdeltype as on_delete
         from pg_constraint c
        where c.contype = 'f' and c.confrelid = 'crm_opportunities'::regclass
        order by 1`,
    );
    // `c` is CASCADE.
    expect(found).toEqual(
      [
        'crm_opportunity_attachments',
        'crm_opportunity_comments',
        'crm_opportunity_events',
        'crm_opportunity_links',
        'crm_opportunity_message_reads',
        'crm_opportunity_references',
        // `specs/224-crm-stalled-opportunities/` — the stall facts go with their Opportunity.
        'crm_opportunity_stalls',
        'crm_opportunity_status_history',
        'crm_opportunity_tags',
        'crm_opportunity_value_changes',
        // `specs/209-quote-led-crm/` — the pairing outlives its Opportunity (`set null`); the outcomes do not.
        'crm_quote_opportunities',
        'crm_quote_trigger_outcomes',
        'crm_status_propagations',
      ].map((child) => ({ child, on_delete: child === 'crm_quote_opportunities' ? 'n' : 'c' })),
    );
  });

  describe('crm_opportunity_value_changes (issue #470)', () => {
    it('holds the values an audit entry names — both sides nullable jsonb, keyed by its Opportunity', async () => {
      const columns = await rows<{ column_name: string; data_type: string; is_nullable: string }>(
        `select column_name, data_type, is_nullable from information_schema.columns
          where table_schema = current_schema() and table_name = 'crm_opportunity_value_changes'
          order by ordinal_position`,
      );
      expect(columns).toEqual([
        { column_name: 'id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'opportunity_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'before', data_type: 'jsonb', is_nullable: 'YES' },
        { column_name: 'after', data_type: 'jsonb', is_nullable: 'YES' },
        { column_name: 'at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      ]);
      const definitions = await indexDefinitions('crm_opportunity_value_changes');
      expect(definitions.some((definition) => /\(opportunity_id\)$/.test(definition))).toBe(true);
      // No tenant column of its own and no other module's table: the one foreign key is to the Opportunity.
      const keys = await rows<{ referenced: string }>(
        `select c.confrelid::regclass::text as referenced from pg_constraint c
          where c.contype = 'f' and c.conrelid = 'crm_opportunity_value_changes'::regclass`,
      );
      expect(keys).toEqual([{ referenced: 'crm_opportunities' }]);
    });
  });

  describe('the unread-message tables', () => {
    it('keys a read marker by Opportunity and administrator — one row per pair, no other index', async () => {
      const definitions = await indexDefinitions('crm_opportunity_message_reads');
      expect(definitions).toHaveLength(1);
      expect(definitions[0]).toMatch(/UNIQUE INDEX crm_opportunity_message_reads_pkey .*\(opportunity_id, admin_user_id\)/);
      const columns = await rows<{ column_name: string; data_type: string; is_nullable: string }>(
        `select column_name, data_type, is_nullable from information_schema.columns
          where table_schema = current_schema() and table_name = 'crm_opportunity_message_reads'
          order by ordinal_position`,
      );
      expect(columns).toEqual([
        { column_name: 'opportunity_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'admin_user_id', data_type: 'uuid', is_nullable: 'NO' },
        { column_name: 'last_read_at', data_type: 'timestamp with time zone', is_nullable: 'NO' },
      ]);
      // A value, as every admin-user reference of the module is: the one foreign key is to the Opportunity.
      const keys = await rows<{ referenced: string }>(
        `select c.confrelid::regclass::text as referenced from pg_constraint c
          where c.contype = 'f' and c.conrelid = 'crm_opportunity_message_reads'::regclass`,
      );
      expect(keys).toEqual([{ referenced: 'crm_opportunities' }]);
    });

    it('records when unread messages started being counted — one row, written by the migration, and no second', async () => {
      const found = await rows<{ id: number; in_the_past: boolean }>(
        `select "id", "unread_since" <= now() as in_the_past from "crm_message_read_baselines"`,
      );
      expect(found).toEqual([{ id: 1, in_the_past: true }]);
      await expect(
        rows(`insert into "crm_message_read_baselines" ("id", "unread_since") values (2, now())`),
      ).rejects.toThrow(/crm_message_read_baselines_single_row_check/);
    });
  });

  describe('crm_opportunity_events (User Stories 21 and 22)', () => {
    const insertEvent = (overrides: Record<string, string> = {}) => {
      const values: Record<string, string> = {
        starts_at: `'2026-06-10T08:00:00Z'`,
        ends_at: `'2026-06-10T09:00:00Z'`,
        reminder_outcome: 'null',
        ...overrides,
      };
      return rows(
        `insert into "crm_opportunity_events"
           ("id", "opportunity_id", "name", "starts_at", "ends_at", "time_zone", "reminder_outcome", "created_at", "updated_at")
         values (gen_random_uuid(), ?, 'Call', ${values['starts_at']}, ${values['ends_at']}, 'Europe/Warsaw',
                 ${values['reminder_outcome']}, now(), now())`,
        [opportunityId],
      );
    };
    let opportunityId: string;

    beforeAll(async () => {
      opportunityId = (await createCrmOpportunity(h, { assignedAdminUserId: null })).id;
    });

    it('has the columns of the data model, with their nullability and defaults', async () => {
      const found = await rows<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>(
        `select column_name, data_type, is_nullable, column_default from information_schema.columns
          where table_schema = current_schema() and table_name = 'crm_opportunity_events'
          order by ordinal_position`,
      );
      expect(found).toEqual([
        { column_name: 'id', data_type: 'uuid', is_nullable: 'NO', column_default: null },
        { column_name: 'opportunity_id', data_type: 'uuid', is_nullable: 'NO', column_default: null },
        { column_name: 'name', data_type: 'character varying', is_nullable: 'NO', column_default: null },
        { column_name: 'description', data_type: 'text', is_nullable: 'YES', column_default: null },
        { column_name: 'all_day', data_type: 'boolean', is_nullable: 'NO', column_default: 'false' },
        { column_name: 'starts_at', data_type: 'timestamp with time zone', is_nullable: 'NO', column_default: null },
        { column_name: 'ends_at', data_type: 'timestamp with time zone', is_nullable: 'NO', column_default: null },
        { column_name: 'time_zone', data_type: 'character varying', is_nullable: 'NO', column_default: null },
        { column_name: 'remind_at', data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null },
        { column_name: 'reminder_handled_at', data_type: 'timestamp with time zone', is_nullable: 'YES', column_default: null },
        { column_name: 'reminder_outcome', data_type: 'character varying', is_nullable: 'YES', column_default: null },
        { column_name: 'created_by_admin_user_id', data_type: 'uuid', is_nullable: 'YES', column_default: null },
        { column_name: 'created_at', data_type: 'timestamp with time zone', is_nullable: 'NO', column_default: null },
        { column_name: 'updated_at', data_type: 'timestamp with time zone', is_nullable: 'NO', column_default: null },
      ]);
    });

    it('refuses an end that is not after the start — a check constraint', async () => {
      await expect(insertEvent({ ends_at: `'2026-06-10T08:00:00Z'` })).rejects.toThrow(/check constraint/i);
      await expect(insertEvent()).resolves.toBeDefined();
    });

    it('holds the reminder outcome to its set — a check constraint', async () => {
      for (const outcome of [
        'sending',
        'bell',
        'bell_email',
        'email',
        'no_recipient',
        'undeliverable',
        'missed',
        'interrupted',
      ]) {
        await expect(insertEvent({ reminder_outcome: `'${outcome}'` }), outcome).resolves.toBeDefined();
      }
      await expect(insertEvent({ reminder_outcome: `'sent'` })).rejects.toThrow(/check constraint/i);
    });

    it('carries the three indexes: the tab’s, the range read’s, and the partial one the sweep reads', async () => {
      const definitions = await indexDefinitions('crm_opportunity_events');
      expect(
        definitions.some((d) => /CREATE INDEX .*\(opportunity_id, starts_at\)$/.test(d)),
        definitions.join('\n'),
      ).toBe(true);
      expect(
        definitions.some((d) => /CREATE INDEX .*\(starts_at\)$/.test(d)),
        definitions.join('\n'),
      ).toBe(true);
      expect(
        definitions.some(
          (d) =>
            /CREATE INDEX .*\(remind_at\) WHERE/.test(d) &&
            /remind_at IS NOT NULL/.test(d) &&
            /reminder_handled_at IS NULL/.test(d),
        ),
        definitions.join('\n'),
      ).toBe(true);
    });

    it('goes with its opportunity', async () => {
      const doomed = await createCrmOpportunity(h, { assignedAdminUserId: null });
      await rows(
        `insert into "crm_opportunity_events"
           ("id", "opportunity_id", "name", "starts_at", "ends_at", "time_zone", "created_at", "updated_at")
         values (gen_random_uuid(), ?, 'Call', now(), now() + interval '1 hour', 'UTC', now(), now())`,
        [doomed.id],
      );
      await rows(`delete from "crm_opportunities" where "id" = ?`, [doomed.id]);
      const [left] = await rows<{ count: string }>(
        `select count(*) as count from "crm_opportunity_events" where "opportunity_id" = ?`,
        [doomed.id],
      );
      expect(Number(left?.count)).toBe(0);
    });
  });

  it('every entity class reads its own table — no column the migration did not create', async () => {
    // A `select` of every mapped column, per class. An entity property with no
    // column behind it loads fine and fails on the first query, in whichever
    // story happens to run that query first; this is where it fails instead.
    // `filters: false`: the subject is the mapping, not the tenant scope.
    const classes = [
      CrmOpportunity,
      CrmOpportunityAttachment,
      CrmOpportunityComment,
      CrmMessageReadBaseline,
      CrmOpportunityEvent,
      CrmOpportunityMessageRead,
      CrmOpportunityLink,
      CrmOpportunityReference,
      CrmOpportunityStall,
      CrmOpportunityStatus,
      CrmOpportunityStatusHistory,
      CrmOpportunityStatusTransition,
      CrmOpportunityTag,
      CrmOpportunityValueChange,
      CrmOrderStatusMapping,
      CrmStatusPropagation,
      CrmTag,
      CrmValueCountingStatus,
      CrmOpportunityListSavedView,
      CrmQuoteOpportunity,
      CrmQuoteTriggerMapping,
      CrmQuoteTriggerOutcome,
      CrmSeedMark,
    ];
    expect(classes).toHaveLength(TABLES.length);
    const em = h.em();
    for (const entityClass of classes) {
      await expect(
        em.find(entityClass, {}, { limit: 1, filters: false }),
        entityClass.name,
      ).resolves.toBeDefined();
    }
    const statuses = await em.find(CrmOpportunityStatus, {}, { filters: false });
    expect(statuses.find((status) => status.code === 'new')).toMatchObject({
      kind: 'open',
      isInitial: true,
      name: { en: 'New', pl: 'Nowa' },
    });
  });

  it('seeds the six default statuses, exactly one of them initial and open', async () => {
    const found = await rows<{ code: string; kind: string; is_initial: boolean; weight: number }>(
      `select "code", "kind", "is_initial", "weight" from "crm_opportunity_statuses"
        where "code" in ('new', 'qualified', 'proposal', 'negotiation', 'won', 'lost')
        order by "weight"`,
    );
    expect(found).toEqual([
      { code: 'new', kind: 'open', is_initial: true, weight: 10 },
      { code: 'qualified', kind: 'open', is_initial: false, weight: 20 },
      { code: 'proposal', kind: 'open', is_initial: false, weight: 30 },
      { code: 'negotiation', kind: 'open', is_initial: false, weight: 40 },
      { code: 'won', kind: 'won', is_initial: false, weight: 90 },
      { code: 'lost', kind: 'lost', is_initial: false, weight: 100 },
    ]);
    const initials = await rows<{ code: string }>(
      `select "code" from "crm_opportunity_statuses" where "is_initial"`,
    );
    expect(initials).toEqual([{ code: 'new' }]);
  });

  it('seeds the default transitions, reopening included', async () => {
    const found = await rows<{ edge: string }>(
      `select "from_status_code" || '>' || "to_status_code" as edge
         from "crm_opportunity_status_transitions"`,
    );
    const edges = new Set(found.map((row) => row.edge));
    for (const edge of [
      'new>qualified',
      'qualified>proposal',
      'proposal>negotiation',
      'negotiation>won',
      'proposal>won',
      'new>lost',
      'qualified>lost',
      'proposal>lost',
      'negotiation>lost',
      'lost>new',
    ]) {
      expect(edges.has(edge), `missing seeded transition ${edge}`).toBe(true);
    }
  });

  it('seeds no mapping and no counting status — those name the operator’s Order statuses', async () => {
    const [mappings] = await rows<{ count: string }>(
      `select count(*) as count from "crm_order_status_mappings"`,
    );
    const [counting] = await rows<{ count: string }>(
      `select count(*) as count from "crm_value_counting_statuses"`,
    );
    expect(Number(mappings?.count)).toBe(0);
    expect(Number(counting?.count)).toBe(0);
  });
});

/**
 * `20261007T180600_crm_opportunity_reference_admin_user` — the third target
 * type of a reference (User Story 18, research N-M2), both ways.
 *
 * `up` is what every other test of mentions stands on; `down` nothing else
 * runs. It is run here from the migration class's own statements, **inside a
 * transaction that is rolled back**, so the database every other file of the
 * run shares never holds the narrower constraint.
 *
 * The newer `20261027T020030_crm_opportunity_reference_documents` widens the
 * same constraint and is applied on top of this one, so its `down` runs first
 * here, in the same transaction, as a rollback of the whole tree would: a
 * `quote_request` or `task` reference another file left in this worker's
 * database would otherwise make this `down` fail on rows it does not own.
 */
describe('crm migration — a person as a reference target, up and down', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('down removes the mentions and refuses a new one; the other references stay; up takes one again', async () => {
    const person = randomUUID();
    const created = await createCrmOpportunity(h, {
      assignedAdminUserId: null,
      description: `${formatOpportunityReferenceToken('admin_user', person)} about ${formatOpportunityReferenceToken('product', SEED_PRODUCT_101_ID)}`,
    });

    const em = h.em().fork();
    await em.begin();
    const run = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
      em.getConnection().execute(sql, params, 'all', em.getTransactionContext()) as Promise<T[]>;
    const migrate = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new Migration20261007T180600CrmOpportunityReferenceAdminUser(em.getDriver(), em.config);
      await migration[direction]();
      for (const query of migration.getQueries()) await run(query as string);
    };
    /** The newer migration on the same constraint — undone before this one, redone after it. */
    const migrateNewer = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new Migration20261027T020030CrmOpportunityReferenceDocuments(em.getDriver(), em.config);
      await migration[direction]();
      for (const query of migration.getQueries()) await run(query as string);
    };
    const targets = async (): Promise<string[]> =>
      (
        await run<{ target_type: string }>(
          `select "target_type" from "crm_opportunity_references" where "opportunity_id" = ? order by "target_type"`,
          [created.id],
        )
      ).map((row) => row.target_type);
    const constraint = async (): Promise<string> =>
      (
        await run<{ definition: string }>(
          `select pg_get_constraintdef(oid) as definition from pg_constraint
            where conname = 'crm_opportunity_references_target_type_check'`,
        )
      )[0]?.definition ?? '';
    /** Whether a mention row is accepted — tried under a savepoint, so a refusal does not end the transaction. */
    const acceptsAMention = async (): Promise<boolean> => {
      await run('savepoint "mention_probe"');
      try {
        await run(
          `insert into "crm_opportunity_references" ("id", "opportunity_id", "source_kind", "target_type", "target_id")
           values (?, ?, 'description', 'admin_user', ?)`,
          [randomUUID(), created.id, randomUUID()],
        );
        return true;
      } catch {
        return false;
      } finally {
        await run('rollback to savepoint "mention_probe"');
      }
    };

    try {
      // As migrated: three types, and the save stored one row of each mentioned.
      expect(await targets()).toEqual(['admin_user', 'product']);
      expect(await constraint()).toContain(`'admin_user'`);
      expect(await acceptsAMention()).toBe(true);

      await migrateNewer('down');
      await migrate('down');
      expect(await targets()).toEqual(['product']);
      expect(await constraint()).not.toContain('admin_user');
      expect(await constraint()).toContain(`'product'`);
      expect(await constraint()).toContain(`'order'`);
      expect(await acceptsAMention()).toBe(false);

      await migrate('up');
      expect(await constraint()).toContain(`'admin_user'`);
      expect(await acceptsAMention()).toBe(true);
      await migrateNewer('up');
      expect(await constraint()).toContain(`'quote_request'`);
      expect(await acceptsAMention()).toBe(true);
      // The text kept its token all along: the row is derived and comes back with the next save.
      expect(
        (await run<{ description: string }>(`select "description" from "crm_opportunities" where "id" = ?`, [created.id]))[0]
          ?.description,
      ).toContain(formatOpportunityReferenceToken('admin_user', person));
    } finally {
      await em.rollback();
    }

    // Nothing of it outlived the transaction.
    const after = (await h.orm.em
      .getConnection()
      .execute(`select "target_type" from "crm_opportunity_references" where "opportunity_id" = ? order by "target_type"`, [
        created.id,
      ])) as Array<{ target_type: string }>;
    expect(after.map((row) => row.target_type)).toEqual(['admin_user', 'product']);
  });
});

/**
 * `20261027T020030_crm_opportunity_reference_documents` — a Quote Request and
 * a Task as reference targets (`specs/163-projects-and-tasks/` FR-044,
 * research R-14), both ways, in a transaction that is rolled back as the case
 * above is.
 */
describe('crm migration — a Quote Request and a Task as reference targets, up and down', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('down removes the two new types and refuses them; the earlier three stay; up takes them again', async () => {
    const quoteRequest = randomUUID();
    const task = randomUUID();
    const person = randomUUID();
    // Saved with no text: its rows are written inside the transaction below.
    const { id: opportunityId } = await createCrmOpportunity(h, { assignedAdminUserId: null });

    const em = h.em().fork();
    await em.begin();
    const run = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
      em.getConnection().execute(sql, params, 'all', em.getTransactionContext()) as Promise<T[]>;
    const migrate = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new Migration20261027T020030CrmOpportunityReferenceDocuments(em.getDriver(), em.config);
      await migration[direction]();
      for (const query of migration.getQueries()) await run(query as string);
    };
    const targets = async (): Promise<string[]> =>
      (
        await run<{ target_type: string }>(
          `select "target_type" from "crm_opportunity_references" where "opportunity_id" = ? order by "target_type"`,
          [opportunityId],
        )
      ).map((row) => row.target_type);
    const constraint = async (): Promise<string> =>
      (
        await run<{ definition: string }>(
          `select pg_get_constraintdef(oid) as definition from pg_constraint
            where conname = 'crm_opportunity_references_target_type_check'`,
        )
      )[0]?.definition ?? '';
    /** Whether a row of `type` is accepted — under a savepoint, so a refusal does not end the transaction. */
    const accepts = async (type: string): Promise<boolean> => {
      await run('savepoint "type_probe"');
      try {
        await run(
          `insert into "crm_opportunity_references" ("id", "opportunity_id", "source_kind", "target_type", "target_id")
           values (?, ?, 'description', ?, ?)`,
          [randomUUID(), opportunityId, type, randomUUID()],
        );
        return true;
      } catch {
        return false;
      } finally {
        await run('rollback to savepoint "type_probe"');
      }
    };

    try {
      // Written inside the transaction, so nothing of it is left for a later file.
      for (const [type, id] of [
        ['quote_request', quoteRequest],
        ['task', task],
        ['admin_user', person],
        ['product', SEED_PRODUCT_101_ID],
      ] as const) {
        await run(
          `insert into "crm_opportunity_references" ("id", "opportunity_id", "source_kind", "target_type", "target_id")
           values (?, ?, 'description', ?, ?)`,
          [randomUUID(), opportunityId, type, id],
        );
      }
      const before = await targets();
      expect(before).toEqual(expect.arrayContaining(['admin_user', 'product', 'quote_request', 'task']));
      for (const type of ['product', 'order', 'admin_user', 'quote_request', 'task']) {
        expect(await constraint()).toContain(`'${type}'`);
        expect(await accepts(type)).toBe(true);
      }

      await migrate('down');
      expect(await targets()).not.toContain('quote_request');
      expect(await targets()).not.toContain('task');
      expect(await targets()).toEqual(
        before.filter((type) => type !== 'quote_request' && type !== 'task'),
      );
      expect(await constraint()).not.toContain('quote_request');
      expect(await constraint()).not.toMatch(/'task'/);
      for (const type of ['product', 'order', 'admin_user']) expect(await accepts(type)).toBe(true);
      expect(await accepts('quote_request')).toBe(false);
      expect(await accepts('task')).toBe(false);

      await migrate('up');
      expect(await accepts('quote_request')).toBe(true);
      expect(await accepts('task')).toBe(true);
    } finally {
      await em.rollback();
    }
  });
});

/**
 * `20261208T130308_crm_quote_led_mode` and `…_validate` (`specs/209-quote-led-crm/`
 * data-model.md §4, T015), in a transaction that is rolled back as the cases above are. The
 * migrator runs every pending migration in one transaction, so the two run in one here too.
 */
describe('crm migration — quote-led mode, up and down', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const CHECKS = [
    'crm_opportunities_closed_kind_check',
    'crm_opportunity_statuses_kind_check',
    'crm_opportunity_status_history_cause_check',
    'crm_opportunity_status_history_trigger_check',
  ] as const;

  async function inTransaction(body: (tx: {
    run: <T>(sql: string, params?: unknown[]) => Promise<T[]>;
    migrate: (direction: 'up' | 'down') => Promise<void>;
    refused: (sql: string, params?: unknown[]) => Promise<string | null>;
    validated: () => Promise<Record<string, boolean>>;
  }) => Promise<void>): Promise<void> {
    const em = h.em().fork();
    await em.begin();
    const run = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
      em.getConnection().execute(sql, params, 'all', em.getTransactionContext()) as Promise<T[]>;
    const migrate = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new Migration20261208T130308CrmQuoteLedMode(em.getDriver(), em.config);
      migration.setTransactionContext(em.getTransactionContext());
      await migration[direction]();
      for (const query of migration.getQueries()) await run(query as string);
    };
    /** The refusal's message, or null when the row was accepted — under a savepoint either way. */
    const refused = async (sql: string, params: unknown[] = []): Promise<string | null> => {
      await run('savepoint "quote_led_probe"');
      try {
        await run(sql, params);
        return null;
      } catch (error) {
        return (error as Error).message;
      } finally {
        await run('rollback to savepoint "quote_led_probe"');
      }
    };
    const validated = async (): Promise<Record<string, boolean>> =>
      Object.fromEntries(
        (
          await run<{ conname: string; convalidated: boolean }>(
            `select conname, convalidated from pg_constraint where conname in (${CHECKS.map(() => '?').join(', ')})`,
            [...CHECKS],
          )
        ).map((row) => [row.conname, row.convalidated]),
      );
    try {
      await body({ run, migrate, refused, validated });
    } finally {
      await em.rollback();
    }
  }

  it('as migrated: the four widened checks are validated', async () => {
    await inTransaction(async ({ validated }) => {
      expect(await validated()).toEqual(Object.fromEntries(CHECKS.map((name) => [name, true])));
    });
  });

  it('as migrated: each row source the sweep asks every tick is an index condition on its partial index', async () => {
    await inTransaction(async ({ run }) => {
      const [purge] = await run<{ indexdef: string }>(
        `select indexdef from pg_indexes where indexname = 'crm_quote_opportunities_last_error_updated_at_index'`,
      );
      expect(purge?.indexdef).toMatch(/\(updated_at\) WHERE .*'skipped'.*'abandoned'.*last_error IS NOT NULL/);
      // The empty table would be read whole otherwise; what is asserted is that the predicate
      // implies the index's and lands as its condition, not a filter over every row.
      await run('set local enable_seqscan = off');
      for (const [where, index] of [
        [LAST_ERROR_EXPIRED_WHERE, 'crm_quote_opportunities_last_error_updated_at_index'],
        [RECONCILE_NEVER_WHERE, 'crm_quote_opportunities_reconciled_at_index'],
        [RECONCILE_STALE_WHERE, 'crm_quote_opportunities_reconciled_at_index'],
      ] as const) {
        const plan = (await run<{ 'QUERY PLAN': string }>(`explain select 1 from "crm_quote_opportunities" where ${where}`))
          .map((row) => row['QUERY PLAN'])
          .join('\n');
        expect(plan, where).toContain(index);
        expect(plan, where).toMatch(/Index Cond: .*(updated_at|reconciled_at)/);
      }
    });
  });

  it('keeps the rows down and up; the one migration leaves the four checks validated, none `not valid`', async () => {
    const created = await createCrmOpportunity(h, { assignedAdminUserId: null });
    await inTransaction(async ({ run, migrate, validated }) => {
      const count = async (): Promise<number> =>
        Number((await run<{ n: number }>(`select count(*)::int as n from "crm_opportunities"`))[0]?.n);
      const before = await count();
      await migrate('down');
      expect(await count()).toBe(before);
      const left = await run<{ table_name: string }>(
        `select table_name from information_schema.tables where table_schema = current_schema()
          and table_name in ('crm_quote_opportunities', 'crm_quote_trigger_mappings', 'crm_quote_trigger_outcomes', 'crm_seed_marks')`,
      );
      expect(left).toEqual([]);

      await migrate('up');
      expect(await validated()).toEqual(Object.fromEntries(CHECKS.map((name) => [name, true])));

      expect(await count()).toBe(before);
      expect(
        await run(`select "payer_organization_id" from "crm_opportunities" where "id" = ?`, [created.id]),
      ).toEqual([{ payer_organization_id: null }]);
    });
  });

  it('down refuses, naming the counts and changing nothing, while a closed stage or a pairing exists', async () => {
    const created = await createCrmOpportunity(h, { assignedAdminUserId: null });
    await inTransaction(async ({ run, migrate }) => {
      const organizationId = (
        await run<{ organization_id: string }>(`select "organization_id" from "crm_opportunities" where "id" = ?`, [created.id])
      )[0]!.organization_id;
      await run(
        `insert into "crm_opportunity_statuses" ("id", "code", "name", "default_name", "kind", "is_initial", "created_at", "updated_at")
         values (gen_random_uuid(), 'quote_led_closed', '{}', 'Closed', 'closed', false, now(), now())`,
      );
      await run(
        `insert into "crm_quote_opportunities" ("id", "quote_request_id", "quote_business_id", "organization_id", "state", "skip_reason", "created_at", "updated_at")
         values (gen_random_uuid(), gen_random_uuid(), 'Q-1', ?, 'skipped', 'mode_off', now(), now())`,
        [organizationId],
      );
      await expect(migrate('down')).rejects.toThrow(/closedStages: 1.*pairings: 1/);
      // Nothing was changed: the table and the column are still there.
      expect(await run(`select count(*)::int as n from "crm_quote_opportunities"`)).toEqual([{ n: 1 }]);
      expect(
        await run(`select "payer_organization_id" from "crm_opportunities" where "id" = ?`, [created.id]),
      ).toEqual([{ payer_organization_id: null }]);
    });
  });

  it('every new check refuses a bad row', async () => {
    const created = await createCrmOpportunity(h, { assignedAdminUserId: null });
    await inTransaction(async ({ run, refused }) => {
      const organizationId = (
        await run<{ organization_id: string }>(`select "organization_id" from "crm_opportunities" where "id" = ?`, [created.id])
      )[0]!.organization_id;
      const pairing = (state: string, skipReason: string | null, nextAttempt: string | null, opportunityId: string | null = null) =>
        refused(
          `insert into "crm_quote_opportunities" ("id", "quote_request_id", "quote_business_id", "organization_id", "opportunity_id",
             "state", "skip_reason", "next_attempt_at", "created_at", "updated_at")
           values (gen_random_uuid(), gen_random_uuid(), 'Q-2', ?, ?, ?, ?, ?::timestamptz, now(), now())`,
          [organizationId, opportunityId, state, skipReason, nextAttempt],
        );
      expect(await pairing('bogus', null, null)).toMatch(/crm_quote_opportunities_state_check/);
      expect(await pairing('pending', null, null)).toMatch(/crm_quote_opportunities_next_attempt_check/);
      expect(await pairing('failed', null, null)).toMatch(/crm_quote_opportunities_next_attempt_check/);
      expect(await pairing('skipped', null, null)).toMatch(/crm_quote_opportunities_skip_reason_state_check/);
      expect(await pairing('pending', 'mode_off', new Date().toISOString())).toMatch(
        /crm_quote_opportunities_skip_reason_state_check/,
      );
      expect(await pairing('skipped', 'bogus', null)).toMatch(/crm_quote_opportunities_skip_reason_check/);
      expect(await pairing('created', null, null)).toMatch(/crm_quote_opportunities_created_check/);
      expect(await pairing('created', null, null, created.id)).toBeNull();
      expect(await pairing('pending', null, new Date().toISOString())).toBeNull();

      const outcome = (value: string, detail: string | null) =>
        refused(
          `insert into "crm_quote_trigger_outcomes" ("id", "opportunity_id", "quote_request_id", "trigger_code", "outcome", "detail", "occurred_at")
           values (gen_random_uuid(), ?, gen_random_uuid(), 'shared', ?, ?, now())`,
          [created.id, value, detail],
        );
      expect(await outcome('bogus', null)).toMatch(/crm_quote_trigger_outcomes_outcome_check/);
      expect(await outcome('skipped', null)).toMatch(/crm_quote_trigger_outcomes_detail_check/);
      expect(await outcome('applied', 'mode_off')).toMatch(/crm_quote_trigger_outcomes_detail_check/);
      expect(await outcome('applied', null)).toBeNull();

      expect(
        await refused(
          `insert into "crm_quote_trigger_mappings" ("id", "trigger_code", "opportunity_status_code", "created_at", "updated_at")
           values (gen_random_uuid(), 'Bad-Code', 'new', now(), now())`,
        ),
      ).toMatch(/crm_quote_trigger_mappings_trigger_code_check/);
      expect(
        await refused(
          `insert into "crm_quote_trigger_mappings" ("id", "trigger_code", "opportunity_status_code", "created_at", "updated_at")
           values (gen_random_uuid(), 'shared', 'no_such_stage', now(), now())`,
        ),
      ).toMatch(/crm_quote_trigger_mappings_status_fk/);

      // The history row names its trigger exactly when a trigger caused it.
      expect(
        await refused(`update "crm_opportunity_status_history" set "cause" = 'quote_trigger' where "opportunity_id" = ?`, [created.id]),
      ).toMatch(/crm_opportunity_status_history_trigger_check/);
      expect(
        await refused(`update "crm_opportunity_status_history" set "cause_trigger" = 'shared' where "opportunity_id" = ?`, [created.id]),
      ).toMatch(/crm_opportunity_status_history_trigger_check/);
      expect(
        await refused(
          `update "crm_opportunity_status_history" set "cause" = 'quote_trigger', "cause_trigger" = 'shared' where "opportunity_id" = ?`,
          [created.id],
        ),
      ).toBeNull();
      // The widened sets take the new values and still refuse an unknown one.
      expect(await refused(`update "crm_opportunities" set "closed_kind" = 'closed', "closed_at" = now() where "id" = ?`, [created.id])).toBeNull();
      expect(await refused(`update "crm_opportunities" set "closed_kind" = 'bogus' where "id" = ?`, [created.id])).toMatch(
        /crm_opportunities_closed_kind_check/,
      );
      expect(await refused(`update "crm_opportunity_statuses" set "kind" = 'bogus' where "code" = 'won'`)).toMatch(
        /crm_opportunity_statuses_kind_check/,
      );
      expect(
        await refused(`update "crm_opportunity_status_history" set "cause" = 'bogus' where "opportunity_id" = ?`, [created.id]),
      ).toMatch(/crm_opportunity_status_history_cause_check/);
    });
  });

  it('adds the checks under a short lock timeout, so a busy table fails fast instead of queueing', async () => {
    const migration = new Migration20261208T130308CrmQuoteLedMode(h.em().getDriver(), h.em().config);
    await migration.up();
    const queries = migration.getQueries().map(String);
    const first = queries.findIndex((query) => /add constraint "crm_opportunities_closed_kind_check"/.test(query));
    expect(queries[0]).toMatch(/set local lock_timeout = '3s'/);
    expect(first).toBeGreaterThan(0);
    expect(queries.join('\n')).not.toMatch(/not valid/);
  });
});

describe('crm migration — stalled opportunities (feature 224), up and down', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function inTransaction(body: (tx: {
    run: <T>(sql: string, params?: unknown[]) => Promise<T[]>;
    migrate: (direction: 'up' | 'down') => Promise<void>;
    refused: (sql: string, params?: unknown[]) => Promise<string | null>;
  }) => Promise<void>): Promise<void> {
    const em = h.em().fork();
    await em.begin();
    const run = <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
      em.getConnection().execute(sql, params, 'all', em.getTransactionContext()) as Promise<T[]>;
    const migrate = async (direction: 'up' | 'down'): Promise<void> => {
      const migration = new Migration20261227T170946CrmOpportunityStalls(em.getDriver(), em.config);
      migration.setTransactionContext(em.getTransactionContext());
      await migration[direction]();
      for (const query of migration.getQueries()) await run(query as string);
    };
    const refused = async (sql: string, params: unknown[] = []): Promise<string | null> => {
      await run('savepoint "stall_probe"');
      try {
        await run(sql, params);
        return null;
      } catch (error) {
        return (error as Error).message;
      } finally {
        await run('rollback to savepoint "stall_probe"');
      }
    };
    try {
      await body({ run, migrate, refused });
    } finally {
      await em.rollback();
    }
  }

  const statusInsert = (code: string, kind: string, columns: string, values: string): string =>
    `insert into "crm_opportunity_statuses" ("id", "code", "name", "default_name", "kind", "is_initial", "weight", "color", "created_at", "updated_at"${columns})
     values (gen_random_uuid(), '${code}', '{}'::jsonb, '${code}', '${kind}', false, 500, '#000000', now(), now()${values})`;

  it('adds the threshold, its moment and the probability to a status, each held by its checks', async () => {
    await inTransaction(async ({ run, refused }) => {
      const columns = await run<{ column_name: string; data_type: string; is_nullable: string }>(
        `select column_name, data_type, is_nullable from information_schema.columns
          where table_schema = current_schema() and table_name = 'crm_opportunity_statuses'
            and column_name in ('stall_threshold_days', 'stall_threshold_set_at', 'win_probability')
          order by column_name`,
      );
      expect(columns).toEqual([
        { column_name: 'stall_threshold_days', data_type: 'integer', is_nullable: 'YES' },
        { column_name: 'stall_threshold_set_at', data_type: 'timestamp with time zone', is_nullable: 'YES' },
        { column_name: 'win_probability', data_type: 'smallint', is_nullable: 'YES' },
      ]);
      const withThreshold = ', "stall_threshold_days", "stall_threshold_set_at"';
      expect(await refused(statusInsert('t_open', 'open', withThreshold, ', 7, now()'))).toBeNull();
      expect(await refused(statusInsert('t_won', 'won', withThreshold, ', 7, now()'))).toMatch(/stall_threshold_open_check/);
      expect(await refused(statusInsert('t_zero', 'open', withThreshold, ', 0, now()'))).toMatch(/stall_threshold_days_check/);
      expect(await refused(statusInsert('t_big', 'open', withThreshold, ', 366, now()'))).toMatch(/stall_threshold_days_check/);
      expect(await refused(statusInsert('t_unset', 'open', ', "stall_threshold_days"', ', 7'))).toMatch(/stall_threshold_set_at_check/);
      expect(await refused(statusInsert('t_moment', 'open', ', "stall_threshold_set_at"', ', now()'))).toMatch(/stall_threshold_set_at_check/);
      expect(await refused(statusInsert('p_open', 'open', ', "win_probability"', ', 100'))).toBeNull();
      expect(await refused(statusInsert('p_big', 'open', ', "win_probability"', ', 101'))).toMatch(/win_probability_check/);
      expect(await refused(statusInsert('p_lost', 'lost', ', "win_probability"', ', 0'))).toMatch(/win_probability_open_check/);
    });
  });

  it('creates the stall facts: one per stay, going with the Opportunity and with the stay', async () => {
    const opportunity = await createCrmOpportunity(h);
    await inTransaction(async ({ run, refused }) => {
      const [history] = await run<{ id: string }>(
        `select "id" from "crm_opportunity_status_history" where "opportunity_id" = ?`,
        [opportunity.id],
      );
      expect(history).toBeDefined();
      const insertFact = (historyId: string, extra: { origin?: string; state?: string } = {}) =>
        `insert into "crm_opportunity_stalls"
           ("id", "opportunity_id", "status_history_id", "status_code", "entered_at", "threshold_days", "crossed_at",
            "recorded_at", "origin", "assigned_admin_user_id", "currency", "value", "win_probability", "alert_state")
         values (gen_random_uuid(), '${opportunity.id}', '${historyId}', 'new', now() - interval '8 days', 7,
                 now() - interval '1 day', now(), '${extra.origin ?? 'crossed'}', null, 'PLN', null, null, '${extra.state ?? 'pending'}')`;
      expect(await refused(insertFact(history!.id, { origin: 'baseline', state: 'pending' }))).toMatch(/crm_opportunity_stalls_silent_check/);
      expect(await refused(insertFact(history!.id, { origin: 'crossed', state: 'silent' }))).toMatch(/crm_opportunity_stalls_silent_check/);
      expect(await refused(insertFact(history!.id, { state: 'whatever' }))).toMatch(/crm_opportunity_stalls_alert_state_check/);
      await run(insertFact(history!.id));
      expect(await refused(insertFact(history!.id))).toMatch(/crm_opportunity_stalls_stay_unique/);
      await run(`delete from "crm_opportunities" where "id" = ?`, [opportunity.id]);
      const left = await run<{ n: number }>(
        `select count(*)::int as n from "crm_opportunity_stalls" where "opportunity_id" = ?`,
        [opportunity.id],
      );
      expect(left[0]!.n).toBe(0);
    });
  });

  it('gives an Opportunity with no status history one `created` row at its creation, once', async () => {
    const opportunity = await createCrmOpportunity(h);
    await inTransaction(async ({ run, migrate }) => {
      await run(`delete from "crm_opportunity_status_history" where "opportunity_id" = ?`, [opportunity.id]);
      const historyOf = () =>
        run<{ from_status_code: string | null; to_status_code: string; cause: string; same_instant: boolean }>(
          `select h."from_status_code", h."to_status_code", h."cause", (h."changed_at" = o."created_at") as same_instant
             from "crm_opportunity_status_history" h
             join "crm_opportunities" o on o."id" = h."opportunity_id"
            where h."opportunity_id" = ?`,
          [opportunity.id],
        );
      await migrate('down');
      await migrate('up');
      expect(await historyOf()).toEqual([
        { from_status_code: null, to_status_code: opportunity.status.code, cause: 'created', same_instant: true },
      ]);
      await migrate('down');
      await migrate('up');
      expect(await historyOf()).toHaveLength(1);
    });
  });

  it('reads the current stay from one index, in the definition\'s own order, without visiting the table', async () => {
    await inTransaction(async ({ run }) => {
      const [index] = await run<{ indexdef: string }>(
        `select indexdef from pg_indexes where schemaname = current_schema() and indexname = 'crm_opportunity_status_history_current_stay_index'`,
      );
      expect(index?.indexdef.replace(/\s+/g, ' ')).toMatch(
        /ON \S*crm_opportunity_status_history USING btree \(opportunity_id, changed_at DESC, id DESC\) INCLUDE \(to_status_code\)$/,
      );
    });
  });

  it('down removes the table, the three columns and the current-stay index; up restores them', async () => {
    await inTransaction(async ({ run, migrate }) => {
      const present = async () => ({
        table: (await run<{ n: number }>(`select count(*)::int as n from information_schema.tables where table_schema = current_schema() and table_name = 'crm_opportunity_stalls'`))[0]!.n,
        columns: (await run<{ n: number }>(`select count(*)::int as n from information_schema.columns where table_schema = current_schema() and table_name = 'crm_opportunity_statuses' and column_name in ('stall_threshold_days', 'stall_threshold_set_at', 'win_probability')`))[0]!.n,
        index: (await run<{ n: number }>(`select count(*)::int as n from pg_indexes where schemaname = current_schema() and indexname = 'crm_opportunity_status_history_current_stay_index'`))[0]!.n,
      });
      expect(await present()).toEqual({ table: 1, columns: 3, index: 1 });
      await migrate('down');
      expect(await present()).toEqual({ table: 0, columns: 0, index: 0 });
      await migrate('up');
      expect(await present()).toEqual({ table: 1, columns: 3, index: 1 });
    });
  });
});
