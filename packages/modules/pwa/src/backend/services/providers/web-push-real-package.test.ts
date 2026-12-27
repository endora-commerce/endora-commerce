import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// The real `web-push`, with no `vi.mock`: imported exactly as the provider and
// `routes.admin.ts` import it, so a change in the package's module shape (web-push 4
// went ESM-only with no default export) fails here rather than at boot.
import { generateVAPIDKeys, sendNotification } from 'web-push';

// A P-256 public key is an uncompressed point (0x04 || X || Y) = 65 bytes, the private
// key a 32-byte scalar; unpadded base64url of those is 87 and 43 characters.
const BASE64URL = /^[A-Za-z0-9_-]+$/;

// The production files that import `web-push`, relative to this directory.
const IMPORTERS = ['./web-push-provider.ts', '../../routes.admin.ts'];

function webPushImportOf(relative: string): string {
  const source = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
  const statement = source.match(/^import\s[^;]*\sfrom\s'web-push';$/m)?.[0];
  if (!statement) throw new Error(`${relative} has no single-line import from 'web-push'`);
  return statement;
}

describe('web-push, the real package', () => {
  it('exposes every function the pwa module calls', () => {
    expect(typeof sendNotification).toBe('function');
    expect(typeof generateVAPIDKeys).toBe('function');
  });

  it('generates a VAPID key pair of base64url strings of the expected lengths', () => {
    const keys = generateVAPIDKeys();
    expect(keys.publicKey).toMatch(BASE64URL);
    expect(keys.privateKey).toMatch(BASE64URL);
    expect(keys.publicKey).toHaveLength(87);
    expect(keys.privateKey).toHaveLength(43);
    expect(Buffer.from(keys.publicKey, 'base64url')).toHaveLength(65);
    expect(Buffer.from(keys.publicKey, 'base64url')[0]).toBe(0x04);
    expect(Buffer.from(keys.privateKey, 'base64url')).toHaveLength(32);
  });

  // Vitest's module interop turns a missing default export into `undefined`; Node's own
  // ESM loader refuses to link it, which is how the backend failed to boot. So each
  // production import statement is also linked by plain `node`, from this package.
  it.each(IMPORTERS)('links the import statement of %s under native Node ESM', (relative) => {
    const statement = webPushImportOf(relative);
    expect(() =>
      execFileSync(process.execPath, ['--input-type=module', '-e', statement], {
        cwd: fileURLToPath(new URL('.', import.meta.url)),
        stdio: 'pipe',
      }),
    ).not.toThrow();
  });
});
