import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { Command, CommandBus } from '@endora-commerce/platform/commands';
import { EmailBlock } from '../entities/email-block.entity.js';
import { EmailTemplate } from '../entities/email-template.entity.js';
import { TransactionalEmail } from '../entities/transactional-email.entity.js';
import { TransactionalEmailContent } from '../entities/transactional-email-content.entity.js';
import type { BrandingService } from './branding.service.js';
import type { ContentResolver } from './content-resolver.js';
import { EmailBlockService } from './email-block.service.js';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import { EmailTemplateService } from './email-template.service.js';
import type { EmbedResolver } from './embed-resolver.js';
import { TransactionalEmailService } from './transactional-email.service.js';

/**
 * A rich-text block's `html` and a footer block's `text` are stored in the
 * cleaned form the sent e-mail renders — for an e-mail body, a reusable
 * template and a reusable block alike — so the builder canvas and the sent
 * e-mail read the same stored markup.
 */

const ROW_ID = '11111111-1111-4111-8111-111111111111';

const RICH_HTML = '<p>Hi</p><img src=x onerror="alert(1)">';
const FOOTER_TEXT = 'Acme Ltd\n<span onmouseover="go()">Street 1</span>';

const content = () => ({
  root: { props: {} },
  content: [
    { type: 'transactional_emails.EmailRichText', props: { id: 'r-1', html: RICH_HTML, align: 'left', content: null } },
    {
      type: 'transactional_emails.EmailSection',
      props: {
        id: 's-1',
        children: [{ type: 'transactional_emails.EmailFooterLegal', props: { id: 'f-1', text: FOOTER_TEXT, align: 'center' } }],
      },
    },
  ],
  zones: {},
});

function expectCleaned(tree: unknown): void {
  const nodes = (tree as { content: Array<{ props: Record<string, unknown> }> }).content;
  expect(nodes[0]!.props['html']).toBe('<p>Hi</p>');
  const children = nodes[1]!.props['children'] as Array<{ props: Record<string, unknown> }>;
  expect(children[0]!.props['text']).toBe('Acme Ltd\n<span>Street 1</span>');
  expect(JSON.stringify(tree)).not.toContain('onerror');
  expect(JSON.stringify(tree)).not.toContain('onmouseover');
}

/**
 * Issue #2474 — the writes run as Commands. This suite is about what a write
 * stores, not about its audit entry, so the Command runs straight on the
 * suite's own EntityManager.
 */
function directCommandBus(em: EntityManager): Pick<CommandBus, 'run'> {
  return { run: async <T>(command: Command<T>) => (await command.run({ em } as never)).result };
}

function fakeEm(rows: Map<unknown, unknown>): EntityManager {
  const em = {
    findOne: async (entity: unknown) => rows.get(entity) ?? null,
    find: async () => [],
    create: (_entity: unknown, data: Record<string, unknown>) => ({ ...data }),
    flush: async () => undefined,
  };
  return em as unknown as EntityManager;
}

describe.each([
  {
    name: 'EmailBlockService.setContent',
    entity: EmailBlock,
    build: (em: EntityManager) => new EmailBlockService(() => em, directCommandBus(em)),
  },
  {
    name: 'EmailTemplateService.setContent',
    entity: EmailTemplate,
    build: (em: EntityManager) => new EmailTemplateService(() => em, directCommandBus(em)),
  },
])('$name stores rich text and footer text cleaned', ({ entity, build }) => {
  it('stores the cleaned markup and answers with it', async () => {
    const row = {
      id: ROW_ID,
      code: 'promo',
      name: 'Promo',
      description: null,
      isSystem: false,
      active: true,
      languages: ['en-US'],
      version: 1,
      content: { schema_version: 1, languages: {} } as Record<string, unknown>,
    };
    const detail = await build(fakeEm(new Map([[entity, row]]))).setContent(ROW_ID, 'en-US', {
      content: content(),
      expectedVersion: 1,
    });
    expectCleaned((row.content['languages'] as Record<string, unknown>)['en-US']);
    expectCleaned(detail.content['en-US']);
  });
});

describe('TransactionalEmailService.saveContent stores rich text and footer text cleaned', () => {
  const email = {
    id: ROW_ID,
    code: 'order_confirmation',
    ownerModule: 'orders',
    languages: ['en-US'],
    defaultSubject: { 'en-US': 'Order' },
    defaultContent: { schema_version: 1, languages: {} },
    variables: [],
    active: true,
  };

  const service = (em: EntityManager) =>
    new TransactionalEmailService({
      emFactory: () => em,
      contentResolver: {} as unknown as ContentResolver,
      branding: {} as unknown as BrandingService,
      embeds: {} as unknown as EmbedResolver,
      defaults: new EmailDefaultsRegistry(),
      commandBus: directCommandBus(em),
    });

  it('a new body', async () => {
    const saved = await service(fakeEm(new Map<unknown, unknown>([[TransactionalEmail, email]]))).saveContent(
      'order_confirmation',
      { salesChannelId: null, language: 'en-US' },
      { subject: 'Order', content: content() as never },
    );
    expectCleaned(saved.content);
  });

  it('an existing body', async () => {
    const stored = { emailId: ROW_ID, salesChannelId: null, language: 'en-US', subject: 'Old', content: {}, version: 1 };
    const rows = new Map<unknown, unknown>([
      [TransactionalEmail, email],
      [TransactionalEmailContent, stored],
    ]);
    await service(fakeEm(rows)).saveContent(
      'order_confirmation',
      { salesChannelId: null, language: 'en-US' },
      { subject: 'Order', content: content() as never, expectedVersion: 1 },
    );
    expectCleaned(stored.content);
  });
});
