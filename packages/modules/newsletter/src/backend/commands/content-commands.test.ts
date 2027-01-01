import { describe, expect, it, vi } from 'vitest';
import type { EntityManager, MikroORM } from '@mikro-orm/postgresql';
import type { AutomationStep, CampaignDetail } from '@endora-commerce/contracts';
import { CommandBus, type Command } from '@endora-commerce/platform/commands';
import { EventBus, type EventBase } from '@endora-commerce/platform/events';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { NewsletterAutomation } from '../entities/newsletter-automation.entity.js';
import { NewsletterAutomationRun } from '../entities/newsletter-automation-run.entity.js';
import { NewsletterCampaignSubscriber } from '../entities/newsletter-campaign-subscriber.entity.js';
import { NewsletterCampaign } from '../entities/newsletter-campaign.entity.js';
import { NewsletterCustomField } from '../entities/newsletter-custom-field.entity.js';
import { NewsletterEmailBlock } from '../entities/newsletter-email-block.entity.js';
import { NewsletterTag } from '../entities/newsletter-tag.entity.js';
import { NewsletterAutomationService, type AutomationServiceDeps } from '../services/automation.service.js';
import type { NewsletterCampaignDispatchService } from '../services/campaign-dispatch.service.js';
import { NewsletterCampaignService, type CampaignPlanJobs } from '../services/campaign.service.js';
import { NewsletterContentService } from '../services/content.service.js';
import { NewsletterCustomFieldService } from '../services/custom-field.service.js';
import { NewsletterEmailBlockService } from '../services/email-block.service.js';
import { NewsletterTagService } from '../services/tag.service.js';
import { NEWSLETTER_CONTENT_AUDIT_KEYS } from './content-audit-state.js';

/**
 * Issue #1395 (#1381 follow-up, Principle XIII): every write to a newsletter
 * tag, custom field, e-mail block, campaign and automation runs one Command on
 * the real {@link CommandBus}, so the write and its one audit entry share a
 * transaction and the bus resolves the actor. The services are given a bus and
 * no audit port at all, so nothing but the bus can record.
 *
 * The entries are names-only (D-288, `specs/conventions/audit-state.md`): ids,
 * codes, statuses, flags, counts, versions, timestamps and `changedFields` —
 * never a name, label, description, subject or content. Each test seeds those
 * with an `S1395-…` sentinel and hands the entries to `expectNoAuditValues`.
 */

const SENTINELS = ['S1395-NAME', 'S1395-DESC', 'S1395-SUBJECT', 'S1395-LABEL', 'S1395-CONTENT'];

const TAG_ID = '13950000-0000-4000-8000-000000000001';
const FIELD_ID = '13950000-0000-4000-8000-000000000002';
const BLOCK_ID = '13950000-0000-4000-8000-000000000003';
const CAMPAIGN_ID = '13950000-0000-4000-8000-000000000004';
const AUTOMATION_ID = '13950000-0000-4000-8000-000000000005';
const SUB_A = '13950000-0000-4000-8000-00000000000a';
const SUB_B = '13950000-0000-4000-8000-00000000000b';
const SUB_C = '13950000-0000-4000-8000-00000000000c';
const UNKNOWN = '13950000-0000-4000-8000-0000000000ff';
const CREATED_AT = new Date('2026-12-01T09:00:00Z');

function contentTree(words: string): Record<string, unknown> {
  return { root: { props: {} }, content: [{ type: 'Text', props: { id: 't1', text: words } }], zones: {} };
}

const SEND_STEPS: AutomationStep[] = [
  { type: 'send', subject: 'S1395-SUBJECT one', content: contentTree('S1395-CONTENT one') } as AutomationStep,
  { type: 'wait', days: 2 } as AutomationStep,
  { type: 'send', subject: 'S1395-SUBJECT two', content: contentTree('S1395-CONTENT two') } as AutomationStep,
];

type Row = { id?: string } & Record<string, unknown>;

