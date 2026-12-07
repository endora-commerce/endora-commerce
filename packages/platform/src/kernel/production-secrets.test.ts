import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { EnvironmentInput } from '@endora-commerce/contracts';

import {
  assertProductionSecrets,
  assertStrongSecret,
  ProductionSecretsRefusedError,
  productionSecretInputs,
} from './production-secrets.js';

/**
 * A production process refuses to boot on a key it signs or encrypts with that
 * is a placeholder or too short to be one.
 *
 * Every example env file this repository ships carries `change-me…` lines, and
 * a copied file booted: `SESSION_COOKIE_SECRET=change-me-hex-32` signed every
 * session cookie with a string anybody can read in the repository, and
 * `REVALIDATE_SECRET` was not looked at at all. Outside production nothing is
 * checked, so development and test keep booting on their defaults.
 */

const STRONG = 'b4f1c0d2e3a49587b6c5d4e3f2a1b0c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3';
const BASE64_STRONG = 'q3L1m8bH0x2V9sYp4cR7nT6wE5uK1jF8gD3aZ0iO2lM=';

function production(overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    SESSION_COOKIE_SECRET: STRONG,
    NEWSLETTER_TOKEN_SECRET: BASE64_STRONG,
    ...overrides,
  };
}

const moduleKey = (name: string, overrides: Partial<EnvironmentInput> = {}): EnvironmentInput => ({
  name,
  describes: { en: name, pl: name },
  requirement: { kind: 'optional', without: { en: 'x', pl: 'x' } },
  secret: true,
  generable: true,
  owner: { kind: 'module', moduleId: 'm' },
  consumers: ['backend'],
  addressOf: null,
  ...overrides,
});

describe('assertStrongSecret', () => {
  it.each(['change-me', 'change-me-hex-32', 'CHANGE-ME-base64-32', ' change-me-strong-password-that-is-long-enough '])(
    'refuses the placeholder %j, naming the variable and how to generate one',
    (value) => {
      expect(() => assertStrongSecret('SESSION_COOKIE_SECRET', value)).toThrow(
        /SESSION_COOKIE_SECRET.*placeholder.*openssl rand/s,
      );
    },
  );

  it('refuses a value under 32 bytes', () => {
    expect(() => assertStrongSecret('REVALIDATE_SECRET', 'a'.repeat(31))).toThrow(
      /REVALIDATE_SECRET.*32 bytes.*openssl rand/s,
    );
  });

  it('refuses an empty value', () => {
    expect(() => assertStrongSecret('NEWSLETTER_TOKEN_SECRET', '')).toThrow(/NEWSLETTER_TOKEN_SECRET.*not set/s);
  });

  it('accepts a value of 32 bytes and more', () => {
    expect(() => assertStrongSecret('SESSION_COOKIE_SECRET', 'a'.repeat(32))).not.toThrow();
    expect(() => assertStrongSecret('SESSION_COOKIE_SECRET', STRONG)).not.toThrow();
    expect(() => assertStrongSecret('SETTINGS_SECRET_ENCRYPTION_KEY', BASE64_STRONG)).not.toThrow();
  });
});

