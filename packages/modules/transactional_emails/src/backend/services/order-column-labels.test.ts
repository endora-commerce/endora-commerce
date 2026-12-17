// Issue #2457 — the column headers of the order summary table follow every
// enabled language: they are the `core` bundle's, resolved in the message's
// language and on the message's sales channel, and the code tier answers when
// no translator is wired.

import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminI18nTranslatePort, TranslateOptions } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { TransactionalEmail } from '../entities/transactional-email.entity.js';
import type { BrandingService } from './branding.service.js';
import type { ContentResolver } from './content-resolver.js';
import { EmailDefaultsRegistry } from './email-defaults-registry.js';
import type { EmbedResolver } from './embed-resolver.js';
import { TransactionalEmailService } from './transactional-email.service.js';

let unregister: (() => void) | undefined;

beforeEach(() => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
});

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const GERMAN: Record<string, string> = {
  'core.emailComponents.orderSummary.column.sku': 'Art.-Nr.',
  'core.emailComponents.orderSummary.column.item': 'Artikel',
  'core.emailComponents.orderSummary.column.qty': 'Menge',
  'core.emailComponents.orderSummary.column.price': 'Preis',
};

interface Call {
  moduleId: string;
  key: string;
  language: string;
  options: TranslateOptions | undefined;
}

function translatorAnsweringGerman(calls: Call[]): AdminI18nTranslatePort {
  return {
    translatePlural: async () => {
      throw new Error('translatePlural is not used here');
    },
    translateRich: async () => {
      throw new Error('translateRich is not used here');
    },
    translate: async (moduleId, key, language, _params, options) => {
      calls.push({ moduleId, key, language, options });
      return (language === 'de' ? GERMAN[`${moduleId}.${key}`] : undefined) ?? `${moduleId}.${key}`;
    },
  };
}

const ORDER_SUMMARY = {
  root: { props: {} },
  content: [
    {
      type: 'orders.EmailOrderSummary',
      props: {
        id: 's-1',
        title: 'Order',
        showSku: true,
        showName: true,
        showQuantity: true,
        showPrice: true,
        showTotals: false,
      },
    },
  ],
  zones: {},
};

const row = {
  id: 'e-1',
  code: 'order_confirmation',
  name: 'Order confirmation',
  ownerModule: 'orders',
  description: null,
  groupCode: 'orders',
  variables: [],
  languages: ['en-US', 'pl-PL'],
  defaultSubject: {},
  defaultContent: {},
  active: true,
  createdAt: new Date(),
  updatedAt: new Date(),
} as unknown as TransactionalEmail;

function serviceWith(
  translator: AdminI18nTranslatePort | null,
  sent: Array<{ html?: string }>,
): TransactionalEmailService {
  const em = { findOne: async () => row, count: async () => 0 } as unknown as EntityManager;
  const contentResolver = {
    resolve: async (_em: unknown, _email: unknown, opts: { language: string }) => ({
      subject: 'Order',
      content: ORDER_SUMMARY,
      source: 'default',
      version: null,
      language: opts.language,
    }),
  } as unknown as ContentResolver;
  return new TransactionalEmailService({
    emFactory: () => em,
    contentResolver,
    branding: { resolve: async () => ({ logoUrl: '', accentColor: '#000000' }) } as unknown as BrandingService,
    embeds: { resolve: async () => ({ blocks: {}, templates: {} }) } as unknown as EmbedResolver,
    defaults: new EmailDefaultsRegistry(),
    // Issue #2474 — this suite writes nothing, so a Command reaching the bus is a defect.
    commandBus: { run: () => Promise.reject(new Error('no write in this suite')) },
    mailer: {
      send: async (message: { html?: string }) => {
        sent.push(message);
        return { status: 'sent' };
      },
    } as never,
    ...(translator ? { translator } : {}),
  });
}

function headers(html: string): string[] {
  return [...html.matchAll(/<th [^>]*>([^<]*)<\/th>/g)].map((m) => m[1] ?? '');
}

async function send(service: TransactionalEmailService, language: string, salesChannelId: string | null) {
  await service.send({
    code: 'order_confirmation',
    to: 'b@example.com',
    messageId: 'order_confirmation:o-1',
    salesChannelId,
    language,
    variables: {},
  } as never);
}

describe('transactional_emails — order summary headers in enabled languages (issue #2457)', () => {
  it('sends a German order summary with German headers', async () => {
    const sent: Array<{ html?: string }> = [];
    await send(serviceWith(translatorAnsweringGerman([]), sent), 'de-DE', 'ch-de');
    expect(headers(sent[0]?.html ?? '')).toEqual(['Art.-Nr.', 'Artikel', 'Menge', 'Preis']);
  });

  it('asks the core bundle in the enabled primary language on the message channel', async () => {
    const calls: Call[] = [];
    await send(serviceWith(translatorAnsweringGerman(calls), []), 'de-AT', 'ch-at');
    const core = calls.filter((c) => c.key.startsWith('emailComponents.orderSummary.column.'));
    expect(core.map((c) => c.key).sort()).toEqual([
      'emailComponents.orderSummary.column.item',
      'emailComponents.orderSummary.column.price',
      'emailComponents.orderSummary.column.qty',
      'emailComponents.orderSummary.column.sku',
    ]);
    for (const call of core) {
      expect(call.moduleId).toBe('core');
      expect(call.language).toBe('de');
      expect(call.options).toEqual({ channel: 'ch-at' });
    }
  });

  it('previews a German order summary with German headers', async () => {
    const out = await serviceWith(translatorAnsweringGerman([]), []).preview('order_confirmation', {
      salesChannelId: null,
      language: 'de-DE',
    });
    expect(headers(out.html)).toEqual(['Art.-Nr.', 'Artikel', 'Menge', 'Preis']);
  });

  it('keeps the code tier when the translator throws', async () => {
    const sent: Array<{ html?: string }> = [];
    const throwing: AdminI18nTranslatePort = {
      ...translatorAnsweringGerman([]),
      translate: async () => {
        throw new Error('bundle unreachable');
      },
    };
    await send(serviceWith(throwing, sent), 'pl-PL', 'ch-pl');
    expect(headers(sent[0]?.html ?? '')).toEqual(['SKU', 'Produkt', 'Ilość', 'Cena']);
  });

  it('renders the same message as before with no translator', async () => {
    const sentDe: Array<{ html?: string }> = [];
    const sentPl: Array<{ html?: string }> = [];
    await send(serviceWith(null, sentDe), 'de-DE', 'ch-de');
    await send(serviceWith(null, sentPl), 'pl-PL', 'ch-pl');
    expect(headers(sentDe[0]?.html ?? '')).toEqual(['SKU', 'Item', 'Qty', 'Price']);
    expect(headers(sentPl[0]?.html ?? '')).toEqual(['SKU', 'Produkt', 'Ilość', 'Cena']);
  });
});