interface HarnessOptions {
  tags?: NewsletterTag[];
  fields?: NewsletterCustomField[];
  blocks?: NewsletterEmailBlock[];
  campaigns?: NewsletterCampaign[];
  automations?: NewsletterAutomation[];
  groupLinks?: NewsletterCampaignSubscriber[];
  /** What the tag-in-use probe answers. */
  tagReferences?: unknown[];
  failFlush?: boolean;
}

function harness(options: HarnessOptions = {}) {
  const tables = new Map<unknown, Row[]>([
    [NewsletterTag, [...(options.tags ?? [])] as unknown as Row[]],
    [NewsletterCustomField, [...(options.fields ?? [])] as unknown as Row[]],
    [NewsletterEmailBlock, [...(options.blocks ?? [])] as unknown as Row[]],
    [NewsletterCampaign, [...(options.campaigns ?? [])] as unknown as Row[]],
    [NewsletterAutomation, [...(options.automations ?? [])] as unknown as Row[]],
    [NewsletterAutomationRun, []],
    [NewsletterCampaignSubscriber, [...(options.groupLinks ?? [])] as unknown as Row[]],
  ]);
  const audits: Array<Record<string, unknown>> = [];
  const ranActions: string[] = [];
  const pendingCreates: Array<[unknown, Row]> = [];
  const pendingRemoves: Array<[unknown, Row]> = [];
  const rows = (entity: unknown): Row[] => {
    const list = tables.get(entity);
    if (!list) throw new Error(`the fake ORM holds no table for ${String(entity)}`);
    return list;
  };
  const matches = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([key, value]) => {
      if (value !== null && typeof value === 'object' && '$in' in value) {
        return (value as { $in: unknown[] }).$in.includes(row[key]);
      }
      return row[key] === value;
    });
  const em = {
    async findOne(entity: unknown, where: Record<string, unknown>) {
      return rows(entity).find((row) => matches(row, where)) ?? null;
    },
    async find(entity: unknown, where: Record<string, unknown> = {}) {
      return rows(entity).filter((row) => matches(row, where));
    },
    async count(entity: unknown, where: Record<string, unknown> = {}) {
      return rows(entity).filter((row) => matches(row, where)).length;
    },
    create(entity: new () => object, data: Record<string, unknown>) {
      const row = Object.assign(new entity(), data) as Row;
      pendingCreates.push([entity, row]);
      return row;
    },
    persist() {
      return em;
    },
    remove(row: Row) {
      for (const [entity, list] of tables) if (list.includes(row)) pendingRemoves.push([entity, row]);
      return em;
    },
    async nativeDelete(entity: unknown, where: Record<string, unknown>) {
      const list = rows(entity);
      const gone = list.filter((row) => matches(row, where));
      for (const row of gone) list.splice(list.indexOf(row), 1);
      return gone.length;
    },
    async flush() {
      if (options.failFlush) throw new Error('flush failed');
      for (const [entity, row] of pendingCreates.splice(0)) rows(entity).push(row);
      for (const [entity, row] of pendingRemoves.splice(0)) {
        const list = rows(entity);
        list.splice(list.indexOf(row), 1);
      }
    },
    getConnection() {
      return { execute: async () => options.tagReferences ?? [] };
    },
    getTransactionContext() {
      return undefined;
    },
    async transactional<T>(cb: (inner: EntityManager) => Promise<T>): Promise<T> {
      return cb(em as unknown as EntityManager);
    },
  };
  const orm = { em: { fork: () => em } } as unknown as MikroORM;
  const audit = {
    recordWithin(_em: EntityManager, input: Record<string, unknown>) {
      audits.push(input);
      return {} as never;
    },
    async record() {
      throw new Error('a newsletter write recorded its entry outside the Command Bus');
    },
  } as unknown as AuditPort;
  const real = new CommandBus(orm, audit, new EventBus<Record<string, EventBase>>());
  const commandBus = {
    run: <T>(command: Command<T>) => {
      ranActions.push(command.action);
      return real.run(command);
    },
  } as CommandBus;
  const emFactory = () => em as unknown as EntityManager;
  return {
    audits,
    ranActions,
    commandBus,
    emFactory,
    table: <T>(entity: abstract new () => T) => rows(entity) as unknown as T[],
  };
}

