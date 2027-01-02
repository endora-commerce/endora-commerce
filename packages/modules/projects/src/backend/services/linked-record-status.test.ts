import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpportunityReadPort, OrderReadPort, QuoteRequestReadPort } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { createLinkedRecordStatusNames } from './linked-record-status.js';

/**
 * Issue #455 — a linked record's status is shown by the name its owner gives
 * it in the reader's language, never as the raw code, and each owner is asked
 * through its own published read port.
 */
function names(
  overrides: {
    orders?: Partial<OrderReadPort>;
    quoteRequests?: Partial<QuoteRequestReadPort>;
    opportunities?: Partial<OpportunityReadPort>;
  } = {},
) {
  const orders = {
    findStatusDefinition: vi.fn(async (code: string) =>
      code === 'new' ? { code: 'new', name: { en: 'New', pl: 'Nowe' }, defaultName: 'New order', isTerminal: false } : null,
    ),
    ...overrides.orders,
  };
  const quoteRequests = {
    statusName: vi.fn(async (status: string, language: string) => `${language}:${status}`),
    ...overrides.quoteRequests,
  };
  const opportunities = {
    statusName: vi.fn(async (code: string, language: string) => `${language}:${code}`),
    ...overrides.opportunities,
  };
  const subject = createLinkedRecordStatusNames({
    orders: orders as unknown as OrderReadPort,
    quoteRequests: quoteRequests as unknown as QuoteRequestReadPort,
    opportunities: opportunities as unknown as OpportunityReadPort,
  });
  return { subject, orders, quoteRequests, opportunities };
}

describe('linked record status names (issue #455)', () => {
  it('names an Order status as `orders` configures it, in the reader’s language', async () => {
    const { subject, orders } = names();
    expect(await subject.nameOf('order', 'new', 'pl')).toBe('Nowe');
    expect(await subject.nameOf('order', 'new', 'en')).toBe('New');
    expect(orders.findStatusDefinition).toHaveBeenCalledWith('new');
  });

  it('falls back to a regional name, then the default name, then the code', async () => {
    const { subject } = names({
      orders: {
        findStatusDefinition: vi.fn(async (code: string) =>
          code === 'regional'
            ? { code, name: { 'pl-PL': 'Regionalna' }, defaultName: 'Regional', isTerminal: false }
            : code === 'defaulted'
              ? { code, name: {}, defaultName: 'Defaulted', isTerminal: false }
              : null,
        ),
      },
    });
    expect(await subject.nameOf('order', 'regional', 'pl')).toBe('Regionalna');
    expect(await subject.nameOf('order', 'defaulted', 'pl')).toBe('Defaulted');
    expect(await subject.nameOf('order', 'gone', 'pl')).toBe('gone');
  });

  it('asks `quote_requests` and `crm` for their own names of their statuses', async () => {
    const { subject, quoteRequests, opportunities } = names();
    expect(await subject.nameOf('quote_request', 'Pending', 'pl')).toBe('pl:Pending');
    expect(quoteRequests.statusName).toHaveBeenCalledWith('Pending', 'pl');
    expect(await subject.nameOf('opportunity', 'proposal', 'en')).toBe('en:proposal');
    expect(opportunities.statusName).toHaveBeenCalledWith('proposal', 'en');
  });

  it('asks an owner once per status within one naming', async () => {
    const { subject, orders } = names();
    const many = await subject.namesOf(
      [
        { kind: 'order', status: 'new' },
        { kind: 'order', status: 'new' },
        { kind: 'quote_request', status: 'Pending' },
      ],
      'pl',
    );
    expect(many.get('order:new')).toBe('Nowe');
    expect(many.get('quote_request:Pending')).toBe('pl:Pending');
    expect(orders.findStatusDefinition).toHaveBeenCalledTimes(1);
  });
});

/**
 * Issue #2557 — every language enabled on the Languages screen is a
 * translation language, and a linked record's status is named in it: an
 * Order status by the operator's own wording (`pickOperatorText` — exact, same
 * primary, the record's default, English, then the code), a Quote Request's
 * and an Opportunity's by their owners in that same language.
 */
describe('linked record status names in an enabled language (issue #2557)', () => {
  let unregister: (() => void) | null = null;

  afterEach(() => {
    unregister?.();
    unregister = null;
  });

  function enableGerman(): void {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  }

  it('names order, quote and opportunity statuses in German', async () => {
    enableGerman();
    const { subject, quoteRequests, opportunities } = names({
      orders: {
        findStatusDefinition: vi.fn(async (code: string) => ({
          code,
          name: { en: 'New', pl: 'Nowe', de: 'Neu' },
          defaultName: 'New order',
          isTerminal: false,
        })),
      },
    });
    expect(await subject.nameOf('order', 'new', 'de')).toBe('Neu');
    expect(await subject.nameOf('quote_request', 'Pending', 'de')).toBe('de:Pending');
    expect(quoteRequests.statusName).toHaveBeenCalledWith('Pending', 'de');
    expect(await subject.nameOf('opportunity', 'proposal', 'de')).toBe('de:proposal');
    expect(opportunities.statusName).toHaveBeenCalledWith('proposal', 'de');

    const many = await subject.namesOf(
      [
        { kind: 'order', status: 'new' },
        { kind: 'quote_request', status: 'Pending' },
        { kind: 'opportunity', status: 'proposal' },
      ],
      'de',
    );
    expect(Object.fromEntries(many)).toEqual({
      'order:new': 'Neu',
      'quote_request:Pending': 'de:Pending',
      'opportunity:proposal': 'de:proposal',
    });
  });

  it('answers a `de` reader with a name stored under `de-DE`', async () => {
    enableGerman();
    const { subject } = names({
      orders: {
        findStatusDefinition: vi.fn(async (code: string) => ({
          code,
          name: { en: 'Shipped', 'de-DE': 'Versandt' },
          defaultName: 'Shipped order',
          isTerminal: false,
        })),
      },
    });
    expect(await subject.nameOf('order', 'shipped', 'de')).toBe('Versandt');
  });

  it('puts the default name before English, and English before the code', async () => {
    enableGerman();
    const { subject } = names({
      orders: {
        findStatusDefinition: vi.fn(async (code: string) =>
          code === 'defaulted'
            ? { code, name: { en: 'Defaulted in English' }, defaultName: 'Standard', isTerminal: false }
            : code === 'english'
              ? { code, name: { en: 'In English', pl: 'Po polsku' }, defaultName: '', isTerminal: false }
              : code === 'blank'
                ? { code, name: { de: '   ' }, defaultName: '', isTerminal: false }
                : null,
        ),
      },
    });
    expect(await subject.nameOf('order', 'defaulted', 'de')).toBe('Standard');
    expect(await subject.nameOf('order', 'english', 'de')).toBe('In English');
    expect(await subject.nameOf('order', 'blank', 'de')).toBe('blank');
    expect(await subject.nameOf('order', 'gone', 'de')).toBe('gone');
  });
});
