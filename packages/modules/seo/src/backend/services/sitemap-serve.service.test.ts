import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { PlatformLogger } from '@endora-commerce/platform/kernel';
import type { SitemapChannelContext, SitemapChannels } from './sitemap-channels.js';
import { SitemapServeService } from './sitemap-serve.service.js';

/**
 * `specs/217-sitemap-index/spec.md` FR-065 as ruled on 2026-12-25 — the host check an operator
 * reads on the SEO › Sitemap card. A mismatch is reported first, for mixed traffic; it clears once
 * a matching request has been seen and no mismatch for one hour; and a mismatch recorded while
 * another storefront host was configured is never reported against the present one.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const at = (msAgo: number) => new Date(NOW - msAgo);

interface HostRow {
  readonly mismatch_host?: string | null;
  readonly mismatch_at?: Date | null;
  readonly mismatch_configured_host?: string | null;
  readonly match_at?: Date | null;
}

function context(origin = 'https://shop.example.com'): SitemapChannelContext {
  return {
    channel: { id: 'ch-retail', code: 'retail' },
    name: { 'en-US': 'Retail' },
    advertised: 'closed',
    address: { url: origin, source: 'setting' },
    origin,
    scopeSignature: '',
  } as unknown as SitemapChannelContext;
}

function serve(row: HostRow | null, origin?: string) {
  const writes: Array<{ sql: string; params: unknown[] }> = [];
  const em = {
    execute: vi.fn(async (sql: string, params: unknown[] = []) => {
      if (/from sitemap_channel_state s left join sitemap_channel_host_check/.test(sql)) {
        return row === null
          ? []
          : [
              {
                served_generation: null,
                status: 'idle',
                last_built_at: null,
                last_failed_at: null,
                last_error: null,
                last_failure_code: null,
                last_failure_type: null,
                last_failure_module: null,
                mismatch_host: null,
                mismatch_at: null,
                mismatch_configured_host: null,
                match_at: null,
                ...row,
              },
            ];
      }
      if (/^\s*insert/.test(sql)) writes.push({ sql, params });
      return [];
    }),
  } as unknown as EntityManager;
  const ctx = context(origin);
  const channels = {
    describeByCode: vi.fn(async () => ctx),
    describeById: vi.fn(async () => ctx),
    listActive: vi.fn(async () => [ctx.channel]),
    describe: vi.fn(async () => ctx),
  } as unknown as SitemapChannels;
  const service = new SitemapServeService({
    emFactory: () => em,
    channels,
    build: { renderPages: vi.fn() } as never,
    work: { queued: true, ensureFresh: vi.fn(), requestFirstBuild: vi.fn(), requestGeneration: vi.fn() } as never,
    isPresent: () => true,
    log: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as PlatformLogger,
    now: () => NOW,
  });
  return { service, writes };
}

const stateOf = async (row: HostRow | null, origin?: string) => (await serve(row, origin).service.status('retail')).hostCheck.state;
const CONFIGURED = 'shop.example.com';

describe('SitemapServeService host check (FR-065)', () => {
  it('stays mismatch when a match follows a mismatch within the hour', async () => {
    expect(
      await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(40 * MINUTE), mismatch_configured_host: CONFIGURED, match_at: at(10 * MINUTE) }),
    ).toBe('mismatch');
  });

  it('is ok once a match has been seen and no mismatch for an hour or more', async () => {
    expect(
      await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(HOUR), mismatch_configured_host: CONFIGURED, match_at: at(MINUTE) }),
    ).toBe('ok');
    // The walk: mismatch at 22:00, match at 06:47 the next morning, read at 06:50.
    expect(
      await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(8 * HOUR + 50 * MINUTE), mismatch_configured_host: CONFIGURED, match_at: at(3 * MINUTE) }),
    ).toBe('ok');
  });

  it('stays mismatch under mixed traffic: some requests on the right host, some on a wrong one', async () => {
    // Both are refreshed every minute; whichever was written last, the mismatch is recent.
    expect(
      await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(2 * MINUTE), mismatch_configured_host: CONFIGURED, match_at: at(MINUTE) }),
    ).toBe('mismatch');
    expect(
      await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(MINUTE), mismatch_configured_host: CONFIGURED, match_at: at(2 * MINUTE) }),
    ).toBe('mismatch');
  });

  it('stays mismatch when the last request seen, over an hour ago, was on another host', async () => {
    expect(
      await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(3 * HOUR), mismatch_configured_host: CONFIGURED, match_at: at(4 * HOUR) }),
    ).toBe('mismatch');
    expect(await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(3 * HOUR), mismatch_configured_host: CONFIGURED, match_at: null })).toBe('mismatch');
  });

  it('does not report a mismatch recorded while another storefront host was configured', async () => {
    const old = { mismatch_host: 'internal:3000', mismatch_at: at(5 * MINUTE), mismatch_configured_host: 'old.example.com' };
    expect(await stateOf({ ...old, match_at: at(MINUTE) })).toBe('ok');
    expect(await stateOf({ ...old, match_at: null })).toBe('unchecked');
    // The same row is still a mismatch for a channel whose configured host is the old one.
    expect(await stateOf({ ...old, match_at: at(MINUTE) }, 'https://old.example.com')).toBe('mismatch');
  });

  it('compares the configured host as a request host is compared: default port and trailing dot aside', async () => {
    expect(
      await stateOf(
        { mismatch_host: 'internal:3000', mismatch_at: at(5 * MINUTE), mismatch_configured_host: 'shop.example.com:443', match_at: at(MINUTE) },
        'https://shop.example.com',
      ),
    ).toBe('mismatch');
  });

  it('keeps reporting a mismatch recorded before the configured host was kept with it', async () => {
    expect(await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(5 * MINUTE), mismatch_configured_host: null, match_at: at(MINUTE) })).toBe('mismatch');
  });

  describe('the 24-hour window still holds', () => {
    it('reports a mismatch with no later match for up to 24 hours, then nothing checked', async () => {
      const row = { mismatch_host: 'internal:3000', mismatch_configured_host: CONFIGURED, match_at: null };
      expect(await stateOf({ ...row, mismatch_at: at(24 * HOUR - MINUTE) })).toBe('mismatch');
      expect(await stateOf({ ...row, mismatch_at: at(24 * HOUR + 1_000) })).toBe('unchecked');
    });

    it('is ok on a recent match once the mismatch is over a day old', async () => {
      expect(
        await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(24 * HOUR + 1_000), mismatch_configured_host: CONFIGURED, match_at: at(30 * HOUR) }),
      ).toBe('unchecked');
      expect(
        await stateOf({ mismatch_host: 'internal:3000', mismatch_at: at(24 * HOUR + 1_000), mismatch_configured_host: CONFIGURED, match_at: at(MINUTE) }),
      ).toBe('ok');
    });

    it('is ok on a match of the last 24 hours, and unchecked after it or with nothing seen', async () => {
      expect(await stateOf({ match_at: at(23 * HOUR) })).toBe('ok');
      expect(await stateOf({ match_at: at(24 * HOUR + 1_000) })).toBe('unchecked');
      expect(await stateOf(null)).toBe('unchecked');
    });
  });

  it('records the configured host beside a mismatch', async () => {
    const { service, writes } = serve(null);
    await service.manifest('ch-retail', { paths: [], requestHost: 'internal:3000' });
    const mismatch = writes.find((write) => write.sql.includes('mismatch_host'));
    expect(mismatch?.sql).toContain('mismatch_configured_host');
    expect(mismatch?.params).toEqual(['ch-retail', 'internal:3000', CONFIGURED]);
  });
});
