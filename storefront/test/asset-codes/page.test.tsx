import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ASSET_CODE_UNAVAILABLE_REQUEST_HEADER } from '../../lib/asset-codes/headers';

/** The page of a printed QR code that leads to no file (`specs/225-asset-qr-codes/` FR-005). */

const requestHeaders = new Map<string, string>();
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null }),
}));
const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
vi.mock('next/navigation', () => ({ notFound: () => notFound() }));
let locale = 'en-US';
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => ({ locale }) }));

const page = await import('../../app/q/page');

beforeEach(() => {
  requestHeaders.clear();
  locale = 'en-US';
});

describe('the "not available" page', () => {
  it.each([
    ['en-US', 'This document is not available'],
    ['pl-PL', 'Dokument jest niedostępny'],
  ])('is in the language of the shop: %s', async (language, heading) => {
    locale = language;
    requestHeaders.set(ASSET_CODE_UNAVAILABLE_REQUEST_HEADER, '1');
    expect(renderToString(await page.default())).toContain(heading);
    expect(await page.generateMetadata()).toEqual({ title: heading, robots: { index: false, follow: false } });
  });

  it('asked for directly is the ordinary not-found', async () => {
    await expect(page.default()).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
