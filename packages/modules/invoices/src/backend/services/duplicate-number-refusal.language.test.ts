import { UniqueConstraintViolationException } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import { describe, expect, it } from 'vitest';
import type { HttpError } from '@endora-commerce/platform/http';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { refuseDuplicateInvoiceNumber } from './duplicate-number-refusal.js';
import { channelName } from './numbering-configuration.js';

/**
 * Issue #2602 — a refused issuance names the sales channel already holding the number in the
 * language the admin reads the response in: exact tag, same primary language, English, any
 * value, then the code.
 */

const HOLDER_CHANNEL = '00000000-0000-4000-8000-00000000c002';

function channel(name: Record<string, string>): SalesChannel {
  return { id: HOLDER_CHANNEL, code: 'b2b-de', name } as unknown as SalesChannel;
}

function duplicate(): UniqueConstraintViolationException {
  return new UniqueConstraintViolationException(Object.assign(new Error('duplicate key'), { constraint: 'invoices_number_unique' }));
}

async function refusal(name: Record<string, string>, language?: string): Promise<HttpError> {
  const em = {
    findOne: async (entity: unknown) =>
      entity === SalesChannel ? channel(name) : { number: 'FV/1', salesChannelId: HOLDER_CHANNEL },
  } as unknown as EntityManager;
  try {
    await refuseDuplicateInvoiceNumber({
      error: duplicate(),
      drawnNumber: 'FV/1',
      salesChannelId: '00000000-0000-4000-8000-00000000c001',
      emFactory: () => em,
      ...(language ? { language } : {}),
    });
  } catch (error) {
    return error as HttpError;
  }
  throw new Error('expected a refusal');
}

describe('channelName in the reader`s language (issue #2602)', () => {
  it('names a channel in German for a German reader', () => {
    expect(channelName(channel({ 'en-US': 'Wholesale', 'de-DE': 'Großhandel' }), 'de')).toBe('Großhandel');
  });

  it('shows a name in another language before the code', () => {
    expect(channelName(channel({ 'pl-PL': 'Hurt' }), 'de')).toBe('Hurt');
  });

  it('falls back to the code when no name is stored', () => {
    expect(channelName(channel({}), 'de')).toBe('b2b-de');
  });
});

describe('the duplicate-number refusal in the reader`s language (issue #2602)', () => {
  it('names the holding channel in German', async () => {
    const error = await refusal({ 'en-US': 'Wholesale', 'de-DE': 'Großhandel' }, 'de');
    expect((error.details as { channel: string }).channel).toBe('Großhandel');
  });

  it('keeps English without a language', async () => {
    const error = await refusal({ 'en-US': 'Wholesale', 'de-DE': 'Großhandel' });
    expect((error.details as { channel: string }).channel).toBe('Wholesale');
  });
});
