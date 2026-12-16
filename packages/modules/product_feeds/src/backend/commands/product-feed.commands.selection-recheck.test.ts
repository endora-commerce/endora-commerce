import { LockMode } from '@mikro-orm/core';
import { describe, expect, it, vi } from 'vitest';
import type { CommandContext } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { ProductFeed } from '../entities/product-feed.entity.js';
import { createProductFeedSelectionWriteGuard } from '../product-visibility-refusal.js';
import { makeUpdateFeedCommand } from './product-feed.commands.js';

/**
 * `specs/202-product-visibility-rules/` T190 (D32, FR-110, TM-22; maintainer ruling 2026-12-15) —
 * the selection check inside the write. The pre-handler compares the body with the feed it read
 * before the transaction; the update command re-checks the row it loads under a row lock, so a body
 * that is unchanged against the pre-handler's read but changed against the stored row (another
 * administrator's edit landed in between) is still refused, with nothing written. Without a guard
 * (an unrestricted administrator, the module off, system scope) the command is today's: same reads,
 * no lock (SC-003).
 */

const FEED = '11111111-1111-4111-8111-111111111111';
const ADMIN_USER = '33333333-3333-4333-8333-333333333333';

/** The row as another administrator's edit left it: currency EUR. */
function storedRow(): ProductFeed {
  return Object.assign(Object.create(ProductFeed.prototype) as ProductFeed, {
    id: FEED,
    name: 'Feed',
    slug: 'feed',
    feedTemplateId: '55555555-5555-4555-8555-555555555555',
    salesChannelId: '44444444-4444-4444-8444-444444444444',
    languageCode: 'pl',
    currencyCode: 'EUR',
    priceListId: null,
    pricePresentation: 'gross',
    taxCountry: 'PL',
    selectionRule: { kind: 'all' },
    scheduleCron: null,
    scheduleTimezone: null,
    enabled: true,
    tokenPrefix: null,
    version: 3,
  });
}

function fakeEm(row: ProductFeed | null) {
  const findOne = vi.fn(async () => row);
  const flush = vi.fn(async () => undefined);
  const persist = vi.fn(() => ({ flush }));
  const em = { findOne, persist } as unknown as CommandContext['em'];
  return { em, findOne, persist, flush };
}

const ctxFor = (em: CommandContext['em']) => ({ em }) as unknown as CommandContext;

function guard() {
  const warn = vi.fn();
  return { warn, guard: createProductFeedSelectionWriteGuard({ adminUserId: ADMIN_USER, log: { warn } }) };
}

describe('makeUpdateFeedCommand — the selection re-check inside the write (T190, D32, FR-110)', () => {
  it('restricted: the old value re-sent is refused against the locked row although the pre-handler passed it', async () => {
    const { em, findOne, persist, flush } = fakeEm(storedRow());
    const { warn, guard: selectionGuard } = guard();
    // The restricted administrator re-sends PLN: what the pre-handler read before the other edit.
    const command = makeUpdateFeedCommand(FEED, { currencyCode: 'PLN', name: 'Renamed' }, {
      guard: selectionGuard,
      sent: { currencyCode: 'PLN', name: 'Renamed' },
    });
    const error = await command.run(ctxFor(em)).then(
      () => null,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(HttpError);
    expect(error).toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
      message:
        'Your role has limited product visibility, so it cannot change which products or prices a product feed holds. Ask an administrator with full product visibility.',
      details: { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_product_feed_selection_update' },
    });
    expect((error as HttpError).details).toEqual({
      reason: 'product_visibility_restricted',
      code: 'product_visibility_restricted_product_feed_selection_update',
    });
    // Loaded under a row lock, refreshed from the database: the check reads the stored row.
    expect(findOne).toHaveBeenCalledWith(ProductFeed, { id: FEED }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
    expect(persist).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      { adminUserId: ADMIN_USER, action: 'product_feed.selection_update', reason: 'product_visibility_restricted' },
      'product_feed.selection_update refused: the administrator has restricted product visibility',
    );
  });

  it('restricted: the stored values re-sent (in the write’s spelling) and a rename are written', async () => {
    const row = storedRow();
    const { em, findOne, flush } = fakeEm(row);
    const { warn, guard: selectionGuard } = guard();
    const sent = { name: 'Renamed', currencyCode: 'eur', taxCountry: 'pl', selectionRule: { kind: 'all' } };
    const command = makeUpdateFeedCommand(FEED, { name: 'Renamed', currencyCode: 'EUR', taxCountry: 'PL' }, { guard: selectionGuard, sent });
    const out = await command.run(ctxFor(em));
    expect(out.result.name).toBe('Renamed');
    expect(out.result.version).toBe(4);
    expect(flush).toHaveBeenCalledTimes(1);
    expect(findOne).toHaveBeenCalledWith(ProductFeed, { id: FEED }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
    expect(warn).not.toHaveBeenCalled();
  });

  it('restricted: the audit before-state is read under the same lock', async () => {
    const { em, findOne } = fakeEm(storedRow());
    const command = makeUpdateFeedCommand(FEED, { name: 'Renamed' }, { guard: guard().guard, sent: { name: 'Renamed' } });
    await command.capture!(ctxFor(em));
    expect(findOne).toHaveBeenCalledWith(ProductFeed, { id: FEED }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
  });

  it('restricted: a feed that does not exist is 404, as today', async () => {
    const { em } = fakeEm(null);
    const command = makeUpdateFeedCommand(FEED, { currencyCode: 'PLN' }, { guard: guard().guard, sent: { currencyCode: 'PLN' } });
    await expect(command.run(ctxFor(em))).rejects.toMatchObject({ statusCode: 404 });
  });

  it('unrestricted (no guard): a selection change is written, read without a lock as today (SC-003)', async () => {
    const { em, findOne, flush } = fakeEm(storedRow());
    const command = makeUpdateFeedCommand(FEED, { currencyCode: 'PLN' });
    await command.capture!(ctxFor(em));
    const out = await command.run(ctxFor(em));
    expect(out.result.currencyCode).toBe('PLN');
    expect(flush).toHaveBeenCalledTimes(1);
    expect(findOne.mock.calls).toEqual([
      [ProductFeed, { id: FEED }],
      [ProductFeed, { id: FEED }],
    ]);
  });
});
