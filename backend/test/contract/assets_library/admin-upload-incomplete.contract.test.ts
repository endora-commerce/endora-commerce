import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Asset } from '../../helpers/package-entities.js';
import { useTemporaryAssetStore } from '../../helpers/crm-attachment-upload.js';
import {
  ADMIN,
  cleanupEntriesOf,
  forgetAssets,
  pdfBytes,
  runName,
  uploadAsset,
} from '../../helpers/asset-replace-fixtures.js';

/**
 * Issue #1423 — a multipart body that breaks off inside the file part.
 *
 * The admin upload and replace routes answer `400 ASSET_UPLOAD_INCOMPLETE`,
 * store nothing and log no unhandled error, whether the body breaks off inside
 * the 4100-byte MIME sniff head (100 bytes of file) or after it (5000 bytes).
 * The second used to leave the request pending forever; the first answered
 * `500 INTERNAL`, logged as a server fault.
 */

const INCOMPLETE_SENTENCE = 'The file did not arrive completely. Try uploading it again.';

/** A multipart body whose one file part is cut off after `value`: no part end, no closing boundary. */
function cutOffBody(filename: string, mime: string, value: Buffer): { body: Buffer; contentType: string } {
  const boundary = `----incompleteUpload${Date.now()}`;
  return {
    body: Buffer.concat([
      Buffer.from(`--${boundary}\r\n`),
      Buffer.from(`Content-Disposition: form-data; name="file"; filename="${filename}"\r\n`),
      Buffer.from(`Content-Type: ${mime}\r\n\r\n`),
      value,
    ]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/** `size` bytes that start like a PDF. */
function pdfStart(size: number): Buffer {
  const head = Buffer.from('%PDF-1.4\n% a file the client never finishes sending\n');
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length), 0x20)]);
}

interface ErrorBody {
  error: { code: string; message: string };
}

describe('admin upload and replace: a body cut off inside the file part (issue #1423)', () => {
  let h: BackendServerHandle;
  let store: Awaited<ReturnType<typeof useTemporaryAssetStore>>;
  const created: string[] = [];
  /** Every message a request logger logged at `error` level while a case ran. */
  const errorLogs: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    store = await useTemporaryAssetStore(h);
    // Each request logs through a child of the instance logger; wrap the
    // children so the case can see an `error`-level line such as the
    // envelope's 'unhandled error'.
    const logger = h.app.log as unknown as { child: (...args: unknown[]) => Record<string, unknown> };
    const child = logger.child.bind(logger);
    vi.spyOn(logger, 'child').mockImplementation((...args: unknown[]) => {
      const c = child(...args);
      const error = (c.error as (...a: unknown[]) => void).bind(c);
      c.error = (...a: unknown[]): void => {
        errorLogs.push(a.map((v) => (typeof v === 'string' ? v : '')).join(' ').trim());
        error(...a);
      };
      return c;
    });
  }, 120_000);

  afterEach(() => {
    errorLogs.length = 0;
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await forgetAssets(h, created);
    await store.undo();
    await teardownBackendServer(h);
  });

  async function filesInStore(): Promise<string[]> {
    const entries = await readdir(store.baseDir, { recursive: true, withFileTypes: true });
    return entries.filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name)).sort();
  }

  /** Injects `body`, failing the case if no answer comes within 10 s rather than at the test timeout. */
  async function post(url: string, body: { body: Buffer; contentType: string }) {
    const answer = h.app.inject({
      method: 'POST',
      url,
      headers: { 'content-type': body.contentType },
      cookies: ADMIN,
      payload: body.body,
    });
    const pending = new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 10_000));
    const res = await Promise.race([answer, pending]);
    if (res === 'pending') throw new Error(`${url} did not answer within 10 s`);
    return res;
  }

  it.each([
    ['inside the sniff head', 100],
    ['after the sniff head', 5000],
  ])('upload: answers 400 ASSET_UPLOAD_INCOMPLETE when the body breaks off %s, storing nothing', async (_label, size) => {
    const filename = `${runName()}-incomplete-${size}.pdf`;
    const before = await filesInStore();

    const res = await post('/api/v1/admin/assets', cutOffBody(filename, 'application/pdf', pdfStart(size)));

    expect(res.statusCode).toBe(400);
    const body = res.json() as ErrorBody;
    expect(body.error.code).toBe('ASSET_UPLOAD_INCOMPLETE');
    expect(body.error.message).toBe(INCOMPLETE_SENTENCE);
    expect(await h.em().fork().count(Asset, { filename })).toBe(0);
    expect(await filesInStore()).toEqual(before);
    expect(errorLogs).toEqual([]);
  }, 30_000);

  it.each([
    ['inside the sniff head', 100],
    ['after the sniff head', 5000],
  ])('replace: answers 400 ASSET_UPLOAD_INCOMPLETE when the body breaks off %s, changing nothing', async (_label, size) => {
    const original = await uploadAsset(h, {
      filename: `${runName()}-original-${size}.pdf`,
      mime: 'application/pdf',
      value: pdfBytes(`original ${size}`),
    });
    created.push(original.id);
    const row = await h.em().fork().findOneOrFail(Asset, { id: original.id });
    const originalBytes = await readFile(join(store.baseDir, row.storageLocator));
    const before = await filesInStore();

    const res = await post(
      `/api/v1/admin/assets/${original.id}/replace`,
      cutOffBody(`${runName()}-replacement.pdf`, 'application/pdf', pdfStart(size)),
    );

    expect(res.statusCode).toBe(400);
    const body = res.json() as ErrorBody;
    expect(body.error.code).toBe('ASSET_UPLOAD_INCOMPLETE');
    expect(body.error.message).toBe(INCOMPLETE_SENTENCE);
    const after = await h.em().fork().findOneOrFail(Asset, { id: original.id });
    expect(after.contentVersion).toBe(row.contentVersion);
    expect(after.filename).toBe(row.filename);
    expect(after.previousStorageLocator ?? null).toBeNull();
    expect((await readFile(join(store.baseDir, row.storageLocator))).equals(originalBytes)).toBe(true);
    expect(await filesInStore()).toEqual(before);
    expect(await cleanupEntriesOf(h, original.id)).toEqual([]);
    expect(errorLogs).toEqual([]);
  }, 30_000);
});
