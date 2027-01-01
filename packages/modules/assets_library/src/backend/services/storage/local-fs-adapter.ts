// Local filesystem storage adapter. Files live under a configurable base
// directory (settings: `assets.local.baseDir`, default `var/assets`) using
// the sharded path scheme from research.md R5.
//
// Public URLs are stable (`<base>/assets/file/<assetId>`), served by
// routes.public.ts. Private URLs append `?token=<hmac>&exp=<unix>` validated by
// the same route.
//
// `<base>` is absolute since D-223: `assets.local.public_url_base` when the
// operator set one, this deployment's resolved public API origin when they did
// not. It used to be the empty string in the second case, which made every URL
// this adapter produced host-relative and left four composition-root sites and
// two frontend helpers compensating for it, disagreeing.

import { createReadStream, type ReadStream } from 'node:fs';
import {
  mkdir,
  rename,
  stat,
  unlink,
  copyFile,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, isAbsolute } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';

import type {
  StorageAdapter,
  StorageAdapterSelfCheck,
  StorageCopyInput,
  StorageNewLocatorInput,
  StoragePutInput,
  StorageResolveUrlInput,
  StorageResolveUrlOutput,
} from './storage-adapter.js';
import { computeLocator } from './locator.js';
import { resolvePublicUrlBase } from './public-url-base.js';
import type { HmacSigner } from '../hmac.js';
import {
  BackendUnavailableError,
  ConfigurationError,
  LocatorMissingError,
} from './errors.js';

export interface LocalFsAdapterOptions {
  /** Filesystem root that holds every asset. */
  baseDir: string;
  /**
   * Public-facing URL prefix (no trailing slash), from
   * `assets.local.public_url_base`. Blank on every deployment that never set
   * it — see {@link LocalFsAdapterOptions.publicApiBaseUrl}.
   */
  publicUrlBase: string;
  /**
   * This deployment's resolved public API origin — D-223's fallback base, used
   * when `publicUrlBase` is blank.
   *
   * **Required rather than optional.** An omission here is a host-relative URL
   * inside an e-mail, a push payload or a partner's feed, which is precisely
   * the silent, safe-path-is-the-tested-path shape this module removed once
   * before (feature 072, T092, `requireAdmin`).
   */
  publicApiBaseUrl: string;
  /** TTL for private URL signatures, in seconds. */
  privateUrlTtlSec: number;
  /** HMAC signer for private URLs. */
  signer: HmacSigner;
  /** Now-source — injectable for tests. */
  now?: () => Date;
}

/** Distinguishes the temporary files of concurrent copies within one process. */
let copySequence = 0;

export class LocalFsStorageAdapter implements StorageAdapter {
  readonly code = 'local' as const;

  /**
   * The origin-and-prefix every URL this adapter builds starts with, decided
   * once at construction: the operator's configured base when there is one,
   * this deployment's public API origin when there is not (D-223).
   */
  private readonly publicBase: string;

  constructor(private readonly opts: LocalFsAdapterOptions) {
    if (!isAbsolute(opts.baseDir)) {
      // Resolve relative to process cwd at construction time so we never
      // accidentally write outside the configured tree.
      this.opts = { ...opts, baseDir: join(process.cwd(), opts.baseDir) };
    }
    this.publicBase = resolvePublicUrlBase(opts.publicUrlBase, opts.publicApiBaseUrl);
  }

  /** The absolute filesystem root this adapter writes under. */
  get baseDir(): string {
    return this.opts.baseDir;
  }

