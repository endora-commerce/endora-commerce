import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { NewsletterAutomationService, type AutomationServiceDeps } from './automation.service.js';
import { NewsletterCampaignService, type CampaignServiceDeps } from './campaign.service.js';
import { NewsletterEmailBlockService } from './email-block.service.js';

/**
 * A rich-text block's `html` and a footer block's `text` are stored in the
 * cleaned form the sent newsletter renders — for a campaign, an automation's
 * send steps and a reusable block alike — so the builder canvas and the sent
 * e-mail read the same stored markup.
 */

const ROW_ID = '11111111-1111-4111-8111-111111111111';

const RICH_HTML = '<p>Hi</p><img src=x onerror="alert(1)">';
const FOOTER_TEXT = 'Acme Ltd\n<span onmouseover="go()">Street 1</span>';

const content = () => ({
  root: { props: {} },
  content: [
    { type: 'transactional_emails.EmailRichText', props: { id: 'r-1', html: RICH_HTML, align: 'left', content: null } },
  ],
  zones: {
    'c-1:column': [{ type: 'transactional_emails.EmailFooterLegal', props: { id: 'f-1', text: FOOTER_TEXT, align: 'center' } }],
  },
});

function expectCleaned(tree: unknown): void {
  const t = tree as { content: Array<{ props: Record<string, unknown> }>; zones: Record<string, Array<{ props: Record<string, unknown> }>> };
  expect(t.content[0]!.props['html']).toBe('<p>Hi</p>');
  expect(t.zones['c-1:column']![0]!.props['text']).toBe('Acme Ltd\n<span>Street 1</span>');
  expect(JSON.stringify(tree)).not.toContain('onerror');
  expect(JSON.stringify(tree)).not.toContain('onmouseover');
}

/** Every row the fake creates looks like a fresh one the database would answer. */
function fakeEm(existing: Record<string, unknown> | null = null): { em: EntityManager; created: () => Record<string, unknown> } {
  let created: Record<string, unknown> | null = null;
  const em = {
    findOne: async () => existing,
    find: async () => [],
    create: (_entity: unknown, data: Record<string, unknown>) => {
      created = {
        id: ROW_ID,
        status: 'draft',
        version: 1,
        active: true,
        isSystem: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        ...data,
      };
      return created;
    },
    persist() {
      return this;
    },
    flush: async () => undefined,
    // An edited automation looks for its waiting runs; there is none here.
    getConnection: () => ({ execute: async () => [] }),
    getTransactionContext: () => undefined,
  };
  return { em: em as unknown as EntityManager, created: () => created! };
}

/**
 * Runs a Command straight on the fake manager: this file is about what is
 * stored, and `commands/content-commands.test.ts` covers the bus and the audit.
 */
const passthroughBus = (em: EntityManager): Pick<CommandBus, 'run'> => ({
  run: async <T>(command: Command<T>) => (await command.run({ em, actor: {} as never })).result,
});

const fresh = <T extends Record<string, unknown>>(extra: T) => ({
  id: ROW_ID,
  status: 'draft',
  version: 1,
  active: true,
  isSystem: false,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...extra,
});

describe('NewsletterCampaignService stores rich text and footer text cleaned', () => {
  const service = (em: EntityManager) =>
    new NewsletterCampaignService({
      emFactory: () => em,
      commandBus: passthroughBus(em),
      audience: { estimate: async () => ({ count: 0, leftOut: { otherChannel: 0, channelUnknown: 0, consentMissing: 0, languageUnknown: 0 } }) },
    } as unknown as CampaignServiceDeps);

  it('on create', async () => {
    const { em, created } = fakeEm();
    const detail = await service(em).create({
      name: 'Spring',
      subject: 'Spring',
      language: 'en-US',
      content: content(),
      targetType: 'all',
    });
    expectCleaned(created()['content']);
    expectCleaned(detail.content);
  });

  it('on update', async () => {
    const row = fresh({ name: 'Spring', subject: 'Spring', content: {}, targetType: 'all', targetTagIds: [], language: 'en-US', scheduledAt: null });
    const { em } = fakeEm(row);
    await service(em).update(ROW_ID, { content: content(), expectedVersion: 1 });
    expectCleaned(row.content);
  });
});

describe('NewsletterAutomationService stores rich text and footer text cleaned in its send steps', () => {
  const service = (em: EntityManager) =>
    new NewsletterAutomationService({ emFactory: () => em, commandBus: passthroughBus(em) } as unknown as AutomationServiceDeps);
  const steps = () => [
    { type: 'wait' as const, days: 1 },
    { type: 'send' as const, subject: 'Welcome', content: content() },
  ];

  it('on create', async () => {
    const { em, created } = fakeEm();
    await service(em).create({
      name: 'Welcome',
      triggerType: 'all',
      language: 'en-US',
      reentryPolicy: 'once',
      steps: steps(),
    });
    const stored = created()['steps'] as Array<Record<string, unknown>>;
    expect(stored[0]).toEqual({ id: expect.any(String), type: 'wait', days: 1 });
    expectCleaned(stored[1]!['content']);
  });

  it('on update', async () => {
    const row = fresh({ name: 'Welcome', status: 'paused', triggerType: 'all', triggerTagIds: [], steps: [], language: 'en-US', reentryPolicy: 'once' });
    const { em } = fakeEm(row);
    await service(em).update(ROW_ID, { steps: steps(), expectedVersion: 1 });
    expectCleaned((row.steps as Array<Record<string, unknown>>)[1]!['content']);
  });
});

describe('NewsletterEmailBlockService stores rich text and footer text cleaned', () => {
  const unwrap = (stored: unknown) => (stored as { languages: Record<string, unknown> }).languages['default'];

  it('on create', async () => {
    const { em, created } = fakeEm();
    const detail = await new NewsletterEmailBlockService(() => em, passthroughBus(em)).create({ code: 'promo', name: 'Promo', content: content() });
    expectCleaned(unwrap(created()['content']));
    expectCleaned(detail.content);
  });

  it('on update', async () => {
    const row = fresh({ code: 'promo', name: 'Promo', description: null, content: {} });
    const { em } = fakeEm(row);
    await new NewsletterEmailBlockService(() => em, passthroughBus(em)).update(ROW_ID, { content: content(), expectedVersion: 1 });
    expectCleaned(unwrap(row.content));
  });
});