const asSystem = <T>(fn: () => Promise<T>): Promise<T> => withSystemScope('newsletter unit test: content commands', fn);

/** Every entry is names-only: each key is classified, and no sentinel appears at any depth. */
function expectNamesOnly(audits: Array<Record<string, unknown>>): void {
  for (const entry of audits) {
    for (const side of ['stateBefore', 'stateAfter'] as const) {
      const state = entry[side] as Record<string, unknown> | null | undefined;
      if (state === null || state === undefined) continue;
      for (const key of Object.keys(state)) expect(NEWSLETTER_CONTENT_AUDIT_KEYS).toContain(key);
    }
  }
  expectNoAuditValues(audits as never, SENTINELS);
}

function tagRow(overrides: Partial<NewsletterTag> = {}): NewsletterTag {
  return Object.assign(new NewsletterTag(), {
    id: TAG_ID,
    code: 'vip',
    name: 'S1395-NAME tag',
    description: 'S1395-DESC tag',
    ...overrides,
  });
}

function fieldRow(overrides: Partial<NewsletterCustomField> = {}): NewsletterCustomField {
  return Object.assign(new NewsletterCustomField(), {
    id: FIELD_ID,
    key: 'company_size',
    label: 'S1395-LABEL field',
    type: 'number' as const,
    ...overrides,
  });
}

function blockRow(overrides: Partial<NewsletterEmailBlock> = {}): NewsletterEmailBlock {
  return Object.assign(new NewsletterEmailBlock(), {
    id: BLOCK_ID,
    code: 'promo',
    name: 'S1395-NAME block',
    description: 'S1395-DESC block',
    active: true,
    isSystem: false,
    content: { schema_version: 1, languages: { default: contentTree('S1395-CONTENT block') } },
    version: 3,
    ...overrides,
  });
}

function campaignRow(overrides: Partial<NewsletterCampaign> = {}): NewsletterCampaign {
  return Object.assign(new NewsletterCampaign(), {
    id: CAMPAIGN_ID,
    name: 'S1395-NAME campaign',
    subject: 'S1395-SUBJECT campaign',
    content: contentTree('S1395-CONTENT campaign'),
    salesChannelId: null,
    language: 'en-US',
    targetType: 'all' as const,
    targetTagIds: [],
    trackingEnabled: true,
    status: 'draft' as const,
    scheduledAt: null,
    dispatchJobId: null,
    version: 4,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  });
}

function automationRow(overrides: Partial<NewsletterAutomation> = {}): NewsletterAutomation {
  return Object.assign(new NewsletterAutomation(), {
    id: AUTOMATION_ID,
    name: 'S1395-NAME automation',
    status: 'draft' as const,
    triggerType: 'tag' as const,
    triggerTagIds: [TAG_ID],
    salesChannelId: null,
    language: 'en-US',
    reentryPolicy: 'once' as const,
    steps: SEND_STEPS as unknown as Array<Record<string, unknown>>,
    version: 2,
    createdAt: CREATED_AT,
    updatedAt: CREATED_AT,
    ...overrides,
  });
}

function campaignService(h: ReturnType<typeof harness>, extra: { plans?: Partial<CampaignPlanJobs>; configured?: boolean } = {}) {
  return new NewsletterCampaignService({
    emFactory: h.emFactory,
    commandBus: h.commandBus,
    audience: { estimate: async () => ({ count: 7, leftOut: { otherChannel: 0, channelUnknown: 0, consentMissing: 0, languageUnknown: 0 } }) },
    dispatch: { dispatchCampaign: async () => undefined } as unknown as NewsletterCampaignDispatchService,
    content: new NewsletterContentService(),
    isProviderConfigured: async () => extra.configured ?? true,
    plans: { enqueue: async () => undefined, remove: async () => undefined, stateOf: async () => 'pending', hasSend: async () => true, ...extra.plans },
  });
}

