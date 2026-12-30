import { readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Metadata } from 'next';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #3797 — every page names itself and the shop, in the page's language.
 *
 * The population is the route tree: a page added without a title fails here, instead of showing the
 * layout's title, which is the home page's. Every page's own metadata is run, with a visitor who is
 * not signed in and a backend that answers nothing, so this is also what a title falls back to.
 */
const APP = fileURLToPath(new URL('../../app', import.meta.url));
const SHOP = 'Acme Tools';

let locale = 'en-US';
let shopName = SHOP;
let anonymousAccess = true;

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    anonymousAccess,
    salesChannelName: 'Acme Trade',
    urlState: { languages: [], aliases: [], current: locale },
    storefrontOrigin: null,
    timeZone: 'UTC',
  }),
}));
vi.mock('../../lib/api/shop', () => ({ getShopInfo: async () => ({ name: shopName }) }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));

/** The home page shows the layout's title, the shop's name. */
const LAYOUT_TITLE = new Set(['page.tsx']);
/** Shown while the backend is down: nothing can be asked for the shop's name. */
const WITHOUT_SHOP = new Set(['service-unavailable/page.tsx']);

/** Titled by what they show; with the backend down they say it was not found, and are `noindex` only then. */
const DATA_TITLED = new Set([
  '(catalog)/c/[slug]/[landing]/page.tsx',
  '(catalog)/c/[slug]/page.tsx',
  '(catalog)/p/[slug]/page.tsx',
  '(content)/[...slug]/page.tsx',
  'blog/[[...slug]]/page.tsx',
]);

function pageFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return pageFiles(full);
    return entry.name === 'page.tsx' ? [relative(APP, full)] : [];
  });
}

interface PageModule {
  metadata?: Metadata;
  generateMetadata?: (props: unknown) => Promise<Metadata>;
}

/** One value per segment; a catch-all takes a list. */
function sampleParams(file: string): Record<string, string | string[]> {
  return Object.fromEntries(
    [...file.matchAll(/\[+(\.\.\.)?([^\]]+)\]/g)].map(([, rest, name]) => [name as string, rest ? ['sample'] : 'sample']),
  );
}

async function metadataOf(file: string): Promise<Metadata> {
  const page = (await import(join(APP, file))) as PageModule;
  if (page.generateMetadata === undefined) return page.metadata ?? {};
  return page.generateMetadata({ params: Promise.resolve(sampleParams(file)), searchParams: Promise.resolve({}) });
}

const isPrivate = (metadata: Metadata): boolean =>
  typeof metadata.robots === 'object' && metadata.robots !== null && metadata.robots.index === false;

const PAGES = pageFiles(APP).sort();

beforeEach(() => {
  locale = 'en-US';
  shopName = SHOP;
  anonymousAccess = true;
  vi.stubGlobal('fetch', async () => new Response('{}', { status: 503 }));
});

describe('the title of every page (issue #3797)', () => {
  it('has the whole route tree to look at', () => {
    expect(PAGES.length).toBeGreaterThan(70);
  });

  it.each(PAGES.filter((file) => !LAYOUT_TITLE.has(file)))('%s names itself in both languages', async (file) => {
    const titles: string[] = [];
    for (const language of ['en-US', 'pl-PL']) {
      locale = language;
      // A page titled by its data has nothing to name while the backend is down; not found, it has.
      if (DATA_TITLED.has(file)) vi.stubGlobal('fetch', async () => new Response('{}', { status: 404 }));
      const metadata = await metadataOf(file);
      const { title } = metadata;
      expect(typeof title, `${file} has no title in ${language}`).toBe('string');
      expect(String(title).replace(SHOP, '').replace(/[\s·]/g, ''), `${file} names only the shop`).not.toBe('');
      expect(title).not.toMatch(/B2B Platform|\{\w+\}|undefined|null/);
      titles.push(String(title));
    }
    if (WITHOUT_SHOP.has(file)) return;
    locale = 'en-US';
    if (isPrivate(await metadataOf(file)) && !DATA_TITLED.has(file)) {
      for (const title of titles) expect(title).toMatch(new RegExp(` · ${SHOP}$`));
    }
  });
});