  /**
   * Whether a file can be written under the base directory (issue #2619).
   *
   * A missing directory is created, as `put` would create it, rather than
   * reported. What an operator needs to know is whether an upload will be
   * stored, so the check performs a write — a probe file, removed at once —
   * rather than reading permission bits. Every failure names the path.
   */
  async selfCheck(): Promise<StorageAdapterSelfCheck> {
    const dir = this.opts.baseDir;
    try {
      await mkdir(dir, { recursive: true });
      const s = await stat(dir);
      if (!s.isDirectory()) {
        return { ok: false, reason: `Base path is not a directory: ${dir}` };
      }
      const probe = join(dir, `.write-check-${process.pid}-${Date.now()}`);
      await writeFile(probe, '');
      await unlink(probe);
      return { ok: true };
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        reason: reason.includes(dir) ? reason : `${dir}: ${reason}`,
      };
    }
  }

  newLocator(input: StorageNewLocatorInput): string {
    return computeLocator(input);
  }

  async put(input: StoragePutInput): Promise<void> {
    if (!input.locator) throw new LocatorMissingError('LocalFsStorageAdapter.put: empty locator');
    const abs = this.toAbsolute(input.locator);
    await mkdir(dirname(abs), { recursive: true });
    const tmp = `${abs}.tmp-${process.pid}-${Date.now()}`;
    try {
      await pipeline(input.stream, createWriteStream(tmp));
    } catch (e) {
      // Best-effort cleanup of the temp file.
      try { await unlink(tmp); } catch { /* ignore */ }
      throw new BackendUnavailableError(
        `LocalFsStorageAdapter.put: failed writing ${input.locator}`,
        e,
      );
    }
    try {
      await rename(tmp, abs);
    } catch (e) {
      try { await unlink(tmp); } catch { /* ignore */ }
      throw new BackendUnavailableError(
        `LocalFsStorageAdapter.put: failed renaming temp into place at ${input.locator}`,
        e,
      );
    }
  }

  async resolveUrl(input: StorageResolveUrlInput): Promise<StorageResolveUrlOutput> {
    const assetId = parseAssetIdFromLocator(input.locator);
    const base = this.publicBase;
    if (input.visibility === 'public') {
      return { url: `${base}/assets/file/${assetId}`, expiresAt: null };
    }
    const ttl = input.ttlSec ?? this.opts.privateUrlTtlSec;
    if (!Number.isInteger(ttl) || ttl <= 0) {
      throw new ConfigurationError(`LocalFsStorageAdapter.resolveUrl: invalid TTL ${ttl}`);
    }
    const now = this.opts.now ?? (() => new Date());
    const exp = Math.floor(now().getTime() / 1000) + ttl;
    const token = this.opts.signer.sign({ assetId, exp });
    return {
      url: `${base}/assets/file/${assetId}?token=${token}&exp=${exp}`,
      expiresAt: new Date(exp * 1000),
    };
  }

  async open(input: { locator: string }): Promise<ReadStream> {
    const abs = this.toAbsolute(input.locator);
    try {
      // stat first so a missing file produces a recognizable error path.
      await stat(abs);
    } catch (e) {
      throw new BackendUnavailableError(`LocalFsStorageAdapter.open: missing file ${abs}`, e);
    }
    return createReadStream(abs);
  }

  async delete(input: { locator: string }): Promise<void> {
    const abs = this.toAbsolute(input.locator);
    try {
      await unlink(abs);
    } catch (e) {
      // ENOENT is treated as failure here — the worker (FR-031) needs the
      // backend to confirm removal; if the file is already gone we still
      // need an explicit signal. Caller decides whether that's recoverable.
      throw new BackendUnavailableError(
        `LocalFsStorageAdapter.delete: cannot remove ${abs}`,
        e,
      );
    }
  }

  /**
   * Copies through a temporary file beside the destination and renames it into
   * place, so a reader of `to` never sees a partial file. Visibility, type and
   * the metadata headers are not stored on local — the route decides them.
   */
  async copy(input: StorageCopyInput): Promise<void> {
    const from = this.toAbsolute(input.from);
    const to = this.toAbsolute(input.to);
    copySequence += 1;
    const tmp = `${to}.tmp-${process.pid}-${copySequence}`;
    try {
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, tmp);
      await rename(tmp, to);
    } catch (e) {
      try { await unlink(tmp); } catch { /* ignore */ }
      throw new BackendUnavailableError(
        `LocalFsStorageAdapter.copy: cannot copy ${input.from} to ${input.to}`,
        e,
      );
    }
  }

  /**
   * Visibility on local-FS is enforced per-request by routes.public.ts (it
   * reads the asset's current visibility live and demands a token for
   * private). No server-side state to flip — no-op.
   */
  async setVisibility(): Promise<void> {
    /* no-op */
  }

  private toAbsolute(locator: string): string {
    if (locator.startsWith('/')) {
      throw new LocatorMissingError(
        `LocalFsStorageAdapter: locator must be relative, got "${locator}"`,
      );
    }
    return join(this.opts.baseDir, locator);
  }
}

export function parseAssetIdFromLocator(locator: string): string {
  // Locators produced by computeLocator look like `aa/bb/<uuid>.<ext>`.
  // We extract the basename's UUID portion (everything before the first dot).
  const last = locator.split('/').pop() ?? '';
  const dotIdx = last.indexOf('.');
  const id = dotIdx >= 0 ? last.slice(0, dotIdx) : last;
  if (id.length < 4) {
    throw new LocatorMissingError(
      `parseAssetIdFromLocator: cannot extract asset id from "${locator}"`,
    );
  }
  return id;
}