function automationService(h: ReturnType<typeof harness>) {
  return new NewsletterAutomationService({
    emFactory: h.emFactory,
    commandBus: h.commandBus,
    content: new NewsletterContentService(),
    enqueueStep: async () => undefined,
    enqueueResume: async () => undefined,
  } as unknown as AutomationServiceDeps);
}

describe('newsletter_tag.* run as Commands (issue #1395)', () => {
  it('create records one names-only entry: the code', async () => {
    const h = harness();
    const tags = new NewsletterTagService(h.emFactory, h.commandBus);
    const created = await asSystem(() => tags.create({ code: 'vip', name: 'S1395-NAME tag', description: 'S1395-DESC tag' }));

    expect(h.table(NewsletterTag)).toHaveLength(1);
    expect(h.ranActions).toEqual(['newsletter_tag.create']);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_tag.create',
      objectType: 'newsletter_tag',
      objectId: created.id,
      stateBefore: null,
      stateAfter: { code: 'vip' },
    });
    expectNamesOnly(h.audits);
  });

  it('update names the changed fields, never the new name or description', async () => {
    const h = harness({ tags: [tagRow()] });
    const tags = new NewsletterTagService(h.emFactory, h.commandBus);
    await asSystem(() => tags.update(TAG_ID, { name: 'S1395-NAME renamed', description: 'S1395-DESC renamed' }));

    expect(h.table(NewsletterTag)[0]!.name).toBe('S1395-NAME renamed');
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_tag.update',
      objectId: TAG_ID,
      stateBefore: { code: 'vip' },
      stateAfter: { code: 'vip', changedFields: ['description', 'name'] },
    });
    expectNamesOnly(h.audits);
  });

  it('delete records the code it removed', async () => {
    const h = harness({ tags: [tagRow()] });
    const tags = new NewsletterTagService(h.emFactory, h.commandBus);
    await asSystem(() => tags.remove(TAG_ID));

    expect(h.table(NewsletterTag)).toHaveLength(0);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({ action: 'newsletter_tag.delete', objectId: TAG_ID, stateBefore: { code: 'vip' } });
    expect(h.audits[0]!['stateAfter'] ?? null).toBeNull();
    expectNamesOnly(h.audits);
  });

  it('a refused write records nothing: a taken code, an unknown id, a tag in use', async () => {
    const h = harness({ tags: [tagRow()], tagReferences: [{ '?column?': 1 }] });
    const tags = new NewsletterTagService(h.emFactory, h.commandBus);
    await expect(asSystem(() => tags.create({ code: 'vip', name: 'x' }))).rejects.toMatchObject({ statusCode: 409 });
    await expect(asSystem(() => tags.update(UNKNOWN, { name: 'x' }))).rejects.toMatchObject({ statusCode: 404 });
    await expect(asSystem(() => tags.remove(TAG_ID))).rejects.toMatchObject({ statusCode: 409 });
    expect(h.table(NewsletterTag)).toHaveLength(1);
    expect(h.audits).toHaveLength(0);
  });

  it('a failed write records nothing', async () => {
    const h = harness({ failFlush: true });
    const tags = new NewsletterTagService(h.emFactory, h.commandBus);
    await expect(asSystem(() => tags.create({ code: 'vip', name: 'x' }))).rejects.toThrow('flush failed');
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter_custom_field.* run as Commands (issue #1395)', () => {
  it('create, update and delete each record one entry with the key and type, never the label', async () => {
    const h = harness();
    const fields = new NewsletterCustomFieldService(h.emFactory, h.commandBus);
    const created = await asSystem(() => fields.create({ key: 'company_size', label: 'S1395-LABEL field', type: 'number' }));
    await asSystem(() => fields.update(created.id, { label: 'S1395-LABEL renamed' }));
    await asSystem(() => fields.remove(created.id));

    expect(h.table(NewsletterCustomField)).toHaveLength(0);
    expect(h.ranActions).toEqual([
      'newsletter_custom_field.create',
      'newsletter_custom_field.update',
      'newsletter_custom_field.delete',
    ]);
    expect(h.audits.map((entry) => [entry['action'], entry['objectType'], entry['objectId']])).toEqual([
      ['newsletter_custom_field.create', 'newsletter_custom_field', created.id],
      ['newsletter_custom_field.update', 'newsletter_custom_field', created.id],
      ['newsletter_custom_field.delete', 'newsletter_custom_field', created.id],
    ]);
    expect(h.audits[0]).toMatchObject({ stateBefore: null, stateAfter: { key: 'company_size', type: 'number' } });
    expect(h.audits[1]).toMatchObject({
      stateBefore: { key: 'company_size', type: 'number' },
      stateAfter: { key: 'company_size', type: 'number', changedFields: ['label'] },
    });
    expect(h.audits[2]).toMatchObject({ stateBefore: { key: 'company_size', type: 'number' } });
    expect(h.audits[2]!['stateAfter'] ?? null).toBeNull();
    expectNamesOnly(h.audits);
  });

  it('a taken key and an unknown id record nothing', async () => {
    const h = harness({ fields: [fieldRow()] });
    const fields = new NewsletterCustomFieldService(h.emFactory, h.commandBus);
    await expect(asSystem(() => fields.create({ key: 'company_size', label: 'x', type: 'text' }))).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(asSystem(() => fields.remove(UNKNOWN))).rejects.toMatchObject({ statusCode: 404 });
    expect(h.audits).toHaveLength(0);
  });
});

describe('newsletter_email_block.* run as Commands (issue #1395)', () => {
  it('create records the code, flags and version', async () => {
    const h = harness();
    const blocks = new NewsletterEmailBlockService(h.emFactory, h.commandBus);
    const created = await asSystem(() =>
      blocks.create({
        code: 'promo',
        name: 'S1395-NAME block',
        description: 'S1395-DESC block',
        content: contentTree('S1395-CONTENT block') as never,
      }),
    );

    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_email_block.create',
      objectType: 'newsletter_email_block',
      objectId: created.id,
      stateBefore: null,
      stateAfter: { code: 'promo', active: true, isSystem: false, version: 1 },
    });
    expectNamesOnly(h.audits);
  });

  it('update records before and after with the changed fields, and a stale version records nothing', async () => {
    const h = harness({ blocks: [blockRow()] });
    const blocks = new NewsletterEmailBlockService(h.emFactory, h.commandBus);
    await expect(
      asSystem(() => blocks.update(BLOCK_ID, { expectedVersion: 2, name: 'S1395-NAME stale' })),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(h.audits).toHaveLength(0);

    await asSystem(() =>
      blocks.update(BLOCK_ID, {
        expectedVersion: 3,
        name: 'S1395-NAME renamed',
        active: false,
        content: contentTree('S1395-CONTENT renamed') as never,
      }),
    );
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_email_block.update',
      objectId: BLOCK_ID,
      stateBefore: { code: 'promo', active: true, isSystem: false, version: 3 },
      stateAfter: { code: 'promo', active: false, isSystem: false, version: 4, changedFields: ['active', 'content', 'name'] },
    });
    expectNamesOnly(h.audits);
  });

  it('delete records the block it removed; a system block is refused and records nothing', async () => {
    const SYSTEM_ID = '13950000-0000-4000-8000-000000000033';
    const h = harness({ blocks: [blockRow(), blockRow({ id: SYSTEM_ID, code: 'footer', isSystem: true })] });
    const blocks = new NewsletterEmailBlockService(h.emFactory, h.commandBus);
    await expect(asSystem(() => blocks.remove(SYSTEM_ID))).rejects.toMatchObject({ statusCode: 422 });
    expect(h.audits).toHaveLength(0);

    await asSystem(() => blocks.remove(BLOCK_ID));
    expect(h.table(NewsletterEmailBlock).map((b) => b.id)).toEqual([SYSTEM_ID]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_email_block.delete',
      objectId: BLOCK_ID,
      stateBefore: { code: 'promo', active: true, isSystem: false, version: 3 },
    });
    expect(h.audits[0]!['stateAfter'] ?? null).toBeNull();
    expectNamesOnly(h.audits);
  });
});

