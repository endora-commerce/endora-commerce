import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fsPromises from 'node:fs/promises';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';

import { LocalFsStorageAdapter } from './local-fs-adapter.js';
import { HmacSigner } from '../hmac.js';
import { BackendUnavailableError, isObjectNotFound } from './errors.js';

// Pass-through spies, so a case can see the copy go through a temporary file
// and a rename (specs/156-asset-stable-url/ T017).
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, copyFile: vi.fn(actual.copyFile), rename: vi.fn(actual.rename) };
});

const KEY_HEX = '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff';
const ASSET_ID = 'aabbccdd-1111-2222-3333-444455556666';
const API_ORIGIN = 'https://api.example.test';

let baseDir: string;
let adapter: LocalFsStorageAdapter;

beforeEach(async () => {
  baseDir = await mkdtemp(join(tmpdir(), 'assets-library-fs-'));
  adapter = new LocalFsStorageAdapter({
    baseDir,
    publicUrlBase: 'http://localhost:3001',
    publicApiBaseUrl: API_ORIGIN,
    privateUrlTtlSec: 300,
    signer: HmacSigner.fromEnv(KEY_HEX),
  });
});

afterEach(async () => {
  await rm(baseDir, { recursive: true, force: true });
});

describe('LocalFsStorageAdapter.selfCheck', () => {
  it('returns ok=true on a writable, existing directory', async () => {
    await expect(adapter.selfCheck()).resolves.toEqual({ ok: true });
  });

  // Issue #2619 — a missing base directory is created, the way `put` would
  // have created it, rather than reported; what the check answers is whether
  // a file can be written there.
  it('creates a missing base directory and returns ok=true', async () => {
    const missingDir = join(baseDir, 'does-not-exist', 'nested');
    const missing = new LocalFsStorageAdapter({
      baseDir: missingDir,
      publicUrlBase: 'http://localhost:3001',
      publicApiBaseUrl: API_ORIGIN,
      privateUrlTtlSec: 300,
      signer: HmacSigner.fromEnv(KEY_HEX),
    });
    await expect(missing.selfCheck()).resolves.toEqual({ ok: true });
    expect((await stat(missingDir)).isDirectory()).toBe(true);
    // The probe file does not stay behind.
    expect(await readdir(missingDir)).toEqual([]);
  });

  it('returns ok=false, naming the path, when the base path is a file', async () => {
    const filePath = join(baseDir, 'a-file');
    await fsPromises.writeFile(filePath, 'x');
    const onFile = new LocalFsStorageAdapter({
      baseDir: filePath,
      publicUrlBase: 'http://localhost:3001',
      publicApiBaseUrl: API_ORIGIN,
      privateUrlTtlSec: 300,
      signer: HmacSigner.fromEnv(KEY_HEX),
    });
    const r = await onFile.selfCheck();
    expect(r.ok).toBe(false);
    expect(r.reason).toContain(filePath);
  });

  // root writes through a 0555 directory, so the case means nothing as root.
  it.skipIf(process.getuid?.() === 0)(
    'returns ok=false, naming the path, when the directory cannot be written',
    async () => {
      const readOnly = join(baseDir, 'read-only');
      await fsPromises.mkdir(readOnly);
      await fsPromises.chmod(readOnly, 0o555);
      try {
        const locked = new LocalFsStorageAdapter({
          baseDir: readOnly,
          publicUrlBase: 'http://localhost:3001',
          publicApiBaseUrl: API_ORIGIN,
          privateUrlTtlSec: 300,
          signer: HmacSigner.fromEnv(KEY_HEX),
        });
        const r = await locked.selfCheck();
        expect(r.ok).toBe(false);
        expect(r.reason).toContain(readOnly);
      } finally {
        await fsPromises.chmod(readOnly, 0o755);
      }
    },
  );
});

describe('LocalFsStorageAdapter.newLocator', () => {
  it('produces a sharded path matching computeLocator', () => {
    expect(adapter.newLocator({ assetId: ASSET_ID, originalFilename: 'hero.JPG' })).toBe(
      `aa/bb/${ASSET_ID}.JPG`,
    );
  });
});

