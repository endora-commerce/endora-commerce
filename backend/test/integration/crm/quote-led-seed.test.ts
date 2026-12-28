import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CRM_SETTING_CODES } from '../../../../packages/modules/crm/src/manifest.js';
import { CRM_ADMIN, CRM_API, restoreDefaultCrmWorkflow, setCrmSetting } from '../../helpers/seed-crm.js';

/**
 * `specs/209-quote-led-crm/` T034 (US5 5, FR-049, research R-05) — the quote-led defaults are
 * seeded on the first switch-on, once per installation: stages recognised by code, the trigger
 * mapping, and the edges that let a trigger move a stock workflow's opportunity. Never in a
 * migration, never by a read route.
 */
describe('crm quote-led defaults — seeded once on the first switch-on', () => {
  let h: BackendServerHandle;

  const sql = <T>(statement: string, params: unknown[] = []) =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T[]>;
  const seed = () =>
    (h.container.resolve('crmQuoteLedSeedService') as { ensureSeeded(): Promise<string> }).ensureSeeded();
  const stages = () =>
    sql<{ code: string; kind: string; is_initial: boolean; name: Record<string, string> }>(
      `select "code", "kind", "is_initial", "name" from "crm_opportunity_statuses" order by "weight", "code"`,
    );
  const mappings = () =>
    sql<{ trigger_code: string; opportunity_status_code: string }>(
      `select "trigger_code", "opportunity_status_code" from "crm_quote_trigger_mappings" order by "trigger_code"`,
    );
  const edges = async () =>
    (
      await sql<{ from_status_code: string; to_status_code: string }>(
        `select "from_status_code", "to_status_code" from "crm_opportunity_status_transitions"`,
      )
    ).map((edge) => `${edge.from_status_code}>${edge.to_status_code}`);

  beforeAll(async () => {
    h = await setupBackendServer();
    await restoreDefaultCrmWorkflow(h.em());
  });

  afterAll(async () => {
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await restoreDefaultCrmWorkflow(h.em());
    await teardownBackendServer(h);
  });

  it('with the mode off nothing is seeded, and no read seeds anything', async () => {
    expect(await seed()).toBe('mode-off');
    const read = await h.app.inject({ method: 'GET', url: `${CRM_API}/workflow`, cookies: CRM_ADMIN });
    expect(read.statusCode, read.body).toBe(200);
    expect(await mappings()).toEqual([]);
    expect(await sql(`select * from "crm_seed_marks"`)).toEqual([]);
  });

  it('switching the mode on seeds the stock workflow: four new stages, eight mappings (219: superseded mapped), the edges', async () => {
    const before = await stages();
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    // The settings event is best-effort; the call the sweep makes is idempotent.
    expect(['seeded', 'already-seeded']).toContain(await seed());

    const after = await stages();
    const added = after.filter((stage) => !before.some((old) => old.code === stage.code));
    expect(added.map((stage) => [stage.code, stage.kind])).toEqual([
      ['shared', 'open'],
      ['expired', 'lost'],
      ['superseded', 'closed'],
      ['discarded', 'closed'],
    ]);
    // Named in both languages; the start stage is unchanged.
    expect(added.find((stage) => stage.code === 'shared')?.name).toEqual({
      en: 'Quote shared',
      pl: 'Oferta udostępniona',
    });
    expect(after.filter((stage) => stage.is_initial).map((stage) => stage.code)).toEqual(['new']);
    // `won` and `lost` already existed: used, untouched.
    expect(after.find((stage) => stage.code === 'won')).toEqual(before.find((stage) => stage.code === 'won'));

    expect(await mappings()).toEqual([
      { trigger_code: 'accepted', opportunity_status_code: 'won' },
      { trigger_code: 'canceled', opportunity_status_code: 'lost' },
      { trigger_code: 'converted', opportunity_status_code: 'won' },
      { trigger_code: 'draft_discarded', opportunity_status_code: 'discarded' },
      { trigger_code: 'expired', opportunity_status_code: 'expired' },
      { trigger_code: 'rejected', opportunity_status_code: 'lost' },
      { trigger_code: 'shared', opportunity_status_code: 'shared' },
      // `specs/219-quote-base-document/` FR-033 — a first switch-on maps the eighth trigger.
      { trigger_code: 'superseded', opportunity_status_code: 'superseded' },
    ]);
    expect(await edges()).toEqual(
      expect.arrayContaining(['new>shared', 'negotiation>won', 'shared>won', 'shared>superseded', 'qualified>discarded']),
    );
  });

  it('off and on again seeds nothing more, even after a seeded stage was deleted', async () => {
    await h.app.inject({
      method: 'PUT',
      url: `${CRM_API}/quote-trigger-mappings`,
      cookies: CRM_ADMIN,
      payload: { mappings: (await mappings()).filter((m) => m.trigger_code !== 'draft_discarded').map((m) => ({
        triggerCode: m.trigger_code,
        opportunityStatusCode: m.opportunity_status_code,
      })) },
    });
    const removed = await h.app.inject({ method: 'DELETE', url: `${CRM_API}/statuses/discarded`, cookies: CRM_ADMIN });
    expect(removed.statusCode, removed.body).toBe(204);

    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, false);
    await setCrmSetting(h, CRM_SETTING_CODES.QUOTE_LED_MODE, true);
    expect(await seed()).toBe('already-seeded');
    expect((await stages()).map((stage) => stage.code)).not.toContain('discarded');
    expect((await mappings()).map((m) => m.trigger_code)).not.toContain('draft_discarded');
  });

  it('a code that exists with another kind is used for nothing, its trigger left unmapped', async () => {
    await restoreDefaultCrmWorkflow(h.em());
    await sql(
      `insert into "crm_opportunity_statuses" ("id", "code", "name", "default_name", "kind", "is_initial", "weight", "color", "created_at", "updated_at")
       values (gen_random_uuid(), 'expired', '{"en":"Expired"}'::jsonb, 'Expired', 'open', false, 50, '#64748b', now(), now())`,
    );
    expect(await seed()).toBe('seeded');
    expect((await stages()).find((stage) => stage.code === 'expired')?.kind).toBe('open');
    expect((await mappings()).map((m) => m.trigger_code)).not.toContain('expired');
    const [mark] = await sql<{ summary: { kindMismatch: string[] } }>(`select "summary" from "crm_seed_marks"`);
    expect(mark?.summary.kindMismatch).toEqual(['expired']);
  });
});