describe('newsletter_campaign.* run as Commands (issue #1395)', () => {
  const draftState = {
    status: 'draft',
    targetType: 'all',
    targetTagIds: [],
    salesChannelId: null,
    language: 'en-US',
    trackingEnabled: true,
    scheduledAt: null,
  };

  it('create records the codes and version of the new draft, never its name, subject or content', async () => {
    const h = harness();
    const created: CampaignDetail = await asSystem(() =>
      campaignService(h).create({
        name: 'S1395-NAME campaign',
        subject: 'S1395-SUBJECT campaign',
        content: contentTree('S1395-CONTENT campaign') as never,
        language: 'en-US',
        targetType: 'all',
      }),
    );

    expect(created.audienceEstimate).toBe(7);
    expect(h.ranActions).toEqual(['newsletter_campaign.create']);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_campaign.create',
      objectType: 'newsletter_campaign',
      objectId: created.id,
      stateBefore: null,
      stateAfter: { ...draftState, version: 1 },
    });
    expectNamesOnly(h.audits);
  });

  it('update records the changed fields by name', async () => {
    const h = harness({ campaigns: [campaignRow()] });
    await asSystem(() =>
      campaignService(h).update(CAMPAIGN_ID, {
        expectedVersion: 4,
        name: 'S1395-NAME renamed',
        subject: 'S1395-SUBJECT renamed',
        targetType: 'tag',
        targetTagIds: [TAG_ID],
      }),
    );

    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_campaign.update',
      objectId: CAMPAIGN_ID,
      stateBefore: { ...draftState, version: 4 },
      stateAfter: {
        ...draftState,
        targetType: 'tag',
        targetTagIds: [TAG_ID],
        version: 5,
        changedFields: ['name', 'subject', 'targetTagIds', 'targetType'],
      },
    });
    expectNamesOnly(h.audits);
  });

  it('a stale or non-editable update records nothing', async () => {
    const h = harness({ campaigns: [campaignRow({ status: 'sent' })] });
    await expect(asSystem(() => campaignService(h).update(CAMPAIGN_ID, { expectedVersion: 3, name: 'x' }))).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(asSystem(() => campaignService(h).update(CAMPAIGN_ID, { expectedVersion: 4, name: 'x' }))).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(h.audits).toHaveLength(0);
  });

  it('set_group replaces the manual group and records the member counts, never a subscriber', async () => {
    const h = harness({
      campaigns: [campaignRow({ targetType: 'group' })],
      groupLinks: [Object.assign(new NewsletterCampaignSubscriber(), { campaignId: CAMPAIGN_ID, subscriberId: SUB_A })],
    });
    await asSystem(() => campaignService(h).setGroup(CAMPAIGN_ID, [SUB_B, SUB_C]));

    expect(h.table(NewsletterCampaignSubscriber).map((link) => link.subscriberId).sort()).toEqual([SUB_B, SUB_C]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_campaign.set_group',
      objectId: CAMPAIGN_ID,
      stateBefore: { subscriberCount: 1 },
      stateAfter: { subscriberCount: 2 },
    });
    expectNamesOnly(h.audits);
  });

  it('a queued send records the status it moved to, and names its plan job before it queues it', async () => {
    const enqueued: unknown[] = [];
    const h = harness({ campaigns: [campaignRow()] });
    const service = campaignService(h, {
      plans: {
        enqueue: async (id, jobId, delayMs) => {
          enqueued.push({ id, jobId, delayMs, stored: h.table(NewsletterCampaign)[0]!.dispatchJobId });
        },
      },
    });
    const sent = await asSystem(() => service.send(CAMPAIGN_ID, 4));

    expect(sent.status).toBe('sending');
    const jobId = h.table(NewsletterCampaign)[0]!.dispatchJobId;
    expect(jobId).toMatch(/^plan-/);
    expect(enqueued).toEqual([{ id: CAMPAIGN_ID, jobId, delayMs: undefined, stored: jobId }]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_campaign.send',
      objectId: CAMPAIGN_ID,
      stateBefore: { ...draftState, version: 4 },
      stateAfter: { ...draftState, status: 'sending', version: 5 },
    });
    expectNamesOnly(h.audits);
  });

  it('a scheduled send records the scheduled time', async () => {
    const at = new Date(Date.now() + 86_400_000);
    const h = harness({ campaigns: [campaignRow()] });
    await asSystem(() => campaignService(h).send(CAMPAIGN_ID, 4, at));
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_campaign.send',
      stateAfter: { status: 'scheduled', scheduledAt: at.toISOString(), version: 5 },
    });
  });

  it('a new schedule and a cancel take the earlier job out of the queue; a queue that fails is no error (issue #3545)', async () => {
    const at = new Date(Date.now() + 86_400_000);
    const removed: string[] = [];
    const h = harness({ campaigns: [campaignRow({ status: 'scheduled', scheduledAt: at, dispatchJobId: '17' })] });
    const service = campaignService(h, { plans: { remove: async (jobId) => removed.push(jobId) } });
    await asSystem(() => service.send(CAMPAIGN_ID, 4, at));
    const second = h.table(NewsletterCampaign)[0]!.dispatchJobId!;
    await asSystem(() => service.cancel(CAMPAIGN_ID, 5));
    expect(removed).toEqual(['17', second]);

    const down = async () => {
      throw new Error('redis is down');
    };
    const quiet = [vi.spyOn(console, 'error'), vi.spyOn(console, 'warn')].map((spy) => spy.mockImplementation(() => undefined));
    try {
      const other = harness({ campaigns: [campaignRow({ dispatchJobId: '17' })] });
      const failing = campaignService(other, { plans: { enqueue: down, remove: down } });
      expect((await asSystem(() => failing.send(CAMPAIGN_ID, 4, at))).status).toBe('scheduled');
      expect((await asSystem(() => failing.cancel(CAMPAIGN_ID, 5))).status).toBe('cancelled');
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });

  it.each(['sending', 'sent', 'partially_failed', 'failed', 'cancelled'] as const)('refuses to send a campaign that is %s, and queues nothing', async (status) => {
    const enqueue = vi.fn(async () => undefined);
    const h = harness({ campaigns: [campaignRow({ status })] });
    await expect(asSystem(() => campaignService(h, { plans: { enqueue } }).send(CAMPAIGN_ID, 4))).rejects.toMatchObject({
      statusCode: 422,
      code: 'NEWSLETTER_CAMPAIGN_NOT_SENDABLE',
    });
    expect(enqueue).not.toHaveBeenCalled();
    expect(h.audits).toHaveLength(0);
  });

  it('a send refused before the write — stale version, no provider — records nothing', async () => {
    const h = harness({ campaigns: [campaignRow()] });
    await expect(asSystem(() => campaignService(h).send(CAMPAIGN_ID, 3))).rejects.toMatchObject({ statusCode: 409 });
    await expect(asSystem(() => campaignService(h, { configured: false }).send(CAMPAIGN_ID, 4))).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(h.audits).toHaveLength(0);
  });

  it('cancel records the status before and after; a sent campaign is refused and records nothing', async () => {
    const SENT_ID = '13950000-0000-4000-8000-000000000044';
    const h = harness({ campaigns: [campaignRow({ status: 'scheduled' }), campaignRow({ id: SENT_ID, status: 'sent' })] });
    await expect(asSystem(() => campaignService(h).cancel(SENT_ID, 4))).rejects.toMatchObject({ statusCode: 422 });
    expect(h.audits).toHaveLength(0);

    await asSystem(() => campaignService(h).cancel(CAMPAIGN_ID, 4));
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_campaign.cancel',
      objectId: CAMPAIGN_ID,
      stateBefore: { status: 'scheduled', version: 4 },
      stateAfter: { status: 'cancelled', version: 5 },
    });
    expectNamesOnly(h.audits);
  });
});