describe('LocalFsStorageAdapter.put + open', () => {
  it('writes the stream atomically (no temp file lingers)', async () => {
    const locator = `aa/bb/${ASSET_ID}.txt`;
    await adapter.put({
      locator,
      mimeType: 'text/plain',
      visibility: 'public',
      stream: Readable.from(['hello world']),
      sizeBytes: 11,
    });
    const onDisk = await readFile(join(baseDir, locator), 'utf8');
    expect(onDisk).toBe('hello world');
    // No leftover .tmp-*
    const open = await adapter.open({ locator });
    const chunks: Buffer[] = [];
    for await (const c of open) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString('utf8')).toBe('hello world');
  });
});

describe('LocalFsStorageAdapter.resolveUrl', () => {
  it('returns a stable public URL for visibility=public', async () => {
    const out = await adapter.resolveUrl({
      locator: `aa/bb/${ASSET_ID}.jpg`,
      visibility: 'public',
    });
    expect(out.url).toBe(`http://localhost:3001/assets/file/${ASSET_ID}`);
    expect(out.expiresAt).toBeNull();
  });

  it('returns a token-suffixed URL for visibility=private with the configured TTL', async () => {
    const out = await adapter.resolveUrl({
      locator: `aa/bb/${ASSET_ID}.jpg`,
      visibility: 'private',
    });
    expect(out.url).toMatch(/^http:\/\/localhost:3001\/assets\/file\/aabbccdd-/);
    expect(out.url).toMatch(/[?&]token=[0-9a-f]{64}/);
    expect(out.url).toMatch(/[?&]exp=\d+/);
    expect(out.expiresAt).toBeInstanceOf(Date);
    const exp = Math.floor((out.expiresAt as Date).getTime() / 1000);
    expect(exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
    expect(exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 300 + 5);
  });
});

describe('LocalFsStorageAdapter.resolveUrl — the D-223 fallback', () => {
  /**
   * The whole point of the ruling, at the one adapter whose blank base produced
   * a host-relative URL: `assets.local.public_url_base` is empty on every
   * deployment that never set it, and what came back was `/assets/file/<id>` —
   * correct only for a browser on the API host, and wrong for an e-mail, a push
   * payload and a partner's feed reader.
   */
  it('builds on the resolved API origin when the configured base is blank', async () => {
    const withoutBase = new LocalFsStorageAdapter({
      baseDir,
      publicUrlBase: '',
      publicApiBaseUrl: API_ORIGIN,
      privateUrlTtlSec: 300,
      signer: HmacSigner.fromEnv(KEY_HEX),
    });
    const out = await withoutBase.resolveUrl({
      locator: `aa/bb/${ASSET_ID}.jpg`,
      visibility: 'public',
    });
    expect(out.url).toBe(`${API_ORIGIN}/assets/file/${ASSET_ID}`);
  });

  /** The signed form is absolute too, and its signature survives the rebase. */
  it('signs a private URL on the same origin, query intact', async () => {
    const withoutBase = new LocalFsStorageAdapter({
      baseDir,
      publicUrlBase: '   ',
      publicApiBaseUrl: API_ORIGIN,
      privateUrlTtlSec: 300,
      signer: HmacSigner.fromEnv(KEY_HEX),
    });
    const out = await withoutBase.resolveUrl({
      locator: `aa/bb/${ASSET_ID}.jpg`,
      visibility: 'private',
    });
    expect(out.url.startsWith(`${API_ORIGIN}/assets/file/${ASSET_ID}?`)).toBe(true);
    expect(out.url).toMatch(/[?&]token=[0-9a-f]{64}/);
    expect(out.url).toMatch(/[?&]exp=\d+/);
  });

  /**
   * D-223, stated as an assertion rather than as a note: an operator who set
   * `assets.local.public_url_base` explicitly keeps winning over the fallback.
   * A CDN in front of the API is exactly why that setting exists.
   */
  it('keeps an explicitly configured base ahead of the API origin', async () => {
    const withCdn = new LocalFsStorageAdapter({
      baseDir,
      publicUrlBase: 'https://cdn.example.test/',
      publicApiBaseUrl: API_ORIGIN,
      privateUrlTtlSec: 300,
      signer: HmacSigner.fromEnv(KEY_HEX),
    });
    const out = await withCdn.resolveUrl({
      locator: `aa/bb/${ASSET_ID}.jpg`,
      visibility: 'public',
    });
    expect(out.url).toBe(`https://cdn.example.test/assets/file/${ASSET_ID}`);
  });
});

describe('LocalFsStorageAdapter.delete', () => {
  it('removes a previously-put file', async () => {
    const locator = `aa/bb/${ASSET_ID}.txt`;
    await adapter.put({
      locator,
      mimeType: 'text/plain',
      visibility: 'public',
      stream: Readable.from(['x']),
      sizeBytes: 1,
    });
    await adapter.delete({ locator });
    await expect(stat(join(baseDir, locator))).rejects.toThrow();
  });

  it('throws when the file is already missing (signal for FR-031 retry)', async () => {
    await expect(adapter.delete({ locator: `aa/bb/${ASSET_ID}.txt` })).rejects.toThrow();
  });
});

describe('LocalFsStorageAdapter.copy (feature 156)', () => {
  const from = `aa/bb/${ASSET_ID}.stage-${'1'.repeat(32)}.txt`;
  const to = `aa/bb/${ASSET_ID}.txt`;

  async function putText(locator: string, text: string): Promise<void> {
    await adapter.put({
      locator,
      mimeType: 'text/plain',
      visibility: 'public',
      stream: Readable.from([text]),
      sizeBytes: text.length,
    });
  }

  it('overwrites the destination with the source bytes through a temporary file and a rename', async () => {
    await putText(to, 'old bytes');
    await putText(from, 'new bytes');
    vi.mocked(fsPromises.copyFile).mockClear();
    vi.mocked(fsPromises.rename).mockClear();

    await adapter.copy({ from, to, visibility: 'public', mimeType: 'text/plain' });

    expect(await readFile(join(baseDir, to), 'utf8')).toBe('new bytes');
    expect(await readFile(join(baseDir, from), 'utf8')).toBe('new bytes');
    const copyCalls = vi.mocked(fsPromises.copyFile).mock.calls;
    expect(copyCalls).toHaveLength(1);
    const [src, tmp] = copyCalls[0]!;
    expect(src).toBe(join(baseDir, from));
    expect(String(tmp).startsWith(`${join(baseDir, to)}.tmp-`)).toBe(true);
    expect(vi.mocked(fsPromises.rename).mock.calls).toEqual([[tmp, join(baseDir, to)]]);
    expect((await readdir(join(baseDir, 'aa/bb'))).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });

  it('fails on a missing source, leaving the destination untouched and no temporary file', async () => {
    await putText(to, 'old bytes');
    await expect(
      adapter.copy({ from, to, visibility: 'public', mimeType: 'text/plain' }),
    ).rejects.toBeInstanceOf(BackendUnavailableError);
    expect(await readFile(join(baseDir, to), 'utf8')).toBe('old bytes');
    expect((await readdir(join(baseDir, 'aa/bb'))).filter((n) => n.includes('.tmp-'))).toEqual([]);
  });
});

describe('isObjectNotFound (feature 156)', () => {
  it('is true for the error delete throws on a missing file', async () => {
    const err = await adapter.delete({ locator: `aa/bb/${ASSET_ID}.txt` }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BackendUnavailableError);
    expect(isObjectNotFound(err)).toBe(true);
  });

  it('is true for a GCS-shaped 404 cause', () => {
    expect(isObjectNotFound(new BackendUnavailableError('x', Object.assign(new Error('No such object'), { code: 404 })))).toBe(true);
  });

  it('is true for an S3-shaped NoSuchKey', () => {
    const noSuchKey = Object.assign(new Error('The specified key does not exist.'), { name: 'NoSuchKey' });
    expect(isObjectNotFound(noSuchKey)).toBe(true);
    expect(isObjectNotFound(new BackendUnavailableError('x', noSuchKey))).toBe(true);
  });

  it('is false for a permission error', () => {
    const eacces = Object.assign(new Error('permission denied'), { code: 'EACCES' });
    expect(isObjectNotFound(new BackendUnavailableError('x', eacces))).toBe(false);
    expect(isObjectNotFound(eacces)).toBe(false);
  });
});
