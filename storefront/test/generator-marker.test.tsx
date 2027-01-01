import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The storefront names the platform it runs on (issue #2623): a
 * `<meta name="generator">` in every page's head and an `X-Powered-By`
 * response header, so technology-detection tools can recognise an Endora
 * Commerce shop. Nothing leaves the instance; the marker is read from the page.
 *
 * Neither carries a version, and one environment input turns both off.
 */

type Rule = { source: string; headers: Array<{ key: string; value: string }> };
type Config = {
  poweredByHeader?: boolean;
  env?: Record<string, string>;
  headers: () => Promise<Rule[]>;
};

const requestHeaders = new Map<string, string>();

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders.get(name.toLowerCase()) ?? null }),
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
}));
vi.mock('../app/globals.css', () => ({}));

async function freshConfig(): Promise<Config> {
  vi.resetModules();
  return ((await import('../next.config.js')) as { default: Config }).default;
}

async function catchAllHeaders(): Promise<Record<string, string>> {
  const rules = await (await freshConfig()).headers();
  return Object.fromEntries(
    (rules.find((r) => r.source === '/:path*')?.headers ?? []).map((h) => [h.key, h.value]),
  );
}

/** The root layout's metadata, through the branch that needs no backend. */
async function layoutMetadata(): Promise<Record<string, unknown>> {
  vi.resetModules();
  requestHeaders.clear();
  requestHeaders.set('x-backend-unreachable', '1');
  const { generateMetadata } = await import('../app/layout');
  return (await generateMetadata()) as Record<string, unknown>;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('generatorMarker', () => {
  it('names the platform when the input is unset, empty or anything but a switch-off word', async () => {
    const { generatorMarker } = await import('../lib/generator-marker.mjs');
    for (const value of [undefined, '', 'on', 'true', 'yes']) {
      expect(generatorMarker(value)).toBe('Endora Commerce');
    }
  });

  it('is off for off, false, 0 and no, in any case and with surrounding blanks', async () => {
    const { generatorMarker } = await import('../lib/generator-marker.mjs');
    for (const value of ['off', 'OFF', ' Off ', 'false', '0', 'no']) {
      expect(generatorMarker(value)).toBeNull();
    }
  });
});

describe('the X-Powered-By header', () => {
  it('names Endora Commerce by default, with no version', async () => {
    const headers = await catchAllHeaders();
    expect(headers['X-Powered-By']).toBe('Endora Commerce');
    expect(headers['X-Powered-By']).not.toMatch(/\d/);
  });

  it('keeps Next.js from sending its own', async () => {
    expect((await freshConfig()).poweredByHeader).toBe(false);
  });

  it('is not sent when the marker is switched off', async () => {
    vi.stubEnv('STOREFRONT_GENERATOR_MARKER', 'off');
    const headers = await catchAllHeaders();
    expect(headers).not.toHaveProperty('X-Powered-By');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it('passes the input to the pages as the build saw it, so the tag and the header agree', async () => {
    vi.stubEnv('STOREFRONT_GENERATOR_MARKER', 'off');
    expect((await freshConfig()).env).toMatchObject({ STOREFRONT_GENERATOR_MARKER: 'off' });
    vi.stubEnv('STOREFRONT_GENERATOR_MARKER', '');
    expect((await freshConfig()).env).toMatchObject({ STOREFRONT_GENERATOR_MARKER: '' });
  });
});

describe('the generator meta tag', () => {
  it('is in the root layout metadata by default, with no version', async () => {
    const metadata = await layoutMetadata();
    expect(metadata['generator']).toBe('Endora Commerce');
  });

  it('is left out when the marker is switched off', async () => {
    vi.stubEnv('STOREFRONT_GENERATOR_MARKER', 'off');
    const metadata = await layoutMetadata();
    // Next renders a null `generator` as no tag at all.
    expect(metadata['generator'] ?? null).toBeNull();
  });
});
