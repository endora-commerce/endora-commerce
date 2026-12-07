import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { composeApp } from '../../../src/composition.js';
import { deploymentRoot } from '../../../src/overlay/overlay-roots.js';

/**
 * The production root refuses to boot on a placeholder or short key.
 *
 * The rule is unit-tested in `packages/platform/src/kernel/production-secrets.test.ts`.
 * What this file proves is that it is wired into the root the platform runs,
 * over the shipped modules' manifests and before the database is opened, so
 * `src/index.ts` and `src/worker.ts` inherit the refusal — as
 * `public-api-base-url-boot.test.ts` does for the public origin, and for the
 * same reason nothing is booted here.
 */

const STRONG = 'b4f1c0d2e3a49587b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3';
const NAMES = [
  'NODE_ENV',
  'PUBLIC_API_BASE_URL',
  'SESSION_COOKIE_SECRET',
  'NEWSLETTER_TOKEN_SECRET',
  'REVALIDATE_SECRET',
  'ASSETS_LIBRARY_HMAC_KEY',
] as const;

describe('composeApp refuses a production boot on a weak key', () => {
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of NAMES) saved.set(name, process.env[name]);
    process.env['NODE_ENV'] = 'production';
    process.env['PUBLIC_API_BASE_URL'] = 'https://api.example.com';
    process.env['SESSION_COOKIE_SECRET'] = STRONG;
    process.env['NEWSLETTER_TOKEN_SECRET'] = STRONG;
    delete process.env['REVALIDATE_SECRET'];
    delete process.env['ASSETS_LIBRARY_HMAC_KEY'];
  });

  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    saved.clear();
  });

  it('refuses the placeholder the production env example carries', async () => {
    process.env['SESSION_COOKIE_SECRET'] = 'change-me-hex-32';
    process.env['REVALIDATE_SECRET'] = 'change-me-hex-32';
    await expect(composeApp({ deploymentRoot: deploymentRoot() })).rejects.toThrow(
      /NODE_ENV=production[\s\S]*SESSION_COOKIE_SECRET[\s\S]*REVALIDATE_SECRET/,
    );
  });

  it('refuses a production boot without a newsletter key of its own', async () => {
    delete process.env['NEWSLETTER_TOKEN_SECRET'];
    await expect(composeApp({ deploymentRoot: deploymentRoot() })).rejects.toThrow(/NEWSLETTER_TOKEN_SECRET is not set/);
  });

  it('checks a key a shipped module declares', async () => {
    process.env['ASSETS_LIBRARY_HMAC_KEY'] = 'short';
    await expect(composeApp({ deploymentRoot: deploymentRoot() })).rejects.toThrow(/ASSETS_LIBRARY_HMAC_KEY/);
  });
});