describe('assertProductionSecrets', () => {
  it('checks nothing outside production, so development and test boot on their defaults', () => {
    for (const nodeEnv of [undefined, 'development', 'test']) {
      expect(() =>
        assertProductionSecrets(
          {
            NODE_ENV: nodeEnv,
            SESSION_COOKIE_SECRET: 'dev-secret-change-me',
            REVALIDATE_SECRET: 'change-me-shared-with-backend',
          },
          [],
        ),
      ).not.toThrow();
    }
  });

  it('boots a production process whose keys are all strong', () => {
    expect(() =>
      assertProductionSecrets(production({ REVALIDATE_SECRET: STRONG, SETTINGS_SECRET_ENCRYPTION_KEY: BASE64_STRONG }), []),
    ).not.toThrow();
  });

  it('refuses the placeholder the production env example carries for the session key', () => {
    expect(() => assertProductionSecrets(production({ SESSION_COOKIE_SECRET: 'change-me-hex-32' }), [])).toThrow(
      ProductionSecretsRefusedError,
    );
  });

  it('refuses the placeholder the production env example carries for the revalidation key', () => {
    expect(() => assertProductionSecrets(production({ REVALIDATE_SECRET: 'change-me-hex-32' }), [])).toThrow(
      /REVALIDATE_SECRET/,
    );
  });

  it('leaves an unset revalidation key alone: the revalidator is then off, as documented', () => {
    expect(() => assertProductionSecrets(production({ REVALIDATE_SECRET: '' }), [])).not.toThrow();
  });

  it('requires the newsletter its own key, with no fallback to the session key', () => {
    expect(() => assertProductionSecrets(production({ NEWSLETTER_TOKEN_SECRET: undefined }), [])).toThrow(
      /NEWSLETTER_TOKEN_SECRET.*not set/s,
    );
    expect(() => assertProductionSecrets(production({ NEWSLETTER_TOKEN_SECRET: '' }), [])).toThrow(
      /NEWSLETTER_TOKEN_SECRET/,
    );
  });

  it('requires the session key', () => {
    expect(() => assertProductionSecrets(production({ SESSION_COOKIE_SECRET: '' }), [])).toThrow(
      /SESSION_COOKIE_SECRET.*not set/s,
    );
  });

  it('checks a key a module declares as a generable secret, when it is set', () => {
    const declared = [moduleKey('ASSETS_LIBRARY_HMAC_KEY'), moduleKey('MFA_SECRET_ENCRYPTION_KEY')];
    expect(() => assertProductionSecrets(production(), declared)).not.toThrow();
    expect(() => assertProductionSecrets(production({ ASSETS_LIBRARY_HMAC_KEY: 'change-me-hex-32' }), declared)).toThrow(
      /ASSETS_LIBRARY_HMAC_KEY/,
    );
    expect(() => assertProductionSecrets(production({ MFA_SECRET_ENCRYPTION_KEY: 'short' }), declared)).toThrow(
      /MFA_SECRET_ENCRYPTION_KEY/,
    );
  });

  it('leaves a credential a third party issues alone', () => {
    const declared = [moduleKey('SMTP_PASSWORD', { generable: false }), moduleKey('LOG_FORMAT', { secret: false })];
    expect(() =>
      assertProductionSecrets(production({ SMTP_PASSWORD: 'short', LOG_FORMAT: 'change-me' }), declared),
    ).not.toThrow();
  });

  it('names every refused variable in one message', () => {
    let message = '';
    try {
      assertProductionSecrets(
        production({ SESSION_COOKIE_SECRET: 'change-me-hex-32', REVALIDATE_SECRET: 'short', NEWSLETTER_TOKEN_SECRET: '' }),
        [],
      );
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toMatch(/SESSION_COOKIE_SECRET/);
    expect(message).toMatch(/REVALIDATE_SECRET/);
    expect(message).toMatch(/NEWSLETTER_TOKEN_SECRET/);
    expect(message).toMatch(/NODE_ENV=production/);
  });
});

describe('productionSecretInputs', () => {
  it('lists the platform keys and the module keys it checks', () => {
    const names = productionSecretInputs([moduleKey('ASSETS_LIBRARY_HMAC_KEY')]).map((input) => input.name);
    expect(names).toEqual([
      'SESSION_COOKIE_SECRET',
      'REVALIDATE_SECRET',
      'SETTINGS_SECRET_ENCRYPTION_KEY',
      'NEWSLETTER_TOKEN_SECRET',
      'ASSETS_LIBRARY_HMAC_KEY',
    ]);
  });
});

describe('composeApp', () => {
  it('refuses weak production keys before it opens the database', () => {
    const source = readFileSync(
      fileURLToPath(new URL('../composition/compose-app.ts', import.meta.url)),
      'utf8',
    );
    const check = source.indexOf('assertProductionSecrets(');
    const open = source.indexOf('await ormLifecycle.open()');
    expect(check).toBeGreaterThan(-1);
    expect(open).toBeGreaterThan(check);
  });
});
