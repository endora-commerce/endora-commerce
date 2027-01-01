import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { LANGUAGE_NEUTRAL_SEGMENTS, RESERVED_TOP_LEVEL_SEGMENTS } from '../../app/reserved-segments';
import { isLanguageNeutral } from '../../lib/i18n/locale-path';
import { GONE_REQUEST_HEADER } from '../../lib/redirects/internal-headers';

/**
 * `specs/213-url-redirects/` T050 — `/gone`, the page a `410` rule answers with
 * (`contracts/storefront-map.md` §6; research R-13; review item 9).
 *
 * The middleware rewrites a `gone` decision to `/gone` with status `410`, stamping
 * `x-endora-gone: 1` on the request it hands on, and removes that header from every incoming
 * request. So the page renders its copy only behind the header; `/gone` asked for directly —
 * with the header sent by the visitor or not — is the ordinary not-found, with the module on or
 * off. Not indexed, translated (en, pl), reserved and language-neutral.
 */

const requestHeaders = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null }),
}));
const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
vi.mock('next/navigation', () => ({ notFound: () => notFound() }));

/**
 * The page language as the root layout stamps it on `<html lang>`: the path's language, else
 * the channel's default (feature 167). `null` stands for a context that cannot be read.
 */
let channelDefault: string | null = 'en-US';
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => {
    if (channelDefault === null) throw new Error('backend unreachable');
    return { locale: requestHeaders.get('x-storefront-language') ?? channelDefault };
  },
}));

const page = await import('../../app/gone/page');

beforeEach(() => {
  requestHeaders.clear();
  notFound.mockClear();
  channelDefault = 'en-US';
});

async function render(): Promise<string> {
  return renderToString(await page.default());
}

describe('/gone', () => {
  it('renders the translated copy behind the internal header — English', async () => {
    requestHeaders.set(GONE_REQUEST_HEADER, '1');
    requestHeaders.set('x-storefront-language', 'en-US');
    const html = await render();
    expect(html).toContain('This page no longer exists');
    expect(html).toContain('href="/"');
    expect(html).toContain('href="/search"');
  });

  it('renders the translated copy behind the internal header — Polish', async () => {
    requestHeaders.set(GONE_REQUEST_HEADER, '1');
    requestHeaders.set('x-storefront-language', 'pl-PL');
    requestHeaders.set('x-storefront-language-prefix', 'pl');
    const html = await render();
    expect(html).toContain('Ta strona już nie istnieje');
    expect(html).toContain('href="/pl"');
    expect(html).toContain('href="/pl/search"');
  });

  it('is in the language of the document when the address has no language prefix, whatever the browser sends', async () => {
    // A crawler sends no Accept-Language; the layout stamps the channel default on <html lang>.
    channelDefault = 'pl-PL';
    requestHeaders.set(GONE_REQUEST_HEADER, '1');
    expect(await render()).toContain('Ta strona już nie istnieje');
    expect((await page.generateMetadata()).title).toBe(
      `${(await import('../../lib/i18n/messages')).tForLocale('pl-PL')('content.gone.documentTitle')} · Industria`,
    );
    requestHeaders.set('accept-language', 'en-US,en;q=0.9');
    expect(await render()).toContain('Ta strona już nie istnieje');
  });

  it('falls back to the path and the browser when the page context cannot be read', async () => {
    channelDefault = null;
    requestHeaders.set(GONE_REQUEST_HEADER, '1');
    requestHeaders.set('accept-language', 'pl-PL,pl;q=0.9');
    expect(await render()).toContain('Ta strona już nie istnieje');
  });

  it('is not indexed', async () => {
    requestHeaders.set(GONE_REQUEST_HEADER, '1');
    const metadata = await page.generateMetadata();
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('is the ordinary not-found without the header', async () => {
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFound).toHaveBeenCalledTimes(1);
  });

  it('is the ordinary not-found for any other value of the header', async () => {
    requestHeaders.set(GONE_REQUEST_HEADER, 'true');
    await expect(render()).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('is reserved and language-neutral', () => {
    expect(RESERVED_TOP_LEVEL_SEGMENTS).toContain('gone');
    expect(LANGUAGE_NEUTRAL_SEGMENTS).toContain('gone');
    expect(isLanguageNeutral('/gone')).toBe(true);
  });
});
