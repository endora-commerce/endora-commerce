import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

import { manifest } from '../manifest.js';
import { registerModule } from './index.js';

/**
 * Issue #1393 — a production instance with no mail transport configured refuses
 * to boot, rather than handing every transactional e-mail to the console mailer.
 *
 * Asked of `registerModule`, because that is where the driver is decided and
 * what every composition of the platform runs — the API process, the worker and
 * the `module:*` commands alike. The context is the smallest one the function
 * reads: it registers factories and resolves none of them.
 */

const NAMES = [
  'NODE_ENV',
  'MAIL_DRIVER',
  'SMTP_URL',
  'SMTP_HOST',
  'SMTP_PORT',
  'SMTP_USER',
  'SMTP_PASSWORD',
] as const;

function register(): Record<string, unknown> {
  const registered: Record<string, unknown> = {};
  const ctx = {
    module: { id: 'email', version: '1.0.0' },
    di: {
      providePort: () => undefined,
      register: (entries: Record<string, unknown>) => Object.assign(registered, entries),
    },
    asFunction: (factory: unknown) => ({ singleton: () => factory }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as ModuleContext;
  registerModule(ctx);
  return registered;
}

describe('email — a production boot needs a mail transport (issue #1393)', () => {
  const saved = new Map<string, string | undefined>();

  beforeEach(() => {
    for (const name of NAMES) {
      saved.set(name, process.env[name]);
      delete process.env[name];
    }
    process.env['NODE_ENV'] = 'production';
  });

  afterEach(() => {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    saved.clear();
  });

  it('refuses a production boot with no SMTP input, naming what to set and the opt-out', () => {
    expect(register).toThrow(/NODE_ENV=production[\s\S]*SMTP_URL[\s\S]*SMTP_HOST[\s\S]*MAIL_DRIVER=console/);
  });

  it('refuses a blank SMTP_URL, which is what an empty `.env` line hands the process', () => {
    process.env['SMTP_URL'] = '   ';
    expect(register).toThrow(/SMTP_URL/);
  });

  it('refuses a driver other than `console` with nothing to deliver through', () => {
    process.env['MAIL_DRIVER'] = 'smtp';
    expect(register).toThrow(/MAIL_DRIVER=console/);
  });

  it('names the missing half when only one of SMTP_HOST and SMTP_PORT is set', () => {
    process.env['SMTP_HOST'] = 'smtp.example.com';
    expect(register).toThrow(/SMTP_HOST is set but SMTP_PORT is not/);
    delete process.env['SMTP_HOST'];
    process.env['SMTP_PORT'] = '587';
    expect(register).toThrow(/SMTP_PORT is set but SMTP_HOST is not/);
  });

  it('boots on SMTP_URL', () => {
    process.env['SMTP_URL'] = 'smtp://relay.example.com:587';
    expect(register).not.toThrow();
  });

  it('boots on SMTP_HOST and SMTP_PORT', () => {
    process.env['SMTP_HOST'] = 'relay.example.com';
    process.env['SMTP_PORT'] = '587';
    expect(register).not.toThrow();
  });

  it('boots on an explicit MAIL_DRIVER=console, the operator choosing the log on purpose', () => {
    process.env['MAIL_DRIVER'] = 'console';
    expect(Object.keys(register())).toContain('emailTransport');
  });

  for (const nodeEnv of ['development', 'test', undefined]) {
    it(`keeps the console fallback outside production (NODE_ENV=${String(nodeEnv)})`, () => {
      if (nodeEnv === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = nodeEnv;
      expect(Object.keys(register())).toContain('emailTransport');
    });
  }

  it('says in its declaration that production refuses to boot without a transport', () => {
    const declared = new Map((manifest.env ?? []).map((input) => [input.name, input] as const));
    for (const name of ['MAIL_DRIVER', 'SMTP_URL', 'SMTP_HOST', 'SMTP_PORT']) {
      const requirement = declared.get(name)?.requirement;
      expect(requirement?.kind, name).toBe('optional');
      if (requirement?.kind !== 'optional') continue;
      expect(requirement.without.en, name).toMatch(/production[\s\S]*refuses to boot/);
      expect(requirement.without.pl, name).toMatch(/produkcj[\s\S]*odmawia (startu|uruchomienia)/);
    }
  });
});