describe('newsletter_automation.* run as Commands (issue #1395)', () => {
  const draftState = {
    status: 'draft',
    triggerType: 'tag',
    triggerTagIds: [TAG_ID],
    salesChannelId: null,
    language: 'en-US',
    reentryPolicy: 'once',
    stepCount: 3,
  };

  it('create records the trigger, policy and step count, never a name, subject or content', async () => {
    const h = harness();
    const created = await asSystem(() =>
      automationService(h).create({
        name: 'S1395-NAME automation',
        triggerType: 'tag',
        triggerTagIds: [TAG_ID],
        language: 'en-US',
        reentryPolicy: 'once',
        steps: SEND_STEPS,
      }),
    );

    expect(h.ranActions).toEqual(['newsletter_automation.create']);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_automation.create',
      objectType: 'newsletter_automation',
      objectId: created.id,
      stateBefore: null,
      stateAfter: { ...draftState, version: 1 },
    });
    expectNamesOnly(h.audits);
  });

  it('update records the changed fields; an active automation is refused and records nothing', async () => {
    const ACTIVE_ID = '13950000-0000-4000-8000-000000000055';
    const h = harness({ automations: [automationRow(), automationRow({ id: ACTIVE_ID, status: 'active' })] });
    await expect(asSystem(() => automationService(h).update(ACTIVE_ID, { expectedVersion: 2, name: 'x' }))).rejects.toMatchObject({
      statusCode: 422,
    });
    expect(h.audits).toHaveLength(0);

    await asSystem(() =>
      automationService(h).update(AUTOMATION_ID, {
        expectedVersion: 2,
        name: 'S1395-NAME renamed',
        reentryPolicy: 'every_trigger',
        steps: SEND_STEPS.slice(2),
      }),
    );
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_automation.update',
      objectId: AUTOMATION_ID,
      stateBefore: { ...draftState, version: 2 },
      stateAfter: {
        ...draftState,
        reentryPolicy: 'every_trigger',
        stepCount: 1,
        version: 3,
        changedFields: ['name', 'reentryPolicy', 'steps'],
      },
    });
    expectNamesOnly(h.audits);
  });

  it('activate and pause each record the status before and after', async () => {
    const h = harness({ automations: [automationRow()] });
    const activated = await asSystem(() => automationService(h).activate(AUTOMATION_ID, 2));
    await asSystem(() => automationService(h).pause(AUTOMATION_ID, activated.version));

    expect(h.ranActions).toEqual(['newsletter_automation.activate', 'newsletter_automation.pause']);
    expect(h.audits).toHaveLength(2);
    expect(h.audits[0]).toMatchObject({
      action: 'newsletter_automation.activate',
      stateBefore: { status: 'draft', version: 2 },
      stateAfter: { status: 'active', version: 3 },
    });
    expect(h.audits[1]).toMatchObject({
      action: 'newsletter_automation.pause',
      stateBefore: { status: 'active', version: 3 },
      stateAfter: { status: 'paused', version: 4 },
    });
    expectNamesOnly(h.audits);
  });

  it('an invalid or stale activation records nothing', async () => {
    const h = harness({ automations: [automationRow({ steps: [] })] });
    await expect(asSystem(() => automationService(h).activate(AUTOMATION_ID, 2))).rejects.toMatchObject({ statusCode: 422 });
    await expect(asSystem(() => automationService(h).pause(AUTOMATION_ID, 1))).rejects.toMatchObject({ statusCode: 409 });
    expect(h.audits).toHaveLength(0);
  });
});
