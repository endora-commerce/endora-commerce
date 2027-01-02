import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
// The real `web-push`, with no `vi.mock`, through the one file that imports it.
import { generateVAPIDKeys, sendNotification } from './web-push.js';

// A P-256 public key is an uncompressed point (0x04 || X || Y) = 65 bytes, the private
// key a 32-byte scalar; unpadded base64url of those is 87 and 43 characters.
const BASE64URL = /^[A-Za-z0-9_-]+$/;

const SOURCE_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WEB_PUSH_FILE = fileURLToPath(new URL('./web-push.ts', import.meta.url));

const PRINT_TYPES =
  'console.log(typeof m.sendNotification, typeof m.generateVAPIDKeys, m.generateVAPIDKeys().publicKey.length)';

/** Loads a copy of the file with Node's own loader, which vitest's module interop is not. */
function loadWithNode(file: string): string {
  return execFileSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--no-warnings',
      '--input-type=module',
      '-e',
      `const m = await import(${JSON.stringify(file)}); ${PRINT_TYPES}`,
    ],
    { encoding: 'utf8', stdio: 'pipe' },
  ).trim();
}

describe('web-push, the real package', () => {
  const directories: string[] = [];
  afterEach(() => {
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
  });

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

  it('is imported by web-push.ts alone', () => {
    const importers = readdirSync(SOURCE_ROOT, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => /from\s+'web-push'|import\(\s*'web-push'/.test(readFileSync(join(SOURCE_ROOT, file), 'utf8')));
    expect(importers).toEqual([join('backend', 'services', 'providers', 'web-push.ts')]);
  });

  it('loads under native Node with the installed version', () => {
    expect(loadWithNode(WEB_PUSH_FILE)).toBe('function function 87');
  });

  // `web-push` 3 is not installed in this repository. This package has the export shape of
  // 3.6.7 — one `module.exports = { … }` whose values are not plain identifiers, so Node finds
  // no named export on it — and not its code.
  it('loads under native Node with a CommonJS package of the shape of version 3', () => {
    const directory = mkdtempSync(join(tmpdir(), 'web-push-3-'));
    directories.push(directory);
    const library = join(directory, 'node_modules', 'web-push');
    mkdirSync(library, { recursive: true });
    writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
    writeFileSync(join(library, 'package.json'), '{"name":"web-push","version":"3.6.7","main":"index.js"}');
    writeFileSync(
      join(library, 'index.js'),
      `'use strict';
const WebPushError = class extends Error {};
const vapidHelper = { generateVAPIDKeys: () => ({ publicKey: 'x'.repeat(87), privateKey: 'x' }) };
const webPush = { sendNotification() {} };
module.exports = {
  WebPushError: WebPushError,
  generateVAPIDKeys: vapidHelper.generateVAPIDKeys,
  sendNotification: webPush.sendNotification.bind(webPush)
};
`,
    );
    writeFileSync(join(directory, 'named.ts'), "import { sendNotification } from 'web-push';\nexport { sendNotification };\n");
    copyFileSync(WEB_PUSH_FILE, join(directory, 'web-push.ts'));

    expect(() => loadWithNode(join(directory, 'named.ts'))).toThrow(/Named export 'sendNotification' not found/);
    expect(loadWithNode(join(directory, 'web-push.ts'))).toBe('function function 87');
  });
});
